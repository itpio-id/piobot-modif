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

function clientIp(req) {
  const forwarded = req.headers["x-forwarded-for"];
  return String(Array.isArray(forwarded) ? forwarded[0] : forwarded || "unknown").split(",")[0].trim().slice(0, 80);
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

module.exports = { isLimited, clientIp, _memory: memory };
