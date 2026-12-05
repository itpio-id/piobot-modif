const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const net = require("node:net");
const path = require("node:path");
const test = require("node:test");
const { ROOT, startServer } = require("./support/dev-server.cjs");

const SCRIPT = path.join(ROOT, "deploy", "ec2", "cek-kesehatan.cjs");

// Jalankan script cek kesehatan seperti Owner menjalankannya: proses terpisah, lihat kode keluar dan teksnya.
function runCheck(args) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", chunk => { out += chunk; });
    child.stderr.on("data", chunk => { out += chunk; });
    child.on("exit", code => resolve({ code, out }));
  });
}

// Port yang pasti tertutup: buka sebentar untuk dapat nomor bebas, lalu tutup lagi.
function closedPort() {
  return new Promise(resolve => {
    const srv = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

test.describe("health check (cek-kesehatan.cjs)", () => {
  let server;
  test.before(async () => { server = await startServer(); });
  test.after(() => server && server.stop());

  test("passes against the real PioBot web server when internal ports are closed", async () => {
    const port = await closedPort();
    const { code, out } = await runCheck([server.base, "--probe-host", "127.0.0.1", "--ports", String(port)]);
    assert.equal(code, 0, out);
    assert.match(out, /SEMUA LULUS/);
    assert.doesNotMatch(out, /GAGAL/);
  });

  test("fails and names the port when an internal port answers from outside", async t => {
    const listener = net.createServer(socket => socket.destroy()).listen(0, "127.0.0.1");
    await new Promise(resolve => listener.on("listening", resolve));
    t.after(() => listener.close());
    const open = listener.address().port;
    const { code, out } = await runCheck([server.base, "--probe-host", "127.0.0.1", "--ports", String(open)]);
    assert.equal(code, 1, out);
    assert.match(out, new RegExp(`GAGAL Port ${open} .*TERBUKA`));
  });
});

test.describe("health check against a host that is not the PioBot web server", () => {
  // Mirip n8n yang terbuka langsung di 443: menjawab 200 di mana-mana, tanpa header keamanan.
  let fake;
  test.before(async () => {
    fake = require("node:http").createServer((req, res) => {
      res.setHeader("Content-Type", "application/json");
      res.end(req.url === "/blueprint" ? "" : '{"status":"ok"}');
    }).listen(0, "127.0.0.1");
    await new Promise(resolve => fake.on("listening", resolve));
  });
  test.after(() => fake && fake.close());

  test("reports missing security headers, a missing health answer and leaked internal paths", async () => {
    const port = await closedPort();
    const { code, out } = await runCheck([`http://127.0.0.1:${fake.address().port}`, "--probe-host", "127.0.0.1", "--ports", String(port)]);
    assert.equal(code, 1, out);
    for (const header of ["X-Content-Type-Options", "Referrer-Policy", "X-Frame-Options", "Permissions-Policy"]) {
      assert.match(out, new RegExp(`GAGAL Header keamanan ${header}: tidak ada`));
    }
    assert.match(out, /GAGAL Endpoint kesehatan/);
    assert.match(out, /GAGAL \/healthz tidak diteruskan ke n8n: HTTP 200/);
    assert.match(out, /OK    Port \d+ .*tertutup/);
  });
});
