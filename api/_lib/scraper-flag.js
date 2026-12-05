// Penanda fitur scraper marketplace (Tokopedia/Shopee): SCRAPER_ENABLED=1 menyalakan, 0 mematikan.
// Bila tidak diisi: nyala di laptop dan Vercel (perilaku lama), mati di server produksi (NODE_ENV=production).
const { isProduction } = require("./public-url");

function scraperEnabled(env = process.env) {
  const value = String(env.SCRAPER_ENABLED || "").trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(value)) return true;
  if (["0", "false", "no", "off"].includes(value)) return false;
  return !isProduction(env) || env.VERCEL === "1";
}

// Jawab permintaan dengan "belum tersedia di server" bila scraper mati. Mengembalikan true bila sudah dijawab.
function answerWhenScraperOff(req, res, marketplace) {
  if (scraperEnabled()) return false;
  res.setHeader("Cache-Control", "no-store");
  const message = `Fitur riset harga ${marketplace} belum tersedia di server.`;
  if (req.method === "GET") {
    res.status(200).json({ configured: false, available: false, readOnly: true, remote: false, localOnly: false, provider: marketplace, message });
  } else {
    res.status(503).json({ error: message, available: false });
  }
  return true;
}

module.exports = { answerWhenScraperOff, scraperEnabled };
