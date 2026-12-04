// Laporan harian PioBot (blueprint: laporan operasional + keputusan/delegasi ke Owner dan PioCheck).
// Satu laporan = 24 jam yang ditutup pukul 21.00 WIB. Disimpan sebagai riwayat tiket (tidak ada tabel baru)
// dan dibuka sendiri di menu Laporan harian, tanpa notifikasi berbunyi (keputusan Owner 4 Des 2026).
const DAY = 86400000;
const WIB = 7 * 3600000;
const CLOSE_HOUR = 21;

// Waktu tutup laporan terakhir yang sudah lewat (ms UTC).
function lastClose(now) {
  const local = new Date(now.getTime() + WIB);
  const close = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), CLOSE_HOUR) - WIB;
  return close <= now.getTime() ? close : close - DAY;
}

const DECISION = { "acc:approve": "ACC", "acc:revise": "minta revisi", "acc:reject": "menolak", arahan: "memberi arahan", create: "menugaskan" };

function dailyReport({ tickets, events, complaints, role, now = new Date(), days = 7 }) {
  const byId = new Map((tickets || []).map(t => [t.id, t]));
  const title = id => (byId.get(id) || {}).title || "Tiket " + String(id).slice(0, 8);
  const latest = lastClose(now);
  const reports = [];
  for (let i = 0; i < days; i += 1) {
    const end = latest - i * DAY;
    const start = end - DAY;
    const inside = iso => { const t = Date.parse(iso); return t > start && t <= end; };
    const rows = (events || []).filter(e => inside(e.created_at));
    const decisions = rows.filter(e => ["owner", "piocheck"].includes(e.actor)).map(e => ({
      actor: e.actor,
      text: DECISION[e.action] || (e.action.startsWith("putusan:") ? "memutuskan" : e.action.startsWith("tahan:") ? (e.action === "tahan:konflik" ? "memberi arahan yang bertentangan" : "mengusulkan perubahan") : e.action === "penerima" ? "mengubah daftar penerima" : e.action),
      title: title(e.ticket_id), note: e.note || "", at: e.created_at
    }));
    const pick = action => [...new Set(rows.filter(e => e.action === action).map(e => e.ticket_id))].map(title);
    // PioCheck tidak menerima keluhan Urgent (hanya Owner).
    const seen = (complaints || []).filter(c => inside(c.created_at) && (role === "owner" || c.priority !== "urgent"));
    const count = list => list.reduce((m, c) => (m[c.priority || "low"] = (m[c.priority || "low"] || 0) + 1, m), {});
    reports.push({
      id: new Date(end + WIB).toISOString().slice(0, 10),
      from: new Date(start).toISOString(),
      to: new Date(end).toISOString(),
      drafted: pick("report:awaiting_acc"),
      done: pick("report:done"),
      failed: pick("report:failed"),
      created: pick("create"),
      decisions,
      complaints: { total: seen.length, byPriority: count(seen), answeredByBot: seen.filter(c => (c.priority || "low") === "low").length }
    });
  }
  // Keadaan saat laporan dibuka: yang masih menunggu manusia.
  const waiting = (tickets || []).filter(t => t.status === "awaiting_acc");
  const held = (tickets || []).filter(t => t.status === "ditahan_owner");
  const age = t => Math.max(0, Math.floor((now.getTime() - Date.parse(t.updated_at || t.created_at)) / 3600000));
  const list = rows => rows.map(t => ({ title: t.title, kind: t.kind, hours: age(t) })).sort((a, b) => b.hours - a.hours);
  return { reports, waiting: list(waiting), held: list(held) };
}

module.exports = { dailyReport, lastClose };
