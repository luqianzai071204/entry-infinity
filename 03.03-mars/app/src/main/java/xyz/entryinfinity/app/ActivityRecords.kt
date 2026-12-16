package xyz.entryinfinity.app
import xyz.entryinfinity.core.UrlPolicy


import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject
import java.net.URI

internal data class Visit(val service: ServiceTab, val url: String, val time: Long)

internal object HistoryPolicy {
    private val homeSections = setOf("personal", "overview", "files", "projects", "chat", "reading", "writing", "websettings")
    private val homePages = setOf("/operations", "/operations/", "/search", "/search/")

    fun safeVisit(url: String, time: Long): Visit? {
        if (UrlPolicy.decide(url) != UrlPolicy.Destination.WEB_VIEW) return null
        val parsed = URI(url)
        if (parsed.rawQuery != null) return null
        val path = parsed.rawPath
        val section = parsed.rawFragment
        val home = path.isEmpty() || path == "/" || path == "/index.html"
        if (home && (section == null || section in homeSections)) {
            return Visit(ServiceTab.HOME, UrlPolicy.ENTRY + (section?.let { "#$it" } ?: ""), time)
        }
        if (section != null) return null
        if (path in homePages) return Visit(ServiceTab.HOME, UrlPolicy.ENTRY.trimEnd('/') + path, time)
        val service = ServiceTab.forUrl(url) ?: return null
        return if (service != ServiceTab.HOME && service.isEntry(url)) Visit(service, service.entry, time) else null
    }
}

internal enum class DownloadStatus {
    STARTED, SAVED, FAILED, CANCELLED, INTERRUPTED, UNAVAILABLE
}

internal data class DownloadRecord(
    val id: String,
    val service: ServiceTab,
    val name: String,
    val time: Long,
    val status: DownloadStatus,
    val bytes: Long? = null,
    val mime: String? = null,
    val uri: String? = null,
    val persistentGrant: Boolean = false,
    val failureMessage: String? = null
)

internal class ActivityRecords(private val preferences: SharedPreferences) {
    var historyEnabled: Boolean
        get() = preferences.getBoolean("visit-enabled", true)
        set(enabled) { preferences.edit().putBoolean("visit-enabled", enabled).apply() }

    fun visits(): List<Visit> = readList("visits") { row ->
        HistoryPolicy.safeVisit(row.getString("url"), row.getLong("time"))
    }

    fun addVisit(url: String, time: Long) {
        if (!historyEnabled) return
        val item = HistoryPolicy.safeVisit(url, time) ?: return
        val recent = visits()
        if (recent.firstOrNull()?.url == item.url) return
        writeList("visits", (listOf(item) + recent.filterNot { it.url == item.url }).take(50).map {
            JSONObject().put("url", it.url).put("time", it.time)
        })
    }

    fun clearVisits() {
        preferences.edit().remove("visits").apply()
    }

    fun downloads(): List<DownloadRecord> = readList("downloads") { row ->
        DownloadRecord(
            id = row.getString("id"),
            service = ServiceTab.valueOf(row.getString("service")),
            name = row.getString("name"),
            time = row.getLong("time"),
            status = DownloadStatus.valueOf(row.getString("status")),
            bytes = if (row.has("bytes")) row.getLong("bytes") else null,
            mime = if (row.has("mime")) row.getString("mime") else null,
            uri = if (row.has("uri")) row.getString("uri") else null,
            persistentGrant = row.optBoolean("persistentGrant"),
            failureMessage = if (row.has("failure")) row.getString("failure") else null
        )
    }

    fun saveDownload(record: DownloadRecord): List<DownloadRecord> {
        val all = (listOf(record) + downloads().filterNot { it.id == record.id }).sortedByDescending { it.time }
        writeDownloads(all.take(50))
        return all.drop(50)
    }

    fun removeDownload(id: String) {
        writeDownloads(downloads().filterNot { it.id == id })
    }

    fun markInterrupted() {
        val all = downloads()
        if (all.any { it.status == DownloadStatus.STARTED }) {
            writeDownloads(all.map {
                if (it.status == DownloadStatus.STARTED) it.copy(status = DownloadStatus.INTERRUPTED) else it
            })
        }
    }

    private fun writeDownloads(all: List<DownloadRecord>) {
        writeList("downloads", all.map {
            JSONObject().put("id", it.id).put("service", it.service.name).put("name", it.name)
                .put("time", it.time).put("status", it.status.name).put("bytes", it.bytes)
                .put("mime", it.mime).put("uri", it.uri).put("persistentGrant", it.persistentGrant)
                .put("failure", it.failureMessage)
        })
    }

    private fun <T : Any> readList(key: String, parse: (JSONObject) -> T?): List<T> {
        val rows = runCatching { JSONArray(preferences.getString(key, "[]")) }.getOrElse { JSONArray() }
        return (0 until minOf(rows.length(), 50)).mapNotNull { index ->
            runCatching { parse(rows.getJSONObject(index)) }.getOrNull()
        }
    }

    private fun writeList(key: String, rows: List<JSONObject>) {
        preferences.edit().putString(key, JSONArray(rows).toString()).apply()
    }
}
