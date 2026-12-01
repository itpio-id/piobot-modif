// Menyalakan dev-server.cjs di port acak untuk tes HTTP. Bukan file tes (tidak cocok pola test/*.test.cjs).
const { spawn } = require("node:child_process");
const http = require("node:http");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..", "..");
// Env yang mengubah perilaku server dibuang dulu supaya tiap tes mulai dari keadaan yang sama.
const CONTROLLED_ENV = ["APP_URL", "NODE_ENV", "SCRAPER_ENABLED", "HOST", "GOOGLE_REDIRECT_URI", "google_redirect_url", "VERCEL", "VERCEL_PROJECT_PRODUCTION_URL"];

function serverEnv(port, overrides) {
  const env = { ...process.env };
  for (const name of CONTROLLED_ENV) delete env[name];
  return { ...env, PORT: String(port), ...overrides };
}

function randomPort() {
  return 20000 + Math.floor(Math.random() * 20000);
}

function spawnServer(env = {}) {
  const port = randomPort();
  const child = spawn(process.execPath, [path.join(ROOT, "dev-server.cjs")], {
    cwd: ROOT,
    env: serverEnv(port, env),
    stdio: ["ignore", "pipe", "pipe"]
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", chunk => { stdout += chunk; });
  child.stderr.on("data", chunk => { stderr += chunk; });
  const exited = new Promise(resolve => child.on("exit", code => resolve({ code, stdout, stderr })));
  return { child, port, exited, output: () => ({ stdout, stderr }) };
}

async function startServer(env = {}) {
  const { child, port, exited, output } = spawnServer(env);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("server did not start")), 5000);
    child.stdout.on("data", chunk => {
      if (String(chunk).includes("berjalan")) { clearTimeout(timer); resolve(); }
    });
    exited.then(({ code, stderr }) => { clearTimeout(timer); reject(new Error(`server exited ${code}: ${stderr}`)); });
  });
  exited.catch(() => {});

  function request(pathname, options = {}) {
    return new Promise((resolve, reject) => {
      const body = options.body === undefined ? undefined : typeof options.body === "string" ? options.body : JSON.stringify(options.body);
      const headers = { ...(body !== undefined && typeof options.body !== "string" ? { "Content-Type": "application/json" } : {}), ...options.headers };
      const req = http.request({ host: "127.0.0.1", port, path: pathname, method: options.method || "GET", headers }, res => {
        const chunks = [];
        res.on("data", chunk => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json;
          try { json = JSON.parse(text); } catch {}
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      });
      req.on("error", reject);
      if (body !== undefined) req.write(body);
      req.end();
    });
  }

  // output(): stdout/stderr server sejauh ini, untuk memeriksa isi log.
  return { port, base: `http://127.0.0.1:${port}`, request, output, stop: () => child.kill() };
}

module.exports = { ROOT, spawnServer, startServer };
