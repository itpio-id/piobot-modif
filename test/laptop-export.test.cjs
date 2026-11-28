// Seam: ekspor laptop (deploy/laptop/export-volumes.ps1) -> restore.sh tiket 05.
// Tes memakai volume docker uji bernama unik (bukan volume live) dan hanya jalan di Windows
// dengan Docker + Git Bash. Volume dan file uji dihapus sesudahnya.
const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const ROOT = path.resolve(__dirname, "..");
const LAPTOP = path.join(ROOT, "deploy", "laptop");
const KIT = path.join(ROOT, "deploy", "ec2", "backup");
const IMAGE = "ubuntu:24.04";
const posix = p => p.replace(/\\/g, "/");

function findBash() {
  const candidates = [path.join(process.env.ProgramFiles || "C:\\Program Files", "Git", "bin", "bash.exe")];
  const gitExec = spawnSync("git", ["--exec-path"], { encoding: "utf8" });
  if (gitExec.status === 0) candidates.push(path.resolve(gitExec.stdout.trim(), "..", "..", "..", "bin", "bash.exe"));
  return candidates.find(c => fs.existsSync(c)) || null;
}

function skipReason() {
  if (process.platform !== "win32") return "ekspor laptop hanya untuk Windows";
  if (spawnSync("docker", ["image", "inspect", IMAGE], { stdio: "ignore" }).status !== 0) {
    return `docker atau image ${IMAGE} tidak tersedia`;
  }
  return findBash() ? null : "Git Bash tidak ditemukan";
}

const SKIP = skipReason();
const BASH = SKIP ? null : findBash();
const it = (name, fn) => test(name, { skip: SKIP || false }, fn);

const BACKUP_KEY = "kunci-uji-ekspor-laptop-123";
const N8N_KEY = "n8nKunciContoh" + crypto.randomBytes(6).toString("hex");
const TAG = "piobot-t06-" + crypto.randomBytes(4).toString("hex");

const VOLUMES = [];
const DIRS = [];
test.after(() => {
  for (const v of VOLUMES) spawnSync("docker", ["volume", "rm", "-f", v], { stdio: "ignore" });
  for (const d of DIRS) fs.rmSync(d, { recursive: true, force: true });
});

function tmpDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  DIRS.push(dir);
  return dir;
}

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function docker(args, opts = {}) {
  const r = spawnSync("docker", args, { encoding: "utf8", ...opts });
  if (r.status !== 0) throw new Error(`docker ${args.join(" ")} gagal: ${r.stderr}`);
  return r.stdout;
}

// Volume uji berisi file dari objek {path: isi}.
function makeVolume(suffix, files) {
  const name = `${TAG}-${suffix}`;
  VOLUMES.push(name);
  const src = tmpDir("piobot-t06-src-");
  for (const [rel, content] of Object.entries(files)) write(path.join(src, rel), content);
  docker(["volume", "create", name]);
  // Lewat stdin, bukan bind mount folder Windows (bind mount kadang macet di Docker Desktop).
  const tar = spawnSync("tar", ["-C", src, "-cf", "-", "."], { maxBuffer: 64 << 20 });
  if (tar.status !== 0) throw new Error(`tar fixture gagal: ${tar.stderr}`);
  docker(["run", "--rm", "-i", "-v", `${name}:/dst`, IMAGE, "tar", "-C", "/dst", "-xf", "-"], {
    input: tar.stdout, encoding: undefined, timeout: 60000
  });
  return name;
}

function listVolume(name) {
  return docker(["run", "--rm", "-v", `${name}:/v:ro`, IMAGE, "sh", "-c", "cd /v && find . -type f | sort"])
    .trim().split("\n").filter(Boolean).map(f => f.replace(/^\.\//, ""));
}

function readVolumeFile(name, rel) {
  return docker(["run", "--rm", "-v", `${name}:/v:ro`, IMAGE, "cat", `/v/${rel}`]);
}

function runPs(script, args, env = {}) {
  return new Promise(resolve => {
    const child = spawn("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(LAPTOP, script), ...args
    ], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", c => { stdout += c; });
    child.stderr.on("data", c => { stderr += c; });
    child.on("close", code => resolve({ code, stdout, stderr, output: stdout + stderr }));
  });
}

function runRestore(archive, env) {
  return new Promise(resolve => {
    const child = spawn(BASH, [posix(path.join(KIT, "restore.sh")), posix(archive)], {
      env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"]
    });
    let output = "";
    child.stdout.on("data", c => { output += c; });
    child.stderr.on("data", c => { output += c; });
    child.on("close", code => resolve({ code, output }));
  });
}

function laptopFixture() {
  const n8n = makeVolume("n8n", {
    config: JSON.stringify({ encryptionKey: N8N_KEY }),
    "database.sqlite": "sqlite-data",
    "binaryData/laporan.pdf": "pdf",
    "binaryData/klip.MP4": "VIDEO"
  });
  const nineRouter = makeVolume("9router", { "db/data.json": '{"providers":[]}', "jwt-secret": "jwt" });
  const hermes = makeVolume("hermes", {
    "skills/tiket/SKILL.md": "# skill",
    "cron/jobs.json": "[]",
    "renders/promo.mp4": "VIDEO",
    ".cache/ms-playwright/chromium-1200/chrome": "BROWSER",
    "browser-profiles/default/Cookies": "PROFILE"
  });
  return { n8n, nineRouter, hermes, spec: `n8n=${n8n} 9router=${nineRouter} hermes=${hermes}` };
}

it("satu perintah menghasilkan arsip yang dipulihkan restore.sh ke volume kosong", async () => {
  const fx = laptopFixture();
  const out = path.join(tmpDir("piobot-t06-out-"), "laptop.tar.gz.gpg");
  const exp = await runPs("export-volumes.ps1", ["-Volumes", fx.spec, "-OutFile", out], {
    BACKUP_ENCRYPTION_KEY: BACKUP_KEY
  });
  assert.equal(exp.code, 0, exp.output);
  assert.ok(fs.statSync(out).size > 0, "arsip kosong");
  assert.ok(!exp.output.includes(BACKUP_KEY), "kunci backup tampil di layar");
  assert.ok(!exp.output.includes(N8N_KEY), "kunci n8n tampil di layar");

  const target = { n8n: `${TAG}-r-n8n`, nineRouter: `${TAG}-r-9router`, hermes: `${TAG}-r-hermes` };
  VOLUMES.push(...Object.values(target));
  const meta = tmpDir("piobot-t06-meta-");
  const res = await runRestore(out, {
    BACKUP_ENCRYPTION_KEY: BACKUP_KEY,
    BACKUP_ENV_FILE: path.join(meta, "tidak-ada.env"),
    RESTORE_VOLUMES: `n8n=${target.n8n} 9router=${target.nineRouter} hermes=${target.hermes}`,
    RESTORE_ENV_FILE: path.join(meta, "laptop.env"),
    RESTORE_META_DIR: path.join(meta, "restore-meta")
  });
  assert.equal(res.code, 0, res.output);

  assert.deepEqual(listVolume(target.n8n), ["binaryData/laporan.pdf", "config", "database.sqlite"]);
  assert.deepEqual(listVolume(target.nineRouter), ["db/data.json", "jwt-secret"]);
  assert.deepEqual(listVolume(target.hermes), ["cron/jobs.json", "skills/tiket/SKILL.md"]);
  assert.equal(JSON.parse(readVolumeFile(target.n8n, "config")).encryptionKey, N8N_KEY);

  // Kunci n8n dari file config ikut di env/.env arsip, untuk .env server (W10).
  const env = fs.readFileSync(path.join(meta, "laptop.env"), "utf8");
  assert.match(env, new RegExp(`^N8N_ENCRYPTION_KEY=${N8N_KEY}$`, "m"));
  const manifest = fs.readFileSync(path.join(meta, "restore-meta", "manifest.txt"), "utf8");
  assert.match(manifest, /^format=1$/m);
  assert.match(manifest, /^kind=full$/m);
  assert.match(manifest, /^volumes=n8n 9router hermes$/m);
  assert.match(manifest, /^semester=\d{4}-H[12]$/m);
  assert.ok(fs.existsSync(path.join(meta, "restore-meta", "app-version.txt")));
});

it("tanpa file config n8n ekspor dibatalkan, kunci n8n tidak dibuat baru", async () => {
  const n8n = makeVolume("n8n-kosong", { "database.sqlite": "sqlite-data" });
  const dir = tmpDir("piobot-t06-out-");
  const out = path.join(dir, "laptop.tar.gz.gpg");
  const exp = await runPs("export-volumes.ps1", ["-Volumes", `n8n=${n8n}`, "-OutFile", out], {
    BACKUP_ENCRYPTION_KEY: BACKUP_KEY
  });
  assert.equal(exp.code, 1, exp.output);
  assert.match(exp.output, /config/);
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.deepEqual(listVolume(n8n), ["database.sqlite"], "volume sumber berubah");
});

function clipboard(action, text) {
  const cmd = action === "get" ? "Get-Clipboard -Raw" : "Set-Clipboard -Value $env:T06_CLIP";
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", cmd], {
    encoding: "utf8", env: { ...process.env, T06_CLIP: text || " " }
  });
  return (r.stdout || "").replace(/\r?\n$/, "");
}

it("helper menyalin kunci n8n ke clipboard tanpa menampilkannya", async () => {
  const n8n = makeVolume("n8n-clip", { config: JSON.stringify({ encryptionKey: N8N_KEY }) });
  const before = clipboard("get");
  try {
    const r = await runPs("copy-n8n-key.ps1", ["-Volume", n8n, "-NoWait"]);
    assert.equal(r.code, 0, r.output);
    assert.ok(!r.output.includes(N8N_KEY), "kunci n8n tampil di layar");
    assert.equal(clipboard("get"), N8N_KEY);
  } finally {
    clipboard("set", before);
  }
});

it("tanpa kunci di env dan tanpa terminal interaktif, ekspor gagal tanpa arsip", async () => {
  const n8n = makeVolume("n8n-tanpa-kunci", { config: JSON.stringify({ encryptionKey: N8N_KEY }) });
  const dir = tmpDir("piobot-t06-out-");
  const exp = await runPs("export-volumes.ps1", ["-Volumes", `n8n=${n8n}`, "-OutFile", path.join(dir, "a.gpg")], {
    BACKUP_ENCRYPTION_KEY: ""
  });
  assert.equal(exp.code, 1, exp.output);
  assert.match(exp.output, /BACKUP_ENCRYPTION_KEY/);
  assert.deepEqual(fs.readdirSync(dir), []);
});
