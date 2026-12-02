// Local apps: apps on the user's own computer that J.A.S.S.I works directly, through the J.A.S.S.I desktop app
// (apps/desktop/src/local.rs on the native-desktop branch). Turning one on in Settings is all the user does: the
// desktop app opens it in the background, switches its door on, checks it answers and says what it can do.
//   blender  Blender's own MCP add-on (Blender Lab): Python inside Blender
//   mcp      the app's own MCP server on that computer (Unity, Figma)
//   script   the app's scripting dictionary (Keynote, Music, Notes, Spotify…), driven with JavaScript for Automation
// Each thing a local app can do is a normal J.A.S.S.I tool ("blender/run_python"), so it passes the same guard and
// diary, and a Code Mode script calls it as `blender.run_python({ code })`. The desktop app has its own fences too:
// code that reaches outside the app (files, shell, network, settings) is refused on the device.
import { rt } from "./runtime.js";
import { deviceOp, deviceSay, findScanned, targetFor } from "./device.js";
import { toolKind } from "./mcpclient.js";
import { lockedReason } from "./catalog.js";

const CONNECT_MS = 50000, CALL_MS = 65000;
const friendly = msg => Object.assign(new Error(msg), { friendly: true });
const cut = (s, n) => String(s ?? "").slice(0, n);
const RESERVED = new Set(["tools", "done", "stop", "console", "Promise", "Error", "setTimeout", "codemode", "app", "apps", "result", "Object", "JSON", "Math", "Date", "Array", "String", "Number"]);

// Apps whose scripts can reach other people: sending from them always asks first.
const TALKS = /^(com\.apple\.(mail|mobilesms|ichat|facetime)|com\.microsoft\.(outlook|teams2?)|com\.tinyspeck\.slackmacgap|net\.whatsapp\.whatsapp|ru\.keepcoder\.telegram|com\.hnc\.discord)/;
// Apps that show other people's words (mail, chats, web pages): what comes back is untrusted, like an email.
const OUTSIDE = /^(com\.apple\.(safari|mail|mobilesms|ichat|notes)|com\.google\.chrome|org\.mozilla\.firefox|com\.microsoft\.(edgemac|outlook|teams2?)|company\.thebrowser\.browser|com\.brave\.browser|com\.operasoftware\.opera|com\.tinyspeck\.slackmacgap|net\.whatsapp\.whatsapp|ru\.keepcoder\.telegram|com\.hnc\.discord)/;
const SENDS = /\b(send|reply|forward|post|publish|share|invite|call)\w*\s*\(/i;
const COMMIT_JS = /\b(delete|remove|close|quit|save|export|move|empty|erase|clear|merge|duplicate|restore|undo)\w*\s*\(/i;
const COMMIT_PY = /bpy\.ops\.wm\.(save|open_mainfile|read_homefile|revert|recover)|\.filepath\s*=|write_still\s*=\s*True|bpy\.ops\.outliner\.orphans_purge|bpy\.data\.batch_remove/;

const BLENDER_TOOLS = [
  { name: "run_python", kind: "self", description: "Run Python inside the user's open Blender (bpy, bmesh, mathutils, math, random). Put anything you want back into `result = {...}` (a dict of plain values); print() output comes back too. Scene work only: files, the shell, the network, add-ons and settings are refused. Saving, opening a file or rendering to disk asks the user first.",
    inputSchema: { type: "object", properties: { code: { type: "string", description: "Python code" } }, required: ["code"] } },
  { name: "scene", kind: "read", description: "What is in the open Blender file: objects with type, location and dimensions, the active object, frame, render engine.", inputSchema: { type: "object", properties: {} } },
];
const SCENE_PY = `import bpy
s = bpy.context.scene
act = bpy.context.view_layer.objects.active
result = {"file": bpy.path.basename(bpy.data.filepath) or "untitled", "scene": s.name, "frame": s.frame_current, "engine": s.render.engine,
  "active": act.name if act else None,
  "objects": [{"name": o.name, "type": o.type, "location": [round(v, 3) for v in o.location], "dimensions": [round(v, 3) for v in o.dimensions]} for o in s.objects][:150]}`;

const scriptTools = name => [
  { name: "run", kind: "self", description: `Run JavaScript for Automation in ${name}. Your code is the body of a function with \`app\` = ${name}; \`return\` a value and it comes back as JSON (for example \`return app.documents().map(d => d.name())\`). Use ${name}'s scripting dictionary (connections with this app shows it). Some apps (Excel) answer \`null\`, not an empty list, when nothing is open: count with \`app.workbooks.length\` or \`(app.workbooks() || []).length\`. Only \`app\` is in reach: no shell, files, other apps or web pages. Deleting, closing, saving or exporting asks the user first; sending to other people too.`,
    inputSchema: { type: "object", properties: { code: { type: "string", description: "JavaScript function body using `app`" } }, required: ["code"] } },
  { name: "dictionary", kind: "read", description: `${name}'s scripting dictionary: its commands and object classes with their properties.`, inputSchema: { type: "object", properties: {} } },
];

const ERR = (e, name) => ({
  fenced: `That code reaches outside ${name} (files, the shell, the network or settings), so I didn't run it.`,
  not_allowed: `macOS hasn't let J.A.S.S.I control ${name} yet. Click OK on "J.A.S.S.I wants to control ${name}", or turn it on in System Settings → Privacy & Security → Automation, then try again.`,
  bridge_off: name === "Blender" ? "Blender is open with its connection off. Save your work and quit Blender, then ask again: I'll reopen it ready."
    : `${name}'s own connection isn't running. Turn on its MCP server inside ${name}, then try again.`,
  addon_missing: "Blender's MCP add-on isn't installed and I couldn't add it. In Blender, open Edit → Preferences → Get Extensions, search \"MCP\" and install it, then try again.",
  timeout: `${name} took too long to answer.`,
  app_closed: `${name} closed while I was working. Ask again and I'll reopen it.`,
  not_found: `${name} isn't installed on this computer any more.`,
  no_door: `${name} has no direct connection. I can work it on screen instead.`,
  blocked_app: "That app is locked. I never work inside money, ID or password apps.",
  not_paired: "Your computer isn't paired with J.A.S.S.I. Open the J.A.S.S.I app on it and sign in.",
  unsupported: `This computer can't connect ${name} directly.`,
  too_big: `${name} sent back too much. Ask for less at once.`,
}[e] || deviceSay(e));

// ---------------------------------------------------------------- state
const store = () => (rt.state.local ||= {});
export const localEntries = () => Object.values(store()).filter(e => e.on);
export const localByNs = ns => localEntries().find(e => e.ns === ns) || null;

function nsFor(name, id) {
  let base = String(name || id).toLowerCase().replace(/[^a-z0-9]+/g, "").replace(/^[0-9]+/, "") || "app";
  if (RESERVED.has(base)) base += "app";
  let ns = base, i = 2;
  while (Object.values(store()).some(e => e.ns === ns && e.id !== id)) ns = base + i++;
  return ns;
}

export function localView() {
  return Object.fromEntries(Object.values(store()).map(e => [e.id, { on: e.on, device: e.device || "", name: e.name, kind: e.kind, ns: e.ns, version: e.info?.version || "", error: e.error || "", at: e.at, tools: (e.tools || []).length }]));
}

// ---------------------------------------------------------------- connect / disconnect (the Settings switch)
export async function connectLocal(id) {
  const hit = findScanned(String(id || ""));
  const app = hit?.app;
  if (!app || app.tier !== "local") return { ok: false, say: "That app can't be connected directly." };
  if (lockedReason(app)) return { ok: false, say: ERR("blocked_app") };
  const prev = store()[app.id];
  const e = { id: app.id, name: app.name, kind: app.local, ns: prev?.ns || nsFor(app.name, app.id), on: true, at: Date.now(), info: null, dictionary: "", tools: [], error: "",
    device: hit.key, platform: hit.scan.platform };   // the device that has it: calls go there and nowhere else
  store()[app.id] = e;
  const r = await deviceOp("local_connect", { app: app.id }, CONNECT_MS, targetFor(e.device));
  if (!r.ok) {
    e.error = ERR(r.error, app.name);
    rt.save();
    return { ok: false, say: e.error, error: r.error };
  }
  const d = r.data || {};
  e.info = d.info && typeof d.info === "object" ? d.info : null;
  if (app.local === "blender") e.tools = BLENDER_TOOLS;
  else if (app.local === "script") { e.tools = scriptTools(app.name); e.dictionary = cut(d.dictionary, 6000); }
  else e.tools = (Array.isArray(d.tools) ? d.tools : []).slice(0, 80).filter(t => t && /^[\w.\-]{1,80}$/.test(t.name))
    .map(t => ({ name: t.name, description: cut(t.description, 400), inputSchema: t.inputSchema && JSON.stringify(t.inputSchema).length <= 6000 ? t.inputSchema : { type: "object" }, kind: toolKind(t) }));
  rt.save();
  const v = e.info?.version ? ` (${cut(e.info.version, 30)})` : "";
  return { ok: true, say: `${app.name} is connected${v}.`, connected: app.name };
}

export function disconnectLocal(id) {
  const e = store()[String(id || "")];
  if (!e) return false;
  delete store()[e.id];
  rt.save();
  return true;
}

// ---------------------------------------------------------------- tools ("blender/run_python")
export function findLocal(full) {
  const i = String(full || "").indexOf("/");
  if (i < 1) return null;
  const e = localByNs(full.slice(0, i));
  const tool = e?.tools.find(t => t.name === full.slice(i + 1));
  return tool ? { e, tool } : null;
}

// How careful to be with one call: decided from the code itself, never from the AI's description of it.
function kindOf(e, tool, a) {
  if (e.kind === "blender" && tool.name === "run_python") return COMMIT_PY.test(String(a.code || "")) ? "commit" : "self";
  if (e.kind === "script" && tool.name === "run") {
    const code = String(a.code || "");
    if (SENDS.test(code)) return TALKS.test(e.id) ? "send" : "commit";
    if (COMMIT_JS.test(code)) return "commit";
    return TALKS.test(e.id) ? "read" : "self";   // reading mail or messages: content is untrusted (see below)
  }
  return tool.kind;
}

async function onComputer(e, args) {
  const r = await deviceOp("local_call", { app: e.id, ...args }, CALL_MS, e.device ? targetFor(e.device) : { platform: e.platform || "macos" });
  if (!r.ok) throw friendly(ERR(r.error, e.name));
  return r.data || {};
}

const trimTrace = s => String(s || "").split("\n").filter(l => l.trim()).slice(-6).join("\n");

export function localTool(full) {
  const hit = findLocal(full);
  if (!hit) return null;
  const { e, tool } = hit;
  const untrusted = OUTSIDE.test(e.id);
  return {
    name: full, app: "local", untrusted, kindFor: a => kindOf(e, tool, a), kind: tool.kind,
    title: a => {
      if (e.kind === "blender" && tool.name === "run_python") return `Blender: run a script${COMMIT_PY.test(String(a.code || "")) ? " that saves or opens a file" : ""}`;
      if (e.kind === "script" && tool.name === "run") return `${e.name}: run a script${COMMIT_JS.test(String(a.code || "")) ? " that saves, closes or deletes something" : ""}`;
      return `${e.name}: ${tool.name.replace(/[_-]+/g, " ")}`;
    },
    detail: a => a.code ? cut(a.code, 600) : Object.entries(a).map(([k, v]) => `${k}: ${cut(typeof v === "string" ? v : JSON.stringify(v), 160)}`).join("\n"),
    async run(a) {
      if (e.kind === "blender") {
        const code = tool.name === "scene" ? SCENE_PY : String(a.code || "");
        const d = await onComputer(e, { code });
        const res = d.response || {};
        if (res.status !== "ok") throw friendly(`Blender error:\n${cut(trimTrace(res.message), 900)}`);
        return { say: tool.name === "scene" ? `Blender has ${res.result?.objects?.length ?? 0} objects.` : "Done in Blender.", result: res.result, stdout: cut(res.stdout, 4000) || undefined };
      }
      if (e.kind === "script") {
        if (tool.name === "dictionary") return { say: `${e.name}'s dictionary.`, dictionary: e.dictionary || "(empty: try commands from the app's standard suite)" };
        const d = await onComputer(e, { code: String(a.code || "") });
        if (d.error) throw friendly(`${e.name} script error: ${cut(d.error, 600)}`);
        return { say: `Done in ${e.name}.`, result: d.result };
      }
      const d = await onComputer(e, { tool: tool.name, args: a });
      const res = d.response || {};
      const text = (res.content || []).map(c => c.type === "text" ? c.text : `[${c.type}]`).join("\n") || (res.structuredContent ? JSON.stringify(res.structuredContent) : res.message || "");
      if (res.isError || res.code) throw friendly(`${e.name}: ${cut(text, 600) || "that didn't work."}`);
      return { say: `Done in ${e.name}.`, result: cut(text, 20000) };
    },
  };
}

// For the `connections` tool: what is connected on the computer, and how to use it.
export function localSummary(ns) {
  const one = localByNs(ns);
  if (one) return { app: one.ns, name: one.name, kind: one.kind, on: "this computer", version: one.info?.version || "",
    tools: one.tools.map(t => ({ tool: `${one.ns}/${t.name}`, about: t.description, input: t.inputSchema, codeMode: `${one.ns}.${t.name}(args)` })),
    ...(one.kind === "script" ? { dictionary: one.dictionary } : {}), ...(one.kind === "blender" && one.info ? { scene: one.info } : {}) };
  return localEntries().map(e => ({ id: e.ns, name: e.name, on: "this computer", tools: e.tools.map(t => `${e.ns}/${t.name}`) }));
}

// Each connected app's tools, by namespace (for the typed API in types.js).
export function localSpaces() {
  return Object.fromEntries(localEntries().map(e => [e.ns, e.tools]));
}

// Code Mode namespaces: { blender: { run_python, scene }, keynote: { run, dictionary } }.
export function localNamespaces(callTool) {
  const out = {};
  for (const e of localEntries()) {
    out[e.ns] = {};
    for (const t of e.tools) out[e.ns][t.name] = (args = {}) => callTool(`${e.ns}/${t.name}`, args && typeof args === "object" ? args : {});
  }
  return out;
}
