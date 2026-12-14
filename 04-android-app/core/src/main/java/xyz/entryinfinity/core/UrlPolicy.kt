package xyz.entryinfinity.core

import java.net.URI

object UrlPolicy {
    const val HOST = "entryinfinity.xyz"
    const val ENTRY = "https://entryinfinity.xyz/"

    enum class Destination { WEB_VIEW, CUSTOM_TAB, BLOCKED }

    fun decide(raw: String?): Destination {
        if (raw.isNullOrBlank() || raw.any { it <= ' ' || it == '\u007f' || it == '\\' }) {
            return Destination.BLOCKED
        }
        val uri = runCatching { URI(raw) }.getOrNull() ?: return Destination.BLOCKED
        val host = uri.host ?: return Destination.BLOCKED
        if (!uri.scheme.equals("https", ignoreCase = true) || uri.rawUserInfo != null) {
            return Destination.BLOCKED
        }

        // Compare the raw authority too so empty ports and alternate host spellings
        // cannot be interpreted differently by Chromium and the JVM.
        val authority = uri.rawAuthority
        if (!authority.equals(host, ignoreCase = true) &&
            !authority.equals("$host:443", ignoreCase = true)
        ) {
            return Destination.BLOCKED
        }
        return if (host.equals(HOST, ignoreCase = true)) {
            Destination.WEB_VIEW
        } else {
            Destination.CUSTOM_TAB
        }
    }
}
