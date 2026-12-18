// GET /api/projects — the stored list, served straight from Blobs (fast).
// With a valid admin token, hidden projects are included.
import { loadState, publicPayload, isAdmin, json } from "../lib/state.mjs";

export default async (req) => {
  const admin = isAdmin(req);
  const state = await loadState();
  return json(await publicPayload(state, admin), 200, { "cache-control": "no-store" });
};

export const config = { path: "/api/projects" };
