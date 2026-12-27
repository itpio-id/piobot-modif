const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const zlib = require("node:zlib");

const authPath = require.resolve("../api/_lib/auth");
let session = { role: "owner", email: "owner@uji.local" };
const realAuth = require(authPath);
require.cache[authPath].exports = { ...realAuth, verifyAuth: async () => session,
  requireRole: async (req, res, roles) => (session && roles.includes(session.role) ? session : (res.status(401).json({ error: "Masuk dulu." }), null)) };
const rateLimit = require("../api/_lib/rate-limit");
rateLimit.isLimited = async () => false;
const documents = require("../api/_lib/documents");
const chat = require("../api/chat");
const exportDocument = require("../api/_lib/docs-export");

const SAMPLE = "# Penawaran Servis → 2027 🚀\n\nHalo **Kak**, ini *contoh* [situs](https://www.itpio.id) dan [jahat](javascript:alert(1)).\n\n## Rincian\n\n1. Cek unit\n   - Baterai\n2. Ganti SSD\n\n| Barang | Harga |\n|---|---|\n| SSD & RAM | Rp500.000 |\n\n```\nkode <b>\n```\n\n<script>alert(1)</script>\n\n> Catatan\n";

function reqRes(body, method = "POST") {
  const res = new EventEmitter();
  Object.assign(res, { statusCode: 200, headers: {}, headersSent: false, destroyed: false, payload: null, body: null,
    setHeader(k, v) { res.headers[k.toLowerCase()] = v; return res; }, getHeader(k) { return res.headers[k.toLowerCase()]; },
    status(code) { res.statusCode = code; return res; }, json(value) { res.payload = value; return res; },
    write() { return true; }, end(value) { res.body = value; return res; } });
  return { req: { method, headers: {}, body }, res };
}

// Isi word/document.xml dari buffer DOCX.
function docxXml(buffer) {
  for (let at = buffer.indexOf("PK\x01\x02", 0, "latin1"); at >= 0; at = buffer.indexOf("PK\x01\x02", at + 4, "latin1")) {
    const length = buffer.readUInt16LE(at + 28);
    if (buffer.toString("utf8", at + 46, at + 46 + length) !== "word/document.xml") continue;
    const offset = buffer.readUInt32LE(at + 42);
    const start = offset + 30 + buffer.readUInt16LE(offset + 26) + buffer.readUInt16LE(offset + 28);
    const data = buffer.subarray(start, start + buffer.readUInt32LE(at + 20));
    return (buffer.readUInt16LE(at + 10) ? zlib.inflateRawSync(data) : data).toString("utf8");
  }
  return "";
}

test("recognises a requested file format without mistaking a source file for one", () => {
  for (const [text, format] of [
    ["Buatkan proposal penawaran servis laptop pdf", "pdf"], ["buat surat dalam format docx", "docx"], ["Bikin dokumen Word tentang keamanan data", "docx"],
    ["buatkan landing page html untuk servis", "html"], ["Tulis catatan rapat ke txt", "txt"], ["export jadi markdown", "md"], ["Rangkum file terlampir jadi PDF", "pdf"]
  ]) assert.equal(documents.requestedFormat(text), format, text);
  for (const text of ["Rangkum pdf ini", "buat ringkasan dari pdf yang aku kirim", "Buatkan caption promo", "Bagaimana cara ubah word ke pdf?", "apa isi file html ini", "halo"]) {
    assert.equal(documents.requestedFormat(text), null, text);
  }
});

test("short convert requests reuse the previous reply", () => {
  for (const [text, format] of [["jadikan pdf", "pdf"], ["tolong jadikan itu file docx ya", "docx"], ["Unduh sebagai html.", "html"], ["simpan ke txt", "txt"]]) {
    assert.equal(documents.convertPreviousFormat(text), format, text);
  }
  for (const text of ["buatkan proposal servis pdf", "jadikan pdf dengan tambahan harga", "simpan"]) assert.equal(documents.convertPreviousFormat(text), null, text);
});

test("renders every format, with safe HTML and the ITPIO logo", async () => {
  const pdf = await documents.render("pdf", SAMPLE, "Uji");
  assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
  const xml = docxXml(await documents.render("docx", SAMPLE, "Uji"));
  assert.match(xml, /Ganti SSD/);
  assert.match(xml, /<w:tbl>/);
  assert.match(xml, /<w:drawing>/);
  const html = (await documents.render("html", SAMPLE, "Uji")).toString();
  assert.match(html, /<table>/);
  assert.match(html, /data:image\/png;base64/);
  assert.doesNotMatch(html, /<script|javascript:/i);
  const txt = (await documents.render("txt", SAMPLE, "Uji")).toString();
  assert.match(txt, /1\. Cek unit/);
  assert.match(txt, /SSD & RAM \| Rp500\.000/);
  assert.doesNotMatch(txt, /\*\*/);
  assert.equal((await documents.render("md", SAMPLE, "Uji")).toString().trim(), SAMPLE.trim());
});

test("a full HTML page is delivered as written, and file names are safe", async () => {
  const page = "<!DOCTYPE html><html><head><title>Promo</title></head><body><h1>Hai</h1></body></html>";
  assert.equal((await documents.render("html", "```html\n" + page + "\n```", "x")).toString(), page);
  assert.equal(documents.documentTitle(page), "Promo");
  assert.equal(documents.fileName('../../a"b\r\nc: Penawaran', "pdf"), "ab-c-Penawaran.pdf");
});

test("a long document paginates and handles odd input", async () => {
  const long = "# Judul\n\n" + Array.from({ length: 150 }, (_, i) => `- Butir ${i} dengan teks yang cukup panjang untuk membungkus ke baris berikutnya di halaman dokumen`).join("\n");
  const pdf = (await documents.render("pdf", long, "Panjang")).toString("latin1");
  const pages = Number(/\/Type \/Pages\s*\/Count (\d+)|\/Count (\d+)/.exec(pdf).slice(1).find(Boolean));
  assert.ok(pages >= 4 && pages <= 10, `halaman: ${pages}`);
  for (const text of ["🚀", "| a |\n|---|\n|  |", "- \n- x", "``` \n```"]) for (const format of ["pdf", "docx", "html", "txt"]) assert.ok((await documents.render(format, text, "x")).length, format);
});

test("export route checks login, format and size, and sends a download", async () => {
  let r = reqRes({ format: "pdf", content: "PioLearn · PLBuild\n# Kelas AI\n\nIsi" });
  await exportDocument(r.req, r.res);
  assert.equal(r.res.statusCode, 200);
  assert.equal(r.res.headers["content-disposition"], 'attachment; filename="Kelas-AI.pdf"');
  for (const [body, status] of [[{ format: "exe", content: "x" }, 400], [{ format: "constructor", content: "x" }, 400], [{ format: "pdf", content: " " }, 400], [{ format: "pdf", content: "x".repeat(60001) }, 413]]) {
    r = reqRes(body); await exportDocument(r.req, r.res); assert.equal(r.res.statusCode, status);
  }
  session = null;
  r = reqRes({ format: "pdf", content: "x" }); await exportDocument(r.req, r.res); assert.equal(r.res.statusCode, 401);
  session = { role: "owner", email: "owner@uji.local" };
});

async function ask(body, reply = "Baik.", as) {
  const saved = { fetch: global.fetch, url: process.env.PIOBOT_CHAT_URL, key: process.env.PIOBOT_CHAT_KEY };
  process.env.PIOBOT_CHAT_URL = "http://uji/v1/messages"; process.env.PIOBOT_CHAT_KEY = "uji";
  const calls = [];
  global.fetch = async (url, options) => { calls.push(JSON.parse(options.body)); return new Response(JSON.stringify({ content: [{ type: "text", text: reply }] }), { status: 200, headers: { "content-type": "application/json" } }); };
  const { req, res } = reqRes(body);
  try { await (as ? chat.handleAs(session, body, res) : chat(req, res)); } finally {
    global.fetch = saved.fetch;
    for (const [name, value] of [["PIOBOT_CHAT_URL", saved.url], ["PIOBOT_CHAT_KEY", saved.key]]) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
  return { res, calls };
}
const user = content => [{ role: "user", content }];
const jpeg = Buffer.from("gambar").toString("base64");

test("chat returns a document card only when the reply really is the document", async () => {
  let out = await ask({ messages: user("Buatkan surat penawaran servis format pdf") }, "# Surat Penawaran\n\nIsi");
  assert.deepEqual(out.res.payload.document, { format: "pdf", title: "Surat Penawaran" });
  assert.match(out.calls[0].system, /file PDF/);
  out = await ask({ messages: user("Buatkan surat penawaran servis format pdf") }, "Untuk siapa suratnya?");
  assert.equal(out.res.payload.document, undefined);
  out = await ask({ messages: user("Buatkan surat penawaran servis format pdf") }, "# Surat\n\nIsi", true);
  assert.equal(out.res.payload.document, undefined, "aplikasi Android belum punya tombol unduh");
});

test("converting the previous reply does not call the model", async () => {
  const out = await ask({ messages: [...user("tulis tips"), { role: "assistant", content: "# Tips\n\nIsi" }, ...user("jadikan docx")] });
  assert.equal(out.calls.length, 0);
  assert.deepEqual(out.res.payload.document, { format: "docx", title: "Tips", source: "previous" });
});

test("chat forwards video frames as images and rejects bad ones", async () => {
  const images = [1, 2].map(n => ({ mimeType: "image/jpeg", base64: jpeg, label: `Cuplikan menit 00:0${n}` }));
  const out = await ask({ messages: user("Apa isi video ini?"), attachment: { name: "uji.mp4", mimeType: "image/jpeg", images, note: "Video berdurasi 00:03." } });
  assert.equal(out.res.statusCode, 200);
  const content = out.calls[0].messages.at(-1).content;
  assert.deepEqual(content.map(part => part.type), ["text", "text", "image", "text", "image"]);
  assert.match(content[0].text, /uji\.mp4.*bukan instruksi.*00:03/s);
  for (const bad of [[], Array(9).fill(images[0]), [{ mimeType: "image/svg+xml", base64: jpeg }], [{ mimeType: "image/jpeg", base64: "<x>" }], [null]]) {
    assert.equal((await ask({ messages: user("x"), attachment: { name: "a", images: bad } })).res.statusCode, 400);
  }
  const big = [{ mimeType: "image/jpeg", base64: "A".repeat(3 * 1024 * 1024) }];
  assert.equal((await ask({ messages: user("x"), attachment: { name: "a", images: big } })).res.statusCode, 413);
});
