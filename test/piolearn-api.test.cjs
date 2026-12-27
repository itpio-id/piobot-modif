const assert = require("node:assert/strict");
const test = require("node:test");

// Database itpio.id dan PioBot tiruan. Materi karangan: repo ini publik.
const integrations = require("../api/_lib/integrations");
const rateLimit = require("../api/_lib/rate-limit");
const chat = require("../api/_lib/help/chat");
const ID = "11111111-1111-4111-8111-111111111111", TOKEN = "token-member-yang-cukup-panjang";
const env = { ITPIO_SUPABASE_URL: "https://itpio-uji.supabase.co", ITPIO_SUPABASE_PUBLISHABLE_KEY: "publik", PIOLEARN_DB_KEY: "kunci-rahasia", NODE_ENV: "production", APP_URL: "https://pioassist.itpio.id" };
const lama = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
const asli = { fetch: global.fetch, req: integrations.supabaseRequest, limit: rateLimit.isLimited, model: chat.askModel };

let q, simpan, panggilan, model;
test.beforeEach(() => {
  Object.assign(process.env, env);
  q = { kelas: "trk-00", topik: "", tanya: "pupuk apa yang dipakai", riwayat: [] }; simpan = []; panggilan = [];
  model = async () => "Pakai kompos.\n[SUMBER: a-1]";
  chat.askModel = (...a) => model(...a);
  rateLimit.isLimited = async () => false;
  integrations.supabaseRequest = async () => [
    { jenis: "materi", kunci: "a-1", isi: { sumber: "Video 1", judul: "Memupuk", url: "/member/x", teks: "Beri pupuk kompos sebulan sekali." } },
    { jenis: "info", kunci: "sertifikat", isi: { nilai: "Ada setelah tugas selesai." } },
  ];
  global.fetch = async (url, o = {}) => {
    const jalur = String(url).split("/rest/v1/")[1], isi = o.body ? JSON.parse(o.body) : null;
    panggilan.push({ jalur, isi, auth: o.headers.Authorization });
    const kirim = (data, status = 200) => new Response(JSON.stringify(data), { status });
    if (jalur.startsWith("class_questions")) return kirim(o.headers.Authorization === "Bearer " + TOKEN ? [{ id: ID }] : []);
    assert.equal(isi.p_kunci, "kunci-rahasia");
    if (jalur === "rpc/piolearn_ambil") return kirim(q);
    if (jalur === "rpc/piolearn_simpan") { simpan.push(isi.p_hasil); return kirim(true); }
    if (jalur === "rpc/piolearn_antrean") return kirim([ID]);
    return kirim({}, 404);
  };
  require("../api/_lib/learn/store").lupakan();
});
test.after(() => {
  for (const [k, v] of Object.entries(lama)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  global.fetch = asli.fetch; integrations.supabaseRequest = asli.req; rateLimit.isLimited = asli.limit; chat.askModel = asli.model;
});

async function panggil(o = {}) {
  const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; }, end() { return this; } };
  await require("../api/learn")({ method: "POST", body: { id: ID }, socket: {}, ...o, headers: { origin: "https://www.itpio.id", authorization: "Bearer " + TOKEN, ...o.headers } }, res);
  return res;
}

test("a member's saved question is answered and stored with its chapter", async () => {
  const res = await panggil();
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["Access-Control-Allow-Origin"], "https://www.itpio.id");
  assert.equal(simpan[0].jenis, "jawab");
  assert.equal(simpan[0].teks, "Pakai kompos.");
  assert.equal(simpan[0].rujukan[0].judul, "Memupuk");
  assert.ok(!panggilan.filter(p => p.jalur.startsWith("rpc/")).some(p => p.auth), "token member tidak ikut ke fungsi berkunci");
});

test("the question text sent by the browser is ignored", async () => {
  let pesan;
  model = async (_, p) => { pesan = p; return "Pakai kompos.\n[SUMBER: a-1]"; };
  await panggil({ body: { id: ID, tanya: "teks dari browser" } });
  assert.equal(pesan.at(-1).content, "pupuk apa yang dipakai");
});

test("only itpio.id pages and the question's owner get an answer", async () => {
  assert.equal((await panggil({ headers: { origin: "https://jahat.example" } })).statusCode, 403);
  assert.equal((await panggil({ headers: { origin: "http://localhost:8080" } })).statusCode, 403);
  assert.equal((await panggil({ headers: { authorization: "" } })).statusCode, 401);
  assert.equal((await panggil({ headers: { authorization: "Bearer token-orang-lain-yang-panjang" } })).statusCode, 404);
  assert.equal((await panggil({ body: { id: "1 or 1=1" } })).statusCode, 400);
  assert.equal((await panggil({ method: "OPTIONS" })).statusCode, 204);
  assert.equal(simpan.length, 0);
});

test("when the model fails nothing is stored, so the queue can try again", async () => {
  model = async () => "";
  assert.equal((await panggil()).statusCode, 202);
  assert.equal(simpan.length, 0);
  model = async () => "Pakai kompos.\n[SUMBER: a-1]";
  assert.deepEqual(await require("../api/_lib/learn/store").antrean(), { ditemukan: 1, selesai: 1 });
  assert.equal(simpan.length, 1);
});

test("a question already answered or in progress is not answered twice", async () => {
  q = null;
  assert.equal((await panggil()).statusCode, 202);
  assert.equal(simpan.length, 0);
});

test("fixed info and urgent questions carry the right marks", async () => {
  q.tanya = "apakah dapat sertifikat?";
  await panggil();
  assert.equal(simpan[0].teks, "Ada setelah tugas selesai.");
  q.tanya = "minta refund";
  await panggil();
  assert.equal(simpan[1].alih, true);
  assert.equal(simpan[1].mendesak, true);
});

test("the open chapter helps a vague question", async () => {
  let sistem;
  model = async s => { sistem = s; return "Pakai kompos.\n[SUMBER: a-1]"; };
  Object.assign(q, { tanya: "bagian ini maksudnya apa", topik: "Memupuk" });
  await panggil();
  assert.match(sistem, /sedang dibuka member.*Memupuk/);
  assert.equal(simpan[0].jenis, "jawab");
});

test("without its key PioLearn is off", async () => {
  delete process.env.PIOLEARN_DB_KEY;
  assert.equal((await panggil()).statusCode, 503);
});

test("only answers approved by the Owner are uploaded, with the Owner's edits", async () => {
  const { disetujui, susunSql } = await import("../scripts/piolearn/buat-sql.mjs");
  const bank = ["a", "b", "c", "d"].map(id => ({ id, tanya: "t" + id, variasi: [], jawab: "j" + id, rujukan: [] }));
  const hasil = disetujui(bank, { a: { status: "setuju" }, b: { status: "ubah", jawab: "baru" }, c: { status: "hapus" } });
  assert.deepEqual(hasil.map(b => [b.id, b.jawab]), [["a", "ja"], ["b", "baru"]]);
  assert.match(susunSql([{ kelas: "k", jenis: "bank", kunci: "a", isi: { jawab: "it's" } }]), /it''s/);
});
