// Owner-only visit stats. Reads /api/stats with the owner token saved by the main page.
const token = localStorage.getItem("melberg_admin_token") || "";
const out = document.getElementById("out");
const daysSelect = document.getElementById("days");

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

let regionName;
try {
  regionName = new Intl.DisplayNames(["en"], { type: "region" });
} catch {
  regionName = null;
}
const countryName = (code) => (code ? regionName?.of(code) || code : "Unknown");

function countBy(list, key) {
  const m = new Map();
  for (const v of list) {
    const k = typeof key === "function" ? key(v) : v[key];
    m.set(k, (m.get(k) || 0) + 1);
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}

function rankList(entries, { label = (k) => k, limit = 10 } = {}) {
  if (!entries.length) return '<p class="rank none">No visits yet.</p>';
  const max = entries[0][1];
  const rows = entries.slice(0, limit).map(([k, n]) => `
    <li title="${n} ${n === 1 ? "visit" : "visits"}">
      <span class="label">${label(k)}</span><span class="n">${n}</span>
      <span class="bar"><i style="width:${Math.max(2, (n / max) * 100)}%"></i></span>
    </li>`);
  const rest = entries.slice(limit).reduce((s, [, n]) => s + n, 0);
  if (rest) rows.push(`<li><span class="label">Other</span><span class="n">${rest}</span></li>`);
  return `<ul class="rank">${rows.join("")}</ul>`;
}

function dayChart(visits, days) {
  const counts = new Map(countBy(visits, (v) => v.t.slice(0, 10)));
  const list = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    list.push([d, counts.get(d) || 0]);
  }
  const max = Math.max(1, ...list.map(([, n]) => n));
  const fmt = (d) => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  const bars = list.map(([d, n]) => `
    <div class="day"><i style="height:${(n / max) * 100}%"></i><span class="tip">${fmt(d)}: ${n} ${n === 1 ? "visit" : "visits"}</span></div>`).join("");
  return `<div class="days" role="img" aria-label="Visits per day">${bars}</div>
    <div class="axis"><span>${fmt(list[0][0])}</span><span>Most in a day: ${max === 1 && !visits.length ? 0 : max}</span><span>${fmt(list[list.length - 1][0])}</span></div>`;
}

function render({ days, visits, projects }) {
  const byId = new Map(projects.map((p) => [p.id, p]));
  const projectLabel = (id) => {
    const p = byId.get(id);
    return p ? `${esc(p.displayName)}<small>${esc(p.hostname)}</small>` : `<span class="none">Removed project</span>`;
  };
  const place = (v) => [v.city, countryName(v.country)].filter(Boolean).join(", ");
  const recent = [...visits].sort((a, b) => b.t.localeCompare(a.t)).slice(0, 50);
  const countries = new Set(visits.map((v) => v.country).filter(Boolean));

  out.innerHTML = `
    <div class="totals">
      <div class="total"><b>${visits.length}</b><span>visits</span></div>
      <div class="total"><b>${new Set(visits.map((v) => v.id)).size}</b><span>projects opened</span></div>
      <div class="total"><b>${countries.size}</b><span>countries</span></div>
    </div>
    <section class="panel"><h2>Visits per day</h2>${dayChart(visits, days)}</section>
    <div class="grid">
      <section class="panel"><h2>Projects</h2>${rankList(countBy(visits, "id"), { label: projectLabel, limit: 15 })}</section>
      <section class="panel"><h2>Countries</h2>${rankList(countBy(visits, "country"), { label: (c) => esc(countryName(c)) })}</section>
      <section class="panel"><h2>Came from</h2>${rankList(countBy(visits, (v) => v.ref || "Direct or unknown"), { label: esc })}</section>
      <section class="panel"><h2>Devices</h2>${rankList(countBy(visits, "device"), { label: (d) => esc(d[0].toUpperCase() + d.slice(1)) })}</section>
      <section class="panel"><h2>Browsers</h2>${rankList(countBy(visits, "browser"), { label: esc })}</section>
      <section class="panel"><h2>Operating systems</h2>${rankList(countBy(visits, "os"), { label: esc })}</section>
    </div>
    <section class="panel" style="margin-top:16px">
      <h2>Latest visits</h2>
      ${recent.length ? `<div class="scroll"><table>
        <thead><tr><th>When</th><th>Project</th><th>Where</th><th>Device</th><th>Came from</th></tr></thead>
        <tbody>${recent.map((v) => `<tr>
          <td class="when">${esc(new Date(v.t).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }))}</td>
          <td>${esc(byId.get(v.id)?.displayName || "Removed project")}</td>
          <td>${esc(place(v) || "Unknown")}</td>
          <td>${esc([v.device, v.browser, v.os].filter(Boolean).join(", "))}${v.lang ? ` <span class="msg">(${esc(v.lang)})</span>` : ""}</td>
          <td>${esc(v.ref || "Direct or unknown")}</td>
        </tr>`).join("")}</tbody></table></div>` : '<p class="msg">No visits in this period yet.</p>'}
    </section>`;
}

async function load() {
  if (!token) {
    out.innerHTML = '<p class="msg">This page is for the site owner. Open the owner link first, then come back.</p>';
    return;
  }
  out.innerHTML = '<p class="msg">Loading…</p>';
  try {
    const res = await fetch(`/api/stats?days=${daysSelect.value}`, { headers: { authorization: `Bearer ${token}` }, cache: "no-store" });
    if (res.status === 401) {
      out.innerHTML = '<p class="msg">The saved owner key was not accepted. Open the owner link again.</p>';
      return;
    }
    if (!res.ok) throw new Error(`Stats failed (${res.status})`);
    render(await res.json());
  } catch (err) {
    out.innerHTML = `<p class="msg">Could not load stats: ${esc(err.message || err)}</p>`;
  }
}

daysSelect.addEventListener("change", load);
load();
