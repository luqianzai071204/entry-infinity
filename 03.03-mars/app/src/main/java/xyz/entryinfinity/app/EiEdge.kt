package xyz.entryinfinity.app
import xyz.entryinfinity.core.LangText
import xyz.entryinfinity.core.UrlPolicy


import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.util.Log
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.widget.Toast
import org.json.JSONArray
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale
import java.util.UUID

/**
 * 端侧能力层（r16）。
 *
 * 设计原则：服务器只负责它独有的东西（DSH、书库、账号、备份），
 * 凡是手机上就能做完的（语音转写、朗读、通知、离线排队、状态探测）都放在端侧，
 * 通过 window.EI 暴露给页面，反向事件走 window.__EI.onXxx。
 */
class EiEdge(
    private val activity: MainActivity,
    /** 把 JS 注入当前前台 WebView（主线程） */
    private val emit: (String) -> Unit,
    /** 复用现有的下载协调器 */
    private val startDownload: (String, String?) -> Unit,
    /** 申请录音权限，返回是否已经拿到 */
    private val ensureMic: () -> Boolean,
) {
    private val ctx: Context = activity.applicationContext
    private val main = Handler(Looper.getMainLooper())
    private val outbox by lazy { OutboxRunner.sharedStore(ctx) }

    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private var ttsPending: Pair<String, String>? = null
    private var ttsTried: MutableSet<String> = mutableSetOf()
    private var ttsError = ""
    private val ttsId: String get() = "ei-" + UUID.randomUUID()

    private var recognizer: SpeechRecognizer? = null
    private var listening = false
    var speaking = false
        private set

    val js = JsApi()

    init {
        runCatching { hookOfflineTts() }
    }

    /** 原生侧触发一次听写（聊天页麦克风按钮用） */
    fun startVoice(): Boolean = listen("zh-CN")

    fun shutdown() {
        runCatching { recognizer?.destroy() }
        recognizer = null
        runCatching { tts?.stop(); tts?.shutdown() }
        tts = null
        ttsReady = false
    }

    // ---------------------------------------------------------------- JS 桥

    inner class JsApi {
        @JavascriptInterface
        fun info(): String = JSONObject().apply {
            put("app", versionName())
            put("pkg", ctx.packageName)
            put("sdk", Build.VERSION.SDK_INT)
            put("model", Build.MODEL)
            put("brand", Build.BRAND)
            put("webview", webViewVersion())
            put("locale", Locale.getDefault().toLanguageTag())
            put("net", netJson().toString())
            put("battery", battery())
            put("tts", ttsReady)
            put("ttsError", ttsError)
            put("mic", hasMic())
            put("pending", runCatching { outbox.pendingCount() }.getOrDefault(0))
        }.toString()

        @JavascriptInterface
        fun net(): String = netJson().toString()

        @JavascriptInterface
        fun ping(): Int = Probe.ping()

        @JavascriptInterface
        fun health(): String = Probe.health(ctx)

        @JavascriptInterface
        fun speak(text: String?, lang: String?): Boolean = this@EiEdge.speak(text, lang)

        @JavascriptInterface
        fun stopSpeak(): Boolean = this@EiEdge.stopSpeak()

        @JavascriptInterface
        fun speaking(): Boolean = speaking

        @JavascriptInterface
        fun voice(lang: String?): Boolean = this@EiEdge.listen(lang)

        @JavascriptInterface
        fun voiceStop(): Boolean {
            main.post { cancelVoice() }
            return true
        }

        @JavascriptInterface
        fun toast(message: String?) {
            val safe = message?.take(200) ?: return
            main.post { android.widget.Toast.makeText(ctx, safe, android.widget.Toast.LENGTH_SHORT).show() }
        }

        @JavascriptInterface
        fun vibrate(ms: Int) {
            val millis = ms.coerceIn(10, 600)
            runCatching {
                val v = ctx.getSystemService(Vibrator::class.java) ?: return
                if (Build.VERSION.SDK_INT >= 26) {
                    v.vibrate(VibrationEffect.createOneShot(millis.toLong(), VibrationEffect.DEFAULT_AMPLITUDE))
                } else {
                    @Suppress("DEPRECATION") v.vibrate(millis.toLong())
                }
            }
        }

        @JavascriptInterface
        fun notify(title: String?, body: String?): Boolean = this@EiEdge.notify(title, body)

        @JavascriptInterface
        fun share(text: String?) {
            if (text.isNullOrBlank()) return
            main.post {
                val send = Intent(Intent.ACTION_SEND).apply {
                    type = "text/plain"
                    putExtra(Intent.EXTRA_TEXT, text)
                }
                runCatching {
                    ctx.startActivity(
                        Intent.createChooser(send, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    )
                }
            }
        }

        @JavascriptInterface
        fun copy(text: String?) {
            if (text == null) return
            main.post {
                runCatching {
                    val cb = ctx.getSystemService(ClipboardManager::class.java)
                    cb.setPrimaryClip(ClipData.newPlainText("EI", text))
                }
            }
        }

        @JavascriptInterface
        fun paste(): String = runCatching {
            val cb = ctx.getSystemService(ClipboardManager::class.java)
            cb.primaryClip?.getItemAt(0)?.coerceToText(ctx)?.toString().orEmpty()
        }.getOrDefault("")

        @JavascriptInterface
        fun download(url: String?, name: String?) {
            if (url.isNullOrBlank()) return
            main.post { startDownload(url, name) }
        }

        /** 入队一条离线请求；payload = {url, method, body, headers} */
        @JavascriptInterface
        fun queue(payload: String?): Long = runCatching {
            val json = JSONObject(payload ?: return@runCatching -1L)
            val url = json.optString("url")
            if (url.isBlank() || UrlPolicy.decide(url) != UrlPolicy.Destination.WEB_VIEW) return@runCatching -1L
            val id = outbox.enqueue(
                url = url,
                method = json.optString("method", "POST").uppercase(Locale.ROOT),
                body = json.optString("body").ifBlank { null },
                headers = json.optJSONObject("headers")?.toString()
            )
            scheduleFlush(ctx)
            id
        }.getOrDefault(-1L)

        @JavascriptInterface
        fun queueCount(): Int = runCatching { outbox.pendingCount() }.getOrDefault(0)

        @JavascriptInterface
        fun queueFlush(): Int {
            Thread {
                val left = OutboxRunner.flush(ctx)
                emit("window.__EI&&__EI.onQueue($left);")
            }.start()
            return queueCount()
        }

        @JavascriptInterface
        fun queueClear(): Int {
            outbox.clearAll()
            emit("window.__EI&&__EI.onQueue(0);")
            return 0
        }

        @JavascriptInterface
        fun insertText(text: String?) {
            val safe = text ?: return
            emit("window.__EI&&__EI.insertText(${JSONObject.quote(safe)});")
        }

        @JavascriptInterface
        fun log(message: String?) {
            Log.d("EI-EDGE", message.orEmpty().take(400))
        }
    }

    // -------------------------------------------------------------- 系统探针

    private fun versionName(): String = runCatching {
        ctx.packageManager.getPackageInfo(ctx.packageName, 0).versionName.orEmpty()
    }.getOrDefault("")

    @Suppress("DEPRECATION")
    private fun webViewVersion(): String =
        runCatching { android.webkit.WebView.getCurrentWebViewPackage()?.versionName.orEmpty() }
            .getOrDefault("")

    private fun battery(): Int = runCatching {
        ctx.getSystemService(BatteryManager::class.java)
            ?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) ?: -1
    }.getOrDefault(-1)

    private fun hasMic(): Boolean =
        ctx.checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    private fun netJson(): JSONObject {
        val cm = ctx.getSystemService(ConnectivityManager::class.java)
        val caps = cm?.activeNetwork?.let { cm.getNetworkCapabilities(it) }
        val type = when {
            caps == null -> "none"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
            else -> "other"
        }
        val metered = caps?.let { !it.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) } ?: false
        val validated = caps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) ?: false
        return JSONObject().apply {
            put("type", type)
            put("online", caps != null && validated)
            put("metered", metered)
        }
    }


    /** 端侧朗读的状态/事件转发到网页层，与系统 TTS 的 __EI.onSpeak 协议一致。 */
    private fun hookOfflineTts() {
        EiTts.onSpeak = { evt ->
            speaking = evt == "start"
            emit("window.__EI&&__EI.onSpeak('" + evt + "');")
        }
        EiTts.onState = { msg -> Log.i("EI-EDGE", "tts: " + msg) }
    }

    // -------------------------------------------------------------- 语音朗读

    private fun ensureTts(): TextToSpeech? {
        tts?.let { return it }
        ttsTried = mutableSetOf()
        tts = buildTts(null) // 先试系统默认引擎
        return tts
    }

    /** 默认引擎失败时，逐个试系统里能被看见的引擎（Android 11 起需要 <queries> 才看得到） */
    private fun buildTts(engineName: String?): TextToSpeech {
        val engine = TextToSpeech(ctx, { status ->
            if (status == TextToSpeech.SUCCESS) {
                ttsReady = true
                ttsError = ""
                ttsPending?.let { (text, lang) ->
                    ttsPending = null
                    speak(text, lang)
                }
            } else {
                ttsReady = false
                val next = nextEngineName()
                if (next != null) {
                    Log.i("EI-EDGE", "TTS 默认引擎失败($status)，改用 $next")
                    runCatching { tts?.shutdown() }
                    tts = buildTts(next)
                } else {
                    ttsError = "本机没有可用的语音引擎"
                    ttsPending = null
                    Log.w("EI-EDGE", "TTS init failed: $status")
                    main.post {
                        Toast.makeText(ctx, "本机没有可用的语音引擎，朗读不可用", Toast.LENGTH_SHORT).show()
                    }
                }
            }
        }, engineName)
        engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(utteranceId: String?) {
                speaking = true
                emit("window.__EI&&__EI.onSpeak('start');")
            }

            override fun onDone(utteranceId: String?) {
                speaking = false
                emit("window.__EI&&__EI.onSpeak('done');")
            }

            @Deprecated("Deprecated in Java")
            override fun onError(utteranceId: String?) {
                speaking = false
                emit("window.__EI&&__EI.onSpeak('error');")
            }
        })
        return engine
    }

    private fun nextEngineName(): String? {
        val names = runCatching {
            ctx.packageManager
                .queryIntentServices(Intent("android.intent.action.TTS_SERVICE"), 0)
                .mapNotNull { it.serviceInfo?.packageName }
        }.getOrDefault(emptyList())
        return names.firstOrNull { name -> ttsTried.add(name) }
    }

    private fun speak(text: String?, lang: String?): Boolean {
        val body = text?.trim().orEmpty()
        if (body.isBlank() || body.length > 4000) return false
        // 端侧优先：中文 matcha、俄/英 Supertonic，按 lang 或其缺省时的字符集判定，
        // 对应模型不在时自动退回系统 TTS。
        val want = (lang ?: "").lowercase().let {
            when {
                it.startsWith("zh") -> LangText.ZH
                it.startsWith("ru") -> LangText.RU
                it.startsWith("en") -> LangText.EN
                else -> LangText.detect(body)
            }
        }
        if (EiTts.installed(ctx, want)) {
            val ok = EiTts.speak(ctx, body, want) { fallbackSpeak(body, lang) }
            if (ok) return true
        }
        main.post { fallbackSpeak(body, lang) }
        return true
    }

    /** 系统 TTS 兜底（原来的逻辑原样保留）。 */
    private fun fallbackSpeak(body: String, lang: String?) {
        main.post {
            val engine = ensureTts() ?: return@post
            if (!ttsReady) {
                ttsPending = body to (lang ?: "zh-CN")
                return@post
            }
            val locale = Locale.forLanguageTag(lang ?: "zh-CN")
            engine.language = locale
            engine.setSpeechRate(1.02f)
            speaking = true
            engine.speak(body, TextToSpeech.QUEUE_FLUSH, null, ttsId)
        }
    }

    private fun stopSpeak(): Boolean {
        runCatching { EiTts.stop() }
        main.post {
            runCatching { tts?.stop() }
            speaking = false
        }
        return true
    }

    // -------------------------------------------------------------- 端侧转写

    private fun listen(lang: String?): Boolean {
        if (!hasMic() && !ensureMic()) return false
        main.post {
            if (listening) return@post
            val engine = recognizer ?: SpeechRecognizer.createSpeechRecognizer(ctx).also { r ->
                r.setRecognitionListener(listener)
                recognizer = r
            }
            @Suppress("DEPRECATION")
            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(
                    RecognizerIntent.EXTRA_LANGUAGE_MODEL,
                    RecognizerIntent.LANGUAGE_MODEL_FREE_FORM
                )
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang ?: "zh-CN")
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            }
            runCatching {
                engine.startListening(intent)
                listening = true
                emit("window.__EI&&__EI.onVoiceState('listening');")
            }.onFailure {
                listening = false
                emit("window.__EI&&__EI.onVoiceState('unavailable');")
            }
        }
        return true
    }

    private fun cancelVoice() {
        if (!listening) return
        runCatching { recognizer?.cancel() }
        listening = false
        emit("window.__EI&&__EI.onVoiceState('stop');")
    }

    private val listener = object : RecognitionListener {
        override fun onReadyForSpeech(params: android.os.Bundle?) {
            emit("window.__EI&&__EI.onVoiceState('ready');")
        }

        override fun onBeginningOfSpeech() {}

        override fun onRmsChanged(rmsdB: Float) {
            emit(String.format(Locale.ROOT, "window.__EI&&__EI.onVoiceRms(%.1f);", rmsdB))
        }

        override fun onBufferReceived(buffer: ByteArray?) {}

        override fun onEndOfSpeech() {
            emit("window.__EI&&__EI.onVoiceState('stop');")
        }

        override fun onError(error: Int) {
            listening = false
            emit("window.__EI&&__EI.onVoiceError($error);")
        }

        override fun onResults(results: android.os.Bundle?) {
            listening = false
            val text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                ?.firstOrNull().orEmpty()
            emit("window.__EI&&__EI.onVoice(${JSONObject.quote(text)},true);")
        }

        override fun onPartialResults(partialResults: android.os.Bundle?) {
            val text = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                ?.firstOrNull().orEmpty()
            if (text.isNotEmpty()) {
                emit("window.__EI&&__EI.onVoice(${JSONObject.quote(text)},false);")
            }
        }

        override fun onEvent(eventType: Int, params: android.os.Bundle?) {}
    }

    // ---------------------------------------------------------------- 通知

    private fun notify(title: String?, body: String?): Boolean {
        val t = title?.take(60) ?: return false
        val b = body?.take(600).orEmpty()
        if (Build.VERSION.SDK_INT >= 33 &&
            ctx.checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED
        ) {
            main.post { activity.requestNotificationPermission() }
            return false
        }
        main.post {
            val nm = ctx.getSystemService(NotificationManager::class.java) ?: return@post
            runCatching {
                nm.createNotificationChannel(
                    NotificationChannel(CHANNEL, "Entry Infinity", NotificationManager.IMPORTANCE_DEFAULT)
                )
                val open = PendingIntent.getActivity(
                    ctx, 0,
                    Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
                    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
                )
                val n = Notification.Builder(ctx, CHANNEL)
                    .setSmallIcon(android.R.drawable.stat_notify_sync)
                    .setContentTitle(t)
                    .setContentText(b)
                    .setStyle(Notification.BigTextStyle().bigText(b))
                    .setContentIntent(open)
                    .setAutoCancel(true)
                    .build()
                nm.notify(NOTIFY_ID, n)
            }
        }
        return true
    }

    companion object {
        const val CHANNEL = "ei-edge"
        const val NOTIFY_ID = 41
    }
}

// ------------------------------------------------------------------ 离线队列

internal class OutboxStore(ctx: Context) : SQLiteOpenHelper(ctx, "ei-outbox.db", null, 1) {

    data class Item(
        val id: Long, val url: String, val method: String,
        val body: String?, val headers: String?, val attempts: Int
    )

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            "CREATE TABLE q (id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT NOT NULL," +
                " method TEXT NOT NULL, body TEXT, headers TEXT, created INTEGER NOT NULL," +
                " attempts INTEGER NOT NULL DEFAULT 0, state INTEGER NOT NULL DEFAULT 0, err TEXT)"
        )
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {}

    fun enqueue(url: String, method: String, body: String?, headers: String?): Long {
        val values = ContentValues().apply {
            put("url", url)
            put("method", method)
            put("body", body)
            put("headers", headers)
            put("created", System.currentTimeMillis())
        }
        return writableDatabase.insert("q", null, values)
    }

    fun pendingCount(): Int = readableDatabase
        .rawQuery("SELECT COUNT(*) FROM q WHERE state = 0", null).use { c ->
            if (c.moveToFirst()) c.getInt(0) else 0
        }

    fun take(limit: Int): List<Item> {
        val list = ArrayList<Item>()
        readableDatabase.rawQuery(
            "SELECT id, url, method, body, headers, attempts FROM q WHERE state = 0" +
                " ORDER BY id LIMIT ?", arrayOf(limit.toString())
        ).use { c ->
            while (c.moveToNext()) {
                list += Item(
                    c.getLong(0), c.getString(1), c.getString(2),
                    if (c.isNull(3)) null else c.getString(3),
                    if (c.isNull(4)) null else c.getString(4),
                    c.getInt(5)
                )
            }
        }
        return list
    }

    fun done(id: Long) {
        writableDatabase.execSQL("UPDATE q SET state = 1 WHERE id = ?", arrayOf(id))
    }

    fun failed(id: Long, attempts: Int, error: String?, dead: Boolean) {
        writableDatabase.execSQL(
            "UPDATE q SET attempts = ?, state = ?, err = ? WHERE id = ?",
            arrayOf(attempts, if (dead) 2 else 0, error?.take(200), id)
        )
    }

    fun clearAll() {
        writableDatabase.execSQL("UPDATE q SET state = 1 WHERE state = 0")
    }

    fun deadCount(): Int = readableDatabase
        .rawQuery("SELECT COUNT(*) FROM q WHERE state = 2", null).use { c ->
            if (c.moveToFirst()) c.getInt(0) else 0
        }
}

internal object OutboxRunner {

    private const val MAX_ATTEMPTS = 5

    /** 把队列里能发的发掉，返回剩余待发数量 */
    fun flush(ctx: Context, limit: Int = 8): Int {
        val store = sharedStore(ctx)
        val cookie = runCatching {
            CookieManager.getInstance().getCookie(UrlPolicy.ENTRY)
        }.getOrNull()
        for (item in store.take(limit)) {
            if (UrlPolicy.decide(item.url) != UrlPolicy.Destination.WEB_VIEW) {
                store.failed(item.id, item.attempts + 1, "blocked", dead = true)
                continue
            }
            val outcome = send(item, cookie)
            when {
                outcome.code in 200..299 -> store.done(item.id)
                outcome.code in 400..499 && outcome.code != 408 && outcome.code != 429 ->
                    store.failed(item.id, item.attempts + 1, "http ${outcome.code}", dead = true)
                else -> store.failed(
                    item.id, item.attempts + 1, outcome.error ?: "http ${outcome.code}",
                    dead = item.attempts + 1 >= MAX_ATTEMPTS
                )
            }
        }
        return store.pendingCount()
    }

    private data class Outcome(val code: Int, val error: String?)

    private fun send(item: OutboxStore.Item, cookie: String?): Outcome = runCatching {
        val conn = (URL(item.url).openConnection() as HttpURLConnection).apply {
            requestMethod = item.method
            connectTimeout = 12_000
            readTimeout = 15_000
            instanceFollowRedirects = false
            setRequestProperty("Accept", "application/json")
            setRequestProperty("X-EI-Outbox", "1")
            cookie?.let { setRequestProperty("Cookie", it) }
            item.headers?.let { raw ->
                runCatching {
                    val json = JSONObject(raw)
                    json.keys().forEach { key ->
                        if (key.none { ch -> ch == '\n' || ch == '\r' }) {
                            setRequestProperty(key, json.optString(key))
                        }
                    }
                }
            }
        }
        if (item.body != null) {
            conn.doOutput = true
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8")
            OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { it.write(item.body) }
        }
        val code = conn.responseCode
        runCatching { (if (code in 200..299) conn.inputStream else conn.errorStream)?.close() }
        conn.disconnect()
        Outcome(code, null)
    }.getOrElse { Outcome(-1, it.message) }

    /** 单例：JobService / flush 共用一条连接，避免每次 new helper 被 GC 报 leaked。 */
    @Volatile private var shared: OutboxStore? = null

    internal fun sharedStore(ctx: Context): OutboxStore = shared ?: synchronized(this) {
        shared ?: OutboxStore(ctx.applicationContext).also { shared = it }
    }

    /** 端侧服务销毁时关掉这条共享连接，避免进程退出时报 db leaked。 */
    internal fun closeShared() = synchronized(this) {
        runCatching { shared?.close() }
        shared = null
    }
}

class OutboxJobService : JobService() {

    override fun onStartJob(params: JobParameters?): Boolean {
        Thread {
            val left = runCatching { OutboxRunner.flush(this, 12) }.getOrDefault(0)
            jobFinished(params, left > 0)
        }.start()
        return true
    }

    override fun onStopJob(params: JobParameters?): Boolean = true

    companion object {
        const val ID = 7391

        fun schedule(ctx: Context) {
            val scheduler = ctx.getSystemService(JobScheduler::class.java) ?: return
            if (runCatching { OutboxRunner.sharedStore(ctx).pendingCount() }.getOrDefault(0) == 0) return
            val info = JobInfo.Builder(
                ID, ComponentName(ctx, OutboxJobService::class.java)
            )
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setBackoffCriteria(15_000, JobInfo.BACKOFF_POLICY_EXPONENTIAL)
                .setPersisted(true)
                .build()
            runCatching { scheduler.schedule(info) }
        }
    }
}

internal fun scheduleFlush(ctx: Context) = OutboxJobService.schedule(ctx)

// ------------------------------------------------------------------ 服务器探针

internal object Probe {

    private const val KEY = "edge-health"

    /** 往返毫秒；-1 表示不可达 */
    fun ping(timeoutMs: Int = 1500): Int {
        val started = System.nanoTime()
        val code = runCatching {
            val conn = (URL(UrlPolicy.ENTRY + "api/ping").openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = timeoutMs
                readTimeout = timeoutMs
                setRequestProperty("Cache-Control", "no-cache")
            }
            val c = conn.responseCode
            runCatching { conn.inputStream?.close() }
            conn.disconnect()
            c
        }.getOrDefault(-1)
        if (code !in 200..399) return -1
        return ((System.nanoTime() - started) / 1_000_000L).toInt()
    }

    /** 服务器自述状态（ghealth + gall 的聚合），带 90 秒本地缓存 */
    fun health(ctx: Context): String {
        val prefs = ctx.getSharedPreferences("edge", Context.MODE_PRIVATE)
        val cached = prefs.getString(KEY, null)
        val at = prefs.getLong("edge-health-at", 0L)
        if (cached != null && System.currentTimeMillis() - at < 90_000L) return cached
        val body = runCatching {
            val conn = (URL(UrlPolicy.ENTRY + "api/health.json").openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 2500
                readTimeout = 2500
                setRequestProperty("Cache-Control", "no-cache")
            }
            val code = conn.responseCode
            val text = if (code in 200..299) conn.inputStream.bufferedReader().use { it.readText() } else null
            conn.disconnect()
            text
        }.getOrNull()
        if (body.isNullOrBlank()) return cached ?: "{}"
        prefs.edit().putString(KEY, body).putLong("edge-health-at", System.currentTimeMillis()).apply()
        return body
    }

    /** 服务器健康摘要，用于顶部状态条：巡检 12/12 · 磁盘 59% */
    fun summary(json: String): String = runCatching {
        val o = JSONObject(json)
        val parts = mutableListOf<String>()
        o.optJSONObject("gall")?.let { g ->
            val total = g.optInt("total")
            if (total > 0) parts += "巡检 ${g.optInt("passed")}/$total"
        }
        o.optJSONObject("health")?.let { h ->
            if (h.has("disk_pct")) parts += "磁盘 ${h.optInt("disk_pct")}%"
            if (h.has("mem_pct")) parts += "内存 ${h.optInt("mem_pct")}%"
        }
        parts.joinToString(" · ").ifEmpty { "端侧就绪" }
    }.getOrDefault("端侧就绪")
}
