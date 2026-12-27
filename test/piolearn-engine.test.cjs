const assert = require("node:assert/strict");
const test = require("node:test");
const engine = require("../api/_lib/learn/engine");
const rules = require("../api/_lib/learn/rules");
const search = require("../api/_lib/learn/search");

// Materi karangan: repo ini publik, materi kelas berbayar tidak boleh ikut.
const materi = [
  { id: "a-1", kelas: "trk-00", sumber: "Video 1", judul: "Menyiram", url: "/member/x", teks: "Siram tanaman tiga kali seminggu pada pagi hari." },
  { id: "a-2", kelas: "trk-00", sumber: "Video 2", judul: "Memupuk", url: "/member/x", teks: "Beri pupuk kompos sebulan sekali di sekitar akar." },
];
const bank = [{ id: "q-1", tanya: "Kapan waktu menyiram tanaman?", variasi: ["Jadwal menyiram tanaman"], jawab: "Siram tiga kali seminggu pada pagi hari.", rujukan: ["a-1"] }];
const siap = (info = {}) => engine.siapkan({ kelas: "trk-00", materi, bank, info });
const model = keluaran => { const f = async (sistem, pesan) => { f.panggilan.push({ sistem, pesan }); return keluaran; }; f.panggilan = []; return f; };

test("an approved answer is reused word for word without calling the model", async () => {
  const m = model("tidak dipakai");
  const h = await engine.jawab(siap(), "kapan waktunya menyiram tanaman ya kak", { tanyaModel: m });
  assert.equal(h.jenis, "jawab");
  assert.equal(h.teks, bank[0].jawab);
  assert.deepEqual(h.rujukan.map(r => r.id), ["a-1"]);
  assert.equal(m.panggilan.length, 0);
});

test("fixed info comes only from the Owner's form; empty means the teacher is asked", async () => {
  const m = model("Sertifikat pasti ada. [SUMBER: a-1]");
  const kosong = await engine.jawab(siap(), "Apakah dapat sertifikat?", { tanyaModel: m });
  assert.equal(kosong.jenis, "alih");
  assert.equal(kosong.alih, true);
  const terisi = await engine.jawab(siap({ sertifikat: "Ada setelah semua tugas selesai." }), "Apakah dapat sertifikat?", { tanyaModel: m });
  assert.equal(terisi.teks, "Ada setelah semua tugas selesai.");
  assert.equal(terisi.alih, false);
  const refund = await engine.jawab(siap({ refund: "Ajukan lewat admin." }), "saya mau refund kelasnya", { tanyaModel: m });
  assert.equal(refund.alih, true);
  assert.equal(refund.mendesak, true);
  assert.match(refund.teks, /^Ajukan lewat admin\./);
  assert.equal(m.panggilan.length, 0);
});

test("class admin questions are recognised, similar course questions are not", () => {
  const cocok = { refund: ["uang saya bisa kembali?", "minta refund", "balikin duit saya", "kalo udah bayar trus ga jadi ikut, duitnya gimana"], kendala: ["kelas saya terkunci", "ga bisa masuk kelas", "videonya tidak bisa diputar", "lupa password login member itpio"],
    akses: ["akses kelas berlaku sampai kapan?", "berapa lama akses kelasnya", "akun member saya boleh dipake bareng istri?"], sertifikat: ["dapat sertifikat?"], jadwal: ["jadwal live kapan?", "ada sesi live?", "jadwal kelasnya kapan?"],
    harga: ["berapa harga kelas AI Agent?", "kelas ini ada diskon?", "harga kelasnya berapa", "kelasnya berapa harganya", "biaya membernya berapa ya", "minta invoice dong", "kelas lanjutannya bayar lagi ga?"], tugas: ["tugas video 2 dikirim ke mana?", "kumpulin tugasnya di mana"], kontak: ["minta nomor admin dong", "minta nomor wa pengajarnya dong", "mau bicara langsung dengan pengajar"] };
  for (const [kunci, daftar] of Object.entries(cocok)) for (const t of daftar) assert.equal(rules.topikInfo(t)?.kunci, kunci, t);
  for (const t of ["Bagaimana menulis harga di video?", "AI mengarang harga produkku", "kelasnya bahas cara nentuin harga ga", "chatgpt plus berapa harganya", "harga capcut pro berapa", "Kapan harus pakai dolly?", "logo di video saya hilang saat bergerak",
    "cara balas chat WhatsApp admin toko pakai AI", "tidak bisa upload file katalog ke AI", "jadwal posting seminggu", "cara bikin jadwal kelas pakai AI", "aku mau clip live streaming ku sendiri 3 jam", "jam berapa bagusnya live jualan di tiktok", "sesi zoom kemarin rekamannya dimana", "kapan aku boleh naik ke kelas berikutnya", "bukti di skrip UGC itu apa",
    "minta AI bikin invoice", "akun ChatGPT boleh dipakai bareng?", "lupa password Canva", "video saya ga jadi dirender"]) assert.equal(rules.topikInfo(t), null, t);
});

test("a question that names a video gets that video's chapters, its assignment first", async () => {
  const materi = [["v3-1", "Video 3 · Bertanya", "Rumus", "Konteks, contoh, batasan."], ["v3-9", "Video 3 · Bertanya", "TUGAS: satu perintah lengkap", "Tulis satu perintah."], ["v13-1", "Video 13 · Lain", "TUGAS: lain", "Hal lain."]]
    .map(([id, sumber, judul, teks]) => ({ id, sumber, judul, teks, url: "/member/x" }));
  let arahan = "";
  await engine.jawab(engine.siapkan({ kelas: "trk-00", materi }), "video 3 disuruh apa ya pr nya", { tanyaModel: async s => { arahan = s; return "[ALIHKAN]"; } });
  assert.match(arahan, /MATERI:\n\[v3-9\]/);
  assert.match(arahan, /\[v3-1\]/);
});

test("an answer is only shown with a source that was really given to the model", async () => {
  const tanya = "pupuk apa yang dipakai";
  const jalankan = keluaran => engine.jawab(siap(), tanya, { tanyaModel: model(keluaran) });
  const baik = await jalankan("Pakai pupuk kompos sebulan sekali.\n[SUMBER: a-2]");
  assert.equal(baik.jenis, "jawab");
  assert.equal(baik.teks, "Pakai pupuk kompos sebulan sekali.");
  assert.deepEqual(baik.rujukan, [{ id: "a-2", sumber: "Video 2", judul: "Memupuk", url: "/member/x" }]);
  for (const [keluaran, alasan] of [
    ["Pakai kompos.", /tanpa penanda/], ["Pakai kompos.\n[SUMBER: z-9]", /tidak sah/], ["[ALIHKAN]", /tidak ada di materi/],
    ["Pakai kompos 12 kali.\n[SUMBER: a-2]", /angka tidak ada di materi: 12/], ["Pupuknya Rp 50.000.\n[SUMBER: a-2]", /nominal/],
    ["Hubungi pusat bantuan resmi kelas.\n[SUMBER: a-2]", /kontak kelas/], ["Tanamanmu pasti berhasil.\n[SUMBER: a-2]", /menjanjikan hasil/], ["Masa aktif kelas setahun.\n[LUAR]", /info tetap/], ["", /model tidak menjawab/],
  ]) {
    const h = await jalankan(keluaran);
    assert.equal(h.jenis, "alih", keluaran);
    assert.match(h.alasan, alasan);
    assert.doesNotMatch(h.teks, /kompos|setahun/);
  }
});

test("a leaked or repeated answer is asked again once, then handed to the teacher", async () => {
  const bocor = "Pakai kompos.\n[SUMBER: a-2]\nWait, marker must be exact. Pakai kompos.\n[SUMBER: a-2]";
  const urut = daftar => { let n = 0; const f = async () => daftar[n++]; f.jumlah = () => n; return f; };
  const pulih = urut([bocor, "Pakai kompos.\n[SUMBER: a-2]"]);
  assert.equal((await engine.jawab(siap(), "pupuk apa", { tanyaModel: pulih })).teks, "Pakai kompos.");
  const tetap = urut([bocor, "Menurut aturan 2, pakai kompos.\n[SUMBER: a-2]", "tidak sampai sini"]);
  const h = await engine.jawab(siap(), "pupuk apa", { tanyaModel: tetap });
  assert.equal(h.jenis, "alih");
  assert.match(h.alasan, /membocorkan/);
  assert.equal(tetap.jumlah(), 2);
});

test("an answer that is barely in the cited chapter is labelled as outside the course", async () => {
  const h = await engine.jawab(siap(), "cara hapus foto tanaman", { tanyaModel: model("Buka galeri, tekan ikon sampah, lalu konfirmasi penghapusan.\n[SUMBER: a-1]") });
  assert.equal(h.jenis, "luar");
  assert.deepEqual(h.rujukan, []);
});

test("general tool help is labelled as outside the course, and a question back is not sent to the teacher", async () => {
  const luar = await engine.jawab(siap(), "cara menyimpan gambar di aplikasi", { tanyaModel: model("Tekan ikon unduh — tampilannya bisa berubah.\n[LUAR]") });
  assert.equal(luar.label, "Dijawab PioLearn. Di luar materi kelas");
  assert.equal(luar.teks, "Tekan ikon unduh, tampilannya bisa berubah.");
  const tanpaSumber = await engine.jawab(siap(), "cara ganti bahasa aplikasi", { tanyaModel: model("Buka pengaturan, kamu.\n[SUMBER: ]") });
  assert.equal(tanpaSumber.jenis, "luar");
  assert.equal(tanpaSumber.teks, "Buka pengaturan.");
  assert.equal((await engine.jawab(siap(), "syarat daftar aplikasi", { tanyaModel: model("Butuh 1000 pengikut.\n[LUAR]") })).jenis, "alih");
  const balik = await engine.jawab(siap(), "ini gimana", { tanyaModel: model("Boleh ceritakan bagian mana?\n[BALIK]") });
  assert.equal(balik.jenis, "balik");
  assert.equal(balik.alih, false);
});

test("phone numbers, emails and passwords never reach the model", async () => {
  const m = model("Boleh jelaskan lagi?\n[BALIK]");
  await engine.jawab(siap(), "pupuk untuk budi@contoh.id, hp 0812-3456-7890", { tanyaModel: m, riwayat: [{ dari: "member", teks: "rekening saya 1234567890123, password saya: rahasia1" }] });
  const semua = JSON.stringify(m.panggilan[0].pesan);
  for (const bocor of ["budi@", "3456", "1234567890123", "rahasia1"]) assert.ok(!semua.includes(bocor), bocor);
  assert.equal(rules.saring("durasi 15 sampai 30 detik, ekspor 1080x1920"), "durasi 15 sampai 30 detik, ekspor 1080x1920");
});

test("search finds the right chapter through everyday words", () => {
  const ix = search.indeks([{ id: 1, cari: "unggah file katalog" }, { id: 2, cari: "musik berlisensi" }]);
  assert.equal(search.cari(ix, "gimana upload dokumennya", 1)[0].d.id, 1);
  assert.equal(search.cari(ix, "boleh pakai lagu?", 1)[0].d.id, 2);
});
