package xyz.entryinfinity.app
import xyz.entryinfinity.core.UrlPolicy


import java.net.URI

internal enum class ServiceTab(
    val label: Int,
    private val path: String,
    val available: Boolean = true,
    private val aliases: Set<String> = emptySet(),
) {
    HOME(R.string.tab_home, "/"),
    // /chat/ 已退役（410），知识库并入 PDLM：一个页面同时检索档案、记忆与会话
    KNOW(R.string.tab_know, "/pdlm/", aliases = setOf("pdlm", "know", "chat")),
    DSH(R.string.tab_dsh, "/dsh"),
    CODEX(R.string.tab_codex, "/codex/", available = false),
    CALIBRE(R.string.tab_calibre, "/calibre/"),
    WBOS(R.string.tab_wbos, "/wbos/", available = false),
    MEMOS(R.string.tab_memos, "/memos/", available = false);

    val entry: String
        get() = UrlPolicy.ENTRY.trimEnd('/') + path

    fun isEntry(url: String): Boolean {
        if (UrlPolicy.decide(url) != UrlPolicy.Destination.WEB_VIEW) return false
        val uri = URI(url)
        val candidate = uri.rawPath.trimEnd('/')
        return (candidate == path.trimEnd('/') || (this == DSH && candidate == "/harness")) &&
            uri.rawQuery == null && uri.rawFragment == null
    }

    companion object {
        fun forUrl(url: String): ServiceTab? {
            if (UrlPolicy.decide(url) != UrlPolicy.Destination.WEB_VIEW) return null
            val path = URI(url).rawPath
            if (path.isEmpty() || path == "/" || path == "/index.html") return HOME
            entries.firstOrNull { tab -> tab.aliases.any { path.startsWith("/$it") } }?.let { return it }
            return when (path.split('/', limit = 3).getOrNull(1)) {
                "dsh", "harness" -> DSH
                "codex" -> CODEX
                "calibre" -> CALIBRE
                "wbos" -> WBOS
                "memos" -> MEMOS
                else -> null
            }
        }
    }
}
