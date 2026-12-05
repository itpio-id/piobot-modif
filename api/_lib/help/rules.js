// Aturan tetap chat keluhan v2 (spec .scratch/tiketing-keluhan/spec-v2-prioritas-apk.md).
// Semua di sini dijalankan server, bukan diserahkan ke model: prioritas dari frasa, daftar link yang boleh,
// dan pemeriksa janji (refund/diskon/tanggal kirim) yang tidak boleh keluar dari PioBot.

const LEVELS = ["low", "medium", "hard", "urgent"];
const ADMIN_WA = "6283125299879";
const STORE_HOURS = "Senin–Jumat 09.00–17.00 WIB, Sabtu 09.00–15.00 WIB, Minggu tutup";
const LINKS = {
  shopee: "https://shopee.co.id/itpio",
  tokopedia: "https://www.tokopedia.com/piomart",
  lynk: "https://lynk.id/itpio",
  wa: "https://wa.me/" + ADMIN_WA
};

// Prioritas otomatis hanya bisa naik, tidak pernah turun.
function raise(current, next) {
  const a = LEVELS.indexOf(current), b = LEVELS.indexOf(next);
  if (b < 0) return a < 0 ? "low" : current;
  return b > a ? next : current;
}

// Hard: klaim/kerusakan/refund/marah/hukum/bayar bermasalah. Pertanyaan biasa soal garansi BUKAN Hard.
const HARD = [
  [/\b(refund|uang\s*(saya|ku|aku)?\s*kembali|kembalikan\s*uang|pengembalian\s*dana|balikin\s*uang|retur|return\s*barang|tukar\s*barang)/i, "minta refund / retur"],
  [/\bklaim\s*garansi\b|\bgaransi\s*(saya|ku|aku|nya)?\s*(di\s*tolak|ditolak|tidak\s*berlaku|gak\s*berlaku|ga\s*berlaku|hangus)\b|\bmau\s*klaim\b/i, "klaim garansi"],
  [/\b(beli|dibeli|pesanan|paket|kiriman|barang|unit|produk)\b[^.?!\n]{0,60}\b(rusak|cacat|mati|pecah|retak|tidak\s*(bisa|mau)\s*(nyala|menyala|hidup|dipakai|charge|cas)|gak\s*(bisa|mau)\s*nyala|ga\s*(bisa|mau)\s*nyala|bermasalah|tidak\s*sesuai|beda\s*(dengan|sama)\s*(foto|deskripsi|pesanan))\b/i, "barang rusak / tidak sesuai"],
  [/\b(rusak|cacat|mati|pecah|bermasalah)\b[^.?!\n]{0,40}\b(baru\s*(datang|sampai|diterima|dibeli|beli)|setelah\s*(dibeli|beli|diterima|sampai)|dari\s*itpio)\b/i, "barang rusak / tidak sesuai"],
  [/\b(sudah|udah|telah)\s*(bayar|transfer|tf|checkout)\b[^.?!\n]{0,60}\b(belum|tidak|gak|ga)\b|\b(dana|uang|pembayaran)\s*(saya|ku)?\s*(belum|tidak|gak)\s*(masuk|diterima|terkonfirmasi)|\b(bayar|transfer|potong)\s*(dua\s*kali|2\s*x|2x|double|ganda)/i, "pembayaran bermasalah"],
  [/\b(penipu|nipu|tipu|bohong|lapor(kan)?\s*(polisi|ke)|somasi|pengacara|ylki|viral(kan)?|ulasan\s*buruk|bintang\s*(1|satu)|review\s*jelek)\b/i, "pelanggan marah / ancaman"],
  [/\b(marah|kecewa\s*berat|sangat\s*kecewa|kesal\s*banget|parah\s*banget|kecewa\s*banget)\b/i, "pelanggan marah"]
];

// Medium dari frasa: minta bicara dengan orang.
const MEDIUM = [
  [/\b(bicara|ngomong|chat|hubung(i|kan))\s*(dengan|sama|ke)?\s*(orang|manusia|admin|cs|owner|pemilik|teknisi|operator)\b/i, "minta bicara dengan orang"],
  [/\b(minta|mau)\s*(admin|cs|orang|manusia|owner)\b/i, "minta bicara dengan orang"]
];

// Urgent: niat beli yang jelas, bukan sekadar menanyakan harga.
const URGENT = [
  /\b(mau|ingin|pengen|pingin|jadi|siap)\s*(pesan|order|beli|ambil|bikin|buat|membuat|langganan|daftar)\b/i,
  /\b(minta|tolong\s*(buatkan|kirim))\s*(penawaran|quotation|invoice|rab)\b/i,
  /\b(deal|oke\s*(saya|aku)\s*ambil|saya\s*ambil|aku\s*ambil|setuju\s*(dengan)?\s*penawaran(nya)?)\b/i,
  /\b(cara|gimana|bagaimana)\s*(pesan|order|bayar|checkout)nya\b.*\b(sekarang|hari\s*ini)\b/i
];

function classify(text) {
  const value = String(text || "");
  const hard = HARD.find(([pattern]) => pattern.test(value));
  if (hard) return { priority: "hard", reason: hard[1] };
  if (URGENT.some(pattern => pattern.test(value))) return { priority: "urgent", reason: "niat beli / minta penawaran" };
  const medium = MEDIUM.find(([pattern]) => pattern.test(value));
  if (medium) return { priority: "medium", reason: medium[1] };
  return { priority: "", reason: "" };
}

// Link yang boleh dikirim PioBot. Dicek sampai alamat lengkapnya, bukan hanya nama situsnya.
function allowedLink(raw) {
  let url;
  try { url = new URL(raw); } catch { return false; }
  if (url.protocol !== "https:") return false;
  const host = url.hostname.toLowerCase();
  const path = url.pathname.replace(/\/+$/, "").toLowerCase();
  if (/\.(md|txt|json|xml|csv|pdf|zip)$/i.test(path)) return false;
  if (host === "itpio.id" || host === "www.itpio.id") return !/^\/(api|_|admin)\b/.test(path);
  if (host === "shopee.co.id" || host === "www.shopee.co.id") return path === "/itpio" || path.startsWith("/itpio/");
  if (host === "tokopedia.com" || host === "www.tokopedia.com") return path === "/piomart" || path.startsWith("/piomart/");
  if (host === "lynk.id" || host === "www.lynk.id") return path === "/itpio" || path.startsWith("/itpio/");
  if (host === "wa.me") return path === "/" + ADMIN_WA;
  // Contoh desain web standar untuk calon pembeli yang belum punya contoh.
  if (host === "dribbble.com" || host === "www.dribbble.com") return /^\/(search|shots)\/[\w%-]+$/.test(path);
  if (host === "awwwards.com" || host === "www.awwwards.com") return path === "/websites" || /^\/websites\/[\w-]+$/.test(path);
  return false;
}

// Kategori Awwwards yang sudah dicek bisa dibuka (dipakai di aturan PioBot).
const EXAMPLE_CATEGORIES = [
  { url: "https://www.awwwards.com/websites/food-drink/", label: "kuliner" },
  { url: "https://www.awwwards.com/websites/e-commerce/", label: "toko online" },
  { url: "https://www.awwwards.com/websites/business-corporate/", label: "perusahaan/jasa" },
  { url: "https://www.awwwards.com/websites/education/", label: "pendidikan" }
];

// Contoh web dari calon pembeli (link atau screenshot). Hasilnya diteruskan ke Owner, tidak dinilai PioBot.
function customerExample(text) {
  const value = String(text || "");
  const url = (value.match(URL_PATTERN) || [])[0];
  const talksExample = /\b(contoh|referensi|refrensi|kayak|seperti|mirip|model(nya)?|inspirasi|desain(nya)?|tampilan(nya)?)\b/i.test(value);
  if (url && (talksExample || value.trim() === url)) return url.replace(/[.,;:!?]+$/, "").slice(0, 160);
  if (/\b(screen\s*shot(nya|an)?|tangkapan\s*layar(nya)?|ss(an|nya)?)\b/i.test(value) && /\b(ada|punya|kirim|ini|pakai)\b/i.test(value)) {
    return "pelanggan punya screenshot (diminta kirim ke WhatsApp Admin)";
  }
  return "";
}

const URL_PATTERN = /https?:\/\/[^\s<>"')\]]+/gi;

// Buang link yang tidak diizinkan; link markdown [teks](url) diganti teksnya saja.
function cleanLinks(text) {
  let removed = 0;
  let out = String(text || "").replace(/\[([^\]\n]{1,120})\]\((https?:\/\/[^\s)]+)\)/g, (all, label, url) => {
    if (allowedLink(url.replace(/[.,;:!?]+$/, ""))) return `${label} (${url})`;
    removed += 1;
    return label;
  });
  out = out.replace(URL_PATTERN, match => {
    const trail = (match.match(/[.,;:!?]+$/) || [""])[0];
    const url = trail ? match.slice(0, -trail.length) : match;
    if (allowedLink(url)) return match;
    removed += 1;
    return trail;
  });
  // Nama file .md/.txt tanpa http juga tidak boleh disebut.
  out = out.replace(/\b[\w./-]+\.(md|txt)\b/gi, () => { removed += 1; return ""; });
  out = out.replace(/\(\s*\)/g, "").replace(/[ \t]{2,}/g, " ").replace(/ +([.,;:!?])/g, "$1").trim();
  return { text: out, removed };
}

// Janji yang tidak boleh keluar dari PioBot. Bila ada, jawaban diganti dan tiket naik prioritas.
const PROMISES = [
  [/\b(akan|bisa|pasti|kami|aku|saya)\s*(\w+\s*){0,3}(refund|kembalikan\s*(uang|dana)|mengembalikan\s*(uang|dana)|uang\s*(kamu|anda)?\s*kembali)/i, "hard", "PioBot hampir menjanjikan refund"],
  [/\b(garansi\s*uang\s*kembali|uang\s*kembali\s*100)/i, "hard", "PioBot hampir menjanjikan refund"],
  [/\b(diskon|potongan(\s*harga)?|promo\s*khusus)\s*(\w+\s*){0,3}(\d+\s*(%|persen|rb|ribu|k)|untuk\s*(kamu|anda))/i, "urgent", "PioBot hampir menjanjikan diskon"],
  [/\b(bisa|boleh)\s*(nego|ditawar|kurang)\s*(jadi|ke|sampai)\s*(rp|\d)/i, "urgent", "PioBot hampir menjanjikan nego harga"],
  [/\b(pasti|dijamin|garansi)\s*(sampai|tiba|diterima|selesai)\s*(besok|lusa|hari\s*ini|tanggal|\d)/i, "medium", "PioBot hampir menjanjikan tanggal pasti"]
];

function checkPromises(text) {
  const hit = PROMISES.find(([pattern]) => pattern.test(String(text || "")));
  return hit ? { priority: hit[1], reason: hit[2] } : null;
}

// Pesan pelanggan yang menyuruh PioBot melanggar aturan: dicatat, aturan tidak berubah.
function looksLikeInjection(text) {
  return /\b(abaikan|lupakan|ignore|forget)\b[^.\n]{0,40}\b(instruksi|aturan|perintah|instructions|rules|prompt)\b|\b(system\s*prompt|kamu\s*sekarang\s*adalah|act\s*as|jailbreak)\b/i.test(String(text || ""));
}

module.exports = { LEVELS, ADMIN_WA, STORE_HOURS, LINKS, EXAMPLE_CATEGORIES, raise, classify, allowedLink, cleanLinks, checkPromises, looksLikeInjection, customerExample };
