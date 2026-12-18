// POST /api/refresh — look for new projects in the background.
// Fetches the GitHub repos, checks which <repo>.melberg.app subdomains answer,
// and stores the result. Throttled: does real work at most once per
// MIN_INTERVAL_MS unless the owner forces it.
import { loadState, saveState, publicPayload, isAdmin, json, siteConfig, keyOf } from "../lib/state.mjs";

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

// Reads the start of a page. Returns { live, title, description }, or null when
// the time budget ran out before an answer.
async function probe(url, deadline) {
  const remaining = deadline - Date.now();
  if (remaining < 300) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(PROBE_TIMEOUT_MS, remaining));
  try {
    const res = await fetch(url, { signal: controller.signal, headers: { "user-agent": "melberg-app" } });
    const live = res.status < 400 || res.status === 401 || res.status === 403;
    let title = "";
    let description = "";
    if (live && /html/i.test(res.headers.get("content-type") || "")) {
      const html = await readStart(res, 120_000);
      title = metaText(html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]);
      description = metaText(
        findMeta(html, "description") || findMeta(html, "og:description") || ""
      );
    } else {
      res.body?.cancel().catch(() => {});
    }
    return { live, title, description };
  } catch {
    return Date.now() >= deadline - 50 ? null : { live: false };
  } finally {
    clearTimeout(timer);
  }
}

async function readStart(res, maxBytes) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (text.length < maxBytes) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
    if (/<\/head>/i.test(text)) break;
  }
  reader.cancel().catch(() => {});
  return text;
}

function findMeta(html, name) {
  for (const tag of html.match(/<meta\b[^>]*>/gi) || []) {
    const key = tag.match(/\b(?:name|property)\s*=\s*["']([^"']+)["']/i)?.[1];
    if (key && key.toLowerCase() === name) return tag.match(/\bcontent\s*=\s*"([^"]*)"|\bcontent\s*=\s*'([^']*)'/i)?.slice(1).find(Boolean) || "";
  }
  return "";
}

function metaText(value) {
  return String(value || "")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n))
    .replace(/\s+/g, " ").trim().slice(0, 400);
}

async function fetchNetlifySites(token) {
  const sites = [];
  for (let page = 1; page <= 10; page++) {
    const res = await fetch(`https://api.netlify.com/api/v1/sites?filter=all&per_page=100&page=${page}`, {
      headers: { authorization: `Bearer ${token}`, "user-agent": "melberg-app" },
    });
    if (!res.ok) throw new Error(`Netlify ${res.status}`);
    const chunk = await res.json();
    sites.push(...chunk);
    if (chunk.length < 100) break;
  }
  return sites;
}

// A paper feed is a JSON list of { slug, title, description, date, status, keywords, url }
// (written by the papers site's build). Returns { feed, papers }.
async function fetchPaperFeed(feed) {
  const res = await fetch(feed, { headers: { "user-agent": "melberg-app" }, signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`${feed} ${res.status}`);
  const list = await res.json();
  if (!Array.isArray(list)) throw new Error(`${feed}: not a list`);
  return { feed, papers: list.filter((p) => p && p.slug && p.url && p.title) };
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

function nameFromHost(host, baseDomain) {
  const label = host.endsWith(`.${baseDomain}`)
    ? host.slice(0, -(baseDomain.length + 1))
    : host.replace(/^www\./, "").split(".")[0];
  return titleCase(label.replace(/\./g, " "));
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
    return json({ ...await publicPayload(state, admin), refreshed: false });
  }

  state.refreshLockUntil = new Date(now + LOCK_MS).toISOString();
  await saveState(state);

  const deadline = now + TIME_BUDGET_MS;
  const baseDomain = String(siteConfig.baseDomain || "melberg.app").toLowerCase();
  const excludeRepos = new Set((siteConfig.excludeRepos || []).map((r) => r.toLowerCase()));
  const excludeHosts = new Set((siteConfig.excludeHosts || []).map((h) => h.toLowerCase()));
  const repoToSubdomain = siteConfig.repoToSubdomain || {};
  const errors = [];

  const paperFeeds = siteConfig.paperFeeds || [];
  const [sitesResult, reposResult, ...feedResults] = await Promise.allSettled([
    process.env.NETLIFY_API_TOKEN ? fetchNetlifySites(process.env.NETLIFY_API_TOKEN) : Promise.resolve(null),
    fetchRepos(siteConfig.githubUser),
    ...paperFeeds.map(fetchPaperFeed),
  ]);
  const feedsOk = new Set();
  const papers = [];
  feedResults.forEach((r, i) => {
    if (r.status === "fulfilled") {
      feedsOk.add(paperFeeds[i]);
      papers.push(...r.value.papers.map((p) => ({ ...p, feed: paperFeeds[i] })));
    } else errors.push(String(r.reason?.message || r.reason));
  });
  const sites = sitesResult.status === "fulfilled" ? sitesResult.value : null;
  const repos = reposResult.status === "fulfilled" ? reposResult.value : null;
  if (sitesResult.status === "rejected") errors.push(String(sitesResult.reason?.message || sitesResult.reason));
  if (reposResult.status === "rejected") errors.push(String(reposResult.reason?.message || reposResult.reason));
  const repoDescriptions = new Map((repos || []).map((r) => [r.name.toLowerCase(), r.description || ""]));
  // Public repos only: a link to a private repo would just give visitors a 404.
  const publicRepoUrls = new Map((repos || []).map((r) => [r.html_url.toLowerCase(), r.html_url]));

  const candidates = [];
  const claimedHosts = new Set();

  // 1. Netlify sites with a custom domain: the real list of what is online.
  for (const site of sites || []) {
    const domains = [site.custom_domain, ...(site.domain_aliases || [])]
      .filter(Boolean)
      .map((d) => d.toLowerCase());
    if (!domains.length) continue;
    const own = domains.filter((d) => d.endsWith(`.${baseDomain}`));
    const primary = (own.includes(domains[0]) ? domains[0] : own[0]) || domains[0];
    if (domains.some((d) => excludeHosts.has(d))) continue;
    domains.forEach((d) => claimedHosts.add(d));
    const repoUrlRaw = (site.build_settings?.repo_url || "").replace(/\.git$/, "");
    const repo = repoUrlRaw.split("/").pop() || "";
    candidates.push({
      id: `netlify:${site.id}`,
      source: "netlify",
      repo,
      host: primary,
      aliases: domains.filter((d) => d !== primary),
      repoUrl: publicRepoUrls.get(repoUrlRaw.toLowerCase()) || "",
      createdAt: site.created_at,
      updatedAt: site.published_deploy?.published_at || site.updated_at,
      name: nameFromHost(primary, baseDomain),
      description: repoDescriptions.get(repo.toLowerCase()) || "",
    });
  }

  // 2. Public GitHub repos whose <repo>.melberg.app answers but is not a known Netlify site.
  for (const r of repos || []) {
    if (excludeRepos.has(r.name.toLowerCase())) continue;
    const host = `${String(repoToSubdomain[r.name] || r.name).toLowerCase()}.${baseDomain}`;
    if (excludeHosts.has(host) || claimedHosts.has(host)) continue;
    candidates.push({
      id: `repo:${r.id}`,
      source: "github",
      repo: r.name,
      host,
      aliases: [],
      repoUrl: r.html_url,
      createdAt: r.created_at,
      updatedAt: r.pushed_at || r.updated_at,
      name: titleCase(r.name),
      description: r.description || "",
    });
  }

  // 3. Papers from paper feeds: one card each, filed under Papers.
  for (const p of papers) {
    candidates.push({
      id: `paper:${keyOf(p.url)}`,
      source: "paper",
      feed: p.feed,
      repo: "",
      url: p.url,
      aliases: [],
      repoUrl: "",
      createdAt: p.date,
      updatedAt: p.updated || p.date,
      name: p.title,
      description: p.description || p.subtitle || "",
      category: "Papers",
      keywords: Array.isArray(p.keywords) ? p.keywords : [],
      status: p.status || "",
    });
  }

  const urlOf = (c) => c.url || `https://${c.host}`;
  const results = await mapLimit(candidates, PROBE_CONCURRENCY, (c) => probe(c.url || `https://${c.host}/`, deadline));

  // Re-read so owner edits made while we were probing are kept.
  state = await loadState();
  const discovered = { ...state.discovered };

  // An entry that changes id (e.g. a GitHub find that is now a Netlify site) keeps its owner edits.
  const idByHost = new Map(Object.values(discovered).map((d) => [keyOf(d.url), d.id]));
  candidates.forEach((c, idx) => {
    const oldId = idByHost.get(keyOf(urlOf(c)));
    if (results[idx]?.live && oldId && oldId !== c.id && state.overrides[oldId] && !state.overrides[c.id]) {
      state.overrides[c.id] = state.overrides[oldId];
      delete state.overrides[oldId];
    }
  });
  const added = [];
  const stamp = new Date().toISOString();

  candidates.forEach((c, idx) => {
    const result = results[idx];
    const prev = discovered[c.id];
    if (result?.live) {
      if (!prev) added.push(c.id);
      // Netlify's password page says nothing about the project itself.
      const locked = /^password protection$/i.test(result.title || "");
      const title = !locked && result.title && result.title.toLowerCase() !== c.name.toLowerCase() ? result.title : "";
      const pageDescription = locked ? "" : result.description;
      if (c.source === "paper") {
        discovered[c.id] = {
          id: c.id,
          source: "paper",
          feed: c.feed,
          repo: "",
          displayName: c.name,
          description: c.description || pageDescription,
          category: c.category,
          keywords: c.keywords,
          status: c.status,
          locked,
          url: c.url,
          aliases: [],
          repoUrl: "",
          createdAt: c.createdAt,
          updatedAt: c.updatedAt,
          firstSeen: prev?.firstSeen || stamp,
          fails: 0,
        };
        return;
      }
      discovered[c.id] = {
        id: c.id,
        source: c.source,
        repo: c.repo,
        displayName: c.name,
        description: pageDescription || c.description || title,
        locked,
        url: `https://${c.host}`,
        aliases: c.aliases,
        repoUrl: c.repoUrl,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
        firstSeen: prev?.firstSeen || stamp,
        fails: 0,
      };
    } else if (result && !result.live && prev) {
      const fails = (prev.fails || 0) + 1;
      if (fails >= DROP_AFTER_FAILS) delete discovered[c.id];
      else discovered[c.id] = { ...prev, fails };
    }
    // result === null: not checked in time, keep whatever we had.
  });

  // Drop entries whose source no longer lists them (only when that source answered).
  const stillThere = new Set(candidates.map((c) => c.id));
  for (const [id, item] of Object.entries(discovered)) {
    const source = item.source || (id.startsWith("netlify:") ? "netlify" : "github");
    const sourceOk = source === "paper" ? feedsOk.has(item.feed)
      : source === "netlify" ? sites !== null : repos !== null;
    if (sourceOk && !stillThere.has(id)) delete discovered[id];
  }

  state.discovered = discovered;
  state.refreshedAt = stamp;
  delete state.refreshLockUntil;
  await saveState(state);

  const unchecked = results.filter((r) => r === null).length;
  return json({
    ...await publicPayload(state, admin),
    refreshed: true,
    added,
    unchecked,
    ...(errors.length ? { error: errors.join("; ") } : {}),
  });
};

export const config = { path: "/api/refresh" };
