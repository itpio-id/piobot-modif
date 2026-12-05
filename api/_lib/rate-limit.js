// Batas permintaan per key. Utama: hitungan di Supabase (tahan restart dan berlaku di semua instance).
// Cadangan: hitungan di memori bila Supabase belum disetel atau gagal, supaya batas tetap ada.
const integrations = require("./integrations");

const memory = new Map();

function memoryHits(key, windowMs, now) {
  const record = memory.get(key);
  if (!record || now - record.startedAt >= windowMs) {
    memory.set(key, { startedAt: now, hits: 1 });
  } else {
    record.hits += 1;
  }
  if (memory.size > 5000) {
    for (const [k, value] of memory) if (now - value.startedAt >= windowMs) memory.delete(k);
  }
  return memory.get(key).hits;
}

// IP pengunjung untuk pembatas login/chat (spec R3).
// Di server, Caddy satu-satunya pintu masuk dan MENIMPA X-Forwarded-For dengan IP asli pengunjung
// (`header_up X-Forwarded-For {remote_host}` di deploy/ec2/Caddyfile), jadi header berisi satu IP.
// Aturan di sini tetap aman bila ada proxy yang MENAMBAH (bukan menimpa) header, mis. Cloudflare Tunnel
// di cadangan PC: nilai paling kanan adalah yang ditulis proxy terdekat, nilai di kirinya bisa dipalsukan
// pengirim. Header hanya dipercaya bila koneksi datang dari proxy di jaringan lokal/privat (Caddy,
// cloudflared, laptop). Bila port web tidak sengaja terbuka ke internet, IP koneksi langsung yang dipakai.
function normalizeIp(value) {
  const ip = String(value || "").trim();
  return ip.startsWith("::ffff:") && ip.includes(".") ? ip.slice(7) : ip;
}

function isPrivatePeer(ip) {
  if (!ip) return false;
  if (ip === "::1" || /^127\./.test(ip)) return true;
  if (/^10\./.test(ip) || /^192\.168\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return true;
  if (/^169\.254\./.test(ip) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip)) return true;
  return /^f[cd][0-9a-f]{2}:/i.test(ip) || /^fe80:/i.test(ip);
}

function clientIp(req) {
  const header = req.headers && req.headers["x-forwarded-for"];
  const hops = [].concat(header || []).join(",").split(",").map(part => part.trim()).filter(Boolean);
  const nearest = hops.length ? hops[hops.length - 1] : "";
  const peer = normalizeIp(req.socket && req.socket.remoteAddress);
  // Tanpa info koneksi, atau di Vercel (yang menimpa header itu sendiri), header dipakai apa adanya.
  const trustHeader = !peer || Boolean(process.env.VERCEL) || isPrivatePeer(peer);
  return ((trustHeader && nearest) || peer || "unknown").slice(0, 80);
}

async function isLimited(key, { limit, windowMs }) {
  const now = Date.now();
  const cfg = integrations.supabaseConfig();
  if (cfg.url && cfg.key) {
    try {
      const hits = await integrations.supabaseRequest("rpc/piobot_rate_hit", {
        method: "POST",
        body: JSON.stringify({ p_key: String(key).slice(0, 200), p_window_seconds: Math.max(1, Math.round(windowMs / 1000)) })
      });
      if (Number.isFinite(Number(hits))) return Number(hits) > limit;
    } catch {}
  }
  return memoryHits(key, windowMs, now) > limit;
}

module.exports = { isLimited, clientIp, isPrivatePeer, _memory: memory };
