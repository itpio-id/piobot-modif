const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const path = require("node:path");
const test = require("node:test");

const ROOT = path.resolve(__dirname, "..");
const PORT = 20000 + Math.floor(Math.random() * 20000);
const BASE = `http://127.0.0.1:${PORT}`;
let server;

test.before(async () => {
  server = spawn(process.execPath, [path.join(ROOT, "dev-server.cjs")], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT) },
    stdio: ["ignore", "pipe", "pipe"]
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("server did not start")), 5000);
    server.stdout.on("data", chunk => {
      if (String(chunk).includes("berjalan")) { clearTimeout(timer); resolve(); }
    });
    server.on("exit", code => { clearTimeout(timer); reject(new Error(`server exited ${code}`)); });
  });
});

test.after(() => { if (server) server.kill(); });

const status = async pathname => (await fetch(BASE + pathname)).status;

test("serves the public app files", async () => {
  for (const pathname of ["/", "/blueprint", "/index.html", "/acc", "/acc.html", "/bantuan", "/bantuan.html", "/masuk","/manifest.webmanifest", "/service-worker.js",
    "/assets/piobot-home.css", "/icons/piobot-192.png", "/piosales/"]) {
    assert.equal(await status(pathname), 200, pathname);
  }
});

test("hides internal repo files from the public", async () => {
  for (const pathname of ["/SOULPiobot.md", "/MASTER_PROMPT.md", "/GLOSSARY.md", "/package.json",
    "/dev-server.cjs", "/supabase/piobot_unified_workspace.sql", "/deploy/ec2/SETUP.md",
    "/docs/reminders-cronjob-org.md", "/test/demo-access.test.cjs", "/node_modules/web-push/package.json",
    "/blueprint.tsx", "/pioassist.md", "/vercel.json", "/.env.local", "/%2e%2e/%2e%2e/etc/passwd"]) {
    assert.equal(await status(pathname), 404, pathname);
  }
});
