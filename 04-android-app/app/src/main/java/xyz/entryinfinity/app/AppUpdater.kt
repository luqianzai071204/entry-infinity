package xyz.entryinfinity.app

import android.app.Activity
import android.app.AlertDialog
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.provider.Settings
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.core.content.FileProvider
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/**
 * 内建更新：启动时拉取云端 update.json，发现更高 versionCode 就询问用户，
 * 同意后下载 APK、校验 SHA-256，再交给系统安装器覆盖安装。
 *
 * 发布新版本时只需要把 APK 传到服务器（publish-apk 脚本会自动写 update.json），
 * 所有已安装的旧版本下次启动即可看到更新提示。
 */
object AppUpdater {

    const val MANIFEST_URL = "https://entryinfinity.xyz/api/app/update.json"
    private const val PREF = "app_update"
    private const val KEY_SKIP_CODE = "skip_code"
    private const val KEY_SKIP_AT = "skip_at"
    private const val SKIP_WINDOW_MS = 24 * 60 * 60 * 1000L

    private val client = OkHttpClient.Builder()
        .connectTimeout(6, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .build()

    private var pendingInstall: File? = null

    data class UpdateInfo(
        val code: Long,
        val name: String,
        val url: String,
        val sha256: String,
        val size: Long,
        val notes: String,
        val force: Boolean
    )

    /** manual=true 时无论是否最新都会给一句反馈；启动自动检查则只在有新版本时弹窗。 */
    fun check(activity: Activity, manual: Boolean = false) {
        thread(name = "ei-update-check") {
            val info = runCatching { fetch() }.getOrNull()
            activity.runOnUiThread {
                val ctx = activity
                when {
                    info == null -> if (manual) toast(ctx, "检查更新失败：无法读取更新清单")
                    info.code <= BuildConfig.VERSION_CODE.toLong() ->
                        if (manual) showUpToDateDialog(ctx, info)
                    else -> {
                        val prefs = ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE)
                        val skipped = prefs.getInt(KEY_SKIP_CODE, 0).toLong() == info.code &&
                            System.currentTimeMillis() - prefs.getLong(KEY_SKIP_AT, 0) < SKIP_WINDOW_MS
                        if (!manual && skipped) return@runOnUiThread
                        showUpdateDialog(ctx, info, prefs)
                    }
                }
            }
        }
    }

    /** 从「安装未知应用」设置页回来后调用，接着弹系统安装器。 */
    fun resumePending(activity: Activity) {
        val apk = pendingInstall ?: return
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || activity.packageManager.canRequestPackageInstalls()) {
            pendingInstall = null
            install(activity, apk)
        }
    }

    private fun fetch(): UpdateInfo? {
        val req = Request.Builder()
            .url("$MANIFEST_URL?t=${System.currentTimeMillis()}")
            .header("Cache-Control", "no-cache")
            .build()
        client.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return null
            val body = resp.body?.string().orEmpty()
            if (body.isBlank()) return null
            val o = JSONObject(body)
            val code = o.optLong("versionCode", 0)
            val name = o.optString("versionName", "")
            val apk = o.optString("apk", "")
            if (code <= 0 || name.isBlank() || apk.isBlank()) return null
            val url = if (apk.startsWith("http")) apk else "https://entryinfinity.xyz" + apk
            return UpdateInfo(
                code = code,
                name = name,
                url = url,
                sha256 = o.optString("sha256", ""),
                size = o.optLong("size", 0),
                notes = o.optString("notes", ""),
                force = o.optBoolean("force", false)
            )
        }
    }

    /** 手动检查且已是最新时，把 update.json 里的本版说明展示出来，而不是一句 toast 带过。 */
    private fun showUpToDateDialog(ctx: Activity, info: UpdateInfo) {
        val message = buildString {
            append("当前版本 ").append(BuildConfig.VERSION_NAME)
            if (info.name.isNotBlank() && info.name != BuildConfig.VERSION_NAME) {
                append("（云端最新 ").append(info.name).append("）")
            } else {
                append("，已是最新。")
            }
            append("\n\n")
            append(info.notes.ifBlank { "这一版没有单独的更新说明。" })
        }
        AlertDialog.Builder(ctx)
            .setTitle("版本 ${BuildConfig.VERSION_NAME}")
            .setMessage(message)
            .setPositiveButton("知道了", null)
            .show()
    }

    private fun showUpdateDialog(ctx: Activity, info: UpdateInfo, prefs: android.content.SharedPreferences) {
        val message = buildString {
            append("当前版本 ").append(BuildConfig.VERSION_NAME).append("  →  新版本 ").append(info.name)
            append("\n\n")
            append(info.notes.ifBlank { "包含若干修复与改进。" })
            if (info.size > 0) append("\n\n安装包 ").append("%.1f MB".format(info.size / 1048576.0))
        }
        val builder = AlertDialog.Builder(ctx)
            .setTitle(if (info.force) "需要更新后才能继续" else "发现新版本")
            .setMessage(message)
            .setPositiveButton("立即更新") { _, _ -> download(ctx, info, prefs) }
            .setCancelable(!info.force)
        if (!info.force) {
            builder.setNegativeButton("稍后") { _, _ ->
                prefs.edit().putInt(KEY_SKIP_CODE, info.code.toInt()).putLong(KEY_SKIP_AT, System.currentTimeMillis()).apply()
            }
        }
        builder.show()
    }

    private fun download(ctx: Activity, info: UpdateInfo, prefs: android.content.SharedPreferences) {
        val dir = File(ctx.cacheDir, "updates").apply { mkdirs() }
        val target = File(dir, "ei-${info.code}.apk")
        val tmp = File(dir, "ei-${info.code}.apk.part")
        val displayName = "EntryInfinity-${info.name}.apk"
        runCatching { tmp.delete() }

        val box = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(ctx, 24), dp(ctx, 20), dp(ctx, 24), dp(ctx, 8))
        }
        val bar = ProgressBar(ctx, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 1000
            progress = 0
        }
        val label = TextView(ctx).apply {
            textSize = 13f
            setTextColor(Color.parseColor("#6B7280"))
            setPadding(0, dp(ctx, 8), 0, 0)
            text = "0%"
        }
        val saveHint = TextView(ctx).apply {
            textSize = 12f
            setTextColor(Color.parseColor("#6B7280"))
            setPadding(0, dp(ctx, 6), 0, 0)
            text = "安装包会保存到 下载/EntryInfinity/$displayName；安装失败可直接重装，不用重新下载。"
        }
        box.addView(bar, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(ctx, 6)))
        box.addView(label)
        box.addView(saveHint)

        var call: okhttp3.Call? = null
        var finished = false
        var canceled = false
        val dialog = AlertDialog.Builder(ctx)
            .setTitle("正在下载 ${info.name}")
            .setView(box)
            .setNegativeButton("取消", null)
            .setCancelable(true)
            .create()
        dialog.setOnDismissListener {
            if (!finished) {
                canceled = true
                call?.cancel()
            }
        }
        dialog.show()

        thread(name = "ei-update-download") {
            var ok = false
            var err = "下载失败"
            var reused = false
            try {
                if (tryReuseLocalPackage(ctx, info, target, displayName)) {
                    reused = true
                    ok = true
                } else {
                    val req = Request.Builder().url(info.url).build()
                    val c = client.newCall(req)
                    call = c
                    c.execute().use { resp ->
                        if (!resp.isSuccessful) throw IllegalStateException("HTTP ${resp.code}")
                        val total = if (info.size > 0) info.size else (resp.body?.contentLength() ?: 0L)
                        val digest = MessageDigest.getInstance("SHA-256")
                        resp.body?.byteStream()?.use { input ->
                            tmp.outputStream().use { out ->
                                val buf = ByteArray(64 * 1024)
                                var read = 0L
                                var lastUi = 0L
                                while (true) {
                                    val n = input.read(buf)
                                    if (n <= 0) break
                                    out.write(buf, 0, n)
                                    digest.update(buf, 0, n)
                                    read += n
                                    val pct = if (total > 0) (read * 1000 / total).toInt().coerceIn(0, 1000) else 0
                                    val now = System.currentTimeMillis()
                                    if (now - lastUi > 150 || pct >= 1000) {
                                        lastUi = now
                                        ctx.runOnUiThread {
                                            if (!finished) {
                                                bar.progress = pct
                                                label.text = "${pct / 10}%  ${"%.1f".format(read / 1048576.0)} / ${"%.1f".format(total / 1048576.0)} MB"
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        if (total > 0 && tmp.length() != total) throw IllegalStateException("长度不符 ${tmp.length()}/$total")
                        val got = digest.digest().joinToString("") { "%02x".format(it) }
                        if (info.sha256.isNotBlank() && !got.equals(info.sha256, ignoreCase = true)) {
                            throw IllegalStateException("SHA-256 校验失败")
                        }
                    }
                    if (target.exists()) target.delete()
                    if (!tmp.renameTo(target)) throw IllegalStateException("落盘失败")
                    ok = true
                }
            } catch (t: Throwable) {
                err = t.message ?: t.javaClass.simpleName
                runCatching { tmp.delete() }
            } finally {
                val savedTo = if (ok && !reused) exportToDownloads(ctx, target, displayName) else null
                finished = true
                ctx.runOnUiThread {
                    runCatching { dialog.dismiss() }
                    if (canceled || (!ok && err == "Canceled")) {
                        return@runOnUiThread
                    }
                    if (ok) {
                        prefs.edit().remove(KEY_SKIP_CODE).remove(KEY_SKIP_AT).apply()
                        if (reused) {
                            toast(ctx, "已使用本地保存的安装包，无需重新下载")
                        } else if (savedTo != null) {
                            toast(ctx, "安装包已保存到 $savedTo")
                        } else {
                            toast(ctx, "安装包已下载到应用缓存，但写入下载目录失败")
                        }
                        installOrRequestPermission(ctx, target)
                    } else {
                        toast(ctx, "更新失败：$err")
                    }
                }
            }
        }
    }

    /** 优先复用缓存或“下载/EntryInfinity”里已保存的同版本安装包，避免安装失败后重下。 */
    private fun tryReuseLocalPackage(ctx: Context, info: UpdateInfo, target: File, displayName: String): Boolean {
        if (target.exists() && target.length() == info.size && digestMatches(target, info.sha256)) return true
        val restored = restoreFromDownloads(ctx, displayName, target)
        return restored != null && restored.length() == info.size && digestMatches(restored, info.sha256)
    }

    private fun digestMatches(file: File, expect: String): Boolean {
        if (expect.isBlank()) return true
        val md = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buf = ByteArray(64 * 1024)
            while (true) {
                val n = input.read(buf)
                if (n <= 0) break
                md.update(buf, 0, n)
            }
        }
        val got = md.digest().joinToString("") { "%02x".format(it) }
        return got.equals(expect, ignoreCase = true)
    }

    /** 从公共下载目录取回同版本安装包，成功返回可安装的缓存文件。 */
    private fun restoreFromDownloads(ctx: Context, displayName: String, target: File): File? {
        return runCatching {
            target.parentFile?.mkdirs()
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val resolver = ctx.contentResolver
                val projection = arrayOf(MediaStore.Downloads._ID)
                val cursor = resolver.query(
                    MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                    projection,
                    "${MediaStore.Downloads.DISPLAY_NAME} = ?",
                    arrayOf(displayName),
                    "${MediaStore.Downloads.DATE_ADDED} DESC"
                ) ?: return null
                cursor.use {
                    if (!it.moveToFirst()) return null
                    val id = it.getLong(0)
                    val uri = android.content.ContentUris.withAppendedId(MediaStore.Downloads.EXTERNAL_CONTENT_URI, id)
                    resolver.openInputStream(uri)?.use { input ->
                        target.outputStream().use { out -> input.copyTo(out) }
                    } ?: return null
                }
            } else {
                @Suppress("DEPRECATION")
                val dir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "EntryInfinity")
                val src = File(dir, displayName)
                if (!src.exists()) return null
                src.inputStream().use { input -> target.outputStream().use { out -> input.copyTo(out) } }
            }
            if (target.exists() && target.length() > 0) target else null
        }.getOrNull()
    }

    /** 把安装包复制到公共“下载/EntryInfinity”，文件管理器可直接看到，卸载前一直保留。 */
    private fun exportToDownloads(ctx: Context, source: File, displayName: String): String? {
        return runCatching {
            if (!source.exists() || source.length() <= 0) return null
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val resolver = ctx.contentResolver
                val collection = MediaStore.Downloads.EXTERNAL_CONTENT_URI
                // 同名旧包先清理，避免每次更新堆出 “(1) (2)”
                runCatching {
                    resolver.query(
                        collection,
                        arrayOf(MediaStore.Downloads._ID),
                        "${MediaStore.Downloads.DISPLAY_NAME} = ?",
                        arrayOf(displayName),
                        null
                    )?.use { c ->
                        while (c.moveToNext()) {
                            resolver.delete(android.content.ContentUris.withAppendedId(collection, c.getLong(0)), null, null)
                        }
                    }
                }
                val values = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, displayName)
                    put(MediaStore.Downloads.MIME_TYPE, "application/vnd.android.package-archive")
                    put(MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/EntryInfinity")
                    put(MediaStore.Downloads.IS_PENDING, 1)
                }
                val uri = resolver.insert(collection, values) ?: return null
                try {
                    resolver.openOutputStream(uri)?.use { out ->
                        source.inputStream().use { input -> input.copyTo(out) }
                    } ?: throw IllegalStateException("无法写入下载目录")
                    resolver.update(uri, ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }, null, null)
                } catch (t: Throwable) {
                    runCatching { resolver.delete(uri, null, null) }
                    throw t
                }
                "下载/EntryInfinity/$displayName"
            } else {
                @Suppress("DEPRECATION")
                val dir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "EntryInfinity").apply { mkdirs() }
                val dest = File(dir, displayName)
                source.inputStream().use { input -> dest.outputStream().use { out -> input.copyTo(out) } }
                dest.absolutePath
            }
        }.getOrNull()
    }

    private fun installOrRequestPermission(ctx: Activity, apk: File) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !ctx.packageManager.canRequestPackageInstalls()) {
            pendingInstall = apk
            toast(ctx, "请允许 Entry Infinity 安装应用，返回后会自动继续")
            val intent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${ctx.packageName}"))
            if (runCatching { ctx.startActivity(intent) }.isFailure) {
                runCatching { ctx.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES)) }
            }
            return
        }
        install(ctx, apk)
    }

    private fun install(ctx: Activity, apk: File) {
        runCatching {
            val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.fileprovider", apk)
            val intent = Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            ctx.startActivity(intent)
        }.onFailure { toast(ctx, "无法启动安装器：${it.message}") }
    }

    private fun dp(ctx: Context, v: Int) = (v * ctx.resources.displayMetrics.density + 0.5f).toInt()

    private fun toast(ctx: Context, msg: String) {
        runCatching { Toast.makeText(ctx, msg, Toast.LENGTH_LONG).show() }
    }
}
