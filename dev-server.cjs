const fs = require("fs");
const http = require("http");
const path = require("path");
const { isProduction, publicUrl } = require("./api/_lib/public-url");
const alerts = require("./api/_lib/alerts");

const ROOT = __dirname;
const PORT = Number(process.env.PORT) || 8765;
const MAX_BODY_BYTES = 3 * 1024 * 1024;
const MIME_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".mp4": "video/mp4",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2"
};

function loadLocalEnv() {
  const envPath = path.join(ROOT, ".env.local");
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || Object.prototype.hasOwnProperty.call(process.env, match[1])) continue;
    let value = match[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    process.env[match[1]] = value;
  }
}

function sendJson(res, statusCode, body) {
  if (res.writableEnded) return;
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

async function readBody(req, res) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) {
      sendJson(res, 413, { error: "Request terlalu besar." });
      return undefined;
    }
    chunks.push(chunk);
  }
  if (!total) return undefined;
  const raw = Buffer.concat(chunks).toString("utf8");
  if ((req.headers["content-type"] || "").includes("application/json")) {
    try { return JSON.parse(raw); }
    catch { sendJson(res, 400, { error: "Format JSON tidak valid." }); return undefined; }
  }
  return raw;
}

// Aturan alamat dan header dibaca dari vercel.json supaya server ini berperilaku sama dengan Vercel.
const VERCEL_CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, "vercel.json"), "utf8"));

// Pola sumber gaya Vercel: "/acc", "/api/:group(auth|google)/:action", "/(.*)".
function compileSource(source) {
  let pattern = "";
  for (let i = 0; i < source.length;) {
    const param = /^:([A-Za-z_][A-Za-z0-9_]*)/.exec(source.slice(i));
    if (param) {
      i += param[0].length;
      let group = "[^/]+";
      if (source[i] === "(") ({ group, end: i } = readGroup(source, i));
      pattern += `(?<${param[1]}>${group})`;
    } else if (source[i] === "(") {
      const { group, end } = readGroup(source, i);
      pattern += `(?:${group})`;
      i = end;
    } else {
      pattern += source[i].replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
      i += 1;
    }
  }
  return new RegExp(`^${pattern}$`);
}

function readGroup(source, start) {
  let depth = 0;
  for (let i = start; i < source.length; i += 1) {
    if (source[i] === "(") depth += 1;
    else if (source[i] === ")" && --depth === 0) return { group: source.slice(start + 1, i), end: i + 1 };
  }
  throw new Error(`Pola vercel.json tidak valid: ${source}`);
}

const HEADER_RULES = (VERCEL_CONFIG.headers || []).map(rule => ({ match: compileSource(rule.source), headers: rule.headers }));
const REWRITE_RULES = (VERCEL_CONFIG.rewrites || []).map(rule => ({ match: compileSource(rule.source), destination: rule.destination }));

// Kembalikan URL tujuan rewrite (query asli tetap dibawa), atau URL asli bila tidak ada aturan yang cocok.
function applyRewrites(url) {
  for (const rule of REWRITE_RULES) {
    const found = rule.match.exec(url.pathname);
    if (!found) continue;
    const groups = found.groups || {};
    const destination = new URL(rule.destination.replace(/:(\w+)/g, (all, name) => name in groups ? groups[name] : all), url.origin);
    for (const [key, value] of url.searchParams) if (!destination.searchParams.has(key)) destination.searchParams.append(key, value);
    return destination;
  }
  return url;
}

function applyHeaderRules(pathname, res) {
  for (const rule of HEADER_RULES) {
    if (!rule.match.test(pathname)) continue;
    for (const { key, value } of rule.headers) res.setHeader(key, value);
  }
}

function apiFileFor(pathname) {
  const route = pathname.replace(/^\/api\/?/, "");
  if (!route || route.split("/").some(part => !part || part.startsWith("_") || part === "." || part === "..")) return null;
  const file = path.resolve(ROOT, "api", route + ".js");
  if (!file.startsWith(path.resolve(ROOT, "api") + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return null;
  return file;
}

// Hanya file aplikasi yang boleh dibuka publik. Semua file lain di repo (catatan, SQL, skrip, node_modules) dijawab 404.
const PUBLIC_FILES = new Set(["index.html", "demo.html", "acc.html", "bantuan.html", "unduh.html", "manifest.webmanifest", "service-worker.js"]);
const PUBLIC_DIRS = ["assets", "icons", "piosales"];

function isPublicStatic(relativePath) {
  const parts = relativePath.split(path.sep);
  if (parts.length === 1) return PUBLIC_FILES.has(parts[0]);
  return PUBLIC_DIRS.includes(parts[0]);
}

function serveStatic(pathname, req, res) {
  let decoded;
  try { decoded = decodeURIComponent(pathname); }
  catch { sendJson(res, 400, { error: "Path tidak valid." }); return; }
  if (decoded.split(/[\\/]/).some(part => part.startsWith(".") && part !== "." && part !== "..")) {
    sendJson(res, 404, { error: "Tidak ditemukan." });
    return;
  }
  const route = decoded.replace(/\/+$/, "") || "/";
  const relative = route === "/" || route === "/blueprint" || route === "/masuk" ? "index.html"
    : route === "/bantuan" ? "bantuan.html" : route.replace(/^[/\\]+/, "");
  let file = path.resolve(ROOT, relative);
  if (!file.startsWith(ROOT + path.sep)) { sendJson(res, 404, { error: "Tidak ditemukan." }); return; }
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
  const relativeFile = path.relative(ROOT, file);
  if (!isPublicStatic(relativeFile)) { sendJson(res, 404, { error: "Tidak ditemukan." }); return; }
  if (!fs.existsSync(file) || !fs.statSync(file).isFile() || relativeFile.split(path.sep).some(part => part.startsWith("."))) {
    sendJson(res, 404, { error: "Tidak ditemukan." });
    return;
  }
  res.statusCode = 200;
  res.setHeader("Content-Type", MIME_TYPES[path.extname(file).toLowerCase()] || "application/octet-stream");
  res.setHeader("Cache-Control", "no-store");
  if (path.extname(file).toLowerCase() === ".mp4") {
    const size = fs.statSync(file).size;
    res.setHeader("Accept-Ranges", "bytes");
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
    if (range && (range[1] || range[2])) {
      const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(size - 1, Number(range[2])) : size - 1;
      if (start >= size || start > end) {
        res.writeHead(416, { "Content-Range": `bytes */${size}` });
        res.end();
        return;
      }
      res.writeHead(206, { "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": end - start + 1 });
      if (req.method === "HEAD") res.end();
      else fs.createReadStream(file, { start, end }).pipe(res);
      return;
    }
    res.setHeader("Content-Length", size);
    if (req.method === "HEAD") { res.end(); return; }
  }
  fs.createReadStream(file).pipe(res);
}

// Mode produksi (NODE_ENV=production): env hanya dari proses (compose/.env server), bukan .env.local,
// dan APP_URL wajib ada supaya link OAuth, invoice, push, dan Drive tidak salah alamat.
if (!isProduction()) loadLocalEnv();
let appUrl;
try {
  appUrl = new URL(publicUrl());
  if (!/^https?:$/.test(appUrl.protocol)) throw new Error("APP_URL harus diawali http:// atau https://.");
} catch (error) {
  console.error(`PioBot tidak dijalankan: ${error instanceof TypeError ? "APP_URL bukan alamat yang valid." : error.message}`);
  process.exit(1);
}
const HOST = process.env.HOST || "127.0.0.1";
const LOCAL_ONLY = ["127.0.0.1", "localhost", "::1"].includes(HOST);

const server = http.createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url, `http://127.0.0.1:${PORT}`); }
  catch { sendJson(res, 400, { error: "URL tidak valid." }); return; }
  applyHeaderRules(url.pathname, res);
  const target = applyRewrites(url);

  if (target.pathname.startsWith("/api/")) {
    const file = apiFileFor(target.pathname) || path.join(ROOT, "api", "workspace.js");
    req.query = Object.fromEntries(target.searchParams.entries());
    req.body = await readBody(req, res);
    if (res.writableEnded) return;
    res.status = code => { res.statusCode = code; return res; };
    res.json = body => { sendJson(res, res.statusCode || 200, body); return res; };
    res.send = body => {
      if (!res.headersSent) res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.end(body);
      return res;
    };
    try {
      const handler = require(file);
      await handler(req, res);
      if (!res.writableEnded) res.end();
    } catch (error) {
      console.error("Local API route failed:", url.pathname, error && error.name || "Error");
      alerts.recordError("api", error && error.name || "Error", { where: "/" + (target.pathname.split("/")[2] || "api") });
      sendJson(res, 500, { error: "Terjadi kesalahan pada API lokal." });
    }
    return;
  }

  serveStatic(target.pathname, req, res);
});

server.on("error", error => {
  if (error.code === "EADDRINUSE") console.error(`Port ${PORT} sedang dipakai.`);
  else console.error("Server lokal gagal:", error.message);
  process.exitCode = 1;
});

server.listen(PORT, HOST, () => {
  console.log(`PioBot ${isProduction() ? "produksi" : "lokal"} berjalan di http://${HOST.includes(":") ? `[${HOST}]` : HOST}:${PORT}/ (alamat publik ${appUrl.origin})`);
  console.log(LOCAL_ONLY ? "Server hanya menerima koneksi dari PC ini." : `Server mendengar di ${HOST}; batasi akses lewat reverse proxy atau firewall.`);
});
