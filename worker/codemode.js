// Code Mode on Cloudflare, the way @cloudflare/codemode runs it: the AI's script runs in its own Dynamic Worker
// (Worker Loader binding LOADER) with fetch() and connect() switched off (globalOutbound: null). The only way out
// is one RPC object per namespace (`tools`, and one per app connected on the user's computer, like `blender`),
// and every call through it is a normal call(): the safety guard, approvals and the diary all apply.
import { RpcTarget } from "cloudflare:workers";
import { call, TOOLS } from "../server/tools.js";
import { localNamespaces } from "../server/local.js";
import { rt } from "../server/runtime.js";

const TIMEOUT_MS = 120000;
const IDENT = /^[a-z][a-z0-9]{0,30}$/;

class Dispatcher extends RpcTarget {
  #fns;
  constructor(fns) { super(); this.#fns = fns; }
  async call(name, argsJson) {
    const fn = Object.prototype.hasOwnProperty.call(this.#fns, name) ? this.#fns[name] : null;
    if (!fn) return JSON.stringify({ error: `There is no ${name}. Call connections to see what's there.` });
    try {
      let args = {};
      try { args = JSON.parse(argsJson || "{}") || {}; } catch {}
      return JSON.stringify({ result: await fn(args) });
    } catch (e) {
      return JSON.stringify({ error: String(e?.message || e) });
    }
  }
}

function module(code, names) {
  const spaces = names.map(n => `  const ${n} = __ns(${JSON.stringify(n)});`).join("\n");
  return `import { WorkerEntrypoint } from "cloudflare:workers";
export default class CodeExecutor extends WorkerEntrypoint {
  async evaluate(__d) {
    const __logs = [];
    console.log = console.info = (...a) => { __logs.push(a.map(x => typeof x === "string" ? x : JSON.stringify(x)).join(" ")); };
    console.warn = console.error = (...a) => { __logs.push("[warn] " + a.map(String).join(" ")); };
    const __ns = n => new Proxy({}, { get: (_, k) => typeof k !== "string" || k === "then" ? undefined : async (args = {}) => {
      const r = JSON.parse(await __d[n].call(k, JSON.stringify(args ?? {})));
      if (r.error) throw new Error(r.error);
      return r.result;
    } });
${spaces}
    let __say = null;
    const done = s => (__say = s == null ? "" : String(s));
    const stop = s => (__say = "Stopped: " + String(s ?? ""));
    try {
      await Promise.race([
        (async () => {
${code}
        })(),
        new Promise((_, no) => setTimeout(() => no(new Error("script took too long")), ${TIMEOUT_MS})),
      ]);
      return { say: __say, logs: __logs };
    } catch (e) {
      return { say: __say, error: String(e && e.message || e), logs: __logs };
    }
  }
}`;
}

export function makeRunScript(loader) {
  return async function runScript(code, { origin = "you", via = "code mode" } = {}) {
    const id = "cm_" + Date.now().toString(36);
    const results = [];
    const t0 = Date.now();
    const run = async (name, args) => {
      const r = await call(name, args && typeof args === "object" ? args : {}, { origin: rt.originFor?.(origin) || origin, via });
      results.push(r);
      rt.bus.emit("codemode", { id, phase: "call", tool: name, ok: r.ok, say: r.say, ms: r.ms, index: results.length - 1 });
      const { results: _inner, ...slim } = r;
      return slim;
    };
    const dispatchers = { tools: new Dispatcher(Object.fromEntries(TOOLS.map(t => [t.name, a => run(t.name, a)]))) };
    for (const [ns, fns] of Object.entries(localNamespaces(run))) if (IDENT.test(ns) && ns !== "tools") dispatchers[ns] = new Dispatcher(fns);

    rt.bus.emit("codemode", { id, phase: "start", code });
    let say = "", logs = [], error = "";
    const worker = loader.load({
      compatibilityDate: "2025-09-01",
      compatibilityFlags: ["nodejs_compat"],
      mainModule: "executor.js",
      modules: { "executor.js": module(String(code || "").slice(0, 50000), Object.keys(dispatchers)) },
      globalOutbound: null,   // no fetch(), no sockets: only the namespaces above
    });
    try {
      const out = await worker.getEntrypoint().evaluate(dispatchers);
      say = out?.say ?? ""; logs = out?.logs || []; error = out?.error || "";
    } catch (e) {
      error = String(e?.message || e);
    }
    if (!say) say = results.filter(r => r.ok).map(r => r.say).join(" ");
    if (error) say = (say + " Script error: " + error).trim();
    const out = { id, ok: !error && results.length > 0 && results.every(r => r.ok), say: say.trim(), calls: results.length, results, log: logs.slice(0, 50), ms: Date.now() - t0 };
    rt.bus.emit("codemode", { id, phase: "end", ok: out.ok, say: out.say, ms: out.ms, calls: out.calls });
    return out;
  };
}
