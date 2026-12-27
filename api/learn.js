// PioLearn untuk halaman member itpio.id: POST { id } dari browser member (Authorization: token login itpio.id)
// menjawab satu pertanyaan yang sudah tersimpan. Yang tertunda dikerjakan jadwal api/cron/reminders.js.
// Isi pertanyaan tidak pernah diambil dari kiriman browser, hanya dari database itpio.id.
const store = require("./_lib/learn/store");
const pengajar = require("./_lib/learn/pengajar");
const rateLimit = require("./_lib/rate-limit");
const { isProduction } = require("./_lib/public-url");
const alerts = require("./_lib/alerts");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ASAL = new Set(["https://www.itpio.id", "https://itpio.id"]);

function asalBoleh(asal) {
  return ASAL.has(asal) || (!isProduction() && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(asal));
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const asal = String(req.headers.origin || "");
  res.setHeader("Vary", "Origin");
  if (asalBoleh(asal)) {
    res.setHeader("Access-Control-Allow-Origin", asal);
    res.setHeader("Access-Control-Allow-Headers", "authorization, content-type");
    res.setHeader("Access-Control-Allow-Methods", "POST");
    res.setHeader("Access-Control-Max-Age", "3600");
  }
  if (req.method === "OPTIONS") { res.statusCode = asalBoleh(asal) ? 204 : 403; return res.end(); }

  if (req.method !== "POST") return res.status(405).json({ error: "Method tidak didukung." });
  if (!asalBoleh(asal)) return res.status(403).json({ error: "Asal permintaan tidak dikenal." });
  if (!store.siap()) return res.status(503).json({ error: "PioLearn belum disetel." });
  const id = String(req.body?.id || ""), token = /^Bearer ([A-Za-z0-9._-]{20,4096})$/.exec(String(req.headers.authorization || ""))?.[1];
  if (!UUID.test(id)) return res.status(400).json({ error: "Pertanyaan tidak valid." });
  if (!token) return res.status(401).json({ error: "Masuk dulu sebagai member." });
  if (await rateLimit.isLimited("learn:" + rateLimit.clientIp(req), { limit: 60, windowMs: 60 * 60_000 })) return res.status(429).json({ error: "Terlalu banyak pertanyaan. Coba lagi nanti." });
  try {
    if (!await store.milik(token, id)) return res.status(404).json({ error: "Pertanyaan tidak ditemukan." });
    const hasil = await store.proses(id);
    // Diteruskan ke pengajar: kabari HP sekarang. Bila gagal, jadwal pengingat mengulanginya.
    if (hasil && hasil.alih) pengajar.kabari().catch(error => console.error("PioLearn notice failed", error && (error.status || error.name) || "unknown"));
    // 202: pertanyaan aman tersimpan dan akan dicoba lagi oleh antrean.
    return hasil ? res.status(200).json({ ok: true }) : res.status(202).json({ ok: false });
  } catch (error) {
    if (error && (error.status === 401 || error.status === 403)) return res.status(401).json({ error: "Sesi member sudah habis. Masuk lagi." });
    console.error("PioLearn failed", error && (error.status || error.name) || "unknown");
    try { alerts.recordError("api", String(error && (error.status || error.name) || ""), { where: "learn" }); } catch {}
    return res.status(502).json({ error: "PioLearn sedang bermasalah." });
  }
};
