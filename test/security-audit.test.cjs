// Audit keamanan sebelum server dibuka ke internet (tiket 13, deploy/ec2/AUDIT.md).
// Tidak butuh Docker: web dinyalakan langsung (test/support/dev-server.cjs), sisanya dicek dari file
// yang dijalankan apa adanya (Caddyfile, compose, workflow n8n, SQL Supabase, script deploy).
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { ROOT, startServer } = require("./support/dev-server.cjs");
const { clientIp } = require("../api/_lib/rate-limit");

const read = relative => fs.readFileSync(path.join(ROOT, relative), "utf8");
const secretValue = label => `${label}-${crypto.randomBytes(24).toString("hex")}`;

// Database dan Vercel sengaja dikosongkan supaya hasil tidak bergantung pada env mesin penguji.
const NO_DATABASE = {
  SUPABASE_URL: "", SUPABASE_REST_URL: "", SUPABASE_SERVICE_ROLE_KEY: "", VITE_SUPABASE_URL: "",
  PIOBOT_LOCAL_REST_URL: "", PIOBOT_LOCAL_SERVICE_ROLE_KEY: ""
};
const PRODUCTION = { NODE_ENV: "production", APP_URL: "https://pioassist.example.test", ...NO_DATABASE };

function withoutVercel(fn) {
  const saved = process.env.VERCEL;
  delete process.env.VERCEL;
  try { return fn(); } finally { if (saved !== undefined) process.env.VERCEL = saved; }
}

// ---------------------------------------------------------------- IP asli pengunjung (spec R3)
test.describe("visitor IP for the login limiter", () => {
  const ip = (header, peer) => withoutVercel(() => clientIp({
    headers: header === undefined ? {} : { "x-forwarded-for": header },
    socket: peer === undefined ? undefined : { remoteAddress: peer }
  }));

  test("uses the single address Caddy writes", () => {
    assert.equal(ip("203.0.113.7", "172.30.10.2"), "203.0.113.7");
  });

  test("ignores addresses a visitor puts in front of the one the proxy appended", () => {
    // Proxy yang MENAMBAH header (Cloudflare Tunnel di cadangan PC, atau Caddy bila kelak trusted_proxies diisi).
    assert.equal(ip("1.2.3.4, 203.0.113.7", "172.30.10.2"), "203.0.113.7");
    assert.equal(ip(["9.9.9.9", "203.0.113.7"], "::ffff:127.0.0.1"), "203.0.113.7");
  });

  test("ignores the header entirely when the web port is reached directly from the internet", () => {
    assert.equal(ip("10.0.0.1", "198.51.100.23"), "198.51.100.23");
    assert.equal(ip("10.0.0.1", "::ffff:198.51.100.23"), "198.51.100.23");
  });

  test("falls back to the connection address, then to a shared bucket", () => {
    assert.equal(ip(undefined, "::ffff:172.30.10.2"), "172.30.10.2");
    assert.equal(ip("", undefined), "unknown");
  });
});

test.describe("login limiter behind Caddy", () => {
  let server;
  test.before(async () => { server = await startServer(PRODUCTION); });
  test.after(() => server && server.stop());

  // Username kosong: limiter dicek dulu, lalu 400 tanpa menyentuh database.
  const attempt = forwardedFor => server.request("/api/auth/staff", {
    method: "POST", body: { action: "login", username: "", password: "" }, headers: { "X-Forwarded-For": forwardedFor }
  });

  test("blocks the 9th attempt from one visitor even when they forge a new X-Forwarded-For each time", async () => {
    const visitor = "203.0.113.50";
    for (let i = 1; i <= 8; i += 1) assert.equal((await attempt(`198.18.0.${i}, ${visitor}`)).status, 400, `percobaan ${i}`);
    assert.equal((await attempt(visitor)).status, 429);
    assert.equal((await attempt(`198.18.1.1, ${visitor}`)).status, 429);
    // Pengunjung lain tidak ikut terkunci.
    assert.equal((await attempt("203.0.113.51")).status, 400);
  });
});

test("Caddy rewrites X-Forwarded-For with the connecting address and trusts no proxy", () => {
  const active = read("deploy/ec2/Caddyfile").split(/\r?\n/).filter(line => !line.trim().startsWith("#")).join("\n");
  const site = /reverse_proxy\s+piobot-web:8765\s*\{\s*\n([\s\S]*?)\n\s*\}\s*\n/.exec(active);
  assert.ok(site, "reverse_proxy ke web harus punya blok opsi");
  assert.match(site[1], /^\s*header_up\s+X-Forwarded-For\s+\{remote_host\}\s*$/m);
  assert.doesNotMatch(active, /trusted_proxies|client_ip_headers|log_credentials/);
  // Hanya satu blok situs: tidak ada host lain yang bisa melewati aturan di atas.
  assert.equal((active.match(/^\S.*\{\s*$/gm) || []).length, 1);
});

test("only Caddy publishes ports, so nothing reaches the web without passing Caddy", () => {
  const compose = read("deploy/ec2/docker-compose.yml");
  const services = compose.split(/^services:\s*$/m)[1].split(/^volumes:\s*$/m)[0];
  const blocks = services.split(/^  (?=[a-z0-9-]+:\s*$)/m).filter(Boolean);
  const withPorts = blocks.filter(block => /^\s{4}(ports|network_mode):/m.test(block)).map(block => block.split(":")[0]);
  assert.deepEqual(withPorts, ["caddy"]);
});

// ---------------------------------------------------------------- Endpoint jadwal pengingat
test.describe("reminder cron endpoint", () => {
  const CRON_SECRET = secretValue("cron");
  let server;
  test.before(async () => { server = await startServer({ ...PRODUCTION, CRON_SECRET, VAPID_PUBLIC_KEY: "", VAPID_PRIVATE_KEY: "" }); });
  test.after(() => server && server.stop());
  const call = (headers = {}, query = "") => server.request("/api/cron/reminders" + query, { headers });

  test("rejects requests without the right Bearer secret", async () => {
    const wrongSameLength = "x".repeat(CRON_SECRET.length);
    const attempts = [
      {},
      { Authorization: "" },
      { Authorization: "Bearer" },
      { Authorization: "Bearer " },
      { Authorization: `Bearer ${wrongSameLength}` },
      { Authorization: `Bearer ${CRON_SECRET.slice(0, -1)}` },
      { Authorization: `Bearer ${CRON_SECRET}x` },
      { Authorization: `bearer ${CRON_SECRET}` },
      { Authorization: CRON_SECRET },
      { Authorization: `Basic ${CRON_SECRET}` },
      { "X-Cron-Secret": CRON_SECRET }
    ];
    for (const headers of attempts) {
      const response = await call(headers);
      assert.equal(response.status, 401, JSON.stringify(Object.keys(headers)));
      assert.ok(!response.text.includes(CRON_SECRET), "secret tidak boleh muncul di jawaban");
    }
  });

  test("never accepts the secret from the URL", async () => {
    for (const query of [`?secret=${CRON_SECRET}`, `?token=${CRON_SECRET}`, `?authorization=Bearer%20${CRON_SECRET}`]) {
      assert.equal((await call({}, query)).status, 401);
    }
  });

  test("opens only for the exact secret", async () => {
    const response = await call({ Authorization: `Bearer ${CRON_SECRET}` });
    // Lolos gerbang; berhenti di 503 karena database/VAPID sengaja kosong di tes.
    assert.equal(response.status, 503);
    assert.equal(response.json.configured, false);
  });

  test("stays closed when the server has no secret configured", async () => {
    const open = await startServer({ ...PRODUCTION, CRON_SECRET: "" });
    try {
      for (const header of ["Bearer ", "Bearer undefined", "Bearer null"]) {
        assert.equal((await open.request("/api/cron/reminders", { headers: { Authorization: header } })).status, 401);
      }
    } finally { open.stop(); }
  });
});

// ---------------------------------------------------------------- Webhook n8n
function buildWorkflows(env = {}) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "pb-wf-audit-"));
  const clean = { ...process.env };
  delete clean.PIOBOT_REST_URL;
  delete clean.PIOBOT_REST_APIKEY;
  execFileSync(process.execPath, [path.join(ROOT, "docker", "n8n", "build-workflows.cjs"), "--out", out], { env: { ...clean, ...env }, stdio: "pipe" });
  const files = fs.readdirSync(out).map(name => JSON.parse(fs.readFileSync(path.join(out, name), "utf8")));
  fs.rmSync(out, { recursive: true, force: true });
  return files;
}

test.describe("n8n webhooks and agent calls", () => {
  const laptop = fs.readdirSync(path.join(ROOT, "docker", "n8n", "workflows")).map(name => JSON.parse(read(path.join("docker", "n8n", "workflows", name))));
  const server = buildWorkflows({ PIOBOT_REST_URL: "https://contoh.supabase.co/rest/v1", PIOBOT_REST_APIKEY: "sb_publishable_contoh" });

  test("every webhook demands the shared header secret (n8n answers 403 without it)", () => {
    for (const wf of [...laptop, ...server]) {
      const hooks = wf.nodes.filter(node => node.type === "n8n-nodes-base.webhook");
      // Workflow error bersama hanya dipicu n8n sendiri (Error Trigger), tidak punya pintu dari luar.
      const internalOnly = wf.nodes.some(node => node.type === "n8n-nodes-base.errorTrigger");
      assert.ok(hooks.length > 0 || internalOnly, wf.name);
      for (const node of hooks) {
        assert.equal(node.parameters.authentication, "headerAuth", `${wf.name} · ${node.name}`);
        assert.equal(node.credentials && node.credentials.httpHeaderAuth && node.credentials.httpHeaderAuth.id, "pbWebhookSecret1", node.name);
        assert.equal(node.parameters.httpMethod, "POST", node.name);
      }
    }
  });

  test("every outgoing call authenticates through an n8n credential, never a value written in the workflow", () => {
    for (const wf of [...laptop, ...server]) {
      for (const node of wf.nodes.filter(n => n.type === "n8n-nodes-base.httpRequest")) {
        assert.equal(node.parameters.authentication, "genericCredentialType", node.name);
        assert.ok(node.credentials && node.credentials.httpHeaderAuth && node.credentials.httpHeaderAuth.id, node.name);
        for (const header of node.parameters.headerParameters.parameters) {
          assert.doesNotMatch(header.name, /secret|authorization|x-api-key|service.?role/i, `${node.name}: header ${header.name}`);
        }
      }
      assert.doesNotMatch(JSON.stringify(wf), /eyJ[A-Za-z0-9_-]{10,}\.|sb_secret_|Bearer [A-Za-z0-9]/, wf.name);
    }
  });

  test("Hermes sends the webhook secret and the cron Bearer from its private .env", () => {
    const common = read("docker/hermes-scripts/piobot_common.py");
    assert.match(common, /"x-piobot-webhook-secret":\s*secret\("PIOBOT_N8N_WEBHOOK_SECRET"\)/);
    assert.match(read("docker/hermes-scripts/piobot_reminders.py"), /"Authorization":\s*"Bearer "\s*\+\s*secret\("PIOBOT_CRON_SECRET"\)/);
    // Pesan gagal Hermes hanya berisi status dan isi jawaban, bukan header yang dikirim.
    for (const line of common.split(/\r?\n/).filter(l => /print\(/.test(l))) assert.doesNotMatch(line, /secret\(|headers/, line);
  });

  test("n8n has no public address: webhooks are only reachable inside the Docker network", () => {
    const compose = read("deploy/ec2/docker-compose.yml");
    assert.match(compose, /WEBHOOK_URL:\s*http:\/\/n8n:5678\//);
    const active = read("deploy/ec2/Caddyfile").split(/\r?\n/).filter(line => !line.trim().startsWith("#")).join("\n");
    assert.doesNotMatch(active, /n8n|5678|webhook/i);
  });
});

// ---------------------------------------------------------------- RPC agen Supabase
test.describe("agent RPC in Supabase", () => {
  const SQL_DIR = path.join(ROOT, "supabase");
  const sql = Object.fromEntries(fs.readdirSync(SQL_DIR).filter(name => name.endsWith(".sql")).map(name => [name, fs.readFileSync(path.join(SQL_DIR, name), "utf8").replace(/--[^\n]*/g, "")]));
  const all = Object.values(sql).join("\n");
  const fn = name => {
    const match = new RegExp(`create or replace function public\\.${name}\\(([\\s\\S]*?)\\nend \\$\\$;`, "i").exec(all);
    assert.ok(match, `fungsi ${name} tidak ditemukan`);
    return match[1];
  };

  test("the check reads the secret from a request header and compares only its hash", () => {
    const body = fn("piobot_agent_check");
    assert.match(body, /security definer/i);
    assert.match(body, /current_setting\('request\.headers', true\)/);
    assert.match(body, /headers ->> 'x-piobot-agent-secret'/);
    assert.match(body, /char_length\(supplied\) < 32/);
    assert.match(body, /secret_sha256 = encode\(extensions\.digest\(supplied, 'sha256'\), 'hex'\)/);
    assert.equal((body.match(/raise exception/g) || []).length, 2);
  });

  test("every agent RPC runs the check before doing anything", () => {
    for (const name of ["piobot_agent_claim", "piobot_agent_report", "piobot_agent_create", "piobot_agent_submit", "piobot_agent_alert"]) {
      const body = fn(name);
      assert.match(body, /security definer/i, name);
      const declare = /\bdeclare\b([\s\S]*?)\bbegin\b/i.exec(body);
      assert.ok(declare && /:=\s*public\.piobot_agent_check\(\)/.test(declare[1]), `${name} harus memanggil piobot_agent_check() di declare`);
    }
  });

  test("anon (the publishable key) can execute only the seven secret-checked agent RPCs", () => {
    const grantedToAnon = [...all.matchAll(/grant\s+execute\s+on\s+function\s+public\.(\w+)\([^)]*\)\s+to\s+([^;]+);/gi)]
      .filter(([, , roles]) => /\banon\b|\bpublic\b|\bauthenticated\b/i.test(roles)).map(([, name]) => name).filter((name, i, list) => list.indexOf(name) === i).sort();
    assert.deepEqual(grantedToAnon, ["piobot_agent_activity_log", "piobot_agent_alert", "piobot_agent_autopilot", "piobot_agent_claim", "piobot_agent_create", "piobot_agent_report", "piobot_agent_submit"]);
    // Autopilot dan pencatat kegiatan kantor 3D juga wajib memeriksa secret agen lebih dulu.
    assert.match(all, /function public\.piobot_agent_autopilot[\s\S]*?agent_name text := public\.piobot_agent_check\(\);/);
    assert.match(all, /function public\.piobot_agent_activity_log\(p_items jsonb\)[\s\S]*?agent_name text := public\.piobot_agent_check\(\);/);
    assert.match(all, /revoke all on function public\.piobot_agent_check\(\) from public, anon, authenticated;/);
    assert.doesNotMatch(all, /grant[^;]*\bon\s+(table\s+)?public\.\w+[^;]*\bto\s+[^;]*\b(anon|authenticated)\b/i);
  });

  test("every table has row level security and is closed to anon", () => {
    const tables = [...all.matchAll(/create table if not exists public\.(\w+)/gi)].map(m => m[1]);
    assert.ok(tables.includes("piobot_agent_secrets"));
    for (const table of tables) {
      assert.match(all, new RegExp(`alter table public\\.${table} enable row level security`, "i"), table);
      assert.match(all, new RegExp(`revoke all on [^;]*public\\.${table}\\b[^;]*from[^;]*\\banon\\b`, "i"), table);
    }
  });

  test("the laptop database stores only the hash of the agent secret", () => {
    const script = read("docker/postgres/90-agent-secret.sh");
    assert.match(script, /encode\(extensions\.digest\(:'secret', 'sha256'\), 'hex'\)/);
    assert.doesNotMatch(script, /echo[^\n]*\$\{?PIOBOT_AGENT_SECRET/);
  });
});

// ---------------------------------------------------------------- Log container
test.describe("container logs", () => {
  const SECRETS = {
    SUPABASE_SERVICE_ROLE_KEY: secretValue("service-role"),
    CRON_SECRET: secretValue("cron"),
    INTEGRATION_SECRET: secretValue("integration"),
    GOOGLE_CLIENT_SECRET: secretValue("google"),
    CLICKUP_CLIENT_SECRET: secretValue("clickup"),
    CLICKUP_API_TOKEN: secretValue("clickup-token"),
    VAPID_PRIVATE_KEY: secretValue("vapid"),
    KIE_API_KEY: secretValue("kie"),
    APIFY_TOKEN: secretValue("apify"),
    BRIGHTDATA_API_TOKEN: secretValue("brightdata"),
    NEXSCOPE_API_KEY: secretValue("nexscope")
  };

  test("startup and error paths never print a secret", async () => {
    const env = {
      ...PRODUCTION,
      ...SECRETS,
      // Database tidak bisa dihubungi dan kunci VAPID tidak sah: memaksa jalur error yang menulis log.
      SUPABASE_URL: "http://127.0.0.1:1",
      VAPID_PUBLIC_KEY: "bukan-kunci-vapid",
      GOOGLE_CLIENT_ID: "contoh-client-id"
    };
    const server = await startServer(env);
    try {
      const forged = secretValue("tamu");
      await server.request("/api/cron/reminders", { headers: { Authorization: `Bearer ${forged}` } });
      await server.request("/api/cron/reminders", { headers: { Authorization: `Bearer ${SECRETS.CRON_SECRET}` } });
      await server.request("/api/auth/staff", { method: "POST", body: { action: "login", username: "budi.s", password: "sandi-rahasia-12" } });
      await server.request("/api/push/subscriptions", { method: "POST", body: {}, headers: { Authorization: `Bearer ${forged}` } });
      await server.request("/api/nope-" + forged);
      await new Promise(resolve => setTimeout(resolve, 300));
      const { stdout, stderr } = server.output();
      const logs = stdout + stderr;
      assert.match(logs, /berjalan/);
      assert.match(logs, /Reminder cron failed|Authentication unavailable/, "jalur error harus benar-benar dilewati");
      for (const [name, value] of Object.entries({ ...SECRETS, forged })) assert.ok(!logs.includes(value), `${name} muncul di log`);
    } finally {
      server.stop();
    }
  });

  test("no log call in the app or deploy scripts prints env, headers, tokens or whole error objects", () => {
    const files = [
      "dev-server.cjs", "docker/n8n/build-workflows.cjs", "deploy/ec2/cek-kesehatan.cjs",
      ...walk("api").filter(file => file.endsWith(".js"))
    ];
    const problems = [];
    for (const file of files) {
      const text = read(file);
      for (const match of text.matchAll(/console\.(?:log|error|warn|info|debug)\(([\s\S]*?)\);/g)) {
        const args = match[1];
        if (/process\.env|authorization|headers|api_?key|token|secret|password|cookie/i.test(args)) problems.push(`${file}: ${args.slice(0, 80)}`);
        if (/,\s*(?:err|error|e)\s*(?:,|$)/.test(args)) problems.push(`${file}: objek error utuh: ${args.slice(0, 80)}`);
      }
    }
    for (const file of ["deploy/ec2/n8n-workflows.sh", ...walk("deploy/ec2/backup").filter(file => file.endsWith(".sh"))]) {
      const text = read(file);
      assert.doesNotMatch(text, /^\s*set\s+-[a-z]*x/m, `${file}: set -x mencetak semua nilai`);
      // Baris yang menulis ke layar/log. Pengecualian: kunci dikirim ke gpg lewat fd 3 (bukan log),
      // tes [[ -n ]] / [[ -z ]], dan teks "\$NAMA" yang sengaja tidak diekspansi.
      for (const line of text.split(/\r?\n/).filter(l => /\b(echo|log|die|printf)\b/.test(l) && !l.trim().startsWith("#"))) {
        if (/--passphrase-fd|\[\[|-n "|-z "/.test(line)) continue;
        if (/(?<!\\)\$\{?[A-Z_]*(KEY|SECRET|TOKEN|PASSWORD|DB_URL|HEALTHCHECK)[A-Z_]*/.test(line)) problems.push(`${file}: ${line.trim().slice(0, 100)}`);
      }
      // Nilai rahasia dikirim ke container lewat NAMA env (-e NAMA), bukan -e NAMA=nilai di argumen (terlihat di ps).
      assert.doesNotMatch(text, /-e\s+[A-Z_]*(KEY|SECRET|TOKEN|PASSWORD|DB_URL)[A-Z_]*=/, file);
    }
    assert.deepEqual(problems, []);
  });
});

function walk(relative) {
  const out = [];
  for (const entry of fs.readdirSync(path.join(ROOT, relative), { withFileTypes: true })) {
    const child = path.join(relative, entry.name);
    if (entry.isDirectory()) out.push(...walk(child));
    else out.push(child.split(path.sep).join("/"));
  }
  return out;
}
