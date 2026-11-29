// J.A.S.S.I's own Code Mode engine. Same mechanism as Cloudflare's Code Mode, built here so it runs on any plan and
// on your own computer:
//   1. the AI gets a typed API (types.js turns each tool's JSON schema into TypeScript),
//   2. it writes one async JavaScript function that calls namespaces like `blender.run_python({...})`,
//   3. the code runs in an isolated JavaScript engine (QuickJS compiled to WebAssembly) that has NO fetch, sockets,
//      files, timers, imports or host objects. Its only way out is one message channel: a namespace call becomes
//      JSON text sent to the host, the host checks it (known namespace + tool, size limits) and runs the real tool,
//      and only JSON text comes back. No host object or function ever enters the sandbox.
//   4. limits: memory, stack, CPU per slice of sandbox work, total time, number of calls, size of every message,
//      and size of the output. When the run ends (or times out) the channel closes and late calls are refused.
// The engine is a fresh runtime per script: nothing is shared between runs.
import { newQuickJSWASMModuleFromVariant } from "quickjs-emscripten-core";
import variant from "@jitl/quickjs-wasmfile-release-sync";

export const LIMITS = {
  memoryBytes: 32 * 1024 * 1024,   // the sandbox's whole heap
  stackBytes: 512 * 1024,
  sliceMs: 1500,                   // longest the sandbox may compute without waiting on a tool (stops `while(true){}`)
  // The engine checks in every few thousand instructions (~2-3 times per millisecond of pure computing). On
  // Cloudflare the clock stands still while code computes, so time alone can't stop a loop there: this budget can.
  sliceTicks: 400,                 // check-ins per slice of sandbox work (~0.15 s)
  totalTicks: 4000,                // check-ins per script
  totalMs: 120000,                 // the whole script, tool waits included
  maxCalls: 60,                    // tool calls per script
  maxArgBytes: 100000,             // one call's input
  maxResultBytes: 60000,           // one call's answer as the sandbox sees it (bigger ones are cut, like Code Mode's truncateResponse)
  maxCodeBytes: 50000,
  maxLogLines: 100,
  maxReturnBytes: 60000,
};

let enginePromise = null;
let engineVariant = variant;
// Cloudflare Workers can't read the .wasm file at run time: the Worker imports it and hands it over (worker/index.js).
export function useEngineVariant(v) { engineVariant = v; enginePromise = null; }
const engine = () => (enginePromise ||= newQuickJSWASMModuleFromVariant(engineVariant));
const IDENT = /^[A-Za-z_$][\w$]{0,40}$/;

// What runs inside the sandbox before the AI's code: the namespace proxies, console and done()/stop().
// Everything here talks to the host only through __host(ns, name, json) and __log(text), and only with strings.
const PRELUDE = (names) => `
"use strict";
const __hostCall = __host, __hostLog = __log;
const __call = async (ns, name, args) => {
  const r = JSON.parse(await __hostCall(ns, name, JSON.stringify(args === undefined ? {} : args)));
  if (r.error) throw new Error(r.error);
  return r.result;
};
const __ns = ns => new Proxy(Object.freeze({}), {
  get: (_, k) => (typeof k !== "string" || k === "then" || k === "toJSON") ? undefined : (args) => __call(ns, k, args),
  set: () => false, defineProperty: () => false,
});
const __show = x => typeof x === "string" ? x : (() => { try { return JSON.stringify(x); } catch (e) { return String(x); } })();
const console = Object.freeze({
  log: (...a) => __hostLog(a.map(__show).join(" ")), info: (...a) => __hostLog(a.map(__show).join(" ")),
  warn: (...a) => __hostLog("[warn] " + a.map(__show).join(" ")), error: (...a) => __hostLog("[error] " + a.map(__show).join(" ")),
});
globalThis.console = console;
let __say = null;
globalThis.done = s => (__say = s == null ? "" : String(s));
globalThis.stop = s => (__say = "Stopped: " + String(s == null ? "" : s));
${names.map(n => `globalThis[${JSON.stringify(n)}] = __ns(${JSON.stringify(n)});`).join("\n")}
delete globalThis.__host; delete globalThis.__log;
`;

// Like Code Mode's normalizeCode: accept `async () => { ... }`, `async function () { ... }`, or just a function body.
export function normalize(code) {
  const c = String(code || "").trim().replace(/^```(?:js|javascript|ts|typescript)?\s*\n?/i, "").replace(/\n?```\s*$/, "").trim().replace(/;\s*$/, "");
  const fn = /^async\s*(\(\s*\)|function\s*\w*\s*\(\s*\))\s*(=>)?\s*\{[\s\S]*\}$/.test(c);
  return fn ? `(${c})` : `(async () => {\n${c}\n})`;
}

const cutJson = (value, max) => {
  let s;
  try { s = JSON.stringify(value === undefined ? null : value); } catch { s = JSON.stringify(String(value)); }
  if (s.length <= max) return s;
  return JSON.stringify({ truncated: true, note: `Answer was ${s.length} characters; showing the start. Ask for less.`, start: s.slice(0, max - 200) });
};

/**
 * Run `code` with the given namespaces. providers: { [namespace]: { [tool]: async (args) => any } }.
 * Returns { result, say, error, logs, calls, ms }. Never throws for anything the script does.
 */
export async function execute(code, providers, opts = {}) {
  const L = { ...LIMITS, ...opts };
  const t0 = Date.now();
  const logs = [];
  let calls = 0, closed = false;
  const names = Object.keys(providers).filter(n => IDENT.test(n));
  if (String(code || "").length > L.maxCodeBytes) return { error: "The script is too long.", logs, calls, ms: 0 };

  const QuickJS = await engine();
  const runtime = QuickJS.newRuntime();
  runtime.setMemoryLimit(L.memoryBytes);
  runtime.setMaxStackSize(L.stackBytes);
  const totalDeadline = t0 + L.totalMs;
  let sliceDeadline = Date.now() + L.sliceMs, sliceTicks = 0, totalTicks = 0;
  const enter = () => { sliceDeadline = Math.min(Date.now() + L.sliceMs, totalDeadline); sliceTicks = 0; };
  runtime.setInterruptHandler(() => ++sliceTicks > L.sliceTicks || ++totalTicks > L.totalTicks || Date.now() > sliceDeadline);
  const ctx = runtime.newContext();
  const pending = new Set();

  const pump = () => {
    if (closed || !ctx.alive) return;
    enter();
    const r = runtime.executePendingJobs();
    if (r.error) r.error.dispose();
  };

  // The one way out of the sandbox.
  const host = ctx.newFunction("__host", (nsH, nameH, argsH) => {
    const ns = ctx.getString(nsH), name = ctx.getString(nameH), argsJson = ctx.getString(argsH);
    const d = ctx.newPromise();
    pending.add(d);
    const answer = json => {
      pending.delete(d);
      if (closed || !ctx.alive || !d.alive) return;
      const s = ctx.newString(json);
      d.resolve(s);
      s.dispose();
      d.dispose();
      pump();
    };
    (async () => {
      if (closed) return JSON.stringify({ error: "The script already finished." });
      if (!Object.prototype.hasOwnProperty.call(providers, ns)) return JSON.stringify({ error: `There is no ${ns}.` });
      const fns = providers[ns];
      if (!IDENT.test(name) || !Object.prototype.hasOwnProperty.call(fns, name)) return JSON.stringify({ error: `${ns} has no ${name}. Call connections to see what it has.` });
      if (argsJson.length > L.maxArgBytes) return JSON.stringify({ error: `The input to ${ns}.${name} is too big.` });
      if (++calls > L.maxCalls) return JSON.stringify({ error: `Too many calls in one script (limit ${L.maxCalls}).` });
      let args;
      try { args = JSON.parse(argsJson); } catch { return JSON.stringify({ error: "The input isn't valid JSON." }); }
      if (args === null || typeof args !== "object" || Array.isArray(args)) args = { value: args };
      try {
        const out = await fns[name](args);
        return `{"result":${cutJson(out, L.maxResultBytes)}}`;
      } catch (e) {
        return JSON.stringify({ error: String(e?.message || e).slice(0, 2000) });
      }
    })().then(answer, e => answer(JSON.stringify({ error: String(e?.message || e) })));
    return d.handle;
  });
  const log = ctx.newFunction("__log", h => {
    if (logs.length < L.maxLogLines) logs.push(ctx.getString(h).slice(0, 2000));
  });
  ctx.setProp(ctx.global, "__host", host);
  ctx.setProp(ctx.global, "__log", log);
  host.dispose();
  log.dispose();

  const out = { logs };
  try {
    enter();
    const pre = ctx.evalCode(PRELUDE(names), "prelude.js");
    if (pre.error) { const e = ctx.dump(pre.error); pre.error.dispose(); throw new Error("prelude: " + JSON.stringify(e)); }
    pre.value.dispose();

    enter();
    const main = ctx.evalCode(`(async () => { const __r = await ${normalize(code)}(); return JSON.stringify({ r: __r === undefined ? null : __r, say: __say }); })()`, "script.js");
    if (main.error) {
      const e = ctx.dump(main.error); main.error.dispose();
      out.error = errText(e);
    } else {
      const settled = ctx.resolvePromise(main.value);
      main.value.dispose();
      pump();
      let timer;
      const timeout = new Promise(res => { timer = setTimeout(() => res("timeout"), Math.max(0, totalDeadline - Date.now())); });
      const r = await Promise.race([settled, timeout]);
      clearTimeout(timer);
      if (r === "timeout") out.error = "The script took too long.";
      else if (r.error) { out.error = errText(ctx.dump(r.error)); r.error.dispose(); }
      else {
        const text = ctx.getString(r.value); r.value.dispose();
        try {
          const v = JSON.parse(text);
          out.say = v.say;
          const rs = JSON.stringify(v.r);
          out.result = rs && rs.length > L.maxReturnBytes ? { truncated: true, start: rs.slice(0, L.maxReturnBytes) } : v.r;
        } catch { out.result = text.slice(0, L.maxReturnBytes); }
      }
    }
  } catch (e) {
    out.error = String(e?.message || e);
  } finally {
    closed = true;   // the gate: anything still waiting gets nothing, late calls are refused
    // A script stopped mid-way (out of memory, too long) can leave the engine in a state that isn't safe to
    // clean up piece by piece: throw the whole WebAssembly engine away instead, the next script gets a new one.
    if (out.error && /memory|too long|endless/.test(out.error)) enginePromise = null;
    else {
      for (const d of pending) { try { d.dispose(); } catch {} }
      try { ctx.dispose(); } catch {}
      try { runtime.dispose(); } catch { enginePromise = null; }
    }
  }
  out.calls = calls;
  out.ms = Date.now() - t0;
  return out;
}

function errText(e) {
  if (e && typeof e === "object") {
    const msg = e.message || e.name || JSON.stringify(e);
    if (/interrupted/i.test(msg)) return "The script ran too long without waiting on anything (an endless loop?).";
    if (/out of memory/i.test(msg)) return "The script used too much memory.";
    if (/stack overflow/i.test(msg)) return "The script went too deep (runaway recursion?).";
    return String(msg).slice(0, 1000);
  }
  return String(e).slice(0, 1000);
}
