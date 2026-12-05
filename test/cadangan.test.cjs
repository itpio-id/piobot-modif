// Tiket 10: cadangan PC (deploy/cadangan). Script PowerShell, jadi hanya jalan di Windows.
// Docker, rclone, Cloudflare, dan server utama diganti stub: docker.cmd/rclone.cmd di PATH yang mencatat
// panggilan, "Drive" = folder lokal berisi arsip buatan backup.sh asli (mode tujuan lokal), server
// kesehatan = server HTTP lokal. Dekripsi dan pemulihan memakai restore.sh asli (mode folder volume).
const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const ROOT = path.resolve(__dirname, "..");
const CADANGAN = path.join(ROOT, "deploy", "cadangan");
const LIB = path.join(CADANGAN, "cadangan-lib.ps1");
const KIT = path.join(ROOT, "deploy", "ec2", "backup");
const posix = p => p.replace(/\\/g, "/");

function findBash() {
  const candidates = [path.join(process.env.ProgramFiles || "C:\\Program Files", "Git", "bin", "bash.exe")];
  const gitExec = spawnSync("git", ["--exec-path"], { encoding: "utf8" });
  if (gitExec.status === 0) candidates.push(path.resolve(gitExec.stdout.trim(), "..", "..", "..", "bin", "bash.exe"));
  return candidates.find(c => fs.existsSync(c)) || null;
}

const WINDOWS_SKIP = process.platform === "win32" ? null : "script cadangan hanya untuk Windows (PowerShell 5.1)";
const BASH = WINDOWS_SKIP ? null : findBash();
function flowSkip() {
  if (WINDOWS_SKIP) return WINDOWS_SKIP;
  if (!BASH) return "Git Bash tidak ditemukan";
  const probe = spawnSync(BASH, ["-c", "for t in gpg gzip git; do command -v $t >/dev/null || echo $t; done; tar --version | grep -q 'GNU tar' || echo GNU-tar"], { encoding: "utf8" });
  return probe.status === 0 && !probe.stdout.trim() ? null : `alat tidak tersedia: ${probe.stdout || probe.stderr}`;
}
const FLOW_SKIP = flowSkip();
const it = (name, fn) => test(name, { skip: WINDOWS_SKIP || false }, fn);
const itFlow = (name, fn) => test(name, { skip: FLOW_SKIP || false }, fn);

const DIRS = [];
const SERVERS = [];
test.after(() => {
  for (const s of SERVERS) s.close();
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

// Server HTTP lokal: handler(req, res). Mengembalikan URL dasar.
function serve(handler) {
  return new Promise(resolve => {
    const server = http.createServer(handler);
    SERVERS.push(server);
    server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${server.address().port}`));
  });
}
const healthy = () => serve((req, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end('{"ok":true}'); });
// Port yang pasti tertutup: buka lalu tutup.
function closedUrl() {
  return new Promise(resolve => {
    const s = http.createServer();
    s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(`http://127.0.0.1:${port}`)); });
  });
}

function runPowerShell(args, env = {}) {
  return new Promise(resolve => {
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", ...args], {
      env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "", stderr = "";
    child.stdout.on("data", c => { stdout += c; });
    child.stderr.on("data", c => { stderr += c; });
    child.on("close", code => resolve({ code, stdout, stderr, output: stdout + stderr }));
  });
}
// Panggil fungsi lib, hasil JSON di stdout.
async function lib(code, env = {}) {
  const script = `$ErrorActionPreference = 'Stop'; Set-StrictMode -Version 2; . '${LIB}'\n${code}`;
  const r = await runPowerShell(["-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], env);
  assert.equal(r.code, 0, r.output);
  return JSON.parse(r.stdout);
}
const runScript = (script, args, env) => runPowerShell(["-File", path.join(CADANGAN, script), ...args], env);

// ---------- Keputusan murni ----------

it("menolak bila server utama hidup, kecuali -Paksa dengan kalimat konfirmasi persis", async () => {
  const d = await lib(`[ordered]@{
    mati = Get-PrimaryDecision 'mati' $false $null
    hidup = Get-PrimaryDecision 'hidup' $false $null
    tidakPasti = Get-PrimaryDecision 'tidak-pasti' $false $null
    paksaKosong = Get-PrimaryDecision 'hidup' $true $null
    paksaSalah = Get-PrimaryDecision 'hidup' $true 'server sudah saya matikan'
    paksaBenar = Get-PrimaryDecision 'hidup' $true 'SERVER SUDAH SAYA MATIKAN'
  } | ConvertTo-Json -Compress`);
  assert.deepEqual(d, {
    mati: "jalan", hidup: "tolak", tidakPasti: "tolak", paksaKosong: "tolak-konfirmasi",
    paksaSalah: "tolak-konfirmasi", paksaBenar: "jalan-dipaksa"
  });
});

it("status kesehatan: 2xx = hidup; 5xx, port tertutup, waktu habis = mati", async () => {
  const ok = await healthy();
  const down = await serve((req, res) => { res.writeHead(502); res.end("bad gateway"); });
  const hang = await serve(() => {});
  const closed = await closedUrl();
  const d = await lib(`[ordered]@{
    ok = (Get-HealthState '${ok}/api/health' 5).State
    down = (Get-HealthState '${down}/api/health' 5).State
    closed = (Get-HealthState '${closed}/api/health' 5).State
    hang = (Get-HealthState '${hang}/api/health' 1).State
  } | ConvertTo-Json -Compress`);
  assert.deepEqual(d, { ok: "hidup", down: "mati", closed: "mati", hang: "mati" });
});

it("memilih backup lengkap terbaru dari daftar Drive", async () => {
  const entries = [
    { Path: "terbaru/piobot-full.tar.gz.gpg", Size: 900, ModTime: "2026-11-29T02:00:00Z", IsDir: false },
    { Path: "terbaru/piobot-db.tar.gz.gpg", Size: 50, ModTime: "2026-11-30T02:00:00Z", IsDir: false },
    { Path: "arsip/2026-H2/piobot-full-2026-07-05.tar.gz.gpg", Size: 800, ModTime: "2026-07-05T02:00:00Z", IsDir: false },
    { Path: "arsip/2026-H2/piobot-full-2026-11-30.tar.gz.gpg", Size: 0, ModTime: "2026-11-30T03:00:00Z", IsDir: false },
    { Path: "arsip/2026-H2/piobot-full-2026-12-01.tar.gz.gpg.part", Size: 10, ModTime: "2026-12-01T03:00:00Z", IsDir: false },
    { Path: "lain/piobot-full.tar.gz.gpg", Size: 10, ModTime: "2026-12-01T03:00:00Z", IsDir: false }
  ];
  const onlyArchive = entries.filter(e => !e.Path.startsWith("terbaru/piobot-full"));
  // Minggu pertama semester: salinan arsip diunggah beberapa detik setelah terbaru/ (isi sama).
  const sameRun = [
    { Path: "terbaru/piobot-full.tar.gz.gpg", Size: 900, ModTime: "2026-07-05T02:00:00Z", IsDir: false },
    { Path: "arsip/2026-H2/piobot-full-2026-07-05.tar.gz.gpg", Size: 900, ModTime: "2026-07-05T02:00:09Z", IsDir: false }
  ];
  // terbaru/ jauh lebih lama dari arsip (mis. terbaru/ pernah dipulihkan dari Trash): arsip menang.
  const staleLatest = [
    { Path: "terbaru/piobot-full.tar.gz.gpg", Size: 900, ModTime: "2026-06-01T02:00:00Z", IsDir: false },
    { Path: "arsip/2026-H2/piobot-full-2026-07-05.tar.gz.gpg", Size: 900, ModTime: "2026-07-05T02:00:09Z", IsDir: false }
  ];
  const d = await lib(`[ordered]@{
    a = (Select-LatestBackup ($env:T_A | ConvertFrom-Json)).Path
    b = (Select-LatestBackup ($env:T_B | ConvertFrom-Json)).Path
    c = $null -eq (Select-LatestBackup ($env:T_C | ConvertFrom-Json))
    sama = (Select-LatestBackup ($env:T_D | ConvertFrom-Json)).Path
    basi = (Select-LatestBackup ($env:T_E | ConvertFrom-Json)).Path
    remote = Join-RemotePath 'gdrive:PioBot-Backup' 'terbaru/x'
    root = Join-RemotePath 'gdrive:' 'terbaru/x'
  } | ConvertTo-Json -Compress`, {
    T_A: JSON.stringify(entries), T_B: JSON.stringify(onlyArchive), T_C: "[]",
    T_D: JSON.stringify(sameRun), T_E: JSON.stringify(staleLatest)
  });
  assert.deepEqual(d, {
    a: "terbaru/piobot-full.tar.gz.gpg", b: "arsip/2026-H2/piobot-full-2026-07-05.tar.gz.gpg", c: true,
    sama: "terbaru/piobot-full.tar.gz.gpg", basi: "arsip/2026-H2/piobot-full-2026-07-05.tar.gz.gpg",
    remote: "gdrive:PioBot-Backup/terbaru/x", root: "gdrive:terbaru/x"
  });
});

const SHA = "0123456789abcdef0123456789abcdef01234567";
const RECORDED = [
  `commit=${SHA}`, "dirty=no",
  "image.piobot-web=piobot-web:local",
  "image.caddy=caddy:2.11.9",
  "image.n8n=docker.n8n.io/n8nio/n8n:2.48.7",
  "image.n8n.id=sha256:abc",
  "image.9router=decolua/9router:0.5.123",
  "image.hermes-agent=nousresearch/hermes-agent:v0.23.1"
];
const RUNNING = {
  caddy: "caddy:2.11.9",
  "piobot-web": "piobot-web:cadangan-0123456789ab",
  n8n: "docker.n8n.io/n8nio/n8n:2.48.7",
  "9router": "decolua/9router:0.5.123",
  "hermes-agent": "nousresearch/hermes-agent:v0.23.1",
  cloudflared: "cloudflare/cloudflared:2026.11.1"
};
const psLine = (svc, image, project = "piobot-cadangan", state = "running") => JSON.stringify({
  ID: `id-${svc}`, Image: image, State: state, Names: `${project}-${svc}-1`,
  Labels: `com.docker.compose.oneoff=False,com.docker.compose.project=${project},com.docker.compose.service=${svc}`
});

it("versi yang jalan dibandingkan dengan app-version.txt backup", async () => {
  const lines = svcs => Object.entries(svcs).map(([s, i]) => psLine(s, i)).join("\n");
  const noHermes = { ...RUNNING };
  delete noHermes["hermes-agent"];
  const d = await lib(`
    $rec = Read-KeyValue ($env:T_REC -split "\`n")
    $ok = ConvertFrom-DockerPs ($env:T_OK -split "\`n")
    [ordered]@{
      cocok = @(Compare-AppVersion $rec $env:T_SHA $ok)
      commitBeda = @(Compare-AppVersion $rec 'ffffffffffffffffffffffffffffffffffffffff' $ok)
      imageBeda = @(Compare-AppVersion $rec $env:T_SHA (ConvertFrom-DockerPs ($env:T_N8N -split "\`n")))
      kurang = @(Compare-AppVersion $rec $env:T_SHA (ConvertFrom-DockerPs ($env:T_KURANG -split "\`n")))
      tanpaCommit = @(Compare-AppVersion (Read-KeyValue @('commit=unknown')) $env:T_SHA $ok)
    } | ConvertTo-Json -Compress`, {
    T_REC: RECORDED.join("\n"), T_SHA: SHA, T_OK: lines(RUNNING),
    T_N8N: lines({ ...RUNNING, n8n: "docker.n8n.io/n8nio/n8n:2.50.0" }),
    T_KURANG: lines(noHermes)
  });
  assert.deepEqual(d.cocok, []);
  assert.deepEqual(d.commitBeda, [`commit yang jalan ffffffffffffffffffffffffffffffffffffffff, tercatat di backup ${SHA}`]);
  assert.deepEqual(d.imageBeda, ["image n8n yang jalan docker.n8n.io/n8nio/n8n:2.50.0, tercatat di backup docker.n8n.io/n8nio/n8n:2.48.7"]);
  assert.deepEqual(d.kurang, ["layanan hermes-agent tidak jalan"]);
  assert.deepEqual(d.tanpaCommit, ["backup tidak mencatat commit aplikasi"]);
});

it(".env server diubah untuk host cadangan tanpa rahasia backup", async () => {
  const server = [
    "# .env server",
    "PUBLIC_HOST=pioassist.contoh.invalid",
    "TEST_HOST=uji.contoh.invalid",
    "APP_URL=https://pioassist.contoh.invalid",
    "GOOGLE_REDIRECT_URI=https://pioassist.contoh.invalid/api/auth/callback/google",
    "CLICKUP_REDIRECT_URI=\"https://pioassist.contoh.invalid/api/clickup/callback\"",
    "BACKUP_ENCRYPTION_KEY=rahasia-backup",
    "SUPABASE_DB_URL=postgresql://x:rahasia-db@pooler.invalid:5432/postgres",
    "HEALTHCHECK_FULL_URL=https://hc-ping.invalid/abc",
    "N8N_ENCRYPTION_KEY=n8n$kunci with spaces",
    "SUPABASE_URL=https://proj.supabase.invalid"
  ];
  const out = await lib(`ConvertTo-Json -Compress -InputObject @(ConvertTo-StandbyEnv ($env:T_ENV -split "\`n") 'https://cadangan.contoh.invalid/')`,
    { T_ENV: server.join("\r\n") });
  const text = out.join("\n");
  assert.ok(!/pioassist\.contoh\.invalid|uji\.contoh/.test(text), text);
  assert.ok(!/rahasia-backup|rahasia-db|hc-ping/.test(text), text);
  for (const line of [
    "APP_URL=https://cadangan.contoh.invalid",
    "PUBLIC_HOST=cadangan.contoh.invalid",
    "TEST_HOST=",
    "GOOGLE_REDIRECT_URI=https://cadangan.contoh.invalid/api/auth/callback/google",
    "CLICKUP_REDIRECT_URI=\"https://cadangan.contoh.invalid/api/clickup/callback\"",
    "N8N_ENCRYPTION_KEY=n8n$kunci with spaces",
    "SUPABASE_URL=https://proj.supabase.invalid"
  ]) assert.ok(out.includes(line), `tidak ada: ${line}\n${text}`);
});

it("Hermes lain yang jalan di PC terdeteksi; file rahasia di dalam repo ditolak", async () => {
  const d = await lib(`
    $c = ConvertFrom-DockerPs ($env:T_PS -split "\`n")
    [ordered]@{
      asing = @(Find-ForeignHermes $c 'piobot-cadangan' | ForEach-Object { $_.Project })
      dalam = Test-PathInside 'C:\\repo\\deploy\\x.env' 'C:\\repo'
      luar = Test-PathInside 'C:\\repo-rahasia\\x.env' 'C:\\repo'
    } | ConvertTo-Json -Compress`, {
    T_PS: [psLine("hermes-agent", "nousresearch/hermes-agent:v0.23.1"),
      psLine("hermes-agent", "nousresearch/hermes-agent:v0.23.1", "docker"),
      psLine("n8n", "docker.n8n.io/n8nio/n8n:2.48.7", "docker")].join("\n")
  });
  assert.deepEqual(d, { asing: ["docker"], dalam: true, luar: false });
});

// ---------- Script dengan stub ----------

const STUB = `
const fs = require("fs"), path = require("path");
const [tool, ...args] = process.argv.slice(2);
const dir = process.env.STUB_DIR;
fs.appendFileSync(path.join(dir, "calls.jsonl"), JSON.stringify({ tool, args, env: {
  token: process.env.CADANGAN_TUNNEL_TOKEN || null, key: process.env.BACKUP_ENCRYPTION_KEY || null,
  tunnelConfig: process.env.CADANGAN_TUNNEL_CONFIG || null, caddyfile: process.env.CADANGAN_CADDYFILE || null,
  imageTag: process.env.APP_IMAGE_TAG || null } }) + "\\n");
const stateFile = path.join(dir, "containers.json");
const load = () => fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, "utf8")) : [];
const save = list => fs.writeFileSync(stateFile, JSON.stringify(list));
const label = c => "com.docker.compose.project=" + c.project + ",com.docker.compose.service=" + c.service;
if (tool === "rclone") {
  const drive = process.env.STUB_DRIVE;
  if (args[0] === "lsjson") {
    const out = [];
    const walk = rel => { for (const name of fs.readdirSync(path.join(drive, rel))) {
      const r = rel ? rel + "/" + name : name, st = fs.statSync(path.join(drive, r));
      if (st.isDirectory()) walk(r); else out.push({ Path: r, Name: name, Size: st.size, ModTime: st.mtime.toISOString(), IsDir: false });
    } };
    walk("");
    process.stdout.write(JSON.stringify(out));
  } else if (args[0] === "copyto") {
    fs.copyFileSync(path.join(drive, args[1].replace(/^[^:]*:[^/]*\\/?/, "")), args[2]);
  }
  process.exit(0);
}
if (args[0] === "info") { console.log("27.0.0"); process.exit(0); }
if (args[0] === "ps") {
  const filter = (args.find(a => a.startsWith("label=")) || "").replace(/^label=com\\.docker\\.compose\\.project=/, "");
  const others = JSON.parse(process.env.STUB_OTHERS || "[]");
  let list = load().concat(others).filter(c => (args.includes("-a") || c.state === "running") && (!filter || c.project === filter));
  for (const c of list) console.log(JSON.stringify({ ID: c.id, Image: c.image, State: c.state, Names: c.id, Labels: label(c) }));
  process.exit(0);
}
if (args[0] === "volume") { console.log(args[args.length - 1]); process.exit(0); }
if (args[0] === "compose") {
  const code = Number(process.env.STUB_COMPOSE_EXIT || 0);
  if (args.includes("up") && code === 0) {
    const images = JSON.parse(process.env.STUB_COMPOSE_IMAGES);
    save(Object.entries(images).map(([service, image]) => ({ id: "id-" + service, project: "piobot-cadangan", service, image, state: "running" })));
  }
  process.exit(code);
}
if (args[0] === "stop") { save(load().map(c => args.includes(c.id) ? { ...c, state: "exited" } : c)); process.exit(0); }
if (args[0] === "rm") { save(load().filter(c => !args.includes(c.id))); process.exit(0); }
process.exit(0);
`;

const KEY = "kunci-uji-cadangan-123";
const TOKEN = "eyJhIjoidGVzLXRva2VuLWNhZGFuZ2FuIn0RahasiaTunnel";
const BACKUP_IMAGES = [
  "n8n docker.n8n.io/n8nio/n8n:2.48.7", "9router decolua/9router:0.5.123",
  "hermes-agent nousresearch/hermes-agent:v0.23.1", "caddy caddy:2.11.9", "piobot-web piobot-web:local"
];

// docker.cmd / rclone.cmd di PATH -> stub.cjs (mencatat panggilan ke STUB_DIR/calls.jsonl).
function writeStubs(bin) {
  write(path.join(bin, "stub.cjs"), STUB);
  for (const tool of ["docker", "rclone"]) {
    write(path.join(bin, `${tool}.cmd`), `@node "%~dp0stub.cjs" ${tool} %*\r\n@exit /b %ERRORLEVEL%\r\n`);
  }
}

let FX = null;
// Satu arsip backup asli (backup.sh full, tujuan lokal) dari "server" dengan repo aplikasi git contoh.
function fixture() {
  if (FX) return FX;
  const dir = tmpDir("piobot-t10-");
  const exe = (file, lines) => { write(file, lines.join("\n") + "\n"); fs.chmodSync(file, 0o755); };
  const vols = path.join(dir, "vols");
  write(path.join(vols, "n8n", "config"), '{"encryptionKey":"n8n-contoh"}');
  write(path.join(vols, "n8n", "database.sqlite"), "sqlite-data");
  write(path.join(vols, "hermes", "cron", "jobs.json"), "[]");
  write(path.join(vols, "9router", "db.json"), '{"providers":[]}');
  write(path.join(vols, "caddy", "caddy", "certificates", "pioassist.crt"), "CERT");
  write(path.join(dir, "server.env"), [
    `BACKUP_ENCRYPTION_KEY=${KEY}`,
    "SUPABASE_DB_URL=postgresql://postgres.contoh:rahasia-db@pooler.contoh.invalid:5432/postgres",
    "APP_URL=https://pioassist.contoh.invalid",
    "PUBLIC_HOST=pioassist.contoh.invalid",
    "GOOGLE_REDIRECT_URI=https://pioassist.contoh.invalid/api/auth/callback/google",
    "N8N_ENCRYPTION_KEY=n8n-contoh", ""
  ].join("\n"));
  exe(path.join(dir, "bin", "pg_dump"), ["#!/usr/bin/env bash", "printf 'PGDMP-rahasia-db-isi'"]);
  exe(path.join(dir, "bin", "docker"), ["#!/usr/bin/env bash", `printf '${BACKUP_IMAGES.join("\\n")}\\n'`]);

  // Repo aplikasi contoh: compose server palsu + cek kesehatan palsu yang mencatat argumennya.
  const app = path.join(dir, "app");
  write(path.join(app, "deploy", "ec2", "docker-compose.yml"), "services: {}\n");
  write(path.join(app, "deploy", "ec2", "cek-kesehatan.cjs"), [
    "require('fs').writeFileSync(require('path').join(process.env.STUB_DIR, 'cek.json'), JSON.stringify(process.argv.slice(2)));",
    "console.log('SEMUA LULUS (stub)');",
    "process.exit(Number(process.env.STUB_CEK_EXIT || 0));"
  ].join("\n"));
  const git = args => spawnSync("git", ["-C", app, ...args], { encoding: "utf8" });
  git(["init", "-q"]);
  git(["add", "."]);
  git(["-c", "user.name=t", "-c", "user.email=t@t.invalid", "commit", "-qm", "app"]);
  const commit = git(["rev-parse", "HEAD"]).stdout.trim();

  const drive = path.join(dir, "drive");
  const r = spawnSync(BASH, [posix(path.join(KIT, "backup.sh")), "full"], {
    encoding: "utf8",
    env: {
      ...process.env,
      BACKUP_ENCRYPTION_KEY: "", SUPABASE_DB_URL: "", HEALTHCHECK_DB_URL: "", HEALTHCHECK_FULL_URL: "",
      BACKUP_ENV_FILE: posix(path.join(dir, "server.env")),
      BACKUP_VOLUME_DIR: posix(vols), BACKUP_VOLUMES: "n8n hermes 9router caddy",
      BACKUP_LOCAL_DEST: posix(drive), BACKUP_APP_DIR: posix(app),
      PG_DUMP_BIN: posix(path.join(dir, "bin", "pg_dump")), DOCKER_BIN: posix(path.join(dir, "bin", "docker")),
      BACKUP_LOCK_FILE: posix(path.join(dir, "backup.lock")), BACKUP_DATE: "2026-11-29"
    }
  });
  assert.equal(r.status, 0, `backup.sh fixture gagal: ${r.stderr}`);

  const stubBin = path.join(dir, "stub");
  writeStubs(stubBin);
  const secrets = path.join(tmpDir("piobot-t10-rahasia-"), "cadangan.env");
  write(secrets, `BACKUP_ENCRYPTION_KEY=${KEY}\nCADANGAN_TUNNEL_TOKEN=${TOKEN}\n`);
  FX = { dir, app, commit, drive, stubBin, secrets };
  return FX;
}

// Satu jalan skrip dengan folder state, volume, dan log stub sendiri.
function scenario(extraEnv = {}) {
  const fx = fixture();
  const run = tmpDir("piobot-t10-run-");
  const stubDir = path.join(run, "stub-state");
  fs.mkdirSync(stubDir);
  const state = path.join(run, "state");
  const volumes = path.join(run, "volumes");
  const env = {
    PATH: `${fx.stubBin};${process.env.PATH}`,
    STUB_DIR: stubDir, STUB_DRIVE: fx.drive,
    STUB_COMPOSE_IMAGES: JSON.stringify(RUNNING),
    RESTORE_VOLUME_DIR: volumes,
    BACKUP_ENCRYPTION_KEY: "", CADANGAN_TUNNEL_TOKEN: "",
    ...extraEnv
  };
  const calls = () => {
    const f = path.join(stubDir, "calls.jsonl");
    return fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse) : [];
  };
  return { fx, run, state, volumes, stubDir, env, calls };
}

function filesUnder(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { recursive: true }).map(f => String(f).replace(/\\/g, "/"));
}

itFlow("menolak jalan bila server utama masih menjawab, tanpa menyentuh Docker/Drive", async () => {
  const sc = scenario();
  const primary = await healthy();
  const args = ["-RepoDir", sc.fx.app, "-StateDir", sc.state, "-PrimaryUrl", primary, "-StandbyUrl", await healthy(), "-EnvFile", sc.fx.secrets];
  const r = await runScript("nyalakan-cadangan.ps1", args, sc.env);
  assert.equal(r.code, 3, r.output);
  assert.match(r.output, /server utama masih hidup/);
  assert.deepEqual(sc.calls(), []);

  const forced = await runScript("nyalakan-cadangan.ps1", [...args, "-Paksa"], sc.env);
  assert.equal(forced.code, 3, forced.output);
  assert.match(forced.output, /konfirmasi tidak cocok/);
  assert.deepEqual(sc.calls(), []);
  assert.ok(!fs.existsSync(sc.state), "folder state dibuat padahal ditolak");
});

itFlow("menolak jalan bila Hermes lain masih jalan di PC (token Telegram bentrok)", async () => {
  const sc = scenario({
    STUB_OTHERS: JSON.stringify([{ id: "lama", project: "docker", service: "hermes-agent", image: "nousresearch/hermes-agent:v0.23.1", state: "running" }])
  });
  const r = await runScript("nyalakan-cadangan.ps1", ["-RepoDir", sc.fx.app, "-StateDir", sc.state,
    "-PrimaryUrl", await closedUrl(), "-StandbyUrl", await healthy(), "-EnvFile", sc.fx.secrets], sc.env);
  assert.equal(r.code, 3, r.output);
  assert.match(r.output, /Hermes lain masih jalan/);
  assert.ok(!sc.calls().some(c => c.tool === "rclone" || c.args[0] === "compose" || c.args[0] === "volume"));
});

itFlow("nyalakan: backup terbaru dari Drive dipulihkan, versi tercatat dijalankan, tunnel + cek kesehatan", async () => {
  const sc = scenario();
  const standby = await healthy();
  const r = await runScript("nyalakan-cadangan.ps1", ["-RepoDir", sc.fx.app, "-StateDir", sc.state,
    "-Remote", "uji:PioBot-Backup", "-PrimaryUrl", await closedUrl(), "-StandbyUrl", standby,
    "-EnvFile", sc.fx.secrets, "-TungguDetik", "20"], sc.env);
  assert.equal(r.code, 0, r.output);
  assert.ok(!r.output.includes(KEY), "kunci backup tampil");
  assert.ok(!r.output.includes(TOKEN), "token tunnel tampil");

  const calls = sc.calls();
  // Drive: daftar lalu unduh terbaru/piobot-full (bukan dump harian).
  const rclone = calls.filter(c => c.tool === "rclone").map(c => c.args.slice(0, 2).join(" "));
  assert.deepEqual(rclone, ["lsjson -R", "copyto uji:PioBot-Backup/terbaru/piobot-full.tar.gz.gpg"]);

  // Volume dipulihkan ke volume project cadangan; caddy tidak.
  assert.deepEqual(fs.readdirSync(sc.volumes).sort(),
    ["piobot-cadangan_9router_data", "piobot-cadangan_hermes_data", "piobot-cadangan_n8n_data"]);
  assert.equal(fs.readFileSync(path.join(sc.volumes, "piobot-cadangan_n8n_data", "config"), "utf8"), '{"encryptionKey":"n8n-contoh"}');
  assert.equal(fs.readFileSync(path.join(sc.volumes, "piobot-cadangan_hermes_data", "cron", "jobs.json"), "utf8"), "[]");
  const created = calls.filter(c => c.args[0] === "volume").map(c => c.args[c.args.length - 1]);
  assert.deepEqual(created, ["piobot-cadangan_n8n_data", "piobot-cadangan_9router_data", "piobot-cadangan_hermes_data"]);

  // Versi aplikasi = commit di backup, di worktree terpisah; compose server dari worktree itu + override cadangan.
  const head = spawnSync("git", ["-C", path.join(sc.state, "app"), "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
  assert.equal(head, sc.fx.commit);
  const up = calls.find(c => c.args[0] === "compose" && c.args.includes("up"));
  assert.ok(up, "docker compose up tidak dipanggil");
  const a = up.args;
  assert.equal(a[a.indexOf("-p") + 1], "piobot-cadangan");
  const files = a.flatMap((x, i) => x === "-f" ? [a[i + 1]] : []);
  assert.equal(path.resolve(files[0]), path.join(sc.state, "app", "deploy", "ec2", "docker-compose.yml"));
  assert.equal(path.resolve(files[1]), path.join(CADANGAN, "compose.cadangan.yml"));
  assert.equal(path.resolve(a[a.indexOf("--env-file") + 1]), path.join(sc.state, "cadangan.env"));
  assert.ok(a.includes("--build"));
  assert.equal(up.env.token, TOKEN, "token tunnel tidak sampai ke docker compose");
  assert.equal(up.env.imageTag, "cadangan-" + sc.fx.commit.slice(0, 12));
  assert.equal(up.env.key, null, "kunci backup masih di env saat compose jalan");
  const tunnel = fs.readFileSync(up.env.tunnelConfig, "utf8");
  assert.match(tunnel, /hostname: 127\.0\.0\.1/);
  assert.match(tunnel, /service: http:\/\/caddy:80/);
  assert.ok(!tunnel.includes("cadangan.itpio.id"));

  // .env cadangan: host cadangan, tanpa rahasia backup.
  const env = fs.readFileSync(path.join(sc.state, "cadangan.env"), "utf8");
  assert.match(env, new RegExp(`^APP_URL=${standby}$`, "m"));
  assert.match(env, new RegExp(`^GOOGLE_REDIRECT_URI=${standby}/api/auth/callback/google$`, "m"));
  assert.match(env, /^N8N_ENCRYPTION_KEY=n8n-contoh$/m);
  assert.ok(!/pioassist|BACKUP_ENCRYPTION_KEY|rahasia-db/.test(env), env);

  // Cek kesehatan versi aplikasi itu dijalankan untuk host cadangan.
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(sc.stubDir, "cek.json"), "utf8")), [standby]);
  assert.match(r.output, /Cadangan HIDUP/);

  // Tidak ada hasil dekripsi yang tertinggal: folder kerja hilang, tidak ada dump/tar/.env server.
  const left = filesUnder(sc.state).filter(f => !f.startsWith("app/") && f !== "app");
  assert.deepEqual(left.sort(), ["cadangan.env", "status.txt", "tunnel.yml", "versi", "versi/app-version.txt", "versi/manifest.txt"]);
  assert.match(fs.readFileSync(path.join(sc.state, "versi", "app-version.txt"), "utf8"), new RegExp(`^commit=${sc.fx.commit}$`, "m"));
});

itFlow("nyalakan: image yang jalan berbeda dari backup = gagal (cadangan tetap jalan untuk diperiksa)", async () => {
  const sc = scenario({ STUB_COMPOSE_IMAGES: JSON.stringify({ ...RUNNING, n8n: "docker.n8n.io/n8nio/n8n:2.50.0" }) });
  const r = await runScript("nyalakan-cadangan.ps1", ["-RepoDir", sc.fx.app, "-StateDir", sc.state,
    "-Remote", "uji:PioBot-Backup", "-PrimaryUrl", await closedUrl(), "-StandbyUrl", await healthy(),
    "-EnvFile", sc.fx.secrets, "-TungguDetik", "20"], sc.env);
  assert.equal(r.code, 1, r.output);
  assert.match(r.output, /GAGAL versi: image n8n yang jalan docker\.n8n\.io\/n8nio\/n8n:2\.50\.0/);
  assert.ok(!fs.existsSync(path.join(sc.state, "kerja")));
});

itFlow("nyalakan: kunci backup salah = gagal sebelum stack jalan, tanpa sisa dekripsi", async () => {
  const sc = scenario();
  const wrong = path.join(tmpDir("piobot-t10-rahasia-"), "salah.env");
  write(wrong, `BACKUP_ENCRYPTION_KEY=kunci-salah-sekali\nCADANGAN_TUNNEL_TOKEN=${TOKEN}\n`);
  const r = await runScript("nyalakan-cadangan.ps1", ["-RepoDir", sc.fx.app, "-StateDir", sc.state,
    "-Remote", "uji:PioBot-Backup", "-PrimaryUrl", await closedUrl(), "-StandbyUrl", await healthy(),
    "-EnvFile", wrong], sc.env);
  assert.equal(r.code, 1, r.output);
  assert.match(r.output, /pemulihan gagal/);
  assert.ok(!sc.calls().some(c => c.args[0] === "compose"));
  assert.deepEqual(filesUnder(sc.state), []);
});

itFlow("file env rahasia di dalam repo ditolak", async () => {
  const sc = scenario();
  const inside = path.join(sc.fx.app, "rahasia.env");
  write(inside, `BACKUP_ENCRYPTION_KEY=${KEY}\n`);
  const r = await runScript("nyalakan-cadangan.ps1", ["-RepoDir", sc.fx.app, "-StateDir", sc.state,
    "-PrimaryUrl", await closedUrl(), "-EnvFile", inside], sc.env);
  fs.rmSync(inside);
  assert.equal(r.code, 1, r.output);
  assert.match(r.output, /di luar folder repo/);
});

it("matikan: tunnel dihentikan lebih dulu, lalu stack; container dihapus, .env cadangan dihapus", async () => {
  const run = tmpDir("piobot-t10-mati-");
  const stubBin = path.join(run, "stub");
  writeStubs(stubBin);
  const sc = { stubDir: path.join(run, "stub-state"), state: path.join(run, "state") };
  fs.mkdirSync(sc.stubDir);
  const calls = () => fs.readFileSync(path.join(sc.stubDir, "calls.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  fs.writeFileSync(path.join(sc.stubDir, "containers.json"), JSON.stringify(Object.entries(RUNNING).map(([service, image]) => (
    { id: "id-" + service, project: "piobot-cadangan", service, image, state: "running" }))));
  write(path.join(sc.state, "cadangan.env"), "APP_URL=x\n");
  const r = await runScript("matikan-cadangan.ps1", ["-StateDir", sc.state], { STUB_DIR: sc.stubDir, PATH: `${stubBin};${process.env.PATH}` });
  assert.equal(r.code, 0, r.output);
  const stops = calls().filter(c => c.args[0] === "stop").map(c => c.args.filter(x => x.startsWith("id-")));
  assert.deepEqual(stops[0], ["id-cloudflared"]);
  assert.deepEqual(stops[1].sort(), ["id-9router", "id-caddy", "id-hermes-agent", "id-n8n", "id-piobot-web"]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(sc.stubDir, "containers.json"), "utf8")), []);
  assert.ok(!fs.existsSync(path.join(sc.state, "cadangan.env")));
  assert.match(r.output, /Cadangan MATI/);
});
