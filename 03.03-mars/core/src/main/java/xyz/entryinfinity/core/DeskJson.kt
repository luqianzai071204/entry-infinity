package xyz.entryinfinity.core

import org.json.JSONArray
import org.json.JSONObject

/**
 * 站点 JSON → 原生界面用的轻量模型。
 * 解析一律「缺字段就跳过」，服务端加字段或改嵌套不会让首屏崩掉。
 */
object DeskJson {

    class SearchItem(
        val id: String,
        val kind: String,
        val title: String,
        val excerpt: String,
        val meta: String,
        val date: String,
        val hits: Int,
        val score: Double
    )

    class SearchPage(
        val results: List<SearchItem>,
        val weak: Boolean,
        val totals: Map<String, Int>,
        val pool: Int,
        val nextOffset: Int?,
        val elapsedMs: Double,
        val terms: List<String>
    )

    class RecentBook(val id: Int, val title: String, val author: String, val url: String, val resume: Boolean, val state: String)

    /** 资料库文件（/api/library/files）。parseState=ready 才能取纯文本正文。 */
    class LibFile(
        val id: String,
        val name: String,
        val ext: String,
        val created: String,
        val size: Long,
        val parseState: String,
        /** 服务端给的标题；老接口没有这个字段，就空着。 */
        val title: String = ""
    ) {
        /**
         * 列表里显示的名字。
         *
         * 站点自动生成的文件名形如 NOTE-20261211-054147-7fd931.md，直接铺在首页「继续阅读」
         * 里像一串日志 ID。这里把机器段拆掉，只留时间：笔记 · 12-11 05:41。
         */
        val label: String
            get() {
                if (title.isNotBlank()) return title
                val p = machineName() ?: return name
                val human = PREFIX_LABEL[p.prefix.uppercase()] ?: p.prefix
                val hhmm = "${p.time.substring(0, 2)}:${p.time.substring(2, 4)}"
                val mmdd = "${p.date.substring(4, 6)}-${p.date.substring(6, 8)}"
                return "$human · $mmdd $hhmm"
            }

        /** 同一分钟里可能有好几份自动命名的文件，标题会撞；用文件名尾巴这 4 位区分。 */
        val shortId: String
            get() = machineName()?.tail?.takeLast(4)?.lowercase() ?: id.takeLast(4).lowercase()

        private class MachineName(val prefix: String, val date: String, val time: String, val tail: String)

        /**
         * 拆 NOTE-20261211-054147-7fd931.md。刻意不用正则：分组下标一旦对不上就是
         * No group 4 崩溃（踩过一次，整屏白掉），纯字符串判断不会出这种事。
         */
        private fun machineName(): MachineName? {
            val base = name.substringBeforeLast('.', name)
            val parts = base.split('-')
            if (parts.size < 4) return null
            val prefix = parts[0]
            val date = parts[1]
            val time = parts[2]
            val tail = parts.last()
            if (prefix.isEmpty() || prefix.length > 8 || !prefix.all { it.isLetter() }) return null
            if (date.length != 8 || !date.all { it.isDigit() }) return null
            if (time.length != 6 || !time.all { it.isDigit() }) return null
            if (tail.length < 4 || !tail.all { it.isLetterOrDigit() }) return null
            return MachineName(prefix, date, time, tail)
        }

        private companion object {
            val PREFIX_LABEL = mapOf(
                "NOTE" to "笔记", "DOC" to "文档", "CHAT" to "会话", "WEB" to "网页",
                "OCR" to "图片", "SCAN" to "扫描", "TXT" to "文本"
            )
        }
    }

    /** 资料库阅读进度（/api/library/reading/recent）：站点自己的记录，比 calibre 那条可靠。 */
    class ReadingItem(
        val id: String,
        val name: String,
        val ext: String,
        val percent: Double,
        val page: Int,
        val updatedAt: String
    )

    class Stats(
        val items: Int,
        val chunks: Int,
        val cards: Int,
        val version: String,
        val memory: Int,
        val chat: Int,
        val corpus: Int
    )

    class Overview(
        val memText: String,
        val diskText: String,
        val loadText: String,
        val uptimeText: String,
        val processText: String,
        val sampledAt: String
    )

    fun str(o: JSONObject?, key: String): String {
        if (o == null || !o.has(key) || o.isNull(key)) return ""
        return when (val v = o.get(key)) {
            is String -> v
            is Number -> if (v.toDouble() == v.toLong().toDouble()) v.toLong().toString() else v.toString()
            is Boolean -> if (v) "是" else "否"
            else -> ""
        }
    }

    fun int(o: JSONObject?, key: String): Int {
        if (o == null || !o.has(key) || o.isNull(key)) return 0
        return when (val v = o.get(key)) {
            is Number -> v.toInt()
            is String -> v.toIntOrNull() ?: 0
            else -> 0
        }
    }

    fun dbl(o: JSONObject?, key: String): Double {
        if (o == null || !o.has(key) || o.isNull(key)) return 0.0
        return when (val v = o.get(key)) {
            is Number -> v.toDouble()
            is String -> v.toDoubleOrNull() ?: 0.0
            else -> 0.0
        }
    }

    fun obj(o: JSONObject?, key: String): JSONObject? {
        if (o == null || !o.has(key) || o.isNull(key)) return null
        return o.optJSONObject(key)
    }

    fun arr(o: JSONObject?, key: String): JSONArray? {
        if (o == null || !o.has(key) || o.isNull(key)) return null
        return o.optJSONArray(key)
    }

    fun parseSearch(body: String): SearchPage? {
        val root = runCatching { JSONObject(body) }.getOrNull() ?: return null
        val list = mutableListOf<SearchItem>()
        val rows = arr(root, "results") ?: JSONArray()
        for (i in 0 until rows.length()) {
            val row = rows.optJSONObject(i) ?: continue
            val id = str(row, "id").ifBlank { str(row, "item_id") }
            list.add(
                SearchItem(
                    id = id,
                    kind = str(row, "kind").ifBlank { str(row, "track") }.ifBlank { "archive" },
                    title = str(row, "title").ifBlank { if (id.isNotBlank()) id else "未命名条目" },
                    excerpt = str(row, "excerpt").ifBlank { str(row, "snippet") }.ifBlank { str(row, "text") },
                    meta = str(row, "meta").ifBlank { str(row, "item_type") },
                    date = str(row, "date").ifBlank { str(row, "created") }.ifBlank { str(row, "updated") },
                    hits = int(row, "hits"),
                    score = dbl(row, "score")
                )
            )
        }
        val totals = mutableMapOf<String, Int>()
        obj(root, "totals")?.let { t ->
            for (key in listOf("archive", "memory", "chat", "corpus")) totals[key] = int(t, key)
        }
        val terms = mutableListOf<String>()
        arr(root, "terms")?.let { a -> for (i in 0 until a.length()) terms.add(a.optString(i)) }
        val next = if (root.has("next_offset") && !root.isNull("next_offset")) int(root, "next_offset") else null
        return SearchPage(
            results = list,
            weak = root.optBoolean("weak", false),
            totals = totals,
            pool = int(root, "pool"),
            nextOffset = next,
            elapsedMs = dbl(root, "elapsed_ms"),
            terms = terms
        )
    }

    fun parseRecent(body: String): List<RecentBook> {
        val root = runCatching { JSONObject(body) }.getOrNull() ?: return emptyList()
        val rows = arr(root, "items") ?: return emptyList()
        val out = mutableListOf<RecentBook>()
        for (i in 0 until rows.length()) {
            val row = rows.optJSONObject(i) ?: continue
            out.add(
                RecentBook(
                    id = int(row, "id"),
                    title = str(row, "title").ifBlank { "未命名书籍" },
                    author = str(row, "author"),
                    url = str(row, "url"),
                    resume = row.optBoolean("resume", false),
                    state = str(root, "state")
                )
            )
        }
        return out
    }

    fun parseLibFiles(body: String, limit: Int = 4): List<LibFile> {
        val root = runCatching { JSONObject(body) }.getOrNull() ?: return emptyList()
        val rows = arr(root, "files") ?: return emptyList()
        val out = mutableListOf<LibFile>()
        for (i in 0 until rows.length()) {
            if (out.size >= limit) break
            val row = rows.optJSONObject(i) ?: continue
            val id = str(row, "id")
            if (id.isBlank()) continue
            out.add(
                LibFile(
                    id = id,
                    name = str(row, "name").ifBlank { "未命名文件" },
                    ext = str(row, "ext"),
                    created = str(row, "created"),
                    size = dbl(row, "size").toLong(),
                    parseState = str(row, "parse_state"),
                    title = str(row, "title").ifBlank { str(row, "display_name") }
                )
            )
        }
        return out
    }

    fun parseReadingRecent(body: String): List<ReadingItem> {
        val root = runCatching { JSONObject(body) }.getOrNull() ?: return emptyList()
        val rows = arr(root, "items") ?: return emptyList()
        val out = mutableListOf<ReadingItem>()
        for (i in 0 until rows.length()) {
            val row = rows.optJSONObject(i) ?: continue
            val id = str(row, "id")
            if (id.isBlank()) continue
            out.add(
                ReadingItem(
                    id = id,
                    name = str(row, "name").ifBlank { "未命名文档" },
                    ext = str(row, "ext"),
                    percent = dbl(row, "percent"),
                    page = int(row, "page"),
                    updatedAt = str(row, "updatedAt")
                )
            )
        }
        return out
    }

    fun parseStats(body: String): Stats? {
        val root = runCatching { JSONObject(body) }.getOrNull() ?: return null
        val archive = obj(root, "archive")
        fun count(key: String): Int {
            if (!root.has(key) || root.isNull(key)) return 0
            root.get(key).let { v ->
                if (v is Number) return v.toInt()
                if (v is JSONObject) return int(v, "count") + int(v, "total")
            }
            return 0
        }
        return Stats(
            items = int(archive, "items"),
            chunks = int(archive, "chunks"),
            cards = int(archive, "cards"),
            version = str(archive, "version"),
            memory = count("memory"),
            chat = count("chat"),
            corpus = count("corpus")
        )
    }

    fun parseOverview(body: String): Overview {
        val root = runCatching { JSONObject(body) }.getOrNull() ?: return Overview("", "", "", "", "", "")
        val mem = obj(root, "memory")
        val disk = obj(root, "disk")
        val memText = when {
            mem == null -> ""
            mem.has("percent") -> pct(dbl(mem, "percent"))
            dbl(mem, "total") > 0 -> pct(dbl(mem, "used") / dbl(mem, "total") * 100)
            else -> ""
        }
        val diskText = when {
            disk == null -> ""
            disk.has("percent") -> pct(dbl(disk, "percent"))
            dbl(disk, "total") > 0 -> pct(dbl(disk, "used") / dbl(disk, "total") * 100)
            else -> ""
        }
        val load = arr(root, "loadAverage")
        val loadText = when {
            load != null && load.length() > 0 -> String.format("%.2f", load.optDouble(0))
            root.has("loadAverage") -> str(root, "loadAverage")
            else -> ""
        }
        val secs = int(root, "uptimeSeconds")
        val uptimeText = when {
            secs <= 0 -> ""
            secs >= 86400 -> "${secs / 86400} 天 ${(secs % 86400) / 3600} 小时"
            secs >= 3600 -> "${secs / 3600} 小时 ${(secs % 3600) / 60} 分"
            else -> "${secs / 60} 分钟"
        }
        val processes = int(root, "processCount")
        return Overview(
            memText = memText,
            diskText = diskText,
            loadText = loadText,
            uptimeText = uptimeText,
            processText = if (processes > 0) "$processes 个进程" else "",
            sampledAt = str(root, "sampledAt")
        )
    }

    fun parseReader(body: String): ReaderDoc? {
        val root = runCatching { JSONObject(body) }.getOrNull() ?: return null
        if (!root.optBoolean("ok", false)) return null
        val item = obj(root, "item")
        return ReaderDoc(
            id = str(item, "item_id"),
            title = str(item, "title").ifBlank { "未命名条目" },
            type = str(item, "item_type"),
            updated = str(item, "updated"),
            tags = str(item, "tags"),
            level = str(root, "level"),
            content = str(root, "content"),
            truncated = root.optBoolean("truncated", false)
        )
    }

    fun parseSnapshot(body: String): Boolean =
        runCatching { JSONObject(body) }.getOrNull()?.optBoolean("ok", false) ?: false

    fun parseRelease(body: String): String =
        runCatching { JSONObject(body) }.getOrNull()?.let { str(it, "release") } ?: ""

    private fun pct(value: Double): String = "${value.toInt()}%"

    class ReaderDoc(
        val id: String,
        val title: String,
        val type: String,
        val updated: String,
        val tags: String,
        val level: String,
        val content: String,
        val truncated: Boolean
    )
}
