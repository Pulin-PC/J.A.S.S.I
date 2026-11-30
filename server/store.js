// Node host: state and the diary live as files on this device. Fills the shared runtime (server/runtime.js).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { rt, today, freshState, makeBus, makeApprovals, diaryHeader, diaryEntry, parseDiary } from "./runtime.js";
import { makeDeviceHub } from "./device.js";
import { record, KEEP_DAYS } from "./eventlog.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Where this person's files live. Inside an installed app the code folder is read-only, so the app points
// JASSI_DATA at its own data folder; the built-in demo data always comes from the code folder.
export const DATA = process.env.JASSI_DATA || path.join(ROOT, "data");
export const DIARY_DIR = process.env.JASSI_DIARY || path.join(DATA, "diary");
const STATE_FILE = path.join(DATA, "state.json");
export const LOG_DIR = process.env.JASSI_LOG || path.join(DATA, "log");

fs.mkdirSync(DATA, { recursive: true });
export const demo = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "demo.json"), "utf8"));
export const state = (() => {
  try { return { ...freshState(), ...JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) }; } catch { return freshState(); }
})();

let saveTimer = null;
export function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => fs.writeFile(STATE_FILE, JSON.stringify(state, null, 2), () => {}), 50);
}
export function spentToday() {
  if (state.spent.date !== today()) state.spent = { date: today(), amount: 0 };
  return state.spent.amount;
}
export function addSpent(n) { spentToday(); state.spent.amount += n; save(); }

const _bus = makeBus();
export const bus = _bus;
export const approvals = makeApprovals(_bus);

export function diary(entry) {
  const file = path.join(DIARY_DIR, `${today()}.md`);
  fs.mkdirSync(DIARY_DIR, { recursive: true });
  if (!fs.existsSync(file)) fs.writeFileSync(file, diaryHeader());
  const { md, item } = diaryEntry(entry);
  fs.appendFileSync(file, md);
  _bus.emit("diary", item);
  record([{ kind: "action", ...entry }]);
  return item;
}
export function readDiary(days = 7) {
  if (!fs.existsSync(DIARY_DIR)) return [];
  return fs.readdirSync(DIARY_DIR).filter(f => f.endsWith(".md")).sort().slice(-days)
    .map(f => ({ file: f, text: fs.readFileSync(path.join(DIARY_DIR, f), "utf8") }));
}
export function diaryToday() {
  const file = path.join(DIARY_DIR, `${today()}.md`);
  return fs.existsSync(file) ? parseDiary(fs.readFileSync(file, "utf8")) : [];
}

// The event log (server/eventlog.js): one JSON line per event, one file per day; days past KEEP_DAYS are dropped.
const logFiles = () => fs.existsSync(LOG_DIR) ? fs.readdirSync(LOG_DIR).filter(f => /^\d{4}-\d\d-\d\d\.jsonl$/.test(f)).sort() : [];
export function logAdd(list) {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.appendFileSync(path.join(LOG_DIR, `${today()}.jsonl`), list.map(e => JSON.stringify(e)).join("\n") + "\n");
}
export function logRead({ limit = 200 } = {}) {
  const out = [];
  for (const f of logFiles().reverse()) {
    const lines = fs.readFileSync(path.join(LOG_DIR, f), "utf8").split("\n").filter(Boolean);
    for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) { try { out.push(JSON.parse(lines[i])); } catch {} }
    if (out.length >= limit) break;
  }
  return out;
}
export function logClear() { for (const f of logFiles()) fs.rmSync(path.join(LOG_DIR, f), { force: true }); }
{
  const oldest = new Date(Date.now() - KEEP_DAYS * 86400e3).toLocaleDateString("en-CA");
  for (const f of logFiles()) if (f.slice(0, 10) < oldest) fs.rmSync(path.join(LOG_DIR, f), { force: true });
}

Object.assign(rt, { demo, state, save, spentToday, addSpent, approvals, bus: _bus, diary, readDiary, diaryToday, logAdd, logRead, logClear, deviceHub: makeDeviceHub(),
  // Where the diary is, said plainly: next to the code when run from source, else the full folder (inside the
  // installed app it lives in the app's data folder, which a relative path only makes confusing).
  diaryLabel: "on this device · " + (DIARY_DIR.startsWith(ROOT + path.sep) ? path.relative(ROOT, DIARY_DIR) : DIARY_DIR.replace(process.env.HOME || process.env.USERPROFILE || "\0", "~")), host: "node",
  // Who this is: filled in from the J.A.S.S.I account signed in on this computer (server/index.js). Never the demo name.
  me: { name: "", email: "", picture: "", role: "owner", local: true } });
