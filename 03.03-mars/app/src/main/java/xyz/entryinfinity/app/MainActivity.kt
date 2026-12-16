package xyz.entryinfinity.app
import xyz.entryinfinity.core.UrlPolicy


import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.app.Dialog
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.res.ColorStateList
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.os.Bundle
import android.os.Message
import android.os.Process
import android.os.SystemClock
import android.provider.DocumentsContract
import android.text.format.DateUtils
import android.text.format.Formatter
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.SslErrorHandler
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.Switch
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.view.WindowCompat
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.util.UUID

class MainActivity : ComponentActivity() {
    private data class DownloadRequest(val url: String, val userAgent: String?, val service: ServiceTab)

    private data class MenuEntry(
        val glyph: String,
        val title: String,
        val subtitle: String,
        val action: () -> Unit
    )

    private class TabState(val service: ServiceTab) {
        var view: WebView? = null
        var url = service.entry
        var loading = false
        var progress = 0
        var error: String? = null
        var needsDshLogin = false
    }

    private lateinit var content: FrameLayout
    /** 旋转重建外壳时复用同一个内容容器，WebView 不会因此重新加载。 */
    private var contentCache: FrameLayout? = null
    private lateinit var errorPanel: LinearLayout
    private lateinit var errorText: TextView
    private lateinit var dshLogin: Button
    private lateinit var progress: ProgressBar
    private lateinit var activeLabel: TextView
    private lateinit var bodyHost: FrameLayout
    private val tabs = ServiceTab.entries.associateWith(::TabState)
    private val tabButtons = mutableMapOf<ServiceTab, NavItem>()
    private val bottomCells = mutableMapOf<String, LinearLayout>()
    private var bottomBar: LinearLayout? = null
    private var settingsPanel: View? = null
    /** 当前打开的底部面板：旋转重建外壳前先收起来，避免停在 1920px 宽的旧尺寸上。 */
    private var openSheet: Dialog? = null
    private var selected = ServiceTab.HOME
    private val activeTab get() = tabs.getValue(selected)
    private val webView get() = activeTab.view
    private var wideLayout = false
    private var lastWideLayout = false
    /** 原生工作台。HOME/KNOW 默认走原生界面，只有点「网页版」才落回 WebView。 */
    private var desk: NativeDesk? = null
    private var nativeHost: FrameLayout? = null
    private var deskDark = false
    private var homeWebMode = false
    private var knowWebMode = false
    private var popup: WebView? = null
    private var popupOwner: TabState? = null
    private val debugBuild by lazy { applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0 }
    private var backAt = 0L
    private var chooseCallback: ValueCallback<Array<Uri>>? = null
    private var chooserOwner: TabState? = null
    private var pendingAudioRequest: PermissionRequest? = null
    private val cookies by lazy { CookieManager.getInstance() }
    private val uiRegular by lazy { resources.getFont(R.font.harmonyos_sans_sc_regular) }
    internal val uiMedium by lazy { resources.getFont(R.font.harmonyos_sans_sc_medium) }
    private val downloads by lazy { DownloadCoordinator(cookies::getCookie) }
    private val stageFile by lazy { File(cacheDir, "pending-download") }
    private var downloadJob: Job? = null
    private var awaitingSave = false
    private var downloadDialog: AlertDialog? = null
    private val records by lazy { ActivityRecords(getPreferences(MODE_PRIVATE)) }
    private var currentDownload: DownloadRecord? = null
    private var currentRequest: DownloadRequest? = null
    private val retries = linkedMapOf<String, DownloadRequest>()
    private var themeChoice = ThemeChoice.SYSTEM
    private var darkUi = false

    // ---- 端侧（r16）
    private lateinit var edge: EiEdge
    private var statusText: TextView? = null
    private var statusDot: View? = null
    private var healthBadge: TextView? = null
    private var micFab: TextView? = null
    private var wantVoice = false
    private var statusTicker: Thread? = null
    private lateinit var palette: UiAppearance
    internal var inboxRefresh: (() -> Unit)? = null

    private val inboxPicker = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) {
            InboxIngest.captureUri(this, uri, contentResolver.getType(uri), null) {
                runOnUiThread { inboxRefresh?.invoke() }
            }
        }
    }

    private var scanCallback: ((String?) -> Unit)? = null
    private val scanQr = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val text = if (result.resultCode == Activity.RESULT_OK) {
            result.data?.getStringExtra(ScanActivity.EXTRA_TEXT)
        } else null
        val cb = scanCallback
        scanCallback = null
        cb?.invoke(text)
    }

    /** 打开内置扫码页，返回二维码原文；用户取消返回 null。 */
    internal fun launchQrScan(callback: (String?) -> Unit) {
        scanCallback = callback
        runCatching { scanQr.launch(Intent(this, ScanActivity::class.java)) }
            .onFailure {
                scanCallback = null
                Toast.makeText(this, "无法打开相机：${it.message}", Toast.LENGTH_SHORT).show()
            }
    }

    private val openFiles = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val callback = chooseCallback ?: return@registerForActivityResult
        chooseCallback = null
        chooserOwner = null
        val data = result.data
        val uris = if (result.resultCode == Activity.RESULT_OK && data != null) {
            val items = data.clipData?.let { clip ->
                (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri }
            } ?: listOfNotNull(data.data)
            items.takeIf { selected ->
                selected.isNotEmpty() && selected.all { uri ->
                    uri.scheme == "content" &&
                        checkUriPermission(
                            uri, Process.myPid(), Process.myUid(), Intent.FLAG_GRANT_READ_URI_PERMISSION
                        ) == PackageManager.PERMISSION_GRANTED
                }
            }?.toTypedArray()
        } else null
        callback.onReceiveValue(uris)
    }

    private val saveFile = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        if (!awaitingSave) return@registerForActivityResult
        awaitingSave = false
        val destination = result.data?.data?.takeIf { result.resultCode == Activity.RESULT_OK && it.scheme == "content" }
        if (destination == null) {
            stageFile.delete()
            finishDownload(DownloadStatus.CANCELLED)
            toast(R.string.download_cancelled)
            return@registerForActivityResult
        }
        downloadJob = lifecycleScope.launch {
            var saved = false
            try {
                downloads.save(contentResolver, stageFile, destination)
                saved = true
                val readGrant = (result.data?.flags ?: 0) and Intent.FLAG_GRANT_READ_URI_PERMISSION != 0
                val persisted = readGrant && runCatching {
                    contentResolver.takePersistableUriPermission(destination, Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }.isSuccess
                finishDownload(DownloadStatus.SAVED, destination, persisted)
                toast(R.string.download_success)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: IOException) {
                finishDownload(DownloadStatus.FAILED, failure = R.string.download_failed)
                toast(R.string.download_failed)
            } catch (_: SecurityException) {
                finishDownload(DownloadStatus.FAILED, failure = R.string.download_failed)
                toast(R.string.download_failed)
            } finally {
                if (!saved) {
                    runCatching { DocumentsContract.deleteDocument(contentResolver, destination) }
                }
                stageFile.delete()
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        themeChoice = ThemeChoice.fromStored(getPreferences(MODE_PRIVATE).getString("theme", null))
        darkUi = themeChoice.isDark(resources.configuration)
        setTheme(if (darkUi) R.style.AppThemeDark else R.style.AppTheme)
        palette = UiAppearance.forTheme(darkUi)
        edge = EiEdge(
            this,
            { script -> runOnUiThread { webView?.evaluateJavascript(script, null) } },
            { url, _ -> requestDownload(url, webView?.settings?.userAgentString) },
            { ensureAudioPermission() }
        )
        super.onCreate(savedInstanceState)
        runCatching { EdgeClient.init(this) }
        runCatching { EdgeDaemonService.start(this) }
        // 每日自动同步端侧知识块（非计费网络 + 电量不低），不用再手动点
        runCatching { EdgeSyncWorker.schedule(this) }
        // 原生/网页的选择要跨进程重启保留，否则每次冷启动都弹回原生屏。
        getPreferences(MODE_PRIVATE).let {
            homeWebMode = it.getBoolean("home-web-mode", false)
            knowWebMode = it.getBoolean("know-web-mode", false)
        }
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowCompat.getInsetsController(window, window.decorView).apply {
            isAppearanceLightNavigationBars = !darkUi
            isAppearanceLightStatusBars = !darkUi
        }
        window.navigationBarColor = Color.TRANSPARENT
        wideLayout = useRailLayout(resources.configuration)
        lastWideLayout = wideLayout
        records.markInterrupted()
        stageFile.delete()
        createLayout()
        applyKeepScreenOn(getPreferences(MODE_PRIVATE).getBoolean("keep-screen-on", false))
        val remembered = getPreferences(MODE_PRIVATE).getString("selected-service", null)
        val startPreference = getPreferences(MODE_PRIVATE).getString("start-service", START_AUTO)
        val startTab = ServiceTab.entries.firstOrNull { it.name == startPreference }
        val initial = startTab ?: ServiceTab.entries.firstOrNull { it.name == remembered } ?: ServiceTab.HOME
        if (savedInstanceState != null || !handleIncomingLink(intent)) {
            selectTab(initial)
        }
        // 启动约 1.5 秒后检查云端新版本，不阻塞首屏
        window.decorView.postDelayed({ if (!isFinishing) AppUpdater.check(this) }, 1_500)
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (settingsPanel?.visibility == View.VISIBLE) {
                    closeSettings()
                    return
                }
                if (nativeHost?.visibility == View.VISIBLE && desk?.back() == true) return
                val view = webView
                when {
                    view?.canGoBack() == true -> {
                        activeTab.error = null
                        updateTabChrome()
                        view.goBack()
                    }
                    // 站内 SPA 路由不产生 WebView 历史，用自己记的栈兜一层
                    popShellHistory(view) -> Unit
                    selected != ServiceTab.HOME -> selectTab(ServiceTab.HOME)
                    backAt > 0 && SystemClock.elapsedRealtime() - backAt < 2_000L -> finish()
                    else -> {
                        backAt = SystemClock.elapsedRealtime()
                        toast(R.string.back_again)
                    }
                }
            }
        })
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIncomingLink(intent)
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != AUDIO_PERMISSION_REQUEST) return
        val granted = grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED
        val request = pendingAudioRequest
        pendingAudioRequest = null
        if (granted) {
            request?.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
            if (wantVoice) startVoice()
        } else {
            request?.deny()
            wantVoice = false
            if (request == null) {
                Toast.makeText(this, "没有录音权限，语音输入不可用", Toast.LENGTH_SHORT).show()
            }
        }
    }

    private fun handleIncomingLink(intent: Intent): Boolean {
        if (intent.action == Intent.ACTION_VIEW) {
            val url = intent.dataString ?: return false
            if (UrlPolicy.decide(url) != UrlPolicy.Destination.WEB_VIEW) {
                toast(R.string.incoming_link_blocked)
                return false
            }
            val target = ServiceTab.forUrl(url) ?: ServiceTab.HOME
            selectTab(target, url, replaceEntry = !target.isEntry(url))
            return true
        }
        if (intent.action != Intent.ACTION_SEND && intent.action != Intent.ACTION_SEND_MULTIPLE) return false

        val streams = incomingStreams(intent)
        val text = intent.getStringExtra(Intent.EXTRA_TEXT)?.trim().orEmpty()
        if (streams.isNotEmpty()) {
            val caption = text.takeIf { it.isNotBlank() }
            for (uri in streams) {
                InboxIngest.captureUri(this, uri, intent.type, caption) {
                    runOnUiThread { inboxRefresh?.invoke() }
                }
            }
            showInboxPanel()
            return true
        }
        if (text.isNotBlank()) {
            if (UrlPolicy.decide(text) == UrlPolicy.Destination.WEB_VIEW) {
                val target = ServiceTab.forUrl(text) ?: ServiceTab.HOME
                selectTab(target, text, replaceEntry = !target.isEntry(text))
                return true
            }
            InboxIngest.captureText(this, text) {
                runOnUiThread { inboxRefresh?.invoke() }
            }
            showInboxPanel()
            return true
        }
        toast(R.string.incoming_link_blocked)
        return false
    }

    @Suppress("DEPRECATION")
    private fun incomingStreams(intent: Intent): List<Uri> {
        val out = ArrayList<Uri>()
        intent.clipData?.let { data ->
            for (i in 0 until data.itemCount) data.getItemAt(i).uri?.let { out.add(it) }
        }
        val raw = intent.extras?.get(Intent.EXTRA_STREAM)
        when (raw) {
            is Uri -> out.add(raw)
            is String -> Uri.parse(raw)?.let { out.add(it) }
            is ArrayList<*> -> for (item in raw) {
                when (item) {
                    is Uri -> out.add(item)
                    is String -> Uri.parse(item)?.let { out.add(it) }
                }
            }
        }
        intent.data?.let { if (it !in out) out.add(it) }
        return out
    }

    @Suppress("DEPRECATION")
    private fun createLayout() {
        wideLayout = useRailLayout(resources.configuration)
        lastWideLayout = wideLayout
        tabButtons.clear()
        bottomCells.clear()
        val keptSettings = settingsPanel
        val cached = contentCache
        if (cached != null) {
            (cached.parent as? ViewGroup)?.removeView(cached)
            content = cached
        } else {
            content = buildContent()
            contentCache = content
        }
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(palette.page)
            setOnApplyWindowInsetsListener { view, insets ->
                if (Build.VERSION.SDK_INT >= 30) {
                    val space = insets.getInsets(
                        WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime()
                    )
                    view.setPadding(space.left, space.top, space.right, space.bottom)
                } else {
                    view.setPadding(0, insets.systemWindowInsetTop, 0, insets.systemWindowInsetBottom)
                }
                insets
            }
        }
        root.addView(buildTopBar(), LinearLayout.LayoutParams(-1, dp(48)))
        root.addView(View(this).apply { setBackgroundColor(palette.divider) }, LinearLayout.LayoutParams(-1, dp(1)))
        root.addView(buildStatusStrip(), LinearLayout.LayoutParams(-1, dp(22)))
        bodyHost = FrameLayout(this)
        if (wideLayout) {
            val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
            row.addView(buildRail(), LinearLayout.LayoutParams(dp(168), -1))
            row.addView(View(this).apply { setBackgroundColor(palette.divider) }, LinearLayout.LayoutParams(dp(1), -1))
            row.addView(content, LinearLayout.LayoutParams(0, -1, 1f))
            bodyHost.addView(row, FrameLayout.LayoutParams(-1, -1))
        } else {
            bodyHost.addView(content, FrameLayout.LayoutParams(-1, -1))
        }
        root.addView(bodyHost, LinearLayout.LayoutParams(-1, 0, 1f))
        // 窄屏常驻底栏：首页 / 知识库 / 书库 / DSH / 更多，其余入口都收进「更多」。
        if (!wideLayout) {
            root.addView(View(this).apply { setBackgroundColor(palette.divider) }, LinearLayout.LayoutParams(-1, dp(1)))
            val bar = buildBottomBar()
            bottomBar = bar
            root.addView(bar, LinearLayout.LayoutParams(-1, dp(56)))
        }
        // 设置面板挂在 content 上，content 被复用时它还在，别把它当成 null 丢掉
        if (keptSettings != null) {
            settingsPanel = keptSettings
            keptSettings.visibility = View.VISIBLE
            activeTab.view?.visibility = View.GONE
        }
        setContentView(root)
        refreshNavigation()
        if (isNativeMode(selected)) ensureDesk()
        applyNativeVisibility()
    }

    private fun buildTopBar(): LinearLayout {
        val bar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(10), 0, dp(6), 0)
            setBackgroundColor(palette.surface)
        }
        val mark = TextView(this).apply {
            text = getString(R.string.brand_mark)
            textSize = 18f
            typeface = uiMedium
            gravity = Gravity.CENTER
            setTextColor(palette.onBlock)
            background = rounded(palette.block, 6)
            isClickable = true
            contentDescription = getString(R.string.tab_home)
            setOnClickListener { selectTab(ServiceTab.HOME) }
        }
        bar.addView(mark, LinearLayout.LayoutParams(dp(30), dp(30)).apply { marginEnd = dp(10) })

        val titles = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_VERTICAL
        }
        titles.addView(TextView(this).apply {
            text = getString(R.string.app_name)
            textSize = 16f
            typeface = uiMedium
            setTextColor(palette.text)
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
        }, LinearLayout.LayoutParams(-2, -2))
        activeLabel = TextView(this).apply {
            textSize = 12f
            letterSpacing = 0.02f
            typeface = uiRegular
            setTextColor(palette.muted)
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
        }
        titles.addView(activeLabel, LinearLayout.LayoutParams(-2, -2))
        bar.addView(titles, LinearLayout.LayoutParams(0, -2, 1f))

        bar.addView(iconButton("↻", getString(R.string.action_refresh)) { refreshActive() })
        if (wideLayout) {
            bar.addView(iconButton("☰", getString(R.string.action_pages)) { showPageMenu() })
            bar.addView(iconButton("⋯", getString(R.string.action_more)) { showMainMenu() })
        }
        return bar
    }

    /** 手机端底部一级入口：首页 / 知识库 / 书库 / DSH / 更多（含设置与控制台）。 */
    private fun buildBottomBar(): LinearLayout {
        val bar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(2), dp(2), dp(2), dp(2))
            setBackgroundColor(palette.surface)
        }
        for (service in TAB_BAR_ORDER) {
            val cell = bottomCell(serviceGlyph(service), getString(service.label), service.name) {
                window?.decorView?.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                selectTab(service)
            }
            bar.addView(cell, LinearLayout.LayoutParams(0, -1, 1f))
        }
        val more = bottomCell("⋯", "更多", "MENU") {
            window?.decorView?.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
            showMainMenu()
        }
        bar.addView(more, LinearLayout.LayoutParams(0, -1, 1f))
        return bar
    }

    private fun bottomCell(glyph: String, label: String, slot: String, action: () -> Unit): LinearLayout {
        val cell = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            isClickable = true
            background = null
            contentDescription = label
            minimumHeight = dp(48)
            setOnClickListener { action() }
        }
        cell.addView(TextView(this).apply {
            text = glyph
            textSize = 17f
            typeface = uiMedium
            gravity = Gravity.CENTER
            setTextColor(palette.muted)
            this.tag = "glyph"
        }, LinearLayout.LayoutParams(-2, dp(21)))
        cell.addView(TextView(this).apply {
            text = label
            textSize = 12f
            typeface = uiRegular
            gravity = Gravity.CENTER
            setTextColor(palette.muted)
            this.tag = "label"
        }, LinearLayout.LayoutParams(-2, dp(15)))
        bottomCells[slot] = cell
        return cell
    }

    private fun iconButton(glyph: String, description: String, action: () -> Unit): TextView =
        TextView(this).apply {
            text = glyph
            textSize = 19f
            typeface = uiMedium
            gravity = Gravity.CENTER
            setTextColor(palette.text)
            background = buttonSurface(Color.TRANSPARENT)
            contentDescription = description
            isClickable = true
            setOnClickListener { action() }
            layoutParams = LinearLayout.LayoutParams(dp(42), dp(42)).apply { marginStart = dp(4) }
        }

    private fun buildRail(): View {
        val scroll = ScrollView(this).apply {
            setBackgroundColor(palette.surface)
            isFillViewport = true
            isVerticalScrollBarEnabled = false
        }
        val rail = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(10), dp(14), dp(10), dp(12))
        }
        rail.addView(sectionLabel(getString(R.string.services)), LinearLayout.LayoutParams(-1, dp(28)))
        // 与底栏同一顺序，避免横竖屏切换时导航顺序变形。
        for (service in TAB_BAR_ORDER) {
            val item = navItem(service)
            tabButtons[service] = item
            rail.addView(item, LinearLayout.LayoutParams(-1, dp(52)).apply { bottomMargin = dp(5) })
        }
        rail.addView(View(this).apply { setBackgroundColor(palette.divider) }, LinearLayout.LayoutParams(-1, dp(1)).apply { topMargin = dp(5) })
        val more = NavItem(this, "⋯", "更多").apply {
            setOnClickListener {
                performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                showMainMenu()
            }
        }
        rail.addView(more, LinearLayout.LayoutParams(-1, dp(52)).apply { topMargin = dp(6) })
        val settings = NavItem(this, "⚙", getString(R.string.settings)).apply {
            setOnClickListener {
                performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                openSettings()
            }
        }
        rail.addView(settings, LinearLayout.LayoutParams(-1, dp(52)).apply { topMargin = dp(6) })
        scroll.addView(rail, FrameLayout.LayoutParams(-1, -2))
        return scroll
    }

    private fun navItem(service: ServiceTab): NavItem =
        NavItem(this, serviceGlyph(service), getString(service.label)).apply {
            setOnClickListener {
                performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                selectTab(service)
            }
            setOnLongClickListener {
                performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
                showTabMenu(service)
                true
            }
        }

    private fun buildContent(): FrameLayout {
        val content = FrameLayout(this).apply { setBackgroundColor(palette.page) }
        progress = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }
        content.addView(progress, FrameLayout.LayoutParams(-1, dp(3), Gravity.TOP))
        errorText = TextView(this).apply {
            gravity = Gravity.CENTER
            textSize = 18f
            typeface = uiRegular
            setTextColor(palette.text)
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        errorPanel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(24), dp(24), dp(24), dp(24))
            setBackgroundColor(palette.page)
            addView(errorText)
            dshLogin = Button(context).apply {
                setText(R.string.dsh_sign_in)
                typeface = uiMedium
                setOnClickListener {
                    selectTab(ServiceTab.HOME, "${UrlPolicy.ENTRY}login", replaceEntry = true)
                }
            }
            addView(dshLogin)
            addView(Button(context).apply {
                setText(R.string.retry)
                typeface = uiMedium
                setOnClickListener { retry(activeTab.url) }
            })
            addView(Button(context).apply {
                setText(R.string.home)
                typeface = uiRegular
                setOnClickListener { selectTab(ServiceTab.HOME) }
            })
            visibility = View.GONE
        }
        content.addView(errorPanel, FrameLayout.LayoutParams(-1, -1))
        val fab = TextView(this).apply {
            text = "🎤"
            textSize = 20f
            gravity = Gravity.CENTER
            setTextColor(Color.WHITE)
            background = gradient(palette.accent, palette.accent2, 26)
            elevation = dp(6).toFloat()
            contentDescription = "端侧语音输入"
            isClickable = true
            visibility = View.GONE
            setOnClickListener { startVoice() }
        }
        content.addView(
            fab,
            FrameLayout.LayoutParams(dp(52), dp(52), Gravity.END or Gravity.BOTTOM).apply {
                setMargins(0, 0, dp(18), dp(26))
            }
        )
        micFab = fab
        return content
    }

    private fun refreshNavigation() {
        activeLabel?.text = getString(selected.label) + "  ·  " + getString(R.string.app_tagline)
        for ((service, item) in tabButtons) {
            item.render(this, getString(service.label), service == selected, palette, uiMedium, uiRegular)
        }
        for ((slot, cell) in bottomCells) {
            val on = slot == selected.name
            val color = if (on) palette.onBlock else palette.muted
            cell.findViewWithTag<TextView>("glyph")?.setTextColor(color)
            cell.findViewWithTag<TextView>("label")?.setTextColor(color)
            cell.background = if (on) rounded(palette.block, 0) else null
            cell.alpha = 1f
        }
    }

    private fun refreshActive() {
        if (nativeHost?.visibility == View.VISIBLE && isNativeMode(selected)) {
            desk?.refresh()
            return
        }
        val view = webView
        if (view == null) {
            loadInTab(activeTab, activeTab.url)
        } else {
            activeTab.error = null
            activeTab.loading = true
            activeTab.progress = 0
            updateTabChrome()
            view.reload()
        }
    }

    private fun useRailLayout(config: Configuration): Boolean = config.screenWidthDp >= 720

    private fun sectionLabel(text: String): TextView = TextView(this).apply {
        this.text = text
        textSize = 12f
        letterSpacing = 0.08f
        typeface = uiMedium
        setTextColor(palette.muted)
        gravity = Gravity.CENTER_VERTICAL
        setPadding(dp(8), 0, dp(8), 0)
    }

    private fun serviceGlyph(service: ServiceTab): String = when (service) {
        ServiceTab.HOME -> "⌂"
        ServiceTab.KNOW -> "∞"
        ServiceTab.DSH -> "D"
        ServiceTab.CODEX -> "</>"
        ServiceTab.CALIBRE -> "▤"
        ServiceTab.WBOS -> "W"
        ServiceTab.MEMOS -> "M"
    }

    @SuppressLint("SetJavaScriptEnabled")
    @Suppress("DEPRECATION")
    private fun createWebView(tab: TabState): WebView {
        val view = InputSafeWebView(this)
        view.setBackgroundColor(palette.page)
        view.settings.apply {
            val theme = if (darkUi) "dark" else "light"
            userAgentString = "$userAgentString EntryInfinityAndroid/3.0 WebInfinity/3.0 EntryEdge/1 EntryTheme/$theme"
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            allowFileAccessFromFileURLs = false
            allowUniversalAccessFromFileURLs = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            safeBrowsingEnabled = true
            javaScriptCanOpenWindowsAutomatically = false
            mediaPlaybackRequiresUserGesture = true
            setSupportMultipleWindows(true)
            saveFormData = false
            textZoom = 100
            setSupportZoom(false)
            setBuiltInZoomControls(false)
            useWideViewPort = true
            loadWithOverviewMode = false
            if (Build.VERSION.SDK_INT >= 33) {
                setAlgorithmicDarkeningAllowed(darkUi)
            }
        }
        view.fitsSystemWindows = false
        if (debugBuild) WebView.setWebContentsDebuggingEnabled(true)
        view.addJavascriptInterface(edge.js, "EI")
        view.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
        cookies.setAcceptCookie(true)
        cookies.setAcceptThirdPartyCookies(view, true)
        view.webViewClient = pageClient(tab)
        view.webChromeClient = chromeClient(tab)
        view.setDownloadListener { url, userAgent, _, _, _ ->
            if (tab === activeTab && tab.view === view) requestDownload(url, userAgent)
        }
        tab.view = view
        view.visibility = if (tab === activeTab) View.VISIBLE else View.GONE
        content.addView(view, 0, FrameLayout.LayoutParams(-1, -1))
        return view
    }

    private fun applyPageTheme(view: WebView) {
        view.setBackgroundColor(palette.page)
        val scheme = if (darkUi) "dark" else "light"
        view.evaluateJavascript(
            "(function(){try{document.documentElement.style.colorScheme='$scheme';" +
                "document.documentElement.setAttribute('data-web-infinity-theme','$scheme');}catch(e){}})()",
            null
        )
    }

    /** 第三方页面（书库）的轻量主题注入；DSH 由服务端 /ei-dsh.css 负责，客户端不再叠加。 */
    private fun injectServiceSkin(view: WebView, url: String) {
        if (url.contains("/harness/")) return
        val css = when {
            url.contains("/calibre/") -> WebSkin.CALIBRE
            else -> return
        }
        val escaped = css.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", " ")
        view.evaluateJavascript(
            "(function(){var id='ei-service-skin';var e=document.getElementById(id);" +
                "if(!e){e=document.createElement('style');e.id=id;" +
                "(document.head||document.documentElement).appendChild(e);}" +
                "e.textContent=\"$escaped\";})()",
            null
        )
    }

    private fun selectTab(service: ServiceTab, url: String? = null, replaceEntry: Boolean = false) {
        if (!service.available) {
            toast(R.string.service_unavailable)
            return
        }
        if (settingsPanel?.visibility == View.VISIBLE) hideSettings()
        val previous = activeTab
        selected = service
        if (previous !== activeTab) previous.view?.visibility = View.GONE
        // 有明确目标地址 = 要看网页，原生优先在这里让位，免得点了链接还停在原生屏。
        if (url != null) {
            if (service == ServiceTab.HOME) homeWebMode = true
            if (service == ServiceTab.KNOW) knowWebMode = true
        }
        if (url == null && isNativeMode(service)) {
            // 不建 WebView、不发请求：原生界面自己从 /api/* 取数据。
            activeTab.view?.visibility = View.GONE
            backAt = 0L
            refreshNavigation()
            micFab?.visibility = View.GONE
            getPreferences(MODE_PRIVATE).edit().putString("selected-service", service.name).apply()
            ensureDesk()
            if (service == ServiceTab.HOME) desk?.showDesk() else desk?.openSearch(focus = false)
            updateTabChrome()
            return
        }
        val tab = activeTab
        val existing = tab.view
        val view = existing ?: createWebView(tab)
        view.visibility = View.VISIBLE
        backAt = 0L
        refreshNavigation()
        micFab?.visibility = if (service == ServiceTab.KNOW) View.VISIBLE else View.GONE
        getPreferences(MODE_PRIVATE).edit().putString("selected-service", service.name).apply()
        if (existing == null || (url != null && (replaceEntry || (url != tab.url && !service.isEntry(url))))) {
            loadInTab(tab, url ?: tab.url)
        } else {
            updateTabChrome()
        }
    }

    private fun isNativeMode(service: ServiceTab): Boolean = when (service) {
        ServiceTab.HOME -> !homeWebMode
        ServiceTab.KNOW -> !knowWebMode
        else -> false
    }

    /** 原生界面独占内容区时，WebView 与语音浮标都必须让位，否则会盖在上面。 */
    private fun applyNativeVisibility() {
        val host = nativeHost ?: return
        val want = isNativeMode(selected) && settingsPanel?.visibility != View.VISIBLE
        host.visibility = if (want) View.VISIBLE else View.GONE
        if (want) {
            activeTab.view?.visibility = View.GONE
            micFab?.visibility = View.GONE
        }
    }

    private fun ensureDesk() {
        val host = nativeHost ?: FrameLayout(this).also {
            it.setBackgroundColor(palette.page)
            nativeHost = it
            content.addView(it, FrameLayout.LayoutParams(-1, -1))
        }
        if (desk != null && deskDark == darkUi) {
            host.visibility = View.VISIBLE
            return
        }
        desk?.dispose()
        val fresh = NativeDesk(this)
        desk = fresh
        deskDark = darkUi
        host.removeAllViews()
        host.addView(fresh.view, FrameLayout.LayoutParams(-1, -1))
        host.visibility = View.VISIBLE
    }

    internal fun showNativeDesk() {
        homeWebMode = false
        knowWebMode = false
        saveWebMode()
        selectTab(ServiceTab.HOME)
    }

    private fun loadInTab(tab: TabState, url: String) {
        if (UrlPolicy.decide(url) != UrlPolicy.Destination.WEB_VIEW) return
        tab.url = url
        tab.error = null
        tab.needsDshLogin = false
        tab.progress = 0
        tab.loading = true
        (tab.view ?: createWebView(tab)).loadUrl(url)
        if (tab === activeTab) updateTabChrome()
    }

    private fun updateTabChrome() {
        if (settingsPanel?.visibility == View.VISIBLE) {
            progress.visibility = View.GONE
            errorPanel.visibility = View.GONE
            return
        }
        if (nativeHost?.visibility == View.VISIBLE) {
            progress.visibility = View.GONE
            errorPanel.visibility = View.GONE
            return
        }
        val tab = activeTab
        progress.progress = tab.progress
        progress.visibility = if (tab.loading && tab.error == null) View.VISIBLE else View.GONE
        errorText.text = tab.error
        dshLogin.visibility = if (tab.needsDshLogin) View.VISIBLE else View.GONE
        errorPanel.visibility = if (tab.error != null) View.VISIBLE else View.GONE
    }

    /**
     * 站内 SPA 换页（列表 → 详情）不写 WebView 历史，系统返回会直接退出应用。
     * 这里按标签各记一条 URL 栈，canGoBack() 为 false 时兜底。
     */
    private val shellHistory = mutableMapOf<ServiceTab, ArrayDeque<String>>()

    private fun recordShellHistory(tab: TabState, url: String?) {
        if (url.isNullOrBlank() || url.startsWith("about:") || url == "data:,") return
        val stack = shellHistory.getOrPut(tab.service) { ArrayDeque() }
        if (stack.lastOrNull() == url) return
        stack.addLast(url)
        while (stack.size > 40) stack.removeFirst()
    }

    private fun popShellHistory(view: WebView?): Boolean {
        if (view == null) return false
        val stack = shellHistory[activeTab.service] ?: return false
        val current = view.url
        while (stack.isNotEmpty() && stack.last() == current) stack.removeLast()
        val prev = stack.lastOrNull() ?: return false
        view.loadUrl(prev)
        return true
    }

    private fun pageClient(tab: TabState): WebViewClient = object : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (!request.isForMainFrame) return false
            val url = request.url.toString()
            if (routeNavigation(url, tab === activeTab)) return true
            if (tab === activeTab && request.hasGesture() && !request.isRedirect && request.method == "GET") {
                val target = ServiceTab.forUrl(url)
                if (target != null && target != tab.service) {
                    selectTab(target, url)
                    return true
                }
            }
            return false
        }

        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            if (request.method == "GET" && UrlPolicy.decide(request.url.toString()) == UrlPolicy.Destination.WEB_VIEW) {
                val font = when (request.url.encodedPath + "?" + request.url.encodedQuery) {
                    "/harmonyos-sans-sc-regular.ttf?v=297b0884" -> R.font.harmonyos_sans_sc_regular
                    "/harmonyos-sans-sc-medium.ttf?v=6ed1553e" -> R.font.harmonyos_sans_sc_medium
                    else -> null
                }
                if (font != null) {
                    return WebResourceResponse("font/ttf", null, resources.openRawResource(font))
                }
            }
            if (debugBuild && request.isForMainFrame && request.method == "GET" &&
                request.url.toString() == FILE_TEST_URL
            ) {
                return WebResourceResponse(
                    "text/html", "UTF-8", assets.open("file-chooser-test.html")
                )
            }
            if (!request.isForMainFrame || UrlPolicy.decide(request.url.toString()) == UrlPolicy.Destination.WEB_VIEW) {
                return null
            }
            // POST navigations can bypass shouldOverrideUrlLoading. Never forward their bodies.
            view.post { if (view === webView) toast(R.string.external_blocked) }
            return emptyResponse()
        }

        override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) {
            if (UrlPolicy.decide(url) != UrlPolicy.Destination.WEB_VIEW) {
                view.stopLoading()
                routeNavigation(url, tab === activeTab)
                return
            }
            tab.url = url
            tab.progress = 0
            tab.loading = true
            tab.error = null
            tab.needsDshLogin = false
            recordShellHistory(tab, url)
            if (tab === activeTab) {
                backAt = 0
                updateTabChrome()
            }
        }

        override fun onPageFinished(view: WebView, url: String) {
            tab.loading = false
            applyPageTheme(view)
            injectServiceSkin(view, url)
            installBridge(view)
            if (tab === activeTab) updateTabChrome()
            if (tab.error == null && view.url == url) records.addVisit(url, System.currentTimeMillis())
            cookies.flush()
        }

        override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) {
            if (!isReload) recordShellHistory(tab, url)
            if (!isReload && !tab.loading && tab.error == null && tab === activeTab) {
                records.addVisit(url, System.currentTimeMillis())
            }
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (!request.isForMainFrame || UrlPolicy.decide(request.url.toString()) != UrlPolicy.Destination.WEB_VIEW) return
            val connected = getSystemService(ConnectivityManager::class.java).activeNetwork != null
            val baseMessage = when {
                !connected -> R.string.offline
                error.errorCode == WebViewClient.ERROR_TIMEOUT -> R.string.timeout
                else -> R.string.network_error
            }
            showError(
                tab,
                getString(
                    R.string.error_detail_format,
                    getString(baseMessage),
                    error.description,
                    error.errorCode,
                    request.url.toString()
                )
            )
        }

        override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
            if (!request.isForMainFrame || UrlPolicy.decide(request.url.toString()) != UrlPolicy.Destination.WEB_VIEW) return
            val target = ServiceTab.forUrl(request.url.toString())
            if (target == ServiceTab.DSH && response.statusCode in 502..504) {
                // /dsh 的 503 页面自带自动重试，交给 WebView 展示，避免 App 用静态错误页盖住它。
                tab.error = null
                tab.loading = false
                if (tab === activeTab) updateTabChrome()
                return
            }
            val service = (target != null && target != ServiceTab.HOME) || tab.service != ServiceTab.HOME
            when (response.statusCode) {
                401 -> if (target == ServiceTab.DSH) {
                    showError(tab, R.string.dsh_auth)
                } else {
                    showError(tab, if (service) R.string.service_auth else R.string.access_denied)
                }
                403 -> showError(tab, if (service) R.string.service_auth else R.string.access_denied)
                404 -> if (target == ServiceTab.DSH) {
                    showError(tab, R.string.dsh_route_error)
                } else {
                    showError(tab, R.string.http_error, response.statusCode)
                }
                in 500..599 -> showError(tab, R.string.server_error)
                else -> showError(tab, R.string.http_error, response.statusCode)
            }
        }

        override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
            handler.cancel()
            if (error.url == tab.url) showError(tab, R.string.tls_error)
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            content.removeView(view)
            view.destroy()
            tab.view = null
            tab.url = tab.service.entry
            if (popupOwner === tab) closePopup()
            if (chooserOwner === tab) {
                chooseCallback?.onReceiveValue(null)
                chooseCallback = null
                chooserOwner = null
            }
            showError(tab, R.string.render_error)
            return true
        }
    }

    private fun chromeClient(tab: TabState): WebChromeClient = object : WebChromeClient() {
        override fun onProgressChanged(view: WebView, newProgress: Int) {
            tab.progress = newProgress
            if (newProgress == 100) tab.loading = false
            if (tab === activeTab) updateTabChrome()
        }

        override fun onPermissionRequest(request: PermissionRequest) {
            if (tab !== activeTab) {
                request.deny()
                return
            }
            if (!request.resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) {
                request.deny()
                return
            }
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
            } else {
                pendingAudioRequest = request
                requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), AUDIO_PERMISSION_REQUEST)
            }
        }

        override fun onShowFileChooser(
            view: WebView,
            callback: ValueCallback<Array<Uri>>,
            params: FileChooserParams
        ): Boolean {
            if (tab !== activeTab || chooseCallback != null) {
                callback.onReceiveValue(null)
                return true
            }
            chooseCallback = callback
            chooserOwner = tab
            val accept = params.acceptTypes.filter { '/' in it }
            val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = accept.singleOrNull() ?: "*/*"
                if (accept.size > 1) putExtra(Intent.EXTRA_MIME_TYPES, accept.toTypedArray())
                putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
            }
            try {
                openFiles.launch(intent)
            } catch (_: ActivityNotFoundException) {
                chooseCallback = null
                chooserOwner = null
                callback.onReceiveValue(null)
                toast(R.string.choose_failed)
            }
            return true
        }

        override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean {
            if (tab !== activeTab || !isUserGesture || popup != null ||
                UrlPolicy.decide(tab.url) != UrlPolicy.Destination.WEB_VIEW
            ) {
                return false
            }
            val transport = resultMsg.obj as? WebView.WebViewTransport ?: return false
            val capture = WebView(this@MainActivity).apply {
                settings.blockNetworkLoads = true
                settings.allowFileAccess = false
                settings.allowContentAccess = false
            }
            popup = capture
            popupOwner = tab
            capture.webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    if (request.isForMainFrame) captureTarget(view, request.url.toString())
                    return true
                }

                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
                    if (request.isForMainFrame) captureTarget(view, request.url.toString())
                    return emptyResponse()
                }

                override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) {
                    if (url != "about:blank") captureTarget(view, url)
                }

                override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                    if (popup === view) closePopup()
                    return true
                }
            }
            transport.webView = capture
            resultMsg.sendToTarget()
            content.postDelayed({
                if (popup === capture) {
                    closePopup()
                    if (tab === activeTab) toast(R.string.window_failed)
                }
            }, 3_000)
            return true
        }
    }

    private fun captureTarget(capture: WebView, url: String) {
        content.post {
            if (popup !== capture) return@post
            val source = popupOwner
            closePopup()
            if (source !== activeTab || routeNavigation(url, true)) return@post
            val target = ServiceTab.forUrl(url)
            if (target != null && target != activeTab.service) selectTab(target, url)
            else loadInTab(activeTab, url)
        }
    }

    private fun closePopup() {
        val capture = popup
        popup = null
        popupOwner = null
        capture?.destroy()
    }

    private fun emptyResponse() = WebResourceResponse(
        "text/plain", "UTF-8", 403, "Blocked", emptyMap(), ByteArrayInputStream(ByteArray(0))
    )

    private fun routeNavigation(url: String, interactive: Boolean): Boolean {
        when (UrlPolicy.decide(url)) {
            UrlPolicy.Destination.WEB_VIEW -> return false
            UrlPolicy.Destination.CUSTOM_TAB -> if (interactive) openBrowser(url)
            UrlPolicy.Destination.BLOCKED -> if (interactive) toast(R.string.external_blocked)
        }
        return true
    }

    private fun openBrowser(url: String) {
        val destination = UrlPolicy.decide(url)
        if (destination == UrlPolicy.Destination.BLOCKED) return
        val uri = Uri.parse(url)
        if (destination == UrlPolicy.Destination.WEB_VIEW) {
            val browser = Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE)
            try {
                startActivity(Intent.createChooser(browser, null).putExtra(
                    Intent.EXTRA_EXCLUDE_COMPONENTS,
                    arrayOf(componentName)
                ))
            } catch (_: ActivityNotFoundException) {
                toast(R.string.browser_unavailable)
            }
            return
        }
        try {
            CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(this, uri)
        } catch (_: ActivityNotFoundException) {
            try {
                startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE))
            } catch (_: ActivityNotFoundException) {
                toast(R.string.browser_unavailable)
            }
        }
    }

    private fun showError(tab: TabState, message: Int, vararg arguments: Any) {
        showError(tab, getString(message, *arguments), message == R.string.dsh_auth)
    }

    private fun showError(tab: TabState, message: String, needsDshLogin: Boolean = false) {
        tab.error = message
        tab.needsDshLogin = needsDshLogin
        tab.loading = false
        if (tab === activeTab) updateTabChrome()
    }

    private fun retry(url: String) {
        loadInTab(activeTab, url)
    }

    private fun showOptions(title: Int, actions: List<Pair<Int, () -> Unit>>) {
        AlertDialog.Builder(this)
            .setTitle(title)
            .setItems(actions.map { getString(it.first) }.toTypedArray()) { _, index -> actions[index].second() }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    private fun showMainMenu() {
        var dialog: Dialog? = null
        val sheet = sheetShell("控制台")
        sheet.addView(TextView(this).apply {
            text = "常用功能优先显示，其余按用途分组。"
            textSize = 12f
            typeface = uiRegular
            setTextColor(palette.muted)
            setPadding(dp(8), 0, dp(8), dp(8))
        }, LinearLayout.LayoutParams(-1, -2))

        fun addGroup(glyph: String, title: String, subtitle: String, entries: List<MenuEntry>) {
            sheet.addView(sheetNavRow(glyph, title, subtitle) {
                dialog?.dismiss()
                showSubMenu(title, entries)
            })
        }

        val quick = listOf(
            MenuEntry("⌕", "资料检索", "私有档案 · 全文与引用", { selectTab(ServiceTab.KNOW) }),
            MenuEntry("✦", "云端问答", "对档案提问，回答带原文", ::showAskPanel),
            MenuEntry("⇩", "收件箱", "分享内容自动解析入库", ::showInboxPanel),
            MenuEntry("⛨", "离线应急包", "关键文档留存，断网可读", ::showVaultPanel),
            MenuEntry("⬢", "端侧算力", "本地模型 / 检索 / 摘要", ::showComputePanel),
            MenuEntry("▤", "服务器值班", "状态总览与只读命令", ::showOpsPanel)
        )
        sheet.addView(sheetGroupLabel("常用"))
        sheet.addView(sheetQuickGrid(quick) {
            dialog?.dismiss()
            it.action()
        })

        sheet.addView(sheetGroupLabel("按用途分组"))
        addGroup("▤", "页面", "书库与其他站点 · 当前 " + getString(selected.label),
            PAGE_TABS.filter { it != ServiceTab.HOME && it != ServiceTab.KNOW && it != ServiceTab.DSH }
                .map { MenuEntry(serviceGlyph(it), getString(it.label), serviceDescription(it), { selectTab(it) }) })
        addGroup("◈", "设备与同步", "配对 · 接力 · 语音与离线队列", listOf(
            MenuEntry("⌂", "原生工作台", "不依赖网页的首屏 · 断网也能看", ::showNativeDesk),
            MenuEntry("⌁", "端侧配对", "本机凭证 · 二维码 · 换机重置", ::showDevicePanel),
            MenuEntry("⇄", "跨设备接力", "同一账号下的设备互传文字", ::showRelayPanel),
            MenuEntry("◈", "端侧面板", "服务器探测 · 语音 · 离线队列", ::showEdgePanel)
        ))
        addGroup("↗", "页面工具", "当前页面 · 下载 · 历史", listOf(
            MenuEntry("↗", getString(R.string.action_share), currentUrlForUi(), ::shareCurrent),
            MenuEntry("⧉", getString(R.string.action_copy), currentUrlForUi(), ::copyCurrent),
            MenuEntry("◎", getString(R.string.action_open_browser), UrlPolicy.HOST, ::openCurrentInBrowser),
            MenuEntry("↓", getString(R.string.downloads_title), null ?: "", ::showDownloads),
            MenuEntry("◷", getString(R.string.history_title), "", ::showHistory)
        ))
        addGroup("⚙", "设置与维护", "版本 · 外观 · 辅助阅读", listOf(
            MenuEntry("⚙", getString(R.string.settings), getString(R.string.settings_menu_hint), ::openSettings),
            MenuEntry("⟳", "检查更新", "当前 ${BuildConfig.VERSION_NAME} · 从云端拉取新版本", {
                AppUpdater.check(this, manual = true)
            }),
            MenuEntry("🔈", "朗读剪贴板", "用本机 TTS 读当前剪贴板", ::speakClipboard)
        ))
        dialog = showBottomSheet(sheet)
    }

    private fun showSubMenu(title: String, entries: List<MenuEntry>) {
        var dialog: Dialog? = null
        val sheet = sheetShell(title)
        entries.forEach { entry ->
            sheet.addView(sheetRow(entry.glyph, entry.title, entry.subtitle, false) {
                dialog?.dismiss()
                entry.action()
            })
        }
        dialog = showBottomSheet(sheet)
    }

    private fun sheetGroupLabel(text: String): TextView = TextView(this).apply {
        this.text = text
        textSize = 12f
        typeface = uiMedium
        setTextColor(palette.muted)
        letterSpacing = 0.08f
        setPadding(dp(8), dp(12), dp(8), dp(4))
    }

    private fun sheetNavRow(glyph: String, title: String, subtitle: String, action: () -> Unit): View {
        val row = sheetRow(glyph, title, subtitle, false, action) as LinearLayout
        row.addView(TextView(this).apply {
            text = "›"
            textSize = 18f
            setTextColor(palette.muted)
            gravity = Gravity.CENTER
        }, LinearLayout.LayoutParams(dp(24), -2).apply { marginStart = dp(4) })
        return row
    }

    private fun sheetQuickGrid(entries: List<MenuEntry>, onPick: (MenuEntry) -> Unit): LinearLayout {
        val grid = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        entries.chunked(2).forEach { pair ->
            val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
            pair.forEachIndexed { index, entry ->
                row.addView(sheetQuickCard(entry) { onPick(entry) }, LinearLayout.LayoutParams(0, -2, 1f).apply {
                    if (index == 0 && pair.size > 1) marginEnd = dp(8)
                })
            }
            if (pair.size == 1) {
                row.addView(View(this), LinearLayout.LayoutParams(0, -2, 1f))
            }
            grid.addView(row, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(8) })
        }
        return grid
    }

    private fun sheetQuickCard(entry: MenuEntry, action: () -> Unit): LinearLayout =
        LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(12), dp(10), dp(12), dp(10))
            background = buttonSurface(palette.surfaceElevated)
            isClickable = true
            setOnClickListener { action() }
            addView(TextView(this@MainActivity).apply {
                text = entry.glyph
                textSize = 18f
                typeface = uiMedium
                setTextColor(palette.accent)
            }, LinearLayout.LayoutParams(-1, -2))
            addView(TextView(this@MainActivity).apply {
                text = entry.title
                textSize = 14.5f
                typeface = uiMedium
                setTextColor(palette.text)
            }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(2) })
            addView(TextView(this@MainActivity).apply {
                text = entry.subtitle
                textSize = 10.5f
                typeface = uiRegular
                setTextColor(palette.muted)
                maxLines = 2
                ellipsize = android.text.TextUtils.TruncateAt.END
            }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(2) })
        }

    private fun showTabMenu(service: ServiceTab) {
        val actions = mutableListOf<Pair<Int, () -> Unit>>(
            R.string.tab_refresh to {
                val existing = tabs.getValue(service).view
                selectTab(service)
                if (existing != null) {
                    activeTab.error = null
                    activeTab.loading = true
                    activeTab.progress = 0
                    updateTabChrome()
                    existing.reload()
                }
            },
            R.string.tab_entry to { selectTab(service, service.entry, replaceEntry = true) }
        )
        if (service != ServiceTab.HOME && tabs.getValue(service).view != null) {
            actions += R.string.tab_close to { closeServiceTab(service) }
        }
        showOptions(R.string.tab_actions, actions)
    }

    private fun closeServiceTab(service: ServiceTab) {
        val tab = tabs.getValue(service)
        if (chooserOwner === tab) return
        if (popupOwner === tab) closePopup()
        if (tab === activeTab) selectTab(ServiceTab.HOME)
        tab.view?.let {
            content.removeView(it)
            it.destroy()
        }
        tab.view = null
        tab.url = service.entry
        tab.loading = false
        tab.progress = 0
        tab.error = null
    }

    private fun showTheme() {
        val choices = ThemeChoice.entries
        showChoiceSheet(
            getString(R.string.theme_title),
            choices.map { getString(it.label) to themeDescription(it) },
            choices.indexOf(themeChoice)
        ) { index ->
            applyTheme(choices[index])
        }
    }

    private fun themeDescription(choice: ThemeChoice): String = when (choice) {
        ThemeChoice.SYSTEM -> getString(R.string.settings_theme_hint)
        ThemeChoice.LIGHT -> "冷白界面"
        ThemeChoice.DARK -> "近黑蓝界面"
    }

    private fun applyTheme(next: ThemeChoice) {
        if (next == themeChoice) return
        if (fileOperationActive()) {
            toast(R.string.theme_busy)
            return
        }
        if (next.isDark(resources.configuration) != darkUi) {
            saveTheme(next)
            Toast.makeText(this, R.string.theme_restart, Toast.LENGTH_SHORT).show()
            recreate()
        } else {
            saveTheme(next)
            Toast.makeText(this, getString(R.string.theme_applied, getString(next.label)), Toast.LENGTH_SHORT).show()
            settingsPanel?.let {
                content.removeView(it)
                settingsPanel = null
            }
            openSettings()
        }
    }

    private fun saveTheme(choice: ThemeChoice) {
        themeChoice = choice
        getPreferences(MODE_PRIVATE).edit().putString("theme", choice.name).apply()
    }

    private fun openSettings() {
        if (settingsPanel == null) {
            settingsPanel = buildSettingsPanel()
            content.addView(settingsPanel, FrameLayout.LayoutParams(-1, -1))
        }
        settingsPanel?.visibility = View.VISIBLE
        nativeHost?.visibility = View.GONE
        activeTab.view?.visibility = View.GONE
        errorPanel.visibility = View.GONE
        progress.visibility = View.GONE
    }

    private fun hideSettings() {
        if (settingsPanel?.visibility != View.VISIBLE) return
        settingsPanel?.visibility = View.GONE
        applyNativeVisibility()
        if (nativeHost?.visibility != View.VISIBLE) activeTab.view?.visibility = View.VISIBLE
        updateTabChrome()
    }

    private fun closeSettings() = hideSettings()

    private fun buildSettingsPanel(): View {
        val scroll = ScrollView(this).apply {
            isFillViewport = true
            setBackgroundColor(palette.page)
        }
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(18), dp(16), dp(18), dp(32))
        }
        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        header.addView(TextView(this).apply {
            text = getString(R.string.settings_title)
            textSize = 26f
            typeface = uiMedium
            setTextColor(palette.text)
        }, LinearLayout.LayoutParams(0, -2, 1f))
        header.addView(TextView(this).apply {
            text = getString(R.string.settings_close)
            textSize = 14f
            typeface = uiMedium
            setTextColor(palette.onSignal)
            gravity = Gravity.CENTER
            setPadding(dp(14), dp(8), dp(14), dp(8))
            background = buttonSurface(palette.signal)
            isClickable = true
            setOnClickListener { hideSettings() }
        })
        column.addView(header, LinearLayout.LayoutParams(-1, -2))
        column.addView(TextView(this).apply {
            text = getString(R.string.settings_subtitle)
            textSize = 12f
            typeface = uiRegular
            setTextColor(palette.muted)
            setPadding(0, dp(4), 0, dp(18))
        })

        column.addView(settingsSection(getString(R.string.settings_appearance)))
        val appearance = settingsCard()
        appearance.addView(settingsRow(
            getString(R.string.settings_theme),
            getString(R.string.settings_theme_hint),
            getString(themeChoice.label)
        ) { showTheme() })
        appearance.addView(settingsDivider())
        appearance.addView(settingsRow(
            getString(R.string.settings_start),
            getString(R.string.settings_start_hint),
            startPreferenceLabel()
        ) { showStartTab() })
        column.addView(appearance, LinearLayout.LayoutParams(-1, -2))

        column.addView(settingsSection(getString(R.string.settings_general)))
        val general = settingsCard()
        general.addView(settingsSwitchRow(
            getString(R.string.settings_keep_on),
            getString(R.string.settings_keep_on_hint),
            getPreferences(MODE_PRIVATE).getBoolean("keep-screen-on", false)
        ) { enabled -> applyKeepScreenOn(enabled) })
        column.addView(general, LinearLayout.LayoutParams(-1, -2))

        column.addView(settingsSection(getString(R.string.settings_data)))
        val data = settingsCard()
        data.addView(settingsRow(
            "离线工作台缓存",
            "原生首页与检索的本地快照，断网时仍能看",
            deskCacheLabel()
        ) { showDeskCache() })
        data.addView(settingsDivider())
        data.addView(settingsRow(
            getString(R.string.settings_clear_cache),
            getString(R.string.settings_clear_cache_hint),
            null
        ) { confirmClearCache() })
        data.addView(settingsDivider())
        data.addView(settingsRow(
            getString(R.string.settings_site_current),
            UrlPolicy.HOST,
            getString(R.string.action_open_browser)
        ) { openCurrentInBrowser() })
        column.addView(data, LinearLayout.LayoutParams(-1, -2))

        column.addView(settingsSection(getString(R.string.settings_about)))
        val about = settingsCard()
        about.addView(settingsRow(
            getString(R.string.app_name),
            getString(R.string.settings_about_hint),
            getString(R.string.settings_version) + " " + versionName()
        ) { showAbout() })
        about.addView(settingsDivider())
        about.addView(settingsRow(
            "字体许可",
            "HarmonyOS Sans SC · 允许在本应用内使用",
            null
        ) { showFontLicenses() })
        column.addView(about, LinearLayout.LayoutParams(-1, -2))
        // 横屏时把设置页收成一条 760dp 的阅读列，居中；竖屏保持满宽
        val host = FrameLayout(this).apply {
            setBackgroundColor(palette.page)
            addView(column, FrameLayout.LayoutParams(
                if (resources.configuration.screenWidthDp >= 720) dp(760) else -1, -2
            ).apply {
                if (resources.configuration.screenWidthDp >= 720) gravity = Gravity.CENTER_HORIZONTAL
            })
        }
        scroll.addView(host, FrameLayout.LayoutParams(-1, -2))
        return scroll
    }

    private fun settingsSection(text: String): TextView = TextView(this).apply {
        this.text = text
        textSize = 12f
        letterSpacing = 0.08f
        typeface = uiMedium
        setTextColor(palette.muted)
        setPadding(dp(4), dp(16), 0, dp(8))
    }

    private fun settingsCard(): LinearLayout = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        background = cardBackground()
        setPadding(0, dp(2), 0, dp(2))
    }

    private fun settingsDivider(): View = View(this).apply {
        setBackgroundColor(palette.divider)
        layoutParams = LinearLayout.LayoutParams(-1, dp(1)).apply { marginStart = dp(16) }
    }

    private fun settingsRow(
        title: String, subtitle: String?, value: String?, action: (() -> Unit)? = null
    ): LinearLayout {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(16), dp(13), dp(14), dp(13))
            if (action != null) {
                background = buttonSurface(Color.TRANSPARENT)
                isClickable = true
                setOnClickListener { action() }
            }
        }
        val copy = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
        }
        copy.addView(TextView(this).apply {
            text = title
            textSize = 15f
            typeface = uiMedium
            setTextColor(palette.text)
        })
        if (subtitle != null) copy.addView(TextView(this).apply {
            text = subtitle
            textSize = 12f
            typeface = uiRegular
            setTextColor(palette.muted)
            setPadding(0, dp(2), 0, 0)
        })
        row.addView(copy, LinearLayout.LayoutParams(0, -2, 1f))
        if (value != null) row.addView(TextView(this).apply {
            text = value
            textSize = 12f
            typeface = uiRegular
            setTextColor(palette.accent)
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
            setPadding(dp(8), 0, dp(4), 0)
        }, LinearLayout.LayoutParams(-2, -2))
        if (action != null) row.addView(TextView(this).apply {
            text = "›"
            textSize = 20f
            setTextColor(palette.muted)
        })
        return row
    }

    private fun settingsSwitchRow(
        title: String, subtitle: String, checked: Boolean, onChange: (Boolean) -> Unit
    ): LinearLayout {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(16), dp(10), dp(12), dp(10))
        }
        val copy = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        copy.addView(TextView(this).apply {
            text = title
            textSize = 15f
            typeface = uiMedium
            setTextColor(palette.text)
        })
        copy.addView(TextView(this).apply {
            text = subtitle
            textSize = 12f
            typeface = uiRegular
            setTextColor(palette.muted)
            setPadding(0, dp(2), 0, 0)
        })
        row.addView(copy, LinearLayout.LayoutParams(0, -2, 1f))
        val toggle = Switch(this).apply {
            isChecked = checked
            val states = arrayOf(intArrayOf(android.R.attr.state_checked), intArrayOf())
            thumbTintList = ColorStateList(states, intArrayOf(palette.accent, palette.muted))
            trackTintList = ColorStateList(states, intArrayOf(palette.accent, palette.divider))
            setOnCheckedChangeListener { _, value -> onChange(value) }
        }
        row.addView(toggle)
        return row
    }

    private fun startPreferenceLabel(): String {
        val raw = getPreferences(MODE_PRIVATE).getString("start-service", START_AUTO)
        if (raw == START_AUTO) return getString(R.string.settings_start_auto)
        return ServiceTab.entries.firstOrNull { it.name == raw }?.let { getString(it.label) }
            ?: getString(R.string.settings_start_auto)
    }

    private fun showStartTab() {
        val services = ServiceTab.entries
        val options = listOf(getString(R.string.settings_start_auto) to "跟随上次使用的服务") +
            services.map { getString(it.label) to serviceDescription(it) }
        val current = getPreferences(MODE_PRIVATE).getString("start-service", START_AUTO)
        val selectedIndex = if (current == START_AUTO) 0 else services.indexOfFirst { it.name == current } + 1
        showChoiceSheet(getString(R.string.settings_start), options, selectedIndex.coerceAtLeast(0)) { index ->
            val raw = if (index == 0) START_AUTO else services[index - 1].name
            getPreferences(MODE_PRIVATE).edit().putString("start-service", raw).apply()
            Toast.makeText(this, getString(R.string.start_saved), Toast.LENGTH_SHORT).show()
            rebuildSettingsPanel()
        }
    }

    private fun rebuildSettingsPanel() {
        val wasOpen = settingsPanel?.visibility == View.VISIBLE
        settingsPanel?.let { content.removeView(it) }
        settingsPanel = null
        if (wasOpen) openSettings()
    }

    private fun applyKeepScreenOn(enabled: Boolean) {
        getPreferences(MODE_PRIVATE).edit().putBoolean("keep-screen-on", enabled).apply()
        if (enabled) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    private fun confirmClearCache() {
        AlertDialog.Builder(this)
            .setTitle(R.string.settings_clear_cache)
            .setMessage(R.string.settings_clear_cache_hint)
            .setPositiveButton(android.R.string.ok) { _, _ ->
                tabs.values.forEach { it.view?.clearCache(true) }
                DeskCache(filesDir).clear()
                desk?.refresh()
                Toast.makeText(this, R.string.settings_cache_cleared, Toast.LENGTH_SHORT).show()
            }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    private fun showAbout() {
        AlertDialog.Builder(this)
            .setTitle(R.string.app_name)
            .setMessage(
                getString(R.string.settings_version) + " " + versionName() + "\n" +
                    "Shell: native Android WebView\n" +
                    "Site: " + UrlPolicy.ENTRY + "\n" +
                    "Theme: " + getString(themeChoice.label) + "\n" +
                    "Fonts: HarmonyOS Sans SC"
            )
            .setPositiveButton(android.R.string.ok, null)
            .show()
    }

    internal fun searchHistory(): List<String> =
        getPreferences(MODE_PRIVATE).getString("desk-queries", "").orEmpty()
            .split('\n').filter { it.isNotBlank() }.take(8)

    internal fun pushSearchHistory(query: String) {
        val q = query.trim()
        if (q.isEmpty()) return
        val next = (listOf(q) + searchHistory().filter { it != q }).take(8)
        getPreferences(MODE_PRIVATE).edit().putString("desk-queries", next.joinToString("\n")).apply()
    }

    internal fun readerSize(): Float =
        getPreferences(MODE_PRIVATE).getFloat("reader-size", 16f).coerceIn(14f, 20f)

    internal fun saveReaderSize(size: Float) {
        getPreferences(MODE_PRIVATE).edit().putFloat("reader-size", size.coerceIn(14f, 20f)).apply()
    }

    private fun deskCacheLabel(): String {
        val cache = DeskCache(filesDir)
        val kb = cache.bytes() / 1024
        return "${cache.entries()} 项 · ${kb}KB"
    }

    private fun showDeskCache() {
        val cache = DeskCache(filesDir)
        AlertDialog.Builder(this)
            .setTitle("离线工作台缓存")
            .setMessage("${deskCacheLabel()}\n\n这些是原生首页与检索结果的本地快照，断网时用来出内容。清掉后需要联网才能重新填充。")
            .setPositiveButton("清掉") { _, _ ->
                cache.clear()
                desk?.refresh()
                Toast.makeText(this, "已清掉离线缓存", Toast.LENGTH_SHORT).show()
            }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    private fun showFontLicenses() {
        AlertDialog.Builder(this)
            .setTitle("字体许可")
            .setMessage("本应用内置 HarmonyOS Sans SC 字体，仅用于界面排版。字体版权归原作者所有。")
            .setPositiveButton(android.R.string.ok, null)
            .show()
    }

    internal fun versionName(): String = runCatching {
        packageManager.getPackageInfo(packageName, 0).versionName ?: "1.0"
    }.getOrDefault("1.0")

    private fun serviceDescription(service: ServiceTab): String = when (service) {
        ServiceTab.HOME -> getString(R.string.service_home_desc)
        ServiceTab.KNOW -> getString(R.string.service_know_desc)
        ServiceTab.DSH -> getString(R.string.service_dsh_desc)
        ServiceTab.CODEX -> getString(R.string.service_codex_desc)
        ServiceTab.CALIBRE -> getString(R.string.service_calibre_desc)
        ServiceTab.WBOS -> getString(R.string.service_wbos_desc)
        ServiceTab.MEMOS -> getString(R.string.service_memos_desc)
    }

    private fun showPageMenu() {
        var dialog: Dialog? = null
        val sheet = sheetShell(getString(R.string.page_menu_title))
        for (service in PAGE_TABS) {
            val selectedRow = service == selected
            sheet.addView(sheetRow(
                serviceGlyph(service),
                getString(service.label),
                serviceDescription(service),
                selectedRow
            ) {
                dialog?.dismiss()
                selectTab(service)
            })
        }
        dialog = showBottomSheet(sheet)
    }

    private fun showChoiceSheet(
        title: String,
        options: List<Pair<String, String?>>,
        selectedIndex: Int,
        onSelect: (Int) -> Unit
    ) {
        var dialog: Dialog? = null
        val sheet = sheetShell(title)
        options.forEachIndexed { index, option ->
            val selected = index == selectedIndex
            sheet.addView(sheetRow(
                if (selected) "✓" else "○",
                option.first,
                option.second,
                selected
            ) {
                dialog?.dismiss()
                onSelect(index)
            })
        }
        dialog = showBottomSheet(sheet)
    }

    internal fun sheetShell(title: String): LinearLayout = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(14), dp(8), dp(14), dp(14))
        background = rounded(palette.surface, 0)
        addView(View(this@MainActivity).apply {
            setBackgroundColor(palette.muted)
            background = rounded(palette.muted, 2)
        }, LinearLayout.LayoutParams(dp(36), dp(4)).apply {
            gravity = Gravity.CENTER_HORIZONTAL
            topMargin = dp(2)
            bottomMargin = dp(10)
        })
        addView(TextView(this@MainActivity).apply {
            text = title
            textSize = 20f
            typeface = uiMedium
            setTextColor(palette.text)
            setPadding(dp(6), 0, dp(6), dp(10))
        }, LinearLayout.LayoutParams(-1, -2))
    }

    private fun sheetRow(
        glyph: String, title: String, subtitle: String?, selected: Boolean, action: () -> Unit
    ): View {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(8), dp(12), dp(8), dp(12))
            background = buttonSurface(if (selected) palette.selected else Color.TRANSPARENT)
            isClickable = true
            minimumHeight = dp(48)
            setOnClickListener { action() }
        }
        row.addView(TextView(this).apply {
            text = glyph
            textSize = 14f
            typeface = uiMedium
            gravity = Gravity.CENTER
            setTextColor(if (selected) palette.accent else palette.muted)
            background = rounded(if (selected) palette.selected else palette.surfaceElevated, 0)
        }, LinearLayout.LayoutParams(dp(34), dp(34)).apply { marginEnd = dp(10) })
        val copy = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        copy.addView(TextView(this).apply {
            text = title
            textSize = 15f
            typeface = if (selected) uiMedium else uiRegular
            setTextColor(palette.text)
        })
        if (subtitle != null) copy.addView(TextView(this).apply {
            text = subtitle
            textSize = 12f
            typeface = uiRegular
            setTextColor(palette.muted)
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
        })
        row.addView(copy, LinearLayout.LayoutParams(0, -2, 1f))
        return row
    }

    internal fun showBottomSheet(sheet: View): Dialog {
        val dialog = Dialog(this)
        openSheet?.let { runCatching { it.dismiss() } }
        dialog.requestWindowFeature(android.view.Window.FEATURE_NO_TITLE)
        dialog.setContentView(sheet)
        // 横屏一块 1920px 宽的卡片没法读；窄屏贴底，宽屏收成居中浮层并限宽 640dp
        val wide = resources.configuration.screenWidthDp >= 720
        val maxW = dp(640)
        dialog.window?.apply {
            setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
            setLayout(if (wide) maxW else -1, -2)
            setGravity(if (wide) Gravity.CENTER else Gravity.BOTTOM)
            addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
            setDimAmount(0.45f)
        }
        sheet.setPadding(dp(14), dp(8), dp(14), dp(20))
        dialog.setOnShowListener {
            val w = if (wide) maxW else -1
            dialog.window?.setLayout(w, -2)
            val dm = resources.displayMetrics
            val maxH = (dm.heightPixels * 0.92f).toInt()
            val lp = dialog.window?.attributes
            if (lp != null && sheet.height > maxH) {
                lp.height = maxH
                dialog.window?.attributes = lp
            }
        }
        dialog.show()
        openSheet = dialog
        dialog.setOnDismissListener { if (openSheet === dialog) openSheet = null }
        return dialog
    }

    private fun currentUrlForUi(): String = webView?.url ?: activeTab.url

    private fun shareCurrent() {
        val url = currentUrlForUi()
        val send = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_TEXT, url)
            putExtra(Intent.EXTRA_SUBJECT, getString(R.string.app_name))
        }
        try {
            startActivity(Intent.createChooser(send, getString(R.string.share_chooser)))
        } catch (_: ActivityNotFoundException) {
            toast(R.string.no_app)
        }
    }

    private fun copyCurrent() {
        val url = currentUrlForUi()
        val clipboard = getSystemService(CLIPBOARD_SERVICE) as ClipboardManager
        clipboard.setPrimaryClip(ClipData.newPlainText(getString(R.string.app_name), url))
        Toast.makeText(this, R.string.link_copied, Toast.LENGTH_SHORT).show()
    }

    private fun openCurrentInBrowser() {
        openBrowser(currentUrlForUi())
    }

    private fun fileOperationActive() =
        currentDownload != null || awaitingSave || downloadJob?.isCompleted == false || chooseCallback != null

    internal fun currentAppearance(): UiAppearance = palette

    internal fun openEntryPath(path: String) {
        if (path.isBlank()) return
        val absolute = when {
            path.startsWith("http://") || path.startsWith("https://") -> path
            path.startsWith("/") -> "https://entryinfinity.xyz$path"
            else -> "https://entryinfinity.xyz/$path"
        }
        if (UrlPolicy.decide(absolute) != UrlPolicy.Destination.WEB_VIEW) {
            openBrowser(absolute)
            return
        }
        val target = ServiceTab.forUrl(absolute) ?: ServiceTab.HOME
        selectTab(target, absolute, replaceEntry = !target.isEntry(absolute))
    }

    // ── 原生工作台需要的宿主能力 ─────────────────────────────────────────────

    internal fun openEdgeConsole() = showEdgePanel()

    internal fun openDownloadsSheet() = showDownloads()

    internal fun openAppSettings() = openSettings()

    /** 原生桌面上的「网页版」：把 HOME 交回 WebView，站点首页仍是完整入口。 */
    internal fun openHomeWeb() {
        homeWebMode = true
        saveWebMode()
        nativeHost?.visibility = View.GONE
        selectTab(ServiceTab.HOME, ServiceTab.HOME.entry, replaceEntry = true)
    }

    internal fun openKnowWeb() {
        knowWebMode = true
        saveWebMode()
        nativeHost?.visibility = View.GONE
        selectTab(ServiceTab.KNOW, ServiceTab.KNOW.entry, replaceEntry = true)
    }

    /**
     * 原生正文里点到的链接：先补成绝对地址，再按 UrlPolicy 分流。
     * 站内链接留在应用内的 WebView 里，别把用户送去外部浏览器。
     */
    internal fun openLinkFromText(raw: String) {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return
        val absolute = when {
            trimmed.startsWith("https://", true) || trimmed.startsWith("http://", true) -> trimmed
            trimmed.startsWith("/") -> UrlPolicy.ENTRY.trimEnd('/') + trimmed
            trimmed.startsWith("#") -> return
            else -> UrlPolicy.ENTRY.trimEnd('/') + "/" + trimmed
        }
        when (UrlPolicy.decide(absolute)) {
            UrlPolicy.Destination.WEB_VIEW -> {
                knowWebMode = true
                saveWebMode()
                nativeHost?.visibility = View.GONE
                selectTab(ServiceTab.KNOW, absolute, replaceEntry = true)
            }
            UrlPolicy.Destination.CUSTOM_TAB -> openBrowser(absolute)
            UrlPolicy.Destination.BLOCKED -> toast(R.string.external_blocked)
        }
    }

    private fun saveWebMode() {
        getPreferences(MODE_PRIVATE).edit()
            .putBoolean("home-web-mode", homeWebMode)
            .putBoolean("know-web-mode", knowWebMode)
            .apply()
    }

    internal fun isOnline(): Boolean {
        val manager = getSystemService(ConnectivityManager::class.java) ?: return true
        val network = manager.activeNetwork ?: return false
        val caps = manager.getNetworkCapabilities(network) ?: return false
        return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
    }

    internal fun pickInboxFile() {
        try {
            inboxPicker.launch(
                arrayOf(
                    "application/pdf",
                    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    "application/vnd.ms-excel",
                    "text/*",
                    "application/json",
                    "application/epub+zip",
                    "image/*"
                )
            )
        } catch (e: ActivityNotFoundException) {
            Toast.makeText(this, "没有可用的文件选择器", Toast.LENGTH_SHORT).show()
        }
    }

    private fun showHistory() {
        val items = records.visits().filter { it.service.available }
        val dialog = AlertDialog.Builder(this)
            .setTitle(R.string.history_title)
            .setNegativeButton(android.R.string.cancel, null)
            .setNeutralButton(if (records.historyEnabled) R.string.history_disable else R.string.history_enable) { _, _ ->
                records.historyEnabled = !records.historyEnabled
                toast(if (records.historyEnabled) R.string.history_enabled else R.string.history_paused)
                showHistory()
            }
        if (items.isEmpty()) {
            dialog.setMessage(R.string.history_empty)
        } else {
            dialog.setItems(items.map { "${visitLabel(it)}\n${formatTime(it.time)}" }.toTypedArray()) { _, index ->
                val item = items[index]
                selectTab(item.service, item.url, replaceEntry = item.url != tabs.getValue(item.service).url)
            }
            dialog.setPositiveButton(R.string.history_clear) { _, _ ->
                AlertDialog.Builder(this)
                    .setMessage(R.string.history_clear_confirm)
                    .setPositiveButton(android.R.string.ok) { _, _ -> records.clearVisits(); showHistory() }
                    .setNegativeButton(android.R.string.cancel, null)
                    .show()
            }
        }
        dialog.show()
    }

    private fun visitLabel(visit: Visit): String {
        if (visit.service != ServiceTab.HOME) return getString(visit.service.label)
        val section = when (Uri.parse(visit.url).fragment) {
            "personal" -> "个人空间"
            "overview" -> "总览"
            "files" -> "资料"
            "projects" -> "项目"
            "chat" -> "会话"
            "reading" -> "阅读室"
            "writing" -> "写作室"
            "websettings" -> "工作区设置"
            else -> when (Uri.parse(visit.url).path?.trimEnd('/')) {
                "/operations" -> "运维"
                "/search" -> "搜索"
                else -> null
            }
        }
        return if (section == null) getString(visit.service.label) else getString(R.string.history_section, section)
    }

    private fun formatTime(time: Long) = DateUtils.formatDateTime(
        this, time, DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_SHOW_TIME
    )

    private fun statusLabel(status: DownloadStatus) = getString(when (status) {
        DownloadStatus.STARTED -> R.string.download_record_started
        DownloadStatus.SAVED -> R.string.download_record_saved
        DownloadStatus.FAILED -> R.string.download_record_failed
        DownloadStatus.CANCELLED -> R.string.download_record_cancelled
        DownloadStatus.INTERRUPTED -> R.string.download_record_interrupted
        DownloadStatus.UNAVAILABLE -> R.string.download_record_unavailable
    })

    private fun showDownloads() {
        val list = records.downloads()
        val dialog = AlertDialog.Builder(this)
            .setTitle(R.string.downloads_title)
            .setNegativeButton(android.R.string.cancel, null)
        if (list.isEmpty()) dialog.setMessage(R.string.downloads_empty)
        else dialog.setItems(list.map {
            "${it.name}\n${getString(it.service.label)} · ${statusLabel(it.status)} · ${formatTime(it.time)}"
        }.toTypedArray()) { _, index -> showDownload(list[index]) }
        dialog.show()
    }

    private fun showDownload(record: DownloadRecord) {
        if (record.status == DownloadStatus.STARTED) {
            toast(R.string.download_record_in_use)
            return
        }
        val actions = mutableListOf<Pair<Int, () -> Unit>>()
        if (record.uri != null) {
            actions += R.string.download_record_open to { openDownloadedFile(record, false) }
            actions += R.string.download_record_share to { openDownloadedFile(record, true) }
        }
        val request = retries[record.id]
        if (request != null) {
            actions += R.string.download_record_retry to {
                selectTab(request.service)
                requestDownload(request.url, request.userAgent)
            }
        }
        actions += R.string.download_record_source to { selectTab(record.service) }
        actions += R.string.download_record_remove to {
            records.removeDownload(record.id)
            releaseDownloadGrant(record)
            retries.remove(record.id)
            showDownloads()
        }
        val detail = listOfNotNull(
            statusLabel(record.status), getString(record.service.label), formatTime(record.time),
            record.bytes?.let { Formatter.formatFileSize(this, it) }, record.failureMessage
        ).joinToString(" · ")
        AlertDialog.Builder(this)
            .setTitle(record.name)
            .setMessage(detail)
            .setPositiveButton(R.string.tab_actions) { _, _ -> showOptions(R.string.downloads_title, actions) }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    private fun openDownloadedFile(record: DownloadRecord, share: Boolean) {
        val uri = record.uri?.let(Uri::parse)?.takeIf { it.scheme == "content" } ?: return
        lifecycleScope.launch {
            val readable = withContext(Dispatchers.IO) {
                runCatching { contentResolver.openFileDescriptor(uri, "r")?.use { true } ?: false }
                    .getOrDefault(false)
            }
            if (!readable) {
                rememberDownload(record.copy(status = DownloadStatus.UNAVAILABLE))
                toast(R.string.download_record_unavailable)
                return@launch
            }
            if (record.status == DownloadStatus.UNAVAILABLE) rememberDownload(record.copy(status = DownloadStatus.SAVED))
            val mime = record.mime ?: "application/octet-stream"
            val intent = if (share) Intent(Intent.ACTION_SEND).setType(mime).putExtra(Intent.EXTRA_STREAM, uri)
            else Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime)
            intent.clipData = ClipData.newRawUri(record.name, uri)
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            try {
                startActivity(if (share) Intent.createChooser(intent, getString(R.string.download_record_share)) else intent)
            } catch (_: ActivityNotFoundException) {
                toast(R.string.download_no_app)
            } catch (_: SecurityException) {
                toast(R.string.download_record_unavailable)
            }
        }
    }

    private fun rememberDownload(record: DownloadRecord) {
        for (old in records.saveDownload(record)) {
            retries.remove(old.id)
            releaseDownloadGrant(old)
        }
    }

    private fun releaseDownloadGrant(record: DownloadRecord) {
        val uri = record.uri?.let(Uri::parse) ?: return
        if (record.persistentGrant && records.downloads().none { it.uri == record.uri }) {
            runCatching { contentResolver.releasePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) }
        }
    }

    private fun finishDownload(
        status: DownloadStatus, uri: Uri? = null, persisted: Boolean = false, failure: Int? = null
    ) {
        val record = currentDownload ?: return
        currentDownload = null
        val request = currentRequest
        currentRequest = null
        if (status == DownloadStatus.FAILED && request != null) {
            retries[record.id] = request
            if (retries.size > 8) retries.remove(retries.keys.first())
        }
        rememberDownload(record.copy(
            status = status, uri = uri?.toString(), persistentGrant = persisted,
            failureMessage = failure?.let { getString(it) }
        ))
    }

    private fun requestDownload(url: String, userAgent: String?) {
        if (url.startsWith("blob:", ignoreCase = true) || url.startsWith("data:", ignoreCase = true)) {
            AlertDialog.Builder(this)
                .setTitle(R.string.blob_title)
                .setMessage(R.string.blob_message)
                .setPositiveButton(R.string.open_browser) { _, _ -> openBrowser(UrlPolicy.ENTRY) }
                .setNegativeButton(android.R.string.cancel, null)
                .show()
            return
        }
        if (UrlPolicy.decide(url) != UrlPolicy.Destination.WEB_VIEW) {
            toast(R.string.download_unsafe)
            return
        }
        if (downloadJob?.isCompleted == false || awaitingSave) {
            toast(R.string.download_busy)
            return
        }
        val record = DownloadRecord(
            UUID.randomUUID().toString(), selected, getString(R.string.download_default_name),
            System.currentTimeMillis(), DownloadStatus.STARTED
        )
        currentDownload = record
        currentRequest = DownloadRequest(url, userAgent, selected)
        rememberDownload(record)
        downloadDialog = AlertDialog.Builder(this)
            .setMessage(R.string.downloading)
            .setCancelable(false)
            .setNegativeButton(android.R.string.cancel) { _, _ ->
                downloadJob?.cancel()
                downloads.cancel()
                finishDownload(DownloadStatus.CANCELLED)
                toast(R.string.download_cancelled)
            }
            .show()
        downloadJob = lifecycleScope.launch {
            try {
                val staged = downloads.stage(url, stageFile, userAgent)
                val updated = currentDownload?.copy(
                    name = staged.name, mime = staged.mimeType, bytes = stageFile.length()
                )
                currentDownload = updated
                if (updated != null) rememberDownload(updated)
                downloadDialog?.dismiss()
                awaitingSave = true
                saveFile.launch(Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = staged.mimeType
                    putExtra(Intent.EXTRA_TITLE, staged.name)
                    putExtra(
                        DocumentsContract.EXTRA_INITIAL_URI,
                        DocumentsContract.buildDocumentUri(
                            "com.android.externalstorage.documents", "primary:Download"
                        )
                    )
                })
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: DownloadCoordinator.Failure) {
                finishDownload(DownloadStatus.FAILED, failure = failure.messageId)
                toast(failure.messageId)
            } catch (_: IOException) {
                finishDownload(DownloadStatus.FAILED, failure = R.string.download_failed)
                toast(R.string.download_failed)
            } catch (_: ActivityNotFoundException) {
                awaitingSave = false
                finishDownload(DownloadStatus.FAILED, failure = R.string.choose_failed)
                toast(R.string.choose_failed)
            } finally {
                downloadDialog?.dismiss()
                downloadDialog = null
                if (!awaitingSave) stageFile.delete()
            }
        }
    }

    // ------------------------------------------------------------- 端侧（r16）

    private fun buildStatusStrip(): LinearLayout {
        val strip = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(16), 0, dp(12), 0)
            setBackgroundColor(palette.page)
            isClickable = true
            setOnClickListener { showEdgePanel() }
        }
        statusDot = View(this).apply { background = oval(palette.muted) }
        strip.addView(statusDot, LinearLayout.LayoutParams(dp(7), dp(7)).apply { marginEnd = dp(8) })
        statusText = TextView(this).apply {
            text = "端侧就绪 · 探测中"
            textSize = 10.5f
            typeface = uiRegular
            setTextColor(palette.muted)
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
        }
        strip.addView(statusText, LinearLayout.LayoutParams(0, -2, 1f))
        healthBadge = TextView(this).apply {
            text = ""
            textSize = 9.5f
            typeface = uiMedium
            setTextColor(palette.muted)
            setPadding(dp(7), dp(2), dp(7), dp(2))
            background = GradientDrawable().apply {
                cornerRadius = dp(0).toFloat()
                setColor(palette.page)
                setStroke(dp(1), palette.divider)
            }
            // 这里只做「读数」，不再当按钮：状态条很窄，误触一次就跳进值班面板，
            // 想进面板走「更多 → 服务器值班」。
            isClickable = false
            contentDescription = "服务器负载读数"
            visibility = View.GONE
        }
        strip.addView(healthBadge, LinearLayout.LayoutParams(-2, -2).apply { marginEnd = dp(8) })
        strip.addView(TextView(this).apply {
            text = "◈"
            textSize = 12f
            typeface = uiMedium
            setTextColor(palette.accent)
        })
        refreshStatus()
        // 角标要能反映现在的负载，而不是启动那一刻。30 秒一次，够用且不压服务器。
        strip.postDelayed(object : Runnable {
            override fun run() {
                if (isFinishing || isDestroyed) return
                refreshStatus()
                strip.postDelayed(this, 30_000)
            }
        }, 30_000)
        return strip
    }

    private fun oval(color: Int) = GradientDrawable().apply {
        shape = GradientDrawable.OVAL
        setColor(color)
        setSize(dp(7), dp(7))
    }

    private fun refreshStatus() {
        if (statusText == null) return
        Thread {
            val ms = Probe.ping()
            val overview = runCatching {
                if (CloudBridge.hasSession(this)) CloudBridge.overview(this) else null
            }.getOrNull()
            val pending = runCatching { OutboxRunner.sharedStore(this).pendingCount() }.getOrDefault(0)
            val summary = if (overview == null) Probe.summary(Probe.health(this)) else ""
            val fresh = statusText ?: return@Thread
            val health = overview?.let { o ->
                fun pct(section: String): Int {
                    val v = o.optJSONObject(section)?.optDouble("percent", -1.0) ?: -1.0
                    return if (v < 0) -1 else Math.round(v).toInt()
                }
                val cpu = pct("cpu"); val mem = pct("memory"); val disk = pct("disk")
                if (cpu < 0 && mem < 0 && disk < 0) null
                else {
                    val full = buildString {
                        if (cpu >= 0) append("CPU ").append(cpu).append("%")
                        if (mem >= 0) { if (isNotEmpty()) append(" · "); append("内存 ").append(mem).append("%") }
                        if (disk >= 0) { if (isNotEmpty()) append(" · "); append("磁盘 ").append(disk).append("%") }
                    }
                    // 状态条本身已经很挤，角标只放缩写，完整写法进 contentDescription / 值班面板。
                    val compact = buildString {
                        if (cpu >= 0) append("C").append(cpu)
                        if (mem >= 0) { if (isNotEmpty()) append(' '); append("M").append(mem) }
                        if (disk >= 0) { if (isNotEmpty()) append(' '); append("D").append(disk) }
                    }
                    val worst = maxOf(cpu, mem, disk)
                    val color = when {
                        worst >= 90 -> Color.rgb(210, 75, 75)
                        worst >= 75 -> Color.rgb(217, 138, 31)
                        else -> palette.muted
                    }
                    Triple(full, color, compact)
                }
            }
            runOnUiThread {
                if (statusText !== fresh) return@runOnUiThread
                statusDot?.background = oval(
                    Color.parseColor(if (ms >= 0) "#2FA36B" else "#D24B4B")
                )
                statusText?.text = buildString {
                    append(if (ms >= 0) "服务器 ${ms}ms" else "服务器不可达")
                    if (health == null) {
                        append(" · ").append(netLabel())
                        append(" · ").append(summary)
                    }
                    if (pending > 0) append(" · ").append("$pending 待发")
                }
                healthBadge?.let { badge ->
                    if (health != null) {
                        badge.text = health.third
                        badge.contentDescription = "服务器负载：" + health.first + "，点击查看值班面板"
                        badge.setTextColor(health.second)
                        badge.visibility = View.VISIBLE
                    } else {
                        badge.visibility = View.GONE
                    }
                }
            }
        }.start()
    }

    private fun netLabel(): String {
        val cm = getSystemService(ConnectivityManager::class.java)
        val caps = cm?.activeNetwork?.let { cm.getNetworkCapabilities(it) }
        return when {
            caps == null -> "无网络"
            caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_WIFI) -> "Wi-Fi"
            caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_CELLULAR) -> "移动网络"
            caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_ETHERNET) -> "以太网"
            else -> "已连接"
        }
    }

    private fun showEdgePanel() {
        Toast.makeText(this, "正在探测…", Toast.LENGTH_SHORT).show()
        Thread {
            val ms = Probe.ping()
            val health = Probe.health(this)
            val pending = runCatching { OutboxRunner.sharedStore(this).pendingCount() }.getOrDefault(0)
            val dead = runCatching { OutboxRunner.sharedStore(this).deadCount() }.getOrDefault(0)
            runOnUiThread { buildEdgeSheet(ms, health, pending, dead) }
        }.start()
    }

    private fun buildEdgeSheet(ms: Int, health: String, pending: Int, dead: Int) {
        var dialog: Dialog? = null
        val sheet = sheetShell("端侧面板")
        fun row(glyph: String, title: String, subtitle: String?, action: (() -> Unit)?) {
            val view = sheetRow(glyph, title, subtitle, false) {
                dialog?.dismiss()
                action?.invoke()
            }
            if (action == null) view.isClickable = false
            sheet.addView(view)
        }
        row("◎", "服务器", if (ms >= 0) "${ms}ms 往返可达" else "不可达（检查网络或站点）", null)
        row("▤", "服务器自述", Probe.summary(health), null)
        row("⌁", "本机网络", netLabel() + " · " + if (edge.js.net().contains("\"metered\":true")) "计费网络" else "非计费", null)
        row(
            "⧉", "离线队列", "$pending 条待发 · $dead 条已失效",
            {
                Thread {
                    val left = runCatching { OutboxRunner.flush(this) }.getOrDefault(0)
                    runOnUiThread {
                        Toast.makeText(this, "已尝试发送，剩余 $left 条", Toast.LENGTH_SHORT).show()
                        refreshStatus()
                    }
                }.start()
            }
        )
        row("🔈", "本机朗读", "调系统 TTS，不占服务器", {
            edge.js.speak("端侧语音已就绪，这条语音由手机自己合成。", "zh-CN")
        })
        row("🎤", "语音输入", "长按或点聊天页麦克风，转写在本地完成", { startVoice() })
        row("⌨", "插入测试文本", "往当前页输入框写一句话，验证端侧桥", {
            webView?.evaluateJavascript(
                "window.EI ? String(window.EI.insertText('端侧插入测试')) : 'no-bridge'"
            ) { result ->
                Toast.makeText(this, "插入结果：$result", Toast.LENGTH_SHORT).show()
            }
        })
        row("⌫", "清空队列", "丢弃所有待发请求", {
            outboxClear()
            refreshStatus()
        })
        row("↻", "重新探测", "立即重跑服务器与队列检查", ::refreshStatus)
        dialog = showBottomSheet(sheet)
    }

    private fun outboxClear() {
        runCatching { OutboxRunner.sharedStore(this).clearAll() }
        Toast.makeText(this, "队列已清空", Toast.LENGTH_SHORT).show()
    }

    private fun speakClipboard() {
        val text = runCatching {
            val cb = getSystemService(ClipboardManager::class.java)
            cb.primaryClip?.getItemAt(0)?.coerceToText(this)?.toString().orEmpty()
        }.getOrDefault("")
        if (text.isBlank()) {
            Toast.makeText(this, "剪贴板是空的", Toast.LENGTH_SHORT).show()
            return
        }
        edge.js.speak(text.take(3000), "zh-CN")
        Toast.makeText(this, "交给本机 TTS 朗读", Toast.LENGTH_SHORT).show()
    }

    private fun startVoice() {
        wantVoice = true
        if (!ensureAudioPermission()) return
        wantVoice = false
        if (selected != ServiceTab.KNOW) selectTab(ServiceTab.KNOW)
        val started = edge.startVoice()
        Toast.makeText(
            this,
            if (started) "开始听写，说完自动填入输入框" else "本机没有可用的语音识别服务",
            Toast.LENGTH_SHORT
        ).show()
    }

    private fun ensureAudioPermission(): Boolean {
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            return true
        }
        requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), AUDIO_PERMISSION_REQUEST)
        return false
    }

    fun requestNotificationPermission() {
        if (Build.VERSION.SDK_INT < 33) return
        if (checkSelfPermission("android.permission.POST_NOTIFICATIONS") == PackageManager.PERMISSION_GRANTED) return
        requestPermissions(arrayOf("android.permission.POST_NOTIFICATIONS"), NOTIFICATION_PERMISSION_REQUEST)
    }

    private fun installBridge(view: WebView) {
        view.evaluateJavascript(BRIDGE_JS, null)
    }

    @Suppress("DEPRECATION")
    private fun showDiagnostics() {
        val provider = WebView.getCurrentWebViewPackage()
        val version = packageManager.getPackageInfo(packageName, 0).versionName.orEmpty()
        val details = getString(
            R.string.diagnostics, version, Build.VERSION.RELEASE,
            provider?.let { "${it.packageName} ${it.versionName}" } ?: "—", UrlPolicy.HOST
        )
        val old = provider?.versionName?.substringBefore('.')?.toIntOrNull()?.let { it < 108 } == true
        val dialog = AlertDialog.Builder(this)
            .setTitle(R.string.details)
            .setMessage(buildString {
                append(details)
                append("\n\n").append(getString(R.string.font_notice))
                if (old) append("\n\n").append(getString(R.string.old_webview))
            })
            .setPositiveButton(android.R.string.ok, null)
        if (debugBuild) {
            dialog.setNeutralButton(R.string.test_download) { _, _ ->
                requestDownload("${UrlPolicy.ENTRY}favicon.svg", webView?.settings?.userAgentString)
            }
            dialog.setNegativeButton(R.string.test_files) { _, _ -> retry(FILE_TEST_URL) }
        } else {
            dialog.setNeutralButton(R.string.font_license) { _, _ ->
                val license = resources.openRawResource(R.raw.harmonyos_sans_license)
                    .bufferedReader().use { it.readText().trimEnd('\u0000') }
                AlertDialog.Builder(this)
                    .setTitle(R.string.font_license)
                    .setMessage(license)
                    .setPositiveButton(android.R.string.ok, null)
                    .show()
            }
        }
        dialog.show()
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        val nextWide = useRailLayout(newConfig)
        if (nextWide != lastWideLayout) {
            // 以前这里直接 recreate()：旋转一次整个页面白屏重载、服务握手重来。
            // 现在复用同一个 content（WebView 都挂在它上面），只重建外壳。
            lastWideLayout = nextWide
            rebuildShell()
            return
        }
        content.requestApplyInsets()
        if (themeChoice.isDark(newConfig) != darkUi && !fileOperationActive()) recreate()
    }

    /** 只换外壳：顶栏/底栏/侧栏重排，WebView 和它们的加载状态原样保留。 */
    private fun rebuildShell() {
        openSheet?.let { runCatching { it.dismiss() } }
        openSheet = null
        if (settingsPanel != null) {
            runCatching { openSettings() }
        }
        createLayout()
        refreshStatus()
    }

    override fun onPause() {
        cookies.flush()
        tabs.values.forEach { it.view?.onPause() }
        super.onPause()
    }

    override fun onResume() {
        super.onResume()
        tabs.values.forEach { it.view?.onResume() }
        desk?.onResume()
        refreshStatus()
        scheduleFlush(this)
        runCatching { AppUpdater.resumePending(this) }
    }

    override fun onDestroy() {
        edge.shutdown()
        desk?.dispose()
        desk = null
        downloadJob?.cancel()
        if (downloadJob != null) downloads.cancel()
        downloadDialog?.dismiss()
        if (awaitingSave) stageFile.delete()
        finishDownload(DownloadStatus.INTERRUPTED)
        chooseCallback?.onReceiveValue(null)
        chooseCallback = null
        chooserOwner = null
        closePopup()
        for (tab in tabs.values) {
            val view = tab.view ?: continue
            tab.view = null
            content.removeView(view)
            view.destroy()
        }
        super.onDestroy()
    }

    private fun toast(message: Int) = Toast.makeText(this, message, Toast.LENGTH_SHORT).show()

    internal fun toastText(message: String) = Toast.makeText(this, message, Toast.LENGTH_SHORT).show()

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density + 0.5f).toInt()

    private fun rounded(color: Int, radius: Int) = GradientDrawable().apply {
        setColor(color)
        cornerRadius = dp(radius).toFloat()
    }

    private fun gradient(start: Int, end: Int, radius: Int) = GradientDrawable(
        GradientDrawable.Orientation.LEFT_RIGHT, intArrayOf(start, end)
    ).apply {
        cornerRadius = dp(radius).toFloat()
    }

    private fun cardBackground() = GradientDrawable().apply {
        shape = GradientDrawable.RECTANGLE
        setColor(palette.surface)
        setStroke(dp(1), palette.divider)
    }

    private fun buttonSurface(color: Int) = RippleDrawable(
        ColorStateList.valueOf(palette.divider), rounded(color, 0), null
    )

    private companion object {
        const val FILE_TEST_URL = "${UrlPolicy.ENTRY}__android_debug_file_picker"
        const val AUDIO_PERMISSION_REQUEST = 4101
        const val NOTIFICATION_PERMISSION_REQUEST = 4102
        const val START_AUTO = "AUTO"
        val PAGE_TABS = ServiceTab.entries.filter { it.available }
        val TAB_BAR_ORDER = listOf(ServiceTab.HOME, ServiceTab.KNOW, ServiceTab.CALIBRE, ServiceTab.DSH)

        /**
         * 注入到每个页面的端侧桥。页面只需 `window.EI`（原生能力）和 `window.__EI`（原生回调），
         * 不改造站点也能拿到端侧能力；将来前端要接，直接调 EI.speak / EI.voice 即可。
         */
        const val BRIDGE_JS = """
(function(){
  if (window.__EI) { return; }
  var api = {
    insertText: function(text){
      try {
        var el = document.activeElement;
        var ok = el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT');
        if (!ok) { el = document.querySelector('input[type="search"], input[type="text"], input:not([type]), textarea, [contenteditable="true"]'); }
        if (!el) { return 'none'; }
        el.focus();
        if (el.isContentEditable) {
          document.execCommand('insertText', false, text);
        } else {
          var proto = Object.getPrototypeOf(el);
          var desc = Object.getOwnPropertyDescriptor(proto, 'value');
          if (desc && desc.set) { desc.set.call(el, (el.value || '') + text); }
          else { el.value = (el.value || '') + text; }
          el.dispatchEvent(new Event('input', {bubbles:true}));
          el.dispatchEvent(new Event('change', {bubbles:true}));
        }
        // 搜索框这类场景：说完顺手回车，省一次点击
        try {
          ['keydown','keyup'].forEach(function(t){
            el.dispatchEvent(new KeyboardEvent(t, {key:'Enter', code:'Enter', keyCode:13, which:13, bubbles:true}));
          });
        } catch (e) {}
        return 'ok';
      } catch (e) { return 'err'; }
    },
    onVoice: function(text, final){
      window.__eiVoice = text || '';
      if (final && text) { api.insertText(text); }
    },
    onVoiceState: function(s){ window.__eiVoiceState = s; },
    onVoiceRms: function(v){ window.__eiRms = v; },
    onVoiceError: function(code){ window.__eiVoiceError = code; },
    onQueue: function(n){ window.__eiQueue = n; },
    onSpeak: function(s){ window.__eiSpeak = s; },
    onNet: function(s){ window.__eiNet = s; }
  };
  window.__EI = api;
  try {
    var banner = document.createElement('meta');
    banner.name = 'ei-edge';
    banner.content = 'android';
    document.head && document.head.appendChild(banner);
  } catch (e) {}
  window.dispatchEvent(new Event('ei-ready'));
})();
"""
    }
}

private class NavItem(context: Context, private val glyph: String, label: String) : LinearLayout(context) {
    private val badge = TextView(context)
    private val labelView = TextView(context)

    init {
        orientation = VERTICAL
        gravity = Gravity.CENTER
        setPadding(dp(2), dp(4), dp(2), dp(4))
        isClickable = true
        isFocusable = true
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
        contentDescription = label

        badge.apply {
            text = glyph
            textSize = 12f
            gravity = Gravity.CENTER
            typeface = Typeface.DEFAULT_BOLD
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        }
        addView(badge, LayoutParams(dp(27), dp(27)))
        labelView.apply {
            text = label
            textSize = 10.5f
            gravity = Gravity.CENTER
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        }
        addView(labelView, LayoutParams(-1, -2).apply { topMargin = dp(3) })
    }

    fun render(context: Context, text: String, selected: Boolean, palette: UiAppearance, medium: Typeface, regular: Typeface) {
        labelView.text = text
        contentDescription = text
        labelView.typeface = if (selected) medium else regular
        labelView.setTextColor(if (selected) palette.text else palette.muted)
        badge.typeface = medium
        badge.setTextColor(if (selected) palette.onBlock else palette.muted)
        badge.background = if (selected) rounded(palette.block, 9) else null
        background = null
        isSelected = selected
        alpha = if (selected) 1f else 0.86f
    }

    private fun rounded(color: Int, radiusDp: Int): GradientDrawable = GradientDrawable().apply {
        shape = GradientDrawable.RECTANGLE
        setColor(color)
        cornerRadius = dp(radiusDp).toFloat()
    }

    private fun outlined(color: Int): GradientDrawable = GradientDrawable().apply {
        shape = GradientDrawable.RECTANGLE
        setColor(Color.TRANSPARENT)
        setStroke(dp(1), color)
        cornerRadius = 0f
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()
}

private class InputSafeWebView(context: Context) : WebView(context) {
    override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection? {
        val connection = super.onCreateInputConnection(outAttrs)
        if (connection != null) {
            outAttrs.imeOptions = outAttrs.imeOptions or
                EditorInfo.IME_FLAG_NO_EXTRACT_UI or
                EditorInfo.IME_FLAG_NO_FULLSCREEN
        }
        return connection
    }
}
