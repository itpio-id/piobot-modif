const routes = new Map([
  ["/api/health", require("./_lib/health")],
  ["/api/auth/callback/google", require("./_lib/google/callback")],
  ["/api/auth/session", require("./_lib/auth/session")],
  ["/api/auth/staff", require("./_lib/auth/staff")],
  ["/api/auth/itpio", require("./_lib/auth/itpio")],
  ["/api/help/chat", require("./_lib/help/chat")],
  ["/api/help/complaints", require("./_lib/help/admin").complaints],
  ["/api/help/policies", require("./_lib/help/admin").policies],
  ["/api/google/auth", require("./_lib/google/auth")],
  ["/api/google/calendar", require("./_lib/google/calendar")],
  ["/api/google/callback", require("./_lib/google/callback")],
  ["/api/google/disconnect", require("./_lib/google/disconnect")],
  ["/api/google/drive", require("./_lib/google/drive")],
  ["/api/clickup/auth", require("./_lib/clickup/auth")],
  ["/api/clickup/callback", require("./_lib/clickup/callback")],
  ["/api/clickup/disconnect", require("./_lib/clickup/disconnect")],
  ["/api/clickup/tasks", require("./_lib/clickup/tasks")],
  ["/api/push/subscriptions", require("./_lib/push/subscriptions")],
  ["/api/push/vapid", require("./_lib/push/vapid")],
]);

module.exports = function workspace(req, res) {
  const pathname = new URL(req.url, "http://localhost").pathname.replace(/\/+$/, "");
  const routedPath = req.query && req.query.__pioWorkspaceRoute;
  const handler = routes.get(pathname === "/api/workspace" ? routedPath : pathname);
  if (!handler) return res.status(404).json({ error: "API route tidak ditemukan." });
  return handler(req, res);
};
