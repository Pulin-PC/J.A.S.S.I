// What happens in the app, for your own event log (server/eventlog.js): what J.A.S.S.I heard, what it said,
// whether you cut it off, and what broke. Events are batched and sent every few seconds, and when the page hides.
// Every request you make gets a turn id, sent with the app's server calls too (header x-turn), so one turn reads end to end.
const q = [];
let timer = 0, turn = "";
const id = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

export const newTurn = () => (turn = "t" + id());
export const turnId = () => turn;

export function trace(kind, data = {}) {
  q.push({ ts: Date.now(), kind, turn, ...data });
  if (q.length >= 20 || kind === "heard" || kind === "said") flush();   // what was said goes to the log (and Memory) at once
  else if (!timer) timer = setTimeout(flush, 3000);
}

export function flush(leaving = false) {
  clearTimeout(timer); timer = 0;
  while (q.length) {
    const body = JSON.stringify({ events: q.splice(0, 50) });
    if (leaving && navigator.sendBeacon?.("/api/log", new Blob([body], { type: "application/json" }))) continue;
    fetch("/api/log", { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: true }).catch(() => {});
  }
}

addEventListener("pagehide", () => flush(true));
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flush(true); });
addEventListener("error", e => trace("error", { where: "page", message: String(e.message || ""), at: `${String(e.filename || "").split("/").pop()}:${e.lineno || 0}` }));
addEventListener("unhandledrejection", e => trace("error", { where: "promise", message: String(e.reason?.message || e.reason || "") }));
