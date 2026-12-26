const assert = require("node:assert/strict");
const test = require("node:test");

// Sisi pengajar PioLearn: kabar ke HP, menjawab dari aplikasi, dan usulan jawaban. Database, FCM, dan model tiruan; materi karangan.
const integrations = require("../api/_lib/integrations");
const chat = require("../api/_lib/help/chat");
const fcm = require("../api/_lib/app/fcm");
const store = require("../api/_lib/learn/store");
const pengajar = require("../api/_lib/learn/pengajar");
const engine = require("../api/_lib/learn/engine");

const id = n => `11111111-1111-4111-8111-${String(n).padStart(12, "0")}`;
const env = { ITPIO_SUPABASE_URL: "https://itpio-uji.supabase.co", ITPIO_SUPABASE_PUBLISHABLE_KEY: "publik", PIOLEARN_DB_KEY: "kunci-rahasia" };
const lama = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
const asli = { fetch: global.fetch, req: integrations.supabaseRequest, model: chat.askModel, configured: fcm.configured, deliver: fcm.deliver };
const SIANG = new Date("2026-12-26T03:00:00Z"), MALAM = new Date("2026-12-26T15:00:00Z"); // 10.00 dan 22.00 WIB
const OWNER = { role: "owner" }, CHECK = { role: "staff" }, HP = [{ id: "hp", role: "owner" }];

let tanya, tabel, kabar, model;
const q = (n, o = {}) => ({ id: id(n), kelas: "trk-00", topik: "", tanya: "kenapa daun cabai menguning", jenis: "alih", piolearn: "Aku teruskan.", alasan: "", mendesak: false, diminta: false, perlu: true, jawaban: "", draf: "", draf_coba: 0, dikabari: false, riwayat: [], ...o });
test.beforeEach(() => {
  Object.assign(process.env, env);
  tanya = []; kabar = [];
  tabel = [{ kelas: "trk-00", jenis: "materi", kunci: "a-1", isi: { sumber: "Video 1", judul: "Menyiram", url: "/x", teks: "Siram cabai pagi hari." } }];
  model = async () => "Biasanya karena terlalu banyak air. Coba kurangi siraman.";
  chat.askModel = (...a) => model(...a);
  fcm.configured = () => true;
  fcm.deliver = async m => { kabar.push(m); return 1; };
  integrations.supabaseRequest = async (path, o = {}) => {
    const p = new URLSearchParams(path.split("?")[1]), nilai = k => (p.get(k) || "").replace("eq.", "");
    const cocok = b => ["kelas", "jenis", "kunci"].every(k => !p.get(k) || b[k] === nilai(k));
    if (o.method === "POST") { const b = JSON.parse(o.body); tabel = [...tabel.filter(x => x.kunci !== b.kunci || x.jenis !== b.jenis), b]; return null; }
    if (o.method === "DELETE") { assert.ok(p.get("kunci") && p.get("kelas") && p.get("jenis"), "hapus harus satu baris"); tabel = tabel.filter(b => !cocok(b)); return null; }
    return tabel.filter(cocok);
  };
  global.fetch = async (url, o) => {
    const nama = String(url).split("/rpc/")[1], b = JSON.parse(o.body), x = tanya.find(t => t.id === b.p_id);
    const kirim = data => new Response(JSON.stringify(data ?? null));
    assert.equal(b.p_kunci, "kunci-rahasia");
    if (nama === "piolearn_pengajar_daftar") return kirim(b.p_id ? tanya.filter(t => t.id === b.p_id) : tanya.filter(t => b.p_status !== "kabar" || !t.dikabari));
    if (nama === "piolearn_pengajar_jawab") { if (!x) return kirim("hilang"); if (x.jawaban !== b.p_lama) return kirim("bentrok"); Object.assign(x, { jawaban: b.p_jawaban, oleh: b.p_oleh }); return kirim("ok"); }
    if (nama === "piolearn_pengajar_draf") { x.draf = b.p_draf; x.draf_coba += 1; return kirim(); }
    if (nama === "piolearn_pengajar_dikabari") { tanya.filter(t => b.p_id.includes(t.id)).forEach(t => { t.dikabari = true; }); return kirim(); }
    throw new Error("fungsi tidak dikenal: " + nama);
  };
  store.lupakan();
});
test.after(() => {
  for (const [k, v] of Object.entries(lama)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  global.fetch = asli.fetch; integrations.supabaseRequest = asli.req; chat.askModel = asli.model; fcm.configured = asli.configured; fcm.deliver = asli.deliver;
});
const kode = (janji, status) => assert.rejects(janji, e => e.expose === true && e.status === status);

test("a waiting question reaches the phone once, with a draft and without personal data", async () => {
  tanya = [q(1, { tanya: "daun cabai menguning, hubungi 081234567890 atau ani@contoh.id" })];
  assert.equal(await pengajar.kabari({ now: SIANG, devices: HP }), 1);
  assert.equal(kabar[0].kind, "kelas");
  assert.equal(kabar[0].priority, "task");
  assert.match(kabar[0].title, /AI dari Nol/);
  assert.match(kabar[0].summary, /terlalu banyak air/);
  assert.ok(!/0812|contoh\.id/.test(JSON.stringify(kabar)));
  assert.equal(await pengajar.kabari({ now: SIANG, devices: HP }), 0);
});

test("at night only refund and access problems ring, the rest waits until 08.00", async () => {
  tanya = [q(1), q(2, { tanya: "minta refund", mendesak: true })];
  await pengajar.kabari({ now: MALAM, devices: HP });
  assert.deepEqual(kabar.map(k => [k.ref, k.priority, k.summary]), [[id(2), "hard", ""]]);
  await pengajar.kabari({ now: SIANG, devices: HP });
  assert.equal(kabar[1].ref, id(1));
});

test("many waiting questions become one notification", async () => {
  tanya = [1, 2, 3, 4, 5].map(n => q(n)).concat(q(6, { mendesak: true }));
  await pengajar.kabari({ now: SIANG, devices: HP });
  assert.deepEqual(kabar.map(k => k.ref), [id(6), ""]);
  assert.match(kabar[1].title, /5 pertanyaan/);
  assert.ok(tanya.every(t => t.dikabari));
});

test("without a phone nothing is marked as announced", async () => {
  tanya = [q(1)];
  await pengajar.kabari({ now: SIANG, devices: [] });
  assert.ok(!tanya[0].dikabari);
});

test("a long draft must be read in the app, and a failing model does not stop the notice", async () => {
  model = async () => "Siram pagi hari. ".repeat(100);
  tanya = [q(1)];
  await pengajar.kabari({ now: SIANG, devices: HP });
  assert.equal(kabar[0].summary, "");
  assert.match(kabar[0].body, /di aplikasi/);
  model = async () => { throw new Error("mati"); };
  tanya = [q(2)];
  assert.equal(await pengajar.kabari({ now: SIANG, devices: HP }), 1);
});

test("a draft never promises prices or refunds, and uses the answer the member found lacking", async () => {
  const p = engine.siapkan({ kelas: "trk-00", materi: [{ id: "a-1", sumber: "V", judul: "J", teks: "siram cabai" }] });
  assert.equal(await engine.draf(p, "minta refund", { tanyaModel: async () => assert.fail("model tidak boleh dipanggil") }), "");
  assert.equal(await engine.draf(p, "bagaimana menyiram", { tanyaModel: async () => "Harga kelas Rp 100.000." }), "");
  assert.equal(await engine.draf(p, "bagaimana menyiram", { tanyaModel: async () => "[KOSONG]" }), "");
  let arahan;
  await engine.draf(p, "bagaimana menyiram", { lama: "Jawaban singkat tadi", tanyaModel: async s => { arahan = s; return "Siram."; } });
  assert.match(arahan, /belum cukup[^]*Jawaban singkat tadi/);
});

test("an answer from the app is sent, and never overwrites someone else's", async () => {
  tanya = [q(1)];
  await pengajar.aksi(CHECK, { action: "jawab", id: id(1), jawaban: "Kurangi air." });
  assert.equal(tanya[0].oleh, "PioCheck");
  await kode(pengajar.aksi(OWNER, { action: "jawab", id: id(1), jawaban: "Lain." }), 409);
  await pengajar.aksi(OWNER, { action: "jawab", id: id(1), jawaban: "Kurangi air dulu.", lama: "Kurangi air." });
  assert.equal(tanya[0].jawaban, "Kurangi air dulu.");
  await kode(pengajar.aksi(OWNER, { action: "jawab", id: id(1), jawaban: "  " }), 400);
  await kode(pengajar.aksi(OWNER, { action: "jawab", id: id(9), jawaban: "x" }), 404);
  await kode(pengajar.aksi(OWNER, { action: "jawab", id: "1 or 1=1", jawaban: "x" }), 400);
});

test("only the Owner turns an answer into knowledge, and PioLearn uses it only after that", async () => {
  tanya = [q(1, { tanya: "kenapa daun cabai menguning? WA 081234567890" })];
  await pengajar.aksi(CHECK, { action: "jawab", id: id(1), jawaban: "Kurangi siraman air.", simpan: true });
  const isi = async () => engine.jawab(await store.pengetahuan("trk-00"), "kenapa daun cabai menguning", { tanyaModel: async () => "[ALIHKAN]" });
  assert.equal((await isi()).jenis, "alih");
  await kode(pengajar.daftar(CHECK, { status: "usulan" }), 403);
  await kode(pengajar.aksi(CHECK, { action: "setujui", id: id(1) }), 403);
  const { items } = await pengajar.daftar(OWNER, { status: "usulan" });
  assert.equal(items[0].oleh, "PioCheck");
  assert.ok(!items[0].tanya.includes("0812"));
  await pengajar.aksi(OWNER, { action: "setujui", id: id(1), tanya: "Kenapa daun cabai menguning?" });
  const h = await isi();
  assert.deepEqual([h.jenis, h.teks, h.rujukan], ["jawab", "Kurangi siraman air.", []]);
  assert.equal((await pengajar.daftar(OWNER, { status: "usulan" })).items.length, 0);
  assert.equal(tabel.filter(b => b.jenis === "materi").length, 1);
});

test("a proposal can be refused, and prices never enter the answer bank", async () => {
  tanya = [q(1), q(2, { tanya: "harga kelas ini berapa" }), q(3, { kelas: "meta-ads" })];
  await pengajar.aksi(OWNER, { action: "jawab", id: id(1), jawaban: "Kurangi air.", simpan: true });
  await pengajar.aksi(OWNER, { action: "tolak", id: id(1) });
  assert.match((await pengajar.aksi(OWNER, { action: "jawab", id: id(2), jawaban: "Cek halaman kelas.", simpan: true })).message, /tidak bisa disimpan/);
  await pengajar.aksi(OWNER, { action: "jawab", id: id(3), jawaban: "x", simpan: true });
  assert.ok(tabel.every(b => b.jenis === "materi"));
});

test("a paraphrased teacher answer counts as sourced, without a chapter link", async () => {
  const p = engine.siapkan({ kelas: "trk-00", materi: [{ id: "a-1", sumber: "V", judul: "J", teks: "siram cabai" }], bank: [{ id: "pengajar-1", tanya: "kenapa daun cabai menguning", variasi: [], jawab: "Kurangi siraman air.", rujukan: [] }] });
  const h = await engine.jawab(p, "daun cabaiku menguning terus dan layu, harus bagaimana ya", { tanyaModel: async () => "Kurangi siraman air.\n[SUMBER: pengajar-1]" });
  assert.deepEqual([h.jenis, h.rujukan], ["jawab", []]);
});
