package id.itpio.piobot.ui

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.core.app.NotificationManagerCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import id.itpio.piobot.Api
import id.itpio.piobot.ApiException
import id.itpio.piobot.BuildConfig
import id.itpio.piobot.SecureStore
import kotlinx.coroutines.launch
import org.json.JSONObject

fun batteryUnrestricted(context: Context): Boolean =
    context.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(context.packageName)

@SuppressLint("BatteryLife")
fun openBatterySettings(context: Context) {
    val direct = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + context.packageName))
    try { context.startActivity(direct) } catch (e: Exception) {
        context.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
    }
}

fun openNotificationSettings(context: Context) {
    val intent = if (Build.VERSION.SDK_INT >= 26) Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
    else Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + context.packageName))
    context.startActivity(intent)
}

/** Panduan pertama kali: izinkan notifikasi dan matikan penghemat baterai (Xiaomi/Oppo/Vivo sering menahan notifikasi). */
@Composable
fun BatteryGuide(onDone: () -> Unit) {
    val context = LocalContext.current
    var refresh by remember { mutableStateOf(0) }
    val unrestricted = remember(refresh) { batteryUnrestricted(context) }
    val notifications = remember(refresh) { NotificationManagerCompat.from(context).areNotificationsEnabled() }
    LazyColumn(Modifier.fillMaxSize().padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            Text("Supaya notifikasi selalu sampai", style = MaterialTheme.typography.titleLarge)
            Text("Lakukan dua langkah ini sekali saja.", color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        item {
            Step("1. Izinkan notifikasi", if (notifications) "Sudah diizinkan ✓" else "Belum diizinkan. Tekan tombol, lalu nyalakan semua saluran (Urgent, Hard, Medium, Tugas agen).") {
                OutlinedButton(onClick = { openNotificationSettings(context); refresh++ }) { Text("Buka pengaturan notifikasi") }
            }
        }
        item {
            Step("2. Matikan penghemat baterai untuk PioBot", if (unrestricted) "Sudah tanpa batasan ✓" else "Tekan tombol, lalu pilih Izinkan / Tanpa batasan.") {
                OutlinedButton(onClick = { openBatterySettings(context); refresh++ }) { Text("Buka pengaturan baterai") }
            }
        }
        item {
            Step("HP Xiaomi, Oppo, Vivo, Realme", "Buka Pengaturan → Aplikasi → PioBot. Nyalakan \"Mulai otomatis\" (Autostart), lalu di Penghemat baterai pilih \"Tanpa batasan\". Di Xiaomi, kunci aplikasi PioBot di daftar aplikasi terbaru (tahan lalu pilih ikon gembok).") {}
        }
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TextButton(onClick = { refresh++ }) { Text("Periksa lagi") }
                Button(onClick = onDone) { Text("Selesai") }
            }
        }
    }
}

@Composable
private fun Step(title: String, text: String, action: @Composable () -> Unit) {
    Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant)) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(title, fontWeight = FontWeight.Bold)
            Text(text, style = MaterialTheme.typography.bodySmall)
            action()
        }
    }
}

/** Akun: siapa yang login, akun terhubung (Google, ClickUp), HP terdaftar (bisa dicabut), status notifikasi, tema, keluar. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AccountScreen(api: Api, themeMode: String, onTheme: (String) -> Unit, onGuide: () -> Unit, onSignOut: () -> Unit) {
    val context = LocalContext.current
    val store = remember { SecureStore(context) }
    val scope = rememberCoroutineScope()
    var devices by remember { mutableStateOf<List<JSONObject>>(emptyList()) }
    var warning by remember { mutableStateOf("") }
    var message by remember { mutableStateOf("") }

    fun load() = scope.launch {
        try {
            val data = api.get("devices")
            // HP ini selalu di atas; sesi lama HP yang sama sudah dicabut server (satu HP satu sesi).
            devices = data.optJSONArray("devices").objects().sortedByDescending { it.optBoolean("current") }; warning = data.optString("warning")
        } catch (e: ApiException) { message = e.message ?: "Gagal memuat." }
    }
    LaunchedEffect(Unit) { load() }

    // Akun terhubung (Owner): dimuat ulang setiap kembali ke aplikasi, mis. setelah selesai menghubungkan Google di browser.
    val owner = store.role == "owner"
    var connections by remember { mutableStateOf<JSONObject?>(null) }
    var connectionMessage by remember { mutableStateOf("") }
    var connecting by remember { mutableStateOf(false) }
    fun loadConnections() = scope.launch {
        if (!owner) return@launch
        try { connections = api.integrations(); connectionMessage = "" }
        catch (e: ApiException) { connectionMessage = e.message ?: "Gagal memuat akun terhubung." }
    }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle) {
        val observer = LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_RESUME) loadConnections() }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }

    LazyColumn(Modifier.fillMaxSize().padding(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        item {
            Text(store.displayName ?: "", style = MaterialTheme.typography.titleLarge)
            Text(if (store.role == "owner") "Owner" else "PioCheck", color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text("Aplikasi ${BuildConfig.VERSION_NAME}" + if (!BuildConfig.HAS_FIREBASE) " · notifikasi HP belum disetel (konfigurasi Firebase belum ada saat build)" else "",
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (warning.isNotBlank()) item { Text(warning, color = MaterialTheme.colorScheme.error) }
        item {
            Text("Tema", style = MaterialTheme.typography.titleMedium)
            SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().padding(vertical = 6.dp)) {
                THEME_OPTIONS.forEachIndexed { i, (value, label) ->
                    SegmentedButton(
                        selected = themeMode == value,
                        onClick = { onTheme(value) },
                        shape = SegmentedButtonDefaults.itemShape(i, THEME_OPTIONS.size)
                    ) { Text(label) }
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = onGuide) { Text("Panduan notifikasi & baterai") }
            }
        }
        if (owner) item {
            Text("Akun terhubung", style = MaterialTheme.typography.titleMedium)
            Text("Dipakai PioBot di chat web dan aplikasi. Cukup dihubungkan sekali.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (owner) item {
            val google = connections?.optJSONObject("google")
            val connected = google?.optBoolean("connected") == true
            Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant)) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text("Google Kalender & Drive", fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                        when {
                            google == null -> Pill("memeriksa…", MaterialTheme.colorScheme.onSurfaceVariant)
                            connected -> Pill("terhubung", MaterialTheme.colorScheme.primary)
                            else -> Pill("belum", MaterialTheme.colorScheme.error)
                        }
                    }
                    Text(
                        when {
                            google == null -> "Memeriksa koneksi…"
                            connected -> "Akun: " + google.optString("email").ifBlank { "-" } + ". PioBot bisa membuat jadwal dan menyimpan materi ke Drive."
                            !google.optBoolean("canConnect") -> "Hanya akun Google utama workspace (" + google.optString("ownerEmail") + ") yang bisa menghubungkan. Masuk dengan akun itu."
                            else -> "Belum terhubung. Tanpa ini PioBot tidak bisa membuat jadwal Kalender atau menyimpan ke Drive."
                        },
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    if (google != null && google.optBoolean("canConnect")) Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(enabled = !connecting, onClick = {
                            connecting = true
                            scope.launch {
                                try {
                                    // Izin Google dibuka di browser; setelah selesai, kembali ke aplikasi dan status dimuat ulang.
                                    context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(api.connectGoogleUrl())))
                                    connectionMessage = "Selesaikan izin Google di browser, lalu kembali ke aplikasi ini."
                                } catch (e: ApiException) { connectionMessage = e.message ?: "Gagal membuka izin Google." }
                                finally { connecting = false }
                            }
                        }) { Text(if (connected) "Hubungkan ulang" else "Hubungkan Google") }
                        if (connected) TextButton(onClick = {
                            scope.launch {
                                try { connectionMessage = api.disconnectGoogle().optString("message"); loadConnections() }
                                catch (e: ApiException) { connectionMessage = e.message ?: "Gagal memutus." }
                            }
                        }) { Text("Putuskan", color = MaterialTheme.colorScheme.error) }
                    }
                }
            }
        }
        if (owner) item {
            val clickup = connections?.optJSONObject("clickup")
            val connected = clickup?.optBoolean("connected") == true
            Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant)) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text("ClickUp", fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                        when {
                            clickup == null -> Pill("memeriksa…", MaterialTheme.colorScheme.onSurfaceVariant)
                            connected -> Pill("terhubung", MaterialTheme.colorScheme.primary)
                            else -> Pill("belum", MaterialTheme.colorScheme.error)
                        }
                    }
                    Text(
                        when {
                            clickup == null -> "Memeriksa koneksi…"
                            connected -> "Akun: " + clickup.optString("user").ifBlank { "-" } + (if (clickup.optBoolean("viaServerToken")) " · token ClickUp di server ITPIO." else ".")
                            clickup.optBoolean("viaServerToken") -> "Token ClickUp di server tidak berlaku lagi. Minta Admin ITPIO mengganti CLICKUP_API_TOKEN."
                            else -> "Belum terhubung. Hubungkan dari PioAssist web."
                        },
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }
        }
        if (owner && connectionMessage.isNotBlank()) item { Text(connectionMessage, color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.bodySmall) }
        item { Text("HP terdaftar", style = MaterialTheme.typography.titleMedium) }
        items(devices, key = { it.optString("id") }) { d ->
            Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant)) {
                Column(Modifier.padding(12.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(d.optString("name") + if (d.optBoolean("current")) " (HP ini)" else "", fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                        Pill(if (d.optBoolean("stale")) "tidak aktif 24 jam" else "aktif", if (d.optBoolean("stale")) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary)
                    }
                    Text(d.optString("who") + " · terakhir aktif " + shortTime(d.optString("lastSeenAt")) + " · berlaku sampai " + shortTime(d.optString("expiresAt")),
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    if (!d.optBoolean("current")) TextButton(onClick = {
                        scope.launch {
                            try { message = api.post("devices", JSONObject().put("action", "revoke").put("id", d.optString("id"))).optString("message"); load() }
                            catch (e: ApiException) { message = e.message ?: "Gagal." }
                        }
                    }) { Text("Cabut HP ini", color = MaterialTheme.colorScheme.error) }
                }
            }
        }
        item {
            if (message.isNotBlank()) Text(message, color = MaterialTheme.colorScheme.primary)
            OutlinedButton(onClick = { scope.launch { api.logout(); onSignOut() } }, modifier = Modifier.fillMaxWidth()) { Text("Keluar dari HP ini") }
        }
    }
}
