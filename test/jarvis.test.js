// The Jarvis layer (server/jarvis.js): jobs at once, protocols, calls, texts, device controls, notifications, eyes.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { rt, freshState, makeBus, makeApprovals } from "../server/runtime.js";
import { classifyAll } from "../server/catalog.js";
import { makeDeviceHub, pairDevice, deviceFor, nextOp, deviceResult, saveScan } from "../server/device.js";
import { call, stepToCall } from "../server/tools.js";
import { mcpRespond } from "../server/mcp.js";

const demo = JSON.parse(fs.readFileSync(new URL("../data/demo.json", import.meta.url), "utf8"));
function fresh() {
  const bus = makeBus();
  Object.assign(rt, { demo, state: freshState(), bus, approvals: makeApprovals(bus), deviceHub: makeDeviceHub(), save() {}, diary() {}, spentToday: () => 0, addSpent() {}, registerDevice: null, unregisterDevice: null });
}
function autoAnswer(yes) {
  const asked = [];
  rt.bus.add({ send(msg) { if (msg.startsWith("event: approval\n")) { const a = JSON.parse(msg.split("data: ")[1]); asked.push(a); queueMicrotask(() => rt.approvals.answer(a.id, yes)); } } });
  return asked;
}
async function device(platform, apps, onOp) {
  const { deviceId, token } = await pairDevice({ platform });
  const dev = await deviceFor(token);
  saveScan(deviceId, { at: Date.now(), platform, apps: classifyAll(apps, platform) });
  const ops = []; let on = true;
  (async () => { while (on) { const op = await nextOp(dev, 50); if (op) { ops.push(op); Promise.resolve(onOp(op)).then(r => deviceResult(dev, { id: op.id, ...r })); } } })();
  return { ops, stop: () => { on = false; } };
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

test("together: independent jobs run at the same time, each through the guard", async () => {
  fresh();
  rt.state.settings.apps = { calendar: true, razorpay: true };
  const p = await device("android", [], async op => { await sleep(150); return op.op === "media" ? { ok: true, data: { playing: false } } : { ok: true, data: { level: 30 } }; });
  const asked = autoAnswer(false);
  try {
    const t0 = Date.now();
    const r = await call("together", { tasks: [{ tool: "media", args: { action: "pause" } }, { tool: "volume", args: { dir: "set", level: 30 } }, { tool: "list_events", args: {} }, { tool: "pay", args: { to: "x", amount: 9000 } }] }, { origin: "you" });
    assert.ok(Date.now() - t0 < 290, "the two phone jobs overlapped instead of waiting for each other");
    assert.equal(r.done, 3); assert.equal(r.of, 4);
    assert.match(r.say, /Paused\. Volume 30%\./);
    assert.equal(asked.length, 1); assert.equal(asked[0].level, "fingerprint");                   // the payment still needed a fingerprint (and got a no)
    assert.equal(r.results[3].ok, false);
    assert.equal((await call("together", { tasks: [{ tool: "together", args: {} }] }, {})).level, "need");   // no nesting
  } finally { p.stop(); }
});

test("together: jobs that work a screen take turns", async () => {
  fresh();
  let busy = 0, overlap = false;
  const p = await device("android", [{ id: "com.whatsapp", name: "WhatsApp" }], async op => {
    if (op.op === "screen_act" || op.op === "open_url") { busy++; if (busy > 1) overlap = true; await sleep(60); busy--; }
    return op.op === "open_url" ? { ok: true, data: { app: "com.whatsapp", how: "link" } } : { ok: true, data: { done: true } };
  });
  try {
    await call("together", { tasks: [{ tool: "open_app", args: { app: "web.whatsapp.com" } }, { tool: "open_app", args: { app: "wa.me" } }] }, { origin: "you" });
    assert.equal(overlap, false);
  } finally { p.stop(); }
});

test("protocols: built in, saved, listed, run once a day on schedule, deleted; voice starts them", async () => {
  fresh();
  const p = await device("android", [], op => ({ ok: true, data: op.op === "device" ? { done: true } : { playing: false } }));
  try {
    assert.deepEqual(stepToCall({ kind: "protocol", args: { name: "good night" } }), ["protocol_run", { name: "good night" }]);
    const focus = await call("protocol_run", { name: "focus" }, { origin: "you" });
    assert.match(focus.say, /^Focus mode on\. Do Not Disturb is on\. Paused\.$/);
    assert.equal((await call("protocol_save", { name: "Leaving home protocol", steps: [{ tool: "media", args: { action: "pause" } }, { tool: "device", args: { action: "lock" } }], at: "08:15" }, { origin: "you" })).ok, true);
    assert.equal((await call("protocol_save", { name: "bad", steps: [{ tool: "protocol_run", args: {} }] }, {})).level, "need");   // no loops
    assert.match((await call("protocol_list", {}, {})).say, /leaving home \(daily 08:15\)/);
    const first = await call("protocol_run", { name: "leaving home", scheduled: true }, { origin: "you" });
    assert.equal(first.ok, true);
    const again = await call("protocol_run", { name: "leaving home", scheduled: true }, { origin: "you" });
    assert.equal(again.skipped, true);                                                                    // second device's clock: not twice
    assert.equal((await call("protocol_delete", { name: "leaving home" }, {})).ok, true);
    assert.equal((await call("protocol_run", { name: "leaving home" }, {})).level, "need");
  } finally { p.stop(); }
});

test("a scheduled protocol that sends something still asks", async () => {
  fresh();
  const asked = autoAnswer(false);
  await call("protocol_save", { name: "nag", steps: [{ tool: "call_person", args: { to: "Mom" } }], at: "09:00" }, { origin: "you" });
  const r = await call("protocol_run", { name: "nag", scheduled: true }, { origin: "you" });
  assert.equal(asked.length, 1); assert.equal(r.results[0].ok, false);
});

test("call_person and send_sms: asked first, dialer's Call pressed, text checked before Send", async () => {
  fresh();
  let sent = false;
  const p = await device("android", [], op => {
    if (op.op === "call") return { ok: true, data: { how: "dial", app: "com.google.android.dialer" } };
    if (op.op === "sms") return { ok: true, data: { how: "compose", app: "com.google.android.apps.messaging" } };
    if (op.op === "screen_read") return { ok: true, data: op._app === "sms" ? {} : (p?.ops.some(o => o.op === "sms")
      ? { app: { id: "com.google.android.apps.messaging", name: "Messages" }, nodes: [{ n: 0, role: "field", text: sent ? "" : "On my way", editable: true }, { n: 1, role: "button", text: "Send SMS", clickable: true }] }
      : { app: { id: "com.google.android.dialer", name: "Phone" }, nodes: [{ n: 0, role: "text", text: "+919800000002" }, { n: 1, role: "button", text: "dial", clickable: true }] }) };
    if (op.op === "screen_act" && op.args.n === 1 && p.ops.some(o => o.op === "sms")) sent = true;
    return { ok: true, data: { done: true } };
  });
  const asked = autoAnswer(true);
  try {
    const c = await call("call_person", { to: "Mom" }, { origin: "you" });
    assert.equal(c.ok, true, c.say); assert.equal(c.say, "Calling Mom.");
    assert.equal(p.ops.find(o => o.op === "call").args.number, "+919800000002");
    assert.equal((await call("call_person", { to: "Nobody" }, {})).level, "need");
    const t = await call("send_sms", { to: "Riya", text: "On my way" }, { origin: "you" });
    assert.equal(t.ok, true, t.say); assert.equal(t.sent, true);
    assert.deepEqual(asked.map(a => a.level), ["confirm", "confirm"]);
  } finally { p.stop(); }
});

test("device controls go to the right device; settings it can't flip are opened instead", async () => {
  fresh();
  const phone = await device("android", [], op => ({ ok: true, data: op.args.action === "dnd_on" ? { how: "settings" } : { done: true } }));
  const mac = await device("macos", [], () => ({ ok: true, data: { how: "done" } }));
  try {
    assert.equal((await call("device", { action: "find_phone" }, {})).say, "Ringing your phone.");
    assert.equal(phone.ops.at(-1).args.action, "find_phone");
    assert.equal((await call("device", { action: "dark_on" }, {})).say, "Dark mode on.");
    assert.equal(mac.ops.at(-1).args.action, "dark_on");
    assert.match((await call("device", { action: "dnd_on" }, {})).say, /opened the Do Not Disturb setting/);
    assert.equal((await call("device", { action: "format_disk" }, {})).level, "need");
  } finally { phone.stop(); mac.stop(); }
});

test("notifications: read (untrusted), then reply only to one that was read and can be answered", async () => {
  fresh();
  const p = await device("android", [], op => op.op === "notifications"
    ? { ok: true, data: { items: [{ key: "k1", app: "WhatsApp", from: "Riya", text: "Lunch?", at: Date.now(), canReply: true }, { key: "k2", app: "Gmail", from: "Bank", text: "Statement", at: Date.now(), canReply: false }] } }
    : { ok: true, data: { done: true } });
  autoAnswer(true);
  try {
    assert.equal((await call("notification_reply", { key: "k1", text: "yes" }, {})).level, "need");      // must read first
    const r = await call("notifications", {}, { origin: "you" });
    assert.equal(r.untrusted, true); assert.match(r.say, /2 new: Riya on WhatsApp: Lunch\?/);
    assert.equal((await call("notification_reply", { key: "k2", text: "ok" }, {})).level, "need");      // that one can't be answered
    const rep = await call("notification_reply", { key: "k1", text: "yes" }, { origin: "you" });
    assert.equal(rep.ok, true); assert.equal(rep.level, "confirm");
  } finally { p.stop(); }
});

test("screen_look: the picture goes to the brain once and is not kept; tap_at must be on it and asks", async () => {
  fresh();
  const p = await device("android", [{ id: "com.game", name: "Game" }], op => op.op === "screenshot"
    ? { ok: true, data: { image: "QUJD", mime: "image/jpeg", w: 720, h: 1280, app: { id: "com.game", name: "Game" } } } : { ok: true, data: { done: true } });
  const asked = autoAnswer(true);
  try {
    const look = await call("screen_look", {}, { origin: "brain" });
    assert.equal(look.ok, true); assert.ok(!JSON.stringify(look).includes("QUJD"));                  // not in the result, diary or dashboard
    assert.equal(rt.deviceHub.shot.image, "QUJD");
    // Through MCP the picture goes along as an image, once, and is then dropped.
    const res = JSON.parse((await mcpRespond("POST", JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "screen_look", arguments: {} } }))).body);
    assert.deepEqual(res.result.content.at(-1), { type: "image", data: "QUJD", mimeType: "image/jpeg" });
    assert.equal(rt.deviceHub.shot.image, null);
    assert.equal((await call("screen_act", { action: "tap_at", x: 900, y: 10 }, { origin: "brain" })).level, "need");   // off the picture
    const tap = await call("screen_act", { action: "tap_at", x: 300, y: 600 }, { origin: "brain" });
    assert.equal(tap.ok, true); assert.equal(asked.at(-1).level, "confirm");                         // a spot has no name: it asks
    assert.deepEqual(p.ops.at(-1).args.x, 300);
  } finally { p.stop(); }
});
