// melberg.app project list.
// 1. Paint at once from the copy cached in this browser (localStorage).
// 2. Fetch the stored list from /api/projects (one fast read) and repaint if it changed.
// 3. Ask /api/refresh to look for new projects (GitHub + subdomain checks); the server
//    throttles this, so most visits return immediately.
// Owner mode (token in localStorage) adds hover controls to edit, hide, feature, add, delete.

const CACHE_KEY = "melberg_projects_v2";
const TOKEN_KEY = "melberg_admin_token";
const SHOW_HIDDEN_KEY = "melberg_show_hidden";

const grid = document.getElementById("projectGrid");
const summary = document.getElementById("summary");
const status = document.getElementById("status");
const adminBar = document.getElementById("adminBar");

let token = localStorage.getItem(TOKEN_KEY) || "";
let isAdmin = false;
let showHidden = localStorage.getItem(SHOW_HIDDEN_KEY) === "1";
let data = null; // { projects, refreshedAt, updatedAt }
let editingId = null; // id of card being edited, "new" for the add form
let highlight = new Set();
let firstPaint = true;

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
  const changed = JSON.stringify(next.projects) !== JSON.stringify(data?.projects);
  data = { projects: next.projects, refreshedAt: next.refreshedAt, updatedAt: next.updatedAt };
  if (fromNetwork) localStorage.setItem(cacheKey(), JSON.stringify(data));
  if (changed) render();
  else renderSummary();
}

// ---------- rendering ----------
function cardView(p) {
  const classes = ["card"];
  if (p.featured) classes.push("featured");
  if (p.hidden) classes.push("is-hidden");
  if (highlight.has(p.id)) classes.push("is-new");
  if (firstPaint) classes.push("animate");

  const badges = [
    p.featured ? '<span class="badge featured">Featured</span>' : "",
    highlight.has(p.id) ? '<span class="badge new">New</span>' : "",
    p.hidden ? '<span class="badge">Hidden</span>' : "",
  ].join("");

  const tools = isAdmin
    ? `<div class="tools" role="toolbar" aria-label="Edit ${esc(p.displayName)}">
        <button data-act="edit" title="Edit text and link">Edit</button>
        <button data-act="hide" title="${p.hidden ? "Show on the page again" : "Hide from visitors"}">${p.hidden ? "Unhide" : "Hide"}</button>
        <button data-act="feature" title="Pin to the top">${p.featured ? "Unpin" : "Pin"}</button>
        ${p.source === "manual" ? '<button data-act="delete" class="danger" title="Delete this manual entry">Delete</button>' : ""}
      </div>`
    : "";

  return `<article class="${classes.join(" ")}" data-id="${esc(p.id)}">
    ${tools}
    <p class="badges">${badges}</p>
    <h2>${esc(p.displayName)}</h2>
    <p class="host">${esc(p.hostname || p.url)}</p>
    <p class="desc">${esc(p.description || "")}</p>
    <a class="open" href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">Open project</a>
  </article>`;
}

function cardForm(p) {
  const isNew = !p;
  p = p || { displayName: "", url: "", description: "" };
  return `<form class="card editing" data-id="${isNew ? "new" : esc(p.id)}">
    <h2>${isNew ? "Add a project" : "Edit project"}</h2>
    <label>Name<input name="displayName" value="${esc(p.displayName)}" placeholder="My project" /></label>
    <label>URL<input name="url" value="${esc(p.url)}" placeholder="https://example.com" required /></label>
    <label>Description<textarea name="description" rows="3">${esc(p.description)}</textarea></label>
    <div class="form-row">
      <button type="submit" class="primary">${isNew ? "Add" : "Save"}</button>
      <button type="button" data-act="cancel">Cancel</button>
      ${!isNew && p.source === "github" ? '<button type="button" data-act="reset" title="Back to the GitHub name and description">Reset</button>' : ""}
    </div>
    <p class="form-error"></p>
  </form>`;
}

function renderSummary() {
  if (!data) return;
  const visible = data.projects.filter((p) => !p.hidden).length;
  const hidden = data.projects.length - visible;
  summary.textContent = `${visible} projects` + (isAdmin && hidden ? ` · ${hidden} hidden` : "");
}

function render() {
  if (!data) return;
  const list = data.projects.filter((p) => showHidden || !p.hidden);
  const parts = [];
  if (editingId === "new") parts.push(cardForm(null));
  for (const p of list) parts.push(editingId === p.id ? cardForm(p) : cardView(p));
  if (!parts.length) parts.push('<article class="card"><h2>No projects yet</h2><p class="desc">Checking for projects…</p></article>');
  grid.innerHTML = parts.join("\n");
  firstPaint = false;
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
    <button type="button" data-act="add">+ Add project</button>
    <label class="toggle"><input type="checkbox" data-act="show-hidden" ${showHidden ? "checked" : ""}/> Show hidden</label>
    <button type="button" data-act="check">Check for new now</button>
    <button type="button" data-act="logout">Log out</button>`;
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
  } else if (act === "show-hidden") {
    showHidden = el.checked;
    localStorage.setItem(SHOW_HIDDEN_KEY, showHidden ? "1" : "0");
    render();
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
    // Mark newly found projects, except on the very first fill of an empty list.
    if (data?.projects.length) for (const id of res.added || []) highlight.add(id);
    setData(res, { fromNetwork: true });
    const n = res.added?.length || 0;
    status.textContent = res.refreshed
      ? `Checked just now${n ? ` · ${n} new` : " · nothing new"}${res.unchecked ? ` · ${res.unchecked} not reached in time` : ""}.`
      : `Last checked ${ago(res.refreshedAt)}.`;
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

window.addEventListener("hashchange", async () => {
  if (!/admin=/.test(location.hash)) return;
  await unlockFromUrl();
  renderAdminBar();
  await loadStored();
});

start();
