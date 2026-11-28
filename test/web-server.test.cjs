const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { ROOT, spawnServer, startServer } = require("./support/dev-server.cjs");

const vercel = require(path.join(ROOT, "vercel.json"));

test.describe("web server in laptop mode", () => {
  let server;
  test.before(async () => { server = await startServer(); });
  test.after(() => server && server.stop());

  test("every response carries the security headers from vercel.json", async () => {
    const expected = vercel.headers.find(rule => rule.source === "/(.*)").headers;
    assert.equal(expected.length, 4);
    for (const pathname of ["/", "/assets/piobot-home.css", "/package.json", "/api/does-not-exist"]) {
      const response = await server.request(pathname);
      for (const { key, value } of expected) assert.equal(response.headers[key.toLowerCase()], value, `${key} on ${pathname}`);
    }
  });

  // Ubah tiap aturan rewrite di vercel.json jadi pasangan contoh (alamat sumber, alamat tujuan).
  function rewriteExamples(rule) {
    const params = [...rule.source.matchAll(/:(\w+)(?:\(([^)]*)\))?/g)];
    let combos = [{}];
    for (const [, name, alternatives] of params) {
      const values = alternatives ? alternatives.split("|") : ["vapid"];
      combos = combos.flatMap(combo => values.map(value => ({ ...combo, [name]: value })));
    }
    const fill = (pattern, combo) => pattern.replace(/:(\w+)(?:\([^)]*\))?/g, (_, name) => combo[name]);
    return combos.map(combo => ({ source: fill(rule.source, combo), destination: fill(rule.destination, combo) }));
  }

  test("each vercel.json rewrite answers exactly like its destination", async () => {
    assert.ok(vercel.rewrites.length >= 5);
    for (const rule of vercel.rewrites) {
      for (const { source, destination } of rewriteExamples(rule)) {
        const [viaSource, viaDestination] = await Promise.all([server.request(source), server.request(destination)]);
        assert.equal(viaSource.status, viaDestination.status, `${source} -> ${destination}`);
        assert.equal(viaSource.text, viaDestination.text, `${source} -> ${destination}`);
      }
    }
  });

  test("group routes reach their workspace handler", async () => {
    const response = await server.request("/api/push/vapid");
    assert.notEqual(response.status, 404);
    assert.equal(response.json.error, "Notifikasi browser belum disetel.");
  });

  test("unknown API routes fall through to the workspace handler", async () => {
    const response = await server.request("/api/no-such-route");
    assert.equal(response.status, 404);
    assert.equal(response.json.error, "API route tidak ditemukan.");
  });
});

test.describe("public links", () => {
  const APP_URL = "https://pioassist.example.test";
  let server;
  test.before(async () => {
    server = await startServer({
      APP_URL: APP_URL + "/",
      GOOGLE_CLIENT_ID: "test-client-id",
      GOOGLE_CLIENT_SECRET: "test-client-secret",
      INTEGRATION_SECRET: "test-integration-secret"
    });
  });
  test.after(() => server && server.stop());

  test("Google sign-in started on another host is sent to APP_URL", async () => {
    const response = await server.request("/api/google/auth");
    assert.equal(response.status, 302);
    assert.equal(response.headers.location, "https://pioassist.example.test/api/google/auth");
  });

  test("Google sign-in on APP_URL uses the APP_URL callback", async () => {
    const response = await server.request("/api/google/auth", { headers: { Host: "pioassist.example.test" } });
    assert.equal(response.status, 302);
    const google = new URL(response.headers.location);
    assert.equal(google.origin, "https://accounts.google.com");
    assert.equal(google.searchParams.get("redirect_uri"), "https://pioassist.example.test/api/auth/callback/google");
  });
});

test.describe("production mode", () => {
  test("refuses to start without APP_URL and says why", async () => {
    const { exited, child } = spawnServer({ NODE_ENV: "production" });
    const timer = setTimeout(() => child.kill(), 5000);
    const { code, stdout, stderr } = await exited;
    clearTimeout(timer);
    assert.notEqual(code, 0);
    assert.doesNotMatch(stdout, /berjalan/);
    assert.match(stderr, /APP_URL/);
  });

  test("starts when APP_URL is set", async () => {
    const server = await startServer({ NODE_ENV: "production", APP_URL: "https://pioassist.example.test" });
    try {
      assert.equal((await server.request("/")).status, 200);
    } finally {
      server.stop();
    }
  });
});
