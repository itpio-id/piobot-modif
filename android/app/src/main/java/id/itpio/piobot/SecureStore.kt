package id.itpio.piobot

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Token sesi HP disimpan terenkripsi dengan kunci AES di Android Keystore (kunci tidak bisa dikeluarkan dari HP).
 * Kunci tidak dikunci biometrik supaya notifikasi tetap bisa mengirim tanda terima saat HP terkunci;
 * aplikasi sendiri dikunci dengan sidik jari / kunci layar (MainActivity).
 */
class SecureStore(context: Context) {
    private val prefs = context.getSharedPreferences("piobot_secure", Context.MODE_PRIVATE)
    private val settings = context.getSharedPreferences("piobot_settings", Context.MODE_PRIVATE)

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getEntry(ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return generator.generateKey()
    }

    private fun encrypt(plain: String): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val body = cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
        return Base64.encodeToString(cipher.iv + body, Base64.NO_WRAP)
    }

    private fun decrypt(stored: String): String? = try {
        val bytes = Base64.decode(stored, Base64.NO_WRAP)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes, 0, 12))
        String(cipher.doFinal(bytes, 12, bytes.size - 12), Charsets.UTF_8)
    } catch (e: Exception) {
        null
    }

    var token: String?
        get() = prefs.getString("token", null)?.let { decrypt(it) }
        set(value) {
            prefs.edit().apply { if (value == null) remove("token") else putString("token", encrypt(value)) }.apply()
        }

    var role: String?
        get() = prefs.getString("role", null)
        set(value) = prefs.edit().putString("role", value).apply()

    var displayName: String?
        get() = prefs.getString("name", null)
        set(value) = prefs.edit().putString("name", value).apply()

    fun signOut() {
        prefs.edit().clear().apply()
    }

    // Pengaturan biasa (bukan rahasia).
    // Tema: "system" (ikuti pengaturan HP, bawaan), "light", atau "dark".
    // Pengaturan lama (saklar "Tema terang") dibaca sekali: terang tetap terang, selain itu ikut HP.
    var themeMode: String
        get() = settings.getString("theme", null) ?: if (settings.getBoolean("light", false)) "light" else "system"
        set(value) = settings.edit().putString("theme", value).remove("light").apply()

    var seenReport: String?
        get() = settings.getString("seen_report", null)
        set(value) = settings.edit().putString("seen_report", value).apply()

    var onboarded: Boolean
        get() = settings.getBoolean("onboarded", false)
        set(value) = settings.edit().putBoolean("onboarded", value).apply()

    var pendingFcmToken: String?
        get() = settings.getString("fcm", null)
        set(value) = settings.edit().putString("fcm", value).apply()

    companion object {
        private const val ALIAS = "piobot_session_key"
    }
}
