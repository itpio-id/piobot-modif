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
const DB = REST_APIKEY ? "Supabase" : "DB lokal";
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

const link = (...targets) => ({ main: targets.map(t => (t ? [].concat(t).map(node => ({ node, type: "main", index: 0 })) : [])) });

// ---------------------------------------------------------------- Router tiket
const PROMPT_JS = String.raw`
const SKILL = { pgquo: 'piosales-pgquo', psdraft: 'piostudio-psdraft', psmedia: 'piostudio-psmedia', pspost: 'piostudio-pspost', plmateri: 'piolearn-materi' };
// Otak per divisi (keputusan Owner): PioLearn dan PioSales = DeepSeek, PioStudio = otak default Hermes. Cadangan otomatis di config Hermes.
const MODEL = { plmateri: 'pio-deepseek', pgquo: 'pio-deepseek' };
const DIVISI = { plmateri: 'PioLearn, divisi materi kelas ITPIO', pgquo: 'PioSales, divisi penjualan gadget dan sparepart ITPIO' };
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
    req.auto ? 'Mode: AUTOPILOT (tidak ada yang memberi perintah; pilih topik sendiri sesuai skill, lalu tulis bagian "Pertanyaan untuk Owner" bila ada yang ragu).' : ''
  ].filter(Boolean);
  const prev = t.result && t.result.content;
  if (t.revision_note) {
    lines.push('', 'Catatan revisi dari ' + (t.revision_by === 'owner' ? 'Owner' : 'Owner/PioCheck') + ': ' + t.revision_note);
    if (prev) lines.push('', 'Draf sebelumnya:', String(prev).slice(0, 6000));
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
  plmateri: 'Materi kelas disetujui. PLNote melengkapi paket kelas (jadwal, biaya, peserta); bagikan hanya ke peserta yang berhak.',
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

const router = {
  id: "pbRouterTiket001",
  name: "PioBot · Router Tiket (Fase 1)",
  active: true,
  settings: { executionOrder: "v1", timezone: "Asia/Jakarta", saveDataSuccessExecution: "all", saveDataErrorExecution: "all" },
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
    ifEquals("Pakai Hermes?", [1100, 440], "={{ $json.engine }}", "hermes"),
    http("Hermes · PioStudio", [1320, 360], {
      url: "http://hermes-agent:8642/v1/chat/completions", cred: "hermes", timeout: 300000,
      headers: [{ name: "Content-Type", value: "application/json" }],
      jsonBody: "={{ JSON.stringify($json.body) }}"
    }),
    http("9Router · PioBot CS", [1320, 540], {
      url: "http://9router:20128/v1/chat/completions", cred: "router", timeout: 120000,
      headers: [{ name: "Content-Type", value: "application/json" }],
      jsonBody: "={{ JSON.stringify($json.body) }}"
    }),
    code("Susun laporan", [1540, 440], REPORT_JS, "runOnceForEachItem"),
    http(`Laporkan ke ${DB}`, [1780, 300], {
      url: SUPABASE + "piobot_agent_report", cred: "agent", headers: supaHeaders,
      jsonBody: "={{ JSON.stringify($json) }}"
    })
  ],
  connections: {
    "Cron Hermes · tiap menit": link(`Ambil tiket (${DB})`),
    [`Ambil tiket (${DB})`]: link("Hanya tiket valid"),
    "Hanya tiket valid": link("Sudah di-ACC?"),
    "Sudah di-ACC?": link("Susun finalisasi", "Bangun prompt"),
    "Susun finalisasi": link(`Laporkan ke ${DB}`),
    "Bangun prompt": link("Pakai Hermes?"),
    "Pakai Hermes?": link("Hermes · PioStudio", "9Router · PioBot CS"),
    "Hermes · PioStudio": link("Susun laporan"),
    "9Router · PioBot CS": link("Susun laporan"),
    "Susun laporan": link(`Laporkan ke ${DB}`)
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
  settings: { executionOrder: "v1", timezone: "Asia/Jakarta", saveDataSuccessExecution: "all", saveDataErrorExecution: "all" },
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
    brief: 'Tugas rutin tanpa perintah. Susun 1 modul materi kelas dari jalur "' + pillar + '" yang belum dibuat 30 hari terakhir, lengkap dengan latihan, sesuai skill.'
  } } });
}
return out;`;

const autopilot = {
  id: "pbAutopilot00001",
  name: "PioBot · Autopilot PioStudio + PioLearn",
  active: true,
  settings: { executionOrder: "v1", timezone: "Asia/Jakarta", saveDataSuccessExecution: "all", saveDataErrorExecution: "all" },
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
  settings: { executionOrder: "v1", timezone: "Asia/Jakarta", saveDataSuccessExecution: "all", saveDataErrorExecution: "all" },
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
  settings: { executionOrder: "v1", timezone: "Asia/Jakarta", saveDataSuccessExecution: "none", saveDataErrorExecution: "all" },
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

const outArg = process.argv.indexOf("--out");
const out = outArg > 1 && process.argv[outArg + 1] ? path.resolve(process.argv[outArg + 1]) : path.join(__dirname, "workflows");
fs.mkdirSync(out, { recursive: true });
for (const wf of [router, pspost, autopilot, ajukan, kegiatan]) {
  const file = path.join(out, wf.id + ".json");
  fs.writeFileSync(file, JSON.stringify(wf, null, 2) + "\n");
  console.log("wrote", path.relative(process.cwd(), file));
}
