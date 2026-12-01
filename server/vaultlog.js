// Everything said, as it happens, in the Obsidian vault (Node host only). The diary and the People/Apps notes
// (server/vault.js) record what J.A.S.S.I DID. This file adds what was SAID and what jobs are doing:
//   Conversations/Talk 2026-12-02.md   every request you spoke or typed, and every answer, one line each
//   Jobs/<job name>.md                 one note per background job: the order, each step, the result
// Each line links to its day, so on the Memory screen a new line runs along the line to that day, and a new job
// appears as a new dot. Nothing here can stop the event log or a job: a failure is only logged.
//
// It follows the same switch as the event log (Settings: keep my log). Text only, on this computer, in your vault.
import fs from "node:fs";
import path from "node:path";
import { rt, TZ } from "./runtime.js";
import { VAULT, safe } from "./vault.js";

const day = ts => new Date(ts).toLocaleDateString("en-CA", { timeZone: TZ });
const time = ts => new Date(ts).toLocaleTimeString("en-GB", { timeZone: TZ, hour12: false });
// One line, no links of its own (a spoken "[[x]]" must not draw lines on the map).
const flat = (s, n = 1500) => String(s ?? "").replace(/\s+/g, " ").replace(/\[\[|\]\]/g, "").trim().slice(0, n);
// The spoken copy of an answer differs a little from the written one ("Jassi" for "J.A.S.S.I"): compare the letters.
const letters = s => flat(s, 400).toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 80);
const same = (a, b) => letters(a) === letters(b);

const recent = [];   // the newest lines, for the Memory screen's "new memory" ribbon
let seq = Date.now();
// `ordered`: the line goes where its time belongs (the page reports what it heard a moment after the server has
// already written the answer), so the note always reads top to bottom as it happened.
const stamps = new Map();   // a line written in this run -> its exact time, to order lines within the same second
function put(folder, name, head, ts, who, text, ordered = false) {
  const dir = path.join(VAULT, folder), file = path.join(dir, `${safe(name)}.md`);
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(file)) fs.writeFileSync(file, head);
  const line = `- [[${day(ts)}]] ${time(ts)} · **${who}**: ${text}`;
  if (!ordered) fs.appendFileSync(file, line + "\n");
  else {
    const lines = fs.readFileSync(file, "utf8").split("\n");
    if (lines[lines.length - 1] === "") lines.pop();   // the file's last line break
    const at = l => l.slice(l.indexOf("]] ") + 3, l.indexOf("]] ") + 11);
    let i = lines.length;
    const later = l => (stamps.has(l) ? stamps.get(l) > ts : at(l) > time(ts));
    while (i > 0 && lines[i - 1].startsWith("- [[") && later(lines[i - 1])) i--;
    lines.splice(i, 0, line);
    stamps.set(line, ts); if (stamps.size > 400) stamps.delete(stamps.keys().next().value);
    fs.writeFileSync(file, lines.join("\n") + "\n");
  }
  recent.push({ n: ++seq, at: ts, id: `${folder}/${safe(name)}`, who, text: text.slice(0, 220) });
  if (recent.length > 40) recent.shift();
}

// ---------------------------------------------------------------- what was said
const SOURCE = { live: "voice", typed: "typed", sim: "typed" };
const replied = new Map();   // turn -> the answer already written (so the spoken copy of it isn't written again)
let lastSaid = "";
function talk(e) {
  const d = e.data || {}, ts = e.ts || Date.now(), name = `Talk ${day(ts)}`;
  const head = `---\ntype: conversation\ndate: ${day(ts)}\ntags: [jassi, conversation]\n---\n# Talk · ${day(ts)}\n\nEverything you said to J.A.S.S.I and everything it answered, as it happened. What it did is in [[${day(ts)}]].\n\n`;
  const line = (who, text) => { const t = flat(text); if (t) put("Conversations", name, head, ts, who, t, true); };
  const answer = text => { if (!flat(text) || same(text, lastSaid)) return; lastSaid = text; if (e.turn) { replied.set(e.turn, text); if (replied.size > 200) replied.delete(replied.keys().next().value); } line("J.A.S.S.I", text); };
  if (e.kind === "heard") line(`You (${SOURCE[d.source] || d.source || "voice"})`, d.text);
  else if (e.kind === "ask" || e.kind === "step" || e.kind === "tool" || e.kind === "run") answer(d.say);
  // What it said out loud: only when it isn't the answer just written (a question on an approval card, a reminder).
  else if (e.kind === "said") { if (!(e.turn && replied.has(e.turn))) answer(d.text); }
  else if (e.kind === "approve") line("You", d.yes ? "Yes, go ahead." : "No, don't.");
  else if (e.kind === "error") line("Problem", d.error || d.message || d.what);
}

// ---------------------------------------------------------------- what a background job is doing (server/jobs.js)
export function jobLine(job, kind, text) {
  if (rt.state?.settings?.keepLog === false) return;
  try {
    const ts = Date.now(), name = `${safe(job.title).slice(0, 60)} ${String(job.id).slice(-5)}`;
    const head = `---\ntype: job\ndate: ${day(job.createdAt || ts)}\ntags: [jassi, job]\n---\n# ${flat(job.title, 120)}\n\n> ${flat(job.task, 1200)}\n\nA background job from [[${day(job.createdAt || ts)}]].\n\n`;
    put("Jobs", name, head, ts, kind === "done" ? "Result" : "Job", flat(kind === "done" && job.result ? job.result : text, 3000));
  } catch (e) { if (!rt.quiet) console.log("[vaultlog] " + e.message); }
}

// Every event the log takes also lands in the vault. The log is written first, exactly as before.
export function attach() {
  if (rt.logAdd?.vault) return;
  const logAdd = rt.logAdd;
  rt.logAdd = Object.assign(list => {
    const r = logAdd(list);
    for (const e of list || []) { try { talk(e); } catch (err) { if (!rt.quiet) console.log("[vaultlog] " + err.message); } }
    return r;
  }, { vault: true });
  rt.vaultJob = jobLine;
  // The Memory screen asks what was just remembered: GET /api/memory/latest?after=n -> { items, n }
  const route = rt.memoryRoute;
  if (route) rt.memoryRoute = (method, p, bodyText, platform, query) => {
    if (method !== "GET" || p !== "/api/memory/latest") return route(method, p, bodyText, platform, query);
    const after = Number(query?.get?.("after")) || 0;
    return { status: 200, type: "application/json", body: JSON.stringify({ n: seq, items: after ? recent.filter(x => x.n > after).slice(-5) : [] }) };
  };
}
