// Background jobs (server/jobs.js, server/jobperm.js): a job is started, works through J.A.S.S.I's tools, asks the
// user only where needed, waits when nobody answers, and never pays without a yes. Outside a job nothing changes.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { rt, freshState, makeBus, makeApprovals } from "../server/runtime.js";
import { makeDeviceHub } from "../server/device.js";
import { call, TOOLS } from "../server/tools.js";
import { attach } from "../server/jobs.js";
import { allowed, covers, cleanGrants, isMoney } from "../server/jobperm.js";

const demo = JSON.parse(fs.readFileSync(new URL("../data/demo.json", import.meta.url), "utf8"));
const sleep = ms => new Promise(r => setTimeout(r, ms));

// A fresh J.A.S.S.I with a pretend worker: each run is recorded, and the test plays Claude Code's part.
function fresh({ cardMs = null, answer = null } = {}) {
  const bus = makeBus(), state = freshState();
  for (const a of demo.apps) state.settings.apps[a.id] = true;
  Object.assign(rt, { demo, state, bus, approvals: makeApprovals(bus), deviceHub: makeDeviceHub(), save() {}, diary() {}, spentToday: () => 0, addSpent() {}, me: { name: "Pulin", role: "owner" }, quiet: true, razorpay: null, restartBrain: null, brainLaunch: null });
  const asked = [];
  // The person at the screen: answers each card (true / false), or never (null) so it runs out of time.
  if (cardMs) rt.approvals = { pending: new Map(), request(req) { asked.push(req); return new Promise(res => { const id = "c" + asked.length; req.onId?.(id); const t = setTimeout(() => res(false), cardMs); this.pending.set(id, y => { clearTimeout(t); res(y); }); }); },
    answer(id, yes) { const f = this.pending.get(id); if (!f) return false; this.pending.delete(id); f(!!yes); return true; }, list: () => [] };
  else bus.add({ send(msg) { if (msg.startsWith("event: approval\n")) { const a = JSON.parse(msg.split("data: ")[1]); asked.push(a); if (answer !== null) queueMicrotask(() => rt.approvals.answer(a.id, answer)); } } });
  const runs = [];
  const J = attach({ dir: fs.mkdtempSync(path.join(os.tmpdir(), "jassi-jobs-")), origin: "http://localhost:0", cardMs,
    runner: r => { runs.push(r); return { stop() { r.stopped = true; } }; }, verify: async v => ({ ok: true, used: [v.model], say: "Working." }) });
  const tool = (run, name, args = {}) => J.route("POST", "/api/jobs/mcp", JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }), { authorization: "Bearer " + run.token })
    .then(r => { const b = JSON.parse(r.body).result; return { isError: b.isError, say: b.content[0].text, ...JSON.parse(b.content[1].text) }; });
  const finish = (run, text = "All done.") => { run.onEvent({ type: "result", result: text, modelUsage: { [run.job.model]: {} } }); run.onExit(0, ""); };
  return { J, runs, asked, tool, finish };
}

test("permission rules: payments always ask, everything else follows what the user allowed", () => {
  assert.equal(isMoney({ kind: "pay" }), true);
  assert.equal(isMoney({ kind: "send", level: "fingerprint" }), true);
  assert.equal(allowed({ tool: "pay", kind: "pay" }, { allowAll: true, always: ["pay"], grants: [{ tool: "pay" }] }).ok, false);
  assert.equal(allowed({ tool: "send_email", kind: "send", args: { to: "x" } }, {}).ok, false);
  assert.equal(allowed({ tool: "send_email", kind: "send" }, { allowAll: true }).ok, true);
  assert.equal(allowed({ tool: "send_email", kind: "send" }, { always: ["send_email"] }).ok, true);
  assert.equal(covers({ tool: "send_email", to: "my boss" }, { tool: "send_email", args: { to: "My Boss" } }), true);
  assert.equal(covers({ tool: "send_email", to: "Aditi" }, { tool: "send_email", args: { to: "Aditi Sinha" } }), true);
  assert.equal(covers({ tool: "send_email", to: "Aditi" }, { tool: "send_email", args: { to: "someone@evil.example" } }), false);
  assert.equal(covers({ tool: "send_email", to: "Aditi" }, { tool: "send_message", args: { to: "Aditi" } }), false);
  const kinds = { send_email: "send", pay: "pay", order_food: "pay" };
  assert.deepEqual(cleanGrants([{ tool: "send_email", to: " my  boss " }, { tool: "pay", to: "x" }, { tool: "nope" }, { tool: "order_food" }], t => kinds[t] || "").map(g => [g.tool, g.to]), [["send_email", "my boss"]]);
});

test("start_job answers at once, the worker runs, and the finished job is saved with its result and a notification", async () => {
  const { J, runs, finish } = fresh();
  const r = await call("start_job", { task: "Do a deep research on speech models and email it to my boss", title: "Speech model research", approved: [{ tool: "send_email", to: "my boss" }, { tool: "pay" }] }, { origin: "brain" });
  assert.equal(r.ok, true);
  assert.match(r.say, /background/);
  assert.equal(runs.length, 1);
  const job = J.get(r.itemId);
  assert.equal(job.status, "running");
  assert.deepEqual(job.grants.map(g => g.tool), ["send_email"], "a payment can never be approved ahead");
  assert.match(runs[0].message, /already approves: send_email to "my boss"/);
  assert.match(runs[0].message, /The user's order:\nDo a deep research/);
  assert.equal(runs[0].resume, false);
  const first = JSON.parse((await J.route("GET", "/api/jobs", "", {}, new URLSearchParams())).body);
  runs[0].onEvent({ type: "system", subtype: "init", model: "claude-sonnet-5-5" });
  finish(runs[0], "I sent the report to your boss.");
  assert.equal(job.status, "done");
  assert.equal(job.result, "I sent the report to your boss.");
  assert.deepEqual(job.proof.used, ["claude-sonnet-5-5"]);
  const after = JSON.parse((await J.route("GET", "/api/jobs", "", {}, new URLSearchParams({ after: String(first.seq) }))).body);
  assert.equal(after.alerts.length, 1);
  assert.equal(after.alerts[0].title, "Job done");
  assert.equal(after.jobs[0].status, "done");
  J.flush();
});

test("the worker gets the tools one by one: no job tools, nothing that runs other tools inside itself", async () => {
  const { J, runs } = fresh();
  await call("start_job", { task: "Research something long" }, { origin: "you" });
  const r = await J.route("POST", "/api/jobs/mcp", JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }), { authorization: "Bearer " + runs[0].token });
  const names = JSON.parse(r.body).result.tools.map(t => t.name);
  for (const n of ["job_progress", "send_email", "take_note", "pay"]) assert.ok(names.includes(n), n);
  for (const n of ["start_job", "job_answer", "job_stop", "together", "protocol_run"]) assert.ok(!names.includes(n), n);
  assert.equal((await J.route("POST", "/api/jobs/mcp", "{}", { authorization: "Bearer wrong" })).status, 401);
  for (const n of ["start_job", "job_status", "job_answer", "job_stop"]) assert.ok(TOOLS.some(t => t.name === n), "the quick brain has " + n);
});

test("what the order already approved is not asked again; anything else is, and a no is a no", async () => {
  const { J, runs, asked, tool } = fresh({ answer: false });
  await call("start_job", { task: "Tell Aditi the report is ready on WhatsApp", approved: [{ tool: "send_message", to: "Aditi" }] }, { origin: "brain" });
  const job = J.list()[0];
  await tool(runs[0], "send_message", { to: "Aditi", text: "The report is ready.", via: "whatsapp" });
  assert.equal(asked.length, 0, "approved in the order: no card");
  assert.ok(job.log.some(l => /no need to ask/.test(l.text)));
  const r = await tool(runs[0], "send_message", { to: "Rahul", text: "Hello", via: "whatsapp" });
  assert.equal(asked.length, 1, "someone the order never named: asked");
  assert.match(r.say, /said no/);
  assert.equal(job.ask, null);
});

test("'do everything without asking' and 'always allow' skip the question, but a payment still asks", async () => {
  const { J, runs, asked, tool } = fresh({ answer: true });
  await call("start_job", { task: "Chase the unpaid invoices and pay the vendor" }, { origin: "you" });
  J.setConf({ always: ["chase_unpaid", "pay"] });
  assert.deepEqual(J.settingsView().always, ["chase_unpaid"], "a payment can't be put on the always list");
  assert.equal((await tool(runs[0], "chase_unpaid")).ok, true);
  assert.equal(asked.length, 0);
  J.setConf({ always: [], allowAll: true });
  assert.equal((await tool(runs[0], "chase_unpaid")).ok, true);
  assert.equal(asked.length, 0);
  const paid = await tool(runs[0], "pay", { to: "Vendor", amount: 200, note: "paper" });
  assert.equal(asked.length, 1, "₹200 pays on its own for a spoken order, but a job asks");
  assert.equal(asked[0].tool, "pay");
  assert.equal(paid.ok, true);
});

test("nobody answers: the job waits instead of giving up, and carries on when the user says yes later", async () => {
  const { J, runs, asked, tool, finish } = fresh({ cardMs: 40 });
  await call("start_job", { task: "Send payment reminders to late customers" }, { origin: "you" });
  const job = J.list()[0];
  const r = await tool(runs[0], "chase_unpaid");
  assert.equal(asked.length, 1);
  assert.match(r.say, /Waiting for the user's OK/);
  assert.equal(job.ask.waiting, true);
  finish(runs[0], "Waiting for your OK to send the reminders.");
  assert.equal(job.status, "waiting");
  const seen = JSON.parse((await J.route("GET", "/api/jobs", "", {}, new URLSearchParams())).body).jobs[0];
  assert.equal(seen.ask.waiting, true);
  const a = JSON.parse((await J.route("POST", "/api/jobs/answer", JSON.stringify({ id: job.id, yes: true }), {})).body);
  assert.equal(a.ok, true);
  assert.equal(runs.length, 2, "the worker is started again");
  assert.equal(runs[1].resume, true);
  assert.match(runs[1].message, /The user said yes to: Send payment reminders/);
  assert.equal((await tool(runs[1], "chase_unpaid")).ok, true);
  assert.equal(asked.length, 1, "the yes covers it once: no second card");
  await tool(runs[1], "chase_unpaid");
  assert.equal(asked.length, 2, "and only once");
  finish(runs[1], "Reminders sent.");
  assert.equal(job.status, "waiting", "the second ask ran out of time too");
});

test("a yes on the card lets the step run; answering from the Jobs screen closes the card too", async () => {
  const { J, runs, asked, tool } = fresh({ cardMs: 2000 });
  await call("start_job", { task: "Send payment reminders to late customers" }, { origin: "you" });
  const job = J.list()[0];
  const p = tool(runs[0], "chase_unpaid");
  await sleep(20);
  assert.equal(asked.length, 1);
  assert.equal(job.ask.waiting, false);
  J.answer(job, true, { always: true });
  assert.equal((await p).ok, true);
  assert.equal(job.ask, null);
  assert.deepEqual(J.settingsView().always, ["chase_unpaid"], "yes, always: remembered");
  assert.equal((await tool(runs[0], "chase_unpaid")).ok, true);
  assert.equal(asked.length, 1);
});

test("an app's own scripts ask once per job, not once per script; a message to a person still asks every time", async () => {
  const { J, runs, asked, tool } = fresh({ answer: true });
  rt.state.local = { "com.microsoft.Word": { id: "com.microsoft.Word", name: "Microsoft Word", kind: "script", ns: "microsoftword", on: true, platform: "macos",
    tools: [{ name: "run", kind: "self", description: "", inputSchema: { type: "object" } }] } };
  await call("start_job", { task: "Write an essay in Word and save it" }, { origin: "you" });
  const job = J.list()[0];
  await tool(runs[0], "microsoftword/run", { code: "app.documents[0].save()" });
  assert.equal(asked.length, 1, "the first script that saves asks");
  assert.match(asked[0].title, /Microsoft Word: run a script that saves, closes or deletes something/);
  await tool(runs[0], "microsoftword/run", { code: "app.documents[0].close()" });
  await tool(runs[0], "microsoftword/run", { code: "app.documents[0].save({ in: 'x' })" });
  assert.equal(asked.length, 1, "the same app, the same job: not asked again");
  assert.ok(job.log.some(l => /no need to ask, you already said yes to this app in this job/.test(l.text)));
  await tool(runs[0], "chase_unpaid");
  await tool(runs[0], "chase_unpaid");
  assert.equal(asked.length, 3, "sending to people asks each time");
  // another job starts clean
  await call("start_job", { task: "Another Word job" }, { origin: "you" });
  await tool(runs[1], "microsoftword/run", { code: "app.documents[0].save()" });
  assert.equal(asked.length, 4, "a new job asks again");
});

test("the worker's plan and notes show on the job; stopping a job stops its worker", async () => {
  const { J, runs, tool } = fresh();
  await call("start_job", { task: "Research something long" }, { origin: "you" });
  const job = J.list()[0];
  await tool(runs[0], "job_progress", { steps: [{ text: "Search", done: true }, { text: "Write the report" }], note: "Found 12 sources", tell: true });
  assert.deepEqual(job.plan, [{ text: "Search", done: true }, { text: "Write the report", done: false }]);
  assert.ok(job.log.some(l => l.text === "Found 12 sources" && l.tell));
  const s = await call("job_status", {}, { origin: "you" });
  assert.match(s.say, /Working on: Research something long/);
  assert.equal((await call("job_stop", {}, { origin: "you" })).ok, true);
  assert.equal(job.status, "stopped");
  assert.equal(runs[0].stopped, true);
  assert.equal((await J.route("POST", "/api/jobs/mcp", "{}", { authorization: "Bearer " + runs[0].token })).status, 401, "a stopped job's key no longer opens the door");
});

test("outside a job, a 'needs your OK' card works exactly as before", async () => {
  const { asked } = fresh({ answer: true });
  const r = await call("chase_unpaid", {}, { origin: "you" });
  assert.equal(r.ok, true);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].timeoutMs, 60000);
  const pay = await call("pay", { to: "Vendor", amount: 200 }, { origin: "you" });
  assert.equal(pay.ok, true);
  assert.equal(asked.length, 1, "a small spoken payment still pays on its own");
});

test("settings: model and effort are saved for the next job, bad values are refused, and the quick brain restarts on a change", async () => {
  const { J, runs } = fresh();
  let restarts = 0;
  rt.restartBrain = () => { restarts++; };
  const s = JSON.parse((await J.route("POST", "/api/jobs/settings", JSON.stringify({ model: "claude-opus-5-5", effort: "max", brain: { model: "claude-sonnet-5-5", effort: "low" } }), {})).body).settings;
  assert.equal(s.model, "claude-opus-5-5");
  assert.equal(s.effort, "max");
  assert.equal(s.restarted, true);
  assert.equal(restarts, 1);
  J.setConf({ model: "rm -rf /", effort: "extreme", brain: { model: "claude-sonnet-5-5", effort: "low" } });
  assert.equal(J.settingsView().model, "claude-opus-5-5");
  assert.equal(J.settingsView().effort, "max");
  assert.equal(restarts, 1, "nothing changed: no restart");
  await call("start_job", { task: "Research something long" }, { origin: "you" });
  assert.equal(runs[0].job.model, "claude-opus-5-5");
  assert.equal(runs[0].job.effort, "max");
  const v = JSON.parse((await J.route("POST", "/api/jobs/verify", JSON.stringify({ which: "jobs" }), {})).body);
  assert.deepEqual(v.used, ["claude-opus-5-5"]);
});
