package xyz.entryinfinity.app

import android.app.Activity
import android.os.Bundle
import android.util.Log
import android.view.Gravity
import android.widget.ScrollView
import android.widget.TextView
import java.io.File
import kotlin.concurrent.thread

/**
 * 端侧自检入口（给 adb / 自动化用，不占桌面图标）。
 *
 *   adb shell am start -n xyz.entryinfinity.one/xyz.entryinfinity.app.SelfTestActivity \
 *       --es key <eiServerKey> --es model qwen2.5-1.5b-instruct-q4km
 *
 * 带 key 才跑：这个 key 就是端侧接口令牌，没它进不来，避免随便哪个应用都能压满 CPU。
 * 结果同时写 logcat（tag EiSelfTest）和 files/selftest.json。
 */
class SelfTestActivity : Activity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val key = intent?.getStringExtra("key").orEmpty()
        if (key != BuildConfig.EI_SERVER_KEY) {
            Log.w("EiSelfTest", "rejected: bad key")
            finish()
            return
        }
        if (EdgeRuntime.store == null) EdgeRuntime.attach(this)

        val tv = TextView(this).apply {
            textSize = 12f
            gravity = Gravity.TOP or Gravity.START
            setPadding(56, 56, 56, 56)
            setTextIsSelectable(true)
            text = "自检准备中…\n"
        }
        setContentView(ScrollView(this).apply { addView(tv) })

        val modelId = intent?.getStringExtra("model").orEmpty()
        // 纯吞吐压测：不依赖索引，喂一段固定资料问一个问题，只关心 tok/s 和首字延迟。
        // 真机上换机型 / 调线程数时用它，比跑整套自检快得多。
        val bench = intent?.getBooleanExtra("bench", false) == true
        if (bench) {
            thread(name = "llm-bench") {
                val out = org.json.JSONObject()
                try {
                    val store = EdgeRuntime.store
                    val p = EdgeRuntime.profile ?: DeviceProfile.detect(this)
                    if (store != null && store.manifest.isEmpty()) store.refreshManifest()
                    val m = (if (modelId.isNotBlank()) store?.model(modelId) else null)
                        ?: store?.selected("llm") ?: error("清单里没有 llm 模型")
                    if (store != null && !store.installed(m)) error("还没下载 ${m.id}")
                    if (store != null) store.select(m)
                    val path = store!!.file(m).absolutePath
                    // 扫参数用：--ei threads 6 --ei ctx 4096，不改包就能在同一台机器上跑线程/上下文矩阵
                    val tExtra = intent?.getIntExtra("threads", 0) ?: 0
                    val cExtra = intent?.getIntExtra("ctx", 0) ?: 0
                    val ctx = minOf(m.ctx, if (cExtra > 0) cExtra else EdgeOverrides.ctxFor(this, p))
                    val threads = if (tExtra > 0) tExtra else EdgeOverrides.threadsFor(p)
                    EdgeRuntime.runner.releaseLlm()
                    val t0 = System.currentTimeMillis()
                    val ok = EdgeRuntime.runner.ensureLlm(path, ctx, threads)
                    out.put("model", m.id).put("threads", threads).put("ctx", ctx)
                    out.put("loadMs", System.currentTimeMillis() - t0).put("loaded", ok)
                    if (!ok) error(EdgeRuntime.runner.llmState)
                    val doc = xyz.entryinfinity.core.AskPrompt.Doc(
                        1, "端侧测试资料",
                        "端侧算力指在手机本地完成的推理，不经过服务器。Entry Infinity 的端侧服务监听 " +
                            "127.0.0.1:7420，用 X-EI-Edge 头做鉴权；模型文件放在应用私有目录，断网后" +
                            "仍可检索与朗读。语料索引存在 edge_index.db，按块切分后做向量检索。"
                    )
                    val t1 = System.currentTimeMillis()
                    val res = EdgeRuntime.runner.ask(
                        "端侧服务监听哪个端口，怎么鉴权？", listOf(doc), ctx, 200,
                        m.template, m.stops, null, true
                    )
                    out.put("ms", System.currentTimeMillis() - t1)
                    out.put("answer", res.answer.take(200))
                    res.stats?.let { st ->
                        out.put("stats", org.json.JSONObject().apply {
                            put("prefillMs", st.prefillMs)
                            put("decodeMs", st.decodeMs)
                            put("promptTokens", st.promptTokens)
                            put("genTokens", st.genTokens)
                            put("firstTokenMs", st.firstTokenMs)
                            out.put("tps", st.tps.toDouble())
                        })
                    }
                } catch (e: Throwable) {
                    out.put("error", e.message.orEmpty())
                }
                Log.i("EiSelfTest", "bench " + out.toString())
                File(filesDir, "llmbench.json").writeText(out.toString(2))
                runOnUiThread { tv.text = out.toString(2) }
            }
            return
        }
        thread(name = "edge-selftest") {
            runCatching {
                val store = EdgeRuntime.store
                val p = EdgeRuntime.profile ?: DeviceProfile.detect(this)
                if (modelId.isNotBlank() && store != null) {
                    val m = store.model(modelId)
                    if (m != null && store.installed(m)) {
                        store.select(m)
                        EdgeRuntime.runner.releaseLlm()
                        EdgeRuntime.runner.ensureLlm(
                            store.file(m).absolutePath,
                            minOf(m.ctx, EdgeOverrides.ctxFor(this, p)),
                            EdgeOverrides.threadsFor(p)
                        )
                        runOnUiThread { tv.append("已切换 ${m.label}（${EdgeRuntime.runner.llmState}）\n") }
                    } else {
                        runOnUiThread { tv.append("模型 $modelId 未安装，沿用当前模型\n") }
                    }
                }
            }
            val s = runCatching {
                EdgeSelfTest.run(this) { line -> runOnUiThread { tv.append(line + "\n") } }
            }.getOrElse { org.json.JSONObject().put("error", it.message ?: "异常") }
            Log.i("EiSelfTest", s.toString())
            runOnUiThread {
                tv.text = EdgeSelfTest.brief(s) + "\n\n" + tv.text
            }
        }
    }
}