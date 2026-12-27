// POST /api/docs/export { format, content } -> file unduhan dari balasan chat.
const auth = require("./auth");
const rateLimit = require("./rate-limit");
const documents = require("./documents");

const MAX_CONTENT_CHARS = 60000;

module.exports = async function exportDocument(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method tidak didukung." });
  }
  const session = await auth.requireRole(req, res, ["owner", "staff", "customer"]);
  if (!session) return;
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const format = String(body.format || "").toLowerCase();
  // Penanda tahap PioLearn di baris pertama hanya untuk server, bukan isi dokumen.
  const content = typeof body.content === "string" ? body.content.replace(/^[\s*#_>`]*PioLearn\s*[·•\-|:]\s*(?:PLScan|PLBuild|Simpan)[^\n]*\n?/i, "").trim() : "";
  if (!Object.hasOwn(documents.FORMATS, format)) return res.status(400).json({ error: "Pilih format PDF, DOCX, HTML, TXT, atau MD." });
  if (!content) return res.status(400).json({ error: "Isi dokumen kosong." });
  if (content.length > MAX_CONTENT_CHARS) return res.status(413).json({ error: "Isi dokumen terlalu panjang (maksimal 60.000 karakter)." });
  if (await rateLimit.isLimited(`docs:${session.role}:${session.email || session.username}`, { limit: 20, windowMs: 60_000 })) {
    return res.status(429).json({ error: "Terlalu banyak file dalam satu menit. Tunggu sebentar lalu coba lagi." });
  }
  const title = documents.documentTitle(content);
  let file;
  try {
    file = await documents.render(format, content, title);
  } catch (error) {
    console.error("Document export failed", format, error && error.name || "Error");
    return res.status(500).json({ error: "File gagal dibuat. Coba format lain." });
  }
  res.setHeader("Content-Type", documents.FORMATS[format]);
  res.setHeader("Content-Disposition", `attachment; filename="${documents.fileName(title, format)}"`);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.statusCode = 200;
  return res.end(file);
};
