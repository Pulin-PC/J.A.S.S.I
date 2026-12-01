// What J.A.S.S.I is doing right now, one step at a time, for the screen that asked (public/activity.js).
// While the thinking brain works on a request, every real step is kept here in order:
//   - a search or a page it reads on the web (told to us by the brain bridge: POST /api/brain/progress)
//   - each J.A.S.S.I tool it uses, when it starts and how it ends (the "action" events every tool call already sends)
//   - the moment it stops to wait for your OK (the "approval" events)
// and, for each step, the People and Apps notes of your memory (the Obsidian vault) that step touches.
//
//   GET  /api/activity?run=<id>&after=<n>  -> { id, text, at, done, n, steps: [{ i, state, label, detail, say, mem }] }   only for the device or page that asked
//        (n counts every change; a step that changed is sent again under its own number i)
//   POST /api/brain/progress {id, name, input}   (brain token)  -> a step the brain is doing inside itself
//
// It only listens. It never changes an event, an approval or an answer; if anything here fails, the request goes on.
import { rt, hereScope } from "./runtime.js";
import { viewerOf } from "./device.js";
import { tokenOk, bearer } from "./brain.js";
import { personOf, appOf } from "./vault.js";
import { graph } from "./memory.js";

const J = (status, body) => ({ status, type: "application/json", body: JSON.stringify(body) });
const cut = (s, n) => { s = String(s ?? "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s; };
const keyOf = to => (to?.device ? "d:" + to.device : to?.page ? "p:" + to.page : "");
const KEEP_MS = 10 * 60e3, MAX_STEPS = 60;

// What the brain does inside itself, in plain words. Anything not listed is shown by its own name.
const INSIDE = {
  WebSearch: i => ["Searching the web", i?.query],
  WebFetch: i => ["Reading a page", hostOf(i?.url)],
  ToolSearch: () => ["Finding the right tool", ""],
  TodoWrite: () => ["Planning the steps", ""],
};
const hostOf = u => { try { return new URL(String(u)).hostname.replace(/^www\./, ""); } catch { return ""; } };

export function makeActivity({ memory = graph } = {}) {
  const runs = new Map();   // "d:<device>" or "p:<page>" -> the newest request asked there
  const byId = new Map();   // question id -> its run

  function begin(id, to) {
    const key = keyOf(to);
    if (!id || !key) return null;
    for (const [k, r] of runs) if (Date.now() - r.at > KEEP_MS) { runs.delete(k); byId.delete(r.id); }
    const old = runs.get(key);
    if (old) { settle(old); byId.delete(old.id); }
    const run = { id, key, at: Date.now(), text: "", n: 0, count: 0, steps: [], ended: false };
    runs.set(key, run); byId.set(id, run);
    return run;
  }
  const live = run => !!run && !run.ended && rt.brainCtx?.id === run.id;
  const current = to => { const r = runs.get(keyOf(to)); return live(r) ? r : null; };

  function add(run, step) {
    closeInside(run);
    if (run.steps.length >= MAX_STEPS) run.steps.shift();
    const s = { i: ++run.count, at: Date.now(), state: "run", label: "", detail: "", say: "", tool: "", mem: [], ...step, rev: ++run.n };
    run.steps.push(s);
    return s;
  }
  // Every change gets the next number, so the page asks only for what is new.
  const touch = (run, s, change) => { Object.assign(s, change); s.rev = ++run.n; };
  // A step inside the brain (a search) has no "finished" of its own: it is over when the next thing starts.
  // (Two searches started together are both still running: only what began a moment earlier is over.)
  function closeInside(run) { const now = Date.now(); for (const s of run.steps) if (s.kind === "inside" && s.state === "run" && now - s.at > 500) touch(run, s, { state: "ok" }); }
  function settle(run) {
    if (run.ended) return;
    run.ended = true;
    for (const s of run.steps) if (s.state === "run" || s.state === "ask") touch(run, s, { state: s.kind === "inside" ? "ok" : "stop" });
  }

  // The notes of your memory this step touches: the person and the app it names, when the vault really has them.
  function memoryOf(title, tool) {
    try {
      const g = memory();
      const want = [["person", personOf(title)], ["app", appOf(title, tool)]].filter(([, name]) => name);
      const out = [];
      for (const [group, name] of want) {
        const low = name.toLowerCase();
        const i = g.nodes.findIndex(x => x.g === group && (x.name.toLowerCase() === low || x.name.toLowerCase().startsWith(low + " ")));
        if (i < 0) continue;
        const near = g.links.filter(l => l[0] === i || l[1] === i).sort((a, b) => b[2] - a[2]).slice(0, 3)
          .map(l => g.nodes[l[0] === i ? l[1] : l[0]]).map(x => ({ id: x.id, name: x.name, g: x.g }));
        out.push({ id: g.nodes[i].id, name: g.nodes[i].name, g: group, near });
      }
      return out;
    } catch { return []; }
  }

  // ---------------------------------------------------------------- what we hear
  function onEvent(type, data, to) {
    if (type === "thinking") return void begin(data?.id, to);
    const run = current(to);
    if (!run || !data) return;
    if (type === "action" && data.via === "brain") {
      if (data.phase === "start") return void add(run, { kind: "tool", act: data.id, tool: data.tool, label: cut(data.title || data.tool, 90), mem: memoryOf(data.title, data.tool) });
      const s = run.steps.find(x => x.act === data.id) || add(run, { kind: "tool", act: data.id, tool: data.tool, label: cut(data.title || data.tool, 90), mem: memoryOf(data.title, data.tool) });
      return touch(run, s, { state: data.ok ? "ok" : data.declined ? "no" : "bad", say: cut(data.say, 160) });
    }
    if (type === "approval") {
      const s = [...run.steps].reverse().find(x => x.kind === "tool" && x.state === "run" && x.tool === data.tool);
      if (s) touch(run, s, { state: "ask", ask: data.id });
    }
    if (type === "approval_done") {
      const s = run.steps.find(x => x.ask === data.id && x.state === "ask");
      if (s) touch(run, s, { state: data.yes ? "run" : "no" });
    }
  }
  function progress(b) {
    const run = byId.get(String(b?.id || ""));
    const name = String(b?.name || "");
    if (!live(run) || !name || name.startsWith("mcp__jassi__")) return false;   // J.A.S.S.I's own tools report themselves
    const [label, detail] = (INSIDE[name] || (() => [name.replace(/^mcp__/, "").replace(/_+/g, " "), ""]))(b.input && typeof b.input === "object" ? b.input : {});
    add(run, { kind: "inside", tool: name, label, detail: cut(detail, 120) });
    return true;
  }

  // ---------------------------------------------------------------- hooks: listen to the events and the question, change nothing
  function attach() {
    const bus = rt.bus, emit = bus.emit.bind(bus);
    bus.emit = (type, data, to) => {
      if (type === "thinking" || type === "action" || type === "approval" || type === "approval_done") {
        try { onEvent(type, data, to === undefined ? hereScope() : to); } catch (e) { console.log("  [activity]", e.message); }
      }
      return emit(type, data, to);
    };
    const link = rt.brainLink, send = link?.send;
    if (send) link.send = q => {
      try { const run = byId.get(q?.id); if (run) run.text = cut(String(q.text || "").split("\n").filter(l => l.trim() && !l.startsWith("[")).join(" "), 300); } catch {}
      return send(q);
    };
    return api;
  }

  function read(viewer, runId, after) {
    const mine = [runs.get(viewer.device ? "d:" + viewer.device : ""), runs.get(viewer.page ? "p:" + viewer.page : "")].filter(Boolean).sort((a, b) => b.at - a.at)[0];
    if (!mine) return { id: "", done: true, n: 0, steps: [] };
    if (!live(mine)) settle(mine);
    const since = runId === mine.id ? after : 0;
    return { id: mine.id, text: mine.text, at: mine.at, done: mine.ended, n: mine.n,
      steps: mine.steps.filter(s => s.rev > since).map(({ act, ask, rev, ...s }) => ({ ...s, wait: !!ask && s.state === "ask" })) };
  }

  function route(method, pathname, bodyText, headers = {}, query = null) {
    if (method === "GET" && pathname === "/api/activity") {
      const viewer = viewerOf(headers["x-here-device"], headers["x-here-page"]);
      return J(200, read(viewer, String(query?.get?.("run") || ""), Number(query?.get?.("after")) || 0));
    }
    if (method === "POST" && pathname === "/api/brain/progress") {
      if (!tokenOk(bearer(headers))) return J(401, { ok: false });
      let b = {}; try { b = JSON.parse(bodyText || "{}"); } catch {}
      return J(200, { ok: progress(b) });
    }
    return null;
  }

  const api = { attach, route, onEvent, progress, read, begin };
  return api;
}

export const attach = opts => makeActivity(opts).attach();
