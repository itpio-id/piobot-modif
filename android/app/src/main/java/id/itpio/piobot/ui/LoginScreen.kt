package id.itpio.piobot.ui

import android.app.Activity
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.credentials.CredentialManager
import androidx.credentials.GetCredentialRequest
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import id.itpio.piobot.Api
import id.itpio.piobot.ApiException
import id.itpio.piobot.R
import kotlinx.coroutines.launch

/**
 * Owner: Google (utama, ID token diperiksa server); email + sandi aplikasi sebagai cadangan bila Google gagal
 * (sandi aplikasi dibuat Owner di PioAssist web). PioCheck: username + sandi. Percobaan salah dibatasi di server.
 */
@Composable
fun LoginScreen(api: Api, onSignedIn: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var username by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var showEmail by remember { mutableStateOf(false) }
    var email by remember { mutableStateOf("") }
    var appPassword by remember { mutableStateOf("") }
    var error by remember { mutableStateOf("") }

    fun googleSignIn() {
        busy = true; error = ""
        scope.launch {
            try {
                val clientId = api.config().optString("googleClientId")
                if (clientId.isBlank()) throw ApiException(503, "Login Google belum disetel di server.")
                val option = GetSignInWithGoogleOption.Builder(clientId).build()
                val request = GetCredentialRequest.Builder().addCredentialOption(option).build()
                val result = CredentialManager.create(context).getCredential(context as Activity, request)
                val idToken = GoogleIdTokenCredential.createFrom(result.credential.data).idToken
                api.loginGoogle(idToken)
                onSignedIn()
            } catch (e: GetCredentialCancellationException) {
                showEmail = true
                // Klien OAuth Android yang salah setel (SHA-1/package tidak cocok) juga berakhir di sini,
                // jadi tetap beri tahu, jangan diam.
                error = "Login Google tidak selesai" + (e.message?.let { ": $it" } ?: ".") +
                    " Kalau Anda tidak membatalkan, kemungkinan klien OAuth Android belum cocok dengan APK ini."
            } catch (e: GetCredentialException) {
                showEmail = true
                error = "Login Google gagal: " + (e.message ?: e.type)
            } catch (e: ApiException) {
                error = e.message ?: "Login gagal."
            } catch (e: Exception) {
                error = "Login Google gagal (" + e.javaClass.simpleName + "). Coba lagi."
            } finally {
                busy = false
            }
        }
    }

    fun emailSignIn() {
        busy = true; error = ""
        scope.launch {
            try {
                api.loginEmail(email.trim().lowercase(), appPassword)
                appPassword = ""
                onSignedIn()
            } catch (e: ApiException) {
                error = e.message ?: "Login gagal."
            } finally {
                busy = false
            }
        }
    }

    fun checkerSignIn() {
        busy = true; error = ""
        scope.launch {
            try {
                api.loginChecker(username.trim().lowercase(), password)
                password = ""
                onSignedIn()
            } catch (e: ApiException) {
                error = e.message ?: "Login gagal."
            } finally {
                busy = false
            }
        }
    }

    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        Image(painterResource(R.drawable.logo_piobot), contentDescription = "Logo PioBot", modifier = Modifier.size(96.dp))
        Spacer(Modifier.height(12.dp))
        Text("PioBot", style = MaterialTheme.typography.headlineMedium)
        Text("Kotak masuk keluhan, ACC tugas agen, dan laporan harian.", color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
        Spacer(Modifier.height(28.dp))

        Text("Owner", style = MaterialTheme.typography.titleMedium, modifier = Modifier.fillMaxWidth())
        Spacer(Modifier.height(8.dp))
        Button(onClick = { googleSignIn() }, enabled = !busy, modifier = Modifier.fillMaxWidth()) { Text("Masuk dengan Google") }
        if (!showEmail) {
            TextButton(onClick = { showEmail = true }, modifier = Modifier.fillMaxWidth()) { Text("Login Google tidak bisa? Masuk dengan email") }
        } else {
            Spacer(Modifier.height(12.dp))
            Text("Cadangan: email Owner + sandi aplikasi. Sandi aplikasi dibuat di PioAssist web → Kelola PioChecker → Sandi aplikasi HP.",
                color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall, modifier = Modifier.fillMaxWidth())
            Spacer(Modifier.height(8.dp))
            OutlinedTextField(
                email, { email = it }, label = { Text("Email Owner") }, singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
                modifier = Modifier.fillMaxWidth()
            )
            Spacer(Modifier.height(8.dp))
            OutlinedTextField(
                appPassword, { appPassword = it }, label = { Text("Sandi aplikasi") }, singleLine = true,
                visualTransformation = PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                modifier = Modifier.fillMaxWidth()
            )
            Spacer(Modifier.height(12.dp))
            OutlinedButton(onClick = { emailSignIn() }, enabled = !busy && email.isNotBlank() && appPassword.isNotBlank(), modifier = Modifier.fillMaxWidth()) {
                Text("Masuk dengan email")
            }
        }

        Spacer(Modifier.height(24.dp))
        HorizontalDivider()
        Spacer(Modifier.height(24.dp))

        Text("PioCheck", style = MaterialTheme.typography.titleMedium, modifier = Modifier.fillMaxWidth())
        Spacer(Modifier.height(8.dp))
        OutlinedTextField(username, { username = it }, label = { Text("Username") }, singleLine = true, modifier = Modifier.fillMaxWidth())
        Spacer(Modifier.height(8.dp))
        OutlinedTextField(
            password, { password = it }, label = { Text("Sandi") }, singleLine = true,
            visualTransformation = PasswordVisualTransformation(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
            modifier = Modifier.fillMaxWidth()
        )
        Spacer(Modifier.height(12.dp))
        OutlinedButton(onClick = { checkerSignIn() }, enabled = !busy && username.isNotBlank() && password.isNotBlank(), modifier = Modifier.fillMaxWidth()) { Text("Masuk sebagai PioCheck") }

        if (error.isNotBlank()) {
            Spacer(Modifier.height(16.dp))
            Text(error, color = MaterialTheme.colorScheme.error)
        }
        Spacer(Modifier.height(24.dp))
        Text("Sesi berlaku 30 hari di HP ini. HP bisa dicabut dari PioAssist web.", color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
    }
}
