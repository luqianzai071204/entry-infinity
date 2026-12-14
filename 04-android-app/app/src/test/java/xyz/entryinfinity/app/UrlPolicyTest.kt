package xyz.entryinfinity.app

import org.junit.Assert.assertEquals
import org.junit.Test
import xyz.entryinfinity.app.UrlPolicy.Destination

class UrlPolicyTest {
    @Test
    fun recentHistoryKeepsOnlySafeDestinations() {
        val home = "https://entryinfinity.xyz/"
        assertEquals(Visit(ServiceTab.HOME, home + "#files", 1L), HistoryPolicy.safeVisit(home + "#files", 1L))
        assertEquals(Visit(ServiceTab.MEMOS, home + "memos/", 2L), HistoryPolicy.safeVisit(home + "memos", 2L))
        for (path in listOf("login?next=/dsh", "harness/session", "calibre/book/123", "memos/?q=private",
            "codex/#private", "api/ops/logs?download=1", "#admin", "__android_debug_file_picker")) {
            assertEquals(path, null, HistoryPolicy.safeVisit(home + path, 3L))
        }
        assertEquals(null, HistoryPolicy.safeVisit("https://www.entryinfinity.xyz/memos/", 4L))
    }
    @Test
    fun fixedTabsRecognizeOnlyApprovedServicePaths() {
        assertEquals(ServiceTab.DSH, ServiceTab.forUrl("https://entryinfinity.xyz/dsh"))
        assertEquals(ServiceTab.DSH, ServiceTab.forUrl("https://entryinfinity.xyz/harness/session"))
        assertEquals(true, ServiceTab.DSH.isEntry("https://entryinfinity.xyz/harness/"))
        assertEquals(false, ServiceTab.DSH.isEntry("https://entryinfinity.xyz/harness/session"))
        assertEquals(false, ServiceTab.DSH.isEntry("https://entryinfinity.xyz/harness/?next=chat"))
        assertEquals(false, ServiceTab.DSH.isEntry("https://entryinfinity.xyz:444/harness/"))
        assertEquals(ServiceTab.CODEX, ServiceTab.forUrl("https://entryinfinity.xyz/codex/"))
        assertEquals(ServiceTab.CALIBRE, ServiceTab.forUrl("https://entryinfinity.xyz/calibre/books"))
        assertEquals(ServiceTab.WBOS, ServiceTab.forUrl("https://entryinfinity.xyz/wbos/"))
        assertEquals(ServiceTab.MEMOS, ServiceTab.forUrl("https://entryinfinity.xyz/memos/?q=notes"))
        assertEquals(ServiceTab.HOME, ServiceTab.forUrl("https://entryinfinity.xyz/"))
        assertEquals(null, ServiceTab.forUrl("https://entryinfinity.xyz/memos-preview"))
        assertEquals(null, ServiceTab.forUrl("https://entryinfinity.xyz/login?next=/calibre/"))
        assertEquals(null, ServiceTab.forUrl("https://entryinfinity.xyz/codex-preview"))
        assertEquals(null, ServiceTab.forUrl("https://www.entryinfinity.xyz/codex/"))
        assertEquals(true, ServiceTab.CALIBRE.isEntry("https://ENTRYINFINITY.XYZ:443/calibre"))
        assertEquals(false, ServiceTab.CALIBRE.isEntry("https://entryinfinity.xyz/calibre/?page=2"))
    }

    @Test
    fun exactOriginAndApprovedRoutesStayInWebView() {
        assertDestinations(
            Destination.WEB_VIEW,
            UrlPolicy.ENTRY, "HTTPS://ENTRYINFINITY.XYZ:443/login",
            "https://entryinfinity.xyz/harness/", "https://entryinfinity.xyz/codex/",
            "https://entryinfinity.xyz/dsh"
        )
    }

    @Test
    fun otherHttpsHostsOpenInBrowser() {
        assertDestinations(
            Destination.CUSTOM_TAB,
            "https://www.entryinfinity.xyz/", "https://evil-entryinfinity.xyz/",
            "https://entryinfinity.xyz.evil.example/", "https://entryinfinity.xyz./"
        )
    }

    @Test
    fun malformedOrUnsafeUrlsAreBlocked() {
        assertDestinations(
            Destination.BLOCKED,
            null, "", "/login", "https:entryinfinity.xyz",
            "http://entryinfinity.xyz/", "file:///etc/passwd", "content://provider/item",
            "intent://entryinfinity.xyz/", "javascript:alert(1)", "data:text/html,test",
            "blob:https://entryinfinity.xyz/id", "https://entryinfinity.xyz@evil.example/",
            "https://@entryinfinity.xyz/", "https://entryinfinity.xyz:444/",
            "https://entryinfinity.xyz:/", "https://%65ntryinfinity.xyz/",
            "https://entryinfinity.xyz\\@evil.example/", "https://entryinfinity.xyz/\n"
        )
    }

    private fun assertDestinations(expected: Destination, vararg urls: String?) {
        urls.forEach { assertEquals(it, expected, UrlPolicy.decide(it)) }
    }
}
