// Aturan tetap PioLearn (asisten kelas di LMS itpio.id). Dijalankan server, tidak diserahkan ke model:
// topik info tetap, penyaring data pribadi, dan pemeriksa jawaban sebelum sampai ke member.
const help = require("../help/rules");

// Yang hanya boleh dijawab dari info tetap isian Owner. `selalu` = tetap diteruskan ke pengajar walau info terisi.
// "Harga" di materi (menulis harga di video, harga di katalog) bukan harga kelas, jadi harus menyebut kelasnya.
const KELAS = "(kelas|kursus|membership|member|pelatihan|itpio)(nya)?";
const TOPIK = [
  { kunci: "refund", selalu: true, mendesak: true, pola: [/\brefund\b|pengembalian\s*(dana|uang)|(uang|dana|duit)(ku|nya)?\s*(saya|aku)?\s*(bisa|dapat|minta|mau)?\s*(di\s*)?(kembali|balik)|(minta|balikin|kembalikan|tarik)\s*(uang|dana|duit)|\b(udah|sudah|telanjur|terlanjur)\s*(bayar|transfer|daftar)\b[^.?!\n]{0,25}\b(batal|(ga|gak|tidak|nggak)\s*jadi)\b|\b(batal|(ga|gak|tidak|nggak)\s*jadi)\s*ikut\b/i] },
  { kunci: "kendala", selalu: true, mendesak: true, pola: [
    /\b(tidak|gak|ga|nggak|ngga|gabisa|tdk|belum)\s*(bisa|dapat|dpt)?\s*(masuk|login|log\s*in|akses|buka|kebuka|terbuka)\b[^.?!\n]{0,40}\b(kelas|akun\s*(member|itpio)|member|itpio|materi|video|dashboard)\b/i,
    /\b(kelas|akun\s*(member|itpio)|member|dashboard)(nya|ku)?\b[^.?!\n]{0,30}\b(terkunci|kekunci|hilang|(tidak|gak|ga)\s*muncul)|\b(kelas|materi|video|rekaman|dashboard)(nya|ku)?\b[^.?!\n]{0,30}\b(tidak|gak|ga|nggak|ngga)\s*(bisa\s*(dibuka|diputar|diakses|ditonton)|kebuka|keputar|mau\s*(kebuka|muter|diputar))/i,
    /\b(lupa|reset|ganti)\s*(password|kata\s*sandi|sandi)\b[^.?!\n]{0,25}\b(member|itpio|kelas|dashboard)\b/i] },
  { kunci: "akses", pola: [/\bmasa\s*(aktif|berlaku)\b|\bperpanjang\b[^.?!\n]{0,30}\b(akses|kelas|member)|\b(akses|kelas|member(ship)?)(nya)?\b[^.?!\n]{0,30}\b(berapa\s*lama|sampai\s*kapan|selamanya|seumur\s*hidup|berlaku|habis|kedaluwarsa|kadaluarsa|expired)\b|\b(berapa\s*lama|sampai\s*kapan)\b[^.?!\n]{0,30}\b(akses|kelas|member)|\bakun\s*(member|kelas|itpio)\b[^.?!\n]{0,30}\b(bareng|berbagi|sharing|share|berdua|dipinjam\w*|orang\s*lain)\b/i] },
  { kunci: "sertifikat", pola: [/\bsertifikat\b|\bpiagam\b/i] },
  // Jadwal sesi ITPIO saja. Rekaman sesi lama diteruskan ke pengajar, dan "live" milik member (live jualan, live streaming) adalah soal materi.
  { kunci: "jadwal", pola: [
    /^(?![^\n]*\b(naik|lanjut|rekaman|kemarin|tadi|barusan|live\s*(stream(ing)?|shopping|jualan|tiktok|ig|instagram|ku|saya|sendiri))\b)[^\n]*(\b(jadwal|jam\s*berapa|kapan|tanggal|hari\s*apa)\b[^.?!\n]{0,40}\b(live|zoom|gmeet|google\s*meet|pertemuan|sesi|batch|kelas(nya)?\s*(mulai|dimulai|berikutnya|buka))\b|\b(live|zoom|gmeet|pertemuan|batch)(nya)?\b[^.?!\n]{0,30}\b(jadwal(nya)?|kapan|jam\s*berapa|tanggal)\b)/i,
    // Kalimat pendek: "ada sesi live?", "jadwal kelasnya?". Meminta dibuatkan jadwal tetap pertanyaan materi.
    /^(?![^\n]*\b(buat(kan|in)?|bikin(in|kan)?|susun(kan|in)?|prompt|rekaman(nya)?|kemarin|tadi|barusan)\b)[^\n]*\b(jadwal\s*(kelas|live|zoom)(nya)?|(sesi|kelas)\s*(live|zoom|gmeet))\b(?!\s*(stream|shopping|jualan))/i] },
  // Harga kelas ITPIO, bukan materi tentang harga ("kelasnya bahas cara nentuin harga ga?").
  { kunci: "harga", pola: [
    new RegExp(`^(?![^\\n]*\\b(bahas|dibahas|membahas|diajar(in|kan|i)?|ngajar(in)?|nentuin|menentukan|ngitung|hitung|nulis|tulis|menulis|prompt|caption)\\b)[^\\n]*(\\b(harga(nya)?|biaya(nya)?|tarif(nya)?|diskon|promo|bayar\\s*berapa|berapa\\s*(harga|biaya|bayar))\\b[^.?!\\n]{0,25}\\b${KELAS}\\b|\\b${KELAS}\\b[^.?!\\n]{0,25}\\b(harga(nya)?|biaya(nya)?|tarif(nya)?|diskon(nya)?|bayar\\s*berapa|berapa\\s*(rupiah|ribu|duit)))`, "i"),
    /\b(minta|butuh|perlu)\s*(invoice|kuitansi|kwitansi|nota|bukti\s*(pem)?bayar(an)?)(nya)?\b|\bkelas\b[^.?!\n]{0,30}\b(dicicil|cicilan|bayar\s*lagi)\b/i] },
  { kunci: "tugas", pola: [/\b(kirim|kumpul(kan|in)?|setor|upload|unggah|submit)\b[^.?!\n]{0,20}\b(tugas|pr|bukti\s*(tugas|praktik|tangkapan))(nya|ku)?\b|\b(tugas|bukti\s*(tugas|praktik))(nya|ku)?\b[^.?!\n]{0,40}\b(dikirim|dikumpul(kan|in)?|disetor|kirim|kumpul(in|kan)?)\b/i] },
  { kunci: "kontak", selalu: true, pola: [/\b(minta|berapa|ada)\b[^.?!\n]{0,15}\b(nomor|no|kontak|wa|whatsapp|email)(nya)?\b[^.?!\n]{0,15}\b(admin|cs|pengajar|mentor|itpio)(nya)?\b|\b(nomor|kontak)\s*(wa|whatsapp)?\s*(pengajar|mentor|itpio|admin\s*(kelas|itpio))(nya)?\b|\b(hubungi|bicara|ngobrol|tanya|chat)\s*(langsung\s*)?(dengan|sama|ke)?\s*(admin|cs|pengajar|mentor|manusia|orang(nya)?\s*langsung)\b/i] },
];

function topikInfo(teks) {
  return TOPIK.find(t => t.pola.some(p => p.test(String(teks || "")))) || null;
}

/** Buang nomor panjang (HP, KTP, rekening, OTP disebut) dan email sebelum disimpan sebagai pengetahuan atau dikirim ke model. */
function saring(teks) {
  return String(teks || "")
    .replace(/[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+/g, "[email dihapus]")
    .replace(/(?:\+?62|\b0)8[\d\s.-]{6,15}\d/g, "[nomor dihapus]")
    .replace(/(?<![\d.,])\d{9,}(?![\d.,]?\d)/g, "[nomor dihapus]")
    .replace(/\b(otp|pin|password|kata\s*sandi|sandi)(\s*(saya|aku|ku|nya)?\s*(itu|adalah|=|:)\s*)\S+/gi, "$1$2[dihapus]");
}

const BILANGAN = { satu: 1, dua: 2, tiga: 3, empat: 4, lima: 5, enam: 6, tujuh: 7, delapan: 8, sembilan: 9, sepuluh: 10 };

/** Semua angka di teks, termasuk "tiga puluh" dan "tiga", sebagai kumpulan string. */
function angka(teks) {
  const t = String(teks).toLowerCase().replace(/\b(\w+) puluh\b/g, (utuh, k) => BILANGAN[k] ? String(BILANGAN[k] * 10) : utuh);
  return new Set((t.match(/\d+|[a-z]+/g) || []).map(k => /^\d/.test(k) ? String(Number(k)) : String(BILANGAN[k] || "")).filter(Boolean));
}

/** Angka digit di jawaban yang tidak ada di sumber mana pun. Nomor urut daftar ("1.") tidak dihitung. */
function angkaLiar(jawaban, sumber) {
  const dasar = angka(sumber), isi = String(jawaban).replace(/^\s*\d{1,2}[.)]\s/gm, "");
  return [...new Set((isi.match(/\d+/g) || []).map(n => String(Number(n))))].filter(n => !dasar.has(n));
}

function rapikan(teks) {
  const bersih = String(teks || "")
    .replace(/(\d)\s*[–—]\s*(\d)/g, "$1 sampai $2").replace(/\s*[–—]\s*/g, ", ")
    .replace(/\*\*|__|^#{1,6}\s+/gm, "")
    // "Belum tentu, Anda." menjadi "Belum tentu."
    .replace(/,\s*(?:Anda|kamu)(?=[.,!?])/gi, "")
    .replace(/[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}\s]+/gu, "")
    .replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  return help.cleanLinks(bersih).text;
}

// Kalimat yang tidak boleh keluar dari PioLearn, apa pun pertanyaannya.
const TERLARANG = [
  [/\brp\.?\s*\d|\b\d[\d.,]*\s*(ribu|rb|juta|jt)\b/i, "menyebut nominal"],
  [/\b(sertifikat|masa\s*aktif|refund|pengembalian\s*dana)\b/i, "menyebut info tetap di luar isian Owner"],
  [/\b(pasti|dijamin|garansi)\s*(viral|laku|untung|laris|berhasil|cuan)\b/i, "menjanjikan hasil"],
  [/\b(gpt-?\d|claude\s*(opus|sonnet|haiku)|aku\s*(adalah\s*)?(chatgpt|claude|gemini|gpt))/i, "menyebut model AI yang dipakai"],
  [/pusat\s*bantuan\s*(resmi\s*)?(kelas|itpio|member)|\b(hubungi|tanya(kan)?|kontak)\s*(langsung\s*)?(ke\s*)?(admin|pengajar|mentor)\s*(kelas|itpio)/i, "mengarahkan ke kontak kelas"],
  [/surabaya|sidoarjo/i, "menyebut nama kota"],
  [/\b(marker|penanda|jawaban\s*resmi|system\s*prompt|aturan\s*(nomor\s*)?\d)\b|\bwait,/i, "membocorkan arahan"],
];

/** Alasan jawaban ditolak, atau "" bila aman. Nominal yang ditulis member sendiri boleh diulang. */
function periksaJawaban(jawaban, pertanyaan = "") {
  const janji = help.checkPromises(jawaban);
  if (janji) return janji.reason;
  const kena = TERLARANG.find(([pola, alasan]) => pola.test(jawaban) && !(alasan === "menyebut nominal" && !angkaLiar(jawaban, pertanyaan).length));
  return kena ? kena[1] : "";
}

module.exports = { topikInfo, saring, angka, angkaLiar, rapikan, periksaJawaban, looksLikeInjection: help.looksLikeInjection };
