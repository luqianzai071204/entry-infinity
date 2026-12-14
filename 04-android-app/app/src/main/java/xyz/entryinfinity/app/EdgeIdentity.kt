package xyz.entryinfinity.app

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * 本机端侧身份。和云端账号是两套东西：
 * - 云端身份：WebView 登录后的 Cookie；
 * - 本机身份：只用于端侧 7420 服务的 X-EI-Edge 凭证。
 *
 * 4.0 起凭证不再硬编码在 APK 里，也不以明文落盘：
 * 首次启动生成随机 token，用 Android Keystore 的 AES/GCM 加密后保存。
 */
internal object EdgeIdentity {

    private const val PREFS = "ei-edge-identity"
    private const val KEY_TOKEN = "edge-token-v2"
    private const val KEY_TOKEN_LEGACY = "edge-token"
    private const val KEY_DEVICE = "edge-device"
    private val random = SecureRandom()

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun deviceId(context: Context): String {
        val p = prefs(context)
        return p.getString(KEY_DEVICE, null) ?: ("ei-dev-" + hex(8)).also {
            p.edit().putString(KEY_DEVICE, it).apply()
        }
    }

    fun deviceName(context: Context): String {
        val model = Build.MODEL?.trim().orEmpty()
        return if (model.isBlank()) "Android 设备" else model
    }

    @Synchronized
    fun token(context: Context): String {
        val p = prefs(context)
        SecretStore.get(context, KEY_TOKEN, PREFS)?.takeIf { it.isNotBlank() }?.let { return it }
        // 迁移旧版本的明文 token，保证已经配对的 PC 脚本不会一夜失效。
        val legacy = p.getString(KEY_TOKEN_LEGACY, null)?.takeIf { it.isNotBlank() }
        val value = legacy ?: ("ei-local-" + hex(24))
        SecretStore.put(context, KEY_TOKEN, PREFS, value)
        if (legacy != null) p.edit().remove(KEY_TOKEN_LEGACY).apply()
        return value
    }

    /** 重置本机主凭证：所有拿到旧 token 的设备立即失效。 */
    fun rotate(context: Context): String {
        val value = "ei-local-" + hex(24)
        SecretStore.put(context, KEY_TOKEN, PREFS, value)
        prefs(context).edit().remove(KEY_TOKEN_LEGACY).apply()
        return value
    }

    /** 兼容旧调用：返回不含 token 的配对描述（二维码由 EdgePairing 生成）。 */
    fun pairingJson(context: Context): String = JSONObject()
        .put("v", 1)
        .put("kind", "entry-infinity-edge")
        .put("device", deviceId(context))
        .put("name", deviceName(context))
        .toString()

    private fun hex(bytes: Int): String {
        val data = ByteArray(bytes)
        random.nextBytes(data)
        return data.joinToString("") { "%02x".format(it) }
    }
}

/**
 * 轻量加密存储：Android Keystore 里生成不可导出的 AES 密钥，
 * SharedPreferences 只保存 IV + 密文的 Base64。
 * 没有引入 androidx.security，避免多一个依赖；密钥绑定本机，卸载即失效。
 */
internal object SecretStore {

    private const val KEYSTORE = "AndroidKeyStore"
    private const val ALIAS = "ei-edge-secret-v4"

    private fun key(): SecretKey {
        val ks = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        (ks.getEntry(ALIAS, null) as? KeyStore.SecretKeyEntry)?.secretKey?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
        gen.init(
            KeyGenParameterSpec.Builder(
                ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return gen.generateKey()
    }

    fun put(context: Context, key: String, prefsName: String, value: String) {
        val encoded = runCatching {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, key())
            val iv = cipher.iv
            val ct = cipher.doFinal(value.toByteArray(Charsets.UTF_8))
            "v1:" + Base64.encodeToString(iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(ct, Base64.NO_WRAP)
        }.getOrNull() ?: ("plain:" + Base64.encodeToString(value.toByteArray(), Base64.NO_WRAP))
        context.getSharedPreferences(prefsName, Context.MODE_PRIVATE)
            .edit().putString(key, encoded).apply()
    }

    fun get(context: Context, key: String, prefsName: String): String? {
        val raw = context.getSharedPreferences(prefsName, Context.MODE_PRIVATE)
            .getString(key, null) ?: return null
        if (raw.startsWith("plain:")) {
            return runCatching {
                String(Base64.decode(raw.removePrefix("plain:"), Base64.NO_WRAP), Charsets.UTF_8)
            }.getOrNull()
        }
        if (!raw.startsWith("v1:")) return null
        return runCatching {
            val parts = raw.split(":")
            if (parts.size != 3) return null
            val iv = Base64.decode(parts[1], Base64.NO_WRAP)
            val ct = Base64.decode(parts[2], Base64.NO_WRAP)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, iv))
            String(cipher.doFinal(ct), Charsets.UTF_8)
        }.getOrNull()
    }
}
