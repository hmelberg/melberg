// Shared state for the melberg.app project list, kept in Netlify Blobs.
//
// Stored document (key "state"):
//   discovered: { [id]: { id, repo, displayName, description, url, firstSeen, fails } }
//               projects found from GitHub repos whose subdomain answers
//   overrides:  { [id]: { displayName?, description?, url?, hidden?, featured? } }
//               owner edits; kept apart so a refresh never overwrites them
//   manual:     [ { id, displayName, description, url, hidden, featured, createdAt } ]
//   refreshedAt, updatedAt: ISO timestamps
import { getStore } from "@netlify/blobs";
import { timingSafeEqual } from "node:crypto";
import config from "../../public/projects.config.json" with { type: "json" };

const KEY = "state";

function store() {
  return getStore({ name: "melberg", consistency: "strong" });
}

function emptyState() {
  const now = new Date().toISOString();
  return {
    discovered: {},
    overrides: {},
    manual: (config.manualProjects || []).map((item) => {
      const host = String(item.hostname || `${item.subdomain}.${config.baseDomain}`).toLowerCase();
      return {
        id: `manual:${host}`,
        displayName: item.name || host.split(".")[0],
        description: item.description || "",
        url: item.url || `https://${host}`,
        hidden: false,
        featured: false,
        createdAt: now,
      };
    }),
    refreshedAt: null,
    updatedAt: now,
  };
}

export async function loadState() {
  const state = await store().get(KEY, { type: "json" });
  return state || emptyState();
}

export async function saveState(state) {
  state.updatedAt = new Date().toISOString();
  await store().setJSON(KEY, state);
  return state;
}

export function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

// The list the page shows: discovered + manual, with overrides applied.
export function mergedProjects(state, { includeHidden = false } = {}) {
  const featuredHosts = new Set((config.featuredHosts || []).map((h) => h.toLowerCase()));
  const featuredRepos = new Set((config.featuredRepos || []).map((r) => r.toLowerCase()));
  const byHost = new Map();

  for (const item of state.manual || []) {
    const p = {
      ...item,
      ...(state.overrides[item.id] || {}),
      source: "manual",
    };
    p.hostname = hostOf(p.url);
    byHost.set(p.hostname || p.id, p);
  }

  for (const item of Object.values(state.discovered || {})) {
    const o = state.overrides[item.id] || {};
    const p = {
      id: item.id,
      repo: item.repo,
      displayName: item.displayName,
      description: item.description,
      url: item.url,
      aliases: item.aliases || [],
      locked: Boolean(item.locked),
      firstSeen: item.firstSeen,
      featured: featuredHosts.has(hostOf(item.url)) || featuredRepos.has(String(item.repo || "").toLowerCase()),
      hidden: false,
      ...o,
      source: item.source || "github",
    };
    p.hostname = hostOf(p.url);
    // A manual entry for the same host wins.
    if (!byHost.has(p.hostname)) byHost.set(p.hostname || p.id, p);
  }

  let list = [...byHost.values()];
  if (!includeHidden) list = list.filter((p) => !p.hidden);
  list.sort((a, b) => {
    if (Boolean(a.featured) !== Boolean(b.featured)) return a.featured ? -1 : 1;
    return String(a.displayName).localeCompare(String(b.displayName), "en", { sensitivity: "base" });
  });
  return list;
}

export function isAdmin(req) {
  const expected = process.env.ADMIN_TOKEN || "";
  const header = req.headers.get("authorization") || "";
  const given = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!expected || !given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function json(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...extraHeaders },
  });
}

export function publicPayload(state, admin) {
  return {
    projects: mergedProjects(state, { includeHidden: admin }),
    refreshedAt: state.refreshedAt,
    updatedAt: state.updatedAt,
    admin,
  };
}

export { config as siteConfig };
