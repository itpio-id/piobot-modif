// Satu sumber alamat publik aplikasi untuk semua link yang dibuat server (OAuth, redirect, invoice, push, Drive).
// Mode produksi = NODE_ENV=production. Di produksi APP_URL wajib diisi; tanpa itu server menolak jalan.

function isProduction(env = process.env) {
  return String(env.NODE_ENV || "").trim().toLowerCase() === "production";
}

function publicUrl(env = process.env) {
  const configured = String(env.APP_URL || "").trim().replace(/\/+$/, "");
  if (configured) return configured;
  // Vercel menyediakan domain produksinya sendiri lewat env sistem.
  const vercelHost = String(env.VERCEL_PROJECT_PRODUCTION_URL || "").trim().replace(/\/+$/, "");
  if (vercelHost) return "https://" + vercelHost;
  if (isProduction(env)) throw new Error("APP_URL wajib diisi di mode produksi (NODE_ENV=production), contoh APP_URL=https://pioassist.itpio.id.");
  return `http://localhost:${Number(env.PORT) || 8765}`;
}

module.exports = { isProduction, publicUrl };
