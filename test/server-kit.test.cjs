// Kontrak kit server (deploy/ec2): hal-hal yang dijanjikan spec dan tiket 03/04/05,
// dicek dari hasil `docker compose config` (bentuk akhir yang dijalankan Docker), bukan dari teks YAML.
const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const KIT = path.resolve(__dirname, "..", "deploy", "ec2");
const read = name => fs.readFileSync(path.join(KIT, name), "utf8");

// Nama variabel di contoh env (baris NAMA= tanpa nilai).
function exampleVars() {
  return read("env.example").split(/\r?\n/).filter(line => /^[A-Z][A-Z0-9_]*=/.test(line)).map(line => line.split("=")[0]);
}

const dockerAvailable = spawnSync("docker", ["compose", "version"], { stdio: "ignore" }).status === 0;

function composeConfig() {
  // Isi semua variabel dengan nilai palsu supaya `${X:?}` tidak menolak.
  const envFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pb-kit-")), "env");
  fs.writeFileSync(envFile, exampleVars().map(name => `${name}=contoh-${name.toLowerCase()}`).join("\n") + "\n");
  const json = execFileSync("docker", ["compose", "-f", path.join(KIT, "docker-compose.yml"), "--env-file", envFile, "config", "--format", "json"], { encoding: "utf8" });
  return JSON.parse(json);
}

test("env.example lists every variable the kit reads, without any value", () => {
  const vars = exampleVars();
  for (const line of read("env.example").split(/\r?\n/)) {
    if (/^[A-Z][A-Z0-9_]*=/.test(line)) assert.match(line, /^[A-Z][A-Z0-9_]*=$/, `contoh env tidak boleh berisi nilai: ${line.split("=")[0]}`);
  }
  const used = new Set();
  // Compose dan Caddyfile: ${NAMA} / {$NAMA}. Script workflow: read_env NAMA. Backup: daftar BACKUP_ENV_KEYS.
  for (const name of ["docker-compose.yml", "Caddyfile"]) {
    for (const match of read(name).matchAll(/\$\{?([A-Z][A-Z0-9_]*)/g)) used.add(match[1]);
  }
  for (const match of read("n8n-workflows.sh").matchAll(/read_env ([A-Z][A-Z0-9_]*)/g)) used.add(match[1]);
  const backupKeys = fs.readFileSync(path.join(KIT, "backup", "lib.sh"), "utf8").match(/BACKUP_ENV_KEYS=\(([^)]*)\)/)[1];
  for (const name of backupKeys.split(/\s+/).filter(Boolean)) used.add(name);
  assert.ok(used.has("N8N_ENCRYPTION_KEY") && used.has("BACKUP_ENCRYPTION_KEY") && used.has("SUPABASE_PUBLISHABLE_KEY"));
  assert.deepEqual([...used].filter(name => !vars.includes(name)), []);
});

test("Caddy sends the public host (and the optional test host) to the web, never to n8n, and trusts no proxy", () => {
  const caddyfile = read("Caddyfile");
  const active = caddyfile.split(/\r?\n/).filter(line => !line.trim().startsWith("#")).join("\n");
  assert.match(active, /\{\$PUBLIC_HOST\}\s+\{\$TEST_HOST\}\s*\{/);
  assert.match(active, /reverse_proxy\s+piobot-web:8765/);
  assert.doesNotMatch(active, /n8n|9router|hermes|trusted_proxies/i);
});

test("no AWS-only service in the kit", () => {
  for (const name of ["docker-compose.yml", "Caddyfile", "env.example", "n8n-workflows.sh", "web.Dockerfile"]) {
    assert.doesNotMatch(read(name), /amazonaws|aws_|AWS_|\bs3:|rds\.|lambda/i, name);
  }
});

test.describe("compose file as Docker sees it", { skip: !dockerAvailable && "docker tidak tersedia" }, () => {
  let config;
  test.before(() => { config = composeConfig(); });

  test("runs exactly web, n8n, 9Router, Hermes and Caddy with volume names the backup expects", () => {
    assert.deepEqual(Object.keys(config.services).sort(), ["9router", "caddy", "hermes-agent", "n8n", "piobot-web"]);
    const volumes = Object.values(config.volumes).map(volume => volume.name).sort();
    for (const expected of ["pioassist_n8n_data", "pioassist_9router_data", "pioassist_hermes_data", "pioassist_caddy_data"]) {
      assert.ok(volumes.includes(expected), `${expected} (default BACKUP_VOLUMES tiket 05)`);
    }
  });

  test("only Caddy publishes ports, and only 80/443", () => {
    for (const [name, service] of Object.entries(config.services)) {
      const published = (service.ports || []).map(port => Number(port.published));
      if (name === "caddy") assert.deepEqual([...new Set(published)].sort(), [443, 80]);
      else assert.deepEqual(published, [], `${name} tidak boleh membuka port ke host`);
    }
  });

  test("every container restarts by itself, has the approved memory limit and a capped log", () => {
    const limits = { n8n: 1024, "hermes-agent": 1536, "9router": 512, "piobot-web": 256, caddy: 128 };
    for (const [name, service] of Object.entries(config.services)) {
      assert.equal(service.restart, "unless-stopped", name);
      assert.equal(Number(service.mem_limit), limits[name] * 1024 * 1024, `${name} mem_limit`);
      assert.equal(service.logging.driver, "json-file", name);
      assert.ok(service.logging.options["max-size"] && service.logging.options["max-file"], `${name} log dibatasi`);
    }
  });

  test("web runs in production mode behind Caddy without the browser scraper", () => {
    const env = config.services["piobot-web"].environment;
    assert.equal(env.NODE_ENV, "production");
    assert.equal(env.HOST, "0.0.0.0");
    assert.equal(env.SCRAPER_ENABLED, "0");
    assert.ok(env.APP_URL, "APP_URL wajib di produksi");
    assert.equal(env.PIOBOT_LOCAL_REST_URL, undefined, "server memakai Supabase cloud (Q1), tanpa DB lokal");
  });

  test("Hermes uses the same skills, SOUL and schedule scripts as the laptop stack", () => {
    const mounts = config.services["hermes-agent"].volumes.filter(mount => mount.type === "bind");
    const byTarget = Object.fromEntries(mounts.map(mount => [mount.target, mount]));
    const repo = path.resolve(KIT, "..", "..");
    assert.equal(path.resolve(byTarget["/opt/data/scripts"].source), path.join(repo, "docker", "hermes-scripts"));
    assert.equal(path.resolve(byTarget["/opt/data/skills/piobot"].source), path.join(repo, "docker", "hermes-skills", "piobot"));
    assert.equal(path.resolve(byTarget["/opt/data/SOUL.md"].source), path.join(repo, "docker", "hermes-soul", "SOUL.md"));
    for (const mount of mounts) assert.equal(mount.read_only, true, mount.target);
  });
});
