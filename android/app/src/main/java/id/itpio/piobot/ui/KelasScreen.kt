package id.itpio.piobot.ui

import android.content.Intent
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Checkbox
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
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import id.itpio.piobot.Api
import id.itpio.piobot.ApiException
import id.itpio.piobot.PioApp
import kotlinx.coroutines.launch
import org.json.JSONObject

private const val PANEL_ADMIN = "https://www.itpio.id/member/admin?tab=tanya"

/**
 * Pertanyaan member kelas itpio.id yang tidak terjawab PioLearn. Nama dan email member tidak dikirim ke HP;
 * Owner membukanya di panel admin bila perlu. Hak dan usulan jawaban diatur server (api/_lib/learn/pengajar.js).
 */
@Composable
fun KelasScreen(api: Api, owner: Boolean, openRef: String?, edit: Boolean, onOpened: () -> Unit) {
    val scope = rememberCoroutineScope()
    var status by remember { mutableStateOf("perlu") }
    var items by remember { mutableStateOf<List<JSONObject>>(emptyList()) }
    var proposals by remember { mutableStateOf(0) }
    var selected by remember { mutableStateOf<JSONObject?>(null) }
    var startEdit by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    var loading by remember { mutableStateOf(false) }

    fun load() {
        val wanted = status
        loading = true
        scope.launch {
            try {
                val result = api.kelas(wanted)
                if (wanted == status) { items = result.optJSONArray("items").objects(); proposals = result.optInt("usulan"); error = "" }
            } catch (e: ApiException) {
                if (wanted == status) error = e.message ?: "Gagal memuat."
            } finally { if (wanted == status) loading = false }
        }
    }
    LaunchedEffect(status) { load() }
    LaunchedEffect(Unit) { PioApp.refresh.collect { load() } }
    LaunchedEffect(openRef, edit) {
        val ref = openRef ?: return@LaunchedEffect
        if (ref.isNotBlank()) {
            try {
                val found = api.kelas("perlu", ref).optJSONArray("items").objects().firstOrNull()
                startEdit = edit
                selected = found
                error = if (found == null) "Pertanyaan sudah dihapus member." else ""
            } catch (e: ApiException) { error = e.message ?: "Gagal membuka pertanyaan." }
        }
        onOpened()
    }

    val close = { selected = null; startEdit = false; load() }
    selected?.let { current ->
        BackHandler { close() }
        if (current.has("jawab")) ProposalDetail(api, current, onBack = close)
        else QuestionDetail(api, current, owner, startEdit, onBack = close)
        return
    }

    Column(Modifier.fillMaxSize().padding(horizontal = 12.dp)) {
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            val tabs = listOf("perlu" to "Perlu dijawab", "piolearn" to "Dijawab PioLearn", "selesai" to "Selesai") +
                if (owner) listOf("usulan" to if (proposals > 0) "Usulan ($proposals)" else "Usulan") else emptyList()
            tabs.forEach { (key, label) -> FilterChip(selected = status == key, onClick = { if (status != key) { status = key; items = emptyList() } }, label = { Text(label) }) }
        }
        if (status == "usulan") Text("Jawaban pengajar yang akan dipakai PioLearn untuk pertanyaan serupa, setelah kamu setujui.", color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(vertical = 4.dp))
        if (error.isNotBlank()) Text(error, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(8.dp))
        LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxSize()) {
            if (items.isEmpty() && !loading && error.isBlank()) item {
                Text(
                    when (status) { "perlu" -> "Semua pertanyaan kelas sudah dijawab."; "usulan" -> "Tidak ada usulan jawaban."; else -> "Belum ada pertanyaan di sini." },
                    color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(16.dp)
                )
            }
            items(items, key = { it.optString("id") }) { q ->
                Card(Modifier.fillMaxWidth().clickable { startEdit = false; selected = q }, colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant)) {
                    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(q.optString("nama_kelas"), fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                            Marks(q)
                        }
                        Text(q.optString("tanya"), maxLines = 3, overflow = TextOverflow.Ellipsis)
                        Text(
                            listOf(q.optString("topik"), q.optString("oleh").let { if (it.isBlank()) "" else "Dijawab $it" }, shortTime(q.optString("dibuat"))).filter { it.isNotBlank() }.joinToString(" · "),
                            color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall, maxLines = 2, overflow = TextOverflow.Ellipsis
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun Marks(q: JSONObject) {
    if (!q.optBoolean("perlu")) return
    if (q.optBoolean("mendesak")) Pill("Mendesak", MaterialTheme.colorScheme.error)
    else if (q.optBoolean("diminta")) Pill("Diminta member", MaterialTheme.colorScheme.tertiary)
}

@Composable
private fun Block(title: String, text: String, note: String = "", highlight: Boolean = false) {
    Card(Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = if (highlight) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceVariant)) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(title, fontWeight = FontWeight.Bold, style = MaterialTheme.typography.labelMedium)
            SelectionContainer { Text(text) }
            if (note.isNotBlank()) Text(note, style = MaterialTheme.typography.bodySmall)
        }
    }
}

@Composable
private fun QuestionDetail(api: Api, q: JSONObject, owner: Boolean, startEdit: Boolean, onBack: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val id = q.optString("id")
    val answered = q.optString("jawaban")
    var draft by remember(id) { mutableStateOf(q.optString("draf")) }
    var editing by remember(id) { mutableStateOf(startEdit || (answered.isBlank() && draft.isBlank())) }
    var text by remember(id) { mutableStateOf(if (startEdit) draft else "") }
    var propose by remember(id) { mutableStateOf(false) }
    var message by remember(id) { mutableStateOf("") }
    var busy by remember(id) { mutableStateOf("") }

    fun send(answer: String) {
        busy = "kirim"
        scope.launch {
            try {
                val result = api.post("kelas", JSONObject().put("action", "jawab").put("id", id).put("jawaban", answer).put("lama", answered).put("simpan", propose))
                PioApp.inAppNotices.tryEmit(result.optString("message").ifBlank { "Jawaban terkirim ke member." })
                onBack()
            } catch (e: ApiException) { message = e.message ?: "Gagal mengirim." } finally { busy = "" }
        }
    }
    fun makeDraft() {
        busy = "draf"; message = ""
        scope.launch {
            try { draft = api.kelasDraf(id); editing = false } catch (e: ApiException) { message = e.message ?: "Draf belum jadi." } finally { busy = "" }
        }
    }

    LazyColumn(Modifier.fillMaxSize().padding(horizontal = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item {
            TextButton(onClick = onBack) { Text("← Kembali") }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Kelas " + q.optString("nama_kelas"), style = MaterialTheme.typography.titleLarge, modifier = Modifier.weight(1f))
                Marks(q)
            }
            Text(listOf(q.optString("topik"), shortTime(q.optString("dibuat"))).filter { it.isNotBlank() }.joinToString(" · "), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
        }
        items(q.optJSONArray("riwayat").objects()) { h -> Block("Sebelumnya: " + h.optString("tanya"), h.optString("jawab").ifBlank { "(belum dijawab)" }) }
        item { Block("Pertanyaan member", q.optString("tanya"), if (q.optBoolean("diminta")) "Member meminta jawaban pengajar." else "") }
        if (q.optString("piolearn").isNotBlank()) item {
            Block(
                if (q.optString("jenis") == "alih") "PioLearn meneruskan ke pengajar" else "Jawaban PioLearn yang dilihat member",
                q.optString("piolearn"), q.optString("alasan").let { if (it.isBlank()) "" else "Alasan: $it" }
            )
        }
        if (answered.isNotBlank()) item { Block("Jawaban ${q.optString("oleh").ifBlank { "pengajar" }}", answered, shortTime(q.optString("dijawab"))) }
        item {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (draft.isNotBlank() && answered.isBlank() && !editing) {
                    Block("Draf jawaban, periksa dulu", draft, highlight = true)
                    if (q.optBoolean("bisa_disimpan")) ProposeBox(propose, owner) { propose = it }
                    Button(onClick = { send(draft) }, enabled = busy.isEmpty(), modifier = Modifier.fillMaxWidth()) { Text(if (busy == "kirim") "Mengirim..." else "Kirim draf") }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedButton(onClick = { text = draft; editing = true }, enabled = busy.isEmpty(), modifier = Modifier.weight(1f)) { Text("Ubah") }
                        OutlinedButton(onClick = { text = ""; editing = true }, enabled = busy.isEmpty(), modifier = Modifier.weight(1f)) { Text("Tulis sendiri") }
                    }
                } else if (answered.isNotBlank() && !editing) {
                    OutlinedButton(onClick = { text = answered; editing = true }, modifier = Modifier.fillMaxWidth()) { Text("Perbaiki jawaban") }
                } else {
                    OutlinedTextField(text, { text = it.take(4000) }, label = { Text("Jawaban untuk member") }, modifier = Modifier.fillMaxWidth(), minLines = 4)
                    if (q.optBoolean("bisa_disimpan")) ProposeBox(propose, owner) { propose = it }
                    Button(onClick = { send(text.trim()) }, enabled = busy.isEmpty() && text.isNotBlank() && text.trim() != answered, modifier = Modifier.fillMaxWidth()) { Text(if (busy == "kirim") "Mengirim..." else "Kirim jawaban") }
                    if (draft.isNotBlank() && answered.isBlank()) TextButton(onClick = { editing = false }, enabled = busy.isEmpty()) { Text("Kembali ke draf") }
                    else if (answered.isBlank() && q.optBoolean("bisa_disimpan")) OutlinedButton(onClick = { makeDraft() }, enabled = busy.isEmpty(), modifier = Modifier.fillMaxWidth()) { Text(if (busy == "draf") "PioLearn sedang menulis..." else "Buatkan draf") }
                }
                if (message.isNotBlank()) Text(message, color = MaterialTheme.colorScheme.error)
                if (owner) TextButton(onClick = { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(PANEL_ADMIN))) }) { Text("Lihat data member di panel admin") }
            }
        }
    }
}

@Composable
private fun ProposeBox(checked: Boolean, owner: Boolean, onChange: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth().toggleable(value = checked, role = Role.Checkbox, onValueChange = onChange).padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Checkbox(checked = checked, onCheckedChange = null)
        Text(
            if (owner) "Pakai juga untuk pertanyaan serupa (diperiksa lagi di Usulan)" else "Usulkan untuk pertanyaan serupa (menunggu Owner)",
            style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(start = 8.dp)
        )
    }
}

/** Hanya Owner. Pertanyaan dan jawaban bisa dirapikan sebelum menjadi pengetahuan PioLearn. */
@Composable
private fun ProposalDetail(api: Api, u: JSONObject, onBack: () -> Unit) {
    val scope = rememberCoroutineScope()
    val id = u.optString("id")
    var question by remember(id) { mutableStateOf(u.optString("tanya")) }
    var answer by remember(id) { mutableStateOf(u.optString("jawab")) }
    var message by remember(id) { mutableStateOf("") }
    var busy by remember(id) { mutableStateOf(false) }

    fun act(action: String) {
        busy = true
        scope.launch {
            try {
                val result = api.post("kelas", JSONObject().put("action", action).put("id", id).put("tanya", question.trim()).put("jawaban", answer.trim()))
                PioApp.inAppNotices.tryEmit(result.optString("message"))
                onBack()
            } catch (e: ApiException) { message = e.message ?: "Gagal." } finally { busy = false }
        }
    }

    LazyColumn(Modifier.fillMaxSize().padding(horizontal = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                TextButton(onClick = onBack) { Text("← Kembali") }
                Text("Usulan kelas " + u.optString("nama_kelas"), style = MaterialTheme.typography.titleLarge)
                Text("Hapus nama, nomor, atau cerita pribadi member sebelum menyetujui. Semua member kelas ini bisa menerima jawabannya.", color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
                OutlinedTextField(question, { question = it.take(500) }, label = { Text("Pertanyaan") }, modifier = Modifier.fillMaxWidth(), minLines = 2)
                OutlinedTextField(answer, { answer = it.take(2000) }, label = { Text("Jawaban") }, modifier = Modifier.fillMaxWidth(), minLines = 4)
                Button(onClick = { act("setujui") }, enabled = !busy && question.trim().length >= 5 && answer.isNotBlank(), modifier = Modifier.fillMaxWidth()) { Text("Setujui") }
                OutlinedButton(onClick = { act("tolak") }, enabled = !busy, modifier = Modifier.fillMaxWidth()) { Text("Tolak usulan") }
                if (message.isNotBlank()) Text(message, color = MaterialTheme.colorScheme.error)
            }
        }
    }
}
