// Shared state for the melberg.app project list, kept in Netlify Blobs.
//
// Stored document (key "state"):
//   discovered: { [id]: { id, repo, displayName, description, url, firstSeen, fails } }
//               projects found from Netlify sites, GitHub repos whose subdomain answers,
//               and paper feeds (config.paperFeeds: one card per paper)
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

// Host plus path, so several papers on one site stay apart; a bare host stays just the host.
export function keyOf(url) {
  try {
    const u = new URL(url);
    const path = u.pathname.replace(/\/+$/, "");
    return u.hostname.toLowerCase() + path;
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
      category: "",
      keywords: [],
      ...item,
      ...(state.overrides[item.id] || {}),
      updatedAt: item.updatedAt || item.createdAt,
      source: "manual",
    };
    p.hostname = hostOf(p.url);
    byHost.set(keyOf(p.url) || p.id, p);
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
      repoUrl: item.repoUrl || "",
      category: item.category || "",
      keywords: item.keywords || [],
      status: item.status || "",
      locked: Boolean(item.locked),
      firstSeen: item.firstSeen,
      createdAt: item.createdAt || item.firstSeen,
      updatedAt: item.updatedAt || item.createdAt || item.firstSeen,
      featured: featuredHosts.has(hostOf(item.url)) || featuredRepos.has(String(item.repo || "").toLowerCase()),
      hidden: false,
      ...o,
      source: item.source || "github",
    };
    p.hostname = hostOf(p.url);
    // A manual entry for the same address wins.
    const key = keyOf(p.url) || p.id;
    if (!byHost.has(key)) byHost.set(key, p);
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

// Visits live apart from the project list so a click never rewrites it.
//   "clicks"             { [id]: { n, last } }   totals
//   "visits/YYYY-MM-DD"  [ event, ... ]          one log per day (owner stats)
export async function loadClicks() {
  return (await store().get("clicks", { type: "json" })) || {};
}

export async function addClick(event) {
  const s = store();
  const clicks = await loadClicks();
  const prev = clicks[event.id] || { n: 0 };
  clicks[event.id] = { n: (prev.n || 0) + 1, last: event.t };
  const key = `visits/${event.t.slice(0, 10)}`;
  const day = (await s.get(key, { type: "json" })) || [];
  day.push(event);
  await Promise.all([s.setJSON("clicks", clicks), s.setJSON(key, day)]);
}

export async function loadVisits(days) {
  const s = store();
  const keys = [];
  for (let i = 0; i < days; i++) {
    keys.push(`visits/${new Date(Date.now() - i * 86400000).toISOString().slice(0, 10)}`);
  }
  const chunks = await Promise.all(keys.map((k) => s.get(k, { type: "json" })));
  return chunks.filter(Boolean).flat();
}

export async function publicPayload(state, admin) {
  const clicks = await loadClicks();
  const settings = { showVisits: false, showKeywords: false, intro: "", ...(state.settings || {}) };
  const withCounts = admin || settings.showVisits;
  return {
    settings,
    projects: mergedProjects(state, { includeHidden: admin }).map((p) => ({
      ...p,
      ...(withCounts ? { clicks: clicks[p.id]?.n || 0 } : {}),
      ...(admin ? { lastClick: clicks[p.id]?.last || null } : {}),
    })),
    refreshedAt: state.refreshedAt,
    updatedAt: state.updatedAt,
    admin,
  };
}

export { config as siteConfig };
