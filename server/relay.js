// Node host: the computer's end of the relay (supabase/functions/relay, table relay_calls).
// Your phone can't reach your computer directly when it's away from home, so its request arrives as a row in
// your own corner of the database. This computer (signed in as you) hears about the row, runs the request
// through the very same api() a local page uses, and writes the answer back. The safety guard, device scope and
// approvals all apply exactly as they do locally, because it IS the local code path.
import { rt } from "./runtime.js";
import { viewerOf } from "./device.js";

const HEARTBEAT_MS = 30e3, POLL_SLOW_MS = 15e3, POLL_FAST_MS = 3e3, SOCKET_BEAT_MS = 25e3;
// What a relayed request may carry. Everything else (cookies, x-jassi-*, forwarding headers) is dropped.
const HEADERS = new Set(["authorization", "content-type", "user-agent", "x-here-page", "x-here-device", "x-here-can"]);
// Never over the relay: the brain's private line (its token never leaves this computer) and MCP.
const BLOCKED = [/^\/api\/brain\//];

// ---------------------------------------------------------------- live events for a page that can't hold a stream
// A phone page asks "anything new for me?" again and again (GET /api/events/poll) instead of keeping a line open.
// Each viewer (device + page) gets its own short queue, filled by the same bus a local page listens to, so the
// "this device only" rule is the bus's own.
const VIEWER_IDLE_MS = 2 * 60e3, QUEUE_MAX = 200;
const viewers = new Map();   // key -> { queue: [{n, type, data}], n, waiting: Set, off, seen }
function viewerFor(device, page) {
  const v = viewerOf(device, page), key = v.device + "|" + v.page;
  let w = viewers.get(key);
  if (!w) {
    w = { queue: [], n: 0, waiting: new Set(), seen: Date.now() };
    w.off = rt.bus.add({ ...v, send: msg => {
      const type = (msg.match(/^event: (.*)$/m) || [])[1], data = (msg.match(/^data: (.*)$/m) || [])[1];
      if (!type) return;
      let d = null; try { d = JSON.parse(data); } catch {}
      w.queue.push({ n: ++w.n, type, data: d });
      if (w.queue.length > QUEUE_MAX) w.queue.shift();
      for (const f of [...w.waiting]) f();
    } });
    viewers.set(key, w);
  }
  w.seen = Date.now();
  for (const [k, x] of viewers) if (x !== w && Date.now() - x.seen > VIEWER_IDLE_MS) { x.off(); viewers.delete(k); }
  return w;
}
export async function eventsPoll(query) {
  const w = viewerFor(query.get("device"), query.get("page"));
  const cursor = Number(query.get("cursor")) || 0, asked = query.get("wait");
  const wait = Math.max(0, Math.min(90, asked === null || asked === "" || !Number.isFinite(Number(asked)) ? 25 : Number(asked))) * 1000;
  const fresh = () => w.queue.filter(e => e.n > cursor);
  if (!fresh().length && wait) await new Promise(resolve => {
    const t = setTimeout(done, wait);
    w.waiting.add(done);
    function done() { clearTimeout(t); w.waiting.delete(done); resolve(); }
  });
  w.seen = Date.now();
  return { status: 200, type: "application/json", body: JSON.stringify({ cursor: w.n, events: fresh().map(({ type, data }) => ({ type, data })) }) };
}

// ---------------------------------------------------------------- one relayed request -> the local api()
export async function runCall(request, api) {
  try {
    const method = String(request?.method || "GET").toUpperCase();
    const url = new URL(String(request?.path || ""), "http://relay.local");
    if (!String(request?.path || "").startsWith("/api/") || !url.pathname.startsWith("/api/") || !["GET", "POST"].includes(method) || BLOCKED.some(b => b.test(url.pathname)))
      return { status: 403, type: "application/json", body: '{"error":"forbidden"}' };
    const headers = {};
    for (const [k, v] of Object.entries(request.headers && typeof request.headers === "object" ? request.headers : {}))
      if (HEADERS.has(k.toLowerCase()) && typeof v === "string") headers[k.toLowerCase()] = v.slice(0, 4000);
    if (url.pathname === "/api/events/poll") return await eventsPoll(url.searchParams);
    if (url.pathname === "/api/events") return { status: 400, type: "application/json", body: '{"error":"use /api/events/poll"}' };
    const r = await api(method, url.pathname, method === "POST" ? String(request.body || "") : "", headers, url.searchParams);
    if (!r) return { status: 404, type: "application/json", body: '{"error":"not found"}' };
    return { status: r.status, type: r.type, body: typeof r.body === "string" ? r.body : String(r.body ?? "") };
  } catch (e) {
    return { status: 500, type: "application/json", body: JSON.stringify({ ok: false, say: "Server error: " + e.message }) };
  }
}

// ---------------------------------------------------------------- the worker: hear about rows, answer them
// account: server/account.js. me: this computer as a device { id, platform, name }.
export function makeRelay({ account, api, me, WebSocketImpl = globalThis.WebSocket, log = () => {} }) {
  let on = false, socket = null, live = false, beat = null, pulse = null, poller = null, ref = 0, retry = 1000;
  const busy = new Set();   // call ids being worked on (a row can be announced twice: by the socket and by a check)

  async function answer(row) {
    if (!row?.id || busy.has(row.id) || row.response) return;
    busy.add(row.id);
    try {
      const response = await runCall(row.request, api);
      const r = await account.db(`relay_calls?id=eq.${row.id}`, { method: "PATCH", body: JSON.stringify({ response, done_at: new Date().toISOString() }) });
      if (!r.ok) log("relay: couldn't send an answer (" + r.status + ")");
    } catch (e) { log("relay: " + e.message); }
    finally { busy.delete(row.id); }
  }
  // Ask the database directly for anything waiting: the safety net under the live line.
  async function check() {
    if (!on || !account.signedIn) return;
    try {
      const r = await account.db("relay_calls?response=is.null&select=id,request&order=created_at.asc&limit=20");
      if (r.ok) for (const row of await r.json()) answer(row);
    } catch {}
  }
  // "This computer is on": the relay function refuses at once when no computer has checked in lately.
  async function heartbeat() {
    if (!on || !account.signedIn) return;
    try {
      const now = new Date().toISOString();
      // Already registered: just say "still here". First time: add this computer to the person's devices.
      const r = await account.db(`devices?id=eq.${encodeURIComponent(me.id)}&select=id`, { method: "PATCH", headers: { prefer: "return=representation" }, body: JSON.stringify({ name: me.name, last_seen: now }) });
      if (r.ok && (await r.json()).length) return;
      const made = await account.db("devices", { method: "POST", headers: { prefer: "return=minimal" }, body: JSON.stringify({ id: me.id, kind: "computer", platform: me.platform, name: me.name, last_seen: now }) });
      if (!made.ok) log("relay: couldn't register this computer (" + made.status + ")");
    } catch (e) { log("relay: " + e.message); }
  }

  async function connect() {
    if (!on || !account.signedIn || !WebSocketImpl) return;
    let tok; try { tok = await account.token(); } catch { return again(); }
    const topic = "realtime:relay-" + account.user.id;
    const ws = socket = new WebSocketImpl(`${account.url.replace(/^http/, "ws")}/realtime/v1/websocket?apikey=${encodeURIComponent(account.key)}&vsn=1.0.0`);
    const send = (event, payload, t = topic) => { try { ws.send(JSON.stringify({ topic: t, event, payload, ref: String(++ref) })); } catch {} };
    ws.onopen = () => {
      send("phx_join", { config: { broadcast: { ack: false, self: false }, presence: { key: "" },
        postgres_changes: [{ event: "INSERT", schema: "public", table: "relay_calls", filter: "user_id=eq." + account.user.id }] }, access_token: tok });
      beat = setInterval(async () => {
        send("heartbeat", {}, "phoenix");
        try { const t = await account.token(); if (t !== tok) { tok = t; send("access_token", { access_token: t }); } } catch {}
      }, SOCKET_BEAT_MS);
    };
    ws.onmessage = ev => {
      let m; try { m = JSON.parse(typeof ev.data === "string" ? ev.data : String(ev.data)); } catch { return; }
      if (m.event === "phx_reply" && m.topic === topic && m.payload?.status === "ok" && !live) { live = true; retry = 1000; log("relay: listening"); check(); }
      if (m.event === "postgres_changes" && m.payload?.data?.type === "INSERT") answer(m.payload.data.record);
      if (m.event === "phx_error" || m.event === "phx_close") { try { ws.close(); } catch {} }
    };
    ws.onclose = ws.onerror = () => { if (socket !== ws) return; socket = null; live = false; clearInterval(beat); again(); };
  }
  function again() { if (on) setTimeout(connect, retry = Math.min(retry * 2, 30000)); }

  function start() {
    if (on) return; on = true;
    heartbeat(); pulse = setInterval(heartbeat, HEARTBEAT_MS);
    connect();
    const tick = () => { check(); poller = setTimeout(tick, live ? POLL_SLOW_MS : POLL_FAST_MS); };
    tick();
  }
  function stop() {
    on = false; live = false;
    clearInterval(pulse); clearInterval(beat); clearTimeout(poller);
    try { socket?.close(); } catch {} socket = null;
  }
  return { start, stop, check, get live() { return live; }, get on() { return on; } };
}
