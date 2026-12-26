package id.itpio.piobot

import android.Manifest
import android.app.KeyguardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.provider.Settings
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_WEAK
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricPrompt
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Assignment
import androidx.compose.material.icons.filled.Forum
import androidx.compose.material.icons.filled.Inbox
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.School
import androidx.compose.material.icons.filled.Summarize
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import id.itpio.piobot.ui.AccountScreen
import id.itpio.piobot.ui.BatteryGuide
import id.itpio.piobot.ui.ChatMessage
import id.itpio.piobot.ui.ChatScreen
import id.itpio.piobot.ui.ComplaintsScreen
import id.itpio.piobot.ui.KelasScreen
import id.itpio.piobot.ui.LoginScreen
import id.itpio.piobot.ui.PioTheme
import id.itpio.piobot.ui.ReportScreen
import id.itpio.piobot.ui.TicketsScreen
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject

/**
 * Aplikasi dibuka dengan sidik jari atau kunci layar HP. Setelah 1 menit di latar belakang, terkunci lagi.
 * Tanpa kunci layar di HP, aplikasi tidak bisa dibuka (token sesi melindungi kotak masuk pelanggan).
 */
class MainActivity : FragmentActivity() {
    private lateinit var store: SecureStore
    private lateinit var api: Api
    private var unlocked by mutableStateOf(false)
    private var lockProblem by mutableStateOf("")
    private var signedIn by mutableStateOf(false)
    private var themeMode by mutableStateOf("system")
    private var showGuide by mutableStateOf(false)
    private var openKind by mutableStateOf<String?>(null)
    private var openRef by mutableStateOf<String?>(null)
    private var reportDot by mutableStateOf(false)
    // Riwayat chat tetap ada selama aplikasi terbuka, walau pindah menu.
    private val chatMessages = mutableStateListOf<ChatMessage>()
    private var stoppedAt = 0L
    private var authInProgress = false

    private val confirmCredential = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        authInProgress = false
        if (result.resultCode == RESULT_OK) onUnlocked() else lockProblem = "Belum terbuka."
    }
    private val notificationPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = SecureStore(this)
        api = Api(this)
        signedIn = api.signedIn()
        themeMode = store.themeMode
        readOpen(intent)
        lifecycleScope.launch { Api.signedOutEvents.collect { signedIn = false; chatMessages.clear() } }
        // Tanda aktif tiap 1 menit selama aplikasi terlihat: kabar Medium/tugas agen tampil di dalam aplikasi.
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.RESUMED) {
                while (true) {
                    if (signedIn && unlocked) {
                        try { api.post("heartbeat", JSONObject().put("foreground", true)) } catch (_: Exception) { }
                        checkReport()
                    }
                    delay(60_000)
                }
            }
        }
        setContent { PioTheme(themeMode) { Surface(color = MaterialTheme.colorScheme.background) { Root() } } }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        readOpen(intent)
    }

    private fun readOpen(intent: Intent?) {
        val kind = intent?.getStringExtra("open_kind") ?: return
        openKind = kind
        openRef = intent.getStringExtra("open_ref")
    }

    override fun onStart() {
        super.onStart()
        if (stoppedAt > 0 && SystemClock.elapsedRealtime() - stoppedAt > 60_000) unlocked = false
        if (!unlocked && !authInProgress) window.decorView.post { authenticate() }
    }

    override fun onStop() {
        super.onStop()
        stoppedAt = SystemClock.elapsedRealtime()
    }

    private fun authenticate() {
        if (unlocked || authInProgress) return
        val allowed = BIOMETRIC_WEAK or DEVICE_CREDENTIAL
        val keyguard = getSystemService(KeyguardManager::class.java)
        when {
            BiometricManager.from(this).canAuthenticate(allowed) == BiometricManager.BIOMETRIC_SUCCESS -> {
                lockProblem = ""
                authInProgress = true
                val prompt = BiometricPrompt(this, ContextCompat.getMainExecutor(this), object : BiometricPrompt.AuthenticationCallback() {
                    override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                        authInProgress = false
                        onUnlocked()
                    }
                    override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                        authInProgress = false
                        lockProblem = "Belum terbuka: $errString"
                    }
                })
                prompt.authenticate(
                    BiometricPrompt.PromptInfo.Builder()
                        .setTitle("Buka PioBot")
                        .setSubtitle("Sidik jari atau kunci layar HP")
                        .setAllowedAuthenticators(allowed)
                        .build()
                )
            }
            keyguard.isDeviceSecure -> {
                // HP tanpa sensor sidik jari (Android 8–10): pakai PIN/pola/sandi kunci layar.
                @Suppress("DEPRECATION")
                val intent = keyguard.createConfirmDeviceCredentialIntent("Buka PioBot", "Masukkan kunci layar HP")
                if (intent != null) {
                    authInProgress = true
                    confirmCredential.launch(intent)
                } else onUnlocked()
            }
            else -> lockProblem = "HP ini belum memakai kunci layar. Pasang PIN, pola, atau sidik jari dulu supaya PioBot bisa dibuka."
        }
    }

    private fun onUnlocked() {
        unlocked = true
        lockProblem = ""
        if (signedIn) afterSignIn()
    }

    private fun afterSignIn() {
        PioApp.syncFcmToken(this)
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
        if (!store.onboarded) showGuide = true
        lifecycleScope.launch { checkReport() }
    }

    private suspend fun checkReport() {
        try {
            val latest = api.get("report").optJSONArray("reports")?.optJSONObject(0)?.optString("id")
            reportDot = latest != null && latest != store.seenReport
        } catch (_: Exception) { }
    }

    @Composable
    private fun Root() {
        when {
            !unlocked -> LockScreen()
            !signedIn -> LoginScreen(api) { signedIn = true; afterSignIn() }
            showGuide -> BatteryGuide { store.onboarded = true; showGuide = false }
            else -> Home()
        }
    }

    @Composable
    private fun LockScreen() {
        Column(Modifier.fillMaxSize().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
            Image(painterResource(R.drawable.logo_piobot), contentDescription = "Logo PioBot", modifier = Modifier.size(96.dp))
            Spacer(Modifier.height(16.dp))
            Text("PioBot terkunci", style = MaterialTheme.typography.titleLarge)
            if (lockProblem.isNotBlank()) {
                Spacer(Modifier.height(8.dp))
                Text(lockProblem, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Spacer(Modifier.height(16.dp))
            if (lockProblem.startsWith("HP ini belum")) {
                Button(onClick = { startActivity(Intent(Settings.ACTION_SECURITY_SETTINGS)) }) { Text("Buka pengaturan keamanan") }
            } else Button(onClick = { authenticate() }) { Text("Buka kunci") }
        }
    }

    @Composable
    private fun Home() {
        // Urutan menu bawah. Indeks dipakai di bawah: 0 Keluhan, 1 Tugas, 2 Kelas, 3 Chat, 4 Laporan, 5 Akun.
        val tabs = listOf("Keluhan", "Tugas", "Kelas", "Chat", "Laporan", "Akun")
        var tab by remember { mutableStateOf(0) }
        val snackbar = remember { SnackbarHostState() }
        LaunchedEffect(Unit) { PioApp.inAppNotices.collect { snackbar.showSnackbar(it) } }
        LaunchedEffect(openKind, openRef) {
            when (openKind) {
                "complaint" -> tab = 0
                "ticket" -> tab = 1
                "kelas", "kelas-ubah" -> tab = 2
            }
        }
        Scaffold(
            snackbarHost = { SnackbarHost(snackbar) },
            bottomBar = {
                NavigationBar {
                    tabs.forEachIndexed { i, label ->
                        NavigationBarItem(
                            selected = tab == i,
                            onClick = { tab = i },
                            label = { Text(label, fontSize = 11.sp, maxLines = 1, softWrap = false) },
                            icon = {
                                val icon = when (i) { 0 -> Icons.Filled.Inbox; 1 -> Icons.Filled.Assignment; 2 -> Icons.Filled.School; 3 -> Icons.Filled.Forum; 4 -> Icons.Filled.Summarize; else -> Icons.Filled.Person }
                                // Laporan harian: tanpa bunyi, cukup tanda titik.
                                if (i == 4 && reportDot) BadgedBox(badge = { Badge() }) { Icon(icon, contentDescription = label) }
                                else Icon(icon, contentDescription = label)
                            }
                        )
                    }
                }
            }
        ) { padding ->
            Box(Modifier.padding(padding).consumeWindowInsets(padding)) {
                val owner = store.role == "owner"
                when (tab) {
                    0 -> ComplaintsScreen(api, owner, if (openKind == "complaint") openRef else null) { openKind = null; openRef = null }
                    1 -> TicketsScreen(api, if (openKind == "ticket") openRef else null) { openKind = null; openRef = null }
                    2 -> KelasScreen(api, owner, if (openKind == "kelas" || openKind == "kelas-ubah") openRef else null, openKind == "kelas-ubah") { openKind = null; openRef = null }
                    3 -> ChatScreen(api, chatMessages)
                    4 -> ReportScreen(api) { id -> store.seenReport = id; reportDot = false }
                    else -> AccountScreen(
                        api, themeMode,
                        onTheme = { themeMode = it; store.themeMode = it },
                        onGuide = { showGuide = true },
                        onSignOut = { signedIn = false; chatMessages.clear() }
                    )
                }
            }
        }
    }
}
