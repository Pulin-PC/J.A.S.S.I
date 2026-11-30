// The event log's cloud copy (server/logsync.js): sent once, in order, only when allowed, never the diary; a clear
// clears the cloud too.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { rt, freshState } from "../server/runtime.js";
import { makeLogSync } from "../server/logsync.js";

function setup({ approved = true, signedIn = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jassi-logsync-"));
  const logDir = path.join(dir, "log"); fs.mkdirSync(logDir);
  const sent = [], deleted = [];
  let status = 201;
  const account = { signedIn, user: { id: "u1" }, db: async (p, init = {}) => {
    if (init.method === "DELETE") { deleted.push(p); return { ok: true, status: 204 }; }
    if (status >= 300) return { ok: false, status };
    sent.push(...JSON.parse(init.body)); return { ok: true, status };
  } };
  const access = { me: { access: approved ? "approved" : "pending" } };
  Object.assign(rt, { state: freshState() });
  const s = makeLogSync({ account, access, logDir, bookmark: path.join(dir, "log-sent.json"), deviceId: "dev_mac1" });
  const add = (day, events) => fs.appendFileSync(path.join(logDir, day + ".jsonl"), events.map(e => JSON.stringify(e)).join("\n") + "\n");
  return { s, add, sent, deleted, dir, setStatus: v => { status = v; } };
}
const ev = (i, kind = "heard") => ({ ts: 1796060000000 + i, kind, turn: "t" + i, data: { text: "event " + i } });

test("each event goes up once, in order, with its kind, time, turn and data", async () => {
  const { s, add, sent } = setup();
  add("2026-11-29", [ev(1), ev(2, "said")]);
  add("2026-11-30", [ev(3, "action")]);
  while (await s.tick());
  assert.deepEqual(sent.map(r => r.data.text), ["event 1", "event 2", "event 3"]);
  assert.deepEqual(sent[1], { device_id: "dev_mac1", ts: new Date(1796060000002).toISOString(), kind: "said", turn: "t2", data: { text: "event 2" } });
  add("2026-11-30", [ev(4)]);
  while (await s.tick());
  assert.deepEqual(sent.map(r => r.data.text), ["event 1", "event 2", "event 3", "event 4"]);   // nothing twice
});

test("nothing goes up when not approved, signed out, or either switch is off; a failure retries later", async () => {
  for (const opts of [{ approved: false }, { signedIn: false }]) {
    const { s, add, sent } = setup(opts);
    add("2026-11-30", [ev(1)]);
    assert.equal(await s.tick(), 0); assert.equal(sent.length, 0);
  }
  for (const k of ["keepLog", "shareLog"]) {
    const { s, add, sent } = setup();
    rt.state.settings[k] = false;
    add("2026-11-30", [ev(1)]);
    assert.equal(await s.tick(), 0); assert.equal(sent.length, 0);
  }
  const { s, add, sent, setStatus } = setup();
  add("2026-11-30", [ev(1)]);
  setStatus(500); assert.equal(await s.tick(), 0); assert.equal(sent.length, 0);
  setStatus(201); while (await s.tick());
  assert.equal(sent.length, 1);                                    // sent once the cloud answers again
});

test("survives a restart (bookmark), and clearing removes the cloud copy and starts over", async () => {
  const { s, add, sent, deleted, dir } = setup();
  add("2026-11-30", [ev(1), ev(2)]);
  while (await s.tick());
  const again = makeLogSync({ account: { signedIn: true, user: { id: "u1" }, db: async (p, init) => { sent.push(...JSON.parse(init.body)); return { ok: true, status: 201 }; } },
    access: { me: { access: "approved" } }, logDir: path.join(dir, "log"), bookmark: path.join(dir, "log-sent.json"), deviceId: "dev_mac1" });
  assert.equal(await again.tick(), 0);                             // already sent before the restart
  assert.equal(await s.clearCloud(), true);
  assert.deepEqual(deleted, ["logs?user_id=eq.u1"]);
});
