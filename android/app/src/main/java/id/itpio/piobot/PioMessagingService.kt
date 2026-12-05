package id.itpio.piobot

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import org.json.JSONObject

/**
 * Menerima kabar FCM (pesan data). Langsung mengirim tanda "notif diterima" ke server, supaya Urgent/Hard
 * tidak dikirim ulang; lalu menampilkan notifikasi di saluran yang sesuai.
 * Aplikasi sedang terbuka + kabar bukan Urgent/Hard → cukup tampil di dalam aplikasi.
 */
class PioMessagingService : FirebaseMessagingService() {
    override fun onMessageReceived(message: RemoteMessage) {
        val data = message.data
        val api = Api(applicationContext)
        if (!api.signedIn()) return
        data["id"]?.takeIf { it.isNotBlank() }?.let { id ->
            try {
                api.postBlocking("receipt", JSONObject().put("id", id))
            } catch (_: Exception) {
                // Tanpa tanda terima server mengirim ulang 10 menit lagi (hanya Urgent/Hard).
            }
        }
        val priority = data["priority"].orEmpty()
        val loud = priority == "urgent" || priority == "hard"
        if (!loud && PioApp.inForeground) {
            PioApp.inAppNotices.tryEmit((data["title"] ?: "PioBot") + ": " + data["body"].orEmpty().lineSequence().firstOrNull().orEmpty())
            PioApp.refresh.tryEmit(Unit)
            return
        }
        Notifications.show(applicationContext, data)
        PioApp.refresh.tryEmit(Unit)
    }

    override fun onNewToken(token: String) {
        val store = SecureStore(applicationContext)
        store.pendingFcmToken = token
        if (store.token == null) return
        try {
            Api(applicationContext).postBlocking("fcm", JSONObject().put("fcmToken", token).put("appVersion", BuildConfig.VERSION_NAME).put("installId", Api.installId(applicationContext) ?: JSONObject.NULL))
        } catch (_: Exception) {
            // Dicoba lagi oleh HeartbeatWorker.
        }
    }
}
