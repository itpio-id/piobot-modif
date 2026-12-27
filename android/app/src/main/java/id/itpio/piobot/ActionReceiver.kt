package id.itpio.piobot

import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.RemoteInput
import org.json.JSONObject
import kotlin.concurrent.thread

/**
 * Tombol di notifikasi: Balas (keluhan), Setujui (draf agen, menyebut versi), Kirim draf dan Tulis sendiri (kelas).
 * Wajib HP terbuka kuncinya. Android 12+ memaksanya lewat setAuthenticationRequired; di Android lama dicek di sini.
 * Server tetap memeriksa hak dan menolak tombol yang lebih dari 7 hari (notificationId).
 */
class ActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val ref = intent.getStringExtra(EXTRA_REF) ?: return
        val notificationId = intent.getStringExtra(EXTRA_NOTIFICATION).orEmpty()
        val shownId = intent.getIntExtra(EXTRA_SHOWN, 0)
        val keyguard = context.getSystemService(KeyguardManager::class.java)
        if (keyguard.isDeviceLocked) {
            Notifications.result(context, shownId, "Buka kunci HP dulu", "Tindakan dari notifikasi hanya bisa dilakukan saat HP tidak terkunci.")
            return
        }
        val body = JSONObject().put("id", ref)
        if (notificationId.isNotBlank()) body.put("notificationId", notificationId)
        val path: String
        val done: String
        when (intent.action) {
            ACTION_REPLY -> {
                val text = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(Notifications.KEY_REPLY)?.toString()?.trim().orEmpty()
                if (text.isBlank()) return
                body.put("action", "balas").put("message", text.take(2000))
                path = "complaints"
                done = "Balasan terkirim ke pelanggan."
            }
            ACTION_KELAS_DRAF, ACTION_KELAS_JAWAB -> {
                val text = (if (intent.action == ACTION_KELAS_DRAF) intent.getStringExtra(EXTRA_TEXT)
                    else RemoteInput.getResultsFromIntent(intent)?.getCharSequence(Notifications.KEY_REPLY)?.toString())?.trim().orEmpty()
                if (text.isBlank()) return
                body.put("action", "jawab").put("jawaban", text.take(4000))
                path = "kelas"
                done = "Jawaban terkirim ke member."
            }
            ACTION_APPROVE -> {
                val version = intent.getStringExtra(EXTRA_VERSION)?.toIntOrNull() ?: return
                body.put("action", "approve").put("version", version)
                path = "tickets"
                done = "Versi $version di-ACC."
            }
            else -> return
        }
        val pending = goAsync()
        thread {
            try {
                val result = Api(context).postBlocking(path, body)
                NotificationManagerCompat.from(context).cancel(shownId)
                Notifications.result(context, shownId, "PioBot", result.optString("message").ifBlank { done })
            } catch (e: ApiException) {
                Notifications.result(context, shownId, "Belum berhasil", e.message ?: "Coba lagi dari aplikasi.")
            } finally {
                pending.finish()
            }
        }
    }

    companion object {
        const val ACTION_REPLY = "id.itpio.piobot.REPLY"
        const val ACTION_APPROVE = "id.itpio.piobot.APPROVE"
        const val ACTION_KELAS_DRAF = "id.itpio.piobot.KELAS_DRAF"
        const val ACTION_KELAS_JAWAB = "id.itpio.piobot.KELAS_JAWAB"
        const val EXTRA_TEXT = "text"
        private const val EXTRA_REF = "ref"
        private const val EXTRA_VERSION = "version"
        private const val EXTRA_NOTIFICATION = "notification"
        private const val EXTRA_SHOWN = "shown"

        fun intent(context: Context, action: String, ref: String, version: String, notificationId: String, shownId: Int) =
            Intent(context, ActionReceiver::class.java)
                .setAction(action)
                .putExtra(EXTRA_REF, ref)
                .putExtra(EXTRA_VERSION, version)
                .putExtra(EXTRA_NOTIFICATION, notificationId)
                .putExtra(EXTRA_SHOWN, shownId)
    }
}
