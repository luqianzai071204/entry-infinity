package xyz.entryinfinity.app

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Log
import android.widget.Toast
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.chinese.ChineseTextRecognizerOptions
import org.json.JSONObject
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * 收件箱：把分享进来的文字、图片、PDF/Office 文档落到本地队列，
 * 再上传到现有 /api/library/upload，最后调用 parse 让服务器进入解析队列。
 */
internal object InboxIngest {

    private const val MAX_UPLOAD = 95L * 1024 * 1024
    private const val MAX_NOTE = 4L * 1024 * 1024
    private val pool = Executors.newFixedThreadPool(2)
    private val uploadBytes = ConcurrentHashMap<Long, Pair<Long, Long>>()
    private val supported = setOf(
        "pdf", "docx", "pptx", "xlsx", "xls", "txt", "md", "markdown",
        "csv", "json", "html", "htm", "epub"
    )

    fun captureText(
        context: Context,
        text: String,
        title: String? = null,
        caption: String? = null,
        onChanged: (() -> Unit)? = null
    ) {
        val body = buildString {
            if (!caption.isNullOrBlank()) {
                append(caption.trim()).append("\n\n")
            }
            append(text.trim())
        }.trim()
        if (body.isBlank()) return
        val safeTitle = title?.trim()?.takeIf { it.isNotBlank() } ?: body.lineSequence().firstOrNull().orEmpty()
        val name = sanitize(safeTitle.ifBlank { "note" }).take(60) + ".md"
        try {
            val file = writeNote(context, name, body)
            val sha = sha256(file)
            val duplicate = InboxStore(context).findBySha(sha)
            if (duplicate != null) {
                file.delete()
                toast(context, "已存在：${duplicate.name}")
                onChanged?.invoke()
                return
            }
            val id = InboxStore(context).enqueue(name, "text/markdown", file.path, file.length(), sha)
            uploadAsync(context, id, onChanged)
            toast(context, "已加入收件箱：$name")
        } catch (t: Throwable) {
            toast(context, "加入收件箱失败：${t.message ?: "写入失败"}")
        }
    }

    fun captureUri(context: Context, uri: Uri, mime: String?, caption: String? = null, onChanged: (() -> Unit)? = null) {
        pool.execute {
            try {
                val display = displayName(context, uri)
                val type = (mime ?: context.contentResolver.getType(uri) ?: "").lowercase()
                if (type.startsWith("image/")) {
                    val image = copyUri(context, uri, display)
                    val imageSha = sha256(image)
                    val imageDup = InboxStore(context).findBySha(imageSha)
                    if (imageDup != null) {
                        image.delete()
                        toast(context, "已存在：${imageDup.name}")
                        onChanged?.invoke()
                        return@execute
                    }
                    val text = ocr(context, image)
                    image.delete()
                    if (text.isBlank()) throw IllegalCapture("图片里没有识别到文字，原图未上传。")
                    val noteName = sanitize(display.substringBeforeLast('.', display)).take(60) + "-ocr.md"
                    val body = buildString {
                        if (!caption.isNullOrBlank()) append(caption.trim()).append("\n\n")
                        append("来源图片：").append(display).append("\n\n")
                        append(text.trim())
                    }
                    val note = writeNote(context, noteName, body)
                    val id = InboxStore(context).enqueue(noteName, "text/markdown", note.path, note.length(), imageSha)
                    uploadAsync(context, id, onChanged)
                    toast(context, "已识别图片文字：$noteName")
                } else {
                    val ext = display.substringAfterLast('.', "").lowercase()
                    if (ext !in supported) throw IllegalCapture("暂不支持 .${ext.ifBlank { "未知" }} 格式；支持 PDF、Office、文本、Markdown、HTML、EPUB。")
                    val file = copyUri(context, uri, display)
                    if (file.length() > MAX_UPLOAD) {
                        file.delete()
                        throw IllegalCapture("文件超过 95 MB，请先拆分或压缩。")
                    }
                    val sha = sha256(file)
                    val duplicate = InboxStore(context).findBySha(sha)
                    if (duplicate != null) {
                        file.delete()
                        toast(context, "已存在：${duplicate.name}")
                        onChanged?.invoke()
                        return@execute
                    }
                    val id = InboxStore(context).enqueue(display, mimeFor(ext), file.path, file.length(), sha)
                    uploadAsync(context, id, onChanged)
                    toast(context, "已加入收件箱：$display")
                }
            } catch (t: Throwable) {
                Log.w(EdgeConst.LOG, "inbox capture failed: ${t.message}")
                toast(context, "收件箱处理失败：${t.message ?: "未知错误"}")
                onChanged?.invoke()
            }
        }
    }

    fun retry(context: Context, id: Long, onChanged: (() -> Unit)? = null) {
        uploadAsync(context, id, onChanged)
    }

    fun retryPending(context: Context, onChanged: (() -> Unit)? = null) {
        val store = InboxStore(context)
        for (item in store.pending(8)) uploadAsync(context, item.id, onChanged)
    }

    fun pendingCount(context: Context): Int = runCatching { InboxStore(context).pendingCount() }.getOrDefault(0)

    /** 上传中的字节进度；返回 (已写, 总长)，总长未知时为 0。 */
    fun progressOf(id: Long): Pair<Long, Long>? = uploadBytes[id]

    private fun uploadAsync(context: Context, id: Long, onChanged: (() -> Unit)?) {
        pool.execute {
            val store = InboxStore(context)
            val item = store.get(id) ?: return@execute
            if (item.path.isBlank() || !File(item.path).isFile) {
                store.mark(id, "failed", "本地文件不存在")
                onChanged?.invoke()
                return@execute
            }
            store.mark(id, "uploading")
            onChanged?.invoke()
            uploadBytes[id] = 0L to File(item.path).length()
            var lastNotify = 0L
            try {
                val uploaded = CloudBridge.upload(context, File(item.path), item.name, item.mime) { read, total ->
                    uploadBytes[id] = read to total
                    val now = System.currentTimeMillis()
                    if (now - lastNotify >= 300) {
                        lastNotify = now
                        onChanged?.invoke()
                    }
                }
                val serverId = uploaded.optString("id", "")
                if (serverId.isBlank()) throw CloudException(500, "上传成功但没有返回文件 ID。")
                var parseError = ""
                try {
                    CloudBridge.parse(context, serverId)
                } catch (e: CloudException) {
                    parseError = "已上传，但解析请求失败：${e.message}"
                }
                store.mark(id, "uploaded", parseError, serverId)
                toast(context, "已上传：${item.name}")
            } catch (e: CloudException) {
                val retryable = e.code == 0 || e.code == 408 || e.code == 429 || e.code >= 500
                val state = if (retryable) "pending" else "failed"
                store.mark(id, state, e.message)
                toast(context, "上传失败：${e.message}")
            } catch (t: Throwable) {
                store.mark(id, "pending", t.message ?: "上传异常")
                toast(context, "上传异常：${t.message ?: "未知错误"}")
            }
            uploadBytes.remove(id)
            onChanged?.invoke()
        }
    }

    private fun writeNote(context: Context, name: String, body: String): File {
        if (body.toByteArray(Charsets.UTF_8).size > MAX_NOTE) throw IllegalCapture("笔记超过 4 MB。")
        val dir = File(context.filesDir, "inbox").apply { mkdirs() }
        val safe = sanitize(name).ifBlank { "note.md" }
        val file = uniqueFile(dir, safe)
        file.writeText(body, Charsets.UTF_8)
        return file
    }

    private fun copyUri(context: Context, uri: Uri, display: String): File {
        val dir = File(context.filesDir, "inbox").apply { mkdirs() }
        val safe = sanitize(display).ifBlank { "shared-${System.currentTimeMillis()}" }
        val file = uniqueFile(dir, safe)
        context.contentResolver.openInputStream(uri)?.use { input ->
            file.outputStream().use { output -> input.copyTo(output) }
        } ?: throw IllegalCapture("无法读取分享文件。")
        return file
    }

    private fun uniqueFile(dir: File, name: String): File {
        val safe = sanitize(name).ifBlank { "shared" }
        val dot = safe.lastIndexOf('.')
        val base = if (dot > 0) safe.substring(0, dot) else safe
        val ext = if (dot > 0) safe.substring(dot) else ""
        var file = File(dir, safe)
        var n = 1
        while (file.exists()) {
            file = File(dir, "$base-$n$ext")
            n += 1
        }
        return file
    }

    private fun displayName(context: Context, uri: Uri): String {
        val fallback = uri.lastPathSegment?.substringAfterLast('/')?.takeIf { it.isNotBlank() } ?: "shared"
        return runCatching {
            context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                if (c.moveToFirst()) c.getString(0)?.takeIf { it.isNotBlank() } ?: fallback else fallback
            } ?: fallback
        }.getOrDefault(fallback)
    }

    private fun ocr(context: Context, file: File): String {
        val recognizer = TextRecognition.getClient(ChineseTextRecognizerOptions.Builder().build())
        try {
            val image = InputImage.fromFilePath(context, Uri.fromFile(file))
            val result = Tasks.await(recognizer.process(image), 35, TimeUnit.SECONDS)
            return result.text.trim()
        } finally {
            runCatching { recognizer.close() }
        }
    }

    private fun sha256(file: File): String {
        val digest = java.security.MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buf = ByteArray(8192)
            while (true) {
                val n = input.read(buf)
                if (n <= 0) break
                digest.update(buf, 0, n)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    private fun mimeFor(ext: String): String = when (ext) {
        "pdf" -> "application/pdf"
        "docx" -> "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        "pptx" -> "application/vnd.openxmlformats-officedocument.presentationml.presentation"
        "xlsx" -> "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        "xls" -> "application/vnd.ms-excel"
        "html", "htm" -> "text/html"
        "epub" -> "application/epub+zip"
        "md", "markdown" -> "text/markdown"
        "csv" -> "text/csv"
        "json" -> "application/json"
        else -> "text/plain"
    }

    private fun sanitize(raw: String): String {
        return raw.trim()
            .replace(Regex("[\\\\/:*?\"<>|\\r\\n\\t]"), "_")
            .replace(Regex("\\s+"), " ")
            .take(90)
    }

    private fun toast(context: Context, message: String) {
        android.os.Handler(android.os.Looper.getMainLooper()).post {
            Toast.makeText(context.applicationContext, message, Toast.LENGTH_SHORT).show()
        }
    }

    private class IllegalCapture(message: String) : Exception(message)
}
