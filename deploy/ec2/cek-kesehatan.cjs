#!/usr/bin/env node
// Cek kesehatan PioBot untuk satu host (titik uji 3). Jalankan dari LAPTOP, bukan dari server,
// supaya pemeriksaan port benar-benar dari luar:
//
//   node deploy/ec2/cek-kesehatan.cjs https://uji.itpio.id
//   node deploy/ec2/cek-kesehatan.cjs https://pioassist.itpio.id --probe-host <IP server>
//
// Opsi:
//   --probe-host H   alamat yang dicek port internalnya (default: host dari URL). Isi IP server bila
//                    DNS lewat proxy Cloudflare, karena IP proxy tidak mewakili server.
//   --ports a,b,c    port yang WAJIB tertutup (default: n8n 5678, 9Router 20128, web 8765, Hermes 8642/9119)
//   --insecure       terima sertifikat tidak sah (hanya untuk uji di laptop dengan TLS internal Caddy)
//   --timeout ms     batas waktu tiap permintaan/koneksi (default 8000)
// Kode keluar 0 = semua lulus, 1 = ada yang gagal, 2 = pemakaian salah.
const fs = require("node:fs");
const http = require("node:http");
const https = require("node:https");
const net = require("node:net");
const path = require("node:path");

const DEFAULT_PORTS = { 5678: "n8n", 20128: "9Router", 8765: "web PioBot", 8642: "API Hermes", 9119: "dashboard Hermes" };
// Alamat milik n8n/9Router. Lewat Caddy harus dijawab web (404), bukan oleh layanan internal.
const INTERNAL_PATHS = { "/healthz": "n8n", "/rest/settings": "n8n", "/webhook/piobot-router": "n8n", "/v1/models": "9Router" };

function parseArgs(argv) {
  const opts = { ports: null, probeHost: null, insecure: false, timeout: 8000 };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--insecure") opts.insecure = true;
    else if (arg === "--probe-host") opts.probeHost = argv[++i];
    else if (arg === "--ports") opts.ports = String(argv[++i] || "").split(",").map(Number).filter(Boolean);
    else if (arg === "--timeout") opts.timeout = Number(argv[++i]) || opts.timeout;
    else rest.push(arg);
  }
  if (rest.length !== 1) return null;
  try { opts.base = new URL(rest[0].includes("://") ? rest[0] : "https://" + rest[0]); } catch { return null; }
  return opts;
}

function securityHeaders() {
  const vercel = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "vercel.json"), "utf8"));
  const rule = (vercel.headers || []).find(entry => entry.source === "/(.*)");
  return rule ? rule.headers : [];
}

function request(opts, pathname) {
  const url = new URL(pathname, opts.base);
  const client = url.protocol === "https:" ? https : http;
  return new Promise(resolve => {
    const req = client.request(url, { method: "GET", timeout: opts.timeout, rejectUnauthorized: !opts.insecure }, res => {
      const chunks = [];
      res.on("data", chunk => { if (chunks.length < 64) chunks.push(chunk); });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("timeout", () => req.destroy(new Error("waktu habis")));
    req.on("error", err => resolve({ status: 0, headers: {}, text: "", error: err.message }));
    req.end();
  });
}

function portOpen(host, port, timeout) {
  return new Promise(resolve => {
    const socket = net.connect({ host, port });
    const done = open => { socket.destroy(); resolve(open); };
    socket.setTimeout(Math.min(timeout, 4000), () => done(false));
    socket.on("connect", () => done(true));
    socket.on("error", () => done(false));
  });
}

const describe = response => response.status ? `HTTP ${response.status}` : `tidak terhubung (${response.error})`;

async function runChecks(opts) {
  const results = [];
  const add = (ok, name, detail) => results.push({ ok, name, detail });

  const home = await request(opts, "/");
  add(home.status === 200, "Halaman utama 200", describe(home));
  for (const { key, value } of securityHeaders()) {
    const actual = home.headers[key.toLowerCase()];
    add(actual === value, `Header keamanan ${key}`, actual === undefined ? "tidak ada" : actual);
  }
  const blueprint = await request(opts, "/blueprint");
  add(blueprint.status === 200, "/blueprint 200", describe(blueprint));
  const health = await request(opts, "/api/health");
  let healthOk = false;
  try { healthOk = health.status === 200 && JSON.parse(health.text).ok === true; } catch {}
  add(healthOk, "Endpoint kesehatan /api/health menjawab", describe(health));
  const callback = await request(opts, "/api/auth/callback/google");
  add(callback.status !== 0 && callback.status !== 404, "Callback Google tidak 404", describe(callback));

  for (const [pathname, service] of Object.entries(INTERNAL_PATHS)) {
    const response = await request(opts, pathname);
    add(response.status === 404, `${pathname} tidak diteruskan ke ${service}`, describe(response));
  }

  const probeHost = opts.probeHost || opts.base.hostname;
  const ports = opts.ports || Object.keys(DEFAULT_PORTS).map(Number);
  for (const port of ports) {
    const open = await portOpen(probeHost, port, opts.timeout);
    add(!open, `Port ${port} (${DEFAULT_PORTS[port] || "internal"}) tertutup dari luar`, open ? `TERBUKA di ${probeHost}` : `tertutup di ${probeHost}`);
  }
  return results;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts) {
    console.error("Pakai: node deploy/ec2/cek-kesehatan.cjs <https://host> [--probe-host IP] [--ports 5678,20128] [--insecure]");
    process.exit(2);
  }
  console.log(`Cek kesehatan ${opts.base.origin}`);
  const results = await runChecks(opts);
  for (const { ok, name, detail } of results) console.log(`${ok ? "OK   " : "GAGAL"} ${name}: ${detail}`);
  const failed = results.filter(result => !result.ok).length;
  console.log(failed ? `${failed} pemeriksaan GAGAL.` : `SEMUA LULUS (${results.length} pemeriksaan).`);
  process.exit(failed ? 1 : 0);
}

main();
