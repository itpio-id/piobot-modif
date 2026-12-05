// Seam 2: script backup/restore server (deploy/ec2/backup) dijalankan pada folder contoh,
// dengan tujuan lokal (tanpa unggah ke Drive). Script-nya bash, jadi tes memanggil bash:
// di Linux "bash" biasa, di Windows bash milik Git for Windows (bukan WSL).
const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const ROOT = path.resolve(__dirname, "..");
const KIT = path.join(ROOT, "deploy", "ec2", "backup");
const posix = p => p.replace(/\\/g, "/");

function findBash() {
  if (process.env.PIOBOT_TEST_BASH) return process.env.PIOBOT_TEST_BASH;
  if (process.platform !== "win32") return "bash";
  const candidates = [path.join(process.env.ProgramFiles || "C:\\Program Files", "Git", "bin", "bash.exe")];
  const gitExec = spawnSync("git", ["--exec-path"], { encoding: "utf8" });
  if (gitExec.status === 0) {
    // .../Git/mingw64/libexec/git-core -> .../Git/bin/bash.exe
    candidates.push(path.resolve(gitExec.stdout.trim(), "..", "..", "..", "bin", "bash.exe"));
  }
  return candidates.find(c => fs.existsSync(c)) || null;
}

const BASH = findBash();

function missingTools() {
  if (!BASH) return "bash (Git Bash) tidak ditemukan";
  const probe = spawnSync(BASH, ["-c", [
    "missing=''",
    "for t in gpg gzip git curl; do command -v $t >/dev/null || missing=\"$missing $t\"; done",
    "tar --version 2>/dev/null | grep -q 'GNU tar' || missing=\"$missing GNU-tar\"",
    "echo $missing"
  ].join("\n")], { encoding: "utf8" });
  if (probe.status !== 0) return `bash tidak bisa dijalankan: ${probe.stderr}`;
  const missing = probe.stdout.trim();
  return missing ? `alat tidak tersedia: ${missing}` : null;
}

const SKIP = missingTools();
const it = (name, fn) => test(name, { skip: SKIP || false }, fn);

function run(script, args, env = {}) {
  return new Promise(resolve => {
    const child = spawn(BASH, [posix(path.join(KIT, script)), ...args], {
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "", stderr = "";
    child.stdout.on("data", c => { stdout += c; });
    child.stderr.on("data", c => { stderr += c; });
    child.on("close", code => resolve({ code, stdout, stderr }));
  });
}

const KEY = "kunci-uji-backup-123";
const DB_URL = "postgresql://postgres.contoh:rahasia-db@pooler.contoh.invalid:5432/postgres";
const ENV_CONTENT = [
  "# .env contoh server",
  `BACKUP_ENCRYPTION_KEY=${KEY}`,
  `SUPABASE_DB_URL="${DB_URL}"`,
  "APP_URL=https://pioassist.contoh.invalid",
  ""
].join("\n");

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

// Folder contoh: volume palsu berisi data yang wajib ikut, video, dan cache/profil browser.
const FIXTURES = [];
test.after(() => { for (const dir of FIXTURES) fs.rmSync(dir, { recursive: true, force: true }); });

function makeFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "piobot-backup-"));
  FIXTURES.push(dir);
  const vols = path.join(dir, "vols");
  const keep = {
    "n8n/config": '{"encryptionKey":"n8n-contoh"}',
    "n8n/database.sqlite": "sqlite-data",
    "n8n/binaryData/laporan.pdf": "pdf",
    "hermes/skills/tiket/SKILL.md": "# skill",
    "hermes/notes/video-ideas.md": "ide video, bukan file video",
    "hermes/cron/jobs.json": "[]",
    "9router/db.json": '{"providers":[]}',
    "caddy/caddy/certificates/pioassist.crt": "CERT"
  };
  const drop = {
    "n8n/binaryData/klip.MP4": "VIDEO",
    "hermes/renders/promo.mp4": "VIDEO",
    "hermes/renders/promo.webm": "VIDEO",
    "hermes/renders/raw.mov": "VIDEO",
    "hermes/.cache/ms-playwright/chromium-1200/chrome": "BROWSER",
    "hermes/browser-profiles/default/Cookies": "PROFILE",
    "hermes/home/.config/chromium/Default/History": "PROFILE",
    "hermes/home/.cache/puppeteer/chrome/chrome": "BROWSER"
  };
  for (const [rel, content] of Object.entries({ ...keep, ...drop })) write(path.join(vols, rel), content);
  const exe = (file, lines) => { write(file, lines.join("\n")); fs.chmodSync(file, 0o755); };
  write(path.join(dir, ".env"), ENV_CONTENT);

  const bin = path.join(dir, "bin");
  // pg_dump palsu: mencatat --dbname yang diterima, menulis dump contoh ke stdout.
  exe(path.join(bin, "pg_dump"), [
    "#!/usr/bin/env bash",
    "for a in \"$@\"; do case \"$a\" in --dbname=*) printf '%s' \"${a#--dbname=}\" > \"$FAKE_PG_SEEN\";; esac; done",
    "[ -n \"${FAKE_PG_FAIL:-}\" ] && { echo 'koneksi ditolak' >&2; exit 2; }",
    "printf 'PGDMP-contoh'",
    ""
  ]);
  // docker palsu: hanya menjawab daftar image container project.
  exe(path.join(bin, "docker"), [
    "#!/usr/bin/env bash",
    "case \"$1\" in",
    "  ps) printf 'web piobot-web:9f3c2ab\\nn8n docker.n8n.io/n8nio/n8n:2.49.8\\n' ;;",
    "  *) echo \"docker palsu: perintah tidak dikenal $*\" >&2; exit 1 ;;",
    "esac",
    ""
  ]);

  const app = path.join(dir, "app");
  fs.mkdirSync(app);
  const git = args => spawnSync("git", ["-C", app, ...args], { encoding: "utf8" });
  git(["init", "-q"]);
  write(path.join(app, "README"), "app");
  git(["add", "."]);
  git(["-c", "user.name=t", "-c", "user.email=t@t.invalid", "commit", "-qm", "app"]);
  const commit = git(["rev-parse", "HEAD"]).stdout.trim();

  return { dir, vols, keep, drop, commit, drive: path.join(dir, "drive"), seen: path.join(dir, "pg-seen") };
}

function backupEnv(fx, extra = {}) {
  return {
    BACKUP_ENCRYPTION_KEY: "",
    SUPABASE_DB_URL: "",
    HEALTHCHECK_DB_URL: "",
    HEALTHCHECK_FULL_URL: "",
    BACKUP_ENV_FILE: posix(path.join(fx.dir, ".env")),
    BACKUP_VOLUME_DIR: posix(fx.vols),
    BACKUP_VOLUMES: "n8n hermes 9router caddy",
    BACKUP_LOCAL_DEST: posix(fx.drive),
    BACKUP_APP_DIR: posix(path.join(fx.dir, "app")),
    PG_DUMP_BIN: posix(path.join(fx.dir, "bin", "pg_dump")),
    DOCKER_BIN: posix(path.join(fx.dir, "bin", "docker")),
    FAKE_PG_SEEN: posix(fx.seen),
    BACKUP_LOCK_FILE: posix(path.join(fx.dir, "backup.lock")),
    BACKUP_DATE: "2026-11-29",
    ...extra
  };
}

function listFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { recursive: true })
    .map(posix)
    .filter(rel => fs.statSync(path.join(dir, rel)).isFile())
    .sort();
}

// Dekripsi dengan gpg standar (alat yang juga dipakai Owner di PC), bukan lewat script restore.
function gpgDecrypt(file, passphrase) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "piobot-gpg-"));
  const toPosix = 'p() { if command -v cygpath >/dev/null; then cygpath -u "$1"; else echo "$1"; fi; }; ';
  const r = spawnSync(BASH, ["-c", toPosix +
    'gpg --homedir "$(p "$1")" --batch --quiet --no-symkey-cache --pinentry-mode loopback --passphrase-fd 0 -d "$(p "$2")"',
    "gpg", posix(home), posix(file)], { input: passphrase, maxBuffer: 64 * 1024 * 1024 });
  spawnSync(BASH, ["-c", toPosix + 'gpgconf --homedir "$(p "$1")" --kill gpg-agent', "gpg", posix(home)]);
  fs.rmSync(home, { recursive: true, force: true });
  return r;
}

it("full backup writes an encrypted archive to terbaru/ and the semester folder", async () => {
  const fx = makeFixture();
  const r = await run("backup.sh", ["full"], backupEnv(fx));
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(listFiles(fx.drive), [
    "arsip/2026-H2/piobot-full-2026-11-29.tar.gz.gpg",
    "terbaru/piobot-full.tar.gz.gpg"
  ]);

  const archive = path.join(fx.drive, "terbaru", "piobot-full.tar.gz.gpg");
  const raw = fs.readFileSync(archive);
  assert.notDeepEqual([...raw.subarray(0, 2)], [0x1f, 0x8b], "bukan gzip polos");
  for (const plain of ["sqlite-data", "n8n-contoh", KEY, "PGDMP-contoh"]) {
    assert.equal(raw.includes(plain), false, `teks polos "${plain}" tidak boleh terbaca`);
  }

  const wrong = gpgDecrypt(archive, "kunci-salah");
  assert.notEqual(wrong.status, 0, "tanpa kunci yang benar arsip tidak bisa dibuka");

  const right = gpgDecrypt(archive, KEY);
  assert.equal(right.status, 0, String(right.stderr));
  assert.deepEqual([...right.stdout.subarray(0, 2)], [0x1f, 0x8b], "isi terdekripsi adalah tar.gz");
});

function restoreEnv(fx, extra = {}) {
  return {
    ...backupEnv(fx),
    RESTORE_VOLUME_DIR: posix(path.join(fx.dir, "pulih", "volumes")),
    RESTORE_VOLUMES: "n8n hermes 9router caddy",
    RESTORE_ENV_FILE: posix(path.join(fx.dir, "pulih", ".env")),
    RESTORE_META_DIR: posix(path.join(fx.dir, "pulih", "meta")),
    ...extra
  };
}

it("restore brings back volumes and .env, without videos or browser cache/profiles", async () => {
  const fx = makeFixture();
  const b = await run("backup.sh", ["full"], backupEnv(fx));
  assert.equal(b.code, 0, b.stderr);

  const r = await run("restore.sh", [], restoreEnv(fx));
  assert.equal(r.code, 0, r.stderr);
  const restored = path.join(fx.dir, "pulih", "volumes");
  assert.deepEqual(listFiles(restored), Object.keys(fx.keep).sort());
  for (const [rel, content] of Object.entries(fx.keep)) {
    assert.equal(fs.readFileSync(path.join(restored, rel), "utf8"), content, rel);
  }
  assert.equal(fs.readFileSync(path.join(fx.dir, "pulih", ".env"), "utf8"), ENV_CONTENT);

  const meta = path.join(fx.dir, "pulih", "meta");
  assert.equal(fs.readFileSync(path.join(meta, "db", "supabase.dump"), "utf8"), "PGDMP-contoh");
  assert.equal(fs.readFileSync(fx.seen, "utf8"), DB_URL, "pg_dump memakai SUPABASE_DB_URL dari .env");
  const version = fs.readFileSync(path.join(meta, "app-version.txt"), "utf8");
  assert.match(version, new RegExp(`^commit=${fx.commit}$`, "m"));
  assert.match(version, /^image\.web=piobot-web:9f3c2ab$/m);
});

it("keeps one archive per semester across the 30 June / 1 July boundary and always replaces terbaru/", async () => {
  const fx = makeFixture();
  const latest = path.join(fx.drive, "terbaru", "piobot-full.tar.gz.gpg");
  const marker = path.join(fx.vols, "n8n", "penanda.txt");
  for (const date of ["2026-06-29", "2026-06-30", "2026-07-01", "2026-07-02"]) {
    write(marker, date);
    const r = await run("backup.sh", ["full"], backupEnv(fx, { BACKUP_DATE: date }));
    assert.equal(r.code, 0, r.stderr);

    const pulih = await run("restore.sh", ["--force"], restoreEnv(fx));
    assert.equal(pulih.code, 0, pulih.stderr);
    assert.equal(fs.readFileSync(path.join(fx.dir, "pulih", "volumes", "n8n", "penanda.txt"), "utf8"), date,
      `terbaru/ berisi backup ${date}`);
  }
  assert.ok(fs.existsSync(latest));
  assert.deepEqual(listFiles(path.join(fx.drive, "arsip")), [
    "2026-H1/piobot-full-2026-06-29.tar.gz.gpg",
    "2026-H2/piobot-full-2026-07-01.tar.gz.gpg"
  ]);
});

it("restore with a wrong key or onto existing data changes nothing", async () => {
  const fx = makeFixture();
  const b = await run("backup.sh", ["full"], backupEnv(fx));
  assert.equal(b.code, 0, b.stderr);
  const pulih = path.join(fx.dir, "pulih");

  const wrong = await run("restore.sh", [], restoreEnv(fx, { BACKUP_ENCRYPTION_KEY: "kunci-salah" }));
  assert.notEqual(wrong.code, 0);
  assert.match(wrong.stderr, /kunci salah/);
  assert.deepEqual(listFiles(pulih), []);

  write(path.join(pulih, "volumes", "hermes", "data-baru.txt"), "jangan ditimpa");
  write(path.join(pulih, ".env"), "ENV_BARU=1\n");
  const busy = await run("restore.sh", [], restoreEnv(fx));
  assert.notEqual(busy.code, 0);
  assert.match(busy.stderr, /tidak kosong/);
  assert.deepEqual(listFiles(pulih), [".env", "volumes/hermes/data-baru.txt"]);

  const forced = await run("restore.sh", ["--force"], restoreEnv(fx));
  assert.equal(forced.code, 0, forced.stderr);
  assert.equal(fs.existsSync(path.join(pulih, "volumes", "hermes", "data-baru.txt")), false);
  assert.equal(fs.readFileSync(path.join(pulih, ".env"), "utf8"), ENV_CONTENT);
  const kept = fs.readdirSync(pulih).filter(n => n.startsWith(".env.sebelum-restore-"));
  assert.equal(kept.length, 1, ".env lama disimpan, bukan dibuang");
  assert.equal(fs.readFileSync(path.join(pulih, kept[0]), "utf8"), "ENV_BARU=1\n");
});

it("daily db backup only replaces terbaru/piobot-db and can be restored on its own", async () => {
  const fx = makeFixture();
  const r = await run("backup.sh", ["db"], backupEnv(fx));
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(listFiles(fx.drive), ["terbaru/piobot-db.tar.gz.gpg"]);
  assert.equal(fs.readFileSync(path.join(fx.drive, "terbaru", "piobot-db.tar.gz.gpg")).includes("PGDMP-contoh"), false);

  const pulih = await run("restore.sh", ["--db"], restoreEnv(fx));
  assert.equal(pulih.code, 0, pulih.stderr);
  assert.deepEqual(listFiles(path.join(fx.dir, "pulih")), ["meta/db/supabase.dump", "meta/manifest.txt"]);
  assert.equal(fs.readFileSync(path.join(fx.dir, "pulih", "meta", "db", "supabase.dump"), "utf8"), "PGDMP-contoh");
});

// healthchecks.io palsu: mencatat path setiap ping.
async function withPingServer(fn) {
  const http = require("node:http");
  const pings = [];
  const server = http.createServer((req, res) => { pings.push(req.url); res.end("OK"); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    return await fn(`http://127.0.0.1:${server.address().port}`, pings);
  } finally {
    server.close();
  }
}

it("reports start and success, or start and fail, to each schedule's own check", async () => {
  await withPingServer(async (base, pings) => {
    const fx = makeFixture();
    const hc = { HEALTHCHECK_DB_URL: `${base}/cek-db`, HEALTHCHECK_FULL_URL: `${base}/cek-full` };

    const ok = await run("backup.sh", ["db"], backupEnv(fx, hc));
    assert.equal(ok.code, 0, ok.stderr);
    assert.deepEqual(pings.splice(0), ["/cek-db/start", "/cek-db"]);

    const full = await run("backup.sh", ["full"], backupEnv(fx, hc));
    assert.equal(full.code, 0, full.stderr);
    assert.deepEqual(pings.splice(0), ["/cek-full/start", "/cek-full"]);

    fs.rmSync(fx.drive, { recursive: true, force: true });
    const bad = await run("backup.sh", ["db"], backupEnv(fx, { ...hc, FAKE_PG_FAIL: "1" }));
    assert.notEqual(bad.code, 0);
    assert.deepEqual(pings.splice(0), ["/cek-db/start", "/cek-db/fail"]);
    assert.deepEqual(listFiles(fx.drive), [], "backup gagal tidak mengunggah apa pun");

    const noKey = await run("backup.sh", ["full"], backupEnv(fx, {
      ...hc, BACKUP_ENV_FILE: posix(path.join(fx.dir, "tidak-ada.env"))
    }));
    assert.notEqual(noKey.code, 0);
    assert.match(noKey.stderr, /BACKUP_ENCRYPTION_KEY/);
    assert.deepEqual(pings.splice(0), ["/cek-full/start", "/cek-full/fail"]);
  });
});

// Jalur rclone yang dipakai di server, dengan remote lokal (":local:") sebagai pengganti Drive.
const HAS_RCLONE = !SKIP && spawnSync(BASH, ["-c", "command -v rclone"]).status === 0;
test("rclone upload: terbaru/ replaced, semester archive uploaded once, restore downloads terbaru/", {
  skip: SKIP || (!HAS_RCLONE && "rclone tidak terpasang (jalan di container uji Linux)")
}, async () => {
  const fx = makeFixture();
  const remote = { BACKUP_LOCAL_DEST: "", BACKUP_REMOTE: `:local:${posix(fx.drive)}` };
  for (const date of ["2026-11-29", "2026-12-06"]) {
    const r = await run("backup.sh", ["full"], backupEnv(fx, { ...remote, BACKUP_DATE: date }));
    assert.equal(r.code, 0, r.stderr);
  }
  assert.deepEqual(listFiles(fx.drive), [
    "arsip/2026-H2/piobot-full-2026-11-29.tar.gz.gpg",
    "terbaru/piobot-full.tar.gz.gpg"
  ]);
  const pulih = await run("restore.sh", [], restoreEnv(fx, remote));
  assert.equal(pulih.code, 0, pulih.stderr);
  assert.match(fs.readFileSync(path.join(fx.dir, "pulih", "meta", "manifest.txt"), "utf8"), /^date=2026-12-06$/m);
});

test("backup kit holds no ping URLs, database credentials, or keys", () => {
  for (const rel of listFiles(KIT)) {
    const text = fs.readFileSync(path.join(KIT, rel), "utf8");
    assert.doesNotMatch(text, /hc-ping\.com\/[0-9a-f-]{8,}/i, `${rel}: URL ping healthchecks`);
    assert.doesNotMatch(text, /postgres(ql)?:\/\/[^\s"'$]+:[^\s"'$@]+@/i, `${rel}: koneksi database berpassword`);
    assert.doesNotMatch(text, /^\s*(export\s+)?(BACKUP_ENCRYPTION_KEY|SUPABASE_DB_URL|HEALTHCHECK_\w+)=\S/m,
      `${rel}: nilai rahasia tertulis`);
  }
});

it("names the semester <year>-H1 up to 30 June and <year>-H2 from 1 July", async () => {
  const cases = {
    "2026-01-01": "2026-H1",
    "2026-06-30": "2026-H1",
    "2026-07-01": "2026-H2",
    "2026-08-09": "2026-H2",
    "2026-12-31": "2026-H2",
    "2027-01-01": "2027-H1"
  };
  for (const [date, expected] of Object.entries(cases)) {
    const r = await run("backup.sh", ["semester", date]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout.trim(), expected, date);
  }
});

it("rejects a date that is not YYYY-MM-DD", async () => {
  for (const bad of ["2026-13-01", "30-06-2026", "kemarin"]) {
    const r = await run("backup.sh", ["semester", bad]);
    assert.notEqual(r.code, 0, bad);
  }
});
