// The event log: only clean, small, known events are kept; server calls are logged with their turn and time;
// the switch in settings stops it; you can download it and delete it.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { rt, freshState, makeBus, makeApprovals } from "../server/runtime.js";
import { makeDeviceHub } from "../server/device.js";
import { api } from "../server/api.js";
import { cleanEvent, cleanBatch, memoryLog, toJsonl, record } from "../server/eventlog.js";

const demo = JSON.parse(fs.readFileSync(new URL("../data/demo.json", import.meta.url), "utf8"));
function fresh() {
  const bus = makeBus();
  Object.assign(rt, { demo, state: freshState(), bus, approvals: makeApprovals(bus), deviceHub: makeDeviceHub(), save() {}, diary() {}, spentToday: () => 0, addSpent() {}, ...memoryLog() });
}
const req = async (method, path, body, headers = {}) => api(method, path, body ? JSON.stringify(body) : "", headers, new URLSearchParams());
const post = async (path, body, headers) => JSON.parse((await req("POST", path, body, headers)).body);
const events = async () => JSON.parse((await req("GET", "/api/log")).body).events;

test("cleanEvent keeps known kinds and plain values only, and caps long text", () => {
  const now = Date.now();
  assert.equal(cleanEvent({ kind: "nonsense" }), null);
  assert.equal(cleanEvent(null), null);
  const e = cleanEvent({ kind: "heard", ts: now - 1000, turn: "t_abc-1", text: "x".repeat(5000), ms: 812, ok: true, nested: { a: 1 }, list: [1], "bad key": 1, n: Infinity }, now);
  assert.equal(e.ts, now - 1000);
  assert.equal(e.turn, "t_abc-1");
  assert.equal(e.data.text.length, 2000);
  assert.equal(e.data.ms, 812);
  assert.equal(e.data.ok, true);
  assert.equal(e.data.n, null);
  assert.ok(!("nested" in e.data) && !("list" in e.data) && !("bad key" in e.data));
  // a clock far off, or a turn id that isn't one, is replaced
  const odd = cleanEvent({ kind: "said", ts: now - 3 * 86400e3, turn: "<script>" }, now);
  assert.equal(odd.ts, now);
  assert.equal(odd.turn, "");
  assert.equal(cleanBatch(Array.from({ length: 80 }, () => ({ kind: "said" }))).length, 50);
});

test("the app's events are stored, newest first, and download as one JSON line each", async () => {
  fresh();
  const r = await post("/api/log", { events: [{ kind: "heard", turn: "t1", text: "set a timer" }, { kind: "speech_end", turn: "t1", how: "cut", heard_chars: 12 }, { kind: "junk" }] });
  assert.deepEqual(r, { ok: true, kept: 2 });
  const list = await events();
  assert.deepEqual(list.map(e => e.kind), ["speech_end", "heard"]);
  assert.equal(list[0].data.how, "cut");
  const file = await req("GET", "/api/log.jsonl");
  assert.match(file.type, /ndjson/);
  assert.match(file.headers["content-disposition"], /attachment/);
  const lines = file.body.trim().split("\n").map(l => JSON.parse(l));
  assert.deepEqual(lines.map(l => l.kind), ["heard", "speech_end"]);   // oldest first
  assert.equal(lines[0].text, "set a timer");
  assert.ok(lines[0].time.endsWith("Z"));
});

test("server calls are logged with the turn id, what was asked, the answer and the time taken", async () => {
  fresh();
  rt.state.settings.apps.notes = true;
  await post("/api/tool", { name: "set_timer", args: { minutes: 1, label: "Tea" } }, { "x-turn": "t42" });
  const [e] = await events();
  assert.equal(e.kind, "tool");
  assert.equal(e.turn, "t42");
  assert.equal(e.data.tool, "set_timer");
  assert.equal(typeof e.data.ms, "number");
  assert.ok("ok" in e.data);
});

test("turning the log off in settings stops it; clearing deletes it", async () => {
  fresh();
  await post("/api/log", { events: [{ kind: "heard", text: "hello" }] });
  assert.equal((await events()).length, 1);
  await post("/api/settings", { keepLog: false });
  assert.deepEqual(await post("/api/log", { events: [{ kind: "heard", text: "private" }] }), { ok: true, kept: 0 });
  assert.equal(record([{ kind: "action", tool: "pay" }]), 0);
  assert.equal(JSON.parse((await req("GET", "/api/log")).body).keep, false);
  assert.equal((await events()).length, 1);
  await post("/api/settings", { keepLog: true });
  await post("/api/log/clear", {});
  assert.equal((await events()).length, 0);
});

test("a broken log never breaks the call it records", async () => {
  fresh();
  rt.logAdd = () => { throw new Error("disk full"); };
  const r = await post("/api/tool", { name: "set_timer", args: { minutes: 1, label: "Tea" } });
  assert.ok("ok" in r);
});

test("toJsonl of nothing is empty", () => {
  assert.equal(toJsonl([]), "");
});
