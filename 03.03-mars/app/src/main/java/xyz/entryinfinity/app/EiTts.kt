package xyz.entryinfinity.app

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.util.Log
import com.k2fsa.sherpa.onnx.GenerationConfig
import com.k2fsa.sherpa.onnx.OfflineTts
import com.k2fsa.sherpa.onnx.OfflineTtsConfig
import com.k2fsa.sherpa.onnx.OfflineTtsMatchaModelConfig
import com.k2fsa.sherpa.onnx.OfflineTtsModelConfig
import com.k2fsa.sherpa.onnx.OfflineTtsSupertonicModelConfig
import xyz.entryinfinity.core.LangText
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * 端侧朗读：两套引擎，按语种切。
 *
 * - 中文：matcha-icefall-zh-baker（75MB，女声，22.05kHz）。中文四声和停顿最稳，
 *   俄语/英语模型读中文基本是灾难，所以中文单独一套。
 * - 俄语 / 英语 / 另外 29 种语言：Supertonic 3 int8（约 130MB，10 个音色，44.1kHz）。
 *   一个包覆盖 31 种语言，不需要 espeak（这点很关键：sherpa 的 piper 路径依赖
 *   espeak-ng，而官方 aar 没编进去，piper 的俄语模型在安卓上跑不了）。
 *
 * 两套引擎都走 filesDir 绝对路径加载，assetManager 必须传 null，
 * 否则 sherpa 只按 assets 相对路径找文件（file-utils.cc）。
 */
object EiTts {

    private const val TAG = "EiTts"
    private const val MAX_QUEUE = 64
    private const val PREFS = "ei_tts"

    @Volatile var state: String = "未安装"
        private set
    @Volatile var ready: Boolean = false
        private set
    @Volatile var speaking: Boolean = false
        private set
    @Volatile var activeLang: String = LangText.ZH
        private set

    private var zhEngine: OfflineTts? = null
    private var multiEngine: OfflineTts? = null

    private var track: AudioTrack? = null
    private var worker: Thread? = null
    private val queue = LinkedBlockingQueue<Item>(MAX_QUEUE)
    private val generation = AtomicInteger(0)

    var onState: ((String) -> Unit)? = null
    var onSpeak: ((String) -> Unit)? = null

    private data class Item(val text: String, val lang: String, val sid: Int, val speed: Float)

    // ---------------------------------------------------------------- 目录 / 状态

    /** 中文 matcha 模型目录。 */
    fun dir(ctx: Context): File = File(ctx.filesDir, "tts")

    /** 多语 Supertonic 模型目录。 */
    fun multiDir(ctx: Context): File = File(ctx.filesDir, "tts-multi")

    private val zhFiles = listOf("model-steps-3.onnx", "hifigan_v2.onnx", "lexicon.txt", "tokens.txt")
    private val multiFiles = listOf(
        "duration_predictor.int8.onnx", "text_encoder.int8.onnx", "vector_estimator.int8.onnx",
        "vocoder.int8.onnx", "tts.json", "unicode_indexer.bin", "voice.bin"
    )

    fun isMulti(lang: String): Boolean = lang == LangText.RU || lang == LangText.EN

    fun installed(ctx: Context, lang: String): Boolean {
        val d = if (isMulti(lang)) multiDir(ctx) else dir(ctx)
        val files = if (isMulti(lang)) multiFiles else zhFiles
        return files.all { File(d, it).isFile }
    }

    fun sizeBytes(ctx: Context, lang: String): Long {
        val d = if (isMulti(lang)) multiDir(ctx) else dir(ctx)
        if (!d.isDirectory) return 0
        return d.walkTopDown().filter { it.isFile }.sumOf { it.length() }
    }

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /** 音色（Supertonic 0..9）。 */
    fun speaker(ctx: Context): Int = prefs(ctx).getInt("speaker", 0).coerceIn(0, 9)

    fun setSpeaker(ctx: Context, id: Int) {
        prefs(ctx).edit().putInt("speaker", id.coerceIn(0, 9)).apply()
    }

    /** 语速：跟读场景常用 0.7。 */
    fun speed(ctx: Context): Float = prefs(ctx).getFloat("speed", 1.0f).coerceIn(0.5f, 1.4f)

    /**
     * ONNX 线程数。
     *
     * 原来写死 2，在 8 Gen 3 这类 1+3+2+2 的机器上明显吃不满：Supertonic 的
     * vector_estimator 是大头，多给两个性能核能少三分之一时间。默认按档位取 4，
     * 允许用 prefs 覆盖（`ttsSetThreads`）做 A/B，测完写回默认值。
     */
    fun threads(ctx: Context): Int {
        val forced = prefs(ctx).getInt("threads", 0)
        if (forced in 1..8) return forced
        val p = EdgeRuntime.profile ?: DeviceProfile.detect(ctx)
        return if (p.tier == "high") 4 else 2
    }

    fun setThreads(ctx: Context, n: Int) {
        prefs(ctx).edit().putInt("threads", n.coerceIn(0, 8)).apply()
    }

    fun setSpeed(ctx: Context, v: Float) {
        prefs(ctx).edit().putFloat("speed", v.coerceIn(0.5f, 1.4f)).apply()
    }

    // ---------------------------------------------------------------- 加载

    /** 按语种加载对应引擎（幂等）。 */
    fun load(ctx: Context, lang: String = LangText.ZH): Boolean {
        val multi = isMulti(lang)
        val cached = if (multi) multiEngine else zhEngine
        if (cached != null) {
            ready = true
            return true
        }
        if (!installed(ctx, lang)) {
            state = if (multi) "未安装多语模型" else "未安装中文模型"
            return false
        }
        return synchronized(this) {
            val again = if (multi) multiEngine else zhEngine
            if (again != null) {
                ready = true
                return true
            }
            val t0 = System.currentTimeMillis()
            runCatching {
                val tts = if (multi) buildMulti(ctx) else buildZh(ctx)
                if (tts.sampleRate() <= 0) error("sherpa 返回非法采样率")
                if (multi) multiEngine = tts else zhEngine = tts
                ready = true
                activeLang = lang
                state = (if (multi) "多语就绪" else "中文就绪") +
                    " · ${tts.sampleRate()}Hz · 加载 ${System.currentTimeMillis() - t0}ms"
                Log.i(TAG, state)
                startWorker(ctx)
                true
            }.getOrElse { e ->
                ready = false
                state = "加载失败：${e.message}"
                Log.w(TAG, "load failed", e)
                if (e is OutOfMemoryError) {
                    releaseOther(lang)
                }
                false
            }
        }
    }

    private fun buildZh(ctx: Context): OfflineTts {
        val d = dir(ctx)
        val matcha = OfflineTtsMatchaModelConfig(
            acousticModel = File(d, "model-steps-3.onnx").absolutePath,
            vocoder = File(d, "hifigan_v2.onnx").absolutePath,
            lexicon = File(d, "lexicon.txt").absolutePath,
            tokens = File(d, "tokens.txt").absolutePath,
            dataDir = "",
            dictDir = File(d, "dict").let { if (it.isDirectory) it.absolutePath else "" },
            noiseScale = 0.667f,
            lengthScale = 1.0f
        )
        val fsts = listOf("phone.fst", "date.fst", "number.fst")
            .map { File(d, it) }
            .filter { it.isFile }
            .joinToString(",") { it.absolutePath }
        val cfg = OfflineTtsConfig(
            model = OfflineTtsModelConfig(matcha = matcha, numThreads = threads(ctx), debug = false, provider = "cpu"),
            ruleFsts = fsts,
            ruleFars = "",
            maxNumSentences = 1,
            silenceScale = 0.2f
        )
        return OfflineTts(assetManager = null, config = cfg)
    }

    private fun buildMulti(ctx: Context): OfflineTts {
        val d = multiDir(ctx)
        val st = OfflineTtsSupertonicModelConfig(
            durationPredictor = File(d, "duration_predictor.int8.onnx").absolutePath,
            textEncoder = File(d, "text_encoder.int8.onnx").absolutePath,
            vectorEstimator = File(d, "vector_estimator.int8.onnx").absolutePath,
            vocoder = File(d, "vocoder.int8.onnx").absolutePath,
            ttsJson = File(d, "tts.json").absolutePath,
            unicodeIndexer = File(d, "unicode_indexer.bin").absolutePath,
            voiceStyle = File(d, "voice.bin").absolutePath
        )
        val cfg = OfflineTtsConfig(
            model = OfflineTtsModelConfig(supertonic = st, numThreads = threads(ctx), debug = false, provider = "cpu"),
            ruleFsts = "",
            ruleFars = "",
            maxNumSentences = 1,
            silenceScale = 0.2f
        )
        return OfflineTts(assetManager = null, config = cfg)
    }

    /** 内存吃紧时把另一套引擎放掉。 */
    private fun releaseOther(lang: String) {
        runCatching {
            if (isMulti(lang)) {
                zhEngine?.release()
                zhEngine = null
            } else {
                multiEngine?.release()
                multiEngine = null
            }
        }
    }

    // ---------------------------------------------------------------- 播放

    private fun startWorker(ctx: Context) {
        if (worker?.isAlive == true) return
        worker = Thread({
            while (true) {
                val item = try {
                    queue.poll(30, TimeUnit.SECONDS) ?: continue
                } catch (e: InterruptedException) {
                    break
                }
                if (item.text == "__STOP__") {
                    speaking = false
                    onSpeak?.invoke("done")
                    releaseTrack()
                    continue
                }
                val multi = isMulti(item.lang)
                var engine = if (multi) multiEngine else zhEngine
                if (engine == null) {
                    if (!load(ctx, item.lang)) {
                        speaking = false
                        continue
                    }
                    engine = if (multi) multiEngine else zhEngine
                }
                val tts = engine ?: continue
                speaking = true
                onSpeak?.invoke("start")
                try {
                    val audio = if (multi) {
                        val cfg = GenerationConfig(
                            speed = item.speed,
                            sid = item.sid,
                            extra = mapOf("lang" to item.lang)
                        )
                        tts.generateWithConfig(item.text, cfg)
                    } else {
                        tts.generate(item.text, 0, item.speed)
                    }
                    val samples = audio.samples
                    if (samples != null && samples.isNotEmpty()) {
                        val rate = if (audio.sampleRate > 0) audio.sampleRate else tts.sampleRate()
                        play(samples, rate)
                    }
                } catch (e: Throwable) {
                    Log.w(TAG, "synth failed: ${item.text.take(24)}", e)
                }
                if (queue.isEmpty()) {
                    speaking = false
                    onSpeak?.invoke("done")
                }
            }
        }, "ei-tts").apply {
            isDaemon = true
            priority = Thread.NORM_PRIORITY - 1
            start()
        }
    }

    private fun ensureTrack(rate: Int) {
        val t = track
        if (t != null && t.state == AudioTrack.STATE_INITIALIZED && t.sampleRate == rate) return
        releaseTrack()
        val minBuf = AudioTrack.getMinBufferSize(
            rate,
            AudioFormat.CHANNEL_OUT_MONO,
            AudioFormat.ENCODING_PCM_FLOAT
        )
        val buf = if (minBuf > 0) minBuf * 2 else rate / 2
        val nt = AudioTrack.Builder()
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
            )
            .setAudioFormat(
                AudioFormat.Builder()
                    .setEncoding(AudioFormat.ENCODING_PCM_FLOAT)
                    .setSampleRate(rate)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                    .build()
            )
            .setTransferMode(AudioTrack.MODE_STREAM)
            .setBufferSizeInBytes(buf)
            .build()
        nt.play()
        track = nt
    }

    private fun play(samples: FloatArray, rate: Int) {
        ensureTrack(rate)
        val t = track ?: return
        var offset = 0
        while (offset < samples.size) {
            val n = minOf(2048, samples.size - offset)
            val w = t.write(samples, offset, n, AudioTrack.WRITE_BLOCKING)
            if (w <= 0) break
            offset += w
        }
    }

    private fun releaseTrack() {
        runCatching { track?.pause(); track?.flush(); track?.release() }
        track = null
    }

    // ---------------------------------------------------------------- 朗读

    /**
     * 朗读一段文本。lang 为空时按字符集自动判定（西里尔→俄语，汉字→中文，其余→英语）。
     * 返回 false 表示该语种的端侧模型没装，调用方可以退回系统 TTS。
     */
    fun speak(ctx: Context, text: String, lang: String = "", onFail: (() -> Unit)? = null): Boolean {
        val code = if (lang.isBlank()) LangText.detect(text) else lang
        if (!load(ctx, code)) {
            onFail?.invoke()
            return false
        }
        val body = LangText.prepare(text, code).trim()
        if (body.isEmpty()) return false
        stop()
        generation.incrementAndGet()
        activeLang = code
        val sid = if (isMulti(code)) speaker(ctx) else 0
        val sp = speed(ctx)
        for (s in split(body)) {
            if (!queue.offer(Item(s, code, sid, sp))) break
        }
        return true
    }

    /**
     * 自检用：整段合成（不播放），把音频存成 wav 并返回一行 JSON。
     * 用来在真机/模拟器上量 RTF 与首句耗时，代替 python 侧的对照数字。
     */
    fun synthBench(ctx: Context, text: String, lang: String = "", speed: Float = -1f): String {
        val code = if (lang.isBlank()) LangText.detect(text) else lang
        if (!load(ctx, code)) return "{\"loaded\":false,\"state\":\"" + state + "\"}"
        val multi = isMulti(code)
        val tts = (if (multi) multiEngine else zhEngine) ?: return "{\"loaded\":false}"
        val sp = if (speed > 0f) speed else speed(ctx)
        val sid = if (multi) speaker(ctx) else 0
        val norm = LangText.prepare(text, code)
        val parts = split(norm)
        var rate = tts.sampleRate()
        var total = 0L
        var firstMs = -1L
        val all = ArrayList<FloatArray>()
        val t0 = System.currentTimeMillis()
        for (p in parts) {
            val a = if (multi) {
                tts.generateWithConfig(p, GenerationConfig(speed = sp, sid = sid, extra = mapOf("lang" to code)))
            } else {
                tts.generate(p, 0, sp)
            }
            if (firstMs < 0) firstMs = System.currentTimeMillis() - t0
            val sm = a.samples ?: continue
            all.add(sm)
            total += sm.size
            if (a.sampleRate > 0) rate = a.sampleRate
        }
        val ms = System.currentTimeMillis() - t0
        val secs = total.toFloat() / rate
        val wav = File(ctx.filesDir, "tts-bench.wav")
        runCatching { writeWav(wav, all, rate) }
        return "{\"loaded\":true,\"lang\":\"" + code + "\",\"speed\":" + sp +
            ",\"rate\":" + rate +
            ",\"speakers\":" + runCatching { tts.numSpeakers() }.getOrDefault(0) +
            ",\"secs\":" + String.format("%.2f", secs) +
            ",\"ms\":" + ms +
            ",\"firstMs\":" + firstMs +
            ",\"sentences\":" + parts.size +
            ",\"chars\":" + norm.length +
            ",\"rtf\":" + String.format("%.3f", ms / 1000.0 / secs.coerceAtLeast(0.01f)) +
            ",\"norm\":\"" + norm.replace("\"", "'").replace("\n", " ") + "\"" +
            ",\"wav\":\"" + wav.absolutePath + "\"}"
    }

    private fun writeWav(out: File, chunks: List<FloatArray>, rate: Int) {
        val total = chunks.sumOf { it.size }
        val bytes = total * 2
        java.io.DataOutputStream(java.io.BufferedOutputStream(FileOutputStream(out))).use { d ->
            fun le16(v: Int) { d.write(v and 0xFF); d.write((v shr 8) and 0xFF) }
            fun le32(v: Int) { le16(v and 0xFFFF); le16((v shr 16) and 0xFFFF) }
            d.write("RIFF".toByteArray()); le32(36 + bytes); d.write("WAVE".toByteArray())
            d.write("fmt ".toByteArray()); le32(16); le16(1); le16(1); le32(rate); le32(rate * 2); le16(2); le16(16)
            d.write("data".toByteArray()); le32(bytes)
            for (c in chunks) for (f in c) {
                val v = (f.coerceIn(-1f, 1f) * 32767).toInt()
                le16(if (v < 0) v + 65536 else v)
            }
        }
    }

    fun stop() {
        queue.clear()
        queue.offer(Item("__STOP__", LangText.ZH, 0, 1f))
        speaking = false
    }

    fun shutdown() {
        stop()
        runCatching { zhEngine?.release() }
        runCatching { multiEngine?.release() }
        zhEngine = null
        multiEngine = null
        ready = false
        state = "未加载"
    }

    /** 按标点切句，单句不超过 ~60 字，避免一次合成太长的音频。 */
    fun split(text: String): List<String> {
        val out = ArrayList<String>()
        val sb = StringBuilder()
        fun flush() {
            val s = sb.toString().trim()
            if (s.isNotEmpty()) out.add(s)
            sb.setLength(0)
        }
        for (c in text) {
            sb.append(c)
            if (c in "。！？；!?;\n.…" || (c == '，' && sb.length >= 40) || sb.length >= 60) flush()
        }
        flush()
        return out
    }
}