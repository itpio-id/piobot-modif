package id.itpio.piobot.ui

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.speech.RecognizerIntent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Mic
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.SuggestionChip
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.SnapshotStateList
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import id.itpio.piobot.Api
import id.itpio.piobot.ApiException
import id.itpio.piobot.BuildConfig
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

/** Satu pesan chat. role: "user" atau "assistant"; note: keterangan kecil di bawah balasan (model, tindakan di web). */
data class ChatMessage(val role: String, val content: String, val note: String = "", val needsWeb: Boolean = false)

// Batas yang sama dengan chat web (api/chat.js): 16 pesan terakhir, pesan pengguna maks. 3.000 karakter.
private const val MAX_HISTORY = 16
private const val MAX_INPUT = 3000
private val SUGGESTIONS = listOf("Jadwal saya hari ini apa?", "Ringkas keluhan yang belum selesai", "Buatkan caption Instagram untuk promo website")

// Gelembung pengguna sama dengan chat PioAssist web: gradasi mint ke biru muda, teks gelap (terbaca di tema terang dan gelap).
private val UserBubble = Brush.linearGradient(listOf(Color(0xFF72E8BA), Color(0xFF8CB9F4)))
private val UserInk = Color(0xFF071511)

/**
 * Chat teks dengan PioBot (spec-v2-prioritas-apk.md bagian 6, isi versi 1 nomor 4).
 * Riwayat disimpan di [messages] milik MainActivity supaya tidak hilang saat pindah menu.
 * Tindakan yang perlu dikonfirmasi (Kalender, PioSales, ClickUp, Drive) tetap dikonfirmasi di PioAssist web.
 */
@Composable
fun ChatScreen(api: Api, messages: SnapshotStateList<ChatMessage>) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val list = rememberLazyListState()
    var input by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    var high by remember { mutableStateOf(false) }

    LaunchedEffect(messages.size, busy) {
        val last = messages.size + (if (busy) 1 else 0) - 1
        if (last >= 0) list.animateScrollToItem(last)
    }

    fun send(text: String) {
        val clean = text.trim().take(MAX_INPUT)
        if (clean.isEmpty() || busy) return
        error = ""; input = ""; busy = true
        messages.add(ChatMessage("user", clean))
        scope.launch {
            try {
                // 16 pesan terakhir, dan model harus mulai dari pesan pengguna.
                val recent = messages.takeLast(MAX_HISTORY).dropWhile { it.role != "user" }
                val payload = JSONArray().apply { recent.forEach { put(JSONObject().put("role", it.role).put("content", it.content.take(12000))) } }
                val result = api.chat(payload, high)
                val actions = result.optJSONArray("actions")
                val needsWeb = actions != null && actions.length() > 0
                val reply = result.optString("reply").ifBlank { result.optString("error", "PioBot belum menjawab. Coba lagi.") }
                val note = listOfNotNull(
                    result.optString("mode").takeIf { it.isNotBlank() },
                    "Konfirmasi tindakan ini di PioAssist web.".takeIf { needsWeb }
                ).joinToString(" · ")
                messages.add(ChatMessage("assistant", reply, note, needsWeb))
            } catch (e: ApiException) {
                error = e.message ?: "Gagal mengirim."
                // Pesan yang gagal dikembalikan ke kotak ketik supaya tidak perlu diketik ulang.
                if (messages.lastOrNull()?.role == "user") input = messages.removeAt(messages.lastIndex).content
            } finally {
                busy = false
            }
        }
    }

    // Perintah suara lewat dialog suara bawaan HP, jadi aplikasi tidak perlu izin mikrofon sendiri.
    // Kotak ketik kosong: langsung dikirim. Sudah ada ketikan: hasil suara disambung supaya bisa diperiksa dulu.
    val voice = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val spoken = result.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()?.trim().orEmpty()
        if (result.resultCode == Activity.RESULT_OK && spoken.isNotEmpty()) {
            if (input.isBlank()) send(spoken) else input = (input.trim() + " " + spoken).take(MAX_INPUT)
        }
    }
    fun listen() {
        error = ""
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE, "id-ID")
            .putExtra(RecognizerIntent.EXTRA_PROMPT, "Bicara ke PioBot")
        try { voice.launch(intent) } catch (e: ActivityNotFoundException) {
            error = "HP ini belum punya layanan suara. Pasang atau aktifkan aplikasi Google lalu coba lagi."
        }
    }

    Column(Modifier.fillMaxSize().imePadding()) {
        LazyColumn(
            state = list,
            modifier = Modifier.weight(1f).fillMaxWidth(),
            contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 12.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            if (messages.isEmpty()) item {
                Column(Modifier.fillMaxWidth().padding(top = 24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    Text("Ada yang bisa PioBot bantu?", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.SemiBold)
                    Text("Tanya jadwal, keluhan, tugas agen, atau minta draf tulisan.", color = MaterialTheme.colorScheme.onSurfaceVariant,
                        style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(top = 6.dp, bottom = 16.dp))
                    SUGGESTIONS.forEach { s ->
                        SuggestionChip(onClick = { send(s) }, label = { Text(s) }, modifier = Modifier.padding(vertical = 2.dp))
                    }
                }
            }
            itemsIndexed(messages) { _, m -> Bubble(m) { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(BuildConfig.API_BASE))) } }
            if (busy) item {
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(start = 4.dp)) {
                    CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
                    Text("PioBot sedang menulis…", color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.padding(start = 8.dp))
                }
            }
        }
        if (error.isNotBlank()) Text(error, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall,
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp))
        // Kotak ketik membulat seperti composer chat PioAssist web.
        Column(
            Modifier.padding(start = 12.dp, end = 12.dp, bottom = 10.dp)
                .border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(22.dp))
                .background(MaterialTheme.colorScheme.surface, RoundedCornerShape(22.dp))
                .padding(8.dp)
        ) {
            Row(verticalAlignment = Alignment.Bottom) {
                OutlinedTextField(
                    value = input,
                    onValueChange = { input = it.take(MAX_INPUT) },
                    placeholder = { Text("Tulis pesan ke PioBot…") },
                    modifier = Modifier.weight(1f),
                    maxLines = 6,
                    enabled = !busy,
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedBorderColor = Color.Transparent, unfocusedBorderColor = Color.Transparent, disabledBorderColor = Color.Transparent
                    )
                )
                IconButton(onClick = { listen() }, enabled = !busy, modifier = Modifier.padding(bottom = 4.dp).size(48.dp)) {
                    Icon(Icons.Filled.Mic, contentDescription = "Beri perintah suara")
                }
                FilledIconButton(onClick = { send(input) }, enabled = !busy && input.isNotBlank(), modifier = Modifier.padding(start = 6.dp, bottom = 4.dp).size(48.dp)) {
                    Icon(Icons.AutoMirrored.Filled.Send, contentDescription = "Kirim")
                }
            }
            FilterChip(
                selected = high, onClick = { high = !high },
                label = { Text(if (high) "High: lebih teliti, lebih lambat" else "High", fontSize = 12.sp) },
                modifier = Modifier.padding(start = 8.dp)
            )
        }
    }
}

@Composable
private fun Bubble(m: ChatMessage, openWeb: () -> Unit) {
    val mine = m.role == "user"
    Box(Modifier.fillMaxWidth(), contentAlignment = if (mine) Alignment.CenterEnd else Alignment.CenterStart) {
        val shape = RoundedCornerShape(topStart = 15.dp, topEnd = 15.dp, bottomStart = if (mine) 15.dp else 4.dp, bottomEnd = if (mine) 4.dp else 15.dp)
        Column(
            Modifier.widthIn(max = 320.dp)
                .then(if (mine) Modifier.background(UserBubble, shape)
                      else Modifier.background(MaterialTheme.colorScheme.surface, shape).border(1.dp, MaterialTheme.colorScheme.outlineVariant, shape))
                .padding(horizontal = 14.dp, vertical = 10.dp)
        ) {
            Text(m.content, color = if (mine) UserInk else MaterialTheme.colorScheme.onSurface, style = MaterialTheme.typography.bodyLarge)
            if (m.note.isNotBlank()) Text(m.note, color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 11.sp, modifier = Modifier.padding(top = 6.dp))
            if (m.needsWeb) TextButton(onClick = openWeb, modifier = Modifier.padding(top = 2.dp)) { Text("Buka PioAssist web") }
        }
    }
}
