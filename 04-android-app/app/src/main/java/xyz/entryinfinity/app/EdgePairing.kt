package xyz.entryinfinity.app

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.net.Inet4Address
import java.net.NetworkInterface
import java.security.SecureRandom

/**
 * 端侧双向配对：
 * - 本机生成 6 位配对码 + 局域网二维码（码 2 分钟有效、一次性）；
 * - 另一台设备扫码后调用 /pair/claim，换到一个独立的 pair token；
 * - pair token 只用于端侧只读能力（检索 / 摘要 / 状态），可随时在列表里移除。
 *
 * 主 token 永远不离开本机，二维码里只有地址和一次性码。
 */
internal object EdgePairing {

    private const val PREFS = "ei-edge-pairing"
    private const val KEY_PEERS = "peers-v1"
    private const val CODE_TTL_MS = 120_000L
    private val random = SecureRandom()

    @Volatile private var activeCode: String = ""
    @Volatile private var activeUntil: Long = 0L
    @Volatile private var failures: Int = 0
    @Volatile private var failureSince: Long = 0L

    private fun now() = System.currentTimeMillis()

    /** 6 位码只有 100 万种，局域网内也可能被脚本碰撞；失败 8 次锁 2 分钟。 */
    fun claimBlocked(): Boolean {
        if (failures < 8) return false
        if (now() - failureSince > 120_000L) {
            failures = 0
            failureSince = 0
            return false
        }
        return true
    }

    fun noteClaimFailure() {
        if (failures == 0) failureSince = now()
        failures += 1
    }

    fun resetClaimFailures() {
        failures = 0
        failureSince = 0
    }

    data class PairCode(val code: String, val host: String, val port: Int, val expiresAt: Long, val device: String, val name: String)

    fun newCode(context: Context): PairCode {
        val code = (random.nextInt(900000) + 100000).toString()
        activeCode = code
        activeUntil = System.currentTimeMillis() + CODE_TTL_MS
        return PairCode(
            code = code,
            host = lanIp(),
            port = EdgeConst.PORT,
            expiresAt = activeUntil,
            device = EdgeIdentity.deviceId(context),
            name = EdgeIdentity.deviceName(context)
        )
    }

    fun peekCode(): String = activeCode.takeIf { System.currentTimeMillis() < activeUntil && it.isNotBlank() }.orEmpty()

    fun validCode(code: String): Boolean =
        code.isNotBlank() && System.currentTimeMillis() < activeUntil && code == activeCode

    /** 一次性消费：claim 成功后旧码立即作废。 */
    fun consume(code: String): Boolean {
        if (!validCode(code)) return false
        activeCode = ""
        activeUntil = 0
        return true
    }

    fun qrPayload(c: PairCode): String = JSONObject()
        .put("v", 1)
        .put("kind", "entry-infinity-edge")
        .put("host", c.host)
        .put("port", c.port)
        .put("code", c.code)
        .put("device", c.device)
        .put("name", c.name)
        .toString()

    fun newPairToken(): String = "ei-pair-" + hex(20)

    fun addPeer(context: Context, name: String, host: String, token: String, device: String = "") {
        val arr = peersArray(context)
        // 同一个 token 重复扫只更新信息
        for (i in 0 until arr.length()) {
            if (arr.optJSONObject(i)?.optString("token") == token) {
                arr.getJSONObject(i).put("at", System.currentTimeMillis()).put("name", name)
                save(context, arr)
                return
            }
        }
        arr.put(JSONObject()
            .put("name", name.ifBlank { "未命名设备" })
            .put("host", host)
            .put("device", device)
            .put("token", token)
            .put("at", System.currentTimeMillis())
            .put("last", 0L))
        save(context, arr)
    }

    fun peers(context: Context): List<JSONObject> {
        val arr = peersArray(context)
        return (0 until arr.length()).mapNotNull { arr.optJSONObject(it) }
    }

    fun tokens(context: Context): Set<String> =
        peers(context).mapNotNull { it.optString("token").takeIf { t -> t.isNotBlank() } }.toSet()

    fun remove(context: Context, token: String) {
        val arr = peersArray(context)
        val kept = JSONArray()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            if (o.optString("token") == token) continue
            kept.put(o)
        }
        save(context, kept)
    }

    fun touchPeer(context: Context, token: String) {
        val arr = peersArray(context)
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            if (o.optString("token") == token) o.put("last", System.currentTimeMillis())
        }
        save(context, arr)
    }

    /** 主动扫描：把二维码里的地址 + 码提交给对方，换 pair token。
     *  用裸 Socket 发 HTTP，绕开 OkHttp 对局域网明文地址的拦截（服务本身仍受 token 保护）。 */
    fun claim(payload: JSONObject, myName: String): Result<JSONObject> = runCatching {
        val host = payload.optString("host")
        val port = payload.optInt("port", EdgeConst.PORT)
        val code = payload.optString("code")
        require(host.isNotBlank()) { "二维码缺少设备地址" }
        require(code.isNotBlank()) { "二维码缺少配对码" }
        val body = JSONObject().put("code", code).put("name", myName).toString()
        val (status, text) = httpPost(host, port, "/pair/claim", body)
        if (status !in 200..299) {
            val msg = runCatching { JSONObject(text).optString("error") }.getOrNull()
            throw IllegalStateException(msg?.takeIf { it.isNotBlank() } ?: "配对失败 HTTP $status")
        }
        val o = JSONObject(text)
        if (!o.optBoolean("ok", false)) throw IllegalStateException(o.optString("error", "配对失败"))
        o
    }

    private fun httpPost(host: String, port: Int, path: String, body: String): Pair<Int, String> {
        java.net.Socket().use { socket ->
            socket.connect(java.net.InetSocketAddress(host, port), 4000)
            socket.soTimeout = 8000
            val bytes = body.toByteArray(Charsets.UTF_8)
            val head = "POST $path HTTP/1.1\r\n" +
                "Host: $host:$port\r\n" +
                "Content-Type: application/json; charset=utf-8\r\n" +
                "Content-Length: ${bytes.size}\r\n" +
                "Connection: close\r\n\r\n"
            socket.getOutputStream().apply {
                write(head.toByteArray(Charsets.UTF_8))
                write(bytes)
                flush()
            }
            val all = socket.getInputStream().readBytes()
            val text = String(all, Charsets.UTF_8)
            val split = text.indexOf("\r\n\r\n")
            if (split < 0) throw IllegalStateException("响应格式异常")
            val header = text.substring(0, split)
            val status = header.lineSequence().first().split(" ").getOrNull(1)?.toIntOrNull() ?: 0
            val payload = text.substring(split + 4)
            return status to payload
        }
    }

    /** 局域网开放开关：默认只监听 127.0.0.1，用户显式打开才绑 0.0.0.0（配合配对码）。 */
    private const val NET_PREFS = "ei-edge-net"
    private const val KEY_LAN = "lan-open"

    fun lanEnabled(context: Context): Boolean =
        context.getSharedPreferences(NET_PREFS, Context.MODE_PRIVATE).getBoolean(KEY_LAN, false)

    fun setLan(context: Context, on: Boolean) {
        context.getSharedPreferences(NET_PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY_LAN, on).apply()
    }

    fun bindHost(context: Context): String = if (lanEnabled(context)) "0.0.0.0" else EdgeConst.HOST

    /** 常量时间比较，避免靠响应时间逐字节猜 token。 */
    fun safeEquals(a: String, b: String): Boolean {
        val x = a.toByteArray(Charsets.UTF_8)
        val y = b.toByteArray(Charsets.UTF_8)
        if (x.size != y.size) return false
        var diff = 0
        for (i in x.indices) diff = diff or (x[i].toInt() xor y[i].toInt())
        return diff == 0
    }

    fun lanIp(): String {
        val candidates = ArrayList<Pair<Int, String>>()
        runCatching {
            for (nif in NetworkInterface.getNetworkInterfaces()) {
                if (!nif.isUp || nif.isLoopback) continue
                val name = nif.name.lowercase()
                val rank = when {
                    name.startsWith("wlan") -> 0
                    name.startsWith("eth") -> 1
                    name.startsWith("ap") || name.startsWith("swlan") -> 2
                    name.startsWith("rmnet") || name.startsWith("ccmni") -> 4
                    else -> 3
                }
                for (addr in nif.inetAddresses) {
                    if (addr is Inet4Address && !addr.isLoopbackAddress) {
                        candidates.add(rank to addr.hostAddress.orEmpty())
                    }
                }
            }
        }
        return candidates.filter { it.second.isNotBlank() }
            .minByOrNull { it.first }?.second ?: "127.0.0.1"
    }

    private fun peersArray(context: Context): JSONArray {
        val raw = SecretStore.get(context, KEY_PEERS, PREFS) ?: return JSONArray()
        return runCatching { JSONArray(raw) }.getOrDefault(JSONArray())
    }

    private fun save(context: Context, arr: JSONArray) {
        SecretStore.put(context, KEY_PEERS, PREFS, arr.toString())
    }

    private fun hex(bytes: Int): String {
        val data = ByteArray(bytes)
        random.nextBytes(data)
        return data.joinToString("") { "%02x".format(it) }
    }
}
