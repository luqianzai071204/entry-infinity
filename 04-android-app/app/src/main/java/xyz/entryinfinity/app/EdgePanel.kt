package xyz.entryinfinity.app

import android.app.AlertDialog
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/** 端侧算力客户端：所有操作都走 127.0.0.1:7420，和网页用的是同一套接口。 */
object EdgeClient {

    private const val BASE = "http://${EdgeConst.HOST}:${EdgeConst.PORT}"
    private val jsonType = "application/json; charset=utf-8".toMediaType()
    private val client = OkHttpClient.Builder()
        .connectTimeout(3, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .build()
    private val streamClient = client.newBuilder()
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .build()

    private var appCtx: Context? = null

    fun init(ctx: Context) {
        appCtx = ctx.applicationContext
    }

    private fun token(): String = appCtx?.let { EdgeIdentity.token(it) }.orEmpty()

    fun get(path: String): JSONObject {
        val req = Request.Builder().url("$BASE$path")
            .header("X-EI-Edge", token())
            .build()
        client.newCall(req).execute().use { r ->
            val body = r.body?.string().orEmpty()
            if (body.isBlank()) throw IOException("HTTP ${r.code}")
            return JSONObject(body)
        }
    }

    fun post(path: String, payload: JSONObject): JSONObject {
        val req = Request.Builder().url("$BASE$path")
            .header("X-EI-Edge", token())
            .post(payload.toString().toRequestBody(jsonType))
            .build()
        client.newCall(req).execute().use { r ->
            val body = r.body?.string().orEmpty()
            if (body.isBlank()) throw IOException("HTTP ${r.code}")
            return JSONObject(body)
        }
    }

    fun stream(path: String, payload: JSONObject, onEvent: (JSONObject) -> Unit, onError: (String) -> Unit) {
        thread(name = "edge-stream") {
            try {
                val req = Request.Builder().url("$BASE$path")
                    .header("X-EI-Edge", token())
                    .post(payload.toString().toRequestBody(jsonType))
                    .build()
                streamClient.newCall(req).execute().use { r ->
                    val src = r.body?.source() ?: throw IOException("no body")
                    if (!r.isSuccessful) {
                        onError("HTTP ${r.code}: ${src.readUtf8().take(200)}")
                        return@use
                    }
                    while (!src.exhausted()) {
                        val line = src.readUtf8Line() ?: break
                        if (!line.startsWith("data:")) continue
                        val raw = line.removePrefix("data:").trim()
                        if (raw.isEmpty()) continue
                        runCatching { onEvent(JSONObject(raw)) }
                    }
                }
            } catch (t: Throwable) {
                onError(t.message ?: t.javaClass.simpleName)
            }
        }
    }
}

/**
 * 端侧算力面板（4.0 重构）。
 * 统一走 sheetShell 的视觉：和「控制台」里其他面板同一套 surface / 圆角 / 字体。
 * 去掉了原来 3×3 的等宽按钮墙和固定 240dp 的空白结果区，改成状态卡 + 分组动作。
 */
fun MainActivity.showComputePanel() {
    val p = currentAppearance()
    val dp = { v: Int -> (v * resources.displayMetrics.density + 0.5f).toInt() }
    val sheet = sheetShell("端侧算力")
    var refresh: () -> Unit = {}

    // 剪贴板文本：给「存为笔记」用
    fun clipboardText(): String {
        val cm = getSystemService(android.content.Context.CLIPBOARD_SERVICE) as? android.content.ClipboardManager ?: return ""
        val clip = cm.primaryClip ?: return ""
        if (clip.itemCount == 0) return ""
        return clip.getItemAt(0).coerceToText(this)?.toString().orEmpty()
    }

    fun label(text: String, size: Float = 12f, color: Int = p.muted, medium: Boolean = false): TextView =
        TextView(this).apply {
            this.text = text
            textSize = size
            setTextColor(color)
            if (medium) typeface = uiMedium
            setLineSpacing(0f, 1.15f)
        }

    fun actionButton(text: String, primary: Boolean = false, onClick: () -> Unit): Button =
        Button(this).apply {
            this.text = text
            isAllCaps = false
            textSize = 13f
            minHeight = dp(44)
            minWidth = 0
            setPadding(dp(12), dp(7), dp(12), dp(7))
            // 主操作沿用「黑块」而不是 accent 蓝，和首页的黑色主按钮一致
            setTextColor(if (primary) p.onBlock else p.text)
            backgroundTintList = ColorStateList.valueOf(if (primary) p.block else p.surfaceElevated)
            setOnClickListener { onClick() }
        }

    fun sectionTitle(text: String, hint: String? = null, action: (() -> Unit)? = null): LinearLayout {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(14), 0, dp(6))
        }
        val title = label(text, 13f, p.text, medium = true)
        row.addView(title, LinearLayout.LayoutParams(0, -2, 1f))
        if (hint != null) row.addView(label(hint, 11f), LinearLayout.LayoutParams(-2, -2))
        if (action != null) {
            val btn = TextView(this).apply {
                this.text = "刷新"
                textSize = 12f
                setTextColor(p.accent)
                setPadding(dp(10), dp(4), dp(2), dp(4))
                isClickable = true
                setOnClickListener { action() }
            }
            row.addView(btn, LinearLayout.LayoutParams(-2, -2))
        }
        return row
    }

    fun card(block: LinearLayout.() -> Unit): LinearLayout =
        LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(14), dp(12), dp(14), dp(12))
            background = GradientDrawable().apply {
                setColor(p.surfaceElevated)
                cornerRadius = dp(16).toFloat()
            }
            block()
        }

    // ---------- 状态卡 ----------
    val dot = TextView(this).apply {
        text = "●"
        textSize = 12f
        setTextColor(p.muted)
    }
    val statusTitle = label("正在检测端侧服务…", 14f, p.text, medium = true)
    val titleRow = LinearLayout(this).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        addView(dot, LinearLayout.LayoutParams(-2, -2).apply { marginEnd = dp(6) })
        addView(statusTitle, LinearLayout.LayoutParams(0, -2, 1f))
    }
    val statusBody = label("", 12f, p.muted).apply {
        setPadding(0, dp(6), 0, 0)
        setTextIsSelectable(true)
    }
    val progress = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
        max = 1000
        progressTintList = ColorStateList.valueOf(p.accent)
        visibility = View.GONE
    }
    val progressText = label("", 12f, p.muted).apply { visibility = View.GONE }
    val statusCard = card {
        addView(titleRow, LinearLayout.LayoutParams(-1, -2))
        addView(statusBody, LinearLayout.LayoutParams(-1, -2))
        addView(progress, LinearLayout.LayoutParams(-1, dp(6)).apply { topMargin = dp(8) })
        addView(progressText, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(2) })
    }
    sheet.addView(statusCard, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(6) })

    // 服务没起来时唯一有用的按钮：重开监听。没有它用户只能杀进程重进。
    val restartBtn = actionButton("重开本地监听") {
        statusTitle.text = "正在重开监听…"
        EdgeDaemonService.start(this@showComputePanel)
        EdgeDaemonService.restart(this@showComputePanel)
        statusBody.postDelayed({ refresh() }, 1200)
    }.apply { visibility = View.GONE }
    sheet.addView(restartBtn, LinearLayout.LayoutParams(-2, -2).apply { topMargin = dp(8) })

    // ---------- 模型 ----------
    val modelBox = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    sheet.addView(sectionTitle("本机模型", action = {
        statusTitle.text = "正在拉取模型清单…"
        thread {
            runCatching { EdgeClient.post("/models/refresh", JSONObject()) }
            runOnUiThread { refresh() }
        }
    }))
    sheet.addView(modelBox, LinearLayout.LayoutParams(-1, -2))

    // ---------- 局域网访问 ----------
    val lanInfo = label("正在读取…", 12f, p.muted)
    var lanOpen = false
    fun lanText(open: Boolean, ip: String, port: Int): String =
        if (open) "局域网：开 · http://$ip:$port（需配对码）" else "局域网：关 · 仅 127.0.0.1:$port"
    val lanBtn = actionButton("切换") {
        thread {
            val r = runCatching {
                EdgeClient.post("/lan", JSONObject().put("open", !lanOpen))
            }.getOrNull()
            runOnUiThread {
                if (r == null) Toast.makeText(this, "端侧服务不可达", Toast.LENGTH_SHORT).show()
                else {
                    lanOpen = r.optBoolean("open")
                    lanInfo.text = lanText(lanOpen, r.optString("lanIp"), r.optInt("port"))
                    Toast.makeText(this, if (lanOpen) "已开放局域网，其他设备可扫码配对" else "仅本机可访问", Toast.LENGTH_SHORT).show()
                }
            }
        }
    }
    val lanRow = LinearLayout(this).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setPadding(0, dp(8), 0, 0)
    }
    lanRow.addView(lanInfo, LinearLayout.LayoutParams(0, -2, 1f))
    lanRow.addView(lanBtn, LinearLayout.LayoutParams(-2, -2))
    sheet.addView(lanRow, LinearLayout.LayoutParams(-1, -2))

    // ---------- 朗读 ----------
    fun mb(bytes: Long): String = if (bytes <= 0) "0" else String.format("%.0f", bytes / 1048576.0)
    val ttsZhInfo = label("", 12f, p.muted).apply { setPadding(0, dp(6), 0, 0) }
    val ttsMultiInfo = label("", 12f, p.muted).apply { setPadding(0, dp(6), 0, 0) }
    val ttsMiscInfo = label("", 12f, p.muted).apply { setPadding(0, dp(4), 0, 0) }
    fun showTtsState() {
        ttsZhInfo.text = if (EiTts.installed(applicationContext, "zh"))
            "中文 matcha · 已装 " + mb(EiTts.sizeBytes(applicationContext, "zh")) + "MB"
        else "中文 matcha · 未装（约 79MB）"
        ttsMultiInfo.text = if (EiTts.installed(applicationContext, "ru"))
            "多语 Supertonic · 已装 " + mb(EiTts.sizeBytes(applicationContext, "ru")) + "MB"
        else "多语 Supertonic · 未装（约 129MB · 俄/英等 31 语）"
        ttsMiscInfo.text = EiTts.state
    }

    fun runInstall(btn: Button, multi: Boolean) {
        if (!btn.isEnabled) return
        btn.isEnabled = false
        progress.visibility = View.VISIBLE
        progress.progress = 0
        progressText.visibility = View.VISIBLE
        progressText.text = "朗读模型 · 准备下载"
        val cb: (String, Int) -> Unit = { msg, pct ->
            runOnUiThread {
                progress.progress = pct * 10
                progressText.text = "朗读模型 · " + msg + " " + pct + "%"
            }
        }
        thread {
            val r = if (multi) TtsModel.installMulti(applicationContext, cb)
            else TtsModel.install(applicationContext, cb)
            runOnUiThread {
                btn.isEnabled = true
                progress.visibility = View.GONE
                progressText.visibility = View.GONE
                val err = r.exceptionOrNull()?.message
                if (err == null) {
                    Toast.makeText(this, "朗读模型已装好", Toast.LENGTH_SHORT).show()
                    btn.text = "重装"
                    thread {
                        EiTts.load(applicationContext, if (multi) "ru" else "zh")
                        runOnUiThread { showTtsState() }
                    }
                } else {
                    Toast.makeText(this, "安装失败：" + err, Toast.LENGTH_LONG).show()
                    ttsMiscInfo.text = "安装失败：" + err
                }
            }
        }
    }

    lateinit var ttsZhBtn: Button
    ttsZhBtn = actionButton(if (EiTts.installed(applicationContext, "zh")) "重装" else "装中文") {
        runInstall(ttsZhBtn, false)
    }
    lateinit var ttsMultiBtn: Button
    ttsMultiBtn = actionButton(if (EiTts.installed(applicationContext, "ru")) "重装" else "装多语") {
        runInstall(ttsMultiBtn, true)
    }
    val ttsZhRow = LinearLayout(this).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setPadding(0, dp(8), 0, 0)
    }
    ttsZhRow.addView(ttsZhBtn, LinearLayout.LayoutParams(-2, -2))
    val ttsMultiRow = LinearLayout(this).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setPadding(0, dp(8), 0, 0)
    }
    ttsMultiRow.addView(ttsMultiBtn, LinearLayout.LayoutParams(-2, -2))

    fun speakSample(lang: String) {
        val text = when (lang) {
            "ru" -> "Проверка русского голоса. Сегодня 11 декабря 2026 года, заряд батареи 85 процентов."
            "en" -> "Voice test. Today is December 11, 2026. Battery at 85 percent."
            else -> "朗读测试：二零二六年十二月十一日，进度百分之八十五，电池三点五伏。"
        }
        val ok = EiTts.speak(applicationContext, text, lang) {
            Toast.makeText(this, "该语种模型没装，已退回系统 TTS", Toast.LENGTH_SHORT).show()
        }
        if (ok) ttsMiscInfo.text = "正在朗读 · " + EiTts.state
    }

    val ttsZhPlay = actionButton("中文", primary = true) { speakSample("zh") }
    val ttsRuPlay = actionButton("Русский", primary = true) { speakSample("ru") }
    val ttsEnPlay = actionButton("English") { speakSample("en") }
    val ttsStopBtn = actionButton("停止") { EiTts.stop() }
    val ttsPlayRow = LinearLayout(this).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setPadding(0, dp(8), 0, 0)
    }
    listOf(ttsZhPlay, ttsRuPlay, ttsEnPlay, ttsStopBtn).forEachIndexed { i, b ->
        ttsPlayRow.addView(b, LinearLayout.LayoutParams(-2, -2).apply { if (i < 3) marginEnd = dp(8) })
    }

    // 音色 / 语速：跟读场景常要 0.7 速
    val ttsVoiceInfo = label("", 12f, p.muted)
    fun showVoice() {
        val sid = EiTts.speaker(applicationContext)
        ttsVoiceInfo.text = "音色 " + (sid + 1) + "/10（多语包）· 语速 " +
            String.format("%.2f", EiTts.speed(applicationContext))
    }
    val voicePrev = actionButton("音色−") {
        EiTts.setSpeaker(applicationContext, (EiTts.speaker(applicationContext) + 9) % 10)
        showVoice()
    }
    val voiceNext = actionButton("音色+") {
        EiTts.setSpeaker(applicationContext, (EiTts.speaker(applicationContext) + 1) % 10)
        showVoice()
    }
    val speedBtn = actionButton("语速") {
        val cur = EiTts.speed(applicationContext)
        val next = when {
            cur > 0.95f -> 0.85f
            cur > 0.75f -> 0.7f
            else -> 1.0f
        }
        EiTts.setSpeed(applicationContext, next)
        showVoice()
        Toast.makeText(this, "语速 " + next, Toast.LENGTH_SHORT).show()
    }
    val ttsVoiceRow = LinearLayout(this).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setPadding(0, dp(8), 0, 0)
    }
    ttsVoiceRow.addView(voicePrev, LinearLayout.LayoutParams(-2, -2).apply { marginEnd = dp(8) })
    ttsVoiceRow.addView(voiceNext, LinearLayout.LayoutParams(-2, -2).apply { marginEnd = dp(8) })
    ttsVoiceRow.addView(speedBtn, LinearLayout.LayoutParams(-2, -2).apply { marginEnd = dp(8) })
    ttsVoiceRow.addView(ttsVoiceInfo, LinearLayout.LayoutParams(0, -2, 1f))

    sheet.addView(sectionTitle("朗读", hint = "中文 matcha · 俄/英 Supertonic"))
    sheet.addView(card {
        addView(label("中文走 matcha 中文女声；俄语、英语走 Supertonic 3（31 语、10 音色、44.1kHz）。两套各自安装，缺哪个就退回系统 TTS。朗读前会把数字、年份、时间改写成该语言的口语读法（2026 году → две тысячи двадцать шестом году）。", 12f, p.muted))
        addView(ttsZhInfo, LinearLayout.LayoutParams(-1, -2))
        addView(ttsZhRow, LinearLayout.LayoutParams(-1, -2))
        addView(ttsMultiInfo, LinearLayout.LayoutParams(-1, -2))
        addView(ttsMultiRow, LinearLayout.LayoutParams(-1, -2))
        addView(ttsPlayRow, LinearLayout.LayoutParams(-1, -2))
        addView(ttsVoiceRow, LinearLayout.LayoutParams(-1, -2))
        addView(ttsMiscInfo, LinearLayout.LayoutParams(-1, -2))
    }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(4) })
    showVoice()
    showTtsState()
    if ((EiTts.installed(applicationContext, "zh") || EiTts.installed(applicationContext, "ru")) && !EiTts.ready) {
        thread {
            EiTts.load(applicationContext, if (EiTts.installed(applicationContext, "zh")) "zh" else "ru")
            runOnUiThread { showTtsState() }
        }
    }

    fun startDownload(name: String, id: String) {
        progress.visibility = View.VISIBLE
        progress.progress = 0
        progressText.visibility = View.VISIBLE
        progressText.text = "$name：请求下载…"
        thread {
            val r = runCatching { EdgeClient.post("/models/download", JSONObject().put("id", id)) }.getOrNull()
            runOnUiThread {
                when {
                    r == null -> {
                        progress.visibility = View.GONE
                        progressText.visibility = View.GONE
                        Toast.makeText(this, "请求失败：端侧服务不可达", Toast.LENGTH_SHORT).show()
                    }
                    !r.optBoolean("ok", false) -> {
                        progress.visibility = View.GONE
                        progressText.visibility = View.GONE
                        Toast.makeText(this, "下载未开始：" + r.optString("error", "未知错误"), Toast.LENGTH_SHORT).show()
                    }
                    else -> Toast.makeText(this, "$name 开始下载，可关闭面板后台继续", Toast.LENGTH_SHORT).show()
                }
                refresh()
            }
        }
    }

    fun loadModel(name: String, target: String, id: String) {
        statusTitle.text = "正在加载 $name…"
        thread {
            val payload = JSONObject().put("target", target)
            if (id.isNotBlank()) payload.put("id", id)
            val r = runCatching { EdgeClient.post("/models/load", payload) }.getOrNull()
            runOnUiThread {
                if (r == null) Toast.makeText(this, "加载失败：端侧服务不可达", Toast.LENGTH_SHORT).show()
                else if (!r.optBoolean("ok", false)) {
                    val msg = r.optString("error")
                    val human = when {
                        msg.contains("tier too low") -> "本机档位不足：可用内存不够跑 LLM，先用向量检索"
                        msg.contains("not installed") -> "模型还没下载完"
                        msg.contains("no such model") -> "清单里没有这个模型，先点右上角刷新"
                        else -> msg.ifBlank { "模型未安装或设备档位不足" }
                    }
                    Toast.makeText(this, "加载失败：$human", Toast.LENGTH_SHORT).show()
                } else {
                    Toast.makeText(this, "已切到 $name", Toast.LENGTH_SHORT).show()
                }
                refresh()
            }
        }
    }

    fun selectModel(name: String, id: String) {
        thread {
            val r = runCatching { EdgeClient.post("/models/select", JSONObject().put("id", id)) }.getOrNull()
            runOnUiThread {
                if (r?.optBoolean("ok") != true) Toast.makeText(this, "选用失败：端侧服务不可达", Toast.LENGTH_SHORT).show()
                else Toast.makeText(this, "默认模型已设为 $name", Toast.LENGTH_SHORT).show()
                refresh()
            }
        }
    }

    /** 模型行：左标签 + 名称 + 规格说明，右侧操作按钮；已选中的用信号黄标签标出来。 */
    fun renderModelRow(o: JSONObject, dlId: String, pct: Double): Pair<View, View> {
        val id = o.optString("id")
        val name = o.optString("name")
        val role = o.optString("role")
        val labelText = o.optString("label")
        val quant = o.optString("quant")
        val tag = o.optString("tag")
        val note = o.optString("note")
        val sizeMb = o.optLong("size") / 1048576.0
        val installed = o.optBoolean("installed")
        val downloading = o.optBoolean("downloading") || dlId == id
        val selected = o.optBoolean("selected")
        val loaded = o.optBoolean("loaded", false)

        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(10), 0, dp(10))
        }
        val copy = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val head = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val chipText = labelText.ifBlank { if (role == "embed") "embed" else tag.ifBlank { "llm" } }
        head.addView(TextView(this).apply {
            text = chipText
            textSize = 12f
            setTextColor(if (selected) p.onSignal else p.text)
            setPadding(dp(7), dp(2), dp(7), dp(2))
            background = GradientDrawable().apply {
                cornerRadius = dp(4).toFloat()
                setColor(if (selected) p.signal else p.surfaceElevated)
            }
        })
        head.addView(label(name, 15f, p.text, medium = true).apply {
            setPadding(dp(8), 0, 0, 0)
        })
        copy.addView(head, LinearLayout.LayoutParams(-1, -2))

        val spec = buildList {
            if (quant.isNotBlank()) add(quant)
            add(if (sizeMb >= 1000) "%.2f GB".format(sizeMb / 1024) else "%.0f MB".format(sizeMb))
            if (tag.isNotBlank() && labelText.isNotBlank()) add(tag)
            add(when {
                loaded -> "运行中"
                selected -> "默认"
                installed -> "已下载"
                else -> "未下载"
            })
        }.joinToString(" · ")
        copy.addView(label(spec, 12f, if (installed) p.success else p.muted).apply {
            setPadding(dp(2), dp(2), 0, 0)
        })
        if (note.isNotBlank()) copy.addView(label(note, 12f, p.muted).apply {
            setPadding(dp(2), dp(1), 0, 0)
        })
        row.addView(copy, LinearLayout.LayoutParams(0, -2, 1f))

        val actions = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_VERTICAL
        }
        when {
            downloading -> actions.addView(actionButton("下载中 ${(pct * 100).toInt()}%") {}.apply { isEnabled = false })
            !installed -> actions.addView(actionButton("下载") { startDownload(name, id) })
            role == "embed" -> actions.addView(actionButton(if (loaded) "重载" else "加载") {
                loadModel(name, "embed", id)
            })
            loaded -> actions.addView(actionButton("重载") { loadModel(name, "llm", id) })
            else -> {
                if (!selected) actions.addView(actionButton("选用") { selectModel(name, id) })
                actions.addView(actionButton(
                    if (selected) "加载" else "加载",
                    primary = selected
                ) { loadModel(name, "llm", id) })
            }
        }
        row.addView(actions, LinearLayout.LayoutParams(-2, -2))

        val divider = View(this).apply {
            setBackgroundColor(p.divider)
        }
        return row to divider
    }

    // ---------- 索引 ----------
    val indexInfo = label("", 12f, p.muted).apply { setPadding(0, 0, 0, dp(8)) }
    val indexBox = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    sheet.addView(sectionTitle("本机索引", "向量检索"))
    indexBox.addView(indexInfo, LinearLayout.LayoutParams(-1, -2))
    val indexRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
    indexRow.addView(actionButton("同步快照") {
        thread {
            val r = runCatching { EdgeClient.post("/index/sync", JSONObject()) }.getOrNull()
            runOnUiThread {
                if (r == null) Toast.makeText(this, "同步失败：端侧服务不可达", Toast.LENGTH_SHORT).show()
                refresh()
            }
        }
    }, LinearLayout.LayoutParams(0, -2, 1f).apply { marginEnd = dp(8) })
    indexRow.addView(actionButton("继续建索引") {
        statusTitle.text = "正在向量化…"
        thread {
            runCatching { EdgeClient.post("/index/build", JSONObject().put("n", 3000)) }
            runOnUiThread { refresh() }
        }
    }, LinearLayout.LayoutParams(0, -2, 1f))
    indexBox.addView(indexRow, LinearLayout.LayoutParams(-1, -2))
    sheet.addView(indexBox, LinearLayout.LayoutParams(-1, -2))

    // ---------- 写回 ----------
    val wbInfo = label("", 12f, p.muted).apply { setPadding(0, 0, 0, dp(8)) }
    val wbBox = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    sheet.addView(sectionTitle("写回云端", "先落本地，联网再推"))
    wbBox.addView(wbInfo, LinearLayout.LayoutParams(-1, -2))
    val wbRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
    wbRow.addView(actionButton("剪贴板存为笔记") {
        val text = clipboardText()
        if (text.isBlank()) {
            Toast.makeText(this, "剪贴板里没有文字", Toast.LENGTH_SHORT).show()
        } else {
            thread {
                val title = "剪贴板 " + android.text.format.DateFormat.format("MM-dd HH:mm", System.currentTimeMillis())
                val q = runCatching {
                    EdgeClient.post("/write/enqueue", JSONObject().put("body", text).put("title", title))
                }.getOrNull()
                runCatching { EdgeClient.post("/write/flush", JSONObject()) }
                runOnUiThread {
                    if (q == null) Toast.makeText(this, "入队失败：端侧服务不可达", Toast.LENGTH_SHORT).show()
                    else Toast.makeText(this, "已存本地：" + q.optString("docId"), Toast.LENGTH_SHORT).show()
                    refresh()
                }
            }
        }
    }, LinearLayout.LayoutParams(0, -2, 1f).apply { marginEnd = dp(8) })
    wbRow.addView(actionButton("推送队列") {
        thread {
            runCatching { EdgeClient.post("/write/flush", JSONObject()) }
            runOnUiThread { refresh() }
        }
    }, LinearLayout.LayoutParams(0, -2, 1f))
    wbBox.addView(wbRow, LinearLayout.LayoutParams(-1, -2))
    sheet.addView(wbBox, LinearLayout.LayoutParams(-1, -2))

    // ---------- 封存内容（L2/L3：云端只有密文，解在本机） ----------
    sheet.addView(sectionTitle("封存内容", "L2/L3 只在本机解"))
    val sealedInfo = label("", 12f, p.muted).apply {
        setPadding(0, 0, 0, dp(6))
        setTextIsSelectable(true)
    }
    val sealedBox = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    sealedBox.addView(sealedInfo, LinearLayout.LayoutParams(-1, -2))

    fun renderSealed() {
        val ready = SealedVault.isReady(this)
        // 两态语义：有 DEK 就是「全开」，没有就是「全锁」。不做逐片开关——
        // 激活密钥本来就是给整库用的，分级由云端调度时按次确认。
        sealedInfo.text = if (!ready) {
            "全锁 · 未导入密钥包。云端只有密文和「有几片、哪天、多少字」的位图，导入后才能整库解开。"
        } else {
            "全开 · kid ${SealedVault.kid(this)} · 本机可解全部封存；解出的文字只在内存，不落盘、不入索引、不进同步。"
        }
    }

    val sealedBtnRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
    sealedBtnRow.addView(actionButton(if (SealedVault.isReady(this)) "更换密钥" else "导入密钥包", primary = !SealedVault.isReady(this)) {
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(18), dp(10), dp(18), dp(2))
        }
        val pkg = EditText(this).apply {
            hint = "粘贴密钥包 JSON 全文，或点下面的按钮从文件读"
            textSize = 12f
            setTextColor(p.text)
            setHintTextColor(p.muted)
            minLines = 4
            gravity = Gravity.TOP
        }
        // 免粘贴：应用私有目录里有 ei-edge-key.json 就自动填入
        val auto = SealedVault.readPackageFile(this)
        if (auto != null) pkg.setText(auto)
        val fromFileBtn = actionButton(if (auto != null) "从文件读取（已自动填入）" else "从文件读取（未找到文件）") {
            val txt = SealedVault.readPackageFile(this)
            if (txt == null) {
                Toast.makeText(this, "把 ei-edge-key.json 放到 Android/data/xyz.entryinfinity.one/files/ 再试", Toast.LENGTH_LONG).show()
            } else {
                pkg.setText(txt)
                Toast.makeText(this, "已读入密钥包（${txt.length} 字符）", Toast.LENGTH_SHORT).show()
            }
        }
        val code = EditText(this).apply {
            hint = "激活码，如 7PRN-3V9Q-B9VE-NK6Y"
            textSize = 13f
            setTextColor(p.text)
            setHintTextColor(p.muted)
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            setSingleLine(true)
        }
        box.addView(pkg, LinearLayout.LayoutParams(-1, -2))
        box.addView(fromFileBtn, LinearLayout.LayoutParams(-1, -2))
        box.addView(code, LinearLayout.LayoutParams(-1, -2))
        AlertDialog.Builder(this)
            .setTitle("导入端侧密钥包")
            .setView(box)
            .setPositiveButton("激活") { _, _ ->
                val pj = pkg.text.toString().trim()
                val cd = code.text.toString().trim()
                thread {
                    val err = runCatching { SealedVault.import(this, pj, cd) }.exceptionOrNull()
                    runOnUiThread {
                        if (err != null) {
                            Toast.makeText(this, err.message ?: "导入失败", Toast.LENGTH_LONG).show()
                        } else {
                            Toast.makeText(this, "已激活", Toast.LENGTH_SHORT).show()
                            renderSealed()
                        }
                    }
                }
            }
            .setNegativeButton("取消", null)
            .show()
    }, LinearLayout.LayoutParams(0, -2, 1f).apply { marginEnd = dp(8) })
    sealedBtnRow.addView(actionButton("回到全锁") {
        SealedVault.wipe(this)
        renderSealed()
        Toast.makeText(this, "已回到全锁：本机密钥与 Keystore 条目已清除", Toast.LENGTH_SHORT).show()
    }, LinearLayout.LayoutParams(0, -2, 1f))
    sealedBox.addView(sealedBtnRow, LinearLayout.LayoutParams(-1, -2))

    val sealedList = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    fun loadSealed(conv: String) {
        if (!SealedVault.isReady(this)) {
            Toast.makeText(this, "先导入密钥包", Toast.LENGTH_SHORT).show()
            return
        }
        sealedList.removeAllViews()
        sealedList.addView(label("查询封存位图…", 12f))
        thread {
            val r = runCatching { SealedVault.presence(this, conv) }.getOrNull()
            runOnUiThread {
                sealedList.removeAllViews()
                if (r == null || !r.optBoolean("ok", false)) {
                    sealedList.addView(label("查询失败：云端不可达或未登录网页。", 12f, p.muted))
                    return@runOnUiThread
                }
                val total = r.optInt("total", 0)
                sealedList.addView(label("共 $total 片封存（只有存在性，没有正文）", 12f, p.muted))
                val arr = r.optJSONArray("items")
                for (i in 0 until (arr?.length() ?: 0)) {
                    val it = arr!!.getJSONObject(i)
                    val cid = it.optString("chunk_id")
                    val row = LinearLayout(this).apply {
                        orientation = LinearLayout.VERTICAL
                        setPadding(0, dp(7), 0, dp(3))
                    }
                    val head = LinearLayout(this).apply {
                        orientation = LinearLayout.HORIZONTAL
                        gravity = Gravity.CENTER_VERTICAL
                    }
                    head.addView(
                        label("${it.optString("date", "?")} · ${it.optString("level")} · ${it.optInt("chars")} 字", 12f, p.text),
                        LinearLayout.LayoutParams(0, -2, 1f)
                    )
                    row.addView(head, LinearLayout.LayoutParams(-1, -2))
                    sealedList.addView(row, LinearLayout.LayoutParams(-1, -2))
                }

                // 全开：不再逐片点「解锁」，位图列出来就整批就地解。
                // 解出的文字挂在各自行下面，只在本机内存里活到面板关闭。
                if (total > 0 && arr != null && arr.length() > 0) {
                    val prog = label("解密 0/${arr.length()}…", 12f, p.muted)
                    sealedList.addView(prog, LinearLayout.LayoutParams(-1, -2))
                    val ids = ArrayList<String>()
                    for (i in 0 until arr.length()) ids.add(arr.getJSONObject(i).optString("chunk_id"))
                    thread {
                        var done = 0
                        var failed = 0
                        for (i in ids.indices) {
                            val cid = ids[i]
                            val t = runCatching { SealedVault.unlock(this, cid) }
                            done++
                            runOnUiThread {
                                prog.text = "解密 $done/${ids.size}…" + if (failed > 0) "（失败 $failed）" else ""
                                val row = sealedList.getChildAt(1 + i) as? LinearLayout
                                val e = t.exceptionOrNull()
                                if (row != null) {
                                    if (e != null) {
                                        failed++
                                        row.addView(label(e.message ?: "解密失败", 12f, p.muted))
                                    } else {
                                        row.addView(
                                            label(t.getOrNull().orEmpty().take(800), 12f, p.text).apply {
                                                setTextIsSelectable(true)
                                                setPadding(0, dp(4), 0, 0)
                                            }
                                        )
                                    }
                                }
                                if (done == ids.size) prog.text = "已解开 ${ids.size - failed}/${ids.size} 片"
                            }
                        }
                    }
                }
            }
        }
    }
    val sealedQueryRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
    val sealedQuery = EditText(this).apply {
        hint = "会话名，留空看最近"
        textSize = 13f
        setTextColor(p.text)
        setHintTextColor(p.muted)
        setSingleLine(true)
    }
    sealedQueryRow.addView(sealedQuery, LinearLayout.LayoutParams(0, -2, 1f))
    sealedQueryRow.addView(actionButton("查位图") {
        loadSealed(sealedQuery.text.toString().trim())
    }, LinearLayout.LayoutParams(-2, -2).apply { marginStart = dp(8) })
    sealedBox.addView(sealedQueryRow, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(6) })
    sealedBox.addView(sealedList, LinearLayout.LayoutParams(-1, -2))
    sheet.addView(sealedBox, LinearLayout.LayoutParams(-1, -2))
    renderSealed()
    // 全开状态下打开面板就直接出最近封存，省掉一次「查位图」点击
    if (SealedVault.isReady(this)) loadSealed("")

    // ---------- 检索 / 摘要 ----------
    val input = EditText(this).apply {
        hint = "输入一句话，检索本机索引"
        textSize = 14f
        setTextColor(p.text)
        setHintTextColor(p.muted)
        backgroundTintList = ColorStateList.valueOf(p.accent)
        inputType = InputType.TYPE_CLASS_TEXT
        setSingleLine(true)
        setPadding(0, dp(8), 0, dp(8))
    }
    val result = TextView(this).apply {
        text = "本地检索只在本机跑，不上传内容。"
        textSize = 12f
        setTextColor(p.muted)
        setLineSpacing(dp(2).toFloat(), 1.1f)
        setTextIsSelectable(true)
        setPadding(0, dp(8), 0, 0)
    }
    sheet.addView(sectionTitle("本机检索与摘要", "离线可用"))
    sheet.addView(input, LinearLayout.LayoutParams(-1, -2))
    val searchRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
    searchRow.addView(actionButton("检索", primary = true) {
        val q = input.text.toString().ifBlank { "债务 还款计划" }
        result.text = "检索中…"
        thread {
            val o = runCatching { EdgeClient.post("/search", JSONObject().put("q", q)) }.getOrNull()
            runOnUiThread {
                if (o == null) {
                    result.text = "检索失败：端侧服务不可达，索引可能还没建好。"
                } else {
                    val hits = o.optJSONArray("hits")
                    val sb = StringBuilder("「$q」命中 ${hits?.length() ?: 0} 条 · ${o.optLong("ms")}ms\n")
                    for (i in 0 until (hits?.length() ?: 0)) {
                        val h = hits!!.getJSONObject(i)
                        sb.append("\n${i + 1}. [${"%.3f".format(h.optDouble("score"))}] ${h.optString("title")}\n")
                        sb.append(h.optString("text").take(80)).append("\n")
                    }
                    result.text = sb.toString().trimEnd()
                    result.setTextColor(p.text)
                }
            }
        }
    }, LinearLayout.LayoutParams(0, -2, 1f).apply { marginEnd = dp(8) })
    searchRow.addView(actionButton("问答") {
        val q = input.text.toString().trim()
        if (q.isEmpty()) {
            result.text = "先写一句问题，比如「计算机学院转专业面向哪个年级」。"
            return@actionButton
        }
        result.setTextColor(p.text)
        result.text = "检索中…\n"
        EdgeClient.stream(
            "/ask",
            JSONObject().put("q", q).put("k", 4).put("max", 320),
            onEvent = { ev ->
                if (ev.has("phase") && ev.optInt("hits") > 0) {
                    runOnUiThread { result.text = "命中 ${ev.optInt("hits")} 条资料，处理中…\n\n" }
                }
                if (ev.has("d")) runOnUiThread { result.append(ev.optString("d")) }
                if (ev.optBoolean("done")) runOnUiThread {
                    val err = ev.optString("error")
                    if (err == "no_hits") {
                        result.text = "本机索引里没有和「$q」对得上的条目。\n先同步快照，或者换个说法再问。"
                        return@runOnUiThread
                    }
                    val sb = StringBuilder()
                    sb.append("\n\n")
                    // 低配模型走的是"检索摘录"，答案原句直出，不说清楚会被当成人写的
                    if (ev.optString("mode") == "extract") {
                        sb.append("（检索视图：下面是含关键字的原文段落，未经模型改写；判断以原文为准）\n")
                    }
                    if (!ev.optBoolean("grounded") && !ev.optBoolean("refused")) {
                        // 没引用也没明说没有：这种回答直接标出来，别让用户当事实看
                        sb.append("⚠ 这句没有引用任何资料，按不可信处理。\n")
                    }
                    ev.optJSONArray("sources")?.let { srcs ->
                        for (i in 0 until srcs.length()) {
                            val s = srcs.getJSONObject(i)
                            sb.append("[${s.optInt("n")}] ${s.optString("title").take(44)}\n")
                        }
                    }
                    ev.optJSONObject("stats")?.let { st ->
                        sb.append("\n首字 ${st.optLong("firstTokenMs")}ms")
                        sb.append(" · ${"%.1f".format(st.optDouble("tps"))} tok/s")
                        sb.append(" · prompt ${st.optInt("promptTokens")} tok")
                        sb.append(" · 共 ${ev.optLong("ms")}ms")
                    }
                    if (err.isNotBlank() && err != "no_hits") sb.append("\n警告：$err")
                    result.append(sb)
                }
            },
            onError = { msg -> runOnUiThread { result.append("\n失败：$msg") } }
        )
    }, LinearLayout.LayoutParams(0, -2, 1f))
    sheet.addView(searchRow, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(8) })

    // 自检：换模型 / 改提示词之后跑一遍，才知道是变好还是变坏
    val selfRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
    selfRow.addView(actionButton("自检 10 题") {
        result.setTextColor(p.text)
        result.text = "自检开始（会依次跑 10 道题，约 1–3 分钟）…\n"
        thread {
            val s = runCatching { EdgeSelfTest.run(this@showComputePanel) { line ->
                runOnUiThread { result.append(line + "\n") }
            } }.getOrElse { JSONObject().put("error", it.message ?: "异常") }
            runOnUiThread {
                result.append("\n" + EdgeSelfTest.brief(s))
                result.append("\n明细已写入 files/selftest.json")
            }
        }
    }, LinearLayout.LayoutParams(0, -2, 1f).apply { marginEnd = dp(8) })
    selfRow.addView(actionButton("清空结果") {
        result.text = ""
        result.setTextColor(p.muted)
        result.text = "本地检索只在本机跑，不上传内容。"
    }, LinearLayout.LayoutParams(0, -2, 1f))
    sheet.addView(selfRow, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(8) })
    sheet.addView(result, LinearLayout.LayoutParams(-1, -2))

    sheet.addView(sectionTitle("内存"))
    val memoryRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
    memoryRow.addView(actionButton("预热默认 LLM") { loadModel("默认模型", "llm", "") },
        LinearLayout.LayoutParams(0, -2, 1f).apply { marginEnd = dp(8) })
    memoryRow.addView(actionButton("释放全部模型") {
        thread {
            runCatching { EdgeClient.post("/models/unload", JSONObject().put("target", "all")) }
            runOnUiThread {
                result.text = ""
                result.setTextColor(p.muted)
                result.text = "已释放；下次检索或摘要会按需重新加载。"
                refresh()
            }
        }
    }, LinearLayout.LayoutParams(0, -2, 1f))
    sheet.addView(memoryRow, LinearLayout.LayoutParams(-1, -2))

    val footer = label("凭证已加密保存在本机，端侧接口只接受 token。配对与局域网访问请到「端侧配对」。", 12f, p.muted)
    footer.setPadding(0, dp(12), 0, 0)
    sheet.addView(footer, LinearLayout.LayoutParams(-1, -2))

    val dialog = showBottomSheet(ScrollView(this).apply {
        isFillViewport = false
        addView(sheet)
    })

    var pollPending = false
    refresh = {
        thread {
            val h = runCatching { EdgeClient.get("/health") }.getOrNull()
            val m = runCatching { EdgeClient.get("/models") }.getOrNull()
            val ix = runCatching { EdgeClient.get("/index/status") }.getOrNull()
            val wb = runCatching { EdgeClient.get("/write/status") }.getOrNull()
            wbInfo.post {
                wbInfo.text = if (wb == null) "写回状态不可读"
                else "待推 ${wb.optInt("pending")} 条 · " + (if (wb.optBoolean("loggedIn")) "已登录云端" else "未登录云端（队列会留在本地）")
            }
            val pol = runCatching { EdgeClient.get("/policy") }.getOrNull()
            val lan = runCatching { EdgeClient.get("/lan") }.getOrNull()
            // 服务没起来时的兜底：这些信息本来就在本机，不该跟着 HTTP 一起消失
            val cached = EdgeRuntime.store
            val cachedModels = cached?.manifest.orEmpty()
            val prof = DeviceProfile.detect(this@showComputePanel)
            val sb = StringBuilder()
            if (pol != null) {
                sb.append("设备：").append(pol.optString("soc"))
                    .append(" · ").append(pol.optInt("cores")).append(" 核")
                    .append(" · ").append("%.1f".format(pol.optDouble("ramGb"))).append(" GB")
                    .append(" · ").append(pol.optString("label"))
                val notes = pol.optJSONArray("notes")
                if (notes != null && notes.length() > 0) {
                    sb.append("\n提示：").append(notes.optString(0))
                }
            } else {
                sb.append("设备：").append(prof.soc).append(" · ").append(prof.cores).append(" 核")
                    .append(" · ").append("%.1f".format(prof.ramGb)).append(" GB")
                    .append(" · ").append(prof.label).append("（本机读取）")
                sb.append("\n提示：本地服务没有监听，问答不可用；点下面的「重开本地监听」。")
            }
            if (ix != null) {
                val vec = ix.optInt("vectors")
                sb.append("\n索引：${ix.optInt("docs")} 个知识块")
                // 「已向量化 0」看着像故障，其实是没建向量：当前问答走词面检索。
                // 说清楚口径，比留一个 0 让人猜好。
                sb.append(if (vec > 0) " · 已向量化 $vec" else " · 向量未建（问答走词面检索）")
                if (ix.optBoolean("building")) sb.append(" · 建库 ${(ix.optDouble("progress") * 100).toInt()}%")
                ix.optString("error").takeIf { it.isNotBlank() && it != "null" }?.let { sb.append("\n索引错误：$it") }
            }
            if (h != null) {
                val llm = h.optString("llm")
                val emb = h.optString("embed")
                sb.append("\n模型：LLM ")
                sb.append(if (llm == "未加载" || llm.isBlank()) "按需加载（第一次提问会自动载入）" else llm)
                sb.append(" · 嵌入 ")
                sb.append(if (emb == "未加载" || emb.isBlank()) "按需加载" else emb)
            }
            val building = ix?.optBoolean("building") == true
            val ixPct = (ix?.optDouble("progress") ?: 0.0).coerceIn(0.0, 1.0)
            val ixVectors = ix?.optInt("vectors") ?: 0
            val ixDocs = ix?.optInt("docs") ?: 0
            val dlId = (m?.optString("downloadId") ?: "").takeIf { it.isNotBlank() && it != "null" } ?: ""
            val pct = (m?.optDouble("progress") ?: 0.0).coerceIn(0.0, 1.0)
            val bytes = m?.optLong("bytes") ?: 0L
            val total = m?.optLong("total") ?: 0L
            val models = ArrayList<JSONObject>()
            m?.optJSONArray("models")?.let { arr ->
                for (i in 0 until arr.length()) models.add(arr.getJSONObject(i))
            }
            m?.optJSONArray("embedModels")?.let { arr ->
                for (i in 0 until arr.length()) models.add(arr.getJSONObject(i))
            }
            runOnUiThread {
                statusTitle.text = if (h != null) "本地服务在线" else "本地服务未启动（监听已断）"
                restartBtn.visibility = if (h != null) View.GONE else View.VISIBLE
                dot.setTextColor(if (h != null) p.success else p.accent2)
                statusBody.text = sb.toString()
                if (lan != null) {
                    lanOpen = lan.optBoolean("open")
                    lanInfo.text = lanText(lanOpen, lan.optString("lanIp"), lan.optInt("port", EdgeConst.PORT))
                } else {
                    lanInfo.text = "局域网状态不可读"
                }
                // 模型列表
                modelBox.removeAllViews()
                if (models.isEmpty()) {
                    if (cachedModels.isEmpty()) {
                        modelBox.addView(label("本地清单为空（服务未启动、也没缓存过清单），点右上角「刷新」重试。", 12f, p.muted))
                    } else {
                        modelBox.addView(label("服务未启动，下面是本机缓存的清单：", 12f, p.muted))
                        cachedModels.forEach { m ->
                            val state = if (cached?.installed(m) == true) "已下载" else "未下载"
                            modelBox.addView(label("· ${m.label.ifBlank { m.id }}（${m.role}）· $state", 13f, p.text)
                                .apply { setPadding(0, dp(4), 0, 0) })
                        }
                    }
                }
                models.forEach { o ->
                    val (rl, rx) = renderModelRow(o, dlId, pct)
                    modelBox.addView(rl, LinearLayout.LayoutParams(-1, -2))
                    modelBox.addView(rx, LinearLayout.LayoutParams(-1, -2))
                }
                if (models.isNotEmpty()) {
                    modelBox.addView(label("同时只加载一个 LLM，切换会自动释放旧模型。", 12f, p.muted)
                        .apply { setPadding(0, dp(6), 0, 0) })
                    // 4.4.1：这一段原来写死了"每题约 18 秒"，改完提示词就变成了假数字。
                    // 现在优先读本机最近一次自检结果，没有就只说选型建议，不编数字。
                    val last = runCatching {
                        val f = java.io.File(this@showComputePanel.filesDir, "selftest.json")
                        if (f.exists()) JSONObject(f.readText()) else null
                    }.getOrNull()
                    val line = if (last != null) {
                        "最近一次自检：" + EdgeSelfTest.brief(last).replace("\n", " · ")
                    } else {
                        "还没跑过自检；内存 4GB 以上建议 q4 1.5，q3 只当救急。"
                    }
                    modelBox.addView(label(line, 12f, p.muted).apply { setPadding(0, dp(4), 0, 0) })
                }
                // 档位是猜的：按内存/核数判低配就不会给 LLM，这里留个人工开关
                if (pol?.optBoolean("allowLlm") == false) {
                    val forced = EdgeOverrides.forceLlm(this@showComputePanel)
                    val row = LinearLayout(this@showComputePanel).apply { orientation = LinearLayout.HORIZONTAL }
                    row.addView(label(
                        if (forced) "已强制启用（上下文 2048，可能变慢）" else "本机被判为低配，默认不加载 LLM",
                        12f, if (forced) p.success else p.muted
                    ), LinearLayout.LayoutParams(0, -2, 1f))
                    row.addView(actionButton(if (forced) "恢复按档位" else "强制启用") {
                        thread {
                            runCatching {
                                EdgeClient.post("/models/override", JSONObject().put("on", !forced))
                            }
                            runOnUiThread { refresh() }
                        }
                    }, LinearLayout.LayoutParams(-2, -2))
                    modelBox.addView(row, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(6) })
                }
                // 小模型档位：默认只摘原句（零幻觉），想要它自己组织语言得手动开
                run {
                    val genSmall = EdgeOverrides.genSmall(this@showComputePanel)
                    val row = LinearLayout(this@showComputePanel).apply { orientation = LinearLayout.HORIZONTAL }
                    row.addView(label(
                        if (genSmall) "小模型：生成答案（实测十题只对 3~4 题，还会反向瞎答，不建议）" else "小模型：只给检索结果（不生成，零幻觉）",
                        12f, if (genSmall) p.muted else p.success
                    ), LinearLayout.LayoutParams(0, -2, 1f))
                    row.addView(actionButton(if (genSmall) "改成摘录" else "让它生成") {
                        EdgeOverrides.setGenSmall(this@showComputePanel, !genSmall)
                        refresh()
                    }, LinearLayout.LayoutParams(-2, -2))
                    modelBox.addView(row, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(6) })
                }
                indexInfo.text = if (ix != null) {
                    "已索引 ${ixDocs} 个知识块，向量 ${ixVectors} 条" + if (building) " · 建库中 ${(ixPct * 100).toInt()}%" else ""
                } else "索引状态不可用"
                if (dlId.isNotBlank()) {
                    progress.visibility = View.VISIBLE
                    progress.progress = (pct * 1000).toInt()
                    progressText.visibility = View.VISIBLE
                    val mb = if (total > 0) " %.0f/%.0f MB".format(bytes / 1048576.0, total / 1048576.0) else ""
                    progressText.text = "下载 $dlId · ${(pct * 100).toInt()}%$mb"
                } else if (building) {
                    progress.visibility = View.VISIBLE
                    progress.progress = (ixPct * 1000).toInt()
                    progressText.visibility = View.VISIBLE
                    progressText.text = "建索引 ${(ixPct * 100).toInt()}% · $ixVectors/$ixDocs"
                } else {
                    progress.visibility = View.GONE
                    progressText.visibility = View.GONE
                }
                if (!pollPending && dialog.isShowing) {
                    pollPending = true
                    statusBody.postDelayed({
                        pollPending = false
                        if (dialog.isShowing) refresh()
                    }, if (dlId.isNotBlank() || building) 900 else 3000)
                }
            }
        }
    }

    dialog.setOnShowListener {
        refresh()
        dialog.window?.decorView?.post {
            val maxH = (resources.displayMetrics.heightPixels * 0.88f).toInt()
            val target = (sheet.height + dp(24)).coerceAtMost(maxH)
            if (target > 0) {
                val wide = resources.configuration.screenWidthDp >= 720
                dialog.window?.setLayout(if (wide) dp(640) else -1, target)
            }
        }
    }
    refresh()
}
