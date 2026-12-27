package id.itpio.piobot.ui

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import id.itpio.piobot.Api
import id.itpio.piobot.ApiException
import org.json.JSONObject

private val WHO = mapOf("owner" to "Owner", "piocheck" to "PioCheck")

/**
 * Menu Laporan harian (keputusan Owner 4 Des 2026): ringkasan ditutup pukul 21.00 WIB, tanpa notifikasi berbunyi.
 * Tanda titik di menu muncul bila ada laporan yang belum dibuka (lihat MainActivity).
 */
@Composable
fun ReportScreen(api: Api, onSeen: (String) -> Unit) {
    var data by remember { mutableStateOf<JSONObject?>(null) }
    var day by remember { mutableStateOf(0) }
    var error by remember { mutableStateOf("") }
    LaunchedEffect(Unit) {
        try {
            val res = api.get("report")
            data = res
            res.optJSONArray("reports")?.optJSONObject(0)?.optString("id")?.let(onSeen)
        } catch (e: ApiException) { error = e.message ?: "Gagal memuat." }
    }
    val reports = data?.optJSONArray("reports").objects()
    LazyColumn(Modifier.fillMaxSize().padding(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        item {
            Text("Laporan harian", style = MaterialTheme.typography.titleLarge)
            Text("Ditutup tiap pukul 21.00 WIB. Tidak ada notifikasi berbunyi.", color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
            if (error.isNotBlank()) Text(error, color = MaterialTheme.colorScheme.error)
            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                reports.forEachIndexed { i, r -> FilterChip(selected = day == i, onClick = { day = i }, label = { Text(r.optString("id")) }) }
            }
        }
        val r = reports.getOrNull(day)
        if (r != null) {
            item {
                val c = r.optJSONObject("complaints") ?: JSONObject()
                val by = c.optJSONObject("byPriority") ?: JSONObject()
                Section("Keluhan pelanggan") {
                    Text("Total ${c.optInt("total")} · dijawab PioBot ${c.optInt("answeredByBot")}")
                    Text(listOf("urgent", "hard", "medium", "low").filter { by.has(it) }.joinToString(" · ") { (LEVEL_LABEL[it] ?: it) + " " + by.optInt(it) }.ifBlank { "Tidak ada." },
                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            item {
                Section("Pertanyaan kelas (PioLearn)") {
                    val k = r.optJSONObject("classes")
                    if (k == null) Text("Belum bisa dibaca.", color = MaterialTheme.colorScheme.onSurfaceVariant)
                    else {
                        Text((if (k.optBoolean("sebagian")) "Sedikitnya " else "") + "${k.optInt("total")} masuk · ${k.optInt("piolearn")} ditangani PioLearn · ${k.optInt("pengajar")} dijawab pengajar")
                        Text("${k.optInt("menunggu")} masih menunggu jawaban" + (if (k.optInt("mendesak") > 0) " · ${k.optInt("mendesak")} mendesak" else ""), color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
            item { ListSection("Draf siap ACC", r.optJSONArray("drafted").strings()) }
            item { ListSection("Selesai dikerjakan agen", r.optJSONArray("done").strings()) }
            item { ListSection("Gagal", r.optJSONArray("failed").strings()) }
            item { ListSection("Tugas baru", r.optJSONArray("created").strings()) }
            item {
                Section("Keputusan Owner dan PioCheck") {
                    val decisions = r.optJSONArray("decisions").objects()
                    if (decisions.isEmpty()) Text("Tidak ada.", color = MaterialTheme.colorScheme.onSurfaceVariant)
                    decisions.forEach { d -> Text("${WHO[d.optString("actor")] ?: d.optString("actor")} ${d.optString("text")}: ${d.optString("title")}", style = MaterialTheme.typography.bodySmall) }
                }
            }
        }
        item {
            Section("Masih menunggu manusia (saat ini)") {
                val waiting = data?.optJSONArray("waiting").objects()
                val held = data?.optJSONArray("held").objects()
                if (waiting.isEmpty() && held.isEmpty()) Text("Tidak ada.", color = MaterialTheme.colorScheme.onSurfaceVariant)
                waiting.forEach { Text("Menunggu ACC ${it.optInt("hours")} jam: ${it.optString("title")}", style = MaterialTheme.typography.bodySmall) }
                held.forEach { Text("Ditahan untuk Owner ${it.optInt("hours")} jam: ${it.optString("title")}", style = MaterialTheme.typography.bodySmall) }
            }
        }
    }
}

@Composable
private fun Section(title: String, content: @Composable () -> Unit) {
    Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant)) {
        Column(Modifier.padding(12.dp)) {
            Text(title, fontWeight = FontWeight.Bold)
            content()
        }
    }
}

@Composable
private fun ListSection(title: String, items: List<String>) {
    Section("$title (${items.size})") {
        if (items.isEmpty()) Text("Tidak ada.", color = MaterialTheme.colorScheme.onSurfaceVariant)
        items.forEach { Text("• $it", style = MaterialTheme.typography.bodySmall) }
    }
}
