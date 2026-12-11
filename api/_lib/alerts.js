// Alert error aplikasi (tiket migrasi 12): Owner tahu bila sesuatu gagal di dalam aplikasi, bukan hanya saat server mati.
//   - Workflow n8n gagal → workflow error bersama (pbErrorAlert0001) menyimpan alert lewat RPC piobot_agent_alert.
//   - Error chat/API berulang (≥3 dalam 10 menit per sumber) → satu alert, lalu diam 60 menit untuk sumber itu.
//   - Tiket agen yang berakhir failed sudah dikabarkan sekali oleh cron pengingat (notifyTickets), tidak diulang di sini.
// Cron pengingat (tiap menit) mengirim alert yang belum terkirim ke HP Owner lewat aplikasi Android, satu kali per alert.
const integrations = require("./integrations");
const fcm = require("./app/fcm");

const WINDOW_MS = 10 * 60_000;
const THRESHOLD = 3;
const COOLDOWN_MS = 60 * 60_000;
const recent = new Map(); // sumber → { times: [ms], quietUntil: ms }

// Buang apa pun yang bisa berupa rahasia atau data pribadi sebelum disimpan/dikirim.
function clean(value, max = 300) {
  return String(value == null ? "" : value)
    .replace(/(bearer|basic)\s+[^\s"']+/gi, "$1 [disembunyikan]")
    .replace(/\b(api[_-]?key|apikey|token|secret|password|sandi|authorization|key)\b\s*[=:]\s*[^\s,;&"']+/gi, "$1=[disembunyikan]")
    .replace(/\beyJ[\w-]+\.[\w-]+(\.[\w-]+)?/g, "[token]")
    .replace(/\b(sk|pk|rk|sb)[-_][\w-]{8,}/gi, "[kunci]")
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[email]")
    .replace(/\b[A-Za-z0-9+/_-]{32,}={0,2}/g, "[rahasia]")
    .replace(/(\+?\d[\d\s().-]{8,}\d)/g, "[nomor]")
    .replace(/\?[^\s]*/g, "?…")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

const LABEL = { chat: "Chat PioBot", api: "API PioBot" };

async function save(alert) {
  await integrations.supabaseRequest("piobot_system_alerts?on_conflict=dedupe_key", {
    method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
    body: JSON.stringify(alert)
  });
}

// Catat satu error. Mengembalikan alert yang dibuat (untuk tes) atau null. Tidak pernah melempar error.
function recordError(source, code, options = {}) {
  const now = options.now ? options.now.getTime() : Date.now();
  const kind = source === "chat" ? "chat" : "api";
  const where = clean(options.where || "", 60);
  const bucket = kind + (where ? ":" + where : "");
  const state = recent.get(bucket) || { times: [], quietUntil: 0 };
  state.times = state.times.filter(t => now - t < WINDOW_MS).concat(now);
  recent.set(bucket, state);
  if (state.times.length < (options.threshold || THRESHOLD) || now < state.quietUntil) return null;
  state.quietUntil = now + COOLDOWN_MS;
  const hour = new Date(now).toISOString().slice(0, 13);
  const alert = {
    dedupe_key: `${bucket}:${hour}`,
    source: kind,
    title: `${LABEL[kind]}${where ? " " + where : ""} gagal berulang`,
    detail: clean(`${state.times.length} kali dalam 10 menit. Kode terakhir: ${code || "tidak diketahui"}.`)
  };
  state.times = [];
  Promise.resolve()
    .then(() => (options.save || save)(alert))
    .catch(error => console.error("Alert gagal disimpan", error && error.status || error && error.name || "unknown"));
  return alert;
}

function jakartaTime(value) {
  const date = value ? new Date(value) : new Date();
  return date.toLocaleString("id-ID", { timeZone: "Asia/Jakarta", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) + " WIB";
}

// Kirim alert yang belum terkirim (24 jam terakhir) ke HP Owner. Alert ditandai terkirim hanya bila sampai ke
// minimal satu HP, jadi alert tidak hilang saat HP Owner belum terdaftar.
async function notifyAlerts(appDevices, now = new Date(), options = {}) {
  const owners = (appDevices || []).filter(device => device.role === "owner");
  if (!owners.length) return 0;
  const request = options.request || integrations.supabaseRequest;
  let rows;
  try {
    rows = await request("piobot_system_alerts?select=id,source,title,detail,hits,created_at,last_at&notified_at=is.null"
      + "&created_at=gt." + encodeURIComponent(new Date(now.getTime() - 86400_000).toISOString()) + "&order=created_at.asc&limit=10") || [];
  } catch (error) {
    if (error && [400, 404].includes(error.status)) return 0; // piobot_alerts.sql belum dijalankan
    throw error;
  }
  const deliver = options.deliver || fcm.deliver;
  let sent = 0;
  for (const row of rows) {
    const extra = Number(row.hits) > 1 ? ` · terjadi ${row.hits} kali, terakhir ${jakartaTime(row.last_at)}` : "";
    const count = await deliver({
      key: "alert:" + row.id, kind: "alert", priority: "owner",
      title: "PioBot · " + clean(row.title, 120),
      body: `${clean(row.detail, 400)}\n${jakartaTime(row.created_at)}${extra}`,
      ref: row.id, tag: "alert-" + row.source
    }, { devices: owners, now });
    if (!count) continue;
    await request("piobot_system_alerts?id=eq." + row.id, {
      method: "PATCH", headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ notified_at: now.toISOString() })
    });
    sent += 1;
  }
  return sent;
}

module.exports = { clean, recordError, notifyAlerts, WINDOW_MS, THRESHOLD, COOLDOWN_MS, _reset: () => recent.clear() };
