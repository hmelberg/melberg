// POST /api/refresh — look for new projects in the background.
// Fetches the GitHub repos, checks which <repo>.melberg.app subdomains answer,
// and stores the result. Throttled: does real work at most once per
// MIN_INTERVAL_MS unless the owner forces it.
import { loadState, saveState, publicPayload, isAdmin, json, siteConfig } from "../lib/state.mjs";

const MIN_INTERVAL_MS = 10 * 60 * 1000;
const LOCK_MS = 30 * 1000;
const PROBE_TIMEOUT_MS = 3500;
const PROBE_CONCURRENCY = 24;
const TIME_BUDGET_MS = 8000; // stay under the 10 s function limit
const DROP_AFTER_FAILS = 2; // a live project must fail twice in a row to drop out

function titleCase(text) {
  return String(text || "").replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

async function fetchRepos(user) {
  const headers = { accept: "application/vnd.github+json", "user-agent": "melberg-app" };
  if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const repos = [];
  for (let page = 1; page <= 10; page++) {
    const url = `https://api.github.com/users/${encodeURIComponent(user)}/repos?per_page=100&page=${page}`;
    const res = await fetch(url, { headers });
    if (!res.ok) throw new Error(`GitHub ${res.status}`);
    const chunk = await res.json();
    repos.push(...chunk);
    if (chunk.length < 100) break;
  }
  return repos;
}

// true = answers, false = does not, null = ran out of time (unknown)
async function probe(url, deadline) {
  const remaining = deadline - Date.now();
  if (remaining < 300) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(PROBE_TIMEOUT_MS, remaining));
  try {
    const res = await fetch(url, { redirect: "manual", signal: controller.signal });
    res.body?.cancel().catch(() => {});
    return res.status < 400 || res.status === 401 || res.status === 403;
  } catch {
    return Date.now() >= deadline - 50 ? null : false;
  } finally {
    clearTimeout(timer);
  }
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx]);
    }
  });
  await Promise.all(workers);
  return out;
}

export default async (req) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const admin = isAdmin(req);
  const force = admin && new URL(req.url).searchParams.has("force");

  let state = await loadState();
  const last = state.refreshedAt ? Date.parse(state.refreshedAt) : 0;
  const lockedUntil = state.refreshLockUntil ? Date.parse(state.refreshLockUntil) : 0;
  const now = Date.now();
  if ((!force && now - last < MIN_INTERVAL_MS) || now < lockedUntil) {
    return json({ ...publicPayload(state, admin), refreshed: false });
  }

  state.refreshLockUntil = new Date(now + LOCK_MS).toISOString();
  await saveState(state);

  const deadline = now + TIME_BUDGET_MS;
  const baseDomain = String(siteConfig.baseDomain || "melberg.app").toLowerCase();
  const excludeRepos = new Set((siteConfig.excludeRepos || []).map((r) => r.toLowerCase()));
  const excludeHosts = new Set((siteConfig.excludeHosts || []).map((h) => h.toLowerCase()));
  const repoToSubdomain = siteConfig.repoToSubdomain || {};

  let candidates;
  try {
    const repos = await fetchRepos(siteConfig.githubUser);
    candidates = repos
      .filter((r) => !excludeRepos.has(r.name.toLowerCase()))
      .map((r) => {
        const sub = String(repoToSubdomain[r.name] || r.name).toLowerCase();
        const host = `${sub}.${baseDomain}`;
        return { id: `repo:${r.id}`, repo: r.name, host, description: r.description || "" };
      })
      .filter((c) => !excludeHosts.has(c.host));
  } catch (err) {
    state = await loadState();
    delete state.refreshLockUntil;
    await saveState(state);
    return json({ ...publicPayload(state, admin), refreshed: false, error: String(err.message || err) });
  }

  const results = await mapLimit(candidates, PROBE_CONCURRENCY, (c) => probe(`https://${c.host}/`, deadline));

  // Re-read so owner edits made while we were probing are kept.
  state = await loadState();
  const discovered = { ...state.discovered };
  const added = [];
  const stamp = new Date().toISOString();

  candidates.forEach((c, idx) => {
    const live = results[idx];
    const prev = discovered[c.id];
    if (live === true) {
      if (!prev) added.push(c.id);
      discovered[c.id] = {
        id: c.id,
        repo: c.repo,
        displayName: titleCase(c.repo),
        description: c.description,
        url: `https://${c.host}`,
        firstSeen: prev?.firstSeen || stamp,
        fails: 0,
      };
    } else if (live === false && prev) {
      const fails = (prev.fails || 0) + 1;
      if (fails >= DROP_AFTER_FAILS) delete discovered[c.id];
      else discovered[c.id] = { ...prev, fails };
    }
    // live === null: not checked in time, keep whatever we had.
  });

  // Repos that no longer exist on GitHub drop out.
  const stillThere = new Set(candidates.map((c) => c.id));
  for (const id of Object.keys(discovered)) if (!stillThere.has(id)) delete discovered[id];

  state.discovered = discovered;
  state.refreshedAt = stamp;
  delete state.refreshLockUntil;
  await saveState(state);

  const unchecked = results.filter((r) => r === null).length;
  return json({ ...publicPayload(state, admin), refreshed: true, added, unchecked });
};

export const config = { path: "/api/refresh" };
