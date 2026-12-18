// GET /api/stats?days=N — owner only: the visit log for the last N days (max 365).
import { loadVisits, loadState, mergedProjects, isAdmin, json } from "../lib/state.mjs";

export default async (req) => {
  if (!isAdmin(req)) return json({ error: "unauthorized" }, 401);
  const days = Math.min(365, Math.max(1, Number(new URL(req.url).searchParams.get("days")) || 30));
  const [visits, state] = await Promise.all([loadVisits(days), loadState()]);
  const projects = mergedProjects(state, { includeHidden: true }).map((p) => ({
    id: p.id,
    displayName: p.displayName,
    hostname: p.hostname,
    hidden: Boolean(p.hidden),
  }));
  return json({ days, visits, projects }, 200, { "cache-control": "no-store" });
};

export const config = { path: "/api/stats" };
