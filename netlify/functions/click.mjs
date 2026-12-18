// POST /api/click { id, ref, lang } — log a visit to a project (sent with navigator.sendBeacon).
// Keeps only coarse, anonymous details: time, country/city, device, browser, OS, language and
// the site the visitor came from. No IP address and no full user-agent string are stored.
import { loadState, mergedProjects, addClick } from "../lib/state.mjs";

function device(ua) {
  if (/bot|crawl|spider|preview/i.test(ua)) return "bot";
  if (/ipad|tablet/i.test(ua)) return "tablet";
  if (/mobi|iphone|android/i.test(ua)) return "mobile";
  return "desktop";
}

function browser(ua) {
  if (/edg\//i.test(ua)) return "Edge";
  if (/firefox|fxios/i.test(ua)) return "Firefox";
  if (/chrome|crios/i.test(ua)) return "Chrome";
  if (/safari/i.test(ua)) return "Safari";
  return "Other";
}

function os(ua) {
  if (/iphone|ipad|ios/i.test(ua)) return "iOS";
  if (/android/i.test(ua)) return "Android";
  if (/mac os/i.test(ua)) return "macOS";
  if (/windows/i.test(ua)) return "Windows";
  if (/linux/i.test(ua)) return "Linux";
  return "Other";
}

function refHost(ref) {
  try {
    return ref ? new URL(ref).hostname.replace(/^www\./, "") : "";
  } catch {
    return "";
  }
}

export default async (req, context) => {
  if (req.method !== "POST") return new Response(null, { status: 405 });
  let body;
  try {
    body = await req.json();
  } catch {
    return new Response(null, { status: 400 });
  }
  const id = String(body.id || "");
  const state = await loadState();
  if (!mergedProjects(state).some((p) => p.id === id)) return new Response(null, { status: 404 });

  const ua = req.headers.get("user-agent") || "";
  const kind = device(ua);
  if (kind === "bot") return new Response(null, { status: 204 });

  await addClick({
    t: new Date().toISOString(),
    id,
    country: context.geo?.country?.code || "",
    city: context.geo?.city || "",
    device: kind,
    browser: browser(ua),
    os: os(ua),
    lang: String(body.lang || "").slice(0, 12),
    ref: refHost(String(body.ref || "")).slice(0, 80),
  });
  return new Response(null, { status: 204 });
};

export const config = { path: "/api/click" };
