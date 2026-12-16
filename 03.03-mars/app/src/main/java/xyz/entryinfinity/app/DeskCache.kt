package xyz.entryinfinity.app
import xyz.entryinfinity.core.UrlPolicy


import android.webkit.CookieManager
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.IOException
import java.net.URLEncoder
import java.util.concurrent.TimeUnit

/**
 * 原生界面的离线底座。
 *
 * 设计取舍：
 *  · 只缓存「最后一次成功」的响应体，不做多版本快照——界面要的是「打开就能看见」，
 *    而不是历史回溯，留多版本只会让磁盘和过期判断更复杂。
 *  · 时间戳直接用文件 mtime，不额外写头信息；写盘走 tmp → rename，避免半截 JSON。
 *  · 键名限制在 [a-z0-9_-]，其余字符做 %XX 转义，防止路径穿越与超长文件名。
 */
internal class DeskCache(root: File) {

    class Entry(val body: String, val ts: Long)

    private val dir = File(root, "desk").apply { mkdirs() }

    private fun fileFor(key: String): File {
        val safe = key.map { ch ->
            if (ch.isLetterOrDigit() && ch.code < 128 || ch == '-' || ch == '_') ch.toString()
            else "%" + ch.code.toString(16).padStart(2, '0')
        }.joinToString("")
        val trimmed = if (safe.length > 96) safe.take(96) else safe
        return File(dir, "$trimmed.json")
    }

    fun read(key: String): Entry? {
        val f = fileFor(key)
        if (!f.isFile) return null
        return try {
            val body = f.readText()
            if (body.isBlank()) null else Entry(body, f.lastModified())
        } catch (e: Exception) {
            null
        }
    }

    fun write(key: String, body: String) {
        if (body.isBlank()) return
        val f = fileFor(key)
        val tmp = File(dir, f.name + ".tmp")
        try {
            tmp.writeText(body)
            if (!tmp.renameTo(f)) {
                f.delete()
                tmp.renameTo(f)
            }
            trim()
        } catch (e: Exception) {
            runCatching { tmp.delete() }
        }
    }

    /**
     * 容量软上限：条目或字节超了就从最旧开始删。
     * 桌面那几张卡是「打开就有东西看」的最低保证，任何情况下都不淘汰。
     */
    private fun trim() {
        val files = runCatching { dir.listFiles()?.filter { it.isFile && it.name.endsWith(".json") } }
            .getOrNull() ?: return
        if (files.size <= MAX_ENTRIES && files.sumOf { it.length() } <= MAX_BYTES) return
        val keep = setOf("version", "lib-files", "unified-stats", "overview")
        val victims = files
            .filter { it.name.removeSuffix(".json") !in keep && !it.name.startsWith("lib-files") }
            .sortedBy { it.lastModified() }
        var total = files.sumOf { it.length() }
        var count = files.size
        for (victim in victims) {
            if (count <= MAX_ENTRIES && total <= MAX_BYTES) break
            val size = victim.length()
            if (runCatching { victim.delete() }.getOrDefault(false)) {
                count--
                total -= size
            }
        }
    }

    fun drop(key: String) {
        runCatching { fileFor(key).delete() }
    }

    fun clear() {
        runCatching { dir.listFiles()?.forEach { it.delete() } }
    }

    fun bytes(): Long = runCatching { dir.listFiles()?.sumOf { it.length() } ?: 0L }.getOrDefault(0L)

    fun entries(): Int = runCatching { dir.listFiles()?.count { it.isFile } ?: 0 }.getOrDefault(0)

    private companion object {
        /** 单条上限都很小（几 KB），这里给的是「别无限长」的兜底。 */
        const val MAX_ENTRIES = 240
        const val MAX_BYTES = 12L * 1024 * 1024
    }
}

/**
 * 站点接口客户端。鉴权完全复用 WebView 的 Cookie 罐：用户在网页里登录过，
 * 原生界面就能用同一会话读 /api 下的接口；没登录则拿到 401，界面提示去网页登录。
 */
internal class DeskClient(
    private val cookies: CookieManager,
    private val cache: DeskCache,
    private val userAgent: () -> String
) {

    sealed class Outcome {
        class Ok(val body: String, val ts: Long, val fromCache: Boolean) : Outcome()
        class Fail(val message: String, val status: Int) : Outcome() {
            val unauthorized get() = status == 401 || status == 403
        }
    }

    private val http = OkHttpClient.Builder()
        .connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .callTimeout(35, TimeUnit.SECONDS)
        .retryOnConnectionFailure(true)
        .build()

    fun call(path: String, key: String = path, useCache: Boolean = true): Outcome {
        val url = if (path.startsWith("http")) path else UrlPolicy.ENTRY.trimEnd('/') + path
        val cookie = runCatching { cookies.getCookie(UrlPolicy.ENTRY) }.getOrNull()
        val builder = Request.Builder()
            .url(url)
            .header("Accept", "application/json")
            .header("User-Agent", userAgent())
        if (!cookie.isNullOrBlank()) builder.header("Cookie", cookie)
        if (!BuildConfig.EI_SERVER_KEY.isBlank()) builder.header("X-EI-Edge", BuildConfig.EI_SERVER_KEY)
        val request = builder.build()
        return try {
            http.newCall(request).execute().use { response ->
                val body = response.body?.string().orEmpty()
                if (response.isSuccessful && body.isNotBlank()) {
                    cache.write(key, body)
                    Outcome.Ok(body, System.currentTimeMillis(), false)
                } else if (response.code == 401 || response.code == 403) {
                    // 会话过期不能拿缓存糊过去：得让用户看到「去登录」。
                    Outcome.Fail("登录已过期", response.code)
                } else {
                    val cached = if (useCache) cache.read(key) else null
                    if (cached != null) Outcome.Ok(cached.body, cached.ts, true)
                    else Outcome.Fail("HTTP ${response.code}", response.code)
                }
            }
        } catch (e: IOException) {
            val cached = if (useCache) cache.read(key) else null
            if (cached != null) Outcome.Ok(cached.body, cached.ts, true)
            else Outcome.Fail(e.message ?: "网络不可用", 0)
        }
    }

    fun peek(key: String): DeskCache.Entry? = cache.read(key)

    companion object {
        fun q(value: String): String = URLEncoder.encode(value, "UTF-8")

        const val KEY_VERSION = "version"
        const val KEY_OVERVIEW = "overview"
        const val KEY_RECENT = "reading-recent"
        const val KEY_LIB = "lib-files"
        const val KEY_STATS = "unified-stats"
        const val KEY_READING = "library-reading"

        fun keySearch(query: String, mode: String, offset: Int = 0): String =
            if (offset <= 0) "search-$mode-$query" else "search-$mode-$query-$offset"
        fun keyRead(id: String): String = "read-$id"
        fun pathRecent(limit: Int): String = "/api/reading/recent?limit=$limit"
        fun pathReading(limit: Int): String = "/api/library/reading/recent?limit=$limit"
        fun pathLibFiles(): String = "/api/library/files"
        /** nginx 把 /api/pdlm/unified/search 改写为网关的 /v1/unified/search，并注入 Bearer。 */
        fun pathSearch(query: String, mode: String, limit: Int, offset: Int): String =
            "/api/pdlm/unified/search?q=${q(query)}&mode=$mode&limit=$limit&offset=$offset"
        fun pathRead(id: String, level: String, maxChars: Int): String =
            "/api/pdlm/read/${q(id)}?level=$level&max_chars=$maxChars"
    }
}
