// melberg.app project list.
// 1. Paint at once from the copy cached in this browser (localStorage).
// 2. Fetch the stored list from /api/projects (one fast read) and repaint if it changed.
// 3. Ask /api/refresh to look for new projects (GitHub + subdomain checks); the server
//    throttles this, so most visits return immediately.
// Owner mode (token in localStorage) adds hover controls to edit, hide, feature, add, delete.

const CACHE_KEY = "melberg_projects_v2";
const TOKEN_KEY = "melberg_admin_token";

const grid = document.getElementById("projectGrid");
const summary = document.getElementById("summary");
const status = document.getElementById("status");
const adminBar = document.getElementById("adminBar");
const filter = document.getElementById("filter");
const catsBar = document.getElementById("cats");
const intro = document.getElementById("intro");
const sortSelect = document.getElementById("sort");
const SORT_KEY = "melberg_sort";

let token = localStorage.getItem(TOKEN_KEY) || "";
let isAdmin = false;
let data = null; // { projects, refreshedAt, updatedAt }
let editingId = null; // id of card being edited, "new" for the add form
let query = "";
// Category and keyword filters live in the URL (?c=Papers&k=stata) so a filtered view can be shared.
const params = new URLSearchParams(location.search);
let activeCategory = params.get("c") || "";
let activeKeyword = (params.get("k") || "").toLowerCase();
const NO_CATEGORY = "__none";
let sortBy = localStorage.getItem(SORT_KEY) || "name";

// ---------- helpers ----------
function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function ago(iso) {
  if (!iso) return "never";
  const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

function authHeaders() {
  return token ? { authorization: `Bearer ${token}` } : {};
}

async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(path, {
    method,
    cache: "no-store",
    headers: { ...authHeaders(), ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `${path} failed (${res.status})`);
  return json;
}

function cacheKey() {
  return isAdmin ? `${CACHE_KEY}_admin` : CACHE_KEY;
}

function readCache() {
  try {
    return JSON.parse(localStorage.getItem(cacheKey()) || "null");
  } catch {
    return null;
  }
}

function setData(next, { fromNetwork = false } = {}) {
  const changed = JSON.stringify([next.projects, next.settings]) !== JSON.stringify([data?.projects, data?.settings]);
  data = { projects: next.projects, settings: next.settings || {}, refreshedAt: next.refreshedAt, updatedAt: next.updatedAt };
  if (fromNetwork) localStorage.setItem(cacheKey(), JSON.stringify(data));
  if (changed) render();
  else renderSummary();
}

// ---------- rendering ----------
const BASE = ".melberg.app";

function matches(p) {
  if (activeCategory === NO_CATEGORY ? p.category : activeCategory && p.category !== activeCategory) return false;
  if (activeKeyword && !(p.keywords || []).includes(activeKeyword)) return false;
  if (!query) return true;
  const hay = [p.displayName, p.hostname, ...(p.aliases || []), p.description, p.category, ...(p.keywords || [])]
    .join(" ")
    .toLowerCase();
  return query.split(/\s+/).every((w) => hay.includes(w));
}

function filtersActive() {
  return Boolean(query || activeCategory || activeKeyword);
}

function setFilterUrl() {
  const next = new URLSearchParams();
  if (activeCategory) next.set("c", activeCategory);
  if (activeKeyword) next.set("k", activeKeyword);
  const qs = next.toString();
  history.replaceState(null, "", location.pathname + (qs ? `?${qs}` : "") + location.hash);
}

function categoriesInUse() {
  const counts = new Map();
  for (const p of data.projects) if (!p.hidden && p.category) counts.set(p.category, (counts.get(p.category) || 0) + 1);
  return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0], "nb"));
}

function renderCategories() {
  const visible = data.projects.filter((p) => !p.hidden);
  const cats = categoriesInUse();
  const uncategorized = visible.filter((p) => !p.category).length;
  const button = (value, label, n) =>
    `<button type="button" data-cat="${esc(value)}" aria-pressed="${activeCategory === value}">${esc(label)} <span>${n}</span></button>`;
  const parts = [];
  if (cats.length || isAdmin) {
    parts.push(button("", "All", visible.length));
    for (const [name, n] of cats) parts.push(button(name, name, n));
    if (isAdmin && uncategorized && cats.length) parts.push(button(NO_CATEGORY, "No category", uncategorized));
  }
  if (activeKeyword) {
    parts.push(`<span class="kw-active">Keyword <b>${esc(activeKeyword)}</b><button type="button" data-clear-kw aria-label="Show all keywords">×</button></span>`);
  }
  catsBar.innerHTML = parts.join("");
  catsBar.hidden = !parts.length;
}

// Intro text under the heading: plain text, blank lines make paragraphs, URLs become links.
function introHtml(text) {
  return text
    .split(/\n\s*\n/)
    .map((para) => `<p>${esc(para.trim()).replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)]/g, (u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${u.replace(/^https?:\/\//, "")}</a>`).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

let editingIntro = false;

function renderIntro() {
  const text = data?.settings?.intro || "";
  if (editingIntro) {
    if (intro.querySelector("form")) return;
    intro.innerHTML = `<form class="intro-form">
      <textarea name="intro" rows="4" placeholder="A few sentences about these projects. Leave a blank line between paragraphs.">${esc(text)}</textarea>
      <div class="form-row"><button type="submit" class="primary">Save intro</button><button type="button" data-intro-cancel>Cancel</button></div>
    </form>`;
    intro.querySelector("textarea").focus();
    return;
  }
  intro.innerHTML = text ? introHtml(text) : "";
  intro.hidden = !text;
}

function knownValues() {
  const cats = new Set(["Software", "Tools", "Dashboards", "Papers"]);
  const kws = new Set();
  for (const p of data?.projects || []) {
    if (p.category) cats.add(p.category);
    for (const k of p.keywords || []) kws.add(k);
  }
  return { cats: [...cats].sort(), kws: [...kws].sort() };
}

const SORTS = {
  name: (a, b) => String(a.displayName).localeCompare(String(b.displayName), "nb", { sensitivity: "base" }),
  newest: (a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")),
  updated: (a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")),
  visits: (a, b) => (b.clicks || 0) - (a.clicks || 0),
};

function sorted(list) {
  const by = SORTS[sortBy] || SORTS.name;
  return [...list].sort((a, b) => {
    if (Boolean(a.featured) !== Boolean(b.featured)) return a.featured ? -1 : 1;
    return by(a, b) || SORTS.name(a, b);
  });
}

function shortDate(iso) {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

// What the current sort is based on, shown quietly at the bottom of each card.
function visitsAllowed() {
  return isAdmin || Boolean(data?.settings?.showVisits);
}

// Quiet line at the bottom of a card: the date the sort uses, and visit counts when shown.
function sortNote(p) {
  const parts = [];
  if (sortBy === "newest" && p.createdAt) parts.push(`Created ${shortDate(p.createdAt)}`);
  if (sortBy === "updated" && p.updatedAt) parts.push(`Updated ${shortDate(p.updatedAt)}`);
  if (visitsAllowed() && typeof p.clicks === "number") {
    let visits = `${p.clicks} ${p.clicks === 1 ? "visit" : "visits"}`;
    if (isAdmin && p.lastClick) visits += `, last ${ago(p.lastClick)}`;
    parts.push(visits);
  }
  return parts.join(". ");
}

function syncSortOptions() {
  const option = sortSelect.querySelector('option[value="visits"]');
  option.hidden = option.disabled = !visitsAllowed();
  if (!visitsAllowed() && sortBy === "visits") sortBy = "name";
  sortSelect.value = SORTS[sortBy] ? sortBy : "name";
}

const GITHUB_ICON = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>';

function cardView(p) {
  const classes = ["proj"];
  if (p.featured) classes.push("pinned");
  if (p.hidden) classes.push("is-hidden");

  const tags = [
    p.locked ? '<span class="tag" title="Needs a password">Password</span>' : "",
    p.status === "draft" ? '<span class="tag" title="Working draft: may still change">Draft</span>' : "",
  ].join("");

  const tools = isAdmin && p.hidden
    ? `<div class="tools tools-hidden" role="toolbar" aria-label="Change ${esc(p.displayName)}">
        <button type="button" data-act="hide" class="primary" title="Show to visitors again">Unhide</button>
        <button type="button" data-act="edit">Edit</button>
        ${p.source === "manual" ? '<button type="button" data-act="delete" class="danger">Delete</button>' : ""}
      </div>`
    : isAdmin
    ? `<div class="tools" role="toolbar" aria-label="Change ${esc(p.displayName)}">
        <button type="button" data-act="edit">Edit</button>
        <button type="button" data-act="hide" title="${p.hidden ? "Show to visitors again" : "Hide from visitors"}">${p.hidden ? "Unhide" : "Hide"}</button>
        <button type="button" data-act="feature" title="${p.featured ? "Stop pinning to the top" : "Pin to the top"}">${p.featured ? "Unpin" : "Pin"}</button>
        ${p.source === "manual" ? '<button type="button" data-act="delete" class="danger">Delete</button>' : ""}
      </div>`
    : "";

  const desc = p.description
    ? `<p class="desc">${esc(p.description)}</p>`
    : isAdmin ? '<p class="desc desc-empty">No description yet</p>' : "";

  return `<article class="${classes.join(" ")}" data-id="${esc(p.id)}">
    ${p.category && !activeCategory ? `<p class="cat">${esc(p.category)}</p>` : ""}
    <h2><a class="proj-link" href="${esc(p.url)}" target="_blank" rel="noopener noreferrer" title="${esc(p.hostname || p.url)}">${esc(p.displayName)}</a>${tags}<span class="go" aria-hidden="true">↗</span></h2>
    ${desc}
    ${data?.settings?.showKeywords && (p.keywords || []).length ? `<div class="kws">${p.keywords.map((k) => `<button type="button" class="kw${k === activeKeyword ? " on" : ""}" data-kw="${esc(k)}" title="All projects with this keyword">${esc(k)}</button>`).join("")}</div>` : ""}
    ${sortNote(p) || p.repoUrl ? `<div class="card-foot">
      <span class="note">${esc(sortNote(p))}</span>
      ${p.repoUrl ? `<a class="repo-link" href="${esc(p.repoUrl)}" target="_blank" rel="noopener noreferrer" title="Source code on GitHub" aria-label="Source code on GitHub">${GITHUB_ICON}</a>` : ""}
    </div>` : ""}
    ${tools}
  </article>`;
}

function cardForm(p) {
  const isNew = !p;
  p = p || { displayName: "", url: "", description: "" };
  return `<form class="proj editing" data-id="${isNew ? "new" : esc(p.id)}">
    <h2>${isNew ? "Add a project" : `Edit ${esc(p.displayName)}`}</h2>
    <label>Name<input name="displayName" value="${esc(p.displayName)}" placeholder="Shown as the title" /></label>
    <label>Address<input name="url" value="${esc(p.url)}" placeholder="https://example.com" required /></label>
    <label>Source code link <span class="opt">(optional, shown as a GitHub button)</span><input name="repoUrl" value="${esc(p.repoUrl || "")}" placeholder="https://github.com/…" /></label>
    <div class="two">
      <label>Category<input name="category" value="${esc(p.category || "")}" list="cat-options" placeholder="Software, Tools, Dashboards, Papers" autocomplete="off" /></label>
      <label>Keywords <span class="opt">(comma-separated)</span><input name="keywords" value="${esc((p.keywords || []).join(", "))}" placeholder="microdata, health" autocomplete="off" /></label>
    </div>
    ${knownValues().kws.length ? `<p class="kw-pick">Used before: ${knownValues().kws.map((k) => `<button type="button" class="kw" data-add-kw="${esc(k)}">${esc(k)}</button>`).join(" ")}</p>` : ""}
    <datalist id="cat-options">${knownValues().cats.map((c) => `<option value="${esc(c)}"></option>`).join("")}</datalist>
    <label>Description<textarea name="description" rows="3" placeholder="One or two sentences">${esc(p.description)}</textarea></label>
    <div class="form-row">
      <button type="submit" class="primary">${isNew ? "Add project" : "Save changes"}</button>
      <button type="button" data-act="cancel">Cancel</button>
      ${!isNew && p.source !== "manual" ? '<button type="button" data-act="reset" title="Use the name and description found automatically">Reset</button>' : ""}
    </div>
    <p class="form-error" role="alert"></p>
  </form>`;
}

function renderSummary() {
  if (!data) return;
  const visible = data.projects.filter((p) => !p.hidden).length;
  const hidden = data.projects.length - visible;
  const shown = grid.querySelectorAll(".proj:not(.editing):not(.is-hidden)").length;
  let text = "";
  if (filtersActive()) text = `${shown} of ${visible} projects`;
  else if (catsBar.hidden) text = `${visible} projects`;
  if (isAdmin && hidden) text += `${text ? ", " : ""}${hidden} hidden`;
  summary.textContent = text;
}

function render() {
  if (!data) return;
  syncSortOptions();
  renderCategories();
  renderIntro();
  document.body.classList.toggle("is-owner", isAdmin);
  const kwBox = adminBar.querySelector('[data-act="show-keywords"]');
  if (kwBox) kwBox.checked = Boolean(data.settings?.showKeywords);
  const visitsBox = adminBar.querySelector('[data-act="show-visits"]');
  if (visitsBox) visitsBox.checked = Boolean(data.settings?.showVisits);
  const shown = sorted(data.projects.filter((p) => !p.hidden && matches(p)));
  // Owner only: hidden projects, greyed, in their own section at the bottom.
  const hidden = isAdmin ? sorted(data.projects.filter((p) => p.hidden && matches(p))) : [];
  const card = (p) => (editingId === p.id ? cardForm(p) : cardView(p));
  const parts = [];
  if (editingId === "new") parts.push(cardForm(null));
  parts.push(...shown.map(card));
  if (hidden.length) {
    parts.push(`<h2 class="section-head">Hidden from visitors <span>${hidden.length}</span></h2>`);
    parts.push(...hidden.map(card));
  }
  if (!parts.length) {
    parts.push(filtersActive()
      ? `<p class="empty">No projects match. <button type="button" data-clear-all>Show all projects</button></p>`
      : '<p class="empty">Looking for projects…</p>');
  }
  grid.innerHTML = parts.join("\n");
  renderSummary();
  const input = grid.querySelector("form.editing input");
  if (input) input.focus();
}

function renderAdminBar() {
  render(); // cards gain or lose their owner tools
  if (!isAdmin) {
    adminBar.hidden = true;
    adminBar.innerHTML = "";
    return;
  }
  adminBar.hidden = false;
  adminBar.innerHTML = `
    <span class="owner">Owner mode</span>
    <button type="button" data-act="add" class="primary">Add project</button>
    <button type="button" data-act="check">Check for new projects</button>
    <button type="button" data-act="edit-intro">Edit intro</button>
    <label class="toggle"><input type="checkbox" data-act="show-visits" ${data?.settings?.showVisits ? "checked" : ""}/> Show visit counts</label>
    <label class="toggle"><input type="checkbox" data-act="show-keywords" ${data?.settings?.showKeywords ? "checked" : ""}/> Show keywords</label>
    <a class="bar-link" href="/stats.html">Visit stats</a>
    <button type="button" data-act="logout" class="quiet">Log out</button>`;
}

// ---------- owner actions ----------
async function adminAction(body) {
  const next = await api("/api/admin", { method: "POST", body });
  setData(next, { fromNetwork: false });
  localStorage.setItem(cacheKey(), JSON.stringify(data));
  render();
}

grid.addEventListener("click", async (event) => {
  const btn = event.target.closest("button[data-act]");
  if (!btn || !isAdmin) return;
  const card = btn.closest("[data-id]");
  const id = card?.dataset.id;
  const p = data.projects.find((x) => x.id === id);
  const act = btn.dataset.act;
  try {
    if (act === "edit") {
      editingId = id;
      render();
    } else if (act === "cancel") {
      editingId = null;
      render();
    } else if (act === "hide") {
      await adminAction({ action: "update", id, patch: { hidden: !p.hidden } });
    } else if (act === "feature") {
      await adminAction({ action: "update", id, patch: { featured: !p.featured } });
    } else if (act === "reset") {
      editingId = null;
      await adminAction({ action: "reset", id });
    } else if (act === "delete") {
      if (btn.dataset.confirm !== "1") {
        btn.dataset.confirm = "1";
        btn.textContent = "Sure?";
        setTimeout(() => {
          btn.dataset.confirm = "";
          btn.textContent = "Delete";
        }, 3000);
        return;
      }
      await adminAction({ action: "delete", id });
    }
  } catch (err) {
    status.textContent = String(err.message || err);
  }
});

grid.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  const values = Object.fromEntries(new FormData(form));
  const id = form.dataset.id;
  try {
    if (id === "new") await adminAction({ action: "add", project: values });
    else await adminAction({ action: "update", id, patch: values });
    editingId = null;
    render();
  } catch (err) {
    form.querySelector(".form-error").textContent = String(err.message || err);
  }
});

grid.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && editingId) {
    editingId = null;
    render();
  }
});

adminBar.addEventListener("click", async (event) => {
  const el = event.target.closest("[data-act]");
  if (!el) return;
  const act = el.dataset.act;
  if (act === "add") {
    editingId = "new";
    render();
  } else if (act === "edit-intro") {
    editingIntro = true;
    intro.hidden = false;
    renderIntro();
  } else if (act === "show-keywords") {
    try {
      await adminAction({ action: "settings", settings: { showKeywords: el.checked } });
    } catch (err) {
      status.textContent = String(err.message || err);
    }
  } else if (act === "show-visits") {
    try {
      await adminAction({ action: "settings", settings: { showVisits: el.checked } });
    } catch (err) {
      status.textContent = String(err.message || err);
    }
  } else if (act === "check") {
    await checkForNew(true);
  } else if (act === "logout") {
    localStorage.removeItem(TOKEN_KEY);
    token = "";
    isAdmin = false;
    editingId = null;
    renderAdminBar();
    await loadStored();
  }
});

// ---------- loading ----------
async function loadStored() {
  try {
    setData(await api("/api/projects"), { fromNetwork: true });
  } catch (err) {
    if (!data) summary.textContent = "Could not load projects";
    status.textContent = String(err.message || err);
  }
}

async function checkForNew(force = false) {
  status.textContent = "Checking for new projects…";
  try {
    const res = await api(`/api/refresh${force ? "?force" : ""}`, { method: "POST" });
    setData(res, { fromNetwork: true });
    const n = res.added?.length || 0;
    status.textContent = res.refreshed
      ? `Checked for new projects just now: ${n ? `${n} new` : "nothing new"}${res.unchecked ? ` (${res.unchecked} not reached in time)` : ""}.`
      : `Checked for new projects ${ago(res.refreshedAt)}.`;
    if (res.error) status.textContent += ` (${res.error})`;
  } catch (err) {
    status.textContent = `Could not check for new projects: ${err.message || err}`;
  }
}

async function unlockFromUrl() {
  // Owner link: https://melberg.app/#admin=<token>  (token is stored, then removed from the URL)
  const match = location.hash.match(/admin=([^&]+)/);
  if (match) {
    token = decodeURIComponent(match[1]);
    localStorage.setItem(TOKEN_KEY, token);
    history.replaceState(null, "", location.pathname + location.search);
  }
  if (!token) return;
  try {
    await api("/api/admin", { method: "POST", body: { action: "verify" } });
    isAdmin = true;
  } catch {
    localStorage.removeItem(TOKEN_KEY);
    token = "";
    status.textContent = "Owner token was not accepted.";
  }
}

async function start() {
  // Paint from the browser cache first (public copy is fine even for the owner).
  const cached = readCache();
  if (cached) setData(cached);

  await unlockFromUrl();
  renderAdminBar();
  if (isAdmin) {
    const adminCached = readCache();
    if (adminCached) setData(adminCached);
  }

  await loadStored();
  await checkForNew(false);
}

function clearFilters() {
  activeCategory = "";
  activeKeyword = "";
  query = "";
  filter.value = "";
  setFilterUrl();
  render();
}

intro.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    editingIntro = false;
    await adminAction({ action: "settings", settings: { intro: new FormData(event.target).get("intro") } });
    renderIntro();
  } catch (err) {
    editingIntro = true;
    status.textContent = String(err.message || err);
  }
});

intro.addEventListener("click", (event) => {
  if (event.target.closest("[data-intro-cancel]")) {
    editingIntro = false;
    renderIntro();
  }
});

catsBar.addEventListener("click", (event) => {
  const cat = event.target.closest("[data-cat]");
  if (cat) {
    activeCategory = cat.dataset.cat;
    setFilterUrl();
    render();
  } else if (event.target.closest("[data-clear-kw]")) {
    activeKeyword = "";
    setFilterUrl();
    render();
  }
});

// Keyword chips on cards (any visitor) and the "show all" button.
grid.addEventListener("click", (event) => {
  const add = event.target.closest("[data-add-kw]");
  if (add) {
    const input = add.closest("form").querySelector('input[name="keywords"]');
    const words = input.value.split(",").map((w) => w.trim()).filter(Boolean);
    if (!words.map((w) => w.toLowerCase()).includes(add.dataset.addKw)) words.push(add.dataset.addKw);
    input.value = words.join(", ");
    input.focus();
    return;
  }
  const chip = event.target.closest("[data-kw]");
  if (chip) {
    activeKeyword = activeKeyword === chip.dataset.kw ? "" : chip.dataset.kw;
    setFilterUrl();
    render();
    window.scrollTo({ top: 0, behavior: "smooth" });
  } else if (event.target.closest("[data-clear-all]")) {
    clearFilters();
  }
});

sortSelect.addEventListener("change", () => {
  sortBy = sortSelect.value;
  localStorage.setItem(SORT_KEY, sortBy);
  render();
});

// Count a visit when a project is opened (left or middle click). Owner visits are not counted.
function countVisit(event) {
  const link = event.target.closest(".proj-link");
  if (!link || isAdmin || (event.type === "auxclick" && event.button !== 1)) return;
  const id = link.closest("[data-id]")?.dataset.id;
  if (!id) return;
  const body = JSON.stringify({ id, ref: document.referrer, lang: navigator.language });
  navigator.sendBeacon("/api/click", new Blob([body], { type: "application/json" }));
}
grid.addEventListener("click", countVisit);
grid.addEventListener("auxclick", countVisit);

filter.addEventListener("input", () => {
  query = filter.value.trim().toLowerCase();
  render();
});

document.addEventListener("keydown", (event) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
  if (event.key === "/" && !typing) {
    event.preventDefault();
    filter.focus();
  } else if (event.key === "Escape" && document.activeElement === filter) {
    filter.value = "";
    query = "";
    render();
    filter.blur();
  }
});

window.addEventListener("hashchange", async () => {
  if (!/admin=/.test(location.hash)) return;
  await unlockFromUrl();
  renderAdminBar();
  await loadStored();
});

start();
