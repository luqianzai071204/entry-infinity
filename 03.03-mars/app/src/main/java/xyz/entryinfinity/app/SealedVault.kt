package xyz.entryinfinity.app

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.io.File
import java.net.URLEncoder
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec

/**
 * 封存内容（L2/L3）的端侧钥匙箱。
 *
 * 边界：
 * - 云端只有 qq-sealed.sqlite 里的 AES-256-GCM 密文，和没有正文的存在位图。
 * - 解密的唯一入口在这里，DEK 平时以「被 Android Keystore 里的硬件密钥包装过」的形式落盘，
 *   只在解密的一瞬间进内存，用完立刻抹掉。
 * - 解出来的正文只回给 UI，绝不写文件、不进索引、不进同步队列。
 *
 * 密钥包（PC 侧 make_edge_key.py 生成）用激活码 PBKDF2-SHA256 封装，
 * 手机只需要系统自带的 PBKDF2 + AES/GCM，不依赖任何第三方密码库。
 */
internal object SealedVault {

    private const val PREFS = "ei_sealed"
    private const val ALIAS = "ei_sealed_kek_v1"
    private const val PREF_IV = "dek_iv"
    private const val PREF_CT = "dek_ct"
    private const val PREF_KID = "kid"
    private const val PREF_AT = "imported_at"

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun isReady(ctx: Context): Boolean {
        val p = prefs(ctx)
        return p.getString(PREF_IV, null) != null && p.getString(PREF_CT, null) != null
    }

    fun kid(ctx: Context): String = prefs(ctx).getString(PREF_KID, "").orEmpty()

    fun importedAt(ctx: Context): String = prefs(ctx).getString(PREF_AT, "").orEmpty()

    /** 用激活码解开端侧密钥包，把 DEK 重新用 Keystore 密钥包装后落盘。 */
    fun import(ctx: Context, packageJson: String, code: String) {
        if (packageJson.isBlank()) throw SealedException("密钥包为空")
        // 只保留 A-Z0-9：清掉半角/全角连字符、空格、零宽字符等输入法可能塞进来的杂质
        val norm = normalizeCode(code)
        if (norm.length < 8) throw SealedException("激活码太短")

        val doc = runCatching { JSONObject(packageJson) }.getOrNull()
            ?: throw SealedException("密钥包不是合法 JSON")
        if (doc.optInt("v", 0) != 1) throw SealedException("密钥包版本不支持")
        val kdf = doc.optJSONObject("kdf") ?: throw SealedException("密钥包缺少 kdf")
        if (kdf.optString("name") != "pbkdf2-sha256") throw SealedException("不支持的 KDF")
        val iter = kdf.optInt("iter", 0)
        if (iter < 50_000) throw SealedException("KDF 强度不足")
        val salt = b64d(kdf.optString("salt"))
        val nonce = b64d(doc.optString("nonce"))
        val wrapped = b64d(doc.optString("wrapped_dek"))
        val aad = doc.optString("aad", "ei-edge-key").toByteArray(Charsets.UTF_8)
        val kid = doc.optString("kid")

        val kek = derive(norm, salt, iter)
        val dek = try {
            val c = Cipher.getInstance("AES/GCM/NoPadding")
            c.init(Cipher.DECRYPT_MODE, SecretKeySpec(kek, "AES"), GCMParameterSpec(128, nonce))
            c.updateAAD(aad)
            c.doFinal(wrapped)
        } catch (e: Exception) {
            throw SealedException("激活码不对，密钥包解不开")
        } finally {
            kek.fill(0)
        }
        if (dek.size != 32) throw SealedException("密钥长度异常")

        try {
            wrapAndStore(ctx, dek, kid)
        } finally {
            dek.fill(0)
        }
    }

    fun wipe(ctx: Context) {
        runCatching { keyStore().deleteEntry(ALIAS) }
        prefs(ctx).edit().clear().apply()
    }

    /** 激活码归一化：全角→半角、去分隔符、只留 A-Z0-9。 */
    fun normalizeCode(code: String): String {
        val sb = StringBuilder()
        for (ch in code) {
            val c = when (ch) {
                in '\uFF01'..'\uFF5E' -> (ch.code - 0xFEE0).toChar() // 全角 ASCII → 半角
                '\u3000' -> ' '
                else -> ch
            }
            if (c in '0'..'9' || c in 'a'..'z' || c in 'A'..'Z') sb.append(c.uppercaseChar())
        }
        return sb.toString()
    }

    /** 端侧密钥包放在「应用私有外部目录」的候选文件名，按顺序找第一个存在的。 */
    private fun keyFileCandidates(ctx: Context): List<File> {
        val c = ArrayList<File>()
        ctx.getExternalFilesDir(null)?.let {
            c.add(File(it, "ei-edge-key.json"))
            c.add(File(it, "edge-key.json"))
        }
        c.add(File(ctx.filesDir, "ei-edge-key.json"))
        return c
    }

    /** 从本地文件读密钥包（免去在手机上粘贴 240+ 字符）。找不到返回 null。 */
    fun readPackageFile(ctx: Context): String? {
        for (f in keyFileCandidates(ctx)) {
            if (f.isFile && f.length() in 1..65536) {
                runCatching { return f.readText(Charsets.UTF_8) }
            }
        }
        return null
    }

    /** 存在位图：问某段对话/某天有没有封存内容（不含正文）。 */
    fun presence(ctx: Context, conv: String, level: String = "", limit: Int = 40): JSONObject {
        val q = StringBuilder("/api/pdlm/sealed/presence?limit=").append(limit.coerceIn(1, 200))
        if (conv.isNotBlank()) q.append("&conv=").append(URLEncoder.encode(conv, "UTF-8"))
        if (level.isNotBlank()) q.append("&level=").append(URLEncoder.encode(level, "UTF-8"))
        return CloudBridge.get(ctx, q.toString())
    }

    /** 拉一片密文并在本地解开。返回值仅供界面显示，调用方不得持久化。 */
    fun unlock(ctx: Context, chunkId: String): String {
        if (chunkId.isBlank()) throw SealedException("缺少 chunk_id")
        val dek = unwrap(ctx)
        try {
            val obj = CloudBridge.get(ctx, "/api/pdlm/sealed/" + URLEncoder.encode(chunkId, "UTF-8"))
            if (!obj.optBoolean("ok", false)) throw SealedException(obj.optString("error", "拉取失败"))
            val kid = obj.optString("kid")
            if (kid.isNotBlank() && kid != kid(ctx)) throw SealedException("云端密文用了另一把密钥（$kid）")
            val nonce = b64d(obj.optString("nonce"))
            val ct = b64d(obj.optString("ct"))
            val aad = obj.optString("aad", chunkId).toByteArray(Charsets.UTF_8)
            val c = Cipher.getInstance("AES/GCM/NoPadding")
            c.init(Cipher.DECRYPT_MODE, SecretKeySpec(dek, "AES"), GCMParameterSpec(128, nonce))
            c.updateAAD(aad)
            val pt = c.doFinal(ct)
            return String(pt, Charsets.UTF_8)
        } catch (e: SealedException) {
            throw e
        } catch (e: Exception) {
            throw SealedException("解密失败：${e.message ?: "密文损坏"}")
        } finally {
            dek.fill(0)
        }
    }

    // ---------- 内部 ----------

    private fun derive(code: String, salt: ByteArray, iter: Int): ByteArray {
        val spec = PBEKeySpec(code.toCharArray(), salt, iter, 256)
        return try {
            SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).encoded
        } finally {
            spec.clearPassword()
        }
    }

    private fun wrapAndStore(ctx: Context, dek: ByteArray, kid: String) {
        val key = keystoreKey()
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, key)
        val iv = c.iv
        val ct = c.doFinal(dek)
        prefs(ctx).edit()
            .putString(PREF_IV, b64e(iv))
            .putString(PREF_CT, b64e(ct))
            .putString(PREF_KID, kid)
            .putString(PREF_AT, System.currentTimeMillis().toString())
            .apply()
    }

    private fun unwrap(ctx: Context): ByteArray {
        val p = prefs(ctx)
        val iv = p.getString(PREF_IV, null) ?: throw SealedException("还没有导入密钥包")
        val ct = p.getString(PREF_CT, null) ?: throw SealedException("还没有导入密钥包")
        return try {
            val c = Cipher.getInstance("AES/GCM/NoPadding")
            c.init(Cipher.DECRYPT_MODE, keystoreKey(), GCMParameterSpec(128, b64d(iv)))
            c.doFinal(b64d(ct))
        } catch (e: Exception) {
            throw SealedException("Keystore 里的密钥不可用（换机或清过数据？），请重新导入密钥包")
        }
    }

    private fun keyStore(): KeyStore =
        KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    private fun keystoreKey(): SecretKey {
        val ks = keyStore()
        (ks.getEntry(ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setUserAuthenticationRequired(false)
                .build()
        )
        return gen.generateKey()
    }

    private fun b64e(b: ByteArray): String = Base64.encodeToString(b, Base64.NO_WRAP)
    private fun b64d(s: String): ByteArray = Base64.decode(s, Base64.NO_WRAP)
}

internal class SealedException(override val message: String) : Exception(message)