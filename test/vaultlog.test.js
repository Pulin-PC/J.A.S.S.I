// What was said also lands in the Obsidian vault, as it happens (server/vaultlog.js): every request and answer on the
// day's Talk note, every background job on a note of its own, in the order it happened, each line linked to its day.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jassi-vaultlog-"));
process.env.JASSI_DATA = tmp;
process.env.JASSI_DIARY = path.join(tmp, "Diary");
process.env.JASSI_VAULT = tmp;
const { rt } = await import("../server/runtime.js");
await import("../server/store.js");
const { record } = await import("../server/eventlog.js");
const { memoryRoute, graph } = await import("../server/memory.js");
rt.memoryRoute = memoryRoute;
const { attach, jobLine } = await import("../server/vaultlog.js");
rt.quiet = true;
attach();
const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const talk = () => fs.readFileSync(path.join(tmp, "Conversations", `Talk ${today}.md`), "utf8");
const said = () => talk().split("\n").filter(l => l.startsWith("- [[")).map(l => l.replace(/^- \[\[[\d-]+\]\] [\d:]+ · /, ""));

test("every request and answer is written on the day's Talk note, in the order it happened", () => {
  const t = Date.now();
  // The server writes its answer first; the page reports what it heard a moment later, with the earlier time.
  record([{ kind: "ask", turn: "t1", ts: t, text: "which perfume is best", say: "The best pick is Blue Shoe." }]);
  record([{ kind: "heard", turn: "t1", ts: t - 4000, text: "Which perfume is  best [[under]] 500?", source: "live" }]);
  record([{ kind: "said", turn: "t1", ts: t + 50, text: "The best pick is Blue Shoe." }]);   // the spoken copy of the same answer
  record([{ kind: "ask", turn: "t1b", ts: t + 60, text: "who are you", say: "I'm J.A.S.S.I. I work in your apps for you, by voice, and I ask before anything goes to other people or costs money." }]);
  record([{ kind: "heard", turn: "t1b", ts: t + 55, text: "who are you", source: "live" }]);   // same second: the request still comes first
  record([{ kind: "said", turn: "t9", ts: t + 70, text: "I'm Jassi. I work in your apps for you, by voice, and I ask before anything goes to other people or costs money." }]);   // spoken copy, under another turn
  assert.deepEqual(said().slice(2).map(l => l.slice(0, 22)), ["**You (voice)**: who a", "**J.A.S.S.I**: I'm J.A"]);
  assert.deepEqual(said().slice(0, 2), ["**You (voice)**: Which perfume is best under 500?", "**J.A.S.S.I**: The best pick is Blue Shoe."]);
  assert.match(talk(), new RegExp(`^- \\[\\[${today}\\]\\] \\d\\d:\\d\\d:\\d\\d · \\*\\*You`, "m"), "each line links to its day");
  assert.match(talk(), /type: conversation/);
});

test("an approval question, the yes, and a quick step's answer are all there; nothing is written twice", () => {
  const t = Date.now() + 10000;
  record([{ kind: "heard", turn: "t2", ts: t, text: "send hi to Aditi", source: "typed" }]);
  record([{ kind: "said", turn: "t2", ts: t + 100, text: "Send a WhatsApp message to Aditi. Shall I?" }]);
  record([{ kind: "approve", turn: "t2", ts: t + 200, yes: true }]);
  record([{ kind: "step", turn: "t2", ts: t + 300, tool: "send_message", say: "Sent to Aditi Sinha on WhatsApp." }]);
  record([{ kind: "said", turn: "t2", ts: t + 400, text: "Sent to Aditi Sinha on WhatsApp." }]);
  record([{ kind: "session", ts: t + 500, platform: "macos" }, { kind: "speech_end", ts: t + 500, how: "done" }, { kind: "action", ts: t + 500, title: "x" }]);
  assert.deepEqual(said().slice(4), ["**You (typed)**: send hi to Aditi", "**J.A.S.S.I**: Send a WhatsApp message to Aditi. Shall I?", "**You**: Yes, go ahead.", "**J.A.S.S.I**: Sent to Aditi Sinha on WhatsApp."]);
});

test("a background job gets a note of its own: the order, each step, the result", () => {
  const job = { id: "job_abc12345", title: "Perfume research", task: "Find the best perfume under 500", createdAt: Date.now(), result: "" };
  jobLine(job, "start", "Started on Sonnet 5.5.");
  jobLine(job, "step", "Searching the web: best perfume under 500");
  job.result = "The best pick is Blue Shoe.";
  jobLine(job, "done", "Finished.");
  const note = fs.readFileSync(path.join(tmp, "Jobs", "Perfume research 12345.md"), "utf8");
  assert.match(note, /> Find the best perfume under 500/);
  assert.match(note, /\*\*Job\*\*: Searching the web/);
  assert.match(note, /\*\*Result\*\*: The best pick is Blue Shoe\./);
});

test("the Memory map sees the new notes, linked to the day, and can say what was just remembered", () => {
  fs.mkdirSync(path.join(tmp, "Diary"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "Diary", `${today}.md`), "# day\n");
  const g = graph(), id = n => g.nodes.findIndex(x => x.id === n);
  const a = id(`Conversations/Talk ${today}`), d = id(`Diary/${today}`), j = id("Jobs/Perfume research 12345");
  assert.ok(a >= 0 && d >= 0 && j >= 0);
  const w = (x, y) => g.links.find(l => (l[0] === x && l[1] === y) || (l[0] === y && l[1] === x))?.[2] || 0;
  assert.ok(w(a, d) >= 8, "one link per line, so each new line runs along the line to the day");
  assert.ok(w(j, d) >= 3);
  const first = JSON.parse(rt.memoryRoute("GET", "/api/memory/latest", "", "macos", new URLSearchParams()).body);
  assert.deepEqual(first.items, []);
  record([{ kind: "heard", turn: "t3", ts: Date.now() + 20000, text: "play Sahiba", source: "live" }]);
  const next = JSON.parse(rt.memoryRoute("GET", "/api/memory/latest", "", "macos", new URLSearchParams({ after: String(first.n) })).body);
  assert.equal(next.items.length, 1);
  assert.equal(next.items[0].id, `Conversations/Talk ${today}`);
  assert.equal(next.items[0].text, "play Sahiba");
  assert.equal(JSON.parse(rt.memoryRoute("GET", "/api/memory/graph", "", "macos", new URLSearchParams()).body).nodes.length, g.nodes.length, "the map's own route still answers");
});

test("with 'keep my log' off, nothing is written", () => {
  rt.state.settings.keepLog = false;
  const before = said().length;
  record([{ kind: "heard", turn: "t4", ts: Date.now() + 30000, text: "a private thing", source: "live" }]);
  jobLine({ id: "job_zzzzzzzz", title: "Private job", task: "x", createdAt: Date.now() }, "start", "Started.");
  assert.equal(said().length, before);
  assert.equal(fs.existsSync(path.join(tmp, "Jobs", "Private job zzzzz.md")), false);
  rt.state.settings.keepLog = true;
});
