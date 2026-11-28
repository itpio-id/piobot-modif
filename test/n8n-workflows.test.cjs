const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const ROOT = path.resolve(__dirname, "..");
const BUILDER = path.join(ROOT, "docker", "n8n", "build-workflows.cjs");
const COMMITTED = path.join(ROOT, "docker", "n8n", "workflows");

// Jalankan generator workflow seperti di laptop/server, ke folder sementara.
function build(env = {}) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "pb-wf-"));
  const clean = { ...process.env };
  delete clean.PIOBOT_REST_URL;
  delete clean.PIOBOT_REST_APIKEY;
  execFileSync(process.execPath, [BUILDER, "--out", out], { env: { ...clean, ...env }, stdio: "pipe" });
  const files = Object.fromEntries(fs.readdirSync(out).map(name => [name, JSON.parse(fs.readFileSync(path.join(out, name), "utf8"))]));
  fs.rmSync(out, { recursive: true, force: true });
  return files;
}

const httpNodes = wf => wf.nodes.filter(node => node.type === "n8n-nodes-base.httpRequest");
const agentNodes = wf => httpNodes(wf).filter(node => /\/rpc\/piobot_agent_/.test(node.parameters.url));

test("without settings the generator reproduces the committed laptop workflows", () => {
  const built = build();
  const committed = Object.fromEntries(fs.readdirSync(COMMITTED).map(name => [name, JSON.parse(fs.readFileSync(path.join(COMMITTED, name), "utf8"))]));
  assert.deepEqual(built, committed);
  for (const wf of Object.values(built)) {
    for (const node of agentNodes(wf)) assert.match(node.parameters.url, /^http:\/\/piobot-rest:3000\/rpc\//);
  }
});

test("server settings point every ticket RPC at Supabase REST with the publishable key", () => {
  const base = "https://contoh-project.supabase.co/rest/v1";
  const built = build({ PIOBOT_REST_URL: base + "/", PIOBOT_REST_APIKEY: "sb_publishable_contoh" });
  const router = built["pbRouterTiket001.json"];
  const pspost = built["pbPSPostCron0001.json"];
  const urls = [...agentNodes(router), ...agentNodes(pspost)].map(node => node.parameters.url).sort();
  assert.deepEqual(urls, [
    base + "/rpc/piobot_agent_claim",
    base + "/rpc/piobot_agent_create",
    base + "/rpc/piobot_agent_report"
  ]);
  for (const node of [...agentNodes(router), ...agentNodes(pspost)]) {
    const headers = Object.fromEntries(node.parameters.headerParameters.parameters.map(h => [h.name, h.value]));
    assert.equal(headers.apikey, "sb_publishable_contoh", node.name);
    // Secret agen tetap lewat credential n8n (x-piobot-agent-secret), bukan ditulis di workflow.
    assert.equal(node.credentials.httpHeaderAuth.id, "pbAgentSecret001", node.name);
    assert.doesNotMatch(node.name, /lokal/i);
  }
  // Hermes dan 9Router tetap lewat jaringan internal Docker.
  const internal = httpNodes(router).filter(node => !agentNodes(router).includes(node)).map(node => node.parameters.url).sort();
  assert.deepEqual(internal, ["http://9router:20128/v1/chat/completions", "http://hermes-agent:8642/v1/chat/completions"]);
  // Workflow tetap utuh: tiap koneksi menunjuk node yang ada.
  for (const wf of [router, pspost]) {
    const names = new Set(wf.nodes.map(node => node.name));
    for (const [from, { main }] of Object.entries(wf.connections)) {
      assert.ok(names.has(from), from);
      for (const target of main.flat()) assert.ok(names.has(target.node), target.node);
    }
  }
});
