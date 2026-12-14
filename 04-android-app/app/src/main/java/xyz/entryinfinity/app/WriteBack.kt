package xyz.entryinfinity.app

import android.content.Context
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID

/**
 * 写回通道（端侧一半）。
 *
 * 顺序刻意做成「先本地、再服务器」：
 *   1. 收下笔记时立刻写进本地 docs（离线可读可搜）+ pending 队列；
 *   2. 联网时把队列推到 /api/pdlm/publish，服务器落 _content 之外的写库区并排进索引；
 *   3. 服务器重建索引后清单 digest 变化，下次同步会把正式片段拉回来，
 *      本地的临时条目因为 id 不在清单里，会被删除回收顺带清掉——不需要额外的对账逻辑。
 *
 * 这里不重试到死：401（没登录）直接停下，其他失败记 failed 并累加 tries，等下次同步再推。
 */
internal object WriteBack {

    private const val TAG = "EiEdge-WriteBack"

    /** 单例：以前每次调用都 new 一个 SQLiteOpenHelper，GC 时报 was leaked 且并发下会开多条连接。 */
    @Volatile private var shared: EdgeDb? = null

    private fun db(ctx: Context): EdgeDb = shared ?: synchronized(this) {
        shared ?: EdgeDb(ctx.applicationContext).also { shared = it }
    }

    fun close() {
        synchronized(this) {
            runCatching { shared?.close() }
            shared = null
        }
    }

    fun newDocId(): String {
        val ts = SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(Date())
        return "NOTE-$ts-" + UUID.randomUUID().toString().replace("-", "").take(6)
    }

    /** 收一条笔记：本地立刻可见，同时进队列。返回 docId。 */
    fun enqueue(ctx: Context, title: String, body: String, docId: String? = null): String {
        val id = docId?.takeIf { it.isNotBlank() && it.matches(Regex("[A-Za-z0-9._-]{4,64}")) } ?: newDocId()
        val t = title.trim().ifBlank {
            body.lineSequence().firstOrNull()?.trim()?.take(40)?.ifBlank { null } ?: "未命名笔记"
        }
        val d = db(ctx)
        d.upsert(id, "note", t, body, System.currentTimeMillis())
        d.pendingAdd(id, t, body)
        Log.i(TAG, "queued $id (${body.length} chars)")
        return id
    }

    /** 推一批。返回 (成功, 失败, 剩余待推)。 */
    fun flush(ctx: Context, limit: Int = 5): Triple<Int, Int, Int> {
        val d = db(ctx)
        var ok = 0
        var fail = 0
        val batch = d.pendingBatch(limit)
        for (p in batch) {
            val payload = JSONObject()
                .put("doc_id", p.docId)
                .put("title", p.title)
                .put("body", p.body)
                .put("agent", "edge-android")
                .put("tags", JSONArray().put("端侧"))
            try {
                val r = CloudBridge.publish(ctx, payload)
                if (r.optBoolean("ok", false)) {
                    d.pendingMark(p.id, "done", "")
                    ok++
                } else {
                    d.pendingMark(p.id, "failed", r.optString("error", "unknown"))
                    fail++
                }
            } catch (e: CloudException) {
                if (e.code == 401) {
                    // 没登录：留着队列，别把 tries 刷爆，等用户登录后再推
                    d.pendingMark(p.id, "new", "未登录云端")
                    Log.w(TAG, "flush stopped: not logged in")
                    break
                }
                d.pendingMark(p.id, "failed", e.message ?: "HTTP ${e.code}")
                fail++
            } catch (t: Throwable) {
                d.pendingMark(p.id, "failed", t.message ?: "异常")
                fail++
            }
        }
        val left = d.pendingCount()
        if (ok + fail > 0) Log.i(TAG, "flush ok=$ok fail=$fail left=$left")
        return Triple(ok, fail, left)
    }

    fun status(ctx: Context): JSONObject = JSONObject().apply {
        put("pending", runCatching { db(ctx).pendingCount() }.getOrDefault(0))
        put("loggedIn", runCatching { CloudBridge.hasSession(ctx) }.getOrDefault(false))
    }
}