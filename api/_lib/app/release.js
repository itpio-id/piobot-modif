// Versi APK terbaru untuk halaman unduhan resmi /app: diambil dari GitHub Releases repo ini
// (tag apk-v<MAJOR.MINOR.PATCH>, dibuat workflow android-apk.yml). Repo publik, jadi tanpa token.
// Batas API GitHub tanpa token 60 permintaan/jam per IP server, jadi hasilnya disimpan 10 menit.
const REPO = () => String(process.env.APP_RELEASE_REPO || "itpio-id/piobot-modif").trim();
const CACHE_MS = 10 * 60_000;
let cache = { value: null, until: 0 };

function semver(tag) {
  const m = /^apk-v(\d+)\.(\d+)\.(\d+)$/.exec(String(tag || ""));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function newer(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

// Rilis terbaru menurut SemVer (bukan urutan waktu), hanya yang punya berkas .apk dan bukan draf.
function pickLatest(releases) {
  let best = null;
  for (const r of Array.isArray(releases) ? releases : []) {
    const version = semver(r && r.tag_name);
    const asset = (r && r.assets || []).find(a => /\.apk$/i.test(a.name || ""));
    if (!version || !asset || r.draft) continue;
    if (!best || newer(version, best.parts)) {
      best = {
        parts: version, version: version.join("."), name: asset.name, size: Number(asset.size) || 0,
        url: asset.browser_download_url, publishedAt: r.published_at || null, page: r.html_url || null
      };
    }
  }
  if (!best) return null;
  const { parts, ...out } = best;
  return out;
}

async function latestRelease(fetchImpl = fetch) {
  if (cache.value && cache.until > Date.now()) return cache.value;
  const response = await fetchImpl(`https://api.github.com/repos/${REPO()}/releases?per_page=30`, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "PioBot-server" },
    signal: AbortSignal.timeout(8000)
  });
  if (!response.ok) {
    if (cache.value) return cache.value; // GitHub sedang menolak: pakai data terakhir.
    throw Object.assign(new Error("Daftar rilis APK tidak dapat dibaca."), { status: 503, expose: true });
  }
  const value = pickLatest(await response.json());
  cache = { value, until: Date.now() + CACHE_MS };
  return value;
}

module.exports = { latestRelease, pickLatest, _reset: () => { cache = { value: null, until: 0 }; } };
