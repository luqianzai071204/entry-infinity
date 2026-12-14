package xyz.entryinfinity.app
import xyz.entryinfinity.core.UrlPolicy


import android.content.Context
import android.webkit.CookieManager
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okio.BufferedSink
import okio.source
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit

internal data class CloudFile(
    val id: String,
    val name: String,
    val size: Long,
    val parseState: String,
    val createdAt: String
)

/**
 * 云端只读接口客户端。
 *
 * 这里不保存账号密码，只复用 WebView 已经登录的会话 Cookie。
 * 请求不带 Origin，服务端 sameOrigin() 会按同源处理；Cookie 才是身份。
 */
internal object CloudBridge {

    private const val BASE = "https://entryinfinity.xyz"
    private val JSON = "application/json; charset=utf-8".toMediaType()

    private val client = OkHttpClient.Builder()
        .connectTimeout(12, TimeUnit.SECONDS)
        .readTimeout(105, TimeUnit.SECONDS)
        .writeTimeout(105, TimeUnit.SECONDS)
        .build()

    fun cookie(context: Context): String {
        return runCatching { CookieManager.getInstance().getCookie(UrlPolicy.ENTRY) }.getOrNull().orEmpty()
    }

    fun hasSession(context: Context): Boolean = cookie(context).isNotBlank()

    fun analyze(context: Context, question: String): JSONObject {
        val cookie = cookie(context)
        if (cookie.isBlank()) throw CloudException(401, "还没有登录云端，请先在网页登录。")
        val body = JSONObject().put("q", question).toString().toRequestBody(JSON)
        val request = Request.Builder()
            .url("$BASE/api/ai/analyze")
            .header("Accept", "application/json")
            .header("Cookie", cookie)
            .header("X-EI-Client", "android")
            .post(body)
            .build()
        return executeJson(request)
    }

    fun upload(
        context: Context,
        file: File,
        name: String,
        mime: String,
        onProgress: ((Long, Long) -> Unit)? = null
    ): JSONObject {
        val cookie = cookie(context)
        if (cookie.isBlank()) throw CloudException(401, "还没有登录云端，请先在网页登录。")
        val url = "$BASE/api/library/upload".toHttpUrlOrNull()
            ?: throw CloudException(0, "上传地址无效。")
        val uploadUrl = url.newBuilder().addQueryParameter("name", name).build()
        val body = if (onProgress == null) {
            file.asRequestBody(mime.toMediaType())
        } else {
            ProgressFileBody(file, mime.toMediaType(), onProgress)
        }
        val request = Request.Builder()
            .url(uploadUrl)
            .header("Accept", "application/json")
            .header("Cookie", cookie)
            .header("Origin", BASE)
            .header("X-EI-Client", "android")
            .post(body)
            .build()
        return executeJson(request)
    }

    /**
     * 写回：POST /api/pdlm/publish。
     * nginx 在这个 location 上注入 reviewer 令牌，端侧只带自己的登录 Cookie，不持有主令牌。
     */
    fun publish(context: Context, payload: JSONObject): JSONObject {
        val cookie = cookie(context)
        if (cookie.isBlank()) throw CloudException(401, "还没有登录云端，请先在网页登录。")
        val request = Request.Builder()
            .url("$BASE/api/pdlm/publish")
            .header("Accept", "application/json")
            .header("Cookie", cookie)
            .header("Origin", BASE)
            .header("X-EI-Client", "android")
            .post(payload.toString().toRequestBody(JSON))
            .build()
        return executeJson(request)
    }

    fun parse(context: Context, id: String): JSONObject {
        val cookie = cookie(context)
        if (cookie.isBlank()) throw CloudException(401, "还没有登录云端，请先在网页登录。")
        val request = Request.Builder()
            .url("$BASE/api/library/files/$id/parse")
            .header("Accept", "application/json")
            .header("Cookie", cookie)
            .header("Origin", BASE)
            .header("X-EI-Client", "android")
            .post("{}".toRequestBody(JSON))
            .build()
        return executeJson(request)
    }

    fun get(context: Context, path: String): JSONObject {
        val cookie = cookie(context)
        if (cookie.isBlank()) throw CloudException(401, "还没有登录云端，请先在网页登录。")
        val request = Request.Builder()
            .url(if (path.startsWith("http")) path else BASE + path)
            .header("Accept", "application/json")
            .header("Cookie", cookie)
            .header("X-EI-Client", "android")
            .get()
            .build()
        return executeJson(request)
    }

    fun overview(context: Context): JSONObject = get(context, "/api/overview")

    fun library(context: Context): List<CloudFile> {
        val json = get(context, "/api/library/files")
        val arr = json.optJSONArray("files") ?: return emptyList()
        val out = ArrayList<CloudFile>(arr.length())
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            out += CloudFile(
                id = o.optString("id"),
                name = o.optString("name", "未命名"),
                size = o.optLong("size", 0),
                parseState = o.optString("parse_state", "none"),
                createdAt = o.optString("created", "")
            )
        }
        return out
    }

    /**
     * 只读工具网关：服务端只接受 status/processes/memory/disk/network 五个命令。
     * App 侧在调用前必须让用户明确确认；这里不做任何写操作。
     */
    fun ops(context: Context, command: String): JSONObject {
        val cookie = cookie(context)
        if (cookie.isBlank()) throw CloudException(401, "还没有登录云端，请先在网页登录。")
        if (command !in setOf("status", "processes", "memory", "disk", "network")) {
            throw CloudException(400, "该命令不在只读白名单中。")
        }
        val body = JSONObject().put("command", command).toString().toRequestBody(JSON)
        val request = Request.Builder()
            .url("$BASE/api/ops/command")
            .header("Accept", "application/json")
            .header("Cookie", cookie)
            .header("Origin", BASE)
            .header("X-EI-Client", "android")
            .post(body)
            .build()
        return executeJson(request)
    }

    fun uploadText(context: Context, text: String, name: String, mime: String = "text/markdown"): JSONObject {
        val tmp = File(context.cacheDir, "ei-cloud-${System.currentTimeMillis()}.md")
        tmp.writeText(text, Charsets.UTF_8)
        return try {
            upload(context, tmp, name, mime)
        } finally {
            runCatching { tmp.delete() }
        }
    }

    fun download(
        context: Context,
        id: String,
        action: String,
        destination: File,
        onProgress: ((Long, Long) -> Unit)? = null
    ): File {
        val cookie = cookie(context)
        if (cookie.isBlank()) throw CloudException(401, "还没有登录云端，请先在网页登录。")
        if (action !in setOf("download", "text")) throw CloudException(400, "未知的下载类型。")
        val request = Request.Builder()
            .url("$BASE/api/library/files/$id/$action")
            .header("Cookie", cookie)
            .header("Origin", BASE)
            .header("X-EI-Client", "android")
            .get()
            .build()
        destination.parentFile?.mkdirs()
        val part = File(destination.parentFile, destination.name + ".part")
        try {
            client.newCall(request).execute().use { response ->
                if (!response.isSuccessful) {
                    val message = runCatching { JSONObject(response.body?.string().orEmpty()).optString("error") }
                        .getOrNull().orEmpty()
                    throw CloudException(response.code, message.ifBlank { "HTTP ${response.code}" })
                }
                val stream = response.body?.byteStream() ?: throw CloudException(0, "云端没有返回内容。")
                val total = response.body?.contentLength()?.takeIf { it > 0 } ?: 0L
                var read = 0L
                stream.use { input ->
                    part.outputStream().use { out ->
                        val buf = ByteArray(64 * 1024)
                        while (true) {
                            val n = input.read(buf)
                            if (n <= 0) break
                            out.write(buf, 0, n)
                            read += n
                            onProgress?.invoke(read, total)
                        }
                    }
                }
                if (destination.exists()) destination.delete()
                if (!part.renameTo(destination)) throw CloudException(0, "写入本地文件失败。")
                onProgress?.invoke(read, total)
                return destination
            }
        } catch (e: CloudException) {
            runCatching { part.delete() }
            throw e
        } catch (e: IOException) {
            runCatching { part.delete() }
            throw CloudException(0, "下载失败：${e.message ?: "连接中断"}")
        }
    }


    private fun executeJson(request: Request): JSONObject {
        try {
            client.newCall(request).execute().use { response ->
                val text = response.body?.string().orEmpty()
                val json = runCatching { JSONObject(text) }.getOrNull()
                if (!response.isSuccessful) {
                    val message = json?.optString("error", "")
                        ?.takeIf { it.isNotBlank() }
                        ?: "HTTP ${response.code}"
                    throw CloudException(response.code, message)
                }
                return json ?: throw CloudException(response.code, "云端返回了无法解析的内容。")
            }
        } catch (e: CloudException) {
            throw e
        } catch (e: IOException) {
            throw CloudException(0, "网络不可达：${e.message ?: "连接失败"}")
        }
    }
}

internal class ProgressFileBody(
    private val file: File,
    private val type: MediaType,
    private val onProgress: (Long, Long) -> Unit
) : RequestBody() {
    override fun contentType(): MediaType = type
    override fun contentLength(): Long = file.length()

    override fun writeTo(sink: BufferedSink) {
        val total = file.length()
        var written = 0L
        file.source().use { source ->
            while (true) {
                val buffer = okio.Buffer()
                val read = source.read(buffer, 64L * 1024)
                if (read <= 0) break
                sink.write(buffer, read)
                written += read
                onProgress(written, total)
            }
        }
    }
}

internal class CloudException(val code: Int, override val message: String) : IOException(message)
