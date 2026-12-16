package xyz.entryinfinity.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread

class EdgeHttpServer(private val ctx: Context) {

    private val pool = Executors.newFixedThreadPool(6)
    @Volatile private var server: ServerSocket? = null
    @Volatile var port: Int = 0
        private set

    fun start() {
        // 4.1：默认只监听回环；用户在设置里显式打开“允许局域网访问”才绑 0.0.0.0。
        val host = EdgePairing.bindHost(ctx)
        // 4.3.1：必须显式开 SO_REUSEADDR。旧版直接 new ServerSocket(port, backlog, addr)，
        // 网络切换触发重开监听时上一轮的连接还在 TIME_WAIT，bind 就报 EADDRINUSE，
        // 而失败后没人重试——服务进程还活着、7420 却永久没人监听（2026-12-11 实测）。
        val ss = ServerSocket()
        ss.reuseAddress = true
        ss.bind(InetSocketAddress(InetAddress.getByName(host), EdgeConst.PORT), 16)
        port = ss.localPort
        server = ss
        Log.i(EdgeConst.LOG, "edge http listening $host:$port")
        thread(name = "edge-http-accept") {
            while (true) {
                val s = try { ss.accept() } catch (t: Throwable) { break }
                if (!EdgePairing.lanEnabled(ctx) && !s.inetAddress.isLoopbackAddress) {
                    // 开关关掉之后旧的连接也可能进来，兜底拒绝
                    runCatching { s.close() }
                    continue
                }
                pool.execute { handle(s) }
            }
        }
    }

    fun stop() {
        // 先关监听再关线程池：顺序反了会在 accept 仍阻塞时把池关掉，下一次 allow 全抛异常
        runCatching { server?.close() }
        server = null
        pool.shutdownNow()
    }

    /** 套接字到底还在不在监听。面板和自愈都看这个，不看日志。 */
    val up: Boolean
        get() = server?.let { !it.isClosed && it.isBound } == true

    private fun handle(socket: Socket) {
        socket.use { s ->
            try {
                s.soTimeout = 15000
                val input = s.getInputStream()
                val (method, path, query, headers, body) = readRequest(input) ?: return
                // 4.0：只认 header，不再接受 ?k=；配对 claim 走一次性码，不要求主 token。
                val token = headers["x-ei-edge"].orEmpty()
                val isPairClaim = path == "/pair/claim" && method == "POST"
                // 常量时间比较：主 token 逐字节比，pair token 也只比哈希过的长度一致串
                val main = EdgeIdentity.token(ctx)
                val isMain = EdgePairing.safeEquals(token, main)
                val isPair = !isMain && token.isNotBlank() && EdgePairing.tokens(ctx).any { EdgePairing.safeEquals(token, it) }
                val authed = isMain || isPair
                if (!isPairClaim && !authed) {
                    writeJson(s.getOutputStream(), 403, JSONObject().put("error", "forbidden"))
                    return
                }
                if (isPair) {
                    // pair token 只给只读能力，不允许开配对码、不允许加载/卸载模型、不允许写回
                    val allowed = path == "/health" || path == "/models" || path == "/index/status" ||
                        path == "/search" || path == "/summarize" || path == "/knowledge/search"
                    if (!allowed) {
                        writeJson(s.getOutputStream(), 403, JSONObject().apply {
                            put("error", "pair token scope")
                            put("allow", JSONArray().put("health").put("models").put("index/status").put("search").put("summarize"))
                        })
                        return
                    }
                    EdgePairing.touchPeer(ctx, token)
                }
                route(s.getOutputStream(), method, path, query, body, s, isPair)
            } catch (t: Throwable) {
                Log.w(EdgeConst.LOG, "http error: ${t.message}")
            }
        }
    }

    private data class Req(
        val method: String,
        val path: String,
        val query: Map<String, String>,
        val headers: Map<String, String>,
        val body: ByteArray
    )

    private fun readRequest(input: InputStream): Req? {
        val head = ByteArrayOutputStream()
        var last4 = 0
        while (true) {
            val b = input.read()
            if (b < 0) return null
            head.write(b)
            last4 = ((last4 shl 8) or b) and 0xFFFFFFFF.toInt()
            if (last4 == 0x0D0A0D0A || last4 == 0x0A0A) break
            if (head.size() > 8192) return null
        }
        val lines = head.toString("UTF-8").split("\r\n", "\n")
        val first = lines.firstOrNull().orEmpty().trim()
        val parts = first.split(" ")
        if (parts.size < 2) return null
        val method = parts[0].uppercase()
        val target = parts[1]
        val qIdx = target.indexOf('?')
        val path = if (qIdx >= 0) target.substring(0, qIdx) else target
        val query = if (qIdx >= 0) parseQuery(target.substring(qIdx + 1)) else emptyMap()
        val headers = HashMap<String, String>()
        for (i in 1 until lines.size) {
            val line = lines[i].trim()
            if (line.isEmpty()) continue
            val c = line.indexOf(':')
            if (c > 0) headers[line.substring(0, c).trim().lowercase()] = line.substring(c + 1).trim()
        }
        val len = headers["content-length"]?.toIntOrNull() ?: 0
        val body = if (len > 0) {
            val buf = ByteArray(len)
            var off = 0
            while (off < len) {
                val n = input.read(buf, off, len - off)
                if (n <= 0) break
                off += n
            }
            buf
        } else ByteArray(0)
        return Req(method, path, query, headers, body)
    }

    private fun parseQuery(q: String): Map<String, String> =
        q.split('&').filter { it.isNotEmpty() }.mapNotNull {
            val i = it.indexOf('=')
            if (i < 0) null else URLDecoder.decode(it.substring(0, i), "UTF-8") to
                URLDecoder.decode(it.substring(i + 1), "UTF-8")
        }.toMap()

    private fun route(
        out: OutputStream,
        method: String,
        path: String,
        query: Map<String, String>,
        body: ByteArray,
        socket: Socket,
        pairOnly: Boolean = false,
    ) {
        val store = EdgeRuntime.store
        val index = EdgeRuntime.index
        if (method == "OPTIONS") { preflight(out); return }

        when {
            path == "/pair/code" -> {
                val c = EdgePairing.newCode(ctx)
                writeJson(out, 200, JSONObject().apply {
                    put("ok", true)
                    put("code", c.code)
                    put("host", c.host)
                    put("port", c.port)
                    put("expiresAt", c.expiresAt)
                    put("device", c.device)
                    put("name", c.name)
                })
            }
            path == "/pair/claim" -> {
                if (EdgePairing.claimBlocked()) {
                    writeJson(out, 429, JSONObject().put("ok", false).put("error", "尝试过多，稍后再试"))
                    return
                }
                val req = runCatching { JSONObject(body.toString(Charsets.UTF_8)) }.getOrDefault(JSONObject())
                val code = req.optString("code").trim()
                if (!EdgePairing.validCode(code)) {
                    EdgePairing.noteClaimFailure()
                    writeJson(out, 403, JSONObject().put("ok", false).put("error", "配对码无效或已过期"))
                    return
                }
                EdgePairing.consume(code)
                EdgePairing.resetClaimFailures()
                val token = EdgePairing.newPairToken()
                val name = req.optString("name").ifBlank { "另一台设备" }
                val host = runCatching { socket.inetAddress.hostAddress.orEmpty() }.getOrDefault("")
                EdgePairing.addPeer(ctx, name, host, token, EdgeIdentity.deviceId(ctx))
                writeJson(out, 200, JSONObject().apply {
                    put("ok", true)
                    put("token", token)
                    put("device", EdgeIdentity.deviceId(ctx))
                    put("name", EdgeIdentity.deviceName(ctx))
                    put("host", EdgePairing.lanIp())
                    put("port", EdgeConst.PORT)
                    put("peerName", name)
                    put("caps", JSONArray().apply {
                        put("health"); put("models"); put("index"); put("search"); put("summarize")
                    })
                })
            }
            path == "/pair/peers" -> {
                val arr = JSONArray()
                EdgePairing.peers(ctx).forEach { p ->
                    arr.put(JSONObject().apply {
                        put("name", p.optString("name"))
                        put("host", p.optString("host"))
                        put("device", p.optString("device"))
                        put("at", p.optLong("at"))
                        put("last", p.optLong("last"))
                    })
                }
                writeJson(out, 200, JSONObject().put("ok", true).put("peers", arr))
            }
            path == "/health" -> {
                val p = EdgeRuntime.profile
                val o = JSONObject()
                o.put("ok", true)
                o.put("t", System.currentTimeMillis())
                o.put("llm", EdgeRuntime.runner.llmState)
                o.put("embed", EdgeRuntime.runner.embedState)
                o.put("docs", index?.docCount() ?: 0)
                o.put("vectors", index?.embeddedCount() ?: 0)
                o.put("building", index?.building ?: false)
                o.put("manifest", store?.manifest?.size ?: 0)
                o.put("tier", p?.tier ?: "unknown")
                o.put("soc", p?.soc ?: "")
                o.put("ramGb", p?.ramGb?.toDouble() ?: 0.0)
                writeJson(out, 200, o)
            }
            path == "/policy" -> {
                val p = EdgeRuntime.profile ?: DeviceProfile.detect(ctx)
                val o = p.toJson()
                o.put("ok", true)
                o.put("routing", JSONObject().apply {
                    put("summary", ModelPolicy.roleFor(ModelPolicy.Task.SUMMARY))
                    put("extract", ModelPolicy.roleFor(ModelPolicy.Task.EXTRACT))
                    put("classify", ModelPolicy.roleFor(ModelPolicy.Task.CLASSIFY))
                    put("embed", ModelPolicy.roleFor(ModelPolicy.Task.EMBED))
                })
                o.put("serverRegistry", "${EdgeConst.BASE}/registry.json")
                writeJson(out, 200, o)
            }
            path == "/models" -> {
                val o = JSONObject()
                val list = JSONArray()
                store?.modelsOf("llm")?.forEach { m ->
                    list.put(JSONObject().apply {
                        put("id", m.id); put("name", m.name); put("role", m.role)
                        put("size", m.size); put("ctx", m.ctx)
                        put("template", m.template); put("note", m.note); put("tag", m.tag)
                        put("params", m.params); put("label", m.label); put("quant", m.quant)
                        put("installed", store.installed(m))
                        put("selected", store.selectedId("llm") == m.id)
                        put("loaded", EdgeRuntime.runner.llmLoaded(store.file(m).absolutePath))
                        put("downloading", store.downloadingId == m.id)
                    })
                }
                val embeds = JSONArray()
                store?.modelsOf("embed")?.forEach { m ->
                    embeds.put(JSONObject().apply {
                        put("id", m.id); put("name", m.name); put("role", m.role)
                        put("size", m.size); put("ctx", m.ctx)
                        put("template", m.template); put("note", m.note)
                        put("params", m.params); put("label", m.label); put("quant", m.quant)
                        put("installed", store.installed(m))
                        put("selected", store.selectedId("embed") == m.id)
                        put("loaded", EdgeRuntime.runner.embedLoaded(store.file(m).absolutePath))
                        put("downloading", store.downloadingId == m.id)
                    })
                }
                o.put("models", list)
                o.put("embedModels", embeds)
                o.put("selectedLlm", store?.selectedId("llm") ?: JSONObject.NULL)
                o.put("selectedEmbed", store?.selectedId("embed") ?: JSONObject.NULL)
                o.put("loadedLlm", store?.selected("llm")?.let { EdgeRuntime.runner.llmLoaded(store.file(it).absolutePath) } ?: false)
                o.put("downloadId", store?.downloadingId ?: JSONObject.NULL)
                o.put("progress", store?.downloadProgress?.toDouble() ?: 0.0)
                o.put("bytes", store?.downloadBytes ?: 0L)
                o.put("total", store?.downloadTotal ?: 0L)
                o.put("error", store?.downloadError ?: JSONObject.NULL)
                o.put("manifestError", store?.manifestError ?: JSONObject.NULL)
                writeJson(out, 200, o)
            }
            path == "/models/refresh" -> {
                val ok = store?.refreshManifest() ?: false
                writeJson(out, 200, JSONObject().put("ok", ok).put("error", store?.manifestError ?: JSONObject.NULL))
            }
            path == "/models/download" -> {
                val id = JSONObject(body.toString(Charsets.UTF_8)).optString("id")
                val m = store?.model(id)
                if (store == null || m == null) {
                    writeJson(out, 404, JSONObject().put("error", "no such model"))
                } else if (store.installed(m)) {
                    writeJson(out, 200, JSONObject().put("ok", true).put("already", true))
                } else if (store.downloadingId != null) {
                    writeJson(out, 200, JSONObject().put("ok", false).put("error", "busy:${store.downloadingId}"))
                } else {
                    store.download(m) { ok, err ->
                        Log.i(EdgeConst.LOG, "download $id ok=$ok err=$err")
                    }
                    writeJson(out, 200, JSONObject().put("ok", true).put("started", true))
                }
            }
            path == "/models/load" -> {
                val req = runCatching { JSONObject(body.toString(Charsets.UTF_8)) }.getOrDefault(JSONObject())
                val target = req.optString("target", "llm")
                val role = if (target == "embed") "embed" else "llm"
                if (store == null) { writeJson(out, 500, JSONObject().put("error", "no store")); return }
                val wanted = req.optString("id")
                val m = if (wanted.isNotBlank()) store.model(wanted) else store.selected(role)
                if (m == null || m.role != role) {
                    writeJson(out, 404, JSONObject().put("error", "no such model"))
                } else if (!store.installed(m)) {
                    writeJson(out, 409, JSONObject().put("error", "model not installed"))
                } else {
                    val p = EdgeRuntime.profile ?: DeviceProfile.detect(ctx)
                    val ok = if (role == "embed") {
                        EdgeRuntime.runner.ensureEmbed(store.file(m).absolutePath, EmbedPolicy.threads())
                    } else if (!EdgeOverrides.llmAllowed(ctx, p)) {
                        false
                    } else {
                        // 换模型：先释放旧句柄再加载，否则会白白占双份内存
                        if (EdgeRuntime.runner.llmLoaded(store.file(m).absolutePath)) {
                            true
                        } else {
                            EdgeRuntime.runner.releaseLlm()
                            EdgeRuntime.runner.ensureLlm(store.file(m).absolutePath, minOf(m.ctx, p.llmCtx), p.threads)
                        }
                    }
                    if (ok) store.select(m)
                    writeJson(out, 200, JSONObject().apply {
                        put("ok", ok)
                        put("target", target)
                        put("id", m.id)
                        put("selected", store.selectedId(role) ?: JSONObject.NULL)
                        put("llm", EdgeRuntime.runner.llmState)
                        put("embed", EdgeRuntime.runner.embedState)
                        if (!ok && role == "llm" && !EdgeOverrides.llmAllowed(ctx, p)) put("error", "device tier too low for llm")
                    })
                }
            }
            path == "/models/override" -> {
                val req = runCatching { JSONObject(body.toString(Charsets.UTF_8)) }.getOrDefault(JSONObject())
                if (req.has("on")) EdgeOverrides.setForceLlm(ctx, req.optBoolean("on"))
                writeJson(out, 200, JSONObject().apply {
                    put("ok", true)
                    put("forceLlm", EdgeOverrides.forceLlm(ctx))
                })
            }
            path == "/models/unload" -> {
                val req = runCatching { JSONObject(body.toString(Charsets.UTF_8)) }.getOrDefault(JSONObject())
                val target = req.optString("target", "all")
                when (target) {
                    "llm" -> EdgeRuntime.runner.releaseLlm()
                    "embed" -> EdgeRuntime.runner.releaseEmbed()
                    else -> EdgeRuntime.runner.releaseAll()
                }
                writeJson(out, 200, JSONObject().apply {
                    put("ok", true)
                    put("llm", EdgeRuntime.runner.llmState)
                    put("embed", EdgeRuntime.runner.embedState)
                })
            }
            path == "/write/enqueue" -> {
                val req = try { JSONObject(body.toString(Charsets.UTF_8)) } catch (t: Throwable) { JSONObject() }
                val text = req.optString("body", "")
                if (text.isBlank()) {
                    writeJson(out, 400, JSONObject().put("error", "empty"))
                    return
                }
                val id = WriteBack.enqueue(ctx, req.optString("title", ""), text, req.optString("docId", ""))
                writeJson(out, 200, JSONObject().apply {
                    put("ok", true)
                    put("docId", id)
                    put("pending", WriteBack.status(ctx).optInt("pending"))
                })
            }
            path == "/write/flush" -> {
                thread(name = "edge-writeback") { WriteBack.flush(ctx, 10) }
                writeJson(out, 200, JSONObject().apply {
                    put("ok", true)
                    put("started", true)
                    put("pending", WriteBack.status(ctx).optInt("pending"))
                })
            }
            path == "/write/status" -> writeJson(out, 200, WriteBack.status(ctx))
            path == "/index/status" -> {
                writeJson(out, 200, JSONObject().apply {
                    put("docs", index?.docCount() ?: 0)
                    put("vectors", index?.embeddedCount() ?: 0)
                    put("building", index?.building ?: false)
                    put("progress", index?.buildProgress?.toDouble() ?: 0.0)
                    put("syncAt", index?.lastSync ?: 0)
                    put("error", index?.buildError ?: JSONObject.NULL)
                })
            }
            path == "/index/sync" -> {
                val i = index
                if (i == null) writeJson(out, 500, JSONObject().put("error", "no index"))
                else thread(name = "edge-sync") {
                    // 2026-12-10：先把本地写回队列推上去，再拉清单——先出后进，避免刚写的被覆盖
                    runCatching { WriteBack.flush(ctx, 10) }
                    // 改成「清单 + 按需拉块」，不再整包下静态快照
                    val ok = i.syncFromManifest()
                    // 2026-12-11：同步只做「正文落地」，不再顺手跑嵌入。
                    // 以前这里连着 buildEmbeddings(3000)，模型一旦在就得压满 CPU 跑几十万次矩阵乘；
                    // MuMu(x86 + libhoudini) 上实测直接 SIGILL 把整个进程带走（crash buffer 里是
                    // ggml repack q8_0 的 forward_mul_mat）。同步和建向量拆成两件事，向量索引改为手动触发。
                    if (!ok) Log.w(EdgeConst.LOG, "sync failed: ${i.buildError}")
                }.let { writeJson(out, 200, JSONObject().put("ok", true).put("started", true)) }
            }
            path == "/index/build" -> {
                val n = query["n"]?.toIntOrNull() ?: 3000
                // x86 模拟器上 llama 后端跑不起来，宁可拒绝也不要整进程崩
                // 只有连 64 位 ABI 都没有的老模拟器才拒绝；x86_64 现在有原生 so，能正常跑
                if (!Build.SUPPORTED_ABIS.any { it == "arm64-v8a" || it == "x86_64" }) {
                    writeJson(out, 409, JSONObject().put("error", "x86 模拟器不支持本地嵌入（llama 后端需 arm64）；正文检索不受影响"))
                } else {
                    index?.buildEmbeddings(n)
                    writeJson(out, 200, JSONObject().put("ok", true))
                }
            }
            path == "/search" -> {
                val q = try { JSONObject(body.toString(Charsets.UTF_8)).optString("q") } catch (t: Throwable) { "" }
                val k = query["k"]?.toIntOrNull() ?: 8
                if (q.isBlank()) { writeJson(out, 400, JSONObject().put("error", "empty")); return }
                val i = index
                if (i == null) { writeJson(out, 500, JSONObject().put("error", "no index")); return }
                val hits = JSONArray()
                val t0 = System.currentTimeMillis()
                for ((score, id, title) in i.search(q, k)) {
                    hits.put(JSONObject().apply {
                        put("score", score.toDouble()); put("id", id); put("title", title)
                        put("text", (i.bodyOf(id) ?: "").take(200))
                    })
                }
                writeJson(out, 200, JSONObject().apply {
                    put("hits", hits)
                    put("ms", System.currentTimeMillis() - t0)
                })
            }
            path == "/summarize" -> {
                val req = JSONObject(body.toString(Charsets.UTF_8))
                val p = EdgeRuntime.profile ?: DeviceProfile.detect(ctx)
                if (!EdgeOverrides.llmAllowed(ctx, p)) {
                    writeJson(out, 409, JSONObject().put("error", "device tier too low for llm"))
                    return
                }
                val text = req.optString("text")
                val max = req.optInt("max", 300).coerceIn(60, 600)
                val model = store?.selected("llm")
                if (store == null || model == null || !store.installed(model)) {
                    writeJson(out, 409, JSONObject().put("error", "llm model not installed"))
                    return
                }
                if (!EdgeRuntime.runner.ensureLlm(store.file(model).absolutePath, minOf(model.ctx, p.llmCtx), p.threads)) {
                    writeJson(out, 500, JSONObject().put("error", EdgeRuntime.runner.llmState))
                    return
                }
                streamSse(out, socket) { emitter ->
                    emitter("{\"phase\":\"start\"}")
                    val t0 = System.currentTimeMillis()
                    val result = EdgeRuntime.runner.summarize(
                        text.take(p.maxInputChars), max, p.maxInputChars, p.tier,
                        model.template, model.stops
                    ) { piece ->
                        emitter(JSONObject().put("d", piece).toString())
                    }
                    emitter(JSONObject().put("done", true)
                        .put("ms", System.currentTimeMillis() - t0)
                        .put("chars", result?.length ?: 0)
                        .put("model", model.id)
                        .put("tier", p.tier).toString())
                }
                return
            }
            path == "/ask" -> {
                val req = JSONObject(body.toString(Charsets.UTF_8))
                val q = req.optString("q").trim()
                if (q.isBlank()) {
                    writeJson(out, 400, JSONObject().put("error", "empty q"))
                    return
                }
                val p = EdgeRuntime.profile ?: DeviceProfile.detect(ctx)
                if (!EdgeOverrides.llmAllowed(ctx, p)) {
                    writeJson(out, 409, JSONObject().put("error", "device tier too low for llm"))
                    return
                }
                val k = req.optInt("k", 4).coerceIn(1, 6)
                val max = req.optInt("max", 300).coerceIn(60, 600)
                val model = store?.selected("llm")
                if (store == null || model == null || !store.installed(model)) {
                    writeJson(out, 409, JSONObject().put("error", "llm model not installed"))
                    return
                }
                val idx = index
                val docs = idx?.docsForAsk(q, k) ?: emptyList()
                if (docs.isEmpty()) {
                    // 检索不到就别让模型硬编；照样走 SSE，前端只处理一种帧格式
                    streamSse(out, socket) { emitter ->
                        emitter(JSONObject().put("phase", "retrieve").put("hits", 0).toString())
                        emitter(JSONObject().put("done", true).put("answer", "")
                            .put("sources", JSONArray()).put("grounded", false).put("refused", true)
                            .put("error", "no_hits").put("ms", 0).toString())
                    }
                    return
                }
                val sources = JSONArray()
                for (d in docs) {
                    sources.put(JSONObject().apply {
                        put("n", d.idx); put("title", d.title); put("chars", d.body.length)
                    })
                }
                // 小模型走摘录模式：不加载模型，直接给原句
                val gen = EdgeOverrides.shouldGenerate(ctx, model.id, model.label)
                if (gen && !EdgeRuntime.runner.ensureLlm(
                        store.file(model).absolutePath, minOf(model.ctx, p.llmCtx), p.threads
                    )
                ) {
                    writeJson(out, 500, JSONObject().put("error", EdgeRuntime.runner.llmState))
                    return
                }
                streamSse(out, socket) { emitter ->
                    emitter(JSONObject().put("phase", "retrieve").put("hits", docs.size)
                        .put("sources", sources).toString())
                    val t0 = System.currentTimeMillis()
                    val res = EdgeRuntime.runner.ask(
                        q, docs, minOf(model.ctx, p.llmCtx), max, model.template, model.stops,
                        sink = { piece ->
                            emitter(JSONObject().put("d", piece).toString())
                        },
                        gen = gen,
                    )
                    val done = JSONObject().apply {
                        put("done", true)
                        put("answer", res.answer)
                        put("citations", JSONArray(res.citations))
                        put("grounded", res.grounded)
                        put("refused", res.refused)
                        put("sources", sources)
                        put("ms", System.currentTimeMillis() - t0)
                        put("model", model.id)
                        put("mode", if (gen) "gen" else "extract")
                        put("tier", p.tier)
                        res.stats?.let { st ->
                            put("stats", JSONObject().apply {
                                put("prefillMs", st.prefillMs)
                                put("decodeMs", st.decodeMs)
                                put("promptTokens", st.promptTokens)
                                put("genTokens", st.genTokens)
                                put("firstTokenMs", st.firstTokenMs)
                                put("tps", st.tps.toDouble())
                            })
                        }
                        res.error?.let { put("error", it) }
                    }
                    emitter(done.toString())
                }
                return
            }
            path == "/lan" -> {
                val req = runCatching { JSONObject(body.toString(Charsets.UTF_8)) }.getOrDefault(JSONObject())
                if (req.has("open")) {
                    EdgePairing.setLan(ctx, req.optBoolean("open"))
                    // 监听地址只在 start() 时决定，改开关必须重启服务
                    EdgeDaemonService.restart(ctx)
                }
                writeJson(out, 200, JSONObject().apply {
                    put("ok", true)
                    put("open", EdgePairing.lanEnabled(ctx))
                    put("host", EdgePairing.bindHost(ctx))
                    put("lanIp", EdgePairing.lanIp())
                    put("port", EdgeConst.PORT)
                })
            }
            path == "/models/select" -> {
                val id = runCatching { JSONObject(body.toString(Charsets.UTF_8)).optString("id") }.getOrDefault("")
                val m = store?.model(id)
                if (store == null || m == null) {
                    writeJson(out, 404, JSONObject().put("error", "no such model"))
                } else {
                    store.select(m)
                    writeJson(out, 200, JSONObject().apply {
                        put("ok", true); put("id", m.id); put("role", m.role)
                        put("selectedLlm", store.selectedId("llm") ?: JSONObject.NULL)
                        put("selectedEmbed", store.selectedId("embed") ?: JSONObject.NULL)
                    })
                }
            }
            path == "/cancel" -> {
                EdgeRuntime.runner.cancel()
                writeJson(out, 200, JSONObject().put("ok", true))
            }
            else -> writeJson(out, 404, JSONObject().put("error", "not found"))
        }
    }

    /** 浏览器端只有自有站点需要读端侧接口，收窄到固定 origin，别再用 * 把页面暴露给任意网站。 */
    private fun corsOrigin(): String = EdgeConst.SITE

    private fun preflight(out: OutputStream) {
        val head = buildString {
            append("HTTP/1.1 204 No Content\r\n")
            append("Access-Control-Allow-Origin: ${corsOrigin()}\r\n")
            append("Vary: Origin\r\n")
            append("Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n")
            append("Access-Control-Allow-Headers: content-type, x-ei-edge\r\n")
            append("Access-Control-Max-Age: 600\r\n")
            append("Connection: close\r\n\r\n")
        }
        out.write(head.toByteArray())
        out.flush()
    }

    private fun writeJson(out: OutputStream, code: Int, obj: JSONObject) {
        val bytes = obj.toString().toByteArray(Charsets.UTF_8)
        val head = buildString {
            append("HTTP/1.1 $code ${if (code == 200) "OK" else "ERR"}\r\n")
            append("Content-Type: application/json; charset=utf-8\r\n")
            append("Content-Length: ${bytes.size}\r\n")
            append("Access-Control-Allow-Origin: ${corsOrigin()}\r\n")
            append("Vary: Origin\r\n")
            append("Access-Control-Allow-Headers: content-type, x-ei-edge\r\n")
            append("Connection: close\r\n\r\n")
        }
        out.write(head.toByteArray())
        out.write(bytes)
        out.flush()
    }

    private fun streamSse(out: OutputStream, socket: Socket, producer: (emit: (String) -> Unit) -> Unit) {
        val head = buildString {
            append("HTTP/1.1 200 OK\r\n")
            append("Content-Type: text/event-stream; charset=utf-8\r\n")
            append("Cache-Control: no-cache\r\n")
            append("Access-Control-Allow-Origin: ${corsOrigin()}\r\n")
            append("Vary: Origin\r\n")
            append("Access-Control-Allow-Headers: content-type, x-ei-edge\r\n")
            append("Connection: close\r\n\r\n")
        }
        out.write(head.toByteArray())
        out.flush()
        val emit: (String) -> Unit = { payload ->
            // SSE 里 data 不能含裸换行，压成 \n 转义
            val flat = payload.replace("\r", "").replace("\n", "\\n")
            out.write("data: $flat\n\n".toByteArray(Charsets.UTF_8))
            out.flush()
        }
        try { producer(emit) } catch (t: Throwable) {
            runCatching { emit(JSONObject().put("error", t.message ?: "err").toString()) }
        }
        runCatching { socket.close() }
    }
}

class EdgeDaemonService : Service() {

    companion object {
        @Volatile var running = false
            private set
        @Volatile private var instance: EdgeDaemonService? = null
        private const val CHANNEL = "ei-edge-compute"

        fun start(ctx: Context) {
            val intent = Intent(ctx, EdgeDaemonService::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ctx.startForegroundService(intent)
            else ctx.startService(intent)
        }

        fun stop(ctx: Context) {
            ctx.stopService(Intent(ctx, EdgeDaemonService::class.java))
        }

        /** 只重开监听套接字，不销毁 Service、不动已加载的模型。 */
        fun restart(ctx: Context) {
            val svc = instance
            if (svc == null) { start(ctx); return }
            svc.rebind()
        }
    }

    private var server: EdgeHttpServer? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private val heal = Handler(Looper.getMainLooper())
    private val healTick = object : Runnable {
        override fun run() {
            // 自愈：不管什么原因丢了监听（bind 失败、被系统回收、网络切换），这里把它捞回来
            if (server?.up != true) rebind()
            heal.postDelayed(this, 30_000)
        }
    }

    /** 重开监听。带退避重试——TIME_WAIT 期间 bind 会失败，等 200ms 往往就过了。 */
    private fun rebind(tries: Int = 3) {
        runCatching { server?.stop() }
        var last: Throwable? = null
        for (i in 0 until tries) {
            val s = EdgeHttpServer(this)
            try {
                s.start()
                server = s
                running = true
                Log.i(EdgeConst.LOG, "edge http rebound ${EdgePairing.bindHost(this)}:${s.port} (try ${i + 1})")
                updateNotification("端侧算力 · ${EdgePairing.bindHost(this)}:${s.port}")
                return
            } catch (t: Throwable) {
                last = t
                runCatching { s.stop() }
                Log.e(EdgeConst.LOG, "rebind try ${i + 1} failed: ${t.message}")
                // 200 / 500 / 1000ms 退避，别原地重试
                runCatching { Thread.sleep(200L * (i + 1) * (i + 1)) }
            }
        }
        server = null
        running = false
        updateNotification("端侧算力已停止（${last?.message ?: "监听失败"}），30 秒后自动重试")
    }

    override fun onCreate() {
        super.onCreate()
        instance = this
        EdgeRuntime.attach(this)
        startForeground(7391, notification("端侧算力启动中"))
        rebind()
        heal.postDelayed(healTick, 30_000)
        // 首次自动拉 manifest（不阻塞）
        thread(name = "edge-boot") {
            val store = EdgeRuntime.store
            if (store != null && store.manifest.isEmpty()) store.refreshManifest()
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        return START_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        heal.removeCallbacksAndMessages(null)
        running = false
        if (instance === this) instance = null
        server?.stop()
        EdgeRuntime.detach()
        runCatching { wakeLock?.release() }
        super.onDestroy()
    }

    private fun notification(text: String): Notification {
        val nm = getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val ch = NotificationChannel(CHANNEL, "端侧算力", NotificationManager.IMPORTANCE_LOW)
            ch.description = "本机模型与检索服务运行状态"
            nm.createNotificationChannel(ch)
        }
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O)
            Notification.Builder(this, CHANNEL) else Notification.Builder(this)
        return builder
            .setContentTitle("Entry Infinity 端侧算力")
            .setContentText(text)
            .setSmallIcon(R.drawable.ic_launcher)
            .setOngoing(true)
            .build()
    }

    private fun updateNotification(text: String) {
        runCatching {
            getSystemService(NotificationManager::class.java).notify(7391, notification(text))
        }
    }
}
