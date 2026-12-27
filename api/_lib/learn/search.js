// Pencari bab untuk PioLearn: BM25 sederhana di memori. Satu kelas hanya sekitar seratus bab pendek,
// jadi tidak perlu basis data vektor atau panggilan model tambahan.
const ABAIKAN = new Set(("yang dan di ke dari untuk dengan atau itu ini ada apa apakah bagaimana gimana cara caranya kenapa mengapa kalau jika saya aku kamu anda kita "
  + "bisa boleh harus tidak gak ga nggak ya dong sih nya kok supaya agar pada oleh sebagai juga saja aja lebih mau ingin tolong kak min dalam akan sudah belum adalah lagi "
  + "biar buat bikin tau tahu pas terus tapi the of a to").split(" "));
const SAMA = { bikin: "buat", ngarang: "karang", halu: "halusinasi", motong: "potong", clip: "klip", upload: "unggah", login: "masuk", dokumen: "file", foto: "gambar", image: "gambar",
  subtitle: "caption", takarir: "caption", audio: "suara", lagu: "musik", backsound: "musik", mulut: "lip", bibir: "lip", lipsync: "lip", sinkron: "lip", muka: "wajah", artis: "selebritas",
  patungan: "sharing", scam: "penipuan", meringkas: "ringkas", rangkum: "ringkas", boros: "kredit", token: "kredit", kontrak: "file", iklan: "affiliate",
  aplikasi: "tool", aplikasinya: "tool", app: "tool", apk: "tool", alat: "tool", alatnya: "tool", install: "pasang", instal: "pasang", pr: "tugas",
  // ejaan percakapan
  cepet: "cepat", bener: "benar", beneran: "benar", kerjaan: "kerja", temen: "teman", dapet: "dapat", pake: "pakai", rame: "ramai", liat: "lihat", keliatan: "lihat", nulis: "tulis",
  nambahin: "tambah", ngukur: "ukur", nyambung: "sambung", nyambungin: "sambung", ilang: "hilang", abis: "habis", kepotong: "potong", motongin: "potong", nyuruh: "perintah", ngetik: "ketik" };

function akar(kata) {
  let k = kata;
  if (k.length > 5) k = k.replace(/(nya|kah|lah)$/, "");
  if (k.length > 5) k = k.replace(/(kan|an|i)$/, "");
  if (k.length > 6) k = k.replace(/^(memper|menge|meng|meny|mem|men|peng|pem|pen|ber|ter|di|me|pe|se)/, "");
  return SAMA[kata] || SAMA[k] || k;
}

function kata(teks) {
  return (String(teks || "").toLowerCase().match(/[a-z0-9]+/g) || []).filter(k => k.length > 1 && !ABAIKAN.has(k)).map(akar);
}

function indeks(dok) {
  const isi = dok.map(d => { const w = kata(d.cari), tf = new Map(); for (const k of w) tf.set(k, (tf.get(k) || 0) + 1); return { d, tf, n: w.length }; });
  const df = new Map();
  for (const { tf } of isi) for (const k of tf.keys()) df.set(k, (df.get(k) || 0) + 1);
  return { isi, df, rata: isi.reduce((n, x) => n + x.n, 0) / (isi.length || 1) };
}

function cari(ix, teks, batas) {
  const tanya = [...new Set(kata(teks))], N = ix.isi.length;
  return ix.isi.map(({ d, tf, n }) => {
    let skor = 0;
    for (const k of tanya) {
      const f = tf.get(k);
      if (f) skor += Math.log(1 + (N - ix.df.get(k) + 0.5) / (ix.df.get(k) + 0.5)) * f * 2.2 / (f + 1.2 * (0.25 + 0.75 * n / ix.rata));
    }
    return { d, skor };
  }).filter(x => x.skor > 0).sort((a, b) => b.skor - a.skor).slice(0, batas);
}

/** Kemiripan dua pertanyaan, 0 sampai 1 (irisan dibagi gabungan kata penting). */
function mirip(a, b) {
  const x = new Set(kata(a)), y = new Set(kata(b));
  if (!x.size || !y.size) return 0;
  const sama = [...x].filter(k => y.has(k)).length;
  return sama / (x.size + y.size - sama);
}

module.exports = { indeks, cari, mirip, kata };
