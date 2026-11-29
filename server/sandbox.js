// Code Mode scripts written by an AI (the MCP tool `run_script`), on every host: your computer and the live site.
// The script runs in J.A.S.S.I's own isolate (server/isolate.js: QuickJS in WebAssembly, no network, files or
// timers). It sees `tools.<name>(args)` for every J.A.S.S.I tool and one namespace per app connected on the
// user's computer (`blender.run_python({ code })`), plus `done()`, `stop()` and `console.log`. Every call is a
// normal call(): the safety guard, approvals and the diary all apply, exactly as if the AI had called the tool.
import { call, TOOLS } from "./tools.js";
import { rt } from "./runtime.js";
import { localNamespaces, localSpaces } from "./local.js";
import { execute } from "./isolate.js";
import { declare } from "./types.js";

// The typed API for the AI (see types.js): local apps in full, J.A.S.S.I's own tools as one line each.
export function codeApi() {
  const spaces = localSpaces();
  return declare(spaces) + `\n\n/** Every J.A.S.S.I tool, with the same inputs as its MCP tool: ${TOOLS.map(t => t.name).join(", ")}. */\ndeclare const tools: Record<string, (args?: object) => Promise<Result>>;`;
}

export async function runScript(code, { origin = "you", via = "code mode" } = {}) {
  const id = "cm_" + Date.now().toString(36);
  const results = [];
  const who = rt.originFor?.(origin) || origin;
  const run = async (name, args) => {
    const r = await call(name, args, { origin: who, via });
    results.push(r);
    rt.bus.emit("codemode", { id, phase: "call", tool: name, ok: r.ok, say: r.say, ms: r.ms, index: results.length - 1 });
    const { results: _inner, ...slim } = r;
    return slim;
  };
  const providers = { tools: Object.fromEntries(TOOLS.map(t => [t.name, a => run(t.name, a)])) };
  for (const [ns, fns] of Object.entries(localNamespaces(run))) if (ns !== "tools") providers[ns] = fns;

  rt.bus.emit("codemode", { id, phase: "start", code });
  const out = await execute(code, providers);
  let say = out.say || results.filter(r => r.ok).map(r => r.say).join(" ");
  if (out.error) say = (say + " Script error: " + out.error).trim();
  const r = { id, ok: !out.error && results.every(x => x.ok), say: say.trim() || "Done.", calls: results.length, result: out.result, results, log: out.logs, ms: out.ms };
  rt.bus.emit("codemode", { id, phase: "end", ok: r.ok, say: r.say, ms: r.ms, calls: r.calls });
  return r;
}
