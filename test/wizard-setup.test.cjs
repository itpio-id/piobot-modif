// Wizard setup server (deploy/ec2/wizard-setup.sh, tiket 07): skrip bash yang dijalankan Owner.
// Dicek: skrip bisa di-parse, setiap variabel rahasia env.example diminta lewat input tersembunyi (read -s),
// nilai rahasia tidak pernah tercetak atau menjadi argumen ssh, dan .env server ditulis dengan izin 600.
// Bagian yang memanggil bash dilewati bila bash (Git Bash di Windows, bukan WSL) tidak ada.
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const KIT = path.resolve(__dirname, "..", "deploy", "ec2");
const WIZARD = path.join(KIT, "wizard-setup.sh");
const SETUP = path.join(KIT, "siapkan-server.sh");
const posix = p => p.replace(/\\/g, "/");
const source = fs.readFileSync(WIZARD, "utf8");

function findBash() {
  if (process.env.PIOBOT_TEST_BASH) return process.env.PIOBOT_TEST_BASH;
  if (process.platform !== "win32") return "bash";
  const candidates = [path.join(process.env.ProgramFiles || "C:\\Program Files", "Git", "bin", "bash.exe")];
  const gitExec = spawnSync("git", ["--exec-path"], { encoding: "utf8" });
  if (gitExec.status === 0) candidates.push(path.resolve(gitExec.stdout.trim(), "..", "..", "..", "bin", "bash.exe"));
  return candidates.find(c => fs.existsSync(c)) || null;
}

const BASH = findBash();
const bashWorks = BASH && spawnSync(BASH, ["-c", "true"]).status === 0;
const SKIP = bashWorks ? false : "bash (Git Bash) tidak tersedia";

function bashArray(name) {
  const match = source.match(new RegExp(`^${name}=\\(([^)]*)\\)`, "m"));
  assert.ok(match, `${name} tidak ditemukan di wizard`);
  return match[1].split(/\s+/).filter(Boolean);
}

function exampleVars() {
  return fs.readFileSync(path.join(KIT, "env.example"), "utf8").split(/\r?\n/)
    .filter(line => /^[A-Z][A-Z0-9_]*=/.test(line)).map(line => line.split("=")[0]);
}

const SECRET_KEYS = bashArray("SECRET_KEYS");
const PLAIN_KEYS = bashArray("PLAIN_KEYS");
const AUTO_KEYS = bashArray("AUTO_KEYS");
// Nama yang menandakan rahasia. VAPID_PUBLIC_KEY memang publik.
const looksSecret = name => name !== "VAPID_PUBLIC_KEY" && /SECRET|TOKEN|PASSWORD|PRIVATE|_KEY$|_DB_URL$|^HEALTHCHECK_/.test(name);

test("every env.example variable is handled once, and every secret one is a SECRET_KEY", () => {
  const all = [...SECRET_KEYS, ...PLAIN_KEYS, ...AUTO_KEYS];
  assert.deepEqual(all.filter((name, i) => all.indexOf(name) !== i), [], "variabel ganda di daftar wizard");
  const vars = exampleVars();
  assert.deepEqual(vars.filter(name => !all.includes(name)), [], "variabel env.example tidak ditangani wizard");
  assert.deepEqual(all.filter(name => !vars.includes(name)), [], "wizard menyebut variabel yang tidak ada di env.example");
  assert.deepEqual(vars.filter(looksSecret).filter(name => !SECRET_KEYS.includes(name)), [], "variabel rahasia harus di SECRET_KEYS");
  for (const name of ["N8N_ENCRYPTION_KEY", "BACKUP_ENCRYPTION_KEY", "KIE_API_KEY", "SUPABASE_DB_URL"]) assert.ok(SECRET_KEYS.includes(name), name);
});

test("each secret is asked with hidden input (read -s) and never with visible input", () => {
  const body = source.match(/^rahasia\(\) \{\n([\s\S]*?)\n\}/m);
  assert.ok(body, "fungsi rahasia tidak ditemukan");
  assert.match(body[1], /read -rs nilai_rahasia/);
  assert.doesNotMatch(body[1], /read -r[^s]|read -e/, "rahasia tidak boleh memakai input terlihat");
  for (const name of SECRET_KEYS) {
    assert.match(source, new RegExp(`^\\s*rahasia ${name} `, "m"), `${name} harus diminta lewat rahasia`);
    assert.doesNotMatch(source, new RegExp(`\\btanya(_valid)? ${name}\\b`), `${name} tidak boleh lewat tanya (terlihat)`);
  }
});

test("no echo/printf line prints a secret variable", () => {
  const banned = [...SECRET_KEYS, "nilai_rahasia", "ulang_rahasia"];
  // Perintah cetak (bawaan atau helper wizard) yang argumennya, dalam satu pernyataan, memuat variabel rahasia.
  const pattern = new RegExp(`\\b(echo|printf|say|note|warn|ok|step)\\b[^;|&\\n]*\\$\\{?(${banned.join("|")})\\b`);
  const offenders = source.split(/\r?\n/).filter(line => pattern.test(line));
  assert.deepEqual(offenders, []);
});

test("the server .env is written with umask 077 and chmod 600, through ssh stdin", () => {
  const head = source.match(/REMOTE_ENV_HEAD <<'EOS'[^\n]*\n([\s\S]*?)\nEOS/);
  const tail = source.match(/REMOTE_ENV_TAIL <<'EOS'[^\n]*\n([\s\S]*?)\nEOS/);
  assert.ok(head && tail);
  assert.match(head[1], /umask 077/);
  assert.match(head[1], /chmod 600 "\$f"/);
  assert.match(tail[1], /chmod 600 "\$new"/);
  assert.match(source, /\| ssh_run 'bash -s'/);
});

test("the password manager gate and the 2 TB Drive reminder are in the wizard", () => {
  assert.match(source, /ketik_persis SUDAH "[^"]*N8N_ENCRYPTION_KEY[^"]*password manager/);
  assert.match(source, /ketik_persis SUDAH "[^"]*BACKUP_ENCRYPTION_KEY[^"]*password manager/);
  assert.match(source, /PM_CONFIRMED\)" != 1/, "tahap .env harus menolak lanjut tanpa gerbang password manager");
  assert.match(source, /Drive 2 TB/);
  assert.match(source, /rclone config create \$RCLONE_REMOTE drive scope=drive\.file/);
  assert.match(source, /^RCLONE_REMOTE="gdrive"/m, "harus sama dengan default BACKUP_REMOTE di backup/lib.sh");
  assert.match(fs.readFileSync(path.join(KIT, "backup", "lib.sh"), "utf8"), /BACKUP_REMOTE:-gdrive:PioBot-Backup/);
});

test("scripts parse with bash -n", { skip: SKIP }, () => {
  for (const file of [WIZARD, SETUP]) {
    const result = spawnSync(BASH, ["-n", posix(file)], { encoding: "utf8" });
    assert.equal(result.status, 0, `${path.basename(file)}: ${result.stderr}`);
  }
});

test.describe("secret entry against a fake server", { skip: SKIP }, () => {
  const SECRET = "kie-rahasia-UJI-7f3a$x\"y";
  let dir;
  test.before(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "piobot-wizard-")); });
  test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // Sumber wizard tanpa menjalankannya; "ssh" palsu mencatat argumennya lalu menjalankan perintah jarak jauh lokal.
  function run(commands, input) {
    const serverDir = posix(path.join(dir, "server"));
    const script = [
      "set -euo pipefail",
      `ssh_palsu() { printf '%s\\n' "$*" >> ${JSON.stringify(posix(path.join(dir, "ssh-args.log")))}; bash -c "\${@: -1}"; }`,
      `source ${JSON.stringify(posix(WIZARD))}`,
      "ELASTIC_IP=203.0.113.10; SSH_KEY=/tidak/dipakai",
      ...commands
    ].join("\n");
    const result = spawnSync(BASH, ["-c", script], {
      input,
      encoding: "utf8",
      env: {
        ...process.env,
        PIOBOT_WIZARD_NO_RUN: "1",
        PIOBOT_WIZARD_STATE: posix(path.join(dir, "state.env")),
        PIOBOT_SERVER_DIR: serverDir,
        SSH_BIN: "ssh_palsu"
      }
    });
    return { ...result, envFile: path.join(dir, "server", "deploy", "ec2", ".env") };
  }

  test("a secret goes only into the server .env (mode 600), never to output or ssh arguments", () => {
    const envFile = path.join(dir, "server", "deploy", "ec2", ".env");
    fs.mkdirSync(path.dirname(envFile), { recursive: true });
    fs.writeFileSync(envFile, "# komentar tetap\nPUBLIC_HOST=pioassist.itpio.id\nKIE_API_KEY=\nKIE_API_KEY=duplikat-lama\nAPIFY_TOKEN=\n");
    const result = run(["muat_isi_server", 'rahasia KIE_API_KEY "Kie:" wajib', 'rahasia APIFY_TOKEN "Apify:" opsional', "push_env"], `${SECRET}\n\n`);
    assert.equal(result.status, 0, result.stderr);
    const content = fs.readFileSync(envFile, "utf8");
    assert.equal(content, `# komentar tetap\nPUBLIC_HOST=pioassist.itpio.id\nKIE_API_KEY='${SECRET}'\nAPIFY_TOKEN=\n`);
    assert.ok(!result.stdout.includes("rahasia-UJI") && !result.stderr.includes("rahasia-UJI"), "rahasia tercetak");
    assert.ok(!fs.readFileSync(path.join(dir, "ssh-args.log"), "utf8").includes("rahasia-UJI"), "rahasia jadi argumen ssh");
    assert.ok(!fs.readFileSync(path.join(dir, "state.env"), "utf8").includes("rahasia-UJI"), "rahasia tersimpan di laptop");
    if (process.platform !== "win32") assert.equal(fs.statSync(envFile).mode & 0o777, 0o600);
  });

  test("re-running keeps an existing value on Enter and refuses a value with a single quote", () => {
    const result = run(["muat_isi_server", 'rahasia KIE_API_KEY "Kie:" wajib', 'rahasia NINEROUTER_PASSWORD "9R:" wajib', "push_env"], "\nab'c\nsandi-baru-UJI\n");
    assert.equal(result.status, 0, result.stderr);
    const content = fs.readFileSync(result.envFile, "utf8");
    assert.match(content, new RegExp(`^KIE_API_KEY='${SECRET.replace(/[$"]/g, "\\$&")}'$`, "m"));
    assert.match(content, /^NINEROUTER_PASSWORD='sandi-baru-UJI'$/m);
    assert.doesNotMatch(content, /ab'c/);
    assert.ok(!result.stdout.includes("sandi-baru-UJI") && !result.stdout.includes("ab'c"));
  });

  test("a new server .env starts from env.example and is created with mode 600", () => {
    const fresh = fs.mkdtempSync(path.join(os.tmpdir(), "piobot-wizard-baru-"));
    try {
      const kit = path.join(fresh, "deploy", "ec2");
      fs.mkdirSync(kit, { recursive: true });
      fs.copyFileSync(path.join(KIT, "env.example"), path.join(kit, "env.example"));
      const script = [
        "set -euo pipefail",
        'ssh_palsu() { bash -c "${@: -1}"; }',
        `source ${JSON.stringify(posix(WIZARD))}`,
        "ELASTIC_IP=203.0.113.10",
        'rahasia SUPABASE_DB_URL "DB:" wajib',
        "push_env"
      ].join("\n");
      const result = spawnSync(BASH, ["-c", script], {
        input: "postgresql://u:p@aws-0-x.pooler.supabase.com:5432/postgres\n",
        encoding: "utf8",
        env: { ...process.env, PIOBOT_WIZARD_NO_RUN: "1", PIOBOT_WIZARD_STATE: posix(path.join(fresh, "state.env")), PIOBOT_SERVER_DIR: posix(fresh), SSH_BIN: "ssh_palsu" }
      });
      assert.equal(result.status, 0, result.stderr);
      const content = fs.readFileSync(path.join(kit, ".env"), "utf8");
      assert.match(content, /^SUPABASE_DB_URL='postgresql:\/\/u:p@aws-0-x\.pooler\.supabase\.com:5432\/postgres'$/m);
      assert.match(content, /^N8N_ENCRYPTION_KEY=$/m, "komentar dan variabel lain dari env.example tetap ada");
      if (process.platform !== "win32") assert.equal(fs.statSync(path.join(kit, ".env")).mode & 0o777, 0o600);
    } finally {
      fs.rmSync(fresh, { recursive: true, force: true });
    }
  });
});
