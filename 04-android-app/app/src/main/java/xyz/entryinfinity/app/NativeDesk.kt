package xyz.entryinfinity.app
import xyz.entryinfinity.core.DeskJson


import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.ConnectivityManager
import android.net.Network
import android.text.Spannable
import android.text.SpannableString
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextPaint
import android.text.TextUtils
import android.text.method.LinkMovementMethod
import android.text.style.ClickableSpan
import android.text.style.RelativeSizeSpan
import android.text.style.StyleSpan
import android.text.style.URLSpan
import android.view.Gravity
import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.view.setPadding
import io.noties.markwon.Markwon
import io.noties.markwon.ext.strikethrough.StrikethroughPlugin
import io.noties.markwon.ext.tables.TablePlugin
import io.noties.markwon.linkify.LinkifyPlugin
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * 原生工作台：不依赖 WebView 也能打开的首屏。
 *
 * 三层结构（同一 FrameLayout 内切换）：
 *   desk   —— 站点版本、继续阅读、服务概览、快捷入口
 *   search —— 四路融合检索（/api/pdlm/unified/search），支持翻页
 *   reader —— 条目阅读（/api/pdlm/read，L1 摘要优先，缺则全文）
 *
 * 离线策略：每次渲染先画缓存，再发请求覆盖；缓存没有内容时才显示空态。
 */
@SuppressLint("ViewConstructor")
internal class NativeDesk(private val host: MainActivity) {

    private val density = host.resources.displayMetrics.density
    private val cache = DeskCache(host.filesDir)
    private val client = DeskClient(
        android.webkit.CookieManager.getInstance(),
        cache
    ) { "EntryInfinityAndroid/${host.versionName()} NativeDesk/1" }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    /** 阅读正文字号，跨重启记住。 */
    private var readerSize: Float = host.readerSize()

    val root = FrameLayout(host).apply { setBackgroundColor(palette.page) }

    /** 宿主挂载用的入口视图。 */
    val view: View get() = root

    private lateinit var deskPage: View
    private lateinit var searchPage: View
    private lateinit var readerPage: View
    private lateinit var libPage: View

    private lateinit var banner: TextView
    private lateinit var releaseText: TextView
    private lateinit var syncText: TextView
    private lateinit var recentBlock: LinearLayout
    private lateinit var statsBlock: LinearLayout
    private lateinit var localBlock: LinearLayout
    private lateinit var overviewBlock: LinearLayout
    private lateinit var deskEmpty: TextView

    private lateinit var searchInput: EditText
    private lateinit var modeRow: LinearLayout
    private val modeChips = mutableMapOf<String, TextView>()
    private lateinit var searchMeta: TextView
    private lateinit var searchList: LinearLayout
    private lateinit var searchMore: TextView
    private lateinit var searchStatus: TextView

    private lateinit var readerTitle: TextView
    private lateinit var readerMeta: TextView
    private lateinit var readerBody: TextView
    private lateinit var readerStatus: TextView

    /**
     * 正文渲染交给 Markwon（https://github.com/noties/Markwon）。
     * 之前自己按行切 `#`/`-` 再删 `**`，表格、有序列表、代码块、链接全丢；
     * 换库之后这些都由它处理，本文件只剩一次调用。
     */
    private val markwon: Markwon by lazy {
        Markwon.builder(host)
            .usePlugin(TablePlugin.create(host))
            .usePlugin(StrikethroughPlugin.create())
            .usePlugin(LinkifyPlugin.create())
            .build()
    }

    /** 最近一次正文，用于改字号后按新尺寸重排。 */
    private var lastBody: String = ""
    private var bodySeq = 0

    private lateinit var libList: LinearLayout
    private lateinit var libMeta: TextView
    private lateinit var libFilter: EditText
    private var libAll: List<DeskJson.LibFile> = emptyList()

    private var page = Page.DESK
    private var lastSync = 0L
    private var lastQuery = ""
    private var lastMode = "all"
    private var nextOffset: Int? = null
    private var loading = false
    /** 阅读页是从资料库列表进来的：返回时回列表，而不是回检索。 */
    private var readerFromLib = false

    private enum class Page { DESK, SEARCH, READER, LIB }

    private val palette get() = host.currentAppearance()

    private val netManager by lazy {
        host.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
    }

    /**
     * 断网回来要自己刷新。
     *
     * 之前从飞行模式恢复，页面会一直挂着"正在显示 xx 的缓存"，得手动点右上角刷新——
     * 用户以为应用坏了。这里盯默认网络，一通就重刷当前页。
     */
    private val netCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            root.post {
                updateConnectivity()
                when (page) {
                    Page.DESK -> refreshDesk(auto = true)
                    Page.LIB -> loadLib(auto = true)
                    Page.SEARCH -> if (lastQuery.isNotBlank()) runSearch(lastQuery, lastMode, reset = true)
                    Page.READER -> Unit
                }
            }
        }
    }

    init {
        deskPage = buildDesk()
        searchPage = buildSearch()
        readerPage = buildReader()
        libPage = buildLib()
        root.addView(deskPage, pageParams())
        root.addView(searchPage, pageParams())
        root.addView(readerPage, pageParams())
        root.addView(libPage, pageParams())
        show(Page.DESK)
        renderFromCache()
        refreshDesk(auto = true)
        runCatching { netManager?.registerDefaultNetworkCallback(netCallback) }
    }

    private fun pageParams() = FrameLayout.LayoutParams(-1, -1).apply {
        gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
    }

    fun dispose() {
        runCatching { netManager?.unregisterNetworkCallback(netCallback) }
        runCatching { scope.cancel() }
    }

    // ───────────────────────── 对外动作 ─────────────────────────

    fun refresh() {
        when (page) {
            Page.DESK -> refreshDesk(auto = false)
            Page.SEARCH -> if (lastQuery.isNotBlank()) runSearch(lastQuery, lastMode, reset = true)
            Page.LIB -> loadLib(auto = false)
            Page.READER -> Unit
        }
    }

    /** 返回 true 表示原生栈消费了这次返回。 */
    fun back(): Boolean = when (page) {
        Page.DESK -> false
        Page.SEARCH -> {
            show(Page.DESK)
            true
        }
        Page.LIB -> {
            show(Page.DESK)
            true
        }
        Page.READER -> {
            when {
                readerFromLib -> show(Page.LIB)
                lastQuery.isBlank() -> show(Page.DESK)
                else -> show(Page.SEARCH)
            }
            true
        }
    }

    fun showDesk() {
        show(Page.DESK)
        updateConnectivity()
    }

    fun openSearch(query: String? = null, focus: Boolean = true) {
        show(Page.SEARCH)
        if (!query.isNullOrBlank()) {
            searchInput.setText(query)
            searchInput.setSelection(searchInput.text.length)
            runSearch(query, lastMode, reset = true)
        } else if (focus) {
            // 从桌面检索入口进来 = 想搜新的：清掉上一次的词，回到带历史/示例的引导态。
            searchInput.setText("")
            lastQuery = ""
            nextOffset = null
            searchMeta.text = ""
            searchMore.visibility = View.GONE
            renderSearchHint()
            searchInput.requestFocus()
            host.getSystemService(InputMethodManager::class.java)
                ?.showSoftInput(searchInput, InputMethodManager.SHOW_IMPLICIT)
        } else if (searchList.childCount == 0) {
            renderSearchHint()
        }
    }

    fun onResume() {
        updateConnectivity()
        if (page == Page.DESK && System.currentTimeMillis() - lastSync > 60_000) refreshDesk(auto = true)
    }

    // ───────────────────────── 桌面 ─────────────────────────

    private fun buildDesk(): View {
        val scroll = ScrollView(host).apply {
            isFillViewport = true
            isVerticalScrollBarEnabled = false
            setBackgroundColor(palette.page)
        }
        val column = LinearLayout(host).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(14), dp(16), dp(28))
        }
        // 横屏 / 平板上别让每行拉到整屏宽：正文限宽 720dp 并居中
        scroll.addView(
            cap(column),
            FrameLayout.LayoutParams(-1, -2).apply { gravity = Gravity.CENTER_HORIZONTAL }
        )

        banner = TextView(host).apply {
            textSize = 12f
            typeface = bodyFont(false)
            setTextColor(palette.onSignal)
            background = filled(palette.signal, 8)
            setPadding(dp(10), dp(10), dp(10), dp(10))
            visibility = View.GONE
            isClickable = true
            setOnClickListener {
                if (banner.text.contains("登录")) host.openHomeWeb() else refresh()
            }
        }
        column.addView(banner, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(12) })

        // 标题区
        val head = LinearLayout(host).apply { orientation = LinearLayout.VERTICAL }
        head.addView(
            tv("工作台", 24f, palette.text, true),
            LinearLayout.LayoutParams(-2, -2)
        )
        releaseText = tv("正在同步…", 12f, palette.muted, false)
        head.addView(releaseText, LinearLayout.LayoutParams(-2, -2).apply { topMargin = dp(3) })
        syncText = tv("", 12f, palette.muted, false)
        head.addView(syncText, LinearLayout.LayoutParams(-2, -2).apply { topMargin = dp(2) })
        column.addView(head, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(14) })

        // 检索入口
        val searchEntry = LinearLayout(host).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            background = stroked(palette.surface, palette.divider, 12)
            setPadding(dp(12), dp(2), dp(12), dp(2))
            isClickable = true
            setOnClickListener { openSearch() }
        }
        val searchIcon = tv("⌕", 18f, palette.muted, true).apply { gravity = Gravity.CENTER }
        searchEntry.addView(
            searchIcon,
            LinearLayout.LayoutParams(dp(22), dp(44)).apply { gravity = Gravity.CENTER_VERTICAL }
        )
        searchEntry.addView(
            tv("检索档案 · 记忆 · 会话 · 语料", 14f, palette.muted, false),
            LinearLayout.LayoutParams(0, dp(44), 1f).apply { gravity = Gravity.CENTER_VERTICAL }
        )
        column.addView(searchEntry, LinearLayout.LayoutParams(-1, dp(48)).apply { bottomMargin = dp(16) })

        // 继续阅读：站点自己记的阅读进度（/api/library/reading/recent）。
        column.addView(
            sectionHead("继续阅读", "全部资料 ›") { showLib() },
            LinearLayout.LayoutParams(-1, -2)
        )
        recentBlock = LinearLayout(host).apply { orientation = LinearLayout.VERTICAL }
        column.addView(recentBlock, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(6) })

        // 知识规模
        column.addView(sectionTitle("知识规模"), LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(12) })
        statsBlock = LinearLayout(host).apply { orientation = LinearLayout.VERTICAL }
        column.addView(statsBlock, LinearLayout.LayoutParams(-1, -2))

        // 端侧文库：同步下来的知识块，断网也能量。数字是真的，来自本机 edge_index.db。
        column.addView(
            sectionHead("端侧文库", "同步 ›") { syncLocal() },
            LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(12) }
        )
        localBlock = LinearLayout(host).apply { orientation = LinearLayout.VERTICAL }
        column.addView(localBlock, LinearLayout.LayoutParams(-1, -2))

        // 服务概览
        column.addView(sectionTitle("服务概览"), LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(12) })
        overviewBlock = LinearLayout(host).apply { orientation = LinearLayout.VERTICAL }
        column.addView(overviewBlock, LinearLayout.LayoutParams(-1, -2))

        deskEmpty = TextView(host).apply {
            text = "还没有离线缓存。联网后会自动同步一次，之后无网也能打开这一屏。"
            textSize = 13f
            typeface = bodyFont(false)
            setTextColor(palette.muted)
            setPadding(dp(2), dp(10), dp(2), dp(2))
            visibility = View.GONE
        }
        column.addView(deskEmpty, LinearLayout.LayoutParams(-1, -2))

        // 快捷入口
        column.addView(sectionTitle("快捷入口"), LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(16) })
        val grid = LinearLayout(host).apply { orientation = LinearLayout.VERTICAL }
        grid.addView(
            quickRow(
                Quick("∞", "文档库") { host.openEntryPath("/pdlm/") },
                Quick("▤", "书库") { host.openEntryPath("/calibre/") }
            ),
            LinearLayout.LayoutParams(-1, -2)
        )
        grid.addView(
            quickRow(
                Quick("D", "DSH") { host.openEntryPath("/dsh") },
                Quick("◈", "端侧算力") { host.openEdgeConsole() }
            ),
            LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(8) }
        )
        grid.addView(
            quickRow(
                Quick("↓", "下载") { host.openDownloadsSheet() },
                Quick("⚙", "设置") { host.openAppSettings() }
            ),
            LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(8) }
        )
        column.addView(grid, LinearLayout.LayoutParams(-1, -2))

        // 网页版入口
        val webRow = actionRow("↗", "打开网页版", "需要网页端功能时切回完整站点") {
            host.openHomeWeb()
        }
        column.addView(webRow, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(16) })

        return cap(scroll)
    }

    private fun renderFromCache() {
        client.peek(DeskClient.KEY_VERSION)?.let { applyVersion(it.body, it.ts) }
        client.peek(DeskClient.KEY_LIB)?.let { applyLibFiles(it.body, it.ts, cached = true) }
        client.peek(DeskClient.KEY_READING)?.let {
            if (applyReading(it.body, it.ts, cached = true)) return@let
        }
        client.peek(DeskClient.KEY_STATS)?.let { applyStats(it.body, it.ts) }
        client.peek(DeskClient.KEY_OVERVIEW)?.let { applyOverview(it.body, it.ts, cached = true) }
        val ts = listOfNotNull(
            client.peek(DeskClient.KEY_VERSION)?.ts,
            client.peek(DeskClient.KEY_READING)?.ts,
            client.peek(DeskClient.KEY_OVERVIEW)?.ts
        ).maxOrNull() ?: 0L
        if (ts > 0) {
            lastSync = ts
            syncText.text = "缓存时间 " + stamp(ts)
            deskEmpty.visibility = View.GONE
        } else {
            deskEmpty.visibility = View.VISIBLE
        }
    }

    private fun refreshDesk(auto: Boolean) {
        if (loading) return
        loading = true
        updateConnectivity()
        applyLocalAsync()
        scope.launch {
            val version = withContext(Dispatchers.IO) { client.call("/api/version.json", DeskClient.KEY_VERSION) }
            val reading = withContext(Dispatchers.IO) {
                client.call(DeskClient.pathReading(4), DeskClient.KEY_READING)
            }
            val recent = withContext(Dispatchers.IO) { client.call(DeskClient.pathLibFiles(), DeskClient.KEY_LIB) }
            val stats = withContext(Dispatchers.IO) { client.call("/api/pdlm/unified/stats", DeskClient.KEY_STATS) }
            val overview = withContext(Dispatchers.IO) { client.call("/api/overview", DeskClient.KEY_OVERVIEW) }
            loading = false
            var newest = 0L
            var failures = 0
            var stale = 0
            var expired = false
            listOf(version, reading, recent, stats, overview).forEach {
                if ((it as? DeskClient.Outcome.Fail)?.unauthorized == true) expired = true
            }
            (version as? DeskClient.Outcome.Ok)?.let {
                applyVersion(it.body, it.ts); newest = maxOf(newest, it.ts)
                if (it.fromCache) stale++
            } ?: run { failures++ }
            val readingOk = reading as? DeskClient.Outcome.Ok
            var readingShown = false
            if (readingOk != null) {
                readingShown = applyReading(readingOk.body, readingOk.ts, readingOk.fromCache)
                newest = maxOf(newest, readingOk.ts)
                if (readingOk.fromCache) stale++
            } else {
                failures++
            }
            val recentOk = recent as? DeskClient.Outcome.Ok
            if (recentOk != null) {
                // 没有阅读进度时退回「最近文件」，别让这张卡空着。
                if (!readingShown) applyLibFiles(recentOk.body, recentOk.ts, recentOk.fromCache)
                newest = maxOf(newest, recentOk.ts)
                if (recentOk.fromCache) stale++
            } else {
                failures++
                if (!readingShown) (recent as? DeskClient.Outcome.Fail)?.let { applyRecentEmpty(it) }
            }
            (stats as? DeskClient.Outcome.Ok)?.let {
                applyStats(it.body, it.ts); newest = maxOf(newest, it.ts)
                if (it.fromCache) stale++
            } ?: run { failures++ }
            (overview as? DeskClient.Outcome.Ok)?.let {
                applyOverview(it.body, it.ts, it.fromCache); newest = maxOf(newest, it.ts)
                if (it.fromCache) stale++
            } ?: run { failures++ }
            if (newest > 0) {
                lastSync = newest
                syncText.text = "同步 " + stamp(newest)
                deskEmpty.visibility = View.GONE
            } else if (!auto) {
                host.toastText("取不到数据，先看看缓存")
            }
            // 设备自认为在线、但四个接口全都没取回新数据时，按离线处理。
            if (expired) {
                banner.visibility = View.VISIBLE
                banner.text = "登录已过期 · 点这里用网页版重新登录"
            } else if (failures >= 3 || stale >= 3) {
                banner.visibility = View.VISIBLE
                banner.text = if (lastSync > 0) "连不上站点 · 正在显示 ${stamp(lastSync)} 的缓存"
                else "连不上站点 · 还没有缓存数据"
            } else {
                updateConnectivity()
            }
        }
    }

    private fun applyVersion(body: String, ts: Long) {
        val release = DeskJson.parseRelease(body)
        releaseText.text = if (release.isBlank()) "站点已连接" else "站点 $release"
    }

    /**
     * 阅读进度卡。站点按 owner 记 doc_read_state，所以这里能拿到真实百分比；
     * 返回 false 表示这份数据是空的（新账户/全都没读过），让调用方退回最近文件。
     */
    private fun applyReading(body: String, ts: Long, cached: Boolean): Boolean {
        val items = DeskJson.parseReadingRecent(body)
        if (items.isEmpty()) return false
        recentBlock.removeAllViews()
        for (item in items) {
            val row = LinearLayout(host).apply {
                orientation = LinearLayout.VERTICAL
                background = stroked(palette.surface, palette.divider, 12)
                setPadding(dp(12), dp(10), dp(12), dp(10))
                isClickable = true
                setOnClickListener { openReadingItem(item) }
            }
            val titleRow = LinearLayout(host).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
            }
            titleRow.addView(
                tv(item.name, 15f, palette.text, true).apply {
                    maxLines = 2
                    ellipsize = TextUtils.TruncateAt.END
                },
                LinearLayout.LayoutParams(0, -2, 1f)
            )
            titleRow.addView(
                tv(stampOf(item.updatedAt), 11f, palette.muted, false),
                LinearLayout.LayoutParams(-2, -2).apply { marginStart = dp(8) }
            )
            row.addView(titleRow, LinearLayout.LayoutParams(-1, -2))

            val pct = (item.percent * 100).toInt().coerceIn(0, 100)
            val foot = LinearLayout(host).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
            }
            val ext = if (item.ext.isBlank()) "" else item.ext.uppercase()
            val bits = mutableListOf<String>()
            if (ext.isNotBlank()) bits.add(ext)
            bits.add(if (item.page > 0) "第 ${item.page} 页" else "读到 $pct%")
            bits.add(if (pct > 0) "$pct%" else "刚开始")
            foot.addView(
                tv(bits.joinToString("  ·  "), 12f, palette.muted, false),
                LinearLayout.LayoutParams(0, -2, 1f)
            )
            foot.addView(tv("继续 ›", 12f, palette.accent, true), LinearLayout.LayoutParams(-2, -2))
            row.addView(foot, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(5) })

            // 细进度条：不占高度，但一眼能看出读了多久。
            val bar = FrameLayout(host)
            val track = View(host).apply { setBackgroundColor(palette.divider) }
            val fill = View(host).apply { setBackgroundColor(palette.accent) }
            bar.addView(track, FrameLayout.LayoutParams(-1, dp(2)))
            bar.addView(
                fill,
                FrameLayout.LayoutParams(0, dp(2)).apply {
                    gravity = Gravity.START
                }
            )
            bar.post {
                val w = bar.width
                if (w > 0) {
                    (fill.layoutParams as FrameLayout.LayoutParams).width =
                        (w * (pct.coerceAtLeast(2) / 100f)).toInt()
                    fill.requestLayout()
                }
            }
            row.addView(bar, LinearLayout.LayoutParams(-1, dp(2)).apply { topMargin = dp(8) })

            recentBlock.addView(row, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(8) })
        }
        if (cached) noteCachedTs(ts)
        return true
    }

    private fun openReadingItem(item: DeskJson.ReadingItem) {
        openLibFile(
            DeskJson.LibFile(
                id = item.id,
                name = item.name,
                ext = item.ext,
                created = item.updatedAt,
                size = 0L,
                parseState = ""
            ),
            fromLib = false
        )
    }

    private fun stampOf(raw: String): String = when {
        raw.isBlank() -> ""
        raw.length >= 16 -> raw.substring(5, 16).replace('T', ' ')
        else -> raw
    }

    /** 资料库最近文件：站点首页的「继续阅读」也是这条数据，比 reading/recent 可靠。 */
    private fun applyLibFiles(body: String, ts: Long, cached: Boolean) {
        recentBlock.removeAllViews()
        val files = DeskJson.parseLibFiles(body, 4)
        if (files.isEmpty()) {
            recentBlock.addView(
                hint("资料库还没有文件，去网页版传一份"),
                LinearLayout.LayoutParams(-1, -2)
            )
            return
        }
        for (file in files) {
            val row = LinearLayout(host).apply {
                orientation = LinearLayout.VERTICAL
                background = stroked(palette.surface, palette.divider, 12)
                setPadding(dp(12), dp(10), dp(12), dp(10))
                isClickable = true
                setOnClickListener { openLibFile(file) }
            }
            row.addView(tv(file.label, 15f, palette.text, true), LinearLayout.LayoutParams(-1, -2))
            val ext = if (file.ext.isBlank()) "" else file.ext.trimStart('.').uppercase()
            val tag = when {
                file.parseState == "ready" -> "可读"
                file.parseState == "queued" || file.parseState == "running" -> "解析中"
                else -> "未解析"
            }
            row.addView(
                tv(listOf(ext, whenKb(file.size), tag, "#" + file.shortId)
                        .filter { it.isNotBlank() }.joinToString("  ·  "),
                    12f, palette.muted, false),
                LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(3) }
            )
            recentBlock.addView(row, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(8) })
        }
        if (cached) noteCachedTs(ts)
    }

    private fun whenKb(size: Long): String = when {
        size <= 0 -> ""
        size < 1024 -> "${size}B"
        size < 1024 * 1024 -> "${size / 1024}KB"
        else -> String.format(Locale.US, "%.1fMB", size / 1024.0 / 1024.0)
    }

    /** 只读已解析成文本的文件；未解析的直接送去网页版，避免出现半截内容。 */
    private fun openLibFile(file: DeskJson.LibFile, fromLib: Boolean = false) {
        if (file.parseState.isNotBlank() && file.parseState != "ready") {
            host.toastText("这份还没解析成文本，先用网页版打开")
            host.openHomeWeb()
            return
        }
        readerFromLib = fromLib
        show(Page.READER)
        readerTitle.text = file.label
        readerMeta.text = "资料库 · 解析文本"
        readerBody.text = "正在读取…"
        readerStatus.visibility = View.GONE
        scope.launch {
            val outcome = withContext(Dispatchers.IO) {
                client.call("/api/library/files/${file.id}/text", "lib-text-${file.id}")
            }
            when (outcome) {
                is DeskClient.Outcome.Ok -> {
                    val text = outcome.body.take(120_000)
                    renderBody(text)
                    readerMeta.text = "资料库 · 解析文本" +
                        (if (outcome.fromCache) " · 缓存 ${stamp(outcome.ts)}" else "") +
                        " · ${text.length} 字"
                }
                is DeskClient.Outcome.Fail -> {
                    readerBody.text = if (outcome.status == 409) {
                        "这份文件还没解析成文本，原生阅读页读不了。\n\n可以回上一页，或用网页版打开。"
                    } else {
                        "读不到这份文件的文本：${outcome.message}\n\n可以回上一页，或用网页版打开。"
                    }
                }
            }
        }
    }

    private fun applyStats(body: String, ts: Long) {
        statsBlock.removeAllViews()
        val s = DeskJson.parseStats(body)
        if (s == null || (s.items == 0 && s.memory == 0 && s.chat == 0 && s.corpus == 0)) {
            statsBlock.addView(hint("取不到索引统计"), LinearLayout.LayoutParams(-1, -2))
            return
        }
        val card = LinearLayout(host).apply {
            orientation = LinearLayout.VERTICAL
            background = stroked(palette.surface, palette.divider, 12)
            setPadding(dp(12), dp(6), dp(12), dp(6))
        }
        val rows = mutableListOf<Pair<String, String>>()
        if (s.items > 0) rows.add("档案条目" to s.items.toString())
        if (s.chunks > 0) rows.add("索引块" to s.chunks.toString())
        if (s.cards > 0) rows.add("卡片" to s.cards.toString())
        if (s.memory > 0) rows.add("记忆" to s.memory.toString())
        if (s.chat > 0) rows.add("会话" to s.chat.toString())
        if (s.corpus > 0) rows.add("语料" to s.corpus.toString())
        for ((index, row) in rows.withIndex()) {
            val line = LinearLayout(host).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(0, dp(9), 0, dp(9))
            }
            line.addView(tv(row.first, 13f, palette.muted, false), LinearLayout.LayoutParams(0, -2, 1f))
            line.addView(tv(row.second, 14f, palette.text, true), LinearLayout.LayoutParams(-2, -2))
            card.addView(line, LinearLayout.LayoutParams(-1, -2))
            if (index < rows.size - 1) card.addView(divider(), LinearLayout.LayoutParams(-1, dp(1)))
        }
        statsBlock.addView(card, LinearLayout.LayoutParams(-1, -2))
        if (s.version.isNotBlank()) {
            statsBlock.addView(
                tv("索引 ${s.version} · 缓存 " + stamp(ts), 11f, palette.muted, false).apply {
                    setPadding(dp(2), dp(6), 0, 0)
                },
                LinearLayout.LayoutParams(-1, -2)
            )
        }
    }

    private data class LocalSnap(val docs: Int, val building: Boolean, val at: Long, val err: String?)

    private fun localSnap(): LocalSnap {
        // 服务刚起来或刚被回收时 EdgeRuntime 还没 attach，这里补一次；
        // 否则首屏会误报「端侧服务未启动」，而本机库里其实已经有几万条。
        if (EdgeRuntime.index == null) runCatching { EdgeRuntime.attach(host) }
        val ix = EdgeRuntime.index ?: return LocalSnap(0, false, 0L, "端侧服务未启动")
        return LocalSnap(
            runCatching { ix.docCount() }.getOrDefault(0),
            runCatching { ix.building }.getOrDefault(false),
            runCatching { ix.syncedAt() }.getOrDefault(0L),
            runCatching { ix.buildError }.getOrNull()
        )
    }

    private fun applyLocalAsync() {
        if (!::localBlock.isInitialized) return
        scope.launch {
            val s = withContext(Dispatchers.IO) { localSnap() }
            applyLocalState(s, null)
        }
    }

    /**
     * 「端侧文库」小卡：本地有多少篇、上次什么时候同步。
     * 数字直接读 edge_index.db，不做任何网络请求，所以离线时这段也是准的。
     */
    private fun applyLocalState(s: LocalSnap, note: String?) {
        android.util.Log.i("EiDesk", "local docs=${s.docs} building=${s.building} at=${s.at} err=${s.err} note=$note")
        localBlock.removeAllViews()
        val card = LinearLayout(host).apply {
            orientation = LinearLayout.VERTICAL
            background = stroked(palette.surface, palette.divider, 12)
            setPadding(dp(12), dp(6), dp(12), dp(6))
        }
        val rows = mutableListOf<Pair<String, String>>()
        rows.add("本地可检索" to if (s.docs > 0) "${s.docs} 篇" else "空")
        rows.add("上次同步" to if (s.at > 0) stamp(s.at) else "还没同步")
        for ((index, row) in rows.withIndex()) {
            val line = LinearLayout(host).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(0, dp(9), 0, dp(9))
            }
            line.addView(tv(row.first, 13f, palette.muted, false), LinearLayout.LayoutParams(0, -2, 1f))
            line.addView(tv(row.second, 14f, palette.text, true), LinearLayout.LayoutParams(-2, -2))
            card.addView(line, LinearLayout.LayoutParams(-1, -2))
            if (index < rows.size - 1) card.addView(divider(), LinearLayout.LayoutParams(-1, dp(1)))
        }
        localBlock.addView(card, LinearLayout.LayoutParams(-1, -2))
        val caption = when {
            note != null -> note
            s.building -> "正在同步知识块…"
            s.docs == 0 && !s.err.isNullOrBlank() -> s.err
            s.docs == 0 -> "还没同步。点本节「同步」拉知识块，之后没网也能检索本地库。"
            !s.err.isNullOrBlank() -> "上次出错：" + s.err
            else -> "断网时检索会自动落到这一层。"
        }
        localBlock.addView(
            tv(caption, 11f, palette.muted, false).apply { setPadding(dp(2), dp(6), 0, 0) },
            LinearLayout.LayoutParams(-1, -2)
        )
    }

    /** 手动触发一次清单同步，再轮询本机库，让上面的数字动起来。 */
    private fun syncLocal() {
        if (!::localBlock.isInitialized) return
        applyLocalState(localSnap(), "正在连端侧服务…")
        scope.launch {
            val sent = withContext(Dispatchers.IO) {
                runCatching { EdgeClient.post("/index/sync", org.json.JSONObject()) }.isSuccess
            }
            if (!sent) {
                applyLocalState(localSnap(), "端侧服务没起来：到「端侧算力」页启动一次再来")
                return@launch
            }
            repeat(40) {
                delay(1500)
                applyLocalState(withContext(Dispatchers.IO) { localSnap() }, null)
            }
        }
    }

    private fun applyRecentEmpty(fail: DeskClient.Outcome.Fail) {
        recentBlock.removeAllViews()
        recentBlock.addView(
            hint(if (fail.unauthorized) "登录过期了，点「打开网页版」重新登录" else "离线，没有阅读记录缓存"),
            LinearLayout.LayoutParams(-1, -2)
        )
    }

    private fun applyOverview(body: String, ts: Long, cached: Boolean) {
        overviewBlock.removeAllViews()
        val data = DeskJson.parseOverview(body)
        val rows = mutableListOf<Pair<String, String>>()
        if (data.memText.isNotBlank()) rows.add("内存" to data.memText)
        if (data.diskText.isNotBlank()) rows.add("磁盘" to data.diskText)
        if (data.loadText.isNotBlank()) rows.add("负载" to data.loadText)
        if (data.uptimeText.isNotBlank()) rows.add("运行" to data.uptimeText)
        if (data.processText.isNotBlank()) rows.add("进程" to data.processText)
        if (rows.isEmpty()) {
            overviewBlock.addView(hint("服务器概览需要登录后才有数据"), LinearLayout.LayoutParams(-1, -2))
            return
        }
        val card = LinearLayout(host).apply {
            orientation = LinearLayout.VERTICAL
            background = stroked(palette.surface, palette.divider, 12)
            setPadding(dp(12), dp(6), dp(12), dp(6))
        }
        for ((index, row) in rows.withIndex()) {
            val line = LinearLayout(host).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(0, dp(9), 0, dp(9))
            }
            line.addView(tv(row.first, 13f, palette.muted, false), LinearLayout.LayoutParams(0, -2, 1f))
            line.addView(tv(row.second, 14f, palette.text, true), LinearLayout.LayoutParams(-2, -2))
            card.addView(line, LinearLayout.LayoutParams(-1, -2))
            if (index < rows.size - 1) card.addView(divider(), LinearLayout.LayoutParams(-1, dp(1)))
        }
        overviewBlock.addView(card, LinearLayout.LayoutParams(-1, -2))
        val foot = LinearLayout(host).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(dp(2), dp(6), dp(2), 0)
        }
        foot.addView(
            tv(
                (if (cached) "缓存 " else "采样 ") + stamp(ts),
                11f, palette.muted, false
            ),
            LinearLayout.LayoutParams(0, -2, 1f)
        )
        foot.addView(
            tv("刷新", 12f, palette.accent, true).apply {
                isClickable = true
                setOnClickListener { refreshDesk(auto = false) }
            },
            LinearLayout.LayoutParams(-2, -2)
        )
        overviewBlock.addView(foot, LinearLayout.LayoutParams(-1, -2))
    }

    private fun noteCachedTs(ts: Long) {
        syncText.text = "离线 · 缓存于 " + stamp(ts)
    }

    // ───────────────────────── 检索 ─────────────────────────

    private fun buildSearch(): View {
        val column = LinearLayout(host).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(palette.page)
        }
        val head = LinearLayout(host).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(8), dp(8), dp(12), dp(8))
        }
        head.addView(
            tv("‹", 24f, palette.text, false).apply {
                gravity = Gravity.CENTER
                isClickable = true
                contentDescription = "返回"
                setOnClickListener { back() }
            },
            LinearLayout.LayoutParams(dp(36), dp(40))
        )
        searchInput = EditText(host).apply {
            hint = "检索档案 · 记忆 · 会话 · 语料"
            setHintTextColor(palette.muted)
            setTextColor(palette.text)
            textSize = 15f
            typeface = bodyFont(false)
            isSingleLine = true
            background = stroked(palette.surface, palette.divider, 10)
            setPadding(dp(12), 0, dp(12), 0)
            imeOptions = EditorInfo.IME_ACTION_SEARCH
            setOnEditorActionListener { _, actionId, _ ->
                if (actionId == EditorInfo.IME_ACTION_SEARCH) {
                    submitSearch()
                    true
                } else false
            }
        }
        head.addView(searchInput, LinearLayout.LayoutParams(0, dp(44), 1f).apply { marginEnd = dp(8) })
        head.addView(
            tv("搜索", 14f, palette.onBlock, true).apply {
                gravity = Gravity.CENTER
                background = filled(palette.block, 10)
                isClickable = true
                setPadding(dp(14), dp(11), dp(14), dp(11))
                setOnClickListener { submitSearch() }
            },
            LinearLayout.LayoutParams(-2, dp(42))
        )
        column.addView(head, LinearLayout.LayoutParams(-1, -2))

        // 检索范围：默认四路融合，按需收窄到单路（网关 mode 直传）。
        modeRow = LinearLayout(host).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(dp(14), 0, dp(14), dp(6))
        }
        for ((mode, label) in MODES) {
            val cell = tv(label, 12f, palette.muted, true).apply {
                gravity = Gravity.CENTER
                setPadding(dp(13), dp(9), dp(13), dp(9))
                background = stroked(palette.surface, palette.divider, 8)
                isClickable = true
                setOnClickListener {
                    lastMode = mode
                    refreshModeChips()
                    if (lastQuery.isNotBlank()) runSearch(lastQuery, mode, reset = true)
                }
            }
            modeChips[mode] = cell
            modeRow.addView(cell, LinearLayout.LayoutParams(-2, -2).apply { marginEnd = dp(6) })
        }
        column.addView(modeRow, LinearLayout.LayoutParams(-1, -2))
        refreshModeChips()

        searchMeta = tv("", 12f, palette.muted, false).apply { setPadding(dp(16), dp(2), dp(16), dp(6)) }
        column.addView(searchMeta, LinearLayout.LayoutParams(-1, -2))

        searchStatus = tv("", 13f, palette.muted, false).apply {
            gravity = Gravity.CENTER
            setPadding(dp(24), dp(28), dp(24), dp(24))
            visibility = View.GONE
        }
        column.addView(searchStatus, LinearLayout.LayoutParams(-1, -2))

        val scroll = ScrollView(host).apply {
            isFillViewport = true
            isVerticalScrollBarEnabled = false
        }
        val listWrap = LinearLayout(host).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(12), 0, dp(12), dp(24))
        }
        searchList = LinearLayout(host).apply { orientation = LinearLayout.VERTICAL }
        listWrap.addView(searchList, LinearLayout.LayoutParams(-1, -2))
        searchMore = tv("加载更多", 14f, palette.text, true).apply {
            gravity = Gravity.CENTER
            background = stroked(palette.surface, palette.divider, 10)
            setPadding(0, dp(13), 0, dp(13))
            visibility = View.GONE
            isClickable = true
            setOnClickListener {
                if (lastQuery.isNotBlank()) runSearch(lastQuery, lastMode, reset = false)
            }
        }
        listWrap.addView(searchMore, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(4) })
        scroll.addView(listWrap, FrameLayout.LayoutParams(-1, -2))
        column.addView(scroll, LinearLayout.LayoutParams(-1, 0, 1f))
        renderSearchHint()
        return cap(column)
    }

    private fun refreshModeChips() {
        for ((mode, cell) in modeChips) {
            val on = mode == lastMode
            cell.setTextColor(if (on) palette.onBlock else palette.muted)
            cell.background = if (on) filled(palette.block, 8) else stroked(palette.surface, palette.divider, 8)
        }
    }

    /** 没有查询结果时的引导：给编号直查的例子，也留一条去网页版登录/用的路。 */
    private fun renderSearchHint() {
        searchStatus.visibility = View.VISIBLE
        searchStatus.gravity = Gravity.START
        searchStatus.text = "输入关键词，四路同时检索。\n" +
            "· 编号直查：ATT-0357、ARC-0001\n" +
            "· 档案支持 FTS 分词，语料/会话/记忆走子串匹配\n" +
            "· 结果点开是本地渲染的摘要或全文，不依赖 WebView"
        searchList.removeAllViews()
        val history = host.searchHistory()
        if (history.isNotEmpty()) {
            searchList.addView(
                tv("最近搜过", 12f, palette.muted, true).apply { setPadding(dp(24), dp(14), dp(24), dp(6)) },
                LinearLayout.LayoutParams(-1, -2)
            )
            val row = LinearLayout(host).apply {
                orientation = LinearLayout.HORIZONTAL
                setPadding(dp(22), 0, dp(22), 0)
            }
            for (q in history.take(4)) {
                val cell = tv(q, 12f, palette.muted, true).apply {
                    maxLines = 1
                    ellipsize = TextUtils.TruncateAt.END
                    setPadding(dp(12), dp(9), dp(12), dp(9))
                    background = stroked(palette.surface, palette.divider, 8)
                    isClickable = true
                    setOnClickListener {
                        searchInput.setText(q)
                        runSearch(q, lastMode, reset = true)
                    }
                }
                row.addView(cell, LinearLayout.LayoutParams(-2, -2).apply { marginEnd = dp(8) })
            }
            searchList.addView(row, LinearLayout.LayoutParams(-1, -2))
        }
        val web = tv("打开网页版检索（登录 / 高级功能）", 13f, palette.accent, true).apply {
            setPadding(dp(24), dp(16), dp(24), dp(8))
            isClickable = true
            setOnClickListener { host.openKnowWeb() }
        }
        searchList.addView(web, LinearLayout.LayoutParams(-1, -2))
    }

    private fun submitSearch() {
        val query = searchInput.text.toString().trim()
        if (query.isEmpty()) {
            host.toastText("先输入要点")
            return
        }
        host.getSystemService(InputMethodManager::class.java)?.hideSoftInputFromWindow(searchInput.windowToken, 0)
        host.pushSearchHistory(query)
        runSearch(query, lastMode, reset = true)
    }

    private fun runSearch(query: String, mode: String, reset: Boolean) {
        lastQuery = query
        lastMode = mode
        val offset = if (reset) 0 else (nextOffset ?: return)
        if (reset) {
            searchList.removeAllViews()
            nextOffset = null
            searchMore.visibility = View.GONE
            searchStatus.visibility = View.VISIBLE
            searchStatus.text = "检索中…"
            searchMeta.text = ""
            val cached = cache.read(DeskClient.keySearch(query, mode, offset))
            if (cached != null) {
                renderSearch(DeskJson.parseSearch(cached.body), cached.ts, cached = true)
            }
        }
        scope.launch {
            val outcome = withContext(Dispatchers.IO) {
                client.call(
                    DeskClient.pathSearch(query, mode, 20, offset),
                    DeskClient.keySearch(query, mode, offset)
                )
            }
            when (outcome) {
                is DeskClient.Outcome.Ok -> {
                    val parsed = DeskJson.parseSearch(outcome.body)
                    if (parsed == null) {
                        searchStatus.visibility = View.VISIBLE
                        searchStatus.text = "返回内容无法解析"
                    } else {
                        renderSearch(parsed, outcome.ts, outcome.fromCache, append = !reset)
                        if (reset && parsed.results.isEmpty()) supplementLocal(query)
                    }
                }
                is DeskClient.Outcome.Fail -> {
                    searchOffline(query, outcome)
                }
            }
        }
    }

    /**
     * 站点这条路走不通时的兜底：改查端侧索引（设计文档 A8「断网可检索本地库」）。
     * 只用词面匹配，不加载嵌入模型，冷启动也能立刻出结果。
     */
    private fun searchOffline(query: String, why: DeskClient.Outcome.Fail) {
        if (why.unauthorized) {
            searchStatus.visibility = View.VISIBLE
            searchStatus.text = "会话过期或未登录。回桌面点「打开网页版」登录后再来检索。"
            return
        }
        val cached = cache.read(DeskClient.keySearch(query, lastMode, 0))
        if (cached != null) {
            // 有缓存就先给缓存，再叠一层端侧结果；不要因为没网把已有内容清掉
            DeskJson.parseSearch(cached.body)?.let { renderSearch(it, cached.ts, cached = true) }
        }
        searchStatus.visibility = View.VISIBLE
        searchStatus.text = if (why.status == 0) "离线，正在查端侧索引…" else "站点异常（${why.message}），改查端侧索引…"
        scope.launch {
            val hits = withContext(Dispatchers.IO) {
                runCatching { EdgeRuntime.index?.searchText(query, 20) }.getOrNull().orEmpty()
            }
            if (hits.isEmpty()) {
                searchStatus.visibility = View.VISIBLE
                searchStatus.text = if (cached != null) {
                    "以上是缓存结果。端侧索引里没有更多命中（桌面「端侧文库」可先同步一次）。"
                } else {
                    "离线，这次查询没有缓存，端侧索引也没有命中。桌面「端侧文库」同步一次就能离线检索。"
                }
                return@launch
            }
            renderLocal(query, hits, cached != null)
        }
    }

    /** 站点在线但一条没命中时，补一段端侧结果，别让用户以为库里真的没有。 */
    private fun supplementLocal(query: String) {
        scope.launch {
            val hits = withContext(Dispatchers.IO) {
                runCatching { EdgeRuntime.index?.searchText(query, 8) }.getOrNull().orEmpty()
            }
            if (hits.isEmpty()) return@launch
            if (searchList.childCount > 0) {
                searchList.addView(
                    sectionTitle("端侧索引").apply { setPadding(0, dp(12), 0, dp(6)) },
                    LinearLayout.LayoutParams(-1, -2)
                )
            }
            for (h in hits) {
                searchList.addView(localCard(h), LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(8) })
            }
        }
    }

    private fun renderLocal(query: String, hits: List<LocalHit>, hadCache: Boolean) {
        searchList.removeAllViews()
        nextOffset = null
        searchMore.visibility = View.GONE
        searchStatus.visibility = View.GONE
        searchMeta.text = "端侧索引 · ${hits.size} 条 · " + if (hadCache) "缓存 + 本地" else "离线可用"
        for (h in hits) {
            searchList.addView(localCard(h), LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(8) })
        }
    }

    private fun localCard(hit: LocalHit): View {
        val card = LinearLayout(host).apply {
            orientation = LinearLayout.VERTICAL
            background = stroked(palette.surface, palette.divider, 12)
            setPadding(dp(12), dp(11), dp(12), dp(11))
            isClickable = true
            setOnClickListener { openLocal(hit) }
        }
        card.addView(tv(hit.title.ifBlank { hit.id }, 15f, palette.text, true), LinearLayout.LayoutParams(-1, -2))
        val text = hit.body.replace(Regex("\\s+"), " ").trim()
        if (text.isNotBlank()) {
            card.addView(
                tv(text, 13f, palette.muted, false).apply {
                    maxLines = 3
                    ellipsize = TextUtils.TruncateAt.END
                    setLineSpacing(dp(3).toFloat(), 1f)
                },
                LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(5) }
            )
        }
        val chips = LinearLayout(host).apply { orientation = LinearLayout.HORIZONTAL }
        chips.addView(chip("端侧"), LinearLayout.LayoutParams(-2, -2))
        chips.addView(chip(hit.id), LinearLayout.LayoutParams(-2, -2).apply { marginStart = dp(6) })
        card.addView(chips, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(8) })
        return card
    }

    /** 端侧正文直接落屏，不发任何请求：这条路径就是给没网的时候用的。 */
    private fun openLocal(hit: LocalHit) {
        readerFromLib = false
        show(Page.READER)
        readerTitle.text = hit.title.ifBlank { hit.id }
        readerMeta.text = "端侧索引 · " + hit.id
        renderBody(hit.body)
        readerStatus.visibility = View.VISIBLE
        readerStatus.text = "端侧正文 · 无需联网"
    }

    private fun renderSearch(
        parsed: DeskJson.SearchPage?,
        ts: Long,
        cached: Boolean,
        append: Boolean = false
    ) {
        if (parsed == null) {
            searchStatus.visibility = View.VISIBLE
            searchStatus.text = "返回内容无法解析"
            return
        }
        if (!append) searchList.removeAllViews()
        searchStatus.gravity = Gravity.CENTER
        searchStatus.visibility = if (parsed.results.isEmpty()) View.VISIBLE else View.GONE
        if (parsed.results.isEmpty()) {
            searchStatus.text = if (cached) "缓存里没有这条查询的结果。" else "没有命中。换个更短的词试试。"
        }
        val totals = parsed.totals.entries.filter { it.value > 0 }
            .joinToString(" · ") { "${labelOf(it.key)} ${it.value}" }
        val meta = StringBuilder()
        meta.append("第 ${(parsed.nextOffset ?: parsed.results.size)} 条窗口 · ${parsed.results.size} 条")
        if (totals.isNotBlank()) meta.append(" · ").append(totals)
        if (parsed.elapsedMs > 0) meta.append(" · ${parsed.elapsedMs.toInt()}ms")
        if (cached) meta.append(" · 离线缓存 ").append(stamp(ts))
        if (parsed.weak) meta.append(" · 相关度不确定")
        searchMeta.text = meta.toString()

        for (item in parsed.results) {
            searchList.addView(hitCard(item), LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(8) })
        }
        nextOffset = parsed.nextOffset
        searchMore.visibility = if (parsed.nextOffset != null) View.VISIBLE else View.GONE
    }

    private fun hitCard(item: DeskJson.SearchItem): View {
        val card = LinearLayout(host).apply {
            orientation = LinearLayout.VERTICAL
            background = stroked(palette.surface, palette.divider, 12)
            setPadding(dp(12), dp(11), dp(12), dp(11))
            isClickable = true
            setOnClickListener { openReader(item) }
        }
        card.addView(tv(item.title, 15f, palette.text, true), LinearLayout.LayoutParams(-1, -2))
        if (item.excerpt.isNotBlank()) {
            card.addView(
                tv(item.excerpt, 13f, palette.muted, false).apply {
                    maxLines = 3
                    ellipsize = TextUtils.TruncateAt.END
                    setLineSpacing(dp(3).toFloat(), 1f)
                },
                LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(5) }
            )
        }
        val chips = LinearLayout(host).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        chips.addView(chip(labelOf(item.kind)), LinearLayout.LayoutParams(-2, -2))
        if (item.meta.isNotBlank() && item.meta != item.kind) {
            chips.addView(chip(item.meta), LinearLayout.LayoutParams(-2, -2).apply { marginStart = dp(6) })
        }
        if (item.hits > 1) {
            chips.addView(chip("${item.hits} 段"), LinearLayout.LayoutParams(-2, -2).apply { marginStart = dp(6) })
        }
        if (item.date.isNotBlank()) {
            chips.addView(
                tv(item.date.take(10), 11f, palette.muted, false),
                LinearLayout.LayoutParams(-2, -2).apply { marginStart = dp(8) }
            )
        }
        card.addView(chips, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(8) })
        return card
    }

    private fun labelOf(kind: String): String = when (kind) {
        "archive" -> "档案"
        "memory" -> "记忆"
        "chat" -> "会话"
        "corpus" -> "语料"
        else -> kind.ifBlank { "条目" }
    }

    private fun openReader(item: DeskJson.SearchItem) {
        if (item.id.isBlank()) {
            host.toastText("这一条没有可打开的正文")
            return
        }
        readerFromLib = false
        show(Page.READER)
        readerTitle.text = item.title
        readerMeta.text = labelOf(item.kind) + " · " + item.id
        readerStatus.setOnClickListener(null)
        readerStatus.setTextColor(palette.muted)
        if (item.id.startsWith("qq:") || item.kind == "corpus") {
            // 语料不在网关 /v1/read 的范围内（那里只开放档案库），
            // 硬发请求只会换回一条 HTTP 404 的红字。直接给检索片段，并说清楚全文在哪。
            showExcerptOnly(item.excerpt, "语料全文不在离线读取接口范围内，下面是命中片段")
            return
        }
        readerBody.text = item.excerpt
        readerStatus.visibility = View.VISIBLE
        readerStatus.text = "读取中…"
        val key = DeskClient.keyRead(item.id)
        val cached = client.peek(key)
        if (cached != null) {
            DeskJson.parseReader(cached.body)?.let { applyReader(it, cached.ts, true) }
        }
        scope.launch {
            val outcome = withContext(Dispatchers.IO) {
                client.call(DeskClient.pathRead(item.id, "l1", 60000), key)
            }
            when (outcome) {
                is DeskClient.Outcome.Ok -> {
                    val doc = DeskJson.parseReader(outcome.body)
                    if (doc == null) {
                        readerStatus.visibility = View.VISIBLE
                        readerStatus.text = "这条没有可读正文（可能只有索引）。"
                    } else {
                        applyReader(doc, outcome.ts, outcome.fromCache)
                    }
                }
                is DeskClient.Outcome.Fail -> {
                    if (outcome.status == 404 && item.excerpt.isNotBlank()) {
                        // 404 = 这类条目（语料/记忆/单条会话）不在读取接口范围内，不是真坏了。
                        showExcerptOnly(item.excerpt, "这类条目只提供命中片段，读取接口不覆盖它")
                    } else {
                        readerStatus.visibility = View.VISIBLE
                        readerStatus.text = when {
                            outcome.unauthorized -> "会话过期，请回网页版重新登录。"
                            outcome.status == 0 -> "离线，这条没有缓存正文。"
                            else -> "读取失败：${outcome.message}"
                        }
                    }
                }
            }
        }
    }

    /**
     * 只有片段、没有全文的条目：画片段，并把状态行变成去网页版的入口。
     * 比一条红色的「HTTP 404」有用，也不假装这层能读到全文。
     */
    private fun showExcerptOnly(excerpt: String, notice: String) {
        renderBody(excerpt.ifBlank { "（这一条只有索引，没有可读片段）" })
        readerStatus.visibility = View.VISIBLE
        readerStatus.setTextColor(palette.accent)
        readerStatus.text = "$notice · 点此处去网页版检索 ›"
        readerStatus.setOnClickListener { host.openKnowWeb() }
    }

    private fun applyReader(doc: DeskJson.ReaderDoc, ts: Long, cached: Boolean) {
        readerStatus.setOnClickListener(null)
        readerStatus.setTextColor(palette.muted)
        readerTitle.text = doc.title
        val meta = StringBuilder()
        if (doc.type.isNotBlank()) meta.append(doc.type).append(" · ")
        meta.append(doc.id)
        if (doc.level.isNotBlank()) meta.append(" · ").append(if (doc.level == "l1") "摘要" else "全文")
        if (doc.updated.isNotBlank()) meta.append(" · ").append(doc.updated.take(16))
        if (cached) meta.append(" · 缓存 ").append(stamp(ts))
        readerMeta.text = meta.toString()
        renderBody(doc.content.ifBlank { "（这一层没有正文）" })
        readerStatus.visibility = if (doc.truncated) View.VISIBLE else View.GONE
        readerStatus.text = "已截断到 6 万字"
        readerPage.findViewById<ScrollView>(READER_SCROLL_ID)?.scrollTo(0, 0)
    }

    // ───────────────────────── 资料库列表 ─────────────────────────

    private fun buildLib(): View {
        val column = LinearLayout(host).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(palette.page)
        }
        val head = LinearLayout(host).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(8), dp(8), dp(12), dp(4))
        }
        head.addView(
            tv("‹", 24f, palette.text, false).apply {
                gravity = Gravity.CENTER
                isClickable = true
                contentDescription = "返回"
                setOnClickListener { back() }
            },
            LinearLayout.LayoutParams(dp(36), dp(40))
        )
        val titles = LinearLayout(host).apply { orientation = LinearLayout.VERTICAL }
        titles.addView(tv("资料库", 17f, palette.text, true), LinearLayout.LayoutParams(-1, -2))
        libMeta = tv("", 11f, palette.muted, false)
        titles.addView(libMeta, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(2) })
        head.addView(titles, LinearLayout.LayoutParams(0, -2, 1f))
        head.addView(
            tv("刷新", 12f, palette.accent, true).apply {
                isClickable = true
                setPadding(dp(10), dp(10), dp(4), dp(10))
                setOnClickListener { loadLib(auto = false) }
            },
            LinearLayout.LayoutParams(-2, -2)
        )
        column.addView(head, LinearLayout.LayoutParams(-1, -2))

        libFilter = EditText(host).apply {
            hint = "按文件名过滤"
            setHintTextColor(palette.muted)
            setTextColor(palette.text)
            textSize = 14f
            typeface = bodyFont(false)
            isSingleLine = true
            background = stroked(palette.surface, palette.divider, 10)
            setPadding(dp(12), 0, dp(12), 0)
            setOnEditorActionListener { _, _, _ -> renderLib(); false }
            addTextChangedListener(object : android.text.TextWatcher {
                override fun afterTextChanged(s: android.text.Editable?) = renderLib()
                override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) = Unit
                override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) = Unit
            })
        }
        column.addView(
            libFilter,
            LinearLayout.LayoutParams(-1, dp(44)).apply {
                setMargins(dp(14), dp(4), dp(14), dp(8))
            }
        )

        val scroll = ScrollView(host).apply {
            isFillViewport = true
            isVerticalScrollBarEnabled = false
        }
        val wrap = LinearLayout(host).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(14), 0, dp(14), dp(24))
        }
        libList = LinearLayout(host).apply { orientation = LinearLayout.VERTICAL }
        wrap.addView(libList, LinearLayout.LayoutParams(-1, -2))
        scroll.addView(wrap, FrameLayout.LayoutParams(-1, -2))
        column.addView(scroll, LinearLayout.LayoutParams(-1, 0, 1f))
        return cap(column)
    }

    private fun showLib() {
        show(Page.LIB)
        if (libAll.isEmpty()) client.peek(DeskClient.KEY_LIB)?.let { applyLibSource(it.body, it.ts, cached = true) }
        if (libAll.isNotEmpty()) renderLib()
        loadLib(auto = true)
    }

    private fun loadLib(auto: Boolean) {
        libMeta.text = if (libMeta.text.isNullOrBlank()) "正在同步…" else libMeta.text
        scope.launch {
            val outcome = withContext(Dispatchers.IO) {
                client.call(DeskClient.pathLibFiles(), DeskClient.KEY_LIB)
            }
            when (outcome) {
                is DeskClient.Outcome.Ok -> applyLibSource(outcome.body, outcome.ts, outcome.fromCache)
                is DeskClient.Outcome.Fail -> {
                    if (libAll.isEmpty()) {
                        libList.removeAllViews()
                        libList.addView(
                            hint(
                                when {
                                    outcome.unauthorized -> "登录过期了，回桌面点「打开网页版」重新登录"
                                    outcome.status == 0 -> "离线，还没有资料库列表的缓存"
                                    else -> "取不到资料库：${outcome.message}"
                                }
                            ),
                            LinearLayout.LayoutParams(-1, -2)
                        )
                        libMeta.text = "未同步"
                    } else if (!auto) {
                        host.toastText("刷新失败，仍在看缓存")
                    }
                }
            }
        }
    }

    private fun applyLibSource(body: String, ts: Long, cached: Boolean) {
        libAll = DeskJson.parseLibFiles(body, 400)
        libMeta.text = buildString {
            append(libAll.size).append(" 份")
            if (cached) append(" · 缓存 ").append(stamp(ts)) else append(" · 同步 ").append(stamp(ts))
        }
        renderLib()
    }

    private fun renderLib() {
        val key = libFilter.text?.toString()?.trim()?.lowercase().orEmpty()
        val shown = if (key.isEmpty()) libAll else libAll.filter { (it.label + " " + it.name).lowercase().contains(key) }
        libList.removeAllViews()
        if (shown.isEmpty()) {
            libList.addView(
                hint(if (libAll.isEmpty()) "还没有同步到资料库列表" else "没有名字包含「$key」的文件"),
                LinearLayout.LayoutParams(-1, -2)
            )
            return
        }
        for (file in shown.take(300)) {
            val row = LinearLayout(host).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                background = stroked(palette.surface, palette.divider, 12)
                setPadding(dp(12), dp(11), dp(12), dp(11))
                isClickable = true
                setOnClickListener { openLibFile(file, fromLib = true) }
            }
            val texts = LinearLayout(host).apply { orientation = LinearLayout.VERTICAL }
            texts.addView(
                tv(file.label, 14f, palette.text, true).apply {
                    maxLines = 2
                    ellipsize = TextUtils.TruncateAt.END
                },
                LinearLayout.LayoutParams(-1, -2)
            )
            val ext = if (file.ext.isBlank()) "" else file.ext.trimStart('.').uppercase()
            val state = when {
                file.parseState == "ready" -> "可读"
                file.parseState == "queued" || file.parseState == "running" -> "解析中"
                file.parseState.isBlank() -> ""
                else -> "未解析"
            }
            texts.addView(
                tv(listOf(ext, whenKb(file.size), state, "#" + file.shortId).filter { it.isNotBlank() }.joinToString("  ·  "), 11f, palette.muted, false),
                LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(3) }
            )
            row.addView(texts, LinearLayout.LayoutParams(0, -2, 1f))
            row.addView(tv("›", 15f, palette.muted, true), LinearLayout.LayoutParams(-2, -2))
            libList.addView(row, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(7) })
        }
        if (shown.size > 300) {
            libList.addView(
                tv("只显示前 300 份，输入关键词缩小范围", 11f, palette.muted, false).apply {
                    setPadding(dp(2), dp(6), 0, 0)
                },
                LinearLayout.LayoutParams(-1, -2)
            )
        }
    }

    // ───────────────────────── 阅读 ─────────────────────────

    private fun buildReader(): View {
        val column = LinearLayout(host).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(palette.page)
        }
        val head = LinearLayout(host).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(8), dp(8), dp(12), dp(4))
        }
        head.addView(
            tv("‹", 24f, palette.text, false).apply {
                gravity = Gravity.CENTER
                isClickable = true
                contentDescription = "返回"
                setOnClickListener { back() }
            },
            LinearLayout.LayoutParams(dp(36), dp(40))
        )
        val titles = LinearLayout(host).apply { orientation = LinearLayout.VERTICAL }
        readerTitle = tv("", 16f, palette.text, true).apply {
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
        }
        titles.addView(readerTitle, LinearLayout.LayoutParams(-1, -2))
        readerMeta = tv("", 11f, palette.muted, false)
        titles.addView(readerMeta, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(2) })
        head.addView(titles, LinearLayout.LayoutParams(0, -2, 1f))
        // 正文字号两档加减，长文阅读时不用去设置里翻。
        head.addView(
            tv("A−", 13f, palette.muted, true).apply {
                gravity = Gravity.CENTER
                isClickable = true
                contentDescription = "缩小字号"
                setPadding(dp(6), 0, dp(6), 0)
                setOnClickListener { bumpReaderSize(-1f) }
            },
            LinearLayout.LayoutParams(-2, dp(40))
        )
        head.addView(
            tv("A+", 13f, palette.text, true).apply {
                gravity = Gravity.CENTER
                isClickable = true
                contentDescription = "放大字号"
                setPadding(dp(6), 0, dp(6), 0)
                setOnClickListener { bumpReaderSize(+1f) }
            },
            LinearLayout.LayoutParams(-2, dp(40))
        )
        column.addView(head, LinearLayout.LayoutParams(-1, -2))
        column.addView(divider(), LinearLayout.LayoutParams(-1, dp(1)))

        readerStatus = tv("", 12f, palette.muted, false).apply {
            setPadding(dp(16), dp(8), dp(16), dp(4))
            visibility = View.GONE
        }
        column.addView(readerStatus, LinearLayout.LayoutParams(-1, -2))

        val scroll = ScrollView(host).apply {
            id = READER_SCROLL_ID
            isFillViewport = true
            isVerticalScrollBarEnabled = false
        }
        readerBody = TextView(host).apply {
            textSize = readerSize
            typeface = bodyFont(false)
            setTextColor(palette.text)
            setLineSpacing(dp(7).toFloat(), 1.15f)
            setTextIsSelectable(true)
            setPadding(dp(18), dp(10), dp(18), dp(40))
        }
        scroll.addView(readerBody, FrameLayout.LayoutParams(-1, -2))
        column.addView(scroll, LinearLayout.LayoutParams(-1, 0, 1f))
        return cap(column)
    }

    private fun bumpReaderSize(delta: Float) {
        readerSize = (readerSize + delta).coerceIn(14f, 20f)
        readerBody.textSize = readerSize
        host.saveReaderSize(readerSize)
        // 字号变了要按新尺寸重排，标题与正文的比例才不会走形
        if (lastBody.isNotEmpty()) renderBody(lastBody)
    }

    // ───────────────────────── 公共构件 ─────────────────────────

    private fun show(target: Page) {
        page = target
        deskPage.visibility = if (target == Page.DESK) View.VISIBLE else View.GONE
        searchPage.visibility = if (target == Page.SEARCH) View.VISIBLE else View.GONE
        readerPage.visibility = if (target == Page.READER) View.VISIBLE else View.GONE
        libPage.visibility = if (target == Page.LIB) View.VISIBLE else View.GONE
    }

    private fun updateConnectivity() {
        val online = host.isOnline()
        if (online) {
            banner.visibility = View.GONE
        } else {
            banner.visibility = View.VISIBLE
            banner.text = if (lastSync > 0) "离线 · 正在显示 ${stamp(lastSync)} 的缓存" else "离线 · 还没有缓存数据"
        }
    }

    /** 摘要文件是 markdown，直接铺在 TextView 上会满屏 “##”。这里只做标题去号 + 加粗放大。 */
    /**
     * 把正文解析放后台：Markwon 解析 6 万字要一两百毫秒，主线程会掉帧。
     * bodySeq 防串台——快速连点两条时，只认最后一次。
     */
    private fun renderBody(text: String) {
        lastBody = text
        val seq = ++bodySeq
        scope.launch {
            val parsed = withContext(Dispatchers.Default) {
                runCatching { markwon.toMarkdown(text) }.getOrElse { text }
            }
            if (seq != bodySeq) return@launch
            readerBody.text = attachLinks(parsed)
            readerBody.movementMethod = LinkMovementMethod.getInstance()
            readerBody.textSize = readerSize
        }
    }

    /**
     * 正文里的链接交给 UrlPolicy 决定去向：站内地址进应用内 WebView，
     * 站外 https 走 Custom Tab，其余一律拦下。默认的 URLSpan 会直接拉起
     * 系统浏览器，等于绕过策略，所以这里换掉。
     */
    private fun attachLinks(source: CharSequence): CharSequence {
        val text: Spannable = if (source is Spannable) source else SpannableString(source)
        val spans = text.getSpans(0, text.length, URLSpan::class.java)
        for (span in spans) {
            val url = span.url ?: continue
            val start = text.getSpanStart(span)
            val end = text.getSpanEnd(span)
            val flags = text.getSpanFlags(span)
            text.removeSpan(span)
            text.setSpan(object : ClickableSpan() {
                override fun updateDrawState(ds: TextPaint) {
                    ds.color = palette.accent
                    ds.isUnderlineText = true
                }

                override fun onClick(widget: View) {
                    host.openLinkFromText(url)
                }
            }, start, end, flags)
        }
        return text
    }

    /** 纯文本也走 Markwon：不会误吃正文里的 `*` 与缩进。 */
    private fun markdown(text: String): CharSequence = markwon.toMarkdown(text)

    private fun sectionTitle(text: String): TextView = tv(text, 12f, palette.muted, true).apply {
        letterSpacing = 0.08f
        setPadding(dp(2), 0, 0, dp(7))
    }

    /** 小节标题 + 右侧动作（「全部资料 ›」这种），高度和 sectionTitle 对齐。 */
    private fun sectionHead(title: String, action: String? = null, onAction: (() -> Unit)? = null): LinearLayout {
        val row = LinearLayout(host).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(2), 0, 0, dp(7))
        }
        row.addView(
            tv(title, 12f, palette.muted, true).apply { letterSpacing = 0.08f },
            LinearLayout.LayoutParams(0, -2, 1f)
        )
        if (action != null && onAction != null) {
            row.addView(
                tv(action, 11f, palette.accent, true).apply {
                    isClickable = true
                    setPadding(dp(6), dp(2), 0, dp(6))
                    setOnClickListener { onAction() }
                },
                LinearLayout.LayoutParams(-2, -2)
            )
        }
        return row
    }

    private fun hint(text: String): TextView = tv(text, 13f, palette.muted, false).apply {
        background = stroked(palette.surfaceElevated, palette.divider, 12)
        setPadding(dp(12), dp(12), dp(12), dp(12))
    }

    private fun chip(text: String): TextView = tv(text, 11f, palette.onBlock, true).apply {
        background = filled(palette.block, 6)
        setPadding(dp(8), dp(4), dp(8), dp(4))
    }

    private fun divider(): View = View(host).apply { setBackgroundColor(palette.divider) }

    private class Quick(val glyph: String, val label: String, val action: () -> Unit)

    private fun quickRow(left: Quick, right: Quick): LinearLayout {
        val row = LinearLayout(host).apply { orientation = LinearLayout.HORIZONTAL }
        row.addView(quickCell(left), LinearLayout.LayoutParams(0, dp(66), 1f).apply { marginEnd = dp(8) })
        row.addView(quickCell(right), LinearLayout.LayoutParams(0, dp(66), 1f))
        return row
    }

    private fun quickCell(item: Quick): LinearLayout =
        LinearLayout(host).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            background = stroked(palette.surface, palette.divider, 12)
            setPadding(dp(12), 0, dp(12), 0)
            isClickable = true
            contentDescription = item.label
            setOnClickListener { item.action() }
            addView(
                tv(item.glyph, 16f, palette.text, true),
                LinearLayout.LayoutParams(dp(26), -2)
            )
            addView(tv(item.label, 14f, palette.text, true), LinearLayout.LayoutParams(-2, -2))
        }

    private fun actionRow(glyph: String, title: String, subtitle: String, action: () -> Unit): LinearLayout =
        LinearLayout(host).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            background = stroked(palette.surface, palette.divider, 12)
            setPadding(dp(12), dp(11), dp(12), dp(11))
            isClickable = true
            setOnClickListener { action() }
            addView(tv(glyph, 15f, palette.muted, true), LinearLayout.LayoutParams(dp(26), -2))
            val texts = LinearLayout(host).apply { orientation = LinearLayout.VERTICAL }
            texts.addView(tv(title, 14f, palette.text, true), LinearLayout.LayoutParams(-1, -2))
            texts.addView(tv(subtitle, 11f, palette.muted, false), LinearLayout.LayoutParams(-1, -2))
            addView(texts, LinearLayout.LayoutParams(0, -2, 1f))
        }

    private fun tv(text: String, size: Float, color: Int, medium: Boolean): TextView =
        TextView(host).apply {
            this.text = text
            textSize = size
            setTextColor(color)
            typeface = bodyFont(medium)
        }

    private fun bodyFont(medium: Boolean): Typeface =
        if (medium) host.uiMedium else Typeface.create("sans-serif", Typeface.NORMAL)

    private fun filled(color: Int, radiusDp: Int): GradientDrawable = GradientDrawable().apply {
        setColor(color)
        cornerRadius = dp(radiusDp).toFloat()
    }

    private fun stroked(fillColor: Int, strokeColor: Int, radiusDp: Int): GradientDrawable =
        GradientDrawable().apply {
            setColor(fillColor)
            setStroke(dp(1), strokeColor)
            cornerRadius = dp(radiusDp).toFloat()
        }

    /** 宽屏（平板/横屏）把内容收成 760dp 阅读列，避免字行长到失控。 */
    /**
     * 宽屏限宽：内容最多 720dp，水平居中。
     *
     * 竖屏时它等于普通铺满；横屏 / 平板上如果让每行拉满 1400dp，一行能塞 60 多个字，
     * 眼睛根本追不住行尾，所以按阅读器那一套限宽。
     */
    private fun cap(content: View, maxDp: Float = 720f): View {
        val wrap = CappedColumn(host, (maxDp * host.resources.displayMetrics.density).toInt())
        wrap.addView(content, FrameLayout.LayoutParams(-1, -1))
        return wrap
    }

    /**
     * 自己占满父宽，但把里面那一列压到 [capPx] 并水平居中。
     *
     * 不能只把自己的测量宽度改小：那样父级（ScrollView / FrameLayout）会把它按左对齐摆放，
     * 宽屏上右侧会剩一大块空白。所以这里保持自身满宽、只居中子列。
     */
    private class CappedColumn(context: Context, private val capPx: Int) : FrameLayout(context) {
        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
            val available = MeasureSpec.getSize(widthMeasureSpec)
            val target = if (available > capPx) capPx else available
            val child = getChildAt(0)
            var childHeight = 0
            if (child != null) {
                child.measure(
                    MeasureSpec.makeMeasureSpec(target, MeasureSpec.EXACTLY),
                    heightMeasureSpec
                )
                childHeight = child.measuredHeight
            }
            setMeasuredDimension(available, resolveSize(childHeight, heightMeasureSpec))
        }

        override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
            val child = getChildAt(0) ?: return
            val w = child.measuredWidth
            val left = ((r - l) - w) / 2
            child.layout(left, 0, left + w, child.measuredHeight)
        }
    }

    private fun stamp(ts: Long): String =
        SimpleDateFormat("MM-dd HH:mm", Locale.CHINA).format(Date(ts))

    private fun dp(value: Int): Int = (value * density + 0.5f).toInt()

    companion object {
        private const val READER_SCROLL_ID = 0x0E10001
        private val MODES = listOf(
            "all" to "全部",
            "corpus" to "语料",
            "archive" to "档案",
            "memory" to "记忆",
            "chat" to "会话"
        )
    }
}

