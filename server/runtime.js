// Host-neutral runtime. The tools, brain and MCP code only talk to `rt`, so the same code runs in
// Node (server/store.js fills rt) and on Cloudflare (worker/index.js: one Durable Object per user fills rt).
// On Cloudflare several users' objects can share one isolate, so `rt` resolves per request through
// AsyncLocalStorage: withRt(userRuntime, fn) - nothing leaks between users.
import { AsyncLocalStorage } from "node:async_hooks";

export const TZ = "Asia/Kolkata";

const als = new AsyncLocalStorage();
const base = {
  demo: null,        // data/demo.json
  state: null,       // see freshState()
  save() {},
  spentToday() { return 0; },
  addSpent() {},
  approvals: null,   // makeApprovals(bus)
  bus: null,         // makeBus()
  diary() {},        // write one diary entry
  readDiary() { return []; },  // [{file, text}] for recent days
  diaryToday() { return []; },
  logAdd() {},       // event log (server/eventlog.js): store cleaned events
  logRead() { return []; },    // newest first: ({ limit }) -> [{ts, kind, turn, data}]
  logClear() {},
  runScript: null,   // free-form Code Mode (server/sandbox.js), set by each host
  google: null,      // real Google Calendar / Gmail (Cloudflare, when connected)
  deviceHub: null,   // makeDeviceHub(): the line to the native apps for screen control (server/device.js)
  me: { name: "You", role: "owner" },
  host: "node",
};
export const rt = new Proxy(base, {
  get(t, k) { const s = als.getStore(); return s && k in s ? s[k] : t[k]; },
  set(t, k, v) { const s = als.getStore(); (s || t)[k] = v; return true; },
});
export const withRt = (ctx, fn) => als.run(ctx, fn);

export const today = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });           // YYYY-MM-DD
export const clock = () => new Date().toLocaleTimeString("en-GB", { timeZone: TZ, hour12: false }); // HH:MM:SS
export const hhmm = ts => new Date(ts).toLocaleTimeString("en-IN", { timeZone: TZ, hour: "numeric", minute: "2-digit", hour12: true });

export const DEFAULT_SETTINGS = { apps: {}, autoPayUnder: 5000, dailyCap: 10000 };
export const freshState = () => ({ spent: { date: today(), amount: 0 }, payments: [], events: [], timers: [], outbox: [], sent: [], cancelled: [], lastOrder: null, orders: [],
  settings: { ...DEFAULT_SETTINGS, apps: {} }, onboarded: false });

// ---------------------------------------------------------------- who may see what
// Every request runs as one device and one page (server/device.js sets the resolver). What a request starts belongs
// to it: its "needs your OK" card, its action cards, its timers. A paired device sees only its own; a plain browser
// page sees only its own. Only things nobody asked from a device (your own AI app through /mcp) go to every page.
let scopeOf = () => ({ device: "", page: "" });
export const setScopeOf = f => { scopeOf = f; };
export const hereScope = () => scopeOf();
export function sees(viewer = {}, to) {
  if (!to || (!to.device && !to.page)) return true;
  return to.device ? viewer.device === to.device : viewer.page === to.page;
}
// Started by a request, so shown only where it was asked. Everything else (diary, calendar, brain on/off) is the account's.
const SCOPED = new Set(["action", "approval", "approval_done", "codemode", "thinking", "timer", "report"]);

// ---------------------------------------------------------------- live event bus
export function makeBus() {
  const clients = new Set();   // each: { send(text), device?, page? } -> send returns false when the client is gone
  return {
    add(c) { clients.add(c); return () => clients.delete(c); },
    emit(type, data, to) {
      if (to === undefined && SCOPED.has(type)) to = scopeOf();
      const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
      for (const c of clients) {
        if (!sees(c, to)) continue;
        try { if (c.send(msg) === false) clients.delete(c); } catch { clients.delete(c); }
      }
    },
    get size() { return clients.size; },
  };
}

// ---------------------------------------------------------------- approvals ("needs your OK")
export function makeApprovals(bus) {
  const pending = new Map();
  let seq = 0;
  return {
    // `always`: this question can be answered "yes, always" (never for money or for a message to other people);
    // `onAlways` runs when it is, before the answer goes back.
    request({ level, title, detail, tool, args, origin, reason, onId, edit, always = false, onAlways = null }) {
      const id = "ok_" + (++seq) + "_" + Date.now().toString(36);
      onId?.(id);
      // `edit`: the fields you may change on the card before saying yes (an email); you get longer to read it.
      const item = { id, level, title, detail, tool, args, origin, reason, at: Date.now(), timeoutMs: edit ? 300000 : 60000, ...(edit ? { edit } : {}), ...(always && level === "confirm" ? { always: true } : {}) };
      const to = scopeOf();   // asked here: only here can see it or answer it
      return new Promise(resolve => {
        const finish = (yes, why) => {
          if (!pending.has(id)) return;
          clearTimeout(timer); pending.delete(id);
          bus.emit("approval_done", { id, yes, why }, to);
          resolve(yes);
        };
        const timer = setTimeout(() => finish(false, "timed out"), item.timeoutMs);
        pending.set(id, { item, finish, to, onAlways });
        bus.emit("approval", item, to);
      });
    },
    // `from`: the device and page answering. Another device's question can't be answered from here (a test or the
    // server itself answers without one).
    answer(id, yes, why, from, edits, always = false) {
      const p = pending.get(id);
      if (!p || (from && !sees(from, p.to))) return false;
      if (yes && always && p.item.always) try { p.onAlways?.(); } catch {}
      if (yes && p.item.edit && edits) for (const k of Object.keys(p.item.edit)) if (typeof edits[k] === "string") p.item.args[k] = edits[k].slice(0, 20000);
      p.finish(!!yes, why || (yes ? "approved" : "declined"));
      return true;
    },
    list(viewer) { return [...pending.values()].filter(p => !viewer || sees(viewer, p.to)).map(p => p.item); },
  };
}

// ---------------------------------------------------------------- diary as Obsidian-style markdown
export const diaryHeader = () => `---\ntype: jassi-diary\ndate: ${today()}\ntags: [jassi, diary]\n---\n# J.A.S.S.I diary · ${today()}\n`;

export function diaryEntry(entry) {
  const time = clock();
  const lines = [`\n## ${time} · ${entry.title}`, `- tool: \`${entry.tool}\``, `- asked by: ${entry.origin}`,
    `- decision: ${entry.decision}${entry.reason ? " (" + entry.reason + ")" : ""}`];
  if (entry.result) lines.push(`- result: ${entry.result}`);
  return { md: lines.join("\n") + "\n", item: { time, ts: Date.now(), ...entry } };
}

export function parseDiary(text) {
  const out = [];
  for (const block of String(text || "").split("\n## ").slice(1)) {
    const [head, ...rest] = block.split("\n");
    const [time, ...title] = head.split(" · ");
    const get = k => (rest.find(l => l.startsWith(`- ${k}: `)) || "").slice(k.length + 4);
    out.push({ time, title: title.join(" · "), tool: get("tool").replace(/`/g, ""), origin: get("asked by"),
      decision: get("decision").split(" (")[0], result: get("result") });
  }
  return out.reverse();
}
