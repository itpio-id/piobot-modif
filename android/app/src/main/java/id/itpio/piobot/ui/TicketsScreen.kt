package id.itpio.piobot.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import id.itpio.piobot.Api
import id.itpio.piobot.ApiException
import id.itpio.piobot.PioApp
import kotlinx.coroutines.launch
import org.json.JSONObject

private val TABS = listOf("awaiting_acc" to "Menunggu ACC", "ditahan_owner" to "Ditahan", "" to "Semua")
private val STATUS = mapOf(
    "new" to "baru", "processing" to "dikerjakan agen", "awaiting_acc" to "menunggu ACC", "revision" to "direvisi agen",
    "approved" to "di-ACC", "finalizing" to "difinalkan", "done" to "selesai", "rejected" to "ditolak", "failed" to "gagal", "ditahan_owner" to "ditahan untuk Owner"
)
private val ACTOR = mapOf("owner" to "Owner", "piocheck" to "PioCheck", "piobot" to "PioBot")

/**
 * Persetujuan tugas agen (ACC Gate). Aturan ada di server (api/_lib/acc/rules.js): rencana posting hanya Owner,
 * revisi PioCheck ditahan untuk Owner, materi PioLearn perlu dua ACC + penerima, ACC selalu menyebut versi draf.
 */
@Composable
fun TicketsScreen(api: Api, openRef: String?, onOpened: () -> Unit) {
    val scope = rememberCoroutineScope()
    var tab by remember { mutableStateOf("awaiting_acc") }
    var items by remember { mutableStateOf<List<JSONObject>>(emptyList()) }
    var me by remember { mutableStateOf("") }
    var selected by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf("") }
    var loading by remember { mutableStateOf(false) }

    fun load() {
        loading = true
        scope.launch {
            try {
                val data = api.tickets(tab.ifBlank { null })
                items = data.optJSONArray("items").objects(); me = data.optString("me"); error = ""
            } catch (e: ApiException) {
                error = e.message ?: "Gagal memuat."
            } finally { loading = false }
        }
    }
    LaunchedEffect(tab) { load() }
    LaunchedEffect(Unit) { PioApp.refresh.collect { load() } }
    LaunchedEffect(openRef) { if (openRef != null) { tab = ""; selected = openRef; onOpened() } }

    val current = items.firstOrNull { it.optString("id") == selected }
    if (selected != null && current != null) {
        TicketDetail(api, current, me, onBack = { selected = null }, onChanged = { load() })
        return
    }

    Column(Modifier.fillMaxSize().padding(horizontal = 12.dp)) {
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            TABS.forEach { (key, label) -> FilterChip(selected = tab == key, onClick = { tab = key }, label = { Text(label) }) }
        }
        if (error.isNotBlank()) Text(error, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(8.dp))
        LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxSize()) {
            if (items.isEmpty() && !loading) item { Text("Tidak ada tugas di sini.", color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(16.dp)) }
            items(items, key = { it.optString("id") }) { t ->
                Card(Modifier.fillMaxWidth().clickable { selected = t.optString("id") }, colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant)) {
                    Column(Modifier.padding(12.dp)) {
                        Text(t.optString("kindLabel"), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.labelSmall)
                        Text(t.optString("title"), fontWeight = FontWeight.Bold)
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                            Pill(STATUS[t.optString("status")] ?: t.optString("status"), if (t.optString("status") == "ditahan_owner") MaterialTheme.colorScheme.tertiary else MaterialTheme.colorScheme.primary)
                            if (t.optInt("version") > 0) Pill("versi " + t.optInt("version"))
                            Text(shortTime(t.optString("updatedAt")), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun TicketDetail(api: Api, t: JSONObject, me: String, onBack: () -> Unit, onChanged: () -> Unit) {
    val scope = rememberCoroutineScope()
    val id = t.optString("id")
    val version = t.optInt("version")
    val status = t.optString("status")
    val result = t.optJSONObject("result")
    val policy = t.optJSONObject("policy")
    val approvals = t.optJSONObject("approvals")
    var note by remember { mutableStateOf("") }
    var recipients by remember { mutableStateOf(t.optJSONArray("recipients").strings().joinToString("\n")) }
    var message by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }

    fun act(body: JSONObject) {
        busy = true
        scope.launch {
            try {
                val res = api.post("tickets", body.put("id", id))
                message = res.optString("message").ifBlank { "Tersimpan." }
                note = ""
                onChanged()
            } catch (e: ApiException) {
                message = e.message ?: "Gagal."
            } finally { busy = false }
        }
    }

    LazyColumn(Modifier.fillMaxSize().padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item {
            TextButton(onClick = onBack) { Text("← Kembali") }
            Text(t.optString("kindLabel"), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.labelMedium)
            Text(t.optString("title"), style = MaterialTheme.typography.titleLarge)
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Pill(STATUS[status] ?: status, MaterialTheme.colorScheme.primary)
                if (version > 0) Pill("versi $version")
            }
            val reason = policy?.optString("reason").orEmpty()
            if (reason.isNotBlank()) Text(reason, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.tertiary)
            if (policy?.optString("need") == "both") {
                Text("ACC: PioCheck " + (if (approvals?.optBoolean("piocheck") == true) "✓" else "—") + " · Owner " + (if (approvals?.optBoolean("owner") == true) "✓" else "—"), style = MaterialTheme.typography.bodySmall)
            }
        }
        val questions = result?.optJSONArray("questions").strings().filter { it.isNotBlank() }
        if (questions.isNotEmpty()) item {
            Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.tertiary.copy(alpha = 0.12f))) {
                Column(Modifier.padding(10.dp)) {
                    Text("Agen bertanya:", fontWeight = FontWeight.Bold)
                    questions.forEach { Text("• $it") }
                    Text("Jawab di kolom catatan lalu tekan Revisi.", style = MaterialTheme.typography.bodySmall)
                }
            }
        }
        val content = result?.optString("content").orEmpty()
        if (content.isNotBlank()) item {
            Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant)) {
                SelectionContainer { Text(content, modifier = Modifier.padding(12.dp)) }
            }
        }
        if (t.optString("kind") == "plmateri") item {
            // Server memisah alamat dengan koma, titik koma, spasi, atau baris baru; huruf besar dan alamat ganda dirapikan.
            val count = recipients.split(Regex("[\\s,;]+")).count { it.contains("@") }
            OutlinedTextField(
                recipients, { recipients = it }, label = { Text("Akun Google penerima materi") },
                supportingText = { Text("Bisa banyak sekaligus, pisahkan dengan koma atau baris baru. Contoh: a@gmail.com, b@gmail.com" + if (count > 0) " · $count alamat" else "") },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
                modifier = Modifier.fillMaxWidth(), minLines = 3
            )
            OutlinedButton(onClick = { act(JSONObject().put("action", "recipients").put("recipients", recipients)) }, enabled = !busy) { Text("Simpan penerima") }
        }
        item {
            if (status == "awaiting_acc") {
                OutlinedTextField(note, { note = it.take(2000) }, label = { Text("Catatan (wajib untuk Revisi)") }, modifier = Modifier.fillMaxWidth(), minLines = 2)
                Spacer(Modifier.height(8.dp))
                if (t.optBoolean("canApprove")) {
                    Button(onClick = { act(JSONObject().put("action", "approve").put("version", version).put("note", note)) }, enabled = !busy, modifier = Modifier.fillMaxWidth()) {
                        Text(if (version > 0) "Setujui versi $version" else "Setujui")
                    }
                } else Text("Hanya Owner yang bisa meng-ACC tiket ini.", color = MaterialTheme.colorScheme.onSurfaceVariant)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(onClick = { act(JSONObject().put("action", "revise").put("version", version).put("note", note)) }, enabled = !busy && note.isNotBlank()) { Text("Revisi") }
                    OutlinedButton(onClick = { act(JSONObject().put("action", "reject").put("version", version).put("note", note)) }, enabled = !busy) { Text("Tolak") }
                }
            }
            if (status == "ditahan_owner") HeldTicket(t, me, busy, note, { note = it }) { pick -> act(JSONObject().put("action", "decide").put("pick", pick).put("note", note)) }
            if (message.isNotBlank()) Text(message, color = MaterialTheme.colorScheme.primary)
        }
        val events = t.optJSONArray("events").objects()
        if (events.isNotEmpty()) item { Text("Riwayat", style = MaterialTheme.typography.titleSmall) }
        items(events) { e ->
            Text(shortTime(e.optString("at")) + " · " + (ACTOR[e.optString("actor")] ?: e.optString("actor")) + " · " + e.optString("action") + (e.optString("note").takeIf { it.isNotBlank() }?.let { ": $it" } ?: ""),
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

/** Usulan perubahan PioCheck atau arahan bertentangan: hanya Owner yang memutuskan (server menolak yang lain). */
@Composable
private fun HeldTicket(t: JSONObject, me: String, busy: Boolean, note: String, onNote: (String) -> Unit, decide: (String) -> Unit) {
    val hold = t.optJSONObject("hold") ?: return
    val clash = hold.optString("type") == "konflik"
    Text(if (clash) "Dua arahan bertentangan:" else "Usulan perubahan dari PioCheck:", fontWeight = FontWeight.Bold)
    hold.optJSONArray("items").objects().forEachIndexed { index, item ->
        Card(Modifier.fillMaxWidth().padding(vertical = 4.dp), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant)) {
            Column(Modifier.padding(10.dp)) {
                Text((ACTOR[item.optString("actor")] ?: item.optString("actor")) + " · " + item.optString("action"), style = MaterialTheme.typography.labelMedium)
                Text(item.optString("text").ifBlank { "(tanpa catatan)" })
                if (me == "owner") TextButton(onClick = { decide(index.toString()) }, enabled = !busy) { Text(if (clash) "Pakai arahan ini" else "Setujui usulan") }
            }
        }
    }
    if (me == "owner") {
        OutlinedTextField(note, { onNote(it.take(2000)) }, label = { Text("Koreksi Owner (opsional)") }, modifier = Modifier.fillMaxWidth())
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedButton(onClick = { decide("koreksi") }, enabled = !busy && note.isNotBlank()) { Text("Pakai koreksi saya") }
            OutlinedButton(onClick = { decide("batal") }, enabled = !busy) { Text("Batalkan perubahan") }
        }
    } else Text("Menunggu putusan Owner.", color = MaterialTheme.colorScheme.onSurfaceVariant)
}
