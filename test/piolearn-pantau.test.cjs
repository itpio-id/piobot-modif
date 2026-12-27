const assert = require("node:assert/strict");
const test = require("node:test");

// PioBot memantau PioLearn: chat PioBot dan laporan harian. Database tiruan; pertanyaan karangan.
const store = require("../api/_lib/learn/store");
const pantau = require("../api/_lib/learn/pantau");
const chatTools = require("../api/_lib/chat-tools");
const chat = require("../api/chat");
const { dailyReport } = require("../api/_lib/acc/report");

const asli = { siap: store.siap, daftar: store.pengajar.daftar };
const NOW = new Date("2026-12-27T05:00:00Z"); // 12.00 WIB
let data;
const q = (dibuat, o = {}) => ({ id: "x", kelas: "trk-00", topik: "Video 1", tanya: "kenapa daun cabai menguning", dibuat, mendesak: false, diminta: false, ...o });
test.beforeEach(() => {
  data = {
    perlu: [q("2026-12-27T01:00:00Z"), q("2026-12-26T01:00:00Z", { tanya: "minta refund, hubungi 081234567890 atau ani@contoh.id", mendesak: true })],
    piolearn: [q("2026-12-27T02:00:00Z"), q("2026-12-26T18:00:00Z", { kelas: "creative-ai" }), q("2026-12-26T16:00:00Z")],
    selesai: [q("2026-12-27T03:00:00Z")]
  };
  store.siap = () => true;
  store.pengajar.daftar = async status => data[status];
});
test.after(() => { store.siap = asli.siap; store.pengajar.daftar = asli.daftar; });
const alat = (teks, role = "owner") => chat.toolsForMessage([{ role: "user", content: teks }], role).map(t => t.name);

test("PioBot counts today's class questions by WIB day and lists what still waits, urgent first", async () => {
  const r = await pantau.untukChat({ now: NOW });
  // 26 Des 18.00 UTC sudah 27 Des di WIB; 16.00 UTC masih 26 Des.
  assert.deepEqual([r.pertanyaan_masuk, r.ditangani_piolearn, r.dijawab_pengajar, r.masuk_dan_masih_menunggu], [4, 2, 1, 1]);
  assert.equal(r.menunggu_pengajar_sekarang, 2);
  assert.equal(r.daftar_menunggu[0].mendesak, true);
  assert.equal(r.daftar_menunggu[0].jam, 28);
  assert.deepEqual(r.per_kelas, { "AI dari Nol": 3, "AI Konten": 1 });
  assert.equal((await pantau.untukChat({ now: NOW, hari: 2 })).pertanyaan_masuk, 6);
});

test("contact details typed by a member never reach PioBot's chat", async () => {
  const teks = JSON.stringify(await pantau.untukChat({ now: NOW, hari: 7 }));
  assert.doesNotMatch(teks, /081234567890|ani@contoh\.id/);
});

test("a failed read is reported as a failure, never as zero questions", async () => {
  store.pengajar.daftar = async () => { throw Object.assign(new Error("x"), { status: 500 }); };
  const r = await pantau.untukChat({ now: NOW });
  assert.match(r.error, /gagal dibaca/);
  assert.equal("pertanyaan_masuk" in r, false);
  assert.equal(await pantau.untukLaporan(), null);
  store.siap = () => false;
  assert.match((await pantau.untukChat({ now: NOW })).error, /belum disetel/);
});

test("a full page of 100 marks older days as at least, and keeps recent days exact", async () => {
  data.piolearn = Array.from({ length: 100 }, (_, i) => q(new Date(Date.parse("2026-12-27T04:00:00Z") - i * 600000).toISOString()));
  assert.doesNotMatch((await pantau.untukChat({ now: NOW })).catatan, /sedikitnya/); // hari ini masih terbaca lengkap
  assert.match((await pantau.untukChat({ now: NOW, hari: 2 })).catatan, /sedikitnya/);
  const d = await pantau.untukLaporan();
  assert.equal(pantau.hitung(d, Date.parse("2026-12-27T00:00:00Z"), NOW.getTime()).sebagian, false);
  assert.equal(pantau.hitung(d, Date.parse("2026-12-26T00:00:00Z"), NOW.getTime()).sebagian, true);
});

test("asking about member questions opens the class tool for Owner and PioCheck only", () => {
  for (const teks of ["ada pertanyaan member apa hari ini?", "pertanyaan kelas yang belum dijawab", "member tanya apa saja di PioLearn", "laporan PioLearn hari ini", "siapa yang tanya di LMS", "ada yang tanya soal materi kelas AI?", "kelas AI Konten ada yang belum dijawab?"]) {
    assert.ok(alat(teks).includes("get_class_questions"), teks);
    assert.ok(alat(teks, "staff").includes("get_class_questions"), teks);
    assert.equal(alat(teks, "customer").includes("get_class_questions"), false, teks);
    assert.equal(alat(teks, "guest").includes("get_class_questions"), false, teks);
  }
  for (const teks of ["buatkan materi kelas AI dari Nol", "bikin modul kelas dari pertanyaan member"]) assert.equal(chat.pioLearnStage([{ role: "user", content: teks }], "owner"), "work", teks);
  assert.equal(alat("jadwal besok apa?").includes("get_class_questions"), false);
});

test("an answer inside the PLScan interview stays in PioLearn's material flow", () => {
  const pesan = [{ role: "user", content: "Buat materi kelas AI" }, { role: "assistant", content: "PioLearn · PLScan\nSiapa pesertanya?" }, { role: "user", content: "Peserta UMKM, sering tanya soal materi kelas dasar" }];
  assert.equal(chat.pioLearnStage(pesan, "owner"), "work");
});

test("the class tool refuses customers even if the model asks for it", async () => {
  const jalan = role => chatTools.runTool("get_class_questions", {}, { auth: { role }, req: {}, res: {}, pendingActions: [], researchResults: [] });
  await assert.rejects(jalan("customer"));
  await assert.rejects(chatTools.runTool("get_class_questions", {}, { auth: null }));
  assert.equal(typeof (await jalan("staff")).pertanyaan_masuk, "number");
});

test("the daily report carries PioLearn's class work and what still waits", async () => {
  const input = { tickets: [], events: [], complaints: [], activity: [], role: "owner", now: new Date("2026-12-27T15:00:00Z"), days: 2 };
  const r = dailyReport({ ...input, classes: await pantau.untukLaporan() });
  assert.deepEqual([r.reports[0].classes.total, r.reports[0].classes.piolearn, r.reports[1].classes.total], [5, 3, 1]);
  assert.equal(r.classesWaiting.length, 2);
  const agen = r.reports[0].team.agents.find(a => a.id === "piolearn");
  assert.match(agen.status, /^3 pertanyaan kelas ditangani/);
  assert.equal(agen.level, "warn"); // target tugas final per divisi tidak berubah
  const kosong = dailyReport(input);
  assert.equal(kosong.reports[0].classes, null);
  assert.equal(kosong.classesWaiting, null);
});
