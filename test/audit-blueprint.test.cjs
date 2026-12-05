const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const audit = require("../scripts/audit-blueprint.cjs");

test("audit: the blueprint's three heads and nine staff are read from blueprint.tsx", () => {
  const team = audit.blueprintTeam(fs.readFileSync(path.join(__dirname, "..", "blueprint.tsx"), "utf8"));
  assert.deepEqual(Object.keys(team), ["PioSales", "PioLearn", "PioStudio"]);
  assert.deepEqual(team.PioSales, ["PGAsk", "PGRiset", "PGQuo"]);
  assert.equal(Object.values(team).flat().length, 9);
});

test("audit: every check has a known status, and the parts already built pass", () => {
  const rows = audit.staticChecks();
  assert.ok(rows.length >= 20);
  for (const r of rows) assert.ok([audit.PASS, audit.WARN, audit.FAIL].includes(r.status), r.id);
  const byId = Object.fromEntries(rows.map(r => [r.id, r.status]));
  for (const id of ["T1", "T2", "T3", "T4", "A1", "A2", "A3", "A4", "A5", "A6", "A7", "A8", "A9", "L1", "D1", "J1", "J2", "C1", "C2", "C3", "K1"]) assert.equal(byId[id], audit.PASS, id);
  // Yang memang belum penuh tidak boleh diam-diam dianggap lulus.
  for (const id of ["P1"]) assert.equal(byId[id], audit.WARN, id);
  assert.match(audit.toMarkdown(rows), /\| T1 \| Tim \|/);
});
