package id.itpio.piobot.ui

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import id.itpio.piobot.Api
import id.itpio.piobot.ApiException
import id.itpio.piobot.PioApp
import kotlinx.coroutines.launch
import org.json.JSONObject

private val STATUS_TABS = listOf("perlu" to "Perlu ditangani", "bot" to "Dijawab PioBot", "selesai" to "Selesai")
private val WHO = mapOf("pelanggan" to "Pelanggan", "piobot" to "PioBot", "admin" to "Admin")

/** Kotak masuk keluhan. Aksi sama dengan /api/help/complaints; Urgent hanya Owner (server menolak PioCheck). */
@Composable
fun ComplaintsScreen(api: Api, owner: Boolean, openRef: String?, onOpened: () -> Unit) {
    val scope = rememberCoroutineScope()
    var status by remember { mutableStateOf("perlu") }
    var level by remember { mutableStateOf<String?>(null) }
    var items by remember { mutableStateOf<List<JSONObject>>(emptyList()) }
    var selected by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf("") }
    var loading by remember { mutableStateOf(false) }

    fun load() {
        loading = true
        scope.launch {
            try {
                items = api.complaints(status, level).objects(); error = ""
            } catch (e: ApiException) {
                error = e.message ?: "Gagal memuat."
            } finally { loading = false }
        }
    }
    LaunchedEffect(status, level) { load() }
    LaunchedEffect(Unit) { PioApp.refresh.collect { load() } }
    LaunchedEffect(openRef) {
        if (openRef != null) {
            status = "perlu"; level = null; selected = openRef; onOpened()
        }
    }

    val current = items.firstOrNull { it.optString("id") == selected }
    if (selected != null && current != null) {
        ComplaintDetail(api, current, owner, onBack = { selected = null }, onChanged = { load() })
        return
    }

    Column(Modifier.fillMaxSize().padding(horizontal = 12.dp)) {
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            STATUS_TABS.forEach { (key, label) -> FilterChip(selected = status == key, onClick = { status = key }, label = { Text(label) }) }
        }
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            FilterChip(selected = level == null, onClick = { level = null }, label = { Text("Semua") })
            (if (owner) listOf("urgent", "hard", "medium", "low") else listOf("hard", "medium", "low")).forEach { key ->
                FilterChip(selected = level == key, onClick = { level = key }, label = { Text(LEVEL_LABEL[key] ?: key) })
            }
        }
        if (error.isNotBlank()) Text(error, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(8.dp))
        if (selected != null && current == null && !loading) Text("Tiket tidak ada di daftar ini.", color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(8.dp))
        LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxSize()) {
            if (items.isEmpty() && !loading) item { Text("Tidak ada keluhan di sini.", color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(16.dp)) }
            items(items, key = { it.optString("id") }) { c ->
                val priority = c.optString("priority", "low").ifBlank { "low" }
                Card(
                    Modifier.fillMaxWidth().clickable { selected = c.optString("id") },
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant)
                ) {
                    Column(Modifier.padding(12.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(c.optString("code"), fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                            Pill(LEVEL_LABEL[priority] ?: priority, levelColor(priority))
                        }
                        Text(
                            listOf(c.optString("name").ifBlank { "Pengunjung" }, c.optString("service")).filter { it.isNotBlank() }.joinToString(" · ") + " · " + shortTime(c.optString("updated_at")),
                            color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall
                        )
                        val reason = c.optString("priority_reason").ifBlank { c.optString("escalation_reason") }
                        if (reason.isNotBlank() && reason != "null") Text(reason, style = MaterialTheme.typography.bodySmall, maxLines = 2)
                    }
                }
            }
        }
    }
}

@Composable
private fun ComplaintDetail(api: Api, c: JSONObject, owner: Boolean, onBack: () -> Unit, onChanged: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var reply by remember { mutableStateOf("") }
    var message by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var menu by remember { mutableStateOf(false) }
    val id = c.optString("id")
    val priority = c.optString("priority", "low").ifBlank { "low" }
    val whatsapp = c.optString("whatsapp").takeIf { it.isNotBlank() && it != "null" }

    fun act(body: JSONObject, done: String) {
        busy = true
        scope.launch {
            try {
                api.post("complaints", body.put("id", id)); message = done; reply = ""; onChanged()
            } catch (e: ApiException) {
                message = e.message ?: "Gagal."
            } finally { busy = false }
        }
    }

    LazyColumn(Modifier.fillMaxSize().padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item {
            TextButton(onClick = onBack) { Text("← Kembali") }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(c.optString("code"), style = MaterialTheme.typography.titleLarge, modifier = Modifier.weight(1f))
                Pill(LEVEL_LABEL[priority] ?: priority, levelColor(priority))
            }
            Text(listOf(c.optString("name"), c.optString("service")).filter { it.isNotBlank() && it != "null" }.joinToString(" · "), color = MaterialTheme.colorScheme.onSurfaceVariant)
            val reason = c.optString("priority_reason").ifBlank { c.optString("escalation_reason") }
            if (reason.isNotBlank() && reason != "null") Text("Alasan: $reason", style = MaterialTheme.typography.bodySmall)
        }
        items(c.optJSONArray("messages").objects()) { m ->
            Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant)) {
                Column(Modifier.padding(10.dp)) {
                    Text(WHO[m.optString("role")] ?: m.optString("role"), fontWeight = FontWeight.Bold, style = MaterialTheme.typography.labelMedium)
                    Text(m.optString("content"))
                }
            }
        }
        item {
            if (whatsapp != null) {
                OutlinedButton(onClick = { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://wa.me/$whatsapp"))) }, modifier = Modifier.fillMaxWidth()) { Text("Buka WA pelanggan") }
            } else Text("WhatsApp belum diberikan pelanggan.", color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
            Spacer(Modifier.height(8.dp))
            if (c.optString("status") != "selesai") {
                OutlinedTextField(reply, { reply = it.take(2000) }, label = { Text("Balasan Admin (tampil di chat pelanggan)") }, modifier = Modifier.fillMaxWidth(), minLines = 3)
                Spacer(Modifier.height(8.dp))
                Button(onClick = { act(JSONObject().put("action", "balas").put("message", reply.trim()), "Balasan terkirim.") }, enabled = !busy && reply.isNotBlank(), modifier = Modifier.fillMaxWidth()) { Text("Kirim balasan") }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(onClick = { act(JSONObject().put("action", "selesai"), "Tiket ditutup.") }, enabled = !busy) { Text("Selesai") }
                    if (c.optString("status") == "menunggu_admin") {
                        OutlinedButton(onClick = { act(JSONObject().put("action", "kembalikan"), "Dikembalikan ke PioBot.") }, enabled = !busy) { Text("Kembalikan ke PioBot") }
                    }
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    TextButton(onClick = { menu = true }, enabled = !busy) { Text("Ubah prioritas (${LEVEL_LABEL[priority]})") }
                    DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                        (if (owner) listOf("urgent", "hard", "medium", "low") else listOf("hard", "medium", "low")).forEach { l ->
                            DropdownMenuItem(text = { Text(LEVEL_LABEL[l] ?: l) }, onClick = { menu = false; act(JSONObject().put("action", "prioritas").put("priority", l), "Prioritas diubah.") })
                        }
                    }
                }
            }
            if (message.isNotBlank()) Text(message, color = MaterialTheme.colorScheme.primary)
        }
    }
}
