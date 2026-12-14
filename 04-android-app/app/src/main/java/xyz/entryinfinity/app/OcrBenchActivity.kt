package xyz.entryinfinity.app

import android.app.Activity
import android.graphics.BitmapFactory
import android.os.Bundle
import android.util.Log
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.chinese.ChineseTextRecognizerOptions
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * OCR 基准：用同一批页面比较「本机 ML Kit」与「服务器侧 PP-OCRv6」。
 *
 * 存在的理由：PP-OCRv6 要 31MB 模型 + onnxruntime(.so 20MB+) 才能进包，
 * 而包里已经有 ML Kit。没有同批数字就直接换，等于拿 50MB 换一个猜测。
 *
 * 用法（adb）：
 *   adb push 图片目录 /sdcard/ocr-set      # png + 同名 txt（人工校对文本）
 *   adb shell am start -n xyz.entryinfinity.one/xyz.entryinfinity.app.OcrBenchActivity \
 *       --es dir /sdcard/ocr-set
 *   adb pull /data/data/xyz.entryinfinity.one/files/ocrbench.json
 */
class OcrBenchActivity : Activity() {

    private val tag = "EiOcrBench"

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // 同 SelfTestActivity：带对端侧令牌才跑
        if (intent?.getStringExtra("key").orEmpty() != BuildConfig.EI_SERVER_KEY) {
            Log.w(tag, "rejected: bad key")
            finish()
            return
        }
        val dir = File(intent.getStringExtra("dir") ?: "/sdcard/ocr-set")
        Thread {
            val out = JSONObject()
            val rows = JSONArray()
            var total = 0.0
            var count = 0
            val files = dir.listFiles { f -> f.isFile && f.name.endsWith(".png") }?.sortedBy { it.name }.orEmpty()
            for (img in files) {
                val truthFile = File(dir, img.nameWithoutExtension + ".txt")
                if (!truthFile.isFile) continue
                val truth = truthFile.readText()
                val t0 = System.currentTimeMillis()
                val got = runCatching { ocr(img) }.getOrElse { e ->
                    Log.w(tag, "ocr failed ${img.name}", e)
                    ""
                }
                val ms = System.currentTimeMillis() - t0
                runCatching {
                    File(filesDir, "ocr-out-" + img.nameWithoutExtension + ".txt").writeText(got)
                }
                val cer = cer(truth, got)
                total += cer
                count++
                rows.put(
                    JSONObject()
                        .put("file", img.name)
                        .put("ms", ms)
                        .put("cer", (cer * 1000).toInt() / 1000.0)
                        .put("chars", got.length)
                        .put("head", got.take(60))
                )
                Log.i(tag, "${img.name} cer=$cer ${ms}ms")
            }
            out.put("engine", "mlkit-chinese")
            out.put("pages", count)
            out.put("avgCer", if (count > 0) (total / count * 1000).toInt() / 1000.0 else -1.0)
            out.put("rows", rows)
            File(filesDir, "ocrbench.json").writeText(out.toString(2))
            Log.i(tag, "done: " + out.toString())
        }.start()
    }

    private fun ocr(file: File): String {
        val bmp = BitmapFactory.decodeFile(file.absolutePath) ?: return ""
        val image = InputImage.fromBitmap(bmp, 0)
        val recognizer = TextRecognition.getClient(ChineseTextRecognizerOptions.Builder().build())
        val latch = java.util.concurrent.CountDownLatch(1)
        var text = ""
        recognizer.process(image)
            .addOnSuccessListener { r ->
                text = r.text
                latch.countDown()
            }
            .addOnFailureListener { e ->
                Log.w(tag, "mlkit error", e)
                latch.countDown()
            }
        latch.await(120, java.util.concurrent.TimeUnit.SECONDS)
        runCatching { recognizer.close() }
        bmp.recycle()
        return text
    }

    /** 字符级 CER（去掉空白），与 python 侧算法一致。 */
    private fun cer(truth: String, got: String): Double {
        val a = truth.filterNot { it.isWhitespace() }
        val b = got.filterNot { it.isWhitespace() }
        if (a.isEmpty()) return 0.0
        val prev = IntArray(b.length + 1) { it }
        val cur = IntArray(b.length + 1)
        for (i in 1..a.length) {
            cur[0] = i
            for (j in 1..b.length) {
                val cost = if (a[i - 1] == b[j - 1]) 0 else 1
                cur[j] = minOf(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
            }
            System.arraycopy(cur, 0, prev, 0, cur.size)
        }
        return prev[b.length].toDouble() / a.length
    }
}