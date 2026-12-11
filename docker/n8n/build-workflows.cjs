// Generator workflow n8n PioAssist Fase 1. Jalankan: node docker/n8n/build-workflows.cjs [--out <folder>]
// Menulis docker/n8n/workflows/*.json (tanpa rahasia; credential dirujuk lewat id).
// Laptop (default): database = PostgREST piobot-rest di piobot-net, jadwal = cron Hermes yang memanggil webhook n8n.
// Server: PIOBOT_REST_URL=https://<project>.supabase.co/rest/v1 dan PIOBOT_REST_APIKEY=<kunci publishable Supabase>,
// lewat deploy/ec2/n8n-workflows.sh. Hasil mode server jangan di-commit (berisi alamat project dan kunci publishable).
// Secret agen selalu lewat credential pbAgentSecret001 (header x-piobot-agent-secret), tidak ditulis di workflow.
const fs = require("fs");
const path = require("path");

const REST_URL = String(process.env.PIOBOT_REST_URL || "http://piobot-rest:3000").trim().replace(/\/+$/, "");
const REST_APIKEY = String(process.env.PIOBOT_REST_APIKEY || "").trim();
const SUPABASE = REST_URL + "/rpc/";
const ERROR_WORKFLOW = "pbErrorAlert0001";
const DB = REST_APIKEY ? "Supabase" : "DB lokal";
// Kotak kegiatan adapter kantor 3D (team.patch): host EC2 di gateway jaringan Docker. Hanya gelembung, bukan catatan.
const OFFICE_SPEECH_URL = String(process.env.HERMES3D_SPEECH_URL || "http://172.30.10.1:18790/kegiatan").trim();
const CRED = {
  webhook: { httpHeaderAuth: { id: "pbWebhookSecret1", name: "PioBot Webhook Secret (cron Hermes)" } },
  agent: { httpHeaderAuth: { id: "pbAgentSecret001", name: "PioBot Agent Secret (Supabase RPC)" } },
  hermes: { httpHeaderAuth: { id: "pbHermesApiKey01", name: "Hermes API (hermes-agent:8642)" } },
  router: { httpHeaderAuth: { id: "pb9RouterApiKey1", name: "9Router API (9router:20128)" } }
};

function http(name, position, { url, cred, jsonBody, headers = [], timeout = 30000 }) {
  return {
    id: name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
    name, position,
    type: "n8n-nodes-base.httpRequest",
    typeVersion: 4.2,
    parameters: {
      method: "POST",
      url,
      authentication: "genericCredentialType",
      genericAuthType: "httpHeaderAuth",
      sendHeaders: headers.length > 0,
      headerParameters: { parameters: headers },
      sendBody: true,
      specifyBody: "json",
      jsonBody,
      options: { timeout, response: { response: { neverError: true } } }
    },
    credentials: CRED[cred]
  };
}

const supaHeaders = [{ name: "Content-Type", value: "application/json" }]
  .concat(REST_APIKEY ? [{ name: "apikey", value: REST_APIKEY }] : []);

function code(name, position, jsCode, mode = "runOnceForAllItems") {
  return {
    id: name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
    name, position,
    type: "n8n-nodes-base.code",
    typeVersion: 2,
    parameters: mode === "runOnceForAllItems" ? { jsCode } : { mode, jsCode }
  };
}

function ifEquals(name, position, left, right) {
  return {
    id: name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
    name, position,
    type: "n8n-nodes-base.if",
    typeVersion: 2.2,
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: "", typeValidation: "strict", version: 2 },
        conditions: [{ id: "c1", leftValue: left, rightValue: right, operator: { type: "string", operation: "equals" } }],
        combinator: "and"
      },
      options: {}
    }
  };
}

// Pemicu dari cron Hermes: POST http://n8n:5678/webhook/<path> dengan header x-piobot-webhook-secret.
function webhook(name, position, pathName, webhookId) {
  return {
    id: name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
    name, position, webhookId,
    type: "n8n-nodes-base.webhook",
    typeVersion: 2,
    parameters: { httpMethod: "POST", path: pathName, authentication: "headerAuth", responseMode: "onReceived", options: {} },
    credentials: CRED.webhook
  };
}

const hermes = (name, position, timeout) => http(name, position, {
  url: "http://hermes-agent:8642/v1/chat/completions", cred: "hermes", timeout,
  headers: [{ name: "Content-Type", value: "application/json" }],
  jsonBody: "={{ JSON.stringify($json.body) }}"
});

const link = (...targets) => ({ main: targets.map(t => (t ? [].concat(t).map(node => ({ node, type: "main", index: 0 })) : [])) });

// ---------------------------------------------------------------- Router tiket
// PioLearn tidak berdiri sendiri (Blueprint): PioBot meneruskan pengajuan plmateri ke PioLearn, PioLearn memberi arahan
// kerja ke tiga stafnya, staf mengerjakan berurutan, lalu PioLearn memeriksa sebelum masuk ACC:
// PioLearn (arahan) → PLScan (asesmen) → PLBuild (riset, materi, latihan) → PLNote (paket kelas) → PioLearn (periksa).
// Tiap tahap satu panggilan Hermes dengan skill sendiri; batas waktu total 13 menit, di bawah klaim ulang tiket 15 menit.
const PL_COMMON = String.raw`
const PL = {
  arahan: { name: 'PioLearn', agent: 'piolearn', title: 'PioLearn · Arahan kerja', skill: 'piolearn-arahan', task: 'arahan kerja untuk PLScan, PLBuild, dan PLNote' },
  plscan: { name: 'PLScan', agent: 'plscan', title: 'PLScan · Asesmen kebutuhan', skill: 'piolearn-plscan', task: 'asesmen kebutuhan kelas' },
  plbuild: { name: 'PLBuild', agent: 'plbuild', title: 'PLBuild · Materi & latihan', skill: 'piolearn-plbuild', task: 'riset sumber, materi, dan latihan' },
  plnote: { name: 'PLNote', agent: 'plnote', title: 'PLNote · Paket kelas', skill: 'piolearn-plnote', task: 'paket kelas: rundown, referensi, jadwal, biaya, informasi peserta' },
  piolearn: { name: 'PioLearn', agent: 'piolearn', title: 'PioLearn · Catatan pemeriksaan', skill: 'piolearn-periksa', task: 'pemeriksaan kepala divisi' }
};
const PL_ORDER = ['arahan', 'plscan', 'plbuild', 'plnote', 'piolearn'];
const PL_STAFF = ['plscan', 'plbuild', 'plnote'];
function plBody(stage, ctx, stages) {
  const s = PL[stage];
  const head = s.agent === 'piolearn';
  const role = head ? 'PioLearn, kepala divisi materi kelas ITPIO' : s.name + ', staf divisi PioLearn ITPIO';
  const from = stage === 'arahan' ? ' PioBot meneruskan pengajuan di bawah ke divisimu.'
    : head ? '' : ' Kepala divisi PioLearn sudah memberi tugas di bagian "Arahan PioLearn"; kerjakan arahan untuk ' + s.name + '.';
  const prior = PL_ORDER.filter(k => stages[k]).map(k => (k === 'arahan' ? '## Arahan PioLearn' : '## Hasil ' + PL[k].name) + '\n' + String(stages[k]).slice(0, 9000));
  return { model: 'pio-deepseek', stream: false, messages: [
    { role: 'system', content: 'Kamu dipanggil oleh n8n PioAssist (ACC Gate itpio.id) sebagai ' + role + '.' + from + ' Muat dan ikuti skill ' + s.skill + ' lalu kerjakan bagianmu (' + s.task + ') untuk pengajuan di bawah. Jawab hanya dengan hasil bagianmu dalam Markdown.' },
    { role: 'user', content: [ctx].concat(prior).join('\n\n') }
  ] };
}
// Ambil bagian "Arahan untuk <staf>" dari arahan PioLearn, untuk catatan tugas di laporan harian.
function arahanFor(md, name) {
  const out = [];
  let on = false;
  for (const line of String(md || '').split('\n')) {
    if (/^\s{0,3}#{1,6}\s/.test(line) || /^\s*\*\*[^*]+\*\*\s*:?\s*$/.test(line)) { on = new RegExp('arahan untuk ' + name, 'i').test(line); continue; }
    if (on && line.trim()) out.push(line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, ''));
  }
  return out.join('; ').replace(/[#*_\x60>|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
}
function replyOf(r) {
  const choice = r && r.choices && r.choices[0];
  const content = choice && choice.message && choice.message.content;
  if (typeof content === 'string' && content.trim()) return { content: content.trim() };
  const err = (r && r.error && (r.error.message || r.error)) || (r && r.message) || 'tidak ada jawaban';
  return { error: String(typeof err === 'string' ? err : JSON.stringify(err)).slice(0, 500) };
}`;

// Dipakai empat kali (setelah arahan PioLearn, PLScan, PLBuild, PLNote): simpan hasil tahap ini, siapkan tahap berikutnya.
const plStep = prevNode => PL_COMMON + String.raw`
const prev = $('${prevNode}').item.json;
const reply = replyOf($json);
if (!reply.content) return { json: { ...prev, failed: prev.stage, error: reply.error } };
const stages = { ...prev.stages, [prev.stage]: reply.content };
const next = PL_ORDER[PL_ORDER.indexOf(prev.stage) + 1];
return { json: { ...prev, stages, stage: next, failed: '', error: '', body: plBody(next, prev.ctx, stages) } };`;

const PL_PACKAGE_JS = PL_COMMON + String.raw`
// Masuk dari "PioLearn · periksa" (normal) atau dari cabang gagal salah satu staf.
let base, review = '', reviewError = '';
if ($json && $json.engine === 'piolearn' && $json.failed) {
  base = $json;
} else {
  base = $('Lanjut ke pemeriksaan').item.json;
  const reply = replyOf($json);
  if (reply.content) review = reply.content; else reviewError = reply.error;
}
const stages = base.stages || {};
const ref = String(base.ticket_id);
const title = String(base.title || '').slice(0, 120);
const summary = md => String(md || '').replace(/[#*_\x60>|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
// Rantai perintah: PioBot → PioLearn → tiap staf (catatan tugas = arahan PioLearn untuk staf itu) → laporan staf.
const items = [{ agent: 'piobot', action: 'tugas', peer: 'piolearn', title: 'Pengajuan materi kelas · ' + title,
  note: 'Diteruskan ke divisi PioLearn untuk dikerjakan PLScan, PLBuild, dan PLNote.', ref }];
for (const k of stages.arahan ? PL_STAFF : []) {
  if (!stages[k] && base.failed !== k) break;
  items.push({ agent: 'piolearn', action: 'tugas', peer: k, title: PL[k].title + ' · ' + title, note: arahanFor(stages.arahan, PL[k].name) || PL[k].task, ref });
  if (stages[k]) items.push({ agent: k, action: 'laporan', peer: 'piolearn', title: PL[k].title + ' · ' + title, note: summary(stages[k]), ref });
}
if (base.failed) {
  const f = PL[base.failed];
  items.push({ agent: f.agent, action: 'gagal', peer: f.agent === 'piolearn' ? 'piobot' : 'piolearn', title: f.title + ' · ' + title, note: base.error, ref });
  return { json: {
    report: { p_ticket_id: base.ticket_id, p_status: 'failed',
      p_result: { error: base.error, engine: 'piolearn', failed_stage: base.failed, stages },
      p_note: 'PioLearn berhenti di tahap ' + (base.failed === 'arahan' ? 'arahan PioLearn' : f.name) + ': ' + String(base.error).slice(0, 300) },
    activity: { p_items: items }
  } };
}
// Rangkai paket: judul tiap tahap jadi ##, judul di dalamnya diturunkan ke ###, pertanyaan dikumpulkan di akhir.
const questions = [];
function tidy(md) {
  const out = [];
  let inQ = false;
  for (const line of String(md).split('\n')) {
    if (/^\s{0,3}#{1,6}\s/.test(line) || /^\s*\*\*[^*]+\*\*\s*:?\s*$/.test(line)) {
      inQ = /pertanyaan untuk owner/i.test(line);
      if (!inQ) out.push(line.replace(/^(\s{0,3})#{1,2}(?=\s)/, '$1###'));
      continue;
    }
    if (!inQ) { out.push(line); continue; }
    const m = line.match(/^\s*(?:[-*•]|\d+[.)])\s+(.+)$/);
    const q = m && m[1].replace(/\*\*/g, '').trim();
    if (q && !/^tidak ada\b/i.test(q.replace(/[*_\x60]/g, '')) && !questions.includes(q)) questions.push(q.slice(0, 300));
  }
  return out.join('\n').trim();
}
const verdict = /perlu perbaikan/i.test(review) ? 'perlu_perbaikan' : /layak diajukan/i.test(review) ? 'layak' : 'belum_diperiksa';
const parts = ['# Paket kelas PioLearn', '',
  '> PioBot meneruskan pengajuan ke PioLearn. PioLearn memberi arahan, PLScan (asesmen), PLBuild (materi & latihan), dan PLNote (paket kelas) mengerjakan berurutan, lalu PioLearn memeriksa hasilnya.',
  '', '## ' + PL.piolearn.title, '',
  review ? tidy(review) : 'Pemeriksaan otomatis kepala divisi gagal (' + reviewError + '). PioCheck perlu memeriksa paket ini secara manual.'];
for (const k of ['arahan'].concat(PL_STAFF)) parts.push('', '## ' + PL[k].title, '', tidy(stages[k]));
const asked = questions.slice(0, 5);
parts.push('', '## Pertanyaan untuk Owner', '', asked.length ? asked.map(q => '- ' + q).join('\n') : '- Tidak ada.');
items.push({ agent: 'piolearn', action: 'periksa', peer: 'piobot', title: 'Periksa paket kelas · ' + title,
  note: review ? summary(review) : 'Pemeriksaan otomatis gagal: ' + reviewError, ref });
return { json: {
  report: { p_ticket_id: base.ticket_id, p_status: 'awaiting_acc',
    p_result: { content: parts.join('\n'), engine: 'piolearn', model: 'pio-deepseek', generated_at: new Date().toISOString(),
      stages: Object.keys(stages), review_verdict: verdict, questions: asked, needs_answer: asked.length > 0 },
    p_note: 'Paket kelas dari arahan PioLearn, PLScan, PLBuild, PLNote; pemeriksaan PioLearn: ' +
      (verdict === 'layak' ? 'layak diajukan' : verdict === 'perlu_perbaikan' ? 'perlu perbaikan' : 'belum diperiksa') +
      (asked.length ? '; ada ' + asked.length + ' pertanyaan untuk Owner/PioCheck.' : '; menunggu ACC.') },
  activity: { p_items: items }
} };`;

const PROMPT_JS = PL_COMMON + String.raw`
const SKILL = { pgquo: 'piosales-pgquo', psdraft: 'piostudio-psdraft', psmedia: 'piostudio-psmedia', pspost: 'piostudio-pspost' };
// Otak per divisi (keputusan Owner): PioLearn dan PioSales = DeepSeek, PioStudio = otak default Hermes. Cadangan otomatis di config Hermes.
const MODEL = { pgquo: 'pio-deepseek' };
const DIVISI = { pgquo: 'PioSales, divisi penjualan gadget dan sparepart ITPIO' };
const HELP_SYSTEM = 'Kamu PioBot, CS ITPIO. Jawab pertanyaan tiket secara singkat, ramah, dan akurat dalam bahasa Indonesia. Sebut dirimu "aku" (bukan "saya"), sapa penanya "kamu" (bukan "Anda"), jangan pakai tanda pisah panjang (— atau –), dan jangan pernah menyebut Surabaya atau Sidoarjo. Jangan menjanjikan harga, stok, atau jadwal pasti; tandai hal yang perlu dikonfirmasi Owner. Jangan sebut nama model AI. Tulis sebagai teks biasa tanpa Markdown (tanpa **, #, tabel) dan tanpa basa-basi pembuka seperti "Tentu saja".';
return $input.all().map(item => {
  const t = item.json;
  const req = t.request || {};
  const lines = [
    'Tiket ' + t.kind + ' #' + String(t.id).slice(0, 8),
    'Judul: ' + t.title,
    req.brief ? 'Brief: ' + req.brief : '',
    req.channel ? 'Kanal: ' + req.channel : '',
    req.audience ? 'Audiens: ' + req.audience : '',
    req.deadline ? 'Tenggat: ' + req.deadline : '',
    req.month ? 'Bulan target: ' + req.month : '',
    req.pillar ? 'Pilar / jalur: ' + req.pillar : '',
    t.version ? 'Versi draf sekarang: ' + t.version : '',
    req.auto ? 'Mode: AUTOPILOT (tidak ada yang memberi perintah; pilih topik sendiri sesuai skill, lalu tulis bagian "Pertanyaan untuk Owner" bila ada yang ragu).' : '',
    req.mode === 'tren' ? 'Mode: RISET TREN MINGGUAN (ikuti bagian "Mode RISET TREN" di skill; minggu: ' + (req.week || '-') + ').' : ''
  ].filter(Boolean);
  const prev = t.result && t.result.content;
  if (t.revision_note) {
    lines.push('', 'Catatan revisi dari ' + (t.revision_by === 'owner' ? 'Owner' : 'Owner/PioCheck') + ': ' + t.revision_note);
    if (prev) lines.push('', 'Draf sebelumnya:', String(prev).slice(0, 6000));
  }
  if (t.kind === 'plmateri') {
    const ctx = lines.join('\n');
    return { json: { ticket_id: t.id, kind: t.kind, title: t.title, engine: 'piolearn', ctx, stage: 'arahan', stages: {}, failed: '', error: '', body: plBody('arahan', ctx, {}) } };
  }
  const useHermes = Boolean(SKILL[t.kind]);
  const system = useHermes
    ? 'Kamu dipanggil oleh n8n PioAssist (ACC Gate itpio.id)' + (DIVISI[t.kind] ? ' sebagai ' + DIVISI[t.kind] : '') + '. Muat dan ikuti skill ' + SKILL[t.kind] + ' lalu kerjakan tiket di bawah. Jawab hanya dengan hasil draf dalam Markdown.'
    : HELP_SYSTEM;
  const body = useHermes
    ? { model: MODEL[t.kind] || 'hermes-agent', stream: false, messages: [{ role: 'system', content: system }, { role: 'user', content: lines.join('\n') }] }
    : { model: 'gemini/gemini-3.5-flash-lite', stream: false, max_tokens: 900, messages: [{ role: 'system', content: system }, { role: 'user', content: lines.join('\n') }] };
  return { json: { ticket_id: t.id, kind: t.kind, engine: useHermes ? 'hermes' : '9router', body } };
});`;

const REPORT_JS = String.raw`
const t = $('Bangun prompt').item.json;
const r = $json || {};
const choice = r.choices && r.choices[0];
const content = choice && choice.message && choice.message.content;
if (typeof content === 'string' && content.trim()) {
  // Bagian "Pertanyaan untuk Owner" = hal yang membuat agen ragu. PioBot meneruskannya sebagai notifikasi.
  const questions = [];
  let inQ = false;
  for (const line of content.split('\n')) {
    if (/^\s{0,3}#{1,6}\s/.test(line) || /^\s*\*\*[^*]+\*\*\s*:?\s*$/.test(line)) {
      inQ = /pertanyaan untuk owner/i.test(line);
      continue;
    }
    const m = inQ && line.match(/^\s*(?:[-*\u2022]|\d+[.)])\s+(.+)$/);
    if (m && !/^tidak ada\b/i.test(m[1].replace(/[*_\x60]/g, '').trim())) questions.push(m[1].replace(/\*\*/g, '').trim().slice(0, 300));
  }
  return { json: {
    p_ticket_id: t.ticket_id,
    p_status: 'awaiting_acc',
    p_result: { content: content.trim(), engine: t.engine, model: r.model || null, generated_at: new Date().toISOString(),
      questions: questions.slice(0, 5), needs_answer: questions.length > 0 },
    p_note: questions.length
      ? 'Draf dibuat oleh ' + t.engine + '; agen punya ' + questions.length + ' pertanyaan untuk Owner/PioCheck.'
      : 'Draf dibuat oleh ' + t.engine + '; menunggu ACC.'
  } };
}
const err = (r.error && (r.error.message || r.error)) || r.message || 'tidak ada jawaban';
return { json: {
  p_ticket_id: t.ticket_id,
  p_status: 'failed',
  p_result: { error: String(typeof err === 'string' ? err : JSON.stringify(err)).slice(0, 500), engine: t.engine },
  p_note: 'Agen ' + t.engine + ' gagal: ' + String(typeof err === 'string' ? err : JSON.stringify(err)).slice(0, 300)
} };`;

const FINAL_JS = String.raw`
const NEXT = {
  pgquo: 'Quotation disetujui. Sampaikan ke customer lewat PioBot; pengiriman tetap dilakukan manusia.',
  psdraft: 'Draf disetujui. PioBot meneruskan ke PSMedia untuk spesifikasi aset (bila belum, pakai tombol Lanjut ke PSMedia).',
  psmedia: 'Spesifikasi aset disetujui. Siap dikirim ke API media (carousel / video 10 dtk / audio).',
  pspost: 'Rencana posting disetujui. Jadwalkan konten sesuai tabel; tiap konten tetap lewat ACC sebelum tayang.',
  plmateri: 'Paket kelas disetujui. PLNote menyiapkan jadwal, biaya, dan pendaftaran sesuai paket; bagikan materi hanya ke peserta yang berhak.',
  help: 'Jawaban disetujui dan siap dikirim ke penanya.'
};
return $input.all().map(item => {
  const t = item.json;
  const to = Array.isArray(t.recipients) ? t.recipients : [];
  const next = t.kind === 'plmateri' && to.length
    ? 'Versi ' + t.version + ' disahkan. Bagikan hanya ke ' + to.length + ' penerima yang disahkan Owner: ' + to.join(', ')
    : NEXT[t.kind] || 'Selesai.';
  return { json: {
    p_ticket_id: t.id,
    p_status: 'done',
    p_result: { finalized_at: new Date().toISOString(), next_step: next },
    p_note: 'Difinalisasi n8n setelah ACC' + (t.version ? ' (versi ' + t.version + ').' : '.')
  } };
});`;

// Gelembung kantor 3D: siapa yang sedang bekerja di Router Tiket. Masuk dari awal tiap tahap (output IF sebelum
// panggilan Hermes/9Router) dan dari hasil akhir (Susun laporan / Susun paket PioLearn). Tidak pernah menggagalkan tiket.
const KABAR_JS = PL_COMMON + String.raw`
const STAFF = { psdraft: 'psdraft', psmedia: 'psmedia', pspost: 'pspost', pgquo: 'pgquo' };
const judulDari = body => {
  const msgs = (body && body.messages) || [];
  const m = String((msgs[msgs.length - 1] || {}).content || '').match(/^Judul: (.*)$/m);
  return m ? m[1] : '';
};
const items = [];
$input.all().forEach((item, i) => {
  try {
    const j = item.json || {};
    if (j.report && j.activity) {
      const last = (j.activity.p_items || []).slice(-1)[0];
      if (last) items.push(last.action === 'periksa' ? { agent: 'piolearn', action: 'selesai', title: last.title.replace(/^Periksa paket kelas · /, 'Paket kelas · ') } : last);
    } else if (j.p_ticket_id && j.p_status) {
      const t = $('Bangun prompt').itemMatching(i).json;
      const agent = STAFF[t.kind] || 'piobot';
      const title = judulDari(t.body) || ('Tiket ' + t.kind);
      items.push(j.p_status === 'failed' ? { agent, action: 'gagal', title } : { agent, action: 'selesai', title });
    } else if (j.engine === 'piolearn' && PL[j.stage]) {
      items.push({ agent: PL[j.stage].agent, action: 'kerja', title: PL[j.stage].task + ' · ' + String(j.title || '').slice(0, 100) });
    } else if (j.ticket_id && j.body) {
      items.push({ agent: STAFF[j.kind] || 'piobot', action: 'kerja', title: judulDari(j.body) || ('Tiket ' + j.kind) });
    }
  } catch (e) { /* gelembung boleh hilang, tiket jangan */ }
});
return items.length ? [{ json: { items } }] : [];`;

const kabarNodes = [
  { ...code("Kabar kantor 3D", [1540, 0], KABAR_JS), onError: "continueRegularOutput" },
  { ...http("Kabari kantor 3D", [1760, 0], {
    url: OFFICE_SPEECH_URL, cred: "webhook", timeout: 5000,
    headers: [{ name: "Content-Type", value: "application/json" }],
    jsonBody: "={{ JSON.stringify({ items: $json.items }) }}"
  }), onError: "continueRegularOutput" }
];

const router = {
  id: "pbRouterTiket001",
  name: "PioBot · Router Tiket (Fase 1)",
  active: true,
  settings: { executionOrder: "v1", timezone: "Asia/Jakarta", saveDataSuccessExecution: "all", saveDataErrorExecution: "all", errorWorkflow: ERROR_WORKFLOW },
  nodes: [
    webhook("Cron Hermes · tiap menit", [0, 300], "piobot-router", "5f0c9a52-6b1e-4d8e-9a77-3c2f1b0d4e01"),
    http(`Ambil tiket (${DB})`, [220, 300], {
      url: SUPABASE + "piobot_agent_claim", cred: "agent", headers: supaHeaders,
      jsonBody: '={{ JSON.stringify({ p_limit: 3 }) }}'
    }),
    code("Hanya tiket valid", [440, 300], "return $input.all().filter(i => i.json && typeof i.json.id === 'string' && i.json.status);"),
    ifEquals("Sudah di-ACC?", [660, 300], "={{ $json.status }}", "finalizing"),
    code("Susun finalisasi", [880, 160], FINAL_JS),
    code("Bangun prompt", [880, 440], PROMPT_JS),
    ifEquals("Divisi PioLearn?", [1100, 440], "={{ $json.engine }}", "piolearn"),
    ifEquals("Pakai Hermes?", [1320, 440], "={{ $json.engine }}", "hermes"),
    hermes("Hermes · PioStudio", [1540, 360], 300000),
    http("9Router · PioBot CS", [1540, 540], {
      url: "http://9router:20128/v1/chat/completions", cred: "router", timeout: 120000,
      headers: [{ name: "Content-Type", value: "application/json" }],
      jsonBody: "={{ JSON.stringify($json.body) }}"
    }),
    code("Susun laporan", [1760, 440], REPORT_JS, "runOnceForEachItem"),
    http(`Laporkan ke ${DB}`, [2000, 300], {
      url: SUPABASE + "piobot_agent_report", cred: "agent", headers: supaHeaders,
      jsonBody: "={{ JSON.stringify($json) }}"
    }),
    // PioLearn: arahan → PLScan → PLBuild → PLNote → periksa. Tahap gagal langsung ke "Susun paket PioLearn".
    hermes("PioLearn · arahan", [1320, 820], 90000),
    code("Lanjut ke PLScan", [1540, 820], plStep("Bangun prompt"), "runOnceForEachItem"),
    ifEquals("Arahan berhasil?", [1760, 820], "={{ $json.failed ? 'gagal' : 'lancar' }}", "lancar"),
    hermes("PLScan · asesmen", [1980, 760], 150000),
    code("Lanjut ke PLBuild", [2200, 760], plStep("Lanjut ke PLScan"), "runOnceForEachItem"),
    ifEquals("PLScan berhasil?", [2420, 760], "={{ $json.failed ? 'gagal' : 'lancar' }}", "lancar"),
    hermes("PLBuild · materi & latihan", [2640, 700], 300000),
    code("Lanjut ke PLNote", [2860, 700], plStep("Lanjut ke PLBuild"), "runOnceForEachItem"),
    ifEquals("PLBuild berhasil?", [3080, 700], "={{ $json.failed ? 'gagal' : 'lancar' }}", "lancar"),
    hermes("PLNote · paket kelas", [3300, 640], 150000),
    code("Lanjut ke pemeriksaan", [3520, 640], plStep("Lanjut ke PLNote"), "runOnceForEachItem"),
    ifEquals("PLNote berhasil?", [3740, 640], "={{ $json.failed ? 'gagal' : 'lancar' }}", "lancar"),
    hermes("PioLearn · periksa", [3960, 580], 90000),
    code("Susun paket PioLearn", [4180, 820], PL_PACKAGE_JS, "runOnceForEachItem"),
    http(`Laporkan PioLearn (${DB})`, [4420, 740], {
      url: SUPABASE + "piobot_agent_report", cred: "agent", headers: supaHeaders,
      jsonBody: "={{ JSON.stringify($json.report) }}"
    }),
    http(`Catat kegiatan PioLearn (${DB})`, [4420, 920], {
      url: SUPABASE + "piobot_agent_activity_log", cred: "agent", headers: supaHeaders,
      jsonBody: "={{ JSON.stringify($json.activity) }}"
    }),
    ...kabarNodes
  ],
  connections: {
    "Cron Hermes · tiap menit": link(`Ambil tiket (${DB})`),
    [`Ambil tiket (${DB})`]: link("Hanya tiket valid"),
    "Hanya tiket valid": link("Sudah di-ACC?"),
    "Sudah di-ACC?": link("Susun finalisasi", "Bangun prompt"),
    "Susun finalisasi": link(`Laporkan ke ${DB}`),
    "Bangun prompt": link("Divisi PioLearn?"),
    "Divisi PioLearn?": link(["PioLearn · arahan", "Kabar kantor 3D"], "Pakai Hermes?"),
    "PioLearn · arahan": link("Lanjut ke PLScan"),
    "Lanjut ke PLScan": link("Arahan berhasil?"),
    "Arahan berhasil?": link(["PLScan · asesmen", "Kabar kantor 3D"], "Susun paket PioLearn"),
    "PLScan · asesmen": link("Lanjut ke PLBuild"),
    "Lanjut ke PLBuild": link("PLScan berhasil?"),
    "PLScan berhasil?": link(["PLBuild · materi & latihan", "Kabar kantor 3D"], "Susun paket PioLearn"),
    "PLBuild · materi & latihan": link("Lanjut ke PLNote"),
    "Lanjut ke PLNote": link("PLBuild berhasil?"),
    "PLBuild berhasil?": link(["PLNote · paket kelas", "Kabar kantor 3D"], "Susun paket PioLearn"),
    "PLNote · paket kelas": link("Lanjut ke pemeriksaan"),
    "Lanjut ke pemeriksaan": link("PLNote berhasil?"),
    "PLNote berhasil?": link(["PioLearn · periksa", "Kabar kantor 3D"], "Susun paket PioLearn"),
    "PioLearn · periksa": link("Susun paket PioLearn"),
    "Susun paket PioLearn": link([`Laporkan PioLearn (${DB})`, `Catat kegiatan PioLearn (${DB})`, "Kabar kantor 3D"]),
    "Pakai Hermes?": link(["Hermes · PioStudio", "Kabar kantor 3D"], ["9Router · PioBot CS", "Kabar kantor 3D"]),
    "Hermes · PioStudio": link("Susun laporan"),
    "9Router · PioBot CS": link("Susun laporan"),
    "Susun laporan": link([`Laporkan ke ${DB}`, "Kabar kantor 3D"]),
    "Kabar kantor 3D": link("Kabari kantor 3D")
  },
  pinData: {}
};

// ---------------------------------------------------------------- PSPost cron tgl 28
const PSPOST_JS = String.raw`
const now = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Jakarta' }));
const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
const month = next.toLocaleDateString('id-ID', { month: 'long', year: 'numeric' });
return [{ json: {
  p_kind: 'pspost',
  p_title: 'Rencana posting ' + month,
  p_request: {
    month,
    channel: 'TikTok + YouTube Shorts',
    brief: 'Susun rencana posting PioStudio untuk ' + month + ': cek algoritma terbaru, maksimal 3 konten per minggu, sertakan kebutuhan produksi.'
  }
} }];`;

const pspost = {
  id: "pbPSPostCron0001",
  name: "PioStudio · PSPost Cron Tgl 28",
  active: true,
  settings: { executionOrder: "v1", timezone: "Asia/Jakarta", saveDataSuccessExecution: "all", saveDataErrorExecution: "all", errorWorkflow: ERROR_WORKFLOW },
  nodes: [
    webhook("Cron Hermes · tgl 28 09.00", [0, 300], "piostudio-pspost", "8a3d2e61-0c4f-4b9a-b1d5-7e6f2a9c3b02"),
    code("Siapkan tiket bulan depan", [240, 300], PSPOST_JS),
    http(`Buat tiket PSPost (${DB})`, [480, 300], {
      url: SUPABASE + "piobot_agent_create", cred: "agent", headers: supaHeaders,
      jsonBody: "={{ JSON.stringify($json) }}"
    })
  ],
  connections: {
    "Cron Hermes · tgl 28 09.00": link("Siapkan tiket bulan depan"),
    "Siapkan tiket bulan depan": link(`Buat tiket PSPost (${DB})`)
  },
  pinData: {}
};

// ---------------------------------------------------------------- PioStudio riset tren mingguan
// Dipicu cron Hermes tiap Senin 07.00 WIB. Membuka tiket PSDraft mode "tren": PSDraft meriset tren TikTok / YouTube
// Shorts lewat Apify, memetakan ke pilar ITPIO, lalu mengajukan 1 ide terbaik ke ACC (setelah ACC → PSMedia otomatis).
const TREN_JS = String.raw`
const now = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Jakarta' }));
const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
const week = monday.toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' });
return [{ json: {
  p_kind: 'psdraft',
  p_title: 'Riset tren mingguan PioStudio · ' + week,
  p_request: {
    mode: 'tren', week,
    pillar: 'Riset tren mingguan',
    channel: 'TikTok + YouTube Shorts',
    audience: 'UMKM, profesional, pelajar, dan pemula AI',
    brief: 'Riset tren konten TikTok dan YouTube Shorts di Indonesia minggu ini (format, audio, topik teknologi, gadget, dan AI) lewat Apify, petakan ke pilar ITPIO, lalu ajukan 1 ide konten terbaik yang menunggangi tren itu.'
  }
} }];`;

const tren = {
  id: "pbPSTrenMinggu01",
  name: "PioStudio · Riset Tren Mingguan",
  active: true,
  settings: { executionOrder: "v1", timezone: "Asia/Jakarta", saveDataSuccessExecution: "all", saveDataErrorExecution: "all", errorWorkflow: ERROR_WORKFLOW },
  nodes: [
    webhook("Cron Hermes · Senin 07.00", [0, 300], "piostudio-tren", "e6b8d3a1-4f27-4c90-b5e3-2a9d7c1f8b05"),
    code("Siapkan tiket riset tren", [240, 300], TREN_JS),
    http(`Buat tiket tren (${DB})`, [480, 300], {
      url: SUPABASE + "piobot_agent_create", cred: "agent", headers: supaHeaders,
      jsonBody: "={{ JSON.stringify($json) }}"
    })
  ],
  connections: {
    "Cron Hermes · Senin 07.00": link("Siapkan tiket riset tren"),
    "Siapkan tiket riset tren": link(`Buat tiket tren (${DB})`)
  },
  pinData: {}
};

// ---------------------------------------------------------------- Autopilot PioStudio + PioLearn
// Dipicu cron Hermes tiap hari 08.00 WIB. Senin/Rabu/Jumat: PioStudio (PSDraft), Selasa/Kamis: PioLearn (materi kelas).
// RPC piobot_agent_autopilot menolak diam-diam (0 baris) bila sudah ada 2 tiket otomatis jenis itu yang belum selesai.
const AUTOPILOT_JS = String.raw`
const now = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Jakarta' }));
const day = now.getDay(); // 0 Minggu
const tanggal = now.toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const week = Math.floor((Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - Date.UTC(2026, 0, 5)) / (7 * 86400000));
const STUDIO = ['Pilih perangkat dengan tepat', 'Perangkat tetap berfungsi', 'AI yang bisa langsung dipakai', 'Digitalisasi usaha'];
const LEARN = ['Kelas AI untuk pemula', 'AI untuk UMKM dan jualan online', 'AI untuk kerja kantoran', 'Komputer dasar dan produktivitas'];
const forced = String(($json.body && $json.body.kind) || '');
const out = [];
if (forced === 'psdraft' || (!forced && [1, 3, 5].includes(day))) {
  const pillar = STUDIO[(week * 3 + [1, 3, 5].indexOf(day) + 4) % STUDIO.length];
  out.push({ json: { p_kind: 'psdraft', p_title: 'Autopilot PioStudio · ' + tanggal, p_request: {
    pillar, channel: 'TikTok + YouTube Shorts', audience: 'UMKM, profesional, pelajar, dan pemula AI',
    brief: 'Tugas rutin tanpa perintah. Pilih 1 topik konten dari pilar "' + pillar + '" yang belum dipakai 30 hari terakhir, lalu susun draf sesuai skill.'
  } } });
}
if (forced === 'plmateri' || (!forced && [2, 4].includes(day))) {
  const pillar = LEARN[(week * 2 + [2, 4].indexOf(day) + 4) % LEARN.length];
  out.push({ json: { p_kind: 'plmateri', p_title: 'Autopilot PioLearn · ' + tanggal, p_request: {
    pillar, audience: 'Peserta kelas ITPIO tingkat pemula sampai menengah',
    brief: 'Tugas rutin tanpa perintah. Siapkan 1 paket kelas dari jalur "' + pillar + '" yang belum dibuat 30 hari terakhir: PioLearn memilih modul dan memberi arahan, PLScan membuat asesmen, PLBuild menyusun materi dan latihan, PLNote melengkapi paket kelas.'
  } } });
}
return out;`;

const autopilot = {
  id: "pbAutopilot00001",
  name: "PioBot · Autopilot PioStudio + PioLearn",
  active: true,
  settings: { executionOrder: "v1", timezone: "Asia/Jakarta", saveDataSuccessExecution: "all", saveDataErrorExecution: "all", errorWorkflow: ERROR_WORKFLOW },
  nodes: [
    webhook("Cron Hermes · tiap hari 08.00", [0, 300], "pio-autopilot", "c41e7b90-2d5a-4f63-8e1c-9b7a0d3f5e03"),
    code("Pilih tugas hari ini", [240, 300], AUTOPILOT_JS),
    http(`Buat tiket otomatis (${DB})`, [480, 300], {
      url: SUPABASE + "piobot_agent_autopilot", cred: "agent", headers: supaHeaders,
      jsonBody: "={{ JSON.stringify($json) }}"
    })
  ],
  connections: {
    "Cron Hermes · tiap hari 08.00": link("Pilih tugas hari ini"),
    "Pilih tugas hari ini": link(`Buat tiket otomatis (${DB})`)
  },
  pinData: {}
};

// ---------------------------------------------------------------- Hasil kantor 3D → tiket ACC Gate
// Dipanggil docker/hermes-scripts/acc_ajukan.py. Isian diperiksa lagi oleh RPC piobot_agent_submit.
const AJUKAN_JS = String.raw`
const b = ($json.body && typeof $json.body === 'object') ? $json.body : {};
const kind = String(b.kind || '');
const title = String(b.title || '').trim().slice(0, 200);
const content = String(b.content || '').trim().slice(0, 40000);
if (!['pgquo', 'psdraft', 'psmedia', 'pspost', 'plmateri'].includes(kind) || !title || !content) throw new Error('isian pengajuan tidak lengkap');
// Jalur blueprint: staf -> kepala divisi (memeriksa) -> PioBot -> ACC. Kepala dan catatan periksa wajib.
const HEAD = { pgquo: 'piosales', plmateri: 'piolearn', psdraft: 'piostudio', psmedia: 'piostudio', pspost: 'piostudio' };
const kepala = String(b.kepala || '').toLowerCase();
const diperiksa = String(b.diperiksa || '').trim().slice(0, 2000);
if (kepala !== HEAD[kind]) throw new Error('pengajuan ' + kind + ' harus lewat kepala divisi ' + HEAD[kind]);
if (diperiksa.length < 10) throw new Error('catatan pemeriksaan kepala divisi wajib diisi');
const staf = String(b.staf || '').toLowerCase().split(/[\s,]+/).filter(s => /^[a-z]{4,10}$/.test(s)).slice(0, 3);
return { json: { p_kind: kind, p_title: title, p_content: content, p_request: { brief: String(b.brief || '').slice(0, 4000), kepala, diperiksa, staf } } };`;

const ajukanHook = webhook("Kantor 3D · ajukan ACC", [0, 300], "pio-ajukan", "7b2f4c18-93ad-4e07-a1c5-5d8e6f0b2a04");
ajukanHook.parameters.responseMode = "lastNode";
const ajukan = {
  id: "pbAccSubmit00001",
  name: "PioBot · Ajukan Hasil Kantor ke ACC Gate",
  active: true,
  settings: { executionOrder: "v1", timezone: "Asia/Jakarta", saveDataSuccessExecution: "all", saveDataErrorExecution: "all", errorWorkflow: ERROR_WORKFLOW },
  nodes: [
    ajukanHook,
    code("Periksa isian", [240, 300], AJUKAN_JS, "runOnceForEachItem"),
    http(`Buat tiket menunggu ACC (${DB})`, [480, 300], {
      url: SUPABASE + "piobot_agent_submit", cred: "agent", headers: supaHeaders,
      jsonBody: "={{ JSON.stringify($json) }}"
    })
  ],
  connections: {
    "Kantor 3D · ajukan ACC": link("Periksa isian"),
    "Periksa isian": link(`Buat tiket menunggu ACC (${DB})`)
  },
  pinData: {}
};

// ---------------------------------------------------------------- Kegiatan agen kantor 3D
// Dipanggil adapter Hermes3D (team.patch) tiap ada tugas, laporan, pemeriksaan, final, izin, teguran.
// Isian diperiksa lagi oleh RPC piobot_agent_activity_log (supabase/piobot_kegiatan_agen.sql).
const KEGIATAN_JS = String.raw`
const b = ($json.body && typeof $json.body === 'object') ? $json.body : {};
const items = (Array.isArray(b.items) ? b.items : []).slice(0, 50).map(i => ({
  agent: String(i && i.agent || '').slice(0, 20), action: String(i && i.action || '').slice(0, 20),
  peer: String(i && i.peer || '').slice(0, 40), title: String(i && i.title || '').slice(0, 200),
  note: String(i && i.note || '').slice(0, 2000), ref: String(i && i.ref || '').slice(0, 80)
}));
if (!items.length) throw new Error('tidak ada kegiatan');
return { json: { p_items: items } };`;

const kegiatanHook = webhook("Kantor 3D · catat kegiatan", [0, 300], "pio-kegiatan", "3c9a1e57-b0d4-4f86-9a2e-7d1b6c4f8e21");
const kegiatan = {
  id: "pbKegiatan000001",
  name: "PioBot · Catat Kegiatan Agen Kantor 3D",
  active: true,
  settings: { executionOrder: "v1", timezone: "Asia/Jakarta", saveDataSuccessExecution: "none", saveDataErrorExecution: "all", errorWorkflow: ERROR_WORKFLOW },
  nodes: [
    kegiatanHook,
    code("Periksa kegiatan", [240, 300], KEGIATAN_JS, "runOnceForEachItem"),
    http(`Simpan kegiatan (${DB})`, [480, 300], {
      url: SUPABASE + "piobot_agent_activity_log", cred: "agent", headers: supaHeaders,
      jsonBody: "={{ JSON.stringify($json) }}"
    })
  ],
  connections: {
    "Kantor 3D · catat kegiatan": link("Periksa kegiatan"),
    "Periksa kegiatan": link(`Simpan kegiatan (${DB})`)
  },
  pinData: {}
};

// ---------------------------------------------------------------- Alert error (tiket migrasi 12)
// Workflow error bersama: setiap workflow di atas menunjuk ke sini lewat settings.errorWorkflow. Alert disimpan lewat
// RPC piobot_agent_alert (supabase/piobot_alerts.sql); cron pengingat mengirimnya sekali ke HP Owner.
// Kunci dedupe = workflow + jam: workflow yang gagal tiap menit menghasilkan satu alert per jam.
// Pesan error dibersihkan dari kunci, token, email, dan nomor telepon sebelum disimpan.
const ALERT_JS = String.raw`
const e = $json.execution || {};
const w = $json.workflow || {};
const clean = (v, max) => String(v == null ? '' : v)
  .replace(/(bearer|basic)\s+[^\s"']+/gi, '$1 [disembunyikan]')
  .replace(/\b(api[_-]?key|apikey|token|secret|password|sandi|authorization|key)\b\s*[=:]\s*[^\s,;&"']+/gi, '$1=[disembunyikan]')
  .replace(/\beyJ[\w-]+\.[\w-]+(\.[\w-]+)?/g, '[token]')
  .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email]')
  .replace(/\b[A-Za-z0-9+/_-]{32,}={0,2}/g, '[rahasia]')
  .replace(/(\+?\d[\d\s().-]{8,}\d)/g, '[nomor]')
  .replace(/\?[^\s]*/g, '?…')
  .replace(/\s+/g, ' ').trim().slice(0, max);
const name = clean(w.name || w.id || 'workflow', 80);
const node = clean(e.lastNodeExecuted || (e.error && e.error.node && e.error.node.name) || '?', 80);
const message = clean(e.error && (e.error.message || e.error.description) || 'tanpa pesan error', 300);
const hour = new Date().toISOString().slice(0, 13);
return { json: { p_source: 'n8n', p_title: 'n8n · ' + name + ' gagal', p_detail: 'Node: ' + node + '. ' + message, p_key: 'n8n:' + (w.id || name) + ':' + hour } };`;

const errorAlert = {
  id: ERROR_WORKFLOW,
  name: "PioBot · Alert Workflow Gagal",
  active: false,
  settings: { executionOrder: "v1", timezone: "Asia/Jakarta", saveDataSuccessExecution: "none", saveDataErrorExecution: "all" },
  nodes: [
    { id: "workflow-gagal", name: "Workflow gagal", position: [0, 300], type: "n8n-nodes-base.errorTrigger", typeVersion: 1, parameters: {} },
    code("Susun alert", [240, 300], ALERT_JS, "runOnceForEachItem"),
    http(`Simpan alert (${DB})`, [480, 300], {
      url: SUPABASE + "piobot_agent_alert", cred: "agent", headers: supaHeaders,
      jsonBody: "={{ JSON.stringify($json) }}"
    })
  ],
  connections: {
    "Workflow gagal": link("Susun alert"),
    "Susun alert": link(`Simpan alert (${DB})`)
  },
  pinData: {}
};

const outArg = process.argv.indexOf("--out");
const out = outArg > 1 && process.argv[outArg + 1] ? path.resolve(process.argv[outArg + 1]) : path.join(__dirname, "workflows");
fs.mkdirSync(out, { recursive: true });
for (const wf of [router, pspost, tren, autopilot, ajukan, kegiatan, errorAlert]) {
  const file = path.join(out, wf.id + ".json");
  fs.writeFileSync(file, JSON.stringify(wf, null, 2) + "\n");
  console.log("wrote", path.relative(process.cwd(), file));
}
