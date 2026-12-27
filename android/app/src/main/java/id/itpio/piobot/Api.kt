package id.itpio.piobot

import android.content.Context
import android.os.Build
import android.provider.Settings
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.security.MessageDigest

class ApiException(val status: Int, message: String, val code: String? = null) : Exception(message)

/**
 * Satu-satunya jalur ke server: API PioAssist /api/app/... (HTTPS). Token gateway Hermes dan kunci server
 * tidak pernah ada di HP; HP hanya memegang token sesinya sendiri.
 */
class Api(private val context: Context) {
    private val store = SecureStore(context)

    fun signedIn() = store.token != null

    private fun request(method: String, path: String, body: JSONObject? = null, auth: Boolean = true, readTimeoutMs: Int = 30_000): JSONObject {
        val connection = URL(BuildConfig.API_BASE + "/api/app/" + path).openConnection() as HttpURLConnection
        try {
            connection.requestMethod = method
            connection.connectTimeout = 15_000
            connection.readTimeout = readTimeoutMs
            connection.setRequestProperty("Accept", "application/json")
            connection.setRequestProperty("User-Agent", "PioBot-Android/" + BuildConfig.VERSION_NAME)
            if (auth) store.token?.let { connection.setRequestProperty("Authorization", "Bearer $it") }
            if (body != null) {
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
                connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
            val json = try { JSONObject(text.ifBlank { "{}" }) } catch (e: Exception) { JSONObject() }
            if (status !in 200..299) {
                val code = json.optString("code").ifBlank { null }
                if (status == 401 && code == "signed_out" && auth) {
                    store.signOut()
                    signedOut.tryEmit(json.optString("error", "Sesi berakhir. Masuk lagi."))
                }
                throw ApiException(status, json.optString("error", "Server menjawab $status."), code)
            }
            return json
        } catch (e: ApiException) {
            throw e
        } catch (e: Exception) {
            throw ApiException(0, "Tidak tersambung ke server PioBot. Periksa internet.")
        } finally {
            connection.disconnect()
        }
    }

    suspend fun get(path: String) = withContext(Dispatchers.IO) { request("GET", path) }
    suspend fun post(path: String, body: JSONObject) = withContext(Dispatchers.IO) { request("POST", path, body) }

    // Dipanggil dari layanan notifikasi (sudah di thread latar).
    fun postBlocking(path: String, body: JSONObject) = request("POST", path, body)

    private fun deviceInfo() = JSONObject()
        .put("name", (Build.MANUFACTURER.replaceFirstChar { it.uppercase() } + " " + Build.MODEL).take(60))
        .put("appVersion", BuildConfig.VERSION_NAME)
        .put("fcmToken", store.pendingFcmToken ?: JSONObject.NULL)
        .put("installId", installId(context) ?: JSONObject.NULL)

    suspend fun config() = withContext(Dispatchers.IO) { request("GET", "config", auth = false) }

    suspend fun loginGoogle(idToken: String) = withContext(Dispatchers.IO) {
        saveSession(request("POST", "login-google", JSONObject().put("idToken", idToken).put("device", deviceInfo()), auth = false))
    }

    /** Owner, cadangan login Google: email Owner + sandi aplikasi yang dibuat di PioAssist web. */
    suspend fun loginEmail(email: String, password: String) = withContext(Dispatchers.IO) {
        saveSession(request("POST", "login-email", JSONObject().put("email", email).put("password", password).put("device", deviceInfo()), auth = false))
    }

    suspend fun loginChecker(username: String, password: String) = withContext(Dispatchers.IO) {
        saveSession(request("POST", "login", JSONObject().put("username", username).put("password", password).put("device", deviceInfo()), auth = false))
    }

    private fun saveSession(json: JSONObject): JSONObject {
        store.token = json.getString("token")
        store.role = json.optString("role")
        store.displayName = json.optString("name")
        return json
    }

    suspend fun logout() {
        try { post("logout", JSONObject()) } catch (_: Exception) { }
        store.signOut()
    }

    suspend fun complaints(status: String, priority: String?): JSONArray {
        val query = "?status=" + enc(status) + (priority?.let { "&priority=" + enc(it) } ?: "")
        return get("complaints$query").optJSONArray("complaints") ?: JSONArray()
    }

    suspend fun tickets(status: String?): JSONObject = get("tickets" + (status?.let { "?status=" + enc(it) } ?: ""))

    /** Tab Kelas: pertanyaan member itpio.id. status: perlu, piolearn, selesai, usulan (Owner). */
    suspend fun kelas(status: String, id: String? = null): JSONObject = get("kelas?status=" + enc(status) + (id?.let { "&id=" + enc(it) } ?: ""))

    /** Minta PioLearn menulis draf. Model bisa butuh hingga ±1 menit. */
    suspend fun kelasDraf(id: String): String = withContext(Dispatchers.IO) {
        request("POST", "kelas", JSONObject().put("action", "draf").put("id", id), readTimeoutMs = 90_000).getString("draf")
    }

    /** Chat dengan PioBot: otak yang sama dengan chat PioAssist web. Model bisa butuh hingga ±1 menit. */
    suspend fun chat(messages: JSONArray, high: Boolean): JSONObject = withContext(Dispatchers.IO) {
        request("POST", "chat", JSONObject().put("messages", messages).put("effort", if (high) "high" else "normal"), readTimeoutMs = 90_000)
    }

    /** Menu Akun (Owner): status Google Kalender/Drive dan ClickUp; hubungkan atau putus Google. */
    suspend fun integrations(): JSONObject = get("integrations")
    suspend fun connectGoogleUrl(): String = post("integrations", JSONObject().put("action", "connect-google")).getString("url")
    suspend fun disconnectGoogle(): JSONObject = post("integrations", JSONObject().put("action", "disconnect-google"))

    private fun enc(value: String) = URLEncoder.encode(value, "UTF-8")

    companion object {
        /**
         * Penanda HP untuk server: hash SHA-256 ANDROID_ID (ANDROID_ID-nya sendiri tidak dikirim). Tetap sama walau
         * aplikasi dipasang ulang atau akun berganti, jadi server bisa mencabut sesi lama HP yang sama.
         */
        fun installId(context: Context): String? = try {
            val raw = Settings.Secure.getString(context.contentResolver, Settings.Secure.ANDROID_ID)
            if (raw.isNullOrBlank()) null
            else MessageDigest.getInstance("SHA-256").digest(("piobot:" + raw).toByteArray()).joinToString("") { "%02x".format(it) }
        } catch (_: Exception) { null }

        /** Server mencabut sesi (HP dicabut dari web, sandi diganti, atau kedaluwarsa). */
        val signedOut = MutableSharedFlow<String>(extraBufferCapacity = 1)
        val signedOutEvents = signedOut.asSharedFlow()
    }
}
