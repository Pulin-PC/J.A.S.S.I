// One person's event log: what J.A.S.S.I heard, what it said and whether you cut it off, what it did and how long
// each part took, and what broke. It is for debugging and, with consent, for making J.A.S.S.I better.
// Each host keeps it in that person's own space (Cloudflare: the Durable Object's SQLite; Node: data/log/*.jsonl)
// and fills rt.logAdd / rt.logRead / rt.logClear. Text only: no audio is ever stored here.
import { rt } from "./runtime.js";

export const KINDS = new Set([
  "session",     // the app opened: platform, shell version, voice settings
  "heard",       // the final words of one request, where they came from, how long you spoke
  "said",        // what J.A.S.S.I started saying, and how long after you finished
  "speech_end",  // how that speech ended: done, cut (you interrupted), replaced (it said something new)
  "ask", "step", "tool", "run", "approve",   // server calls: input, result, time taken
  "action",      // a diary entry: the safety guard's decision on one tool call
  "error",       // anything that broke: page errors, microphone, speech to text
]);
export const KEEP_DAYS = 90, KEEP_ROWS = 50000;
const MAX_TEXT = 2000, MAX_KEYS = 24, MAX_BATCH = 50, DAY = 86400e3;

const clip = v => typeof v === "string" ? v.slice(0, MAX_TEXT)
  : typeof v === "number" ? (Number.isFinite(v) ? v : null)
  : typeof v === "boolean" || v === null ? v
  : undefined;

// Anything sent in becomes { ts, kind, turn, data } with plain values only, or null when it isn't a log event.
export function cleanEvent(e, now = Date.now()) {
  if (!e || typeof e !== "object" || !KINDS.has(e.kind)) return null;
  const ts = Number.isFinite(e.ts) && Math.abs(e.ts - now) < DAY ? Math.round(e.ts) : now;
  const turn = typeof e.turn === "string" && /^[\w-]{1,40}$/.test(e.turn) ? e.turn : "";
  const data = {};
  for (const [k, v] of Object.entries(e)) {
    if (k === "ts" || k === "kind" || k === "turn" || !/^\w{1,32}$/.test(k) || Object.keys(data).length >= MAX_KEYS) continue;
    const c = clip(v);
    if (c !== undefined) data[k] = c;
  }
  return { ts, kind: e.kind, turn, data };
}
export const cleanBatch = list => (Array.isArray(list) ? list.slice(0, MAX_BATCH) : []).map(e => cleanEvent(e)).filter(Boolean);

// The switch in settings: on unless the person turned it off.
export const keeping = () => rt.state?.settings?.keepLog !== false;

// Record events from the server side. Never throws: a broken log must never break what J.A.S.S.I is doing.
export function record(events) {
  if (!keeping()) return 0;
  try { const list = cleanBatch(events); if (list.length) rt.logAdd(list); return list.length; } catch { return 0; }
}

// What a call's answer says, in a few fields (never whole results: they can be large).
export function outcome(r) {
  if (!r || typeof r !== "object") return {};
  const o = { ok: r.ok, level: r.level, say: r.say, tool: r.tool };
  if (Array.isArray(r.results)) o.steps = r.results.length;
  if (r.error) o.error = String(r.error);
  return o;
}

// Run one server call and log it with its input, outcome and time taken.
export async function logged(kind, headers, input, fn) {
  const t = Date.now();
  try {
    const r = await fn();
    record([{ kind, turn: headers?.["x-turn"], ms: Date.now() - t, ...input, ...outcome(r) }]);
    return r;
  } catch (e) {
    record([{ kind, turn: headers?.["x-turn"], ms: Date.now() - t, ...input, ok: false, error: String(e?.message || e) }]);
    throw e;
  }
}

// One event per line, oldest first: the file to read, grep, or feed to training.
export const toJsonl = events => events.map(e => JSON.stringify({ ts: e.ts, time: new Date(e.ts).toISOString(), kind: e.kind, turn: e.turn, ...e.data })).join("\n") + (events.length ? "\n" : "");

// Keep it in memory (tests, and a host without storage).
export function memoryLog() {
  let rows = [];
  return {
    logAdd: list => { rows.push(...list); if (rows.length > KEEP_ROWS) rows = rows.slice(-KEEP_ROWS); },
    logRead: ({ limit = 200 } = {}) => rows.slice(-limit).reverse(),
    logClear: () => { rows = []; },
  };
}
