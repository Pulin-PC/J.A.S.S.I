// The Memory screen's data (Node host only): the vault (server/vault.js) read as dots and lines, one note at a time,
// and "Open in Obsidian" on this computer. Read-only, except that it can open Obsidian on the computer itself.
//
//   GET  /api/memory/graph?rev=…   -> { rev, nodes: [{id, name, g, d, t}], links: [[a, b, w]], total }   ({ rev, same: true } if nothing changed)
//   GET  /api/memory/note?id=…     -> { id, name, g, text, links: [ids], backlinks: [ids], obsidian }
//   POST /api/memory/open {id}     -> opens the note in Obsidian on this computer (never from a phone)
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { DIARY_DIR } from "./store.js";
import { VAULT } from "./vault.js";

const MAX_FILES = 3000, MAX_NODES = 500, MAX_TEXT = 200_000;
const J = (status, body) => ({ status, type: "application/json", body: JSON.stringify(body) });
const DAYS = path.relative(VAULT, DIARY_DIR).split(path.sep)[0] || "";
const groupOf = id => { const top = id.includes("/") ? id.split("/")[0] : ""; return top === "People" ? "person" : top === "Apps" ? "app" : top && top === DAYS ? "day" : "note"; };

// Every .md file in the vault (no hidden folders, not the event log), with its size and time: the cheap part.
function list() {
  const out = [];
  const walk = (dir, rel, depth) => {
    let items = [];
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const it of items) {
      if (out.length >= MAX_FILES || it.name.startsWith(".") || it.name === "node_modules" || it.isSymbolicLink()) continue;
      const r = rel ? `${rel}/${it.name}` : it.name, full = path.join(dir, it.name);
      if (it.isDirectory()) { if (depth < 4 && !(depth === 0 && it.name === "log")) walk(full, r, depth + 1); }
      else if (it.isFile() && it.name.toLowerCase().endsWith(".md")) {
        try { const s = fs.statSync(full); out.push({ id: r.slice(0, -3), full, t: s.mtimeMs, size: s.size }); } catch {}
      }
    }
  };
  walk(VAULT, "", 0);
  return out;
}
const revOf = files => { let h = 0; for (const f of files) { const s = `${f.id}|${f.t}|${f.size};`; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; } return `${files.length}.${(h >>> 0).toString(36)}`; };

// [[Name]], [[Name|shown]], [[Name#part]], [[Folder/Name]] -> "Name" / "Folder/Name"
const LINK = /\[\[([^\]|#^\n]+)(?:[#^][^\]|\n]*)?(?:\|[^\]\n]*)?\]\]/g;
export function linksIn(text) {
  const out = [];
  for (const m of String(text || "").matchAll(LINK)) { const t = m[1].trim().replace(/\.md$/i, ""); if (t) out.push(t); }
  return out;
}

let cache = { rev: "", graph: null, outs: new Map(), ins: new Map() };
export function graph() {
  const files = list(), rev = revOf(files);
  if (cache.rev === rev && cache.graph) return cache.graph;
  const byId = new Map(files.map(f => [f.id.toLowerCase(), f.id]));
  const byName = new Map();
  for (const f of files) { const k = f.id.split("/").pop().toLowerCase(); if (!byName.has(k)) byName.set(k, f.id); }
  const resolve = t => byId.get(t.toLowerCase()) || byName.get(t.toLowerCase()) || byName.get(t.split("/").pop().toLowerCase()) || null;
  const outs = new Map(), ins = new Map(), weight = new Map(), deg = new Map();
  for (const f of files) {
    let text = "";
    try { text = fs.readFileSync(f.full, "utf8").slice(0, MAX_TEXT); } catch {}
    const to = new Set();
    for (const t of linksIn(text)) {
      const id = resolve(t);
      if (!id || id === f.id) continue;
      to.add(id);
      const key = f.id < id ? `${f.id}\n${id}` : `${id}\n${f.id}`;
      weight.set(key, (weight.get(key) || 0) + 1);
    }
    outs.set(f.id, [...to]);
    for (const id of to) (ins.get(id) || ins.set(id, []).get(id)).push(f.id);
  }
  for (const key of weight.keys()) for (const id of key.split("\n")) deg.set(id, (deg.get(id) || 0) + 1);
  // Too many to draw on a phone: the best connected and the most recent stay.
  const newest = Math.max(0, ...files.map(f => f.t));
  const score = f => (deg.get(f.id) || 0) * 3 + Math.max(0, 30 - (newest - f.t) / 864e5);
  const shown = files.length > MAX_NODES ? [...files].sort((a, b) => score(b) - score(a)).slice(0, MAX_NODES) : files;
  const index = new Map(shown.map((f, i) => [f.id, i]));
  const nodes = shown.map(f => ({ id: f.id, name: f.id.split("/").pop(), g: groupOf(f.id), d: deg.get(f.id) || 0, t: Math.round(f.t) }));
  const links = [];
  for (const [key, w] of weight) { const [a, b] = key.split("\n"); if (index.has(a) && index.has(b)) links.push([index.get(a), index.get(b), w]); }
  cache = { rev, graph: { rev, nodes, links, total: files.length }, outs, ins };
  return cache.graph;
}

// A note's id -> its file, only ever inside the vault.
function fileOf(id) {
  const rel = String(id || "").replace(/\\/g, "/").slice(0, 400);
  if (!rel || rel.split("/").some(p => !p || p === ".." || p.startsWith("."))) return null;
  const full = path.resolve(VAULT, rel + ".md");
  if (!full.startsWith(path.resolve(VAULT) + path.sep)) return null;
  try { const real = fs.realpathSync(full); if (!real.startsWith(fs.realpathSync(VAULT) + path.sep)) return null; return real; } catch { return null; }
}

export function note(id) {
  const file = fileOf(id);
  if (!file) return null;
  graph();   // links and backlinks are current
  let text = "";
  try { text = fs.readFileSync(file, "utf8").slice(0, MAX_TEXT); } catch { return null; }
  return { id, name: id.split("/").pop(), g: groupOf(id), text, links: cache.outs.get(id) || [], backlinks: cache.ins.get(id) || [], obsidian: !!obsidianApp() };
}

// ---------------------------------------------------------------- Obsidian on this computer
function obsidianApp() {
  if (process.platform === "darwin") return ["/Applications/Obsidian.app", path.join(os.homedir(), "Applications/Obsidian.app")].find(p => fs.existsSync(p)) || "";
  if (process.platform === "win32") return [path.join(process.env.LOCALAPPDATA || "", "Programs", "Obsidian", "Obsidian.exe"), path.join(process.env.ProgramFiles || "", "Obsidian", "Obsidian.exe")].find(p => p && fs.existsSync(p)) || "";
  return "";
}
const obsidianConfig = () => process.platform === "darwin" ? path.join(os.homedir(), "Library/Application Support/obsidian/obsidian.json")
  : process.platform === "win32" ? path.join(process.env.APPDATA || "", "obsidian", "obsidian.json") : path.join(os.homedir(), ".config/obsidian/obsidian.json");

// Obsidian only opens folders it knows. The first time, the vault is added to its list (nothing else there is changed).
function knowVault() {
  const file = obsidianConfig();
  let conf = {};
  try { conf = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
  conf.vaults ||= {};
  const want = path.resolve(VAULT);
  if (Object.values(conf.vaults).some(v => v && path.resolve(String(v.path || "")) === want)) return;
  const id = Math.random().toString(16).slice(2, 10) + Date.now().toString(16).slice(-8);
  conf.vaults[id] = { path: want, ts: Date.now() };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(conf));
}

export function openInObsidian(id, platform) {
  if (platform === "android" || platform === "ios") return { ok: false, say: "Obsidian opens on your computer, not on the phone." };
  const file = fileOf(id);
  if (!file) return { ok: false, say: "I couldn't find that note." };
  if (!obsidianApp()) return { ok: false, install: "https://obsidian.md/download", say: "Obsidian isn't on this computer yet. It's free: install it, then try again." };
  try { knowVault(); } catch {}
  const url = `obsidian://open?path=${encodeURIComponent(file)}`;
  const [cmd, args] = process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]] : ["xdg-open", [url]];
  try { spawn(cmd, args, { stdio: "ignore", detached: true, windowsHide: true }).unref(); } catch { return { ok: false, say: "Obsidian didn't open." }; }
  return { ok: true, say: "Opened in Obsidian." };
}

// ---------------------------------------------------------------- the routes (server/api.js asks here first for /api/memory/…)
export function memoryRoute(method, p, bodyText, platform, query) {
  if (method === "GET" && p === "/api/memory/graph") {
    const g = graph();
    return J(200, query?.get?.("rev") === g.rev ? { rev: g.rev, same: true } : g);
  }
  if (method === "GET" && p === "/api/memory/note") {
    const n = note(query?.get?.("id"));
    return n ? J(200, n) : J(404, { error: "not found" });
  }
  if (method === "POST" && p === "/api/memory/open") {
    let b = {};
    try { b = JSON.parse(bodyText || "{}"); } catch {}
    return J(200, openInObsidian(b.id, platform));
  }
  return null;
}
