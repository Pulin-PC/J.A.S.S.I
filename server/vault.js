// J.A.S.S.I's memory as an Obsidian vault (Node host only). The diary stays exactly as it is (server/store.js);
// this file sits beside it: every diary entry also lands on a note per person and per app, each line linking back
// to the day. Obsidian then draws people <-> days <-> apps as a graph. Nothing here can stop the diary being written.
//
// Vault folder: JASSI_VAULT, else the folder that holds the diary. People/ and Apps/ notes are J.A.S.S.I's own;
// anything you write above the "Activity" heading of a note is kept when J.A.S.S.I updates it.
import fs from "node:fs";
import path from "node:path";
import { rt, parseDiary } from "./runtime.js";
import { DIARY_DIR } from "./store.js";
import { byName, SHOP_NAMES } from "./tools.js";

export const VAULT = process.env.JASSI_VAULT || path.dirname(DIARY_DIR);
const MARK = "## Activity";
const NOTE = "<!-- J.A.S.S.I keeps this list. Write your own notes above the Activity heading. -->";
const KEEP = 200;   // newest lines kept on one note

// A name that is safe as a file name on Mac, Windows and Android, and as an Obsidian [[link]].
export const safe = s => String(s ?? "").replace(/[\\/:*?"<>|#^[\]\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80).replace(/[. ]+$/, "");

// Who an action was for, read from its title (the tools' own titles; see server/tools.js, jarvis.js, mail.js).
const WHO = [
  /^Send an? (?:WhatsApp|Instagram) message to (.+)$/i,
  /^WhatsApp (?:voice |video )?call (.+)$/i,
  /^WhatsApp (?!(?:voice|video) call)(.+)$/i,
  /^(?:Call|Text|Email|Reply to|Draft an email to) (.+)$/i,
  /^Pay \S+ to (.+)$/i,
];
const PREFIX = /^(?:Not done|Blocked|Failed): /;
export function personOf(title) {
  const t = String(title || "").replace(PREFIX, "").trim();
  for (const re of WHO) {
    const m = t.match(re);
    if (m) { const who = safe(m[1]); return who && who.toLowerCase() !== "the message" ? who : ""; }
  }
  return "";
}

// Which app it went through: a brand named in the title, else the tool's own app (generic ones are skipped).
const GENERIC = new Set(["phone", "browser", "memory", "notes", "screen", "connections", "books"]);
const BRANDS = ["WhatsApp", "Instagram", "Telegram", "YouTube", "Spotify", "Gmail", "Calendar", "Maps", "Razorpay", "Blinkit", "Zepto"];
const brands = () => [...new Set([...BRANDS, ...Object.values(SHOP_NAMES), ...(rt.demo?.apps || []).map(a => a.name)])].filter(Boolean);
export function appOf(title, tool) {
  const t = String(title || "");
  for (const b of brands()) if (new RegExp(`(^|\\W)${b.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\W|$)`, "i").test(t)) return safe(b);
  const id = byName[tool]?.app;
  if (!id || GENERIC.has(id)) return "";
  return safe((rt.demo?.apps || []).find(a => a.id === id)?.name || "");
}

// ---------------------------------------------------------------- notes
const index = { People: new Map(), Apps: new Map() };   // name -> [line], oldest first

function line(day, e, other) {
  return `- [[${day}]] ${e.time || ""} · ${String(e.title || "").replace(/\n/g, " ")} · ${e.decision || ""}${other ? ` · [[${other}]]` : ""}`;
}
function add(day, e) {
  const who = personOf(e.title), app = appOf(e.title, e.tool);
  if (who) (index.People.get(who) || index.People.set(who, []).get(who)).push(line(day, e, app));
  if (app) (index.Apps.get(app) || index.Apps.set(app, []).get(app)).push(line(day, e, who));
  return [who && ["People", who], app && ["Apps", app]].filter(Boolean);
}
function write(folder, name) {
  const dir = path.join(VAULT, folder), file = path.join(dir, `${name}.md`);
  const lines = (index[folder].get(name) || []).slice(-KEEP);
  let top = `---\ntype: ${folder === "People" ? "person" : "app"}\ntags: [jassi, ${folder === "People" ? "person" : "app"}]\n---\n# ${name}\n\n`;
  try { const had = fs.readFileSync(file, "utf8"); const at = had.indexOf(MARK); top = at >= 0 ? had.slice(0, at) : had.replace(/\s*$/, "\n\n"); } catch {}
  const body = `${top}${MARK}\n${NOTE}\n${lines.slice().reverse().join("\n")}\n`;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, body);
}

// Read every diary day once, so people and apps from before the vault existed are on the graph too.
export function rebuild() {
  index.People.clear(); index.Apps.clear();
  const days = fs.existsSync(DIARY_DIR) ? fs.readdirSync(DIARY_DIR).filter(f => /^\d{4}-\d\d-\d\d\.md$/.test(f)).sort() : [];
  for (const f of days) {
    const day = f.slice(0, 10);
    for (const e of parseDiary(fs.readFileSync(path.join(DIARY_DIR, f), "utf8")).reverse()) add(day, e);
  }
  for (const folder of ["People", "Apps"]) for (const name of index[folder].keys()) write(folder, name);
  return { people: index.People.size, apps: index.Apps.size };
}

// Every new diary entry: the diary is written first, exactly as before; the notes after, and a failure there is only logged.
export function attach() {
  if (rt.diary.vault) return;
  const diary = rt.diary;
  rt.diary = Object.assign(entry => {
    const item = diary(entry);
    try {
      const day = new Date(item?.ts || Date.now()).toLocaleDateString("en-CA");
      for (const [folder, name] of add(day, { ...entry, time: item?.time })) write(folder, name);
    } catch (e) { if (!rt.quiet) console.log("[vault] " + e.message); }
    return item;
  }, { vault: true });
  try { const n = rebuild(); if (!rt.quiet) console.log(`[vault] ${VAULT} · ${n.people} people, ${n.apps} apps`); }
  catch (e) { if (!rt.quiet) console.log("[vault] " + e.message); }
}
