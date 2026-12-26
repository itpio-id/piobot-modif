const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const muat = nama => import(pathToFileURL(path.join(__dirname, "../scripts/piolearn", nama)).href);

// Contoh di sini karangan: repo ini publik, materi kelas berbayar tidak boleh ikut.
const materi = [{ id: "a-1", sumber: "Video 1", judul: "Contoh", teks: "Siram tanaman tiga kali seminggu, sekitar tiga puluh menit." }];
const butir = (ubah = {}) => ({ id: "x-1", tanya: "Kapan menyiram?", variasi: ["Jadwal siram"], rujukan: ["a-1"],
  jawab: "Siram tanaman tiga kali seminggu, masing-masing sekitar 30 menit supaya tetap segar.", ...ubah });

test("course material can only be written outside the public repo or into .scratch", async () => {
  const { tujuanAman } = await muat("ambil-materi.mjs");
  const repo = path.resolve("/repo");
  assert.equal(tujuanAman(path.join(repo, ".scratch/piolearn"), repo), true);
  assert.equal(tujuanAman(path.resolve("/lain/piolearn"), repo), true);
  for (const buruk of [repo, path.join(repo, "docs"), path.join(repo, "api/.scratch"), path.join(repo, ".scratch-lain")]) {
    assert.equal(tujuanAman(buruk, repo), false, buruk);
  }
});

test("a narration script becomes one chunk per slide", async () => {
  const { potongNaskah } = await muat("ambil-materi.mjs");
  const hasil = potongNaskah("\uFEFF[Slide 1 — Buka]\r\nHalo.\r\nMulai ya.\r\n\r\n[Slide 2 — Kosong]\r\n\r\n[Slide 12 — Tutup]\r\nSelesai.\r\n", 3, "Judul");
  assert.deepEqual(hasil.map(p => [p.id, p.judul, p.teks]), [["nol-v3-s01", "Buka", "Halo. Mulai ya."], ["nol-v3-s12", "Tutup", "Selesai."]]);
});

test("a grounded answer passes; missing sources, unsupported numbers and fixed-info topics do not", async () => {
  const { periksaBank } = await muat("periksa-bank.mjs");
  const cek = ubah => periksaBank([butir(ubah)], materi, 1).join(" | ");
  assert.equal(cek(), "");
  assert.match(cek({ rujukan: [] }), /tanpa rujukan/);
  assert.match(cek({ rujukan: ["b-9"] }), /rujukan tidak ada: b-9/);
  assert.match(cek({ jawab: "Siram tanaman lima kali seminggu, masing-masing sekitar 45 menit supaya segar." }), /angka tidak ada di bab rujukan: 5, 45/);
  assert.match(cek({ jawab: "Biayanya Rp 50.000 dan refund bisa diajukan kapan saja lewat admin kelas kita ya." }), /nominal harga.*info tetap/);
  assert.match(cek({ variasi: ["Kapan menyiram"] }), /pertanyaan ganda/);
  assert.match(periksaBank([butir()], materi, 30).join(), /Jumlah 1, seharusnya 30/);
});
