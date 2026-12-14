package xyz.entryinfinity.app

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper

internal data class InboxItem(
    val id: Long,
    val name: String,
    val mime: String,
    val path: String,
    val size: Long,
    val state: String,
    val error: String,
    val created: Long,
    val serverId: String,
    val sha256: String
)

internal class InboxStore(context: Context) : SQLiteOpenHelper(context, "ei-inbox.db", null, 2) {

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            "CREATE TABLE inbox_items(" +
                "id INTEGER PRIMARY KEY AUTOINCREMENT," +
                "name TEXT NOT NULL," +
                "mime TEXT NOT NULL," +
                "path TEXT NOT NULL," +
                "size INTEGER NOT NULL," +
                "state TEXT NOT NULL," +
                "error TEXT NOT NULL DEFAULT ''," +
                "created INTEGER NOT NULL," +
                "updated INTEGER NOT NULL," +
                "server_id TEXT NOT NULL DEFAULT ''," +
                "sha256 TEXT NOT NULL DEFAULT ''" +
                ")"
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_inbox_sha ON inbox_items(sha256)")
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        if (oldVersion < 2) {
            db.execSQL("ALTER TABLE inbox_items ADD COLUMN sha256 TEXT NOT NULL DEFAULT ''")
            db.execSQL("CREATE INDEX IF NOT EXISTS idx_inbox_sha ON inbox_items(sha256)")
        }
    }

    fun enqueue(name: String, mime: String, path: String, size: Long, sha256: String = ""): Long {
        val now = System.currentTimeMillis()
        val values = ContentValues().apply {
            put("name", name)
            put("mime", mime)
            put("path", path)
            put("size", size)
            put("state", "pending")
            put("created", now)
            put("updated", now)
            put("sha256", sha256)
        }
        return writableDatabase.insert("inbox_items", null, values)
    }

    /** 同一哈希且仍在队列/已入库的记录；failed 不算重复，避免失败后无法重试。 */
    fun findBySha(sha256: String): InboxItem? {
        if (sha256.isBlank()) return null
        readableDatabase.query(
            "inbox_items", null,
            "sha256=? AND state IN ('pending','uploading','uploaded')",
            arrayOf(sha256), null, null, "created DESC", "1"
        ).use { c ->
            return if (c.moveToFirst()) read(c) else null
        }
    }

    fun list(limit: Int = 30): List<InboxItem> {
        val out = ArrayList<InboxItem>()
        readableDatabase.query(
            "inbox_items", null, null, null, null, null, "created DESC", limit.toString()
        ).use { c ->
            while (c.moveToNext()) {
                out.add(read(c))
            }
        }
        return out
    }

    fun get(id: Long): InboxItem? {
        readableDatabase.query("inbox_items", null, "id=?", arrayOf(id.toString()), null, null, null, "1").use { c ->
            return if (c.moveToFirst()) read(c) else null
        }
    }

    private fun read(c: android.database.Cursor): InboxItem = InboxItem(
        id = c.getLong(c.getColumnIndexOrThrow("id")),
        name = c.getString(c.getColumnIndexOrThrow("name")),
        mime = c.getString(c.getColumnIndexOrThrow("mime")),
        path = c.getString(c.getColumnIndexOrThrow("path")),
        size = c.getLong(c.getColumnIndexOrThrow("size")),
        state = c.getString(c.getColumnIndexOrThrow("state")),
        error = c.getString(c.getColumnIndexOrThrow("error")),
        created = c.getLong(c.getColumnIndexOrThrow("created")),
        serverId = c.getString(c.getColumnIndexOrThrow("server_id")),
        sha256 = c.getString(c.getColumnIndexOrThrow("sha256"))
    )


    fun pending(limit: Int = 8): List<InboxItem> {
        val out = ArrayList<InboxItem>()
        readableDatabase.query(
            "inbox_items", null, "state IN ('pending','uploading')", null, null, null, "created ASC", limit.toString()
        ).use { c ->
            while (c.moveToNext()) out.add(read(c))
        }
        return out
    }

    fun mark(id: Long, state: String, error: String = "", serverId: String? = null) {
        val values = ContentValues().apply {
            put("state", state)
            put("error", error.take(300))
            put("updated", System.currentTimeMillis())
            if (serverId != null) put("server_id", serverId)
        }
        writableDatabase.update("inbox_items", values, "id=?", arrayOf(id.toString()))
    }

    fun pendingCount(): Int {
        readableDatabase.rawQuery("SELECT COUNT(*) FROM inbox_items WHERE state IN ('pending','uploading')", null).use { c ->
            return if (c.moveToFirst()) c.getInt(0) else 0
        }
    }

    fun clearFinished() {
        writableDatabase.delete("inbox_items", "state='uploaded'", null)
    }

    /** 删除本地队列记录，返回原始文件路径；云端已入库的文件不会删除。 */
    fun remove(id: Long): String? {
        val item = get(id) ?: return null
        writableDatabase.delete("inbox_items", "id=?", arrayOf(id.toString()))
        return item.path
    }
}
