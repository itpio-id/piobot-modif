const test = require("node:test");
const assert = require("node:assert/strict");

const rateLimit = require("../api/_lib/rate-limit");

function withEnv(values, fn) {
  const saved = {};
  for (const key of Object.keys(values)) { saved[key] = process.env[key]; process.env[key] = values[key]; }
  return Promise.resolve(fn()).finally(() => {
    for (const key of Object.keys(values)) saved[key] === undefined ? delete process.env[key] : process.env[key] = saved[key];
  });
}

test("counts hits in Supabase so the limit survives a server restart", async () => {
  const realFetch = global.fetch;
  const store = new Map();
  const calls = [];
  global.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, body });
    const hits = (store.get(body.p_key) || 0) + 1;
    store.set(body.p_key, hits);
    return new Response(JSON.stringify(hits), { status: 200 });
  };
  try {
    await withEnv({ SUPABASE_URL: "https://uji.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "uji" }, async () => {
      const results = [];
      for (let i = 0; i < 4; i += 1) results.push(await rateLimit.isLimited("chat:owner:a@b", { limit: 3, windowMs: 60000 }));
      assert.deepEqual(results, [false, false, false, true]);
      // "Restart": the in-memory map is empty, but Supabase still holds the count.
      rateLimit._memory.clear();
      assert.equal(await rateLimit.isLimited("chat:owner:a@b", { limit: 3, windowMs: 60000 }), true);
      assert.equal(calls[0].url, "https://uji.supabase.co/rest/v1/rpc/piobot_rate_hit");
      assert.deepEqual(calls[0].body, { p_key: "chat:owner:a@b", p_window_seconds: 60 });
    });
  } finally {
    global.fetch = realFetch;
  }
});

test("falls back to an in-memory limit when Supabase fails", async () => {
  const realFetch = global.fetch;
  global.fetch = async () => new Response(JSON.stringify({ message: "function not found" }), { status: 404 });
  try {
    await withEnv({ SUPABASE_URL: "https://uji.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "uji" }, async () => {
      const results = [];
      for (let i = 0; i < 3; i += 1) results.push(await rateLimit.isLimited("login:10.0.0.1", { limit: 2, windowMs: 60000 }));
      assert.deepEqual(results, [false, false, true]);
    });
  } finally {
    global.fetch = realFetch;
  }
});
