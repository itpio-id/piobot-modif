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

// Jalankan isi node Code n8n di luar n8n: $input, $json, dan $('Node').item ditiru dari data uji.
function runCode(node, { items = [], json, refs = {} }) {
  const $ = name => ({ item: { json: refs[name] } });
  const fn = new Function("$input", "$json", "$", node.parameters.jsCode);
  return fn({ all: () => items.map(j => ({ json: j })) }, json, $);
}
const nodeOf = (wf, name) => {
  const node = wf.nodes.find(n => n.name === name);
  assert.ok(node, name);
  return node;
};
const hermesReply = content => ({ model: "pio-deepseek", choices: [{ message: { content } }] });

test("every workflow is wired to existing nodes and installed by the server script", () => {
  const built = build();
  for (const wf of Object.values(built)) {
    const names = new Set(wf.nodes.map(node => node.name));
    assert.equal(names.size, wf.nodes.length, wf.id + " punya nama node ganda");
    for (const [from, { main }] of Object.entries(wf.connections)) {
      assert.ok(names.has(from), from);
      for (const target of main.flat()) assert.ok(names.has(target.node), target.node);
    }
  }
  const script = fs.readFileSync(path.join(ROOT, "deploy", "ec2", "n8n-workflows.sh"), "utf8");
  const ids = script.match(/^for id in (.+); do$/m)[1].split(/\s+/).concat([...script.matchAll(/^docker compose exec -T n8n n8n publish:workflow --id=(\w+) \|\|/gm)].map(m => m[1])).sort();
  assert.deepEqual(ids, Object.values(built).map(wf => wf.id).sort());
});

test("PioLearn gives each staff an instruction, then PLScan, PLBuild, PLNote work and PioLearn reviews before ACC", () => {
  const router = build()["pbRouterTiket001.json"];
  const ticket = { id: "11111111-2222-3333-4444-555555555555", kind: "plmateri", status: "processing", title: "Kelas AI untuk UMKM", request: { brief: "Kelas ChatGPT untuk jualan online", auto: true } };
  const [prompt] = runCode(nodeOf(router, "Bangun prompt"), { items: [ticket] }).map(i => i.json);
  assert.equal(prompt.engine, "piolearn");
  // PioBot meneruskan ke PioLearn dulu; PioLearn yang memberi arahan ke stafnya.
  assert.equal(prompt.stage, "arahan");
  assert.match(prompt.body.messages[0].content, /kepala divisi.*PioBot meneruskan.*skill piolearn-arahan/);
  assert.equal(prompt.body.model, "pio-deepseek");

  // Tiap tahap meneruskan arahan PioLearn dan hasil sebelumnya ke skill berikutnya.
  const steps = [["Lanjut ke PLScan", "Bangun prompt", "plscan"], ["Lanjut ke PLBuild", "Lanjut ke PLScan", "plbuild"], ["Lanjut ke PLNote", "Lanjut ke PLBuild", "plnote"], ["Lanjut ke pemeriksaan", "Lanjut ke PLNote", "piolearn"]];
  const outputs = { "Bangun prompt": prompt };
  const replies = {
    arahan: "### Keputusan kelas\nChatGPT untuk jualan online, UMKM pemula.\n### Arahan untuk PLScan\n- Asesmen pemilik toko online pemula, maksimal 90 menit.\n### Arahan untuk PLBuild\n- Fokus menulis deskripsi produk.\n### Arahan untuk PLNote\n- Satu sesi, kuota 15.\n### Pertanyaan untuk Owner\n- Tidak ada.",
    plscan: "## Ringkasan kebutuhan\nUMKM pemula.\n## Pertanyaan untuk Owner\n- Kelasnya online atau tatap muka?",
    plbuild: "### Materi\n1. Prompt dasar\n### Pertanyaan untuk Owner\n- Tidak ada.",
    plnote: "### Rundown kelas\n| Menit | Kegiatan |\n### Pertanyaan untuk Owner\n- Berapa harga per peserta?\n- Kelasnya online atau tatap muka?"
  };
  for (const [name, prev, next] of steps) {
    const before = outputs[prev];
    const out = runCode(nodeOf(router, name), { json: hermesReply(replies[before.stage]), refs: outputs }).json;
    assert.equal(out.failed, "");
    assert.equal(out.stage, next);
    assert.match(out.body.messages[0].content, new RegExp("skill piolearn-" + (next === "piolearn" ? "periksa" : next)));
    assert.match(out.body.messages[1].content, /^## Arahan PioLearn\n### Keputusan kelas/m, "semua tahap membaca arahan PioLearn");
    if (next !== "plscan") assert.match(out.body.messages[1].content, new RegExp("## Hasil " + { plbuild: "PLScan", plnote: "PLBuild", piolearn: "PLNote" }[next]));
    if (next !== "piolearn") assert.match(out.body.messages[0].content, new RegExp("kerjakan arahan untuk " + { plscan: "PLScan", plbuild: "PLBuild", plnote: "PLNote" }[next]));
    outputs[name] = out;
  }
  const pkg = runCode(nodeOf(router, "Susun paket PioLearn"), {
    json: hermesReply("### Putusan\nLayak diajukan, tujuan terpenuhi.\n### Catatan pemeriksaan\n- PLBuild lengkap."), refs: outputs
  }).json;
  assert.equal(pkg.report.p_status, "awaiting_acc");
  assert.equal(pkg.report.p_ticket_id, ticket.id);
  const content = pkg.report.p_result.content;
  for (const heading of ["PioLearn · Catatan pemeriksaan", "PioLearn · Arahan kerja", "PLScan · Asesmen kebutuhan", "PLBuild · Materi & latihan", "PLNote · Paket kelas"]) assert.match(content, new RegExp("^## " + heading + "$", "m"));
  assert.match(content, /^### Ringkasan kebutuhan$/m, "judul staf diturunkan ke ###");
  assert.deepEqual(pkg.report.p_result.questions, ["Kelasnya online atau tatap muka?", "Berapa harga per peserta?"]);
  assert.equal((content.match(/Pertanyaan untuk Owner/g) || []).length, 1, "pertanyaan dikumpulkan di satu bagian");
  assert.equal(pkg.report.p_result.review_verdict, "layak");
  const agents = pkg.activity.p_items.map(i => i.agent + ":" + i.action);
  assert.deepEqual(agents, ["piobot:tugas", "piolearn:tugas", "plscan:laporan", "piolearn:tugas", "plbuild:laporan", "piolearn:tugas", "plnote:laporan", "piolearn:periksa"]);
  assert.equal(pkg.activity.p_items[0].peer, "piolearn");
  assert.match(pkg.activity.p_items[1].note, /pemilik toko online pemula/, "tugas PLScan berisi arahan PioLearn untuk PLScan");
  assert.match(pkg.activity.p_items[3].note, /deskripsi produk/);
  for (const item of pkg.activity.p_items) assert.equal(item.ref, ticket.id);

  // Wiring: tiap tahap gagal langsung ke penyusun paket, sisanya berurutan. Awal tiap tahap juga dikabarkan ke kantor 3D.
  assert.deepEqual(router.connections["Divisi PioLearn?"].main.map(o => o.map(t => t.node)), [["PioLearn · arahan", "Kabar kantor 3D"], ["Pakai Hermes?"]]);
  for (const [check, next] of [["Arahan berhasil?", "PLScan · asesmen"], ["PLScan berhasil?", "PLBuild · materi & latihan"], ["PLBuild berhasil?", "PLNote · paket kelas"], ["PLNote berhasil?", "PioLearn · periksa"]]) {
    assert.deepEqual(router.connections[check].main.map(o => o.map(t => t.node)), [[next, "Kabar kantor 3D"], ["Susun paket PioLearn"]]);
  }
  // Gelembung kantor: staf yang sedang bekerja dan hasil akhir kepala divisi.
  const kabar = items => runCode(nodeOf(router, "Kabar kantor 3D"), { items }).map(i => i.json.items);
  assert.deepEqual(kabar([outputs["Lanjut ke PLBuild"]]), [[{ agent: "plbuild", action: "kerja", title: "riset sumber, materi, dan latihan · " + prompt.title.slice(0, 100) }]]);
  assert.deepEqual(kabar([pkg]).map(list => list.map(i => i.agent + ":" + i.action)), [["piolearn:selesai"]]);
  assert.deepEqual(kabar([{ unrelated: true }]), []);
  // Total batas waktu lima panggilan Hermes di bawah klaim ulang tiket (15 menit).
  const total = ["PioLearn · arahan", "PLScan · asesmen", "PLBuild · materi & latihan", "PLNote · paket kelas", "PioLearn · periksa"].reduce((sum, name) => sum + nodeOf(router, name).parameters.options.timeout, 0);
  assert.ok(total < 15 * 60000, String(total));
});

test("a failed PioLearn stage marks the ticket failed with the stage name", () => {
  const router = build()["pbRouterTiket001.json"];
  const ticket = { id: "aaaaaaaa-2222-3333-4444-555555555555", kind: "plmateri", status: "processing", title: "Kelas Excel", request: {} };
  const [prompt] = runCode(nodeOf(router, "Bangun prompt"), { items: [ticket] }).map(i => i.json);
  const afterArahan = runCode(nodeOf(router, "Lanjut ke PLScan"), { json: hermesReply("### Arahan untuk PLScan\n- Cek level."), refs: { "Bangun prompt": prompt } }).json;
  const afterScan = runCode(nodeOf(router, "Lanjut ke PLBuild"), { json: hermesReply("### Ringkasan kebutuhan\nOk."), refs: { "Lanjut ke PLScan": afterArahan } }).json;
  const afterBuild = runCode(nodeOf(router, "Lanjut ke PLNote"), { json: { error: { message: "timeout" } }, refs: { "Lanjut ke PLBuild": afterScan } }).json;
  assert.equal(afterBuild.failed, "plbuild");
  const pkg = runCode(nodeOf(router, "Susun paket PioLearn"), { json: afterBuild, refs: {} }).json;
  assert.equal(pkg.report.p_status, "failed");
  assert.equal(pkg.report.p_result.failed_stage, "plbuild");
  assert.match(pkg.report.p_note, /PLBuild: timeout/);
  assert.deepEqual(pkg.activity.p_items.map(i => i.agent + ":" + i.action), ["piobot:tugas", "piolearn:tugas", "plscan:laporan", "piolearn:tugas", "plbuild:gagal"]);
  assert.equal(pkg.activity.p_items[1].note, "Cek level.");

  // PioLearn sendiri gagal memberi arahan: staf tidak diberi tugas.
  const noArahan = runCode(nodeOf(router, "Lanjut ke PLScan"), { json: { message: "Hermes tidak menjawab" }, refs: { "Bangun prompt": prompt } }).json;
  const failed = runCode(nodeOf(router, "Susun paket PioLearn"), { json: noArahan, refs: {} }).json;
  assert.equal(failed.report.p_result.failed_stage, "arahan");
  assert.match(failed.report.p_note, /arahan PioLearn: Hermes tidak menjawab/);
  assert.deepEqual(failed.activity.p_items.map(i => i.agent + ":" + i.action + ">" + i.peer), ["piobot:tugas>piolearn", "piolearn:gagal>piobot"]);
});

test("other ticket kinds keep their single-agent route", () => {
  const router = build()["pbRouterTiket001.json"];
  const out = runCode(nodeOf(router, "Bangun prompt"), { items: [
    { id: "b1", kind: "psdraft", title: "Riset tren", request: { mode: "tren", week: "7 Desember 2026" } },
    { id: "b2", kind: "help", title: "Tanya", request: {} }
  ] }).map(i => i.json);
  assert.deepEqual(out.map(o => o.engine), ["hermes", "9router"]);
  assert.match(out[0].body.messages[0].content, /skill piostudio-psdraft/);
  assert.match(out[0].body.messages[1].content, /RISET TREN MINGGUAN .*7 Desember 2026/);
});

test("weekly trend research opens a PSDraft ticket in trend mode every Monday", () => {
  const tren = build()["pbPSTrenMinggu01.json"];
  assert.equal(nodeOf(tren, "Cron Hermes · Senin 07.00").parameters.path, "piostudio-tren");
  const [ticket] = runCode(nodeOf(tren, "Siapkan tiket riset tren"), {}).map(i => i.json);
  assert.equal(ticket.p_kind, "psdraft");
  assert.equal(ticket.p_request.mode, "tren");
  assert.match(ticket.p_title, /^Riset tren mingguan PioStudio · \d{1,2} \S+ \d{4}$/);
  assert.match(agentNodes(tren)[0].parameters.url, /\/rpc\/piobot_agent_create$/);
  assert.match(fs.readFileSync(path.join(ROOT, "docker", "hermes-scripts", "piobot_tren_mingguan.py"), "utf8"), /trigger_n8n\("piostudio-tren"\)/);
  assert.match(fs.readFileSync(path.join(ROOT, "docker", "hermes-skills", "piobot", "piostudio-psdraft", "SKILL.md"), "utf8"), /## Mode RISET TREN/);
});

test("every skill the router names exists for Hermes", () => {
  const router = build()["pbRouterTiket001.json"];
  const code = router.nodes.filter(n => n.type === "n8n-nodes-base.code").map(n => n.parameters.jsCode).join("\n");
  const skills = [...new Set(code.match(/pio(?:learn|studio|sales)-[a-z]+/g))];
  assert.ok(skills.length >= 8, skills.join(", "));
  for (const skill of skills) assert.ok(fs.existsSync(path.join(ROOT, "docker", "hermes-skills", "piobot", skill, "SKILL.md")), skill);
});

test("server settings point every ticket RPC at Supabase REST with the publishable key", () => {
  const base = "https://contoh-project.supabase.co/rest/v1";
  const built = build({ PIOBOT_REST_URL: base + "/", PIOBOT_REST_APIKEY: "sb_publishable_contoh" });
  const router = built["pbRouterTiket001.json"];
  const pspost = built["pbPSPostCron0001.json"];
  const all = Object.values(built).flatMap(agentNodes);
  assert.equal(all.length, Object.values(built).flatMap(httpNodes).filter(node => /\/rpc\//.test(node.parameters.url)).length);
  const urls = [...new Set([...agentNodes(router), ...agentNodes(pspost)].map(node => node.parameters.url))].sort();
  assert.deepEqual(urls, [
    base + "/rpc/piobot_agent_activity_log",
    base + "/rpc/piobot_agent_claim",
    base + "/rpc/piobot_agent_create",
    base + "/rpc/piobot_agent_report"
  ]);
  for (const node of all) {
    assert.ok(node.parameters.url.startsWith(base + "/rpc/"), node.name);
    const headers = Object.fromEntries(node.parameters.headerParameters.parameters.map(h => [h.name, h.value]));
    assert.equal(headers.apikey, "sb_publishable_contoh", node.name);
    // Secret agen tetap lewat credential n8n (x-piobot-agent-secret), bukan ditulis di workflow.
    assert.equal(node.credentials.httpHeaderAuth.id, "pbAgentSecret001", node.name);
    assert.doesNotMatch(node.name, /lokal/i);
  }
  // Hermes, 9Router, dan kotak kegiatan kantor 3D (host di gateway Docker) tetap lewat jaringan internal.
  const internal = [...new Set(httpNodes(router).filter(node => !agentNodes(router).includes(node)).map(node => node.parameters.url))].sort();
  assert.deepEqual(internal, ["http://172.30.10.1:18790/kegiatan", "http://9router:20128/v1/chat/completions", "http://hermes-agent:8642/v1/chat/completions"]);
  // Gelembung kantor tidak boleh menggagalkan tiket: kedua node lanjut walau adapter mati, pakai secret webhook.
  const kabar = router.nodes.filter(node => /^Kabar/.test(node.name));
  assert.deepEqual(kabar.map(node => [node.name, node.onError]), [["Kabar kantor 3D", "continueRegularOutput"], ["Kabari kantor 3D", "continueRegularOutput"]]);
  assert.equal(kabar[1].credentials.httpHeaderAuth.id, "pbWebhookSecret1");
  assert.equal(kabar[1].parameters.options.timeout, 5000);
  // Kabar "mulai kerja" berada paling atas supaya n8n (executionOrder v1) menjalankannya sebelum panggilan Hermes.
  assert.ok(kabar[0].position[1] < Math.min(...router.nodes.filter(node => !/^Kabar/.test(node.name)).map(node => node.position[1])));
  // Workflow tetap utuh: tiap koneksi menunjuk node yang ada.
  for (const wf of [router, pspost]) {
    const names = new Set(wf.nodes.map(node => node.name));
    for (const [from, { main }] of Object.entries(wf.connections)) {
      assert.ok(names.has(from), from);
      for (const target of main.flat()) assert.ok(names.has(target.node), target.node);
    }
  }
});

test("every workflow reports failures to the shared error workflow, which stores one cleaned alert per workflow per hour", () => {
  const built = build();
  const alert = built["pbErrorAlert0001.json"];
  for (const wf of Object.values(built)) {
    if (wf.id === alert.id) continue;
    assert.equal(wf.settings.errorWorkflow, "pbErrorAlert0001", wf.id);
  }
  assert.equal(alert.nodes[0].type, "n8n-nodes-base.errorTrigger");
  const out = runCode(nodeOf(alert, "Susun alert"), { json: {
    workflow: { id: "pbRouterTiket001", name: "PioBot · Router Tiket" },
    execution: { lastNodeExecuted: "Ambil tiket", error: { message: "401 Bearer abc.def apikey=sb_secret_1234567890 dari budi@contoh.id 0812-3456-7890" } }
  } }).json;
  assert.equal(out.p_source, "n8n");
  assert.match(out.p_title, /Router Tiket gagal/);
  assert.match(out.p_detail, /Node: Ambil tiket/);
  assert.doesNotMatch(out.p_detail, /abc\.def|sb_secret|budi@|3456/);
  assert.match(out.p_key, /^n8n:pbRouterTiket001:\d{4}-\d{2}-\d{2}T\d{2}$/);
  assert.match(nodeOf(alert, "Simpan alert (DB lokal)").parameters.url, /\/rpc\/piobot_agent_alert$/);
});
