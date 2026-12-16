package xyz.entryinfinity.app

import android.app.AlertDialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.text.InputType
import android.text.format.Formatter
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.core.content.FileProvider
import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private class Panel(val dialog: AlertDialog, val content: LinearLayout)

private fun MainActivity.dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

private fun MainActivity.panel(title: String): Panel {
    val p = currentAppearance()
    val scroll = ScrollView(this).apply {
        isFillViewport = true
        setBackgroundColor(p.surface)
    }
    val content = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(20), dp(14), dp(20), dp(20))
        setBackgroundColor(p.surface)
    }
    scroll.addView(content, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
    val titleView = TextView(this).apply {
        text = title
        textSize = 20f
        setTextColor(p.text)
        typeface = Typeface.DEFAULT_BOLD
        setPadding(dp(20), dp(18), dp(20), dp(10))
    }
    val dialog = AlertDialog.Builder(this)
        .setCustomTitle(titleView)
        .setView(scroll)
        .setNegativeButton("关闭", null)
        .create()
    dialog.setOnShowListener {
        dialog.window?.setBackgroundDrawable(ColorDrawable(p.surface))
        dialog.window?.setLayout(
            ViewGroup.LayoutParams.MATCH_PARENT,
            (resources.displayMetrics.heightPixels * 0.84f).toInt()
        )
        dialog.getButton(AlertDialog.BUTTON_NEGATIVE)?.setTextColor(p.accent)
    }
    dialog.show()
    return Panel(dialog, content)
}

private fun MainActivity.panelText(text: CharSequence, size: Float = 14f, color: Int? = null, bold: Boolean = false): TextView =
    TextView(this).apply {
        this.text = text
        textSize = size
        setTextColor(color ?: currentAppearance().text)
        if (bold) typeface = Typeface.DEFAULT_BOLD
        setLineSpacing(0f, 1.12f)
        setPadding(0, dp(3), 0, dp(3))
    }

private fun MainActivity.panelButton(label: String, primary: Boolean = true, action: () -> Unit = {}): Button =
    Button(this).apply {
        text = label
        isAllCaps = false
        textSize = 14f
        minHeight = dp(44)
        setTextColor(if (primary) currentAppearance().onAccent else currentAppearance().text)
        backgroundTintList = ColorStateList.valueOf(if (primary) currentAppearance().accent else currentAppearance().surfaceElevated)
        setOnClickListener { action() }
    }

private fun MainActivity.panelInput(hint: String, multiline: Boolean = true): EditText =
    EditText(this).apply {
        this.hint = hint
        textSize = 15f
        setTextColor(currentAppearance().text)
        setHintTextColor(currentAppearance().muted)
        backgroundTintList = ColorStateList.valueOf(currentAppearance().accent)
        inputType = if (multiline) InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE
        else InputType.TYPE_CLASS_TEXT
        maxLines = if (multiline) 4 else 1
        minHeight = dp(52)
        setPadding(0, dp(8), 0, dp(8))
    }

private fun MainActivity.panelRow(): LinearLayout = LinearLayout(this).apply {
    orientation = LinearLayout.HORIZONTAL
    gravity = Gravity.CENTER_VERTICAL
}

private fun MainActivity.copyToClipboard(label: String, text: String) {
    val cm = getSystemService(ClipboardManager::class.java)
    cm?.setPrimaryClip(ClipData.newPlainText(label, text))
    Toast.makeText(this, "已复制", Toast.LENGTH_SHORT).show()
}

private fun MainActivity.readClipboard(): String {
    val cm = getSystemService(ClipboardManager::class.java)
    return cm?.primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.text?.toString()?.trim().orEmpty()
}

fun MainActivity.showAskPanel() {
    val p = currentAppearance()
    val panel = panel("云端引用问答")
    val input = panelInput("问一句话，例如：这份报告的核心结论是什么？")
    val status = panelText("问题会发送到云端，用统一索引检索资料，回答带原文引用。", 12f, p.muted)
    val answer = panelText("", 15f, p.text).apply {
        setTextIsSelectable(true)
        visibility = View.GONE
    }
    val citations = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    val citationsTitle = panelText("引用", 13f, p.muted, bold = true).apply { visibility = View.GONE }
    val expand = panelButton("展开全文", primary = false).apply { visibility = View.GONE }
    var fullAnswer = ""
    var briefMode = true
    val askButton = panelButton("提问")
    val copyButton = panelButton("复制回答", primary = false) { copyToClipboard("回答", fullAnswer) }
    val row = panelRow().apply {
        addView(askButton, LinearLayout.LayoutParams(0, dp(44), 1f))
        addView(copyButton, LinearLayout.LayoutParams(0, dp(44), 1f))
    }
    panel.content.addView(input, LinearLayout.LayoutParams(-1, -2))
    panel.content.addView(row, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(8) })
    panel.content.addView(status)
    panel.content.addView(citationsTitle)
    panel.content.addView(citations)
    panel.content.addView(answer)
    panel.content.addView(expand)

    expand.setOnClickListener {
        briefMode = !briefMode
        answer.text = if (briefMode) conciseAnswer(fullAnswer) else fullAnswer
        expand.text = if (briefMode) "展开全文" else "收起全文"
    }

    askButton.setOnClickListener {
        val q = input.text.toString().trim()
        if (q.length !in 1..120) {
            status.text = "问题需为 1–120 字。"
            return@setOnClickListener
        }
        askButton.isEnabled = false
        askButton.alpha = 0.6f
        status.text = "正在检索并生成，最长约 95 秒…"
        answer.visibility = View.GONE
        fullAnswer = ""
        citationsTitle.visibility = View.GONE
        citations.removeAllViews()
        expand.visibility = View.GONE
        briefMode = true
        Thread {
            try {
                val result = CloudBridge.analyze(this, q)
                val text = result.optString("answer").trim()
                val refs = result.optJSONArray("citations")
                runOnUiThread {
                    askButton.isEnabled = true
                    askButton.alpha = 1f
                    fullAnswer = text.ifBlank { "没有生成回答。" }
                    answer.text = conciseAnswer(fullAnswer)
                    expand.visibility = if (fullAnswer.length > 260) View.VISIBLE else View.GONE
                    expand.text = "展开全文"
                    status.text = if (refs != null && refs.length() > 0) {
                        "命中 ${refs.length()} 篇资料 · ${result.optString("model", "DeepSeek")}"
                    } else {
                        "没有命中资料；可先在收件箱上传文档。"
                    }
                    answer.visibility = View.VISIBLE
                    if (refs != null && refs.length() > 0) {
                        citationsTitle.visibility = View.VISIBLE
                        renderCitations(citations, refs, p)
                    }
                }
            } catch (e: CloudException) {
                runOnUiThread {
                    askButton.isEnabled = true
                    askButton.alpha = 1f
                    status.text = when (e.code) {
                        401 -> "未登录云端，请先在主页登录。"
                        403 -> "请求被云端拒绝：${e.message}"
                        404, 422 -> e.message
                        503 -> "服务器还没有配置 AI 模型 Key。"
                        429 -> "请求太频繁，请稍后重试。"
                        else -> "请求失败：${e.message}"
                    }
                }
            } catch (t: Throwable) {
                runOnUiThread {
                    askButton.isEnabled = true
                    askButton.alpha = 1f
                    status.text = "请求异常：${t.message ?: "网络不可用"}"
                }
            }
        }.start()
    }

    input.setOnEditorActionListener { _, _, _ -> askButton.performClick(); true }
}

private fun conciseAnswer(text: String): String {
    val clean = text.replace(Regex("\\n{3,}"), "\n\n").trim()
    if (clean.length <= 260) return clean
    val cut = clean.take(260)
    val end = maxOf(cut.lastIndexOf('。'), cut.lastIndexOf('！'), cut.lastIndexOf('？'), cut.lastIndexOf('\n'))
    return if (end > 80) cut.take(end + 1).trimEnd() + "…" else cut + "…"
}

private fun MainActivity.renderCitations(box: LinearLayout, refs: JSONArray, p: UiAppearance) {
    for (i in 0 until refs.length()) {
        val item = refs.optJSONObject(i) ?: continue
        val title = item.optString("title").ifBlank { item.optString("id") }.ifBlank { "未命名资料" }
        val type = item.optString("type").ifBlank { "file" }
        val view = TextView(this).apply {
            text = "[${i + 1}] $title · $type"
            textSize = 13f
            setTextColor(p.accent2)
            setPadding(dp(10), dp(9), dp(10), dp(9))
            background = GradientDrawable().apply {
                cornerRadius = 0f
                setColor(p.surfaceElevated)
                setStroke(dp(1), p.divider)
            }
            setOnClickListener { openEntryPath(item.optString("url")) }
        }
        box.addView(view, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(6) })
    }
}

fun MainActivity.showInboxPanel() {
    val p = currentAppearance()
    val ctx = this
    val panel = panel("统一收件箱")
    val status = panelText("", 12f, p.muted)
    val list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    val store = InboxStore(this)

    fun refresh() {
        Thread {
            val items = store.list(24)
            val pending = store.pendingCount()
            runOnUiThread {
                status.text = if (pending > 0) "待上传 $pending 个 · 上传后自动解析入库" else "全部已处理 · 分享 / 粘贴 / 选择文件都会进入这里"
                list.removeAllViews()
                if (items.isEmpty()) {
                    list.addView(panelText("收件箱为空。从其他 App 分享文字、图片或 PDF 过来试试。", 13f, p.muted))
                } else {
                    for (item in items) list.addView(inboxRow(item, p) { refresh() })
                }
            }
        }.start()
    }
    inboxRefresh = { refresh() }

    panel.content.addView(panelText("其他 App 分享的东西先落到本机，再传到云端 library；图片会先用端侧 OCR 转成文字。长按条目可移除本机记录。", 13f, p.muted))
    panel.content.addView(status)
    val row1 = panelRow().apply {
        addView(panelButton("粘贴文本", primary = false) {
            val clip = readClipboard()
            if (clip.isNotBlank()) {
                InboxIngest.captureText(ctx, clip) { runOnUiThread { refresh() } }
                refresh()
            } else {
                ctx.showInboxTextDialog { refresh() }
            }
        }, LinearLayout.LayoutParams(0, dp(44), 1f))
        addView(panelButton("选择文件", primary = false) { pickInboxFile() }, LinearLayout.LayoutParams(0, dp(44), 1f))
    }
    val row2 = panelRow().apply {
        addView(panelButton("重试待传", primary = false) {
            InboxIngest.retryPending(ctx) { runOnUiThread { refresh() } }
        }, LinearLayout.LayoutParams(0, dp(44), 1f))
        addView(panelButton("清空已入库", primary = false) {
            store.clearFinished()
            refresh()
        }, LinearLayout.LayoutParams(0, dp(44), 1f))
    }
    panel.content.addView(row1, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(8) })
    panel.content.addView(row2, LinearLayout.LayoutParams(-1, -2))
    val queueTitle = panelText("队列", 13f, p.muted, bold = true)
    panel.content.addView(queueTitle, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(8) })
    panel.content.addView(list)
    panel.dialog.setOnDismissListener { inboxRefresh = null }
    refresh()
    panel.dialog.window?.decorView?.postDelayed({
        if (panel.dialog.isShowing) refresh()
    }, 1_500)
}

/** 服务端 parse_state 的会话内缓存，避免每次刷新面板都重新请求同一批文件。 */
private val parseStateCache = HashMap<String, String>()

private fun parseLabel(state: String): String = when (state) {
    "ready" -> "可检索"
    "queued" -> "排队解析"
    "running" -> "解析中"
    "failed" -> "解析失败"
    "none" -> "未安排解析"
    else -> state
}

private fun MainActivity.inboxRow(item: InboxItem, p: UiAppearance, refresh: () -> Unit): View {
    val ctx = this
    val transfer = if (item.state == "uploading") InboxIngest.progressOf(item.id) else null
    val sizeLabel = Formatter.formatShortFileSize(ctx, item.size)
    val stateLabel = when (item.state) {
        "uploaded" -> "已入库"
        "uploading" -> if (transfer != null && transfer.second > 0) {
            "上传中 ${(transfer.first * 100 / transfer.second)}% · ${Formatter.formatShortFileSize(ctx, transfer.first)}"
        } else {
            "上传中"
        }
        "failed" -> "失败"
        else -> "待上传"
    }
    val color = when (item.state) {
        "uploaded" -> p.success
        "failed" -> Color.rgb(248, 113, 113)
        "uploading" -> p.accent2
        else -> p.muted
    }
    val stateView = panelText("$stateLabel · $sizeLabel", 12f, color)
    if (item.state == "uploaded") {
        // 上传成功不等于能用：服务端还要解析成文本才会进检索。
        // 有 serverId 就按 id 查；老记录没有 id 时退回按文件名查。
        val cacheKey = if (item.serverId.isNotBlank()) item.serverId else "name:${item.name}"
        val cached = parseStateCache[cacheKey]
        if (cached != null) {
            stateView.text = "已入库 · ${parseLabel(cached)} · $sizeLabel"
        } else {
            stateView.text = "已入库 · 查询解析状态… · $sizeLabel"
            Thread {
                val state = runCatching {
                    if (item.serverId.isNotBlank()) {
                        val o = CloudBridge.get(ctx, "/api/library/files/${item.serverId}")
                        o.optJSONObject("file")?.optString("parse_state").orEmpty()
                    } else {
                        val encoded = java.net.URLEncoder.encode(item.name, "UTF-8")
                        val o = CloudBridge.get(ctx, "/api/library/files/status?name=$encoded")
                        if (o.optBoolean("found", false)) {
                            o.optJSONObject("file")?.optString("parse_state").orEmpty()
                        } else {
                            ""
                        }
                    }
                }.getOrDefault("")
                if (state.isNotBlank()) {
                    parseStateCache[cacheKey] = state
                    runOnUiThread {
                        stateView.text = "已入库 · ${parseLabel(state)} · $sizeLabel"
                    }
                } else {
                    runOnUiThread {
                        if (stateView.text.contains("查询解析状态")) {
                            stateView.text = "已入库 · $sizeLabel"
                        }
                    }
                }
            }.start()
        }
    }
    return LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(12), dp(10), dp(12), dp(10))
        background = GradientDrawable().apply {
            cornerRadius = 0f
            setColor(p.surfaceElevated)
            setStroke(dp(1), p.divider)
        }
        addView(panelText(item.name, 14f, p.text, bold = true))
        addView(stateView)
        if (item.error.isNotBlank()) addView(panelText(item.error, 12f, Color.rgb(248, 113, 113)))
        setOnClickListener {
            if (item.serverId.isNotBlank()) {
                openEntryPath("/?file=${item.serverId}#/library")
            } else {
                InboxIngest.retry(ctx, item.id) { runOnUiThread { refresh() } }
                Toast.makeText(ctx, "已重试：${item.name}", Toast.LENGTH_SHORT).show()
            }
        }
        setOnLongClickListener {
            AlertDialog.Builder(ctx)
                .setTitle("移除收件箱记录？")
                .setMessage("只删除本机队列和本地副本，不会删除云端已入库的文件。")
                .setPositiveButton("移除") { _, _ ->
                    val path = InboxStore(ctx).remove(item.id)
                    if (!path.isNullOrBlank()) runCatching { File(path).delete() }
                    refresh()
                }
                .setNegativeButton("取消", null)
                .show()
            true
        }
    }.also {
        it.layoutParams = LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(6) }
    }
}

private fun MainActivity.showInboxTextDialog(onDone: () -> Unit) {
    val p = currentAppearance()
    val input = panelInput("粘贴或输入要归档的文字")
    val dialog = AlertDialog.Builder(this)
        .setTitle("加入收件箱")
        .setView(input)
        .setPositiveButton("加入") { _, _ ->
            val text = input.text.toString().trim()
            if (text.isNotBlank()) {
                InboxIngest.captureText(this, text, onChanged = onDone)
                onDone()
            }
        }
        .setNegativeButton("取消", null)
        .create()
    dialog.setOnShowListener {
        dialog.window?.setBackgroundDrawable(ColorDrawable(p.surface))
        dialog.getButton(AlertDialog.BUTTON_POSITIVE)?.setTextColor(p.accent)
        dialog.getButton(AlertDialog.BUTTON_NEGATIVE)?.setTextColor(p.muted)
    }
    dialog.show()
    input.requestFocus()
}

fun MainActivity.showDevicePanel() {
    val p = currentAppearance()
    val sheet = sheetShell("端侧配对")
    val state = panelText("", 12f, p.muted)
    sheet.addView(state)
    sheet.addView(panelText(
        "同一 Wi-Fi 下，两台设备可以互相配对。二维码里只有地址和 2 分钟有效的一次性码，主 token 不出本机。",
        12f, p.muted
    ))

    val tabs = panelRow().apply { setPadding(0, dp(10), 0, dp(4)) }
    val body = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    sheet.addView(tabs)
    sheet.addView(body, LinearLayout.LayoutParams(-1, -2))

    var mineMode = true
    var render: () -> Unit = {}

    fun chip(text: String, selected: Boolean, onClick: () -> Unit): TextView =
        TextView(this).apply {
            this.text = text
            textSize = 14f
            gravity = Gravity.CENTER
            setPadding(dp(14), dp(9), dp(14), dp(9))
            setTextColor(if (selected) p.onAccent else p.text)
            background = GradientDrawable().apply {
                setColor(if (selected) p.accent else p.surfaceElevated)
                cornerRadius = 0f
            }
            isClickable = true
            setOnClickListener { onClick() }
        }

    fun refreshState() {
        val cloud = if (CloudBridge.hasSession(this)) "云端已登录" else "云端未登录"
        val lan = EdgePairing.lanIp()
        val peers = EdgePairing.peers(this).size
        state.text = "$cloud · 本机 ${EdgeIdentity.deviceName(this)} · $lan:${EdgeConst.PORT} · 已配对 $peers 台"
    }

    fun buildMine() {
        val qrHolder = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(0, dp(10), 0, dp(6))
        }
        val codeView = TextView(this).apply {
            text = "------"
            textSize = 30f
            letterSpacing = 0.28f
            gravity = Gravity.CENTER
            setTextColor(p.text)
            typeface = Typeface.DEFAULT_BOLD
            setPadding(0, dp(6), 0, dp(2))
        }
        val meta = panelText("正在申请配对码…", 12f, p.muted)
        val refresh = panelButton("换一个码", primary = false)
        val copy = panelButton("复制配对信息", primary = false)
        var payload = ""

        fun loadCode() {
            meta.text = "正在申请配对码…"
            Thread {
                val r = runCatching { EdgeClient.post("/pair/code", JSONObject()) }.getOrNull()
                runOnUiThread {
                    if (r == null || !r.optBoolean("ok", false)) {
                        meta.text = "申请失败：端侧服务未启动（先在「端侧面板」启动服务）"
                        return@runOnUiThread
                    }
                    val obj = JSONObject()
                        .put("v", 1)
                        .put("kind", "entry-infinity-edge")
                        .put("host", r.optString("host"))
                        .put("port", r.optInt("port", EdgeConst.PORT))
                        .put("code", r.optString("code"))
                        .put("device", r.optString("device"))
                        .put("name", r.optString("name"))
                    payload = obj.toString()
                    qrHolder.removeAllViews()
                    qrHolder.addView(ImageView(this).apply {
                        setImageBitmap(qrBitmapLight(payload, dp(210)))
                        adjustViewBounds = true
                        scaleType = ImageView.ScaleType.FIT_CENTER
                    }, LinearLayout.LayoutParams(dp(210), dp(210)))
                    val code = r.optString("code")
                    codeView.text = code.chunked(3).joinToString("  ")
                    meta.text = "在另一台设备打开「扫码添加」扫描；码 2 分钟内有效，用一次即作废。"
                }
            }.start()
        }

        refresh.setOnClickListener { loadCode() }
        copy.setOnClickListener {
            if (payload.isBlank()) Toast.makeText(this, "二维码还没生成", Toast.LENGTH_SHORT).show()
            else copyToClipboard("Entry Infinity 配对", payload)
        }
        val row = panelRow().apply {
            addView(refresh, LinearLayout.LayoutParams(0, dp(44), 1f).apply { marginEnd = dp(8) })
            addView(copy, LinearLayout.LayoutParams(0, dp(44), 1f))
        }
        body.addView(qrHolder, LinearLayout.LayoutParams(-1, -2))
        body.addView(codeView, LinearLayout.LayoutParams(-1, -2))
        body.addView(meta)
        body.addView(row, LinearLayout.LayoutParams(-1, -2))
        body.addView(panelText(
            "电脑侧脚本也可以直接读这段 JSON，向 /pair/claim 提交 code 换取独立 pair token；主 token 不会出现在二维码里。",
            11f, p.muted
        ))
        loadCode()
    }

    fun buildScan() {
        val result = panelText("还没有配对设备。", 12f, p.muted)
        val peersBox = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }

        fun renderPeers() {
            val peers = EdgePairing.peers(this)
            peersBox.removeAllViews()
            if (peers.isEmpty()) {
                result.text = "还没有配对设备。"
                return
            }
            result.text = "已配对 ${peers.size} 台。移除后对方立即失去端侧访问权。"
            peers.forEach { peer ->
                val row = panelRow().apply {
                    setPadding(0, dp(6), 0, dp(6))
                }
                val copy = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
                copy.addView(panelText(peer.optString("name", "未命名设备"), 14f, p.text, bold = true))
                copy.addView(panelText(
                    peer.optString("host") + " · " + peer.optString("device").take(14) + "…",
                    11f, p.muted
                ))
                row.addView(copy, LinearLayout.LayoutParams(0, -2, 1f))
                val remove = panelButton("移除", primary = false).apply {
                    textSize = 13f
                    minHeight = dp(36)
                }
                remove.setOnClickListener {
                    EdgePairing.remove(this, peer.optString("token"))
                    Toast.makeText(this, "已移除", Toast.LENGTH_SHORT).show()
                    renderPeers()
                    refreshState()
                }
                row.addView(remove, LinearLayout.LayoutParams(dp(72), dp(38)))
                peersBox.addView(row, LinearLayout.LayoutParams(-1, -2))
            }
        }

        val scan = panelButton("打开相机，扫另一台设备的码")
        scan.setOnClickListener {
            launchQrScan { text ->
                if (text.isNullOrBlank()) return@launchQrScan
                val obj = runCatching { JSONObject(text) }.getOrNull()
                if (obj == null || obj.optString("kind") != "entry-infinity-edge") {
                    Toast.makeText(this, "这不是 Entry Infinity 的配对码", Toast.LENGTH_LONG).show()
                    return@launchQrScan
                }
                Toast.makeText(this, "正在配对…", Toast.LENGTH_SHORT).show()
                Thread {
                    val claim = EdgePairing.claim(obj, EdgeIdentity.deviceName(this))
                    runOnUiThread {
                        claim.onSuccess { r ->
                            val peerName = obj.optString("name", "另一台设备")
                            EdgePairing.addPeer(
                                this,
                                name = peerName,
                                host = obj.optString("host"),
                                token = r.optString("token"),
                                device = r.optString("device")
                            )
                            val caps = r.optJSONArray("caps")?.let { arr ->
                                (0 until arr.length()).joinToString(" · ") { arr.optString(it) }
                            }.orEmpty()
                            Toast.makeText(this, "已配对 $peerName${if (caps.isNotBlank()) "\n能力：$caps" else ""}", Toast.LENGTH_LONG).show()
                            renderPeers()
                            refreshState()
                        }.onFailure {
                            Toast.makeText(this, "配对失败：${it.message}", Toast.LENGTH_LONG).show()
                        }
                    }
                }.start()
            }
        }
        body.addView(scan, LinearLayout.LayoutParams(-1, dp(46)))
        result.setPadding(0, dp(8), 0, 0)
        body.addView(result, LinearLayout.LayoutParams(-1, -2))
        body.addView(peersBox, LinearLayout.LayoutParams(-1, -2))
        body.addView(panelButton("重置本机主凭证", primary = false) {
            AlertDialog.Builder(this)
                .setTitle("重置主凭证？")
                .setMessage("本机主 token 会更换，旧版 PC 脚本需要重新配对；已配对的设备不受影响，可在列表里单独移除。")
                .setPositiveButton("重置") { _, _ ->
                    EdgeIdentity.rotate(this)
                    Toast.makeText(this, "已生成新的本机凭证", Toast.LENGTH_LONG).show()
                    refreshState()
                }
                .setNegativeButton("取消", null)
                .show()
        }, LinearLayout.LayoutParams(-1, dp(44)).apply { topMargin = dp(12) })
        renderPeers()
    }

    render = {
        tabs.removeAllViews()
        tabs.addView(chip("我的配对码", mineMode) { mineMode = true; render() },
            LinearLayout.LayoutParams(0, -2, 1f).apply { marginEnd = dp(8) })
        tabs.addView(chip("扫码添加", !mineMode) { mineMode = false; render() },
            LinearLayout.LayoutParams(0, -2, 1f))
        body.removeAllViews()
        if (mineMode) buildMine() else buildScan()
        refreshState()
    }
    var dismissSheet: () -> Unit = {}
    sheet.addView(panelButton("关闭", primary = false) { dismissSheet() },
        LinearLayout.LayoutParams(-1, dp(44)).apply { topMargin = dp(12) })
    render()
    val dialog = showBottomSheet(ScrollView(this).apply {
        isFillViewport = false
        addView(sheet)
    })
    dismissSheet = { dialog.dismiss() }
    dialog.setOnShowListener {
        dialog.window?.decorView?.post {
            val maxH = (resources.displayMetrics.heightPixels * 0.88f).toInt()
            val target = (sheet.height + dp(24)).coerceAtMost(maxH)
            if (target > 0) dialog.window?.setLayout(-1, target)
        }
    }
}

/** 二维码固定深模块 + 白底，暗色主题下也能被扫。 */
private fun qrBitmapLight(text: String, size: Int): Bitmap {
    val matrix = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, size, size)
    val quiet = size / 16
    val full = size + quiet * 2
    val bitmap = Bitmap.createBitmap(full, full, Bitmap.Config.ARGB_8888)
    val canvas = android.graphics.Canvas(bitmap)
    canvas.drawColor(Color.WHITE)
    val paint = android.graphics.Paint().apply { color = Color.BLACK }
    for (x in 0 until size) {
        for (y in 0 until size) {
            if (matrix[x, y]) canvas.drawRect(
                (x + quiet).toFloat(), (y + quiet).toFloat(),
                (x + quiet + 1).toFloat(), (y + quiet + 1).toFloat(), paint
            )
        }
    }
    return bitmap
}

// ---------------- 第二批：值班 / 只读工具网关 ----------------

private fun MainActivity.uptimeText(seconds: Long): String {
    val d = seconds / 86400
    val h = (seconds % 86400) / 3600
    val m = (seconds % 3600) / 60
    return if (d > 0) "$d 天 $h 小时" else "$h 小时 $m 分"
}

private fun JSONObject.obj(key: String): JSONObject? = optJSONObject(key)

private fun MainActivity.renderOpsSummary(data: JSONObject): String {
    val cpu = data.obj("cpu")
    val mem = data.obj("memory")
    val disk = data.obj("disk")
    val host = data.obj("host")
    val load = data.optJSONArray("loadAverage")?.optDouble(0) ?: 0.0
    val sb = StringBuilder()
    sb.append("CPU：").append(cpu?.optDouble("percent", 0.0)?.let { Math.round(it).toString() } ?: "—")
        .append("% · ").append(cpu?.optInt("cores", 0) ?: 0).append(" 核 · 负载 ")
        .append("%.2f".format(load)).append("\n")
    if (mem != null) {
        sb.append("内存：").append(Formatter.formatShortFileSize(this, mem.optLong("usedBytes", 0)))
            .append(" / ").append(Formatter.formatShortFileSize(this, mem.optLong("totalBytes", 0)))
            .append(" · ").append(Math.round(mem.optDouble("percent", 0.0))).append("%\n")
    }
    if (disk != null) {
        sb.append("磁盘：").append(Formatter.formatShortFileSize(this, disk.optLong("usedBytes", 0)))
            .append(" / ").append(Formatter.formatShortFileSize(this, disk.optLong("totalBytes", 0)))
            .append(" · 剩余 ").append(Formatter.formatShortFileSize(this, disk.optLong("availableBytes", 0)))
            .append(" · ").append(Math.round(disk.optDouble("percent", 0.0))).append("%\n")
    }
    sb.append("运行：").append(uptimeText(data.optLong("uptimeSeconds", 0))).append("\n")
    if (host != null) {
        val name = host.optString("hostname", "")
        val node = host.optString("node", "")
        if (name.isNotBlank() || node.isNotBlank()) sb.append("主机：").append(name).append(if (node.isNotBlank()) " · $node" else "").append("\n")
    }
    val backup = data.obj("backup")
    if (backup != null) {
        if (backup.optBoolean("available", false)) {
            val health = backup.optString("health", "unknown")
            val label = when (health) {
                "healthy" -> "正常"
                "degraded" -> "降级"
                else -> "异常"
            }
            sb.append("备份：").append(label)
            val setId = backup.optString("backupSetId", "")
            if (setId.isNotBlank()) sb.append(" · 快照 ").append(setId.replace("T", " ").take(16))
            val computed = backup.optString("computedAt", "")
            if (computed.isNotBlank()) sb.append(" · ").append(computed.take(16).replace("T", " "))
            sb.append("\n")
        } else {
            sb.append("备份：未就绪 · ").append(backup.optString("code", "NO_DATA")).append("\n")
        }
    }
    val source = data.obj("statusSource")
    if (source != null) {
        sb.append("采样：").append(source.optString("sampledAt", "—").take(19).replace("T", " "))
        if (source.optBoolean("stale")) sb.append(" · 数据可能已过期")
        sb.append("\n")
    }
    return sb.toString().trimEnd()
}

fun MainActivity.showOpsPanel() {
    val p = currentAppearance()
    val panel = panel("服务器值班 · 只读")
    val status = panelText("正在读取 /api/overview…", 13f, p.muted)
    val detail = panelText("", 13f, p.text).apply { setTextIsSelectable(true) }
    val commandOut = TextView(this).apply {
        text = "选择上方只读命令；批准后的输出会显示在这里。"
        textSize = 12f
        setTextColor(p.muted)
        setTextIsSelectable(true)
        setPadding(dp(10), dp(8), dp(10), dp(8))
        background = GradientDrawable().apply {
            cornerRadius = 0f
            setColor(p.surfaceElevated)
            setStroke(dp(1), p.divider)
        }
    }
    var active = true
    var loading = false

    var refresh: () -> Unit = {}
    refresh = refresh@ {
        if (loading || !active) return@refresh
        loading = true
        status.text = "正在读取服务器状态…"
        Thread {
            try {
                val data = CloudBridge.overview(this)
                val text = renderOpsSummary(data)
                runOnUiThread {
                    loading = false
                    if (!active) return@runOnUiThread
                    status.text = "只读模式 · 每 15 秒刷新 · 点击下方命令需二次确认"
                    detail.text = text.ifBlank { "没有读到状态字段。" }
                }
            } catch (e: CloudException) {
                runOnUiThread {
                    loading = false
                    if (!active) return@runOnUiThread
                    status.text = if (e.code == 401) "未登录云端，请先在主页登录。"
                    else if (e.code == 403) "当前账号没有监控权限。"
                    else "读取失败：${e.message}"
                }
            } catch (t: Throwable) {
                runOnUiThread { loading = false; if (active) status.text = "读取异常：${t.message ?: "网络不可用"}" }
            }
            if (active) panel.dialog.window?.decorView?.postDelayed({ if (active) refresh() }, 15_000)
        }.start()
    }

    fun runCommand(command: String) {
        commandOut.text = "执行中：$command…"
        Thread {
            try {
                val result = CloudBridge.ops(this, command)
                val output = result.opt("output")
                val pretty = when (output) {
                    is JSONObject -> output.toString(2)
                    is JSONArray -> output.toString(2)
                    else -> output?.toString() ?: "（无输出）"
                }
                runOnUiThread {
                    commandOut.text = "已批准 · $command\n\n" + pretty.take(6000).replace("\\n", "\n")
                }
            } catch (e: CloudException) {
                runOnUiThread { commandOut.text = "执行失败（$command）：${e.message}" }
            } catch (t: Throwable) {
                runOnUiThread { commandOut.text = "执行异常（$command）：${t.message ?: "网络不可用"}" }
            }
        }.start()
    }

    fun approve(command: String, label: String) {
        AlertDialog.Builder(this)
            .setTitle("批准只读命令")
            .setMessage("命令：$label\n服务端只允许 status / processes / memory / disk / network，不会执行写操作或 shell。")
            .setPositiveButton("批准执行") { _, _ -> runCommand(command) }
            .setNegativeButton("取消", null)
            .show()
    }

    panel.content.addView(panelText("服务器只读值班：概要、备份与采样时间。需要诊断时，逐条批准白名单命令。", 13f, p.muted))
    panel.content.addView(status)
    panel.content.addView(detail)
    panel.content.addView(panelText("只读工具网关", 13f, p.muted, bold = true), LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(10) })

    val commands = listOf(
        Triple("status", "状态", "CPU / 内存 / 磁盘 / 运行时长"),
        Triple("memory", "内存", "内存明细"),
        Triple("disk", "磁盘", "磁盘占用"),
        Triple("processes", "进程", "进程数与名单"),
        Triple("network", "网络", "本机端口与延迟探测")
    )
    var row: LinearLayout? = null
    commands.forEachIndexed { index, (command, label, hint) ->
        if (index % 2 == 0) {
            row = panelRow()
            panel.content.addView(row, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(4) })
        }
        val b = panelButton(label, primary = false) { approve(command, hint) }
        row?.addView(b, LinearLayout.LayoutParams(0, dp(42), 1f).apply { marginEnd = dp(4) })
    }
    panel.content.addView(commandOut, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(8) })
    panel.content.addView(panelButton("立即刷新") { refresh() }, LinearLayout.LayoutParams(-1, dp(44)))

    panel.dialog.setOnDismissListener { active = false }
    refresh()
}

// ---------------- 第二批：离线应急包 ----------------

private fun safeFileName(name: String): String =
    name.replace(Regex("[\\\\/:*?\"<>|\\p{Cntrl}]"), "_").take(64).ifBlank { "document" }

private fun MainActivity.vaultDir(): File = File(filesDir, "vault").apply { mkdirs() }

private fun MainActivity.openLocalFile(file: File) {
    val textLike = file.extension.lowercase() in setOf("md", "txt", "csv", "json", "html", "log")
    if (textLike) {
        val body = runCatching { file.readText() }.getOrElse { "读取失败：${it.message}" }
        val view = TextView(this).apply {
            text = body.take(20000)
            textSize = 14f
            setTextIsSelectable(true)
            setPadding(dp(18), dp(12), dp(18), dp(12))
            setTextColor(currentAppearance().text)
        }
        val scroll = ScrollView(this).apply { addView(view) }
        AlertDialog.Builder(this)
            .setTitle(file.name)
            .setView(scroll)
            .setPositiveButton("关闭", null)
            .show()
        return
    }
    val uri = FileProvider.getUriForFile(this, "$packageName.fileprovider", file)
    val mime = when (file.extension.lowercase()) {
        "pdf" -> "application/pdf"
        "docx" -> "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        "xlsx" -> "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        "pptx" -> "application/vnd.openxmlformats-officedocument.presentationml.presentation"
        "epub" -> "application/epub+zip"
        else -> "*/*"
    }
    val intent = Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime)
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    runCatching { startActivity(intent) }.onFailure {
        Toast.makeText(this, "没有可打开此文件的应用", Toast.LENGTH_SHORT).show()
    }
}

fun MainActivity.showVaultPanel() {
    val p = currentAppearance()
    val panel = panel("离线应急包")
    val status = panelText("正在读取云端资料库…", 12f, p.muted)
    val progress = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
        max = 1000
        visibility = View.GONE
    }
    val progressText = TextView(this).apply {
        textSize = 12f
        setTextColor(p.muted)
        visibility = View.GONE
    }
    val cloudList = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    val localList = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    val dir = vaultDir()

    fun localFileFor(item: CloudFile): File {
        val ext = if (item.parseState == "ready") {
            ".md"
        } else {
            val raw = item.name.substringAfterLast('.', "")
            if (raw.isNotBlank()) ".$raw" else ".bin"
        }
        return File(dir, "${item.id.take(8)}-${safeFileName(item.name.substringBeforeLast('.'))}$ext")
    }

    fun renderLocal() {
        localList.removeAllViews()
        val files = dir.listFiles()?.sortedByDescending { it.lastModified() } ?: emptyList()
        if (files.isEmpty()) {
            localList.addView(panelText("还没有离线文件。选一份已解析的文档保存到本机。", 12f, p.muted))
        } else {
            files.forEach { file ->
                val row = panelRow().apply {
                    setPadding(dp(12), dp(8), dp(8), dp(8))
                    background = GradientDrawable().apply {
                        cornerRadius = 0f
                        setColor(p.surfaceElevated)
                        setStroke(dp(1), p.divider)
                    }
                    setOnClickListener { openLocalFile(file) }
                }
                val copy = LinearLayout(this).apply {
                    orientation = LinearLayout.VERTICAL
                    addView(panelText(file.name, 13f, p.text, bold = true))
                    addView(panelText(Formatter.formatShortFileSize(this@showVaultPanel, file.length()), 12f, p.muted))
                }
                row.addView(copy, LinearLayout.LayoutParams(0, -2, 1f))
                row.addView(panelText("打开", 12f, p.accent2).apply {
                    setPadding(dp(8), dp(8), dp(8), dp(8))
                })
                row.setOnLongClickListener {
                    AlertDialog.Builder(this@showVaultPanel)
                        .setTitle("删除离线副本？")
                        .setMessage("只删除本机文件，不影响云端资料。")
                        .setPositiveButton("删除") { _, _ ->
                            runCatching { file.delete() }
                            renderLocal()
                            status.text = "已删除本地副本：${file.name}"
                        }
                        .setNegativeButton("取消", null)
                        .show()
                    true
                }
                localList.addView(row, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(5) })
            }
        }
    }

    var cloudItems: List<CloudFile> = emptyList()

    fun saveItem(item: CloudFile) {
        val existing = localFileFor(item)
        if (existing.exists()) {
            openLocalFile(existing)
            return
        }
        progress.visibility = View.VISIBLE
        progress.progress = 0
        progressText.visibility = View.VISIBLE
        progressText.text = "下载 ${item.name}…"
        status.text = "正在下载 ${item.name}…"
        Thread {
            try {
                val actionName = if (item.parseState == "ready") "text" else "download"
                CloudBridge.download(this, item.id, actionName, existing) { read, total ->
                    runOnUiThread {
                        progressText.text = if (total > 0) {
                            "${item.name} · ${(read * 100 / total)}% · ${Formatter.formatShortFileSize(this, total)}"
                        } else {
                            "${item.name} · ${Formatter.formatShortFileSize(this, read)}"
                        }
                        if (total > 0) progress.progress = ((read * 1000) / total).toInt()
                    }
                }
                runOnUiThread {
                    progress.visibility = View.GONE
                    progressText.visibility = View.GONE
                    status.text = "已保存：${existing.name}"
                    renderLocal()
                    Toast.makeText(this, "离线已保存", Toast.LENGTH_SHORT).show()
                }
            } catch (e: CloudException) {
                runOnUiThread {
                    progress.visibility = View.GONE
                    progressText.visibility = View.GONE
                    status.text = "保存失败：${e.message}"
                }
            } catch (t: Throwable) {
                runOnUiThread {
                    progress.visibility = View.GONE
                    progressText.visibility = View.GONE
                    status.text = "保存异常：${t.message ?: "网络不可用"}"
                }
            }
        }.start()
    }

    fun renderCloud() {
        cloudList.removeAllViews()
        if (cloudItems.isEmpty()) {
            cloudList.addView(panelText("云端资料库为空，或未登录。", 12f, p.muted))
            return
        }
        cloudItems.take(30).forEach { item ->
            val existing = localFileFor(item)
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(dp(12), dp(9), dp(12), dp(9))
                background = GradientDrawable().apply {
                    cornerRadius = 0f
                    setColor(p.surfaceElevated)
                    setStroke(dp(1), p.divider)
                }
            }
            row.addView(panelText(item.name, 13f, p.text, bold = true))
            row.addView(panelText(
                "${Formatter.formatShortFileSize(this, item.size)} · " +
                    if (item.parseState == "ready") "已解析，可存文字" else "存原件",
                11f, p.muted
            ))
            val action = panelButton(if (existing.exists()) "已离线 · 打开" else "离线保存", primary = false)
            action.setOnClickListener { saveItem(item) }
            row.addView(action, LinearLayout.LayoutParams(-1, dp(38)))
            cloudList.addView(row, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(6) })
        }
    }

    fun refresh() {
        status.text = "正在读取云端资料库…"
        Thread {
            try {
                cloudItems = CloudBridge.library(this)
                    .filter { !it.name.startsWith("relay-") }
                    .sortedByDescending { it.createdAt }
                runOnUiThread {
                    status.text = "云端 ${cloudItems.size} 份 · 离线 ${dir.listFiles()?.size ?: 0} 份"
                    renderCloud()
                    renderLocal()
                }
            } catch (e: CloudException) {
                runOnUiThread { status.text = if (e.code == 401) "未登录云端，请先登录。" else "读取失败：${e.message}" }
            } catch (t: Throwable) {
                runOnUiThread { status.text = "读取异常：${t.message ?: "网络不可用"}" }
            }
        }.start()
    }

    panel.content.addView(panelText("把关键文档转成本机可读副本；云端不可达时仍能打开。已解析文档存 Markdown，其他格式存原件。", 13f, p.muted))
    panel.content.addView(status)
    panel.content.addView(progress, LinearLayout.LayoutParams(-1, dp(6)))
    panel.content.addView(progressText)
    panel.content.addView(panelRow().apply {
        addView(panelButton("刷新", primary = false) { refresh() }, LinearLayout.LayoutParams(0, dp(42), 1f).apply { marginEnd = dp(4) })
        addView(panelButton("保存最近 5 份", primary = false) {
            val ready = cloudItems.filter { it.parseState == "ready" && !localFileFor(it).exists() }.take(5)
            if (ready.isEmpty()) {
                status.text = "没有可批量保存的新文档。"
            } else {
                status.text = "批量保存 ${ready.size} 份…"
                ready.forEach { saveItem(it) }
            }
        }, LinearLayout.LayoutParams(0, dp(42), 1.2f))
    }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(6) })
    panel.content.addView(panelText("本机离线", 13f, p.muted, bold = true), LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(8) })
    panel.content.addView(localList)
    panel.content.addView(panelText("云端资料", 13f, p.muted, bold = true), LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(10) })
    panel.content.addView(cloudList)
    refresh()
}

// ---------------- 第二批：跨设备接力板 ----------------

fun MainActivity.showRelayPanel() {
    val p = currentAppearance()
    val panel = panel("跨设备接力")
    val status = panelText("同一云端账号下的设备共用这块接力板。", 12f, p.muted)
    val input = panelInput("输入要发到其他设备的文字…")
    val list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    val device = EdgeIdentity.deviceId(this).takeLast(6)
    val stamp = SimpleDateFormat("MMdd-HHmm", Locale.US)

    fun openRelay(item: CloudFile) {
        status.text = "正在读取 ${item.name}…"
        Thread {
            try {
                val dest = File(cacheDir, "relay-${item.id.take(8)}.md")
                val action = if (item.parseState == "ready") "text" else "download"
                CloudBridge.download(this, item.id, action, dest)
                runOnUiThread {
                    status.text = "已读取 ${item.name}"
                    openLocalFile(dest)
                }
            } catch (e: CloudException) {
                runOnUiThread { status.text = "读取失败：${e.message}" }
            } catch (t: Throwable) {
                runOnUiThread { status.text = "读取异常：${t.message ?: "网络不可用"}" }
            }
        }.start()
    }

    fun refresh() {
        Thread {
            try {
                val items = CloudBridge.library(this).filter { it.name.startsWith("relay-") }
                runOnUiThread {
                    list.removeAllViews()
                    if (items.isEmpty()) {
                        list.addView(panelText("接力板为空。发一条文字试试。", 12f, p.muted))
                    } else {
                        items.take(12).forEach { item ->
                            val row = LinearLayout(this).apply {
                                orientation = LinearLayout.VERTICAL
                                setPadding(dp(12), dp(9), dp(12), dp(9))
                                background = GradientDrawable().apply {
                                    cornerRadius = 0f
                                    setColor(p.surfaceElevated)
                                    setStroke(dp(1), p.divider)
                                }
                                setOnClickListener { openRelay(item) }
                            }
                            row.addView(panelText(item.name, 13f, p.text, bold = true))
                            row.addView(panelText(
                                "${item.createdAt.take(16).replace("T", " ")} · " +
                                    Formatter.formatShortFileSize(this@showRelayPanel, item.size) +
                                    if (item.parseState == "ready") " · 可读" else " · 处理中",
                                11f, p.muted
                            ))
                            list.addView(row, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(6) })
                        }
                    }
                    status.text = "接力板 ${items.size} 条 · 设备 …$device"
                }
            } catch (e: CloudException) {
                runOnUiThread { status.text = if (e.code == 401) "未登录云端，请先登录。" else "读取失败：${e.message}" }
            } catch (t: Throwable) {
                runOnUiThread { status.text = "读取异常：${t.message ?: "网络不可用"}" }
            }
        }.start()
    }

    val send = panelButton("发到接力板") {
        val text = input.text.toString().trim()
        if (text.isBlank()) {
            status.text = "先输入内容。"
            return@panelButton
        }
        status.text = "正在上传…"
        Thread {
            try {
                val name = "relay-${stamp.format(Date())}-$device.md"
                val res = CloudBridge.uploadText(this, text, name)
                val id = res.optString("id")
                if (id.isNotBlank()) runCatching { CloudBridge.parse(this, id) }
                runOnUiThread {
                    input.setText("")
                    status.text = "已发到接力板 · 其他设备刷新即可看到"
                    refresh()
                    list.postDelayed({ if (panel.dialog.isShowing) refresh() }, 4_000)
                }
            } catch (e: CloudException) {
                runOnUiThread { status.text = "发送失败：${e.message}" }
            } catch (t: Throwable) {
                runOnUiThread { status.text = "发送异常：${t.message ?: "网络不可用"}" }
            }
        }.start()
    }

    panel.content.addView(panelText("把一段文字放到云端，其他设备打开接力板读取；不经过第三方 IM。", 13f, p.muted))
    panel.content.addView(input, LinearLayout.LayoutParams(-1, -2))
    panel.content.addView(send, LinearLayout.LayoutParams(-1, dp(44)))
    panel.content.addView(panelButton("刷新接力板", primary = false) { refresh() }, LinearLayout.LayoutParams(-1, dp(44)))
    panel.content.addView(status)
    panel.content.addView(list)
    refresh()
}
