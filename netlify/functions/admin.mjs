// POST /api/admin — owner-only edits. Needs "Authorization: Bearer <ADMIN_TOKEN>".
// Body: { action, ... }
//   verify                         -> { ok: true }
//   update { id, patch }           -> edit displayName / description / url / hidden / featured
//   reset  { id }                  -> drop owner edits for a GitHub project
//   add    { project }             -> add a manual project (any URL)
//   delete { id }                  -> remove a manual project (found ones can only be hidden)
//   settings { settings }          -> { showVisits, showKeywords, intro } (only keys given change)
import { randomUUID } from "node:crypto";
import { loadState, saveState, publicPayload, isAdmin, json } from "../lib/state.mjs";

const FIELDS = ["displayName", "description", "url", "repoUrl", "category", "keywords", "hidden", "featured"];

function cleanPatch(patch) {
  const out = {};
  for (const key of FIELDS) {
    if (!(key in (patch || {}))) continue;
    const value = patch[key];
    if (key === "hidden" || key === "featured") out[key] = Boolean(value);
    else if (key === "keywords") out[key] = cleanKeywords(value);
    else if (key === "category") out[key] = String(value ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
    else out[key] = String(value ?? "").trim().slice(0, key === "description" ? 1000 : 300);
  }
  if ("url" in out) out.url = normalizeUrl(out.url);
  if ("repoUrl" in out && out.repoUrl) out.repoUrl = normalizeUrl(out.repoUrl);
  return out;
}

// "Stata, microdata ,  health data" -> ["stata", "microdata", "health data"]
function cleanKeywords(value) {
  const list = Array.isArray(value) ? value : String(value ?? "").split(",");
  const seen = new Set();
  for (const k of list) {
    const word = String(k).trim().toLowerCase().replace(/\s+/g, " ").slice(0, 30);
    if (word) seen.add(word);
  }
  return [...seen].slice(0, 12);
}

function normalizeUrl(url) {
  const raw = String(url || "").trim();
  if (!raw) throw new Error("URL is required");
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  const parsed = new URL(withScheme); // throws on garbage
  if (!/^https?:$/.test(parsed.protocol)) throw new Error("URL must be http(s)");
  return parsed.toString().replace(/\/$/, "");
}

export default async (req) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  if (!isAdmin(req)) return json({ error: "unauthorized" }, 401);

  let body;
  try {
    body = await req.json();
  } catch {
    return json({ error: "bad JSON" }, 400);
  }

  try {
    const state = await loadState();
    const { action, id } = body;

    if (action === "verify") return json({ ok: true });

    if (action === "update") {
      const patch = cleanPatch(body.patch);
      const manual = state.manual.find((m) => m.id === id);
      if (manual) Object.assign(manual, patch);
      else if (state.discovered[id] || state.overrides[id]) {
        state.overrides[id] = { ...(state.overrides[id] || {}), ...patch };
      } else return json({ error: "unknown project" }, 404);
    } else if (action === "settings") {
      const next = { ...(state.settings || {}) };
      const given = body.settings || {};
      if ("showVisits" in given) next.showVisits = Boolean(given.showVisits);
      if ("showKeywords" in given) next.showKeywords = Boolean(given.showKeywords);
      if ("intro" in given) next.intro = String(given.intro ?? "").trim().slice(0, 2000);
      state.settings = next;
    } else if (action === "reset") {
      delete state.overrides[id];
    } else if (action === "add") {
      const p = cleanPatch({ hidden: false, featured: false, description: "", ...body.project });
      if (!p.url) throw new Error("URL is required");
      if (!p.displayName) p.displayName = new URL(p.url).hostname.split(".")[0];
      state.manual.push({ id: `manual:${randomUUID()}`, ...p, createdAt: new Date().toISOString() });
    } else if (action === "delete") {
      const before = state.manual.length;
      state.manual = state.manual.filter((m) => m.id !== id);
      if (state.manual.length === before) return json({ error: "only manual projects can be deleted; hide the others" }, 400);
      delete state.overrides[id];
    } else {
      return json({ error: "unknown action" }, 400);
    }

    await saveState(state);
    return json(await publicPayload(state, true));
  } catch (err) {
    return json({ error: String(err.message || err) }, 400);
  }
};

export const config = { path: "/api/admin" };
