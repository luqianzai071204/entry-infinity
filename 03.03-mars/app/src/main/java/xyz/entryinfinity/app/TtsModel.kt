package xyz.entryinfinity.app

import android.content.Context
import android.util.Log
import org.apache.commons.compress.archivers.tar.TarArchiveInputStream
import org.apache.commons.compress.compressors.bzip2.BZip2CompressorInputStream
import java.io.BufferedInputStream
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL

/**
 * 朗读模型的下载与安装。
 *
 * 两个包，各自独立安装：
 * - 中文 matcha-icefall-zh-baker（75MB）+ hifigan_v2 声码器（3.7MB）→ files/tts/
 * - 多语 Supertonic 3 int8（129MB，31 种语言 / 10 音色）→ files/tts-multi/
 *
 * 官方只发 .tar.bz2，安卓没有内置 bz2，所以走 commons-compress 解压。
 */
object TtsModel {

    private const val TAG = "EiTtsModel"

    const val TAR_URL = "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/matcha-icefall-zh-baker.tar.bz2"
    const val VOCODER_URL = "https://github.com/k2-fsa/sherpa-onnx/releases/download/vocoder-models/hifigan_v2.onnx"
    const val MULTI_URL = "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/sherpa-onnx-supertonic-3-tts-int8-2026-05-11.tar.bz2"

    /** 自建镜像根路径（nginx → /var/www/ei-models/files/）。 */
    const val MIRROR = "https://entryinfinity.xyz/api/models/files/"

    const val ZH_NAME = "matcha-icefall-zh-baker.tar.bz2"
    const val MULTI_NAME = "sherpa-onnx-supertonic-3-tts-int8-2026-05-11.tar.bz2"
    const val VOCODER_NAME = "hifigan_v2.onnx"

    private val keepZh = setOf(
        "model-steps-3.onnx",
        "lexicon.txt",
        "tokens.txt",
        "phone.fst",
        "date.fst",
        "number.fst"
    )

    private val keepMulti = setOf(
        "duration_predictor.int8.onnx",
        "text_encoder.int8.onnx",
        "vector_estimator.int8.onnx",
        "vocoder.int8.onnx",
        "tts.json",
        "unicode_indexer.bin",
        "voice.bin"
    )

    /** 中文包。 */
    fun install(ctx: Context, progress: (String, Int) -> Unit): Result<Unit> {
        val dest = EiTts.dir(ctx)
        val tmp = File(ctx.cacheDir, "tts-dl")
        if (!tmp.isDirectory && !tmp.mkdirs()) return Result.failure(IllegalStateException("无法创建缓存目录"))
        return runCatching {
            val tar = File(tmp, "matcha.tar.bz2")
            if (!tar.isFile || tar.length() < 60_000_000L) {
                var src = ""
                download(ZH_NAME, TAR_URL, tar, 60_000_000L, { src = it }) { pct ->
                    progress("模型包·$src", pct / 2)
                }
            }
            progress("解压模型", 52)
            if (!dest.isDirectory && !dest.mkdirs()) error("无法创建 ${dest.absolutePath}")
            unpack(tar, dest, keepZh, allowDict = true) { name, pct -> progress("解压 $name", 52 + pct / 3) }

            val voc = File(dest, "hifigan_v2.onnx")
            if (!voc.isFile || voc.length() < 1_000_000L) {
                progress("声码器", 86)
                var vsrc = ""
                download(VOCODER_NAME, VOCODER_URL, voc, 1_000_000L, { vsrc = it }) { pct ->
                    progress("声码器·$vsrc", 86 + pct / 10)
                }
            }
            progress("校验", 97)
            if (!EiTts.installed(ctx, "zh")) error("安装不完整：${dest.list()?.joinToString(",").orEmpty()}")
            runCatching { tar.delete() }
            progress("完成", 100)
            Log.i(TAG, "zh installed ${EiTts.sizeBytes(ctx, "zh") / 1024 / 1024}MB")
        }
    }

    /** 多语包（俄语 / 英语及另外 29 种语言）。 */
    fun installMulti(ctx: Context, progress: (String, Int) -> Unit): Result<Unit> {
        val dest = EiTts.multiDir(ctx)
        val tmp = File(ctx.cacheDir, "tts-dl")
        if (!tmp.isDirectory && !tmp.mkdirs()) return Result.failure(IllegalStateException("无法创建缓存目录"))
        return runCatching {
            val tar = File(tmp, "supertonic3.tar.bz2")
            if (!tar.isFile || tar.length() < 100_000_000L) {
                var msrc = ""
                download(MULTI_NAME, MULTI_URL, tar, 100_000_000L, { msrc = it }) { pct ->
                    progress("多语模型·$msrc", pct * 8 / 10)
                }
            }
            if (!dest.isDirectory && !dest.mkdirs()) error("无法创建 ${dest.absolutePath}")
            progress("解压多语模型", 82)
            unpack(tar, dest, keepMulti, allowDict = false) { name, pct -> progress("解压 $name", 82 + pct / 6) }
            progress("校验", 97)
            if (!EiTts.installed(ctx, "ru")) error("安装不完整：${dest.list()?.joinToString(",").orEmpty()}")
            runCatching { tar.delete() }
            progress("完成", 100)
            Log.i(TAG, "multi installed ${EiTts.sizeBytes(ctx, "ru") / 1024 / 1024}MB")
        }
    }

    /**
     * 下载一个资源：自建镜像优先，再回退 GitHub 与公共反代。
     *
     * 自建镜像挂在 entryinfinity.xyz 的 `/api/models/files/`（nginx alias 到
     * /var/www/ei-models/files/），国内实测比 GitHub 直连快一个数量级；
     * GitHub release 在国内常年 100KB~1MB/s，129MB 的包要十几分钟。
     */
    private fun download(
        name: String,
        githubUrl: String,
        out: File,
        minBytes: Long = 1_000_000L,
        onSrc: (String) -> Unit = {},
        onPct: (Int) -> Unit
    ) {
        val sources = listOf(
            "镜像" to MIRROR + name,
            "gh-proxy" to "https://gh-proxy.com/" + githubUrl,
            "GitHub" to githubUrl
        )
        var lastError: Throwable? = null
        var fastestLabel = ""
        var fastestUrl = ""
        var fastestSpeed = 0L
        for ((label, url) in sources) {
            try {
                onSrc(label)
                val speed = fetch(url, out, minBytes, onPct, watchdog = true, resume = false)
                Log.i(TAG, "downloaded $name via $label at ${speed / 1024}KB/s")
                return
            } catch (e: Throwable) {
                lastError = e
                Log.w(TAG, "download $name failed via $label: ${e.message}")
                val speed = (e as? SlowSource)?.speed ?: 0L
                if (speed > fastestSpeed) {
                    fastestSpeed = speed
                    fastestLabel = label
                    fastestUrl = url
                }
                onPct(0)
            }
        }
        // 所有源都被判"太慢"：说明这台设备当前网络整体就慢（真机 4G/弱 WiFi 实测 64KB/s）。
        // 这种情况下不能直接失败——挑实测最快的那个源，关掉熔断、允许续传，最后再跑一遍。
        if (lastError is SlowSource) {
            val label = fastestLabel.ifEmpty { sources.first().first }
            val url = fastestUrl.ifEmpty { sources.first().second }
            onSrc("$label·不限速")
            val kept = if (out.isFile && out.length() > 0) out.length() else 0L
            try {
                val speed = fetch(url, out, minBytes, onPct, watchdog = false, resume = kept > 0)
                Log.i(TAG, "downloaded $name via $label (no-watchdog, resume=${kept}B) at ${speed / 1024}KB/s")
                return
            } catch (e: Throwable) {
                lastError = e
                Log.w(TAG, "final pass for $name failed via $label: ${e.message}")
            }
        }
        throw lastError ?: IllegalStateException("下载失败")
    }

    /** 慢源熔断抛出，带实测速度，供上层挑最快的源做最后一轮。 */
    private class SlowSource(val speed: Long) : Exception("速度过慢 ${speed / 1024}KB/s")

    /**
     * @param watchdog 是否启用慢源熔断（20 秒后平均低于 100KB/s 就换源）
     * @param resume   断点续传：文件已有内容时发 Range，从末尾接着下
     * @return 本次平均速度（字节/秒）
     */
    private fun fetch(
        url: String,
        out: File,
        minBytes: Long,
        onPct: (Int) -> Unit,
        watchdog: Boolean = true,
        resume: Boolean = false
    ): Long {
        val have = if (resume && out.isFile) out.length() else 0L
        val conn = (URL(url).openConnection() as HttpURLConnection).apply {
            connectTimeout = 15_000
            readTimeout = 45_000
            instanceFollowRedirects = true
            setRequestProperty("User-Agent", "EntryInfinity-Android")
            if (have > 0) setRequestProperty("Range", "bytes=$have-")
        }
        try {
            val code = conn.responseCode
            if (code !in 200..299) error("HTTP $code")
            // 服务器忽略 Range 回了 200：从头再来，别把整包接在半截文件后面
            val appending = have > 0 && code == 206
            val total = conn.contentLengthLong + if (appending) have else 0L
            var read = if (appending) have else 0L
            var lastPct = -1
            val startedAt = System.currentTimeMillis()
            val startRead = read
            if (total in 1 until minBytes) error("返回体过小，疑似反代错误页")
            BufferedInputStream(conn.inputStream, 1 shl 16).use { input ->
                FileOutputStream(out, appending).use { fos ->
                    val buf = ByteArray(1 shl 16)
                    while (true) {
                        val n = input.read(buf)
                        if (n <= 0) break
                        fos.write(buf, 0, n)
                        read += n
                        // 慢源熔断：下载 129MB 的包时，100KB/s 意味着 20 分钟以上，
                        // 不如早点放弃换下一个源（镜像 / gh-proxy / GitHub）。
                        val elapsed = System.currentTimeMillis() - startedAt
                        val speed = if (elapsed > 0) (read - startRead) * 1000 / elapsed else 0L
                        if (watchdog && elapsed > 20_000 && speed < 100_000) throw SlowSource(speed)
                        if (total > 0) {
                            val pct = (read * 100 / total).toInt()
                            if (pct != lastPct && pct % 2 == 0) {
                                lastPct = pct
                                onPct(pct)
                            }
                        }
                    }
                }
            }
            if (total > 0 && read < total) error("下载不完整 $read/$total")
            if (read < minBytes) error("下载过小 $read")
            val elapsed = (System.currentTimeMillis() - startedAt).coerceAtLeast(1)
            return (read - startRead) * 1000 / elapsed
        } finally {
            conn.disconnect()
        }
    }

    private fun unpack(
        tar: File,
        dest: File,
        keep: Set<String>,
        allowDict: Boolean,
        onPct: (String, Int) -> Unit
    ) {
        BZip2CompressorInputStream(BufferedInputStream(tar.inputStream(), 1 shl 16), true).use { bz ->
            TarArchiveInputStream(bz).use { tin ->
                while (true) {
                    val e = tin.nextEntry ?: break
                    if (e.isDirectory) continue
                    val rel = e.name.substringAfter('/', e.name) // 去掉顶层目录
                    val base = rel.substringAfterLast('/')
                    val isDict = allowDict && (rel.startsWith("dict/") || rel.substringBefore('/') == "dict")
                    if (!keep.contains(base) && !isDict) continue
                    val outFile = if (isDict) File(dest, rel) else File(dest, base)
                    outFile.parentFile?.mkdirs()
                    FileOutputStream(outFile).use { fos ->
                        val buf = ByteArray(1 shl 16)
                        while (true) {
                            val n = tin.read(buf)
                            if (n <= 0) break
                            fos.write(buf, 0, n)
                        }
                    }
                    val pct = ((tin.bytesRead * 100) / tar.length().coerceAtLeast(1)).toInt().coerceIn(0, 99)
                    onPct(base, pct)
                }
            }
        }
    }
}
