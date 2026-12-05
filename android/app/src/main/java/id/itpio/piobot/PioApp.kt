package id.itpio.piobot

import android.app.Application
import android.content.Context
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.google.firebase.messaging.FirebaseMessaging
import kotlinx.coroutines.flow.MutableSharedFlow
import org.json.JSONObject
import java.util.concurrent.TimeUnit

class PioApp : Application() {
    override fun onCreate() {
        super.onCreate()
        Notifications.createChannels(this)
        ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) { inForeground = true }
            override fun onStop(owner: LifecycleOwner) { inForeground = false }
        })
        // Tanda aktif tiap 6 jam walau aplikasi tertutup, supaya web tahu HP masih menerima notifikasi (peringatan 24 jam).
        val request = PeriodicWorkRequestBuilder<HeartbeatWorker>(6, TimeUnit.HOURS)
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .build()
        WorkManager.getInstance(this).enqueueUniquePeriodicWork("heartbeat", ExistingPeriodicWorkPolicy.KEEP, request)
    }

    companion object {
        @Volatile var inForeground = false
        /** Kabar Medium / tugas agen saat aplikasi terbuka: tampil di dalam aplikasi, bukan notifikasi HP. */
        val inAppNotices = MutableSharedFlow<String>(extraBufferCapacity = 8)
        /** Minta layar memuat ulang data (ada kabar baru). */
        val refresh = MutableSharedFlow<Unit>(extraBufferCapacity = 1)

        /** Ambil token FCM dan kirim ke server. Tanpa konfigurasi Firebase saat build, notifikasi HP mati. */
        fun syncFcmToken(context: Context) {
            if (!BuildConfig.HAS_FIREBASE) return
            try {
                FirebaseMessaging.getInstance().token.addOnSuccessListener { token ->
                    val store = SecureStore(context)
                    store.pendingFcmToken = token
                    if (store.token == null) return@addOnSuccessListener
                    Thread {
                        try {
                            Api(context).postBlocking("fcm", JSONObject().put("fcmToken", token).put("appVersion", BuildConfig.VERSION_NAME).put("installId", Api.installId(context) ?: JSONObject.NULL))
                        } catch (_: Exception) { }
                    }.start()
                }
            } catch (_: Exception) { }
        }
    }
}

class HeartbeatWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val api = Api(applicationContext)
        if (!api.signedIn()) return Result.success()
        return try {
            api.post("heartbeat", JSONObject().put("foreground", false))
            PioApp.syncFcmToken(applicationContext)
            Result.success()
        } catch (e: ApiException) {
            if (e.status == 401) Result.success() else Result.retry()
        }
    }
}
