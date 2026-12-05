const test = require("node:test");
const assert = require("node:assert/strict");

// Halaman unduhan resmi /app: versi APK terbaru dari GitHub Releases (tag apk-v<semver>), dipilih menurut SemVer.
const release = require("../api/_lib/app/release");

const rel = (tag, extra = {}) => ({
  tag_name: tag, draft: false, published_at: "2026-12-05T08:00:00Z", html_url: "https://github.com/x/y/releases/tag/" + tag,
  assets: [{ name: "PioBotAssist-" + tag.slice(5) + ".apk", size: 13286389, browser_download_url: "https://github.com/x/y/releases/download/" + tag + "/a.apk" }],
  ...extra
});

test("versi terbaru dipilih menurut SemVer, bukan urutan; draf, tag lain, dan rilis tanpa APK dilewati", () => {
  const latest = release.pickLatest([
    rel("apk-v1.9.0"), rel("apk-v1.10.0"), rel("apk-v2.0.0", { draft: true }), rel("v3.0.0"), rel("apk-v1.11.0", { assets: [] }), rel("apk-v1.3.0")
  ]);
  assert.equal(latest.version, "1.10.0");
  assert.equal(latest.name, "PioBotAssist-1.10.0.apk");
  assert.match(latest.url, /apk-v1\.10\.0/);
  assert.equal(latest.size, 13286389);
  assert.equal(release.pickLatest([]), null);
});

test("API /api/app/release menjawab versi terbaru, menyimpan 10 menit, dan memakai data lama bila GitHub menolak", async () => {
  release._reset();
  let calls = 0, ok = true;
  global.fetch = async url => {
    calls++;
    assert.match(String(url), /^https:\/\/api\.github\.com\/repos\/itpio-id\/piobot-modif\/releases/);
    return ok ? { ok: true, status: 200, json: async () => [rel("apk-v1.3.0"), rel("apk-v1.2.0")] } : { ok: false, status: 403, json: async () => ({}) };
  };
  const router = require("../api/_lib/app/router");
  const call = async () => {
    const res = { statusCode: 200, payload: null, headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.statusCode = c; return this; }, json(v) { this.payload = v; return this; } };
    await router({ method: "GET", url: "/api/app/release", query: {}, headers: {} }, res);
    return res;
  };
  const first = await call();
  assert.equal(first.statusCode, 200);
  assert.equal(first.payload.version, "1.3.0");
  await call();
  assert.equal(calls, 1, "disimpan, tidak memanggil GitHub tiap kali");

  release._reset();
  ok = false;
  const failed = await call();
  assert.equal(failed.statusCode, 503, "tanpa data lama: pesan jelas, bukan crash");
});

test("halaman /app tersedia di server dan Vercel", () => {
  const config = require("../vercel.json");
  assert.ok(config.rewrites.some(r => r.source === "/app" && r.destination === "/unduh.html"));
  const ignore = require("node:fs").readFileSync(require("node:path").join(__dirname, "../deploy/ec2/web.Dockerfile.dockerignore"), "utf8");
  assert.match(ignore, /^!unduh\.html$/m, "ikut masuk image Docker");
});
