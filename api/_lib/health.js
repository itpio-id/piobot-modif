// Cek kesehatan ringan untuk script cek kesehatan dan denyut healthchecks.io.
// Sengaja tidak menyentuh database atau env: hanya membuktikan server web hidup dan bisa menjawab.
module.exports = function health(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.setHeader("Allow", "GET, HEAD");
    return res.status(405).json({ error: "Method tidak didukung." });
  }
  return res.status(200).json({ ok: true, service: "piobot-web" });
};
