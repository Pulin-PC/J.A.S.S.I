// Which device and which page a request comes from. The server keeps everything a request starts (its questions,
// its "needs your OK" cards, its timers, its screen steps) on that device and page only (server/device.js).
const LS = { get: k => { try { return localStorage.getItem(k); } catch { return null; } } };

let who = "local";
export const setHereUser = email => { who = email || "local"; };

// One id per open page, kept across reloads of the same tab.
export const pageId = (() => {
  let p = "";
  try { p = sessionStorage.getItem("jassi.page") || ""; } catch {}
  if (!/^pg_[a-f0-9]{16}$/.test(p)) {
    p = "pg_" + [...crypto.getRandomValues(new Uint8Array(8))].map(b => b.toString(16).padStart(2, "0")).join("");
    try { sessionStorage.setItem("jassi.page", p); } catch {}
  }
  return p;
})();

// The paired device this app is (native apps only; a plain browser is just a page).
export const hereId = () => (window.jassiNative ? LS.get("jassi.device." + who) || "" : "");
// What this device's own app can do for J.A.S.S.I (server/shell.js). Empty in a browser or an older app.
const can = () => ["openApp", "navigate", "clock", "reminders", "messages"].filter(m => typeof window.jassiNative?.[m] === "function").join(",");
export const hereHeaders = () => ({ "x-here-page": pageId, ...(hereId() ? { "x-here-device": hereId() } : {}), ...(can() ? { "x-here-can": can() } : {}) });
export const eventsUrl = () => `/api/events?page=${pageId}${hereId() ? "&device=" + encodeURIComponent(hereId()) : ""}`;
