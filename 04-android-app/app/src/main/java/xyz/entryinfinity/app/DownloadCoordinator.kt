package xyz.entryinfinity.app
import xyz.entryinfinity.core.UrlPolicy


import android.content.ContentResolver
import android.net.Uri
import android.webkit.URLUtil
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import okhttp3.Call
import okhttp3.CookieJar
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit

internal class DownloadCoordinator(private val cookieForUrl: (String) -> String?) {
    data class StagedFile(val name: String, val mimeType: String)
    class Failure(val messageId: Int) : IOException()

    private val client = OkHttpClient.Builder()
        .cookieJar(CookieJar.NO_COOKIES)
        .followRedirects(false)
        .followSslRedirects(false)
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(45, TimeUnit.SECONDS)
        .callTimeout(3, TimeUnit.MINUTES)
        .build()

    private val activeCall = java.util.concurrent.atomic.AtomicReference<Call>()

    fun cancel() {
        activeCall.get()?.cancel()
    }

    suspend fun stage(rawUrl: String, target: File, userAgent: String?): StagedFile =
        runInterruptible(Dispatchers.IO) {
            var url = rawUrl
            repeat(MAX_REDIRECTS + 1) { hop ->
                if (Thread.currentThread().isInterrupted) throw InterruptedException()
                if (UrlPolicy.decide(url) != UrlPolicy.Destination.WEB_VIEW) {
                    throw Failure(R.string.download_unsafe)
                }
                val parsed = url.toHttpUrlOrNull() ?: throw Failure(R.string.download_unsafe)
                if (parsed.host != UrlPolicy.HOST || !parsed.isHttps || parsed.port != 443) {
                    throw Failure(R.string.download_unsafe)
                }

                val request = Request.Builder().url(parsed)
                if (!userAgent.isNullOrBlank()) request.header("User-Agent", userAgent)
                cookieForUrl(parsed.toString())?.takeIf { it.isNotEmpty() }?.let {
                    request.header("Cookie", it)
                }

                val call = client.newCall(request.build())
                activeCall.set(call)
                try {
                    call.execute().use { response ->
                        when (response.code) {
                            301, 302, 303, 307, 308 -> {
                                val location = response.header("Location")
                                    ?: throw Failure(R.string.download_failed)
                                // Resolve without OkHttp canonicalization so UrlPolicy can inspect
                                // the original authority spelling on the next hop.
                                if (hop == MAX_REDIRECTS || location.isEmpty() ||
                                    location.any { it <= ' ' || it == '\\' }
                                ) {
                                    throw Failure(R.string.download_unsafe)
                                }
                                url = if (location.startsWith('?')) {
                                    url.substringBefore('#').substringBefore('?') + location
                                } else {
                                    runCatching { java.net.URI(url).resolve(location).toString() }
                                        .getOrElse { throw Failure(R.string.download_unsafe) }
                                }
                                if (UrlPolicy.decide(url) == UrlPolicy.Destination.WEB_VIEW &&
                                    url.toHttpUrlOrNull()?.encodedPath == "/login"
                                ) {
                                    throw Failure(R.string.download_denied)
                                }
                            }
                            401, 403 -> throw Failure(R.string.download_denied)
                            200 -> {
                                val body = response.body ?: throw Failure(R.string.download_failed)
                                if (body.contentLength() > MAX_BYTES) throw Failure(R.string.download_large)
                                val mimeType = body.contentType()?.let { "${it.type}/${it.subtype}" }
                                    ?: "application/octet-stream"
                                if (mimeType == "text/html" && response.header("Content-Disposition") == null) {
                                    throw Failure(R.string.download_failed)
                                }
                                val name = URLUtil.guessFileName(url, response.header("Content-Disposition"), mimeType)
                                body.byteStream().use { input ->
                                    target.outputStream().buffered().use { output ->
                                        val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
                                        var total = 0L
                                        while (true) {
                                            if (Thread.currentThread().isInterrupted) throw InterruptedException()
                                            val count = input.read(buffer)
                                            if (count < 0) break
                                            total += count
                                            if (total > MAX_BYTES) throw Failure(R.string.download_large)
                                            output.write(buffer, 0, count)
                                        }
                                    }
                                }
                                return@runInterruptible StagedFile(safeName(name), mimeType)
                            }
                            else -> throw Failure(R.string.download_failed)
                        }
                    }
                } finally {
                    activeCall.compareAndSet(call, null)
                }
            }
            throw Failure(R.string.download_failed)
        }

    suspend fun save(resolver: ContentResolver, source: File, destination: Uri) {
        runInterruptible(Dispatchers.IO) {
            val output = resolver.openOutputStream(destination, "w")
                ?: throw Failure(R.string.download_failed)
            output.use { stream -> source.inputStream().use { it.copyTo(stream) } }
        }
    }

    private fun safeName(name: String): String {
        return name.replace(Regex("[\\p{Cc}\\p{Cf}/\\\\:*?\"<>|]"), "_")
            .replace("..", "_")
            .trim(' ', '.')
            .take(120)
            .ifBlank { "download" }
    }

    companion object {
        private const val MAX_REDIRECTS = 5
        private const val MAX_BYTES = 200L * 1024L * 1024L
    }
}
