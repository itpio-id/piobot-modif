package id.itpio.piobot

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.RingtoneManager
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.RemoteInput
import androidx.core.content.ContextCompat

/** Saluran notifikasi terpisah (spec bagian 6). Urgent dan Hard berbunyi; yang lain bisa dibisukan per saluran. */
object Notifications {
    const val CH_URGENT = "urgent"
    const val CH_HARD = "hard"
    const val CH_MEDIUM = "medium"
    const val CH_KELAS = "kelas"
    const val CH_REPORT = "ringkasan_harian"
    const val CH_TASK = "tugas_agen"
    const val CH_INFO = "info_aplikasi"
    const val KEY_REPLY = "balasan"

    val LABEL = mapOf("urgent" to "Urgent", "hard" to "Hard", "medium" to "Medium", "low" to "Low", "task" to "Tugas agen", "owner" to "Butuh putusan Owner")

    fun createChannels(context: Context) {
        val manager = context.getSystemService(NotificationManager::class.java)
        val alarm = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
        val audio = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION).build()
        fun channel(id: String, name: String, importance: Int, description: String, sound: Boolean) =
            NotificationChannel(id, name, importance).apply {
                this.description = description
                lockscreenVisibility = android.app.Notification.VISIBILITY_PRIVATE
                if (sound) {
                    setSound(alarm, audio)
                    enableVibration(true)
                } else {
                    setSound(null, null)
                    enableVibration(false)
                }
            }
        manager.createNotificationChannels(
            listOf(
                channel(CH_URGENT, "Urgent", NotificationManager.IMPORTANCE_HIGH, "Calon pembeli. Hanya Owner.", true),
                channel(CH_HARD, "Hard", NotificationManager.IMPORTANCE_HIGH, "Klaim garansi, rusak, refund, marah, bayar bermasalah.", true),
                channel(CH_MEDIUM, "Medium", NotificationManager.IMPORTANCE_DEFAULT, "Di luar data kebijakan atau PioBot gagal 2 kali.", true),
                channel(CH_TASK, "Tugas agen", NotificationManager.IMPORTANCE_DEFAULT, "Draf agen siap ACC dan putusan Owner.", true),
                channel(CH_KELAS, "Kelas", NotificationManager.IMPORTANCE_HIGH, "Pertanyaan member kelas yang tidak terjawab PioLearn. Pukul 08.00 sampai 21.00; refund dan akses bermasalah kapan saja.", true),
                channel(CH_REPORT, "Ringkasan harian", NotificationManager.IMPORTANCE_MIN, "Laporan harian. Tanpa bunyi; cukup tanda titik di menu Laporan.", false),
                channel(CH_INFO, "Info aplikasi", NotificationManager.IMPORTANCE_LOW, "Hasil tindakan dari notifikasi.", false)
            )
        )
    }

    fun channelFor(priority: String) = when (priority) {
        "urgent" -> CH_URGENT
        "hard" -> CH_HARD
        "medium" -> CH_MEDIUM
        "report" -> CH_REPORT
        else -> CH_TASK
    }

    fun idFor(tag: String) = tag.hashCode() and 0x7fffffff

    fun openIntent(context: Context, kind: String, ref: String): PendingIntent {
        val intent = Intent(context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            .putExtra("open_kind", kind)
            .putExtra("open_ref", ref)
        return PendingIntent.getActivity(context, idFor("open:$kind:$ref"), intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    /** Tampilkan kabar dari FCM. Di layar kunci hanya "Tiket baru — <tingkat>", isi tidak tampil. */
    fun show(context: Context, data: Map<String, String>) {
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return
        val priority = data["priority"] ?: "medium"
        val kind = data["kind"] ?: "complaint"
        val ref = data["ref"] ?: ""
        val tag = data["tag"]?.ifBlank { null } ?: "$kind-$ref"
        val id = idFor(tag)
        val channel = if (kind == "kelas") CH_KELAS else channelFor(priority)
        val label = LABEL[priority] ?: priority
        val summary = data["summary"].orEmpty()
        val text = data["body"].orEmpty() + if (summary.isNotBlank()) (if (kind == "kelas") "\n\nDraf jawaban:\n" else "\n\nRingkasan draf:\n") + summary else ""

        val publicVersion = NotificationCompat.Builder(context, channel)
            .setSmallIcon(R.drawable.ic_stat_piobot)
            .setColor(ContextCompat.getColor(context, R.color.pio_mint))
            .setContentTitle(when (kind) { "ticket" -> "Tugas agen — $label"; "alert" -> "Peringatan sistem PioBot"; "kelas" -> "Pertanyaan kelas"; else -> "Tiket baru — $label" })
            .setContentText("Buka kunci HP untuk melihat.")
            .build()

        val builder = NotificationCompat.Builder(context, channel)
            .setSmallIcon(R.drawable.ic_stat_piobot)
            .setColor(ContextCompat.getColor(context, R.color.pio_mint))
            .setContentTitle(data["title"] ?: "PioBot")
            .setContentText(data["body"].orEmpty())
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(publicVersion)
            .setContentIntent(openIntent(context, kind, ref))
            .setAutoCancel(true)
            .setOnlyAlertOnce(false)
            .setCategory(if (priority == "urgent" || priority == "hard") NotificationCompat.CATEGORY_MESSAGE else NotificationCompat.CATEGORY_REMINDER)
            .setPriority(if (priority == "urgent" || priority == "hard") NotificationCompat.PRIORITY_HIGH else NotificationCompat.PRIORITY_DEFAULT)

        val notificationId = data["id"].orEmpty()
        if (kind == "complaint" && ref.isNotBlank()) {
            // Balas langsung dari notifikasi. Wajib HP terbuka kuncinya (setAuthenticationRequired + cek di ActionReceiver).
            val remote = RemoteInput.Builder(KEY_REPLY).setLabel("Tulis balasan untuk pelanggan").build()
            val reply = ActionReceiver.intent(context, ActionReceiver.ACTION_REPLY, ref, "", notificationId, id)
            val pending = PendingIntent.getBroadcast(context, id, reply, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE)
            builder.addAction(
                NotificationCompat.Action.Builder(R.drawable.ic_stat_piobot, "Balas", pending)
                    .addRemoteInput(remote)
                    .setAllowGeneratedReplies(false)
                    .setAuthenticationRequired(true)
                    .build()
            )
        }
        if (kind == "kelas" && ref.isNotBlank()) {
            // Yang dikirim persis draf yang tampil di notifikasi ini. Server menolak bila sudah dijawab orang lain.
            if (summary.isNotBlank()) {
                val send = ActionReceiver.intent(context, ActionReceiver.ACTION_KELAS_DRAF, ref, "", notificationId, id).putExtra(ActionReceiver.EXTRA_TEXT, summary)
                builder.addAction(
                    NotificationCompat.Action.Builder(R.drawable.ic_stat_piobot, "Kirim draf", PendingIntent.getBroadcast(context, id, send, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
                        .setAuthenticationRequired(true)
                        .build()
                )
                builder.addAction(R.drawable.ic_stat_piobot, "Ubah", openIntent(context, "kelas-ubah", ref))
            }
            val remote = RemoteInput.Builder(KEY_REPLY).setLabel("Tulis jawaban untuk member").build()
            val write = ActionReceiver.intent(context, ActionReceiver.ACTION_KELAS_JAWAB, ref, "", notificationId, id)
            builder.addAction(
                NotificationCompat.Action.Builder(R.drawable.ic_stat_piobot, "Tulis sendiri", PendingIntent.getBroadcast(context, id, write, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE))
                    .addRemoteInput(remote)
                    .setAllowGeneratedReplies(false)
                    .setAuthenticationRequired(true)
                    .build()
            )
        }
        val version = data["version"].orEmpty()
        if (kind == "ticket" && priority == "task" && version.isNotBlank() && summary.isNotBlank()) {
            // Setujui hanya bila ringkasan draf tampil di notifikasi, dan menyebut versi yang di-ACC.
            val approve = ActionReceiver.intent(context, ActionReceiver.ACTION_APPROVE, ref, version, notificationId, id)
            val pending = PendingIntent.getBroadcast(context, id + 1, approve, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
            builder.addAction(
                NotificationCompat.Action.Builder(R.drawable.ic_stat_piobot, "Setujui versi $version", pending)
                    .setAuthenticationRequired(true)
                    .build()
            )
        }
        try {
            NotificationManagerCompat.from(context).notify(id, builder.build())
        } catch (e: SecurityException) {
            // Izin notifikasi dicabut pengguna.
        }
    }

    /** Hasil tindakan dari notifikasi (tanpa bunyi). */
    fun result(context: Context, id: Int, title: String, text: String) {
        val notification = NotificationCompat.Builder(context, CH_INFO)
            .setSmallIcon(R.drawable.ic_stat_piobot)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setAutoCancel(true)
            .setTimeoutAfter(60_000)
            .build()
        try {
            NotificationManagerCompat.from(context).notify(id, notification)
        } catch (e: SecurityException) {
        }
    }
}
