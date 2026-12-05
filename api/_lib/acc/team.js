// Tim PioBot menurut blueprint (sama dengan deploy/ec2/hermes3d/tim-pio.json; diperiksa scripts/audit-blueprint.cjs).
// Jalur kerja: staf → kepala divisi (memeriksa) → PioBot → Owner / PioCheck.
// Di kantor 3D PioBot ber-id "hermes"; di database dan laporan selalu "piobot".
const DIVISIONS = [
  { id: "piosales", name: "PioSales", staff: [["pgask", "PGAsk"], ["pgriset", "PGRiset"], ["pgquo", "PGQuo"]] },
  { id: "piolearn", name: "PioLearn", staff: [["plscan", "PLScan"], ["plbuild", "PLBuild"], ["plnote", "PLNote"]] },
  { id: "piostudio", name: "PioStudio", staff: [["psdraft", "PSDraft"], ["psmedia", "PSMedia"], ["pspost", "PSPost"]] }
];

const AGENTS = [{ id: "piobot", name: "PioBot", role: "piobot", head: null }];
for (const d of DIVISIONS) {
  AGENTS.push({ id: d.id, name: d.name, role: "kepala", head: "piobot", division: d.id });
  for (const [id, name] of d.staff) AGENTS.push({ id, name, role: "staf", head: d.id, division: d.id });
}
const BY_ID = Object.fromEntries(AGENTS.map(a => [a.id, a]));

// Jenis pengajuan ACC → staf yang mengerjakannya (kepala divisinya = BY_ID[staf].head).
const KIND_STAFF = { pgquo: "pgquo", psdraft: "psdraft", psmedia: "psmedia", pspost: "pspost", plmateri: "plbuild" };

function agentId(value) {
  const id = String(value || "").toLowerCase();
  return id === "hermes" ? "piobot" : id;
}

module.exports = { DIVISIONS, AGENTS, BY_ID, KIND_STAFF, agentId };
