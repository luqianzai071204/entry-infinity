package xyz.entryinfinity.app

import android.app.Activity
import android.os.Bundle
import android.util.Log
import org.json.JSONObject
import xyz.entryinfinity.core.LangText
import java.io.File

/**
 * 朗读自检：给 adb 一个不需要点按钮的入口。
 *
 *   --ez download true   先跑 TtsModel.install（中文包，75MB 直连 GitHub）
 *   --ez multi true      下载多语包（Supertonic 3，129MB，俄/英等 31 语）
 *   --es lang ru         指定语种：zh / ru / en；缺省按字符集判定
 *   --es text "..."      合成文本
 *   --ei speaker 3       多语包音色 0..9
 *   --es speed 0.7       语速
 *   --ez speak true      真的播出来（否则只合成、算时长、存 wav）
 *
 * 结果写 files/ttstest.json，含状态、加载耗时、首句耗时、总时长、RTF、
 * 以及归一化后的文本（用来看数字/年份/时间改写对不对）。
 */
class TtsTestActivity : Activity() {

    private val tag = "EiTtsTest"

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // 和 SelfTestActivity 同一道门：没带端侧令牌就不跑，别让随便哪个应用拉满 CPU
        if (intent?.getStringExtra("key").orEmpty() != BuildConfig.EI_SERVER_KEY) {
            Log.w(tag, "rejected: bad key")
            finish()
            return
        }
        val wantDownload = intent.getBooleanExtra("download", false)
        val wantMulti = intent.getBooleanExtra("multi", false)
        val wantSpeak = intent.getBooleanExtra("speak", false)
        val langArg = intent.getStringExtra("lang").orEmpty()
        val speakerArg = intent.getIntExtra("speaker", -1)
        val threadsArg = intent.getIntExtra("threads", 0)
        val speedArg = intent.getStringExtra("speed")?.toFloatOrNull() ?: -1f
        val text = intent.getStringExtra("text")
            ?: when {
                langArg.startsWith("ru") -> "Проверка: сегодня 11 декабря 2026 года, прогресс 85 процентов, 350 рублей."
                langArg.startsWith("en") -> "Test: today is December 11, 2026, progress 85 percent, 350 rubles."
                else -> "二零二六年十二月十一日的测试：进度百分之八十五，室温二十六点五度，共一千零五十条记录。"
            }
        val lang = if (langArg.isBlank()) LangText.detect(text) else langArg
        Thread {
            val out = JSONObject()
            val t0 = System.currentTimeMillis()
            try {
                if (speakerArg in 0..9) EiTts.setSpeaker(this, speakerArg)
                if (speedArg > 0f) EiTts.setSpeed(this, speedArg)
                // 线程数是测出来的：给 --ei threads N 就能 A/B，测完留在设置里
                if (threadsArg in 1..8) {
                    EiTts.setThreads(this, threadsArg)
                    EiTts.shutdown()
                }
                if (wantMulti && !EiTts.installed(this, "ru")) {
                    val r = TtsModel.installMulti(this) { msg, pct ->
                        if (pct % 10 == 0) Log.i(tag, "$msg $pct%")
                    }
                    out.put("multiDownload", r.isSuccess)
                    out.put("multiError", r.exceptionOrNull()?.message.orEmpty())
                    out.put("multiMs", System.currentTimeMillis() - t0)
                }
                if (wantDownload && !EiTts.installed(this, "zh")) {
                    val r = TtsModel.install(this) { msg, pct ->
                        if (pct % 10 == 0) Log.i(tag, "$msg $pct%")
                    }
                    out.put("download", r.isSuccess)
                    out.put("downloadError", r.exceptionOrNull()?.message.orEmpty())
                    out.put("downloadMs", System.currentTimeMillis() - t0)
                }
                out.put("lang", lang)
                out.put("installed", EiTts.installed(this, lang))
                out.put("bytes", EiTts.sizeBytes(this, lang))
                out.put("speaker", EiTts.speaker(this))
                out.put("speed", EiTts.speed(this))
                out.put("threads", EiTts.threads(this))
                // 归一化结果独立于模型是否安装，方便先校验数字/年份/时间改写
                out.put("text", text)
                out.put("normalized", LangText.prepare(text, lang))
                val tLoad = System.currentTimeMillis()
                val loaded = EiTts.load(this, lang)
                out.put("loaded", loaded)
                out.put("loadMs", System.currentTimeMillis() - tLoad)
                out.put("state", EiTts.state)
                if (loaded) {
                    out.put("bench", JSONObject(EiTts.synthBench(this, text, lang, speedArg)))
                    if (wantSpeak) {
                        EiTts.speak(this, text, lang)
                        Thread.sleep(3000)
                        out.put("spoke", true)
                    }
                }
            } catch (e: Throwable) {
                out.put("error", e.message.orEmpty())
                Log.w(tag, "test failed", e)
            }
            File(filesDir, "ttstest.json").writeText(out.toString(2))
            Log.i(tag, out.toString())
        }.start()
    }
}