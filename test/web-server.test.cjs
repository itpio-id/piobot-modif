const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { ROOT, startServer } = require("./support/dev-server.cjs");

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
