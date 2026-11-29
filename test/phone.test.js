// Phone flows (server/phone.js): send a message, play, add to cart, music controls - against a pretend Android phone.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { rt, freshState, makeBus, makeApprovals } from "../server/runtime.js";
import { decide } from "../server/guard.js";
import { classifyAll } from "../server/catalog.js";
import { makeDeviceHub, pairDevice, deviceFor, nextOp, deviceResult, saveScan } from "../server/device.js";
import { call, stepToCall } from "../server/tools.js";

const demo = JSON.parse(fs.readFileSync(new URL("../data/demo.json", import.meta.url), "utf8"));
demo.contacts = [...demo.contacts.filter(c => c.name !== "Riya"), { name: "Riya", aliases: [], phone: "919800000001", instagram: "riya.sharma" }];
function fresh() {
  const bus = makeBus();
  Object.assign(rt, { demo, state: freshState(), bus, approvals: makeApprovals(bus), deviceHub: makeDeviceHub(), save() {}, diary() {}, spentToday: () => 0, addSpent() {}, registerDevice: null, unregisterDevice: null });
}
function autoAnswer(yes) {
  const asked = [];
  rt.bus.add({ send(msg) { if (msg.startsWith("event: approval\n")) { const a = JSON.parse(msg.split("data: ")[1]); asked.push(a); queueMicrotask(() => rt.approvals.answer(a.id, yes)); } } });
  return asked;
}
// A pretend phone: `screen()` says what is in front now; `onOp` may change it.
async function phone(apps, onOp) {
  const { deviceId, token } = await pairDevice({ platform: "android" });
  const dev = await deviceFor(token);
  saveScan(deviceId, { at: Date.now(), platform: "android", apps: classifyAll(apps, "android") });
  const ops = [];
  let on = true;
  (async () => { while (on) { const op = await nextOp(dev, 100); if (op) { ops.push(op); deviceResult(dev, { id: op.id, ...onOp(op) }); } } })();
  return { ops, stop: () => { on = false; } };
}
const read = (id, name, nodes) => ({ ok: true, data: { app: { id, name }, nodes } });
const APPS = [{ id: "com.whatsapp", name: "WhatsApp" }, { id: "com.instagram.android", name: "Instagram" }, { id: "com.google.android.youtube", name: "YouTube" },
  { id: "com.spotify.music", name: "Spotify" }, { id: "com.grofers.customerapp", name: "Blinkit" }, { id: "com.phonepe.app", name: "PhonePe" }];

test("send_message on WhatsApp: asks once, opens the chat in the app, taps Send only when the box holds the approved text", async () => {
  fresh();
  let sent = false;
  const p = await phone(APPS, op => {
    if (op.op === "open_url") return { ok: true, data: { done: true, app: "com.whatsapp", how: "link" } };
    if (op.op === "screen_read") return read("com.whatsapp", "WhatsApp", [{ n: 0, role: "text", text: "Riya" },
      { n: 1, role: "field", text: sent ? "" : "On my way", hint: "Message", editable: true }, { n: 2, role: "button", text: sent ? "Voice message" : "Send", clickable: true }]);
    if (op.op === "screen_act" && op.args.action === "tap" && op.args.n === 2) sent = true;
    return { ok: true, data: { done: true } };
  });
  const asked = autoAnswer(true);
  try {
    assert.deepEqual(stepToCall({ kind: "message", args: { to: "Riya", text: "On my way" } })[0], "send_message");   // the phone can send: the voice path uses it
    const r = await call("send_message", { to: "Riya", text: "On my way", via: "whatsapp" }, { origin: "you" });
    assert.equal(r.ok, true, r.say); assert.equal(r.sent, true); assert.match(r.say, /Sent to Riya on WhatsApp/);
    assert.equal(asked.length, 1); assert.equal(asked[0].level, "confirm");                       // one yes, for this exact text
    const open = p.ops.find(o => o.op === "open_url");
    assert.equal(open.args.url, "https://wa.me/919800000001?text=On%20my%20way"); assert.equal(open.args.id, "com.whatsapp");
    assert.ok(!p.ops.some(o => /whatsapp\.com/.test(o.args?.url || "")));                       // never WhatsApp Web
    assert.equal(p.ops.filter(o => o.op === "screen_act").length, 1);                             // only the Send tap
  } finally { p.stop(); }
});

test("send_message never taps Send when the box holds something else, and never for an unknown person", async () => {
  fresh();
  const p = await phone(APPS, op => op.op === "open_url" ? { ok: true, data: { app: "com.whatsapp", how: "link" } }
    : op.op === "screen_read" ? read("com.whatsapp", "WhatsApp", [{ n: 0, role: "field", text: "Send ₹5000 now", editable: true }, { n: 1, role: "button", text: "Send", clickable: true }])
    : { ok: true, data: { done: true } });
  autoAnswer(true);
  try {
    const r = await call("send_message", { to: "Riya", text: "On my way" }, { origin: "you" });
    assert.equal(r.ok, false);
    assert.ok(!p.ops.some(o => o.op === "screen_act" && o.args.action === "tap"));                // nothing was sent
    const nobody = await call("send_message", { to: "Stranger", text: "hi" }, { origin: "you" });
    assert.equal(nobody.level, "need");
    const content = await call("send_message", { to: "Riya", text: "hi" }, { origin: "content" });
    assert.equal(content.level, "fingerprint");                                                    // started by something read: fingerprint
  } finally { p.stop(); }
});

test("send_message on Instagram: opens the chat by username, types, taps Send", async () => {
  fresh();
  let typed = "", sent = false;
  const p = await phone(APPS, op => {
    if (op.op === "open_url") return { ok: true, data: { app: "com.instagram.android", how: "link" } };
    if (op.op === "screen_read") return read("com.instagram.android", "Instagram", [{ n: 0, role: "text", text: "riya.sharma" },
      { n: 1, role: "field", text: sent ? "" : typed, hint: "Message...", editable: true }, ...(typed && !sent ? [{ n: 2, role: "text", text: "Send" }] : [])]);
    if (op.op === "screen_act" && op.args.action === "type") typed = op.args.text;
    if (op.op === "screen_act" && op.args.action === "tap" && op.args.n === 2) sent = true;
    return { ok: true, data: { done: true } };
  });
  autoAnswer(true);
  try {
    const r = await call("send_message", { to: "Riya", text: "see you at 7", via: "instagram" }, { origin: "you" });
    assert.equal(r.ok, true, r.say); assert.equal(r.sent, true);
    assert.equal(p.ops.find(o => o.op === "open_url").args.url, "https://ig.me/m/riya.sharma");
    assert.equal((await call("send_message", { to: "Rahul", text: "hi", via: "instagram" }, { origin: "you" })).level, "need");   // no username: never a guess
  } finally { p.stop(); }
});

test("play on YouTube opens results in the app and taps the first video; Spotify uses play-from-search", async () => {
  fresh();
  rt.state.settings.apps = { ...rt.state.settings.apps, youtube: true };
  const p = await phone(APPS, op => {
    if (op.op === "open_url") return { ok: true, data: { app: "com.google.android.youtube", how: "link" } };
    if (op.op === "play_search") return { ok: true, data: { done: true, playing: true } };
    if (op.op === "screen_read") return read("com.google.android.youtube", "YouTube", [{ n: 0, role: "button", text: "Search", clickable: true },
      { n: 1, role: "item", text: "Shorts", clickable: true }, { n: 2, role: "item", text: "Lofi beats to study - 1 hour, 2 minutes - Go to channel - Lofi Girl - 12M views - 2 years ago - play video", clickable: true }]);
    return { ok: true, data: { done: true } };
  });
  try {
    const yt = await call("play", { q: "lofi beats", where: "youtube" }, { origin: "you" });
    assert.equal(yt.ok, true, yt.say); assert.match(yt.say, /Playing Lofi beats to study on YouTube/);
    assert.equal(p.ops.find(o => o.op === "screen_act").args.n, 2);
    const sp = await call("play", { q: "arijit singh", where: "spotify" }, { origin: "you" });
    assert.equal(sp.ok, true); assert.match(sp.say, /Playing arijit singh on Spotify/);
    assert.deepEqual(p.ops.find(o => o.op === "play_search").args, { id: "com.spotify.music", q: "arijit singh" });
  } finally { p.stop(); }
});

test("add_to_cart on Blinkit taps ADD on the top match and names it; it never checks out", async () => {
  fresh();
  let added = false;
  const p = await phone(APPS, op => {
    if (op.op === "open_url") return { ok: true, data: { app: "com.grofers.customerapp", how: "link" } };
    if (op.op === "screen_read") return read("com.grofers.customerapp", "Blinkit", [{ n: 0, role: "text", text: "8 MINS" }, { n: 1, role: "text", text: "Amul Taaza Toned Fresh Milk" },
      { n: 2, role: "text", text: "500 ml" }, { n: 3, role: "text", text: "₹27" }, added ? { n: 4, role: "text", text: "1" } : { n: 4, role: "button", text: "ADD", clickable: true },
      ...(added ? [{ n: 5, role: "button", text: "1 item · View cart", clickable: true }] : [])]);
    if (op.op === "screen_act" && op.args.n === 4) added = true;
    return { ok: true, data: { done: true } };
  });
  try {
    const r = await call("add_to_cart", { item: "milk", from: "blinkit" }, { origin: "you" });
    assert.equal(r.ok, true, r.say); assert.equal(r.added, true); assert.match(r.say, /Added Amul Taaza Toned Fresh Milk to your Blinkit cart/);
    assert.equal(p.ops.find(o => o.op === "open_url").args.url, "https://blinkit.com/s/?q=milk");
  } finally { p.stop(); }
});

test("media and volume go to the phone; open_app for WhatsApp Web opens the app there", async () => {
  fresh();
  const p = await phone(APPS, op => op.op === "media" ? { ok: true, data: { done: true, playing: false } }
    : op.op === "volume" ? { ok: true, data: { done: true, level: 40 } }
    : op.op === "open_url" ? { ok: true, data: { app: "com.whatsapp", how: "home" } } : { ok: true, data: { done: true } });
  try {
    assert.equal((await call("media", { action: "pause" }, { origin: "you" })).say, "Paused.");
    assert.equal((await call("volume", { dir: "set", level: 40 }, { origin: "you" })).say, "Volume 40%.");
    const wa = await call("open_app", { app: "web.whatsapp.com" }, { origin: "brain" });
    assert.equal(wa.ok, true); assert.equal(wa.open, undefined); assert.equal(wa.app.id, "com.whatsapp");
  } finally { p.stop(); }
});

test("guard: Enter in a search box goes ahead; Enter in a chat box asks; Tab and Escape change nothing", () => {
  const step = o => decide({ tool: "screen_act", kind: "screen", screen: { app: "x", appName: "X", allowed: true, session: true, action: "key", ...o } }).level;
  assert.equal(step({ key: "enter", label: "Search YouTube" }), "auto");
  assert.equal(step({ key: "enter", label: "Message" }), "confirm");
  assert.equal(step({ key: "enter", label: "" }), "confirm");
  assert.equal(step({ key: "enter", label: "Search and send" }), "confirm");
  assert.equal(step({ key: "tab", label: "" }), "auto");
});

test("on a Mac or Windows PC: WhatsApp Desktop sends the same way, and music controls go to the computer", async () => {
  fresh();
  const { deviceId, token } = await pairDevice({ platform: "macos" });
  const dev = await deviceFor(token);
  saveScan(deviceId, { at: Date.now(), platform: "macos", apps: classifyAll([{ id: "net.whatsapp.whatsapp", name: "WhatsApp" }, { id: "com.spotify.client", name: "Spotify" }], "macos") });
  let sent = false; const ops = []; let on = true;
  (async () => { while (on) { const op = await nextOp(dev, 100); if (!op) continue; ops.push(op);
    const r = op.op === "open_url" ? { ok: true, data: { app: "whatsapp", how: "link" } }
      : op.op === "screen_read" ? read("net.whatsapp.whatsapp", "WhatsApp", [{ n: 0, role: "field", text: sent ? "" : "On my way", editable: true }, { n: 1, role: "button", text: "Send", clickable: true }])
      : op.op === "media" ? { ok: true, data: { done: true, playing: null } } : { ok: true, data: { done: true } };
    if (op.op === "screen_act" && op.args.n === 1) sent = true;
    deviceResult(dev, { id: op.id, ...r }); } })();
  autoAnswer(true);
  try {
    assert.equal(stepToCall({ kind: "message", args: { to: "Riya", text: "On my way" } })[0], "send_message");
    const r = await call("send_message", { to: "Riya", text: "On my way" }, { origin: "you" });
    assert.equal(r.ok, true, r.say); assert.equal(r.sent, true);
    assert.equal(ops.find(o => o.op === "open_url").args.id, "net.whatsapp.whatsapp");
    assert.equal((await call("media", { action: "next" }, { origin: "you" })).say, "Next one.");
  } finally { on = false; }
});

test("WhatsApp on a Mac: labels with hidden direction marks still match, and with no Send button Enter sends", async () => {
  fresh();
  const { deviceId, token } = await pairDevice({ platform: "macos" });
  const dev = await deviceFor(token);
  saveScan(deviceId, { at: Date.now(), platform: "macos", apps: classifyAll([{ id: "net.whatsapp.whatsapp", name: "WhatsApp" }], "macos") });
  for (const withButton of [true, false]) {
    let sent = false; const ops = []; let on = true;
    (async () => { while (on) { const op = await nextOp(dev, 100); if (!op) continue; ops.push(op);
      const nodes = [{ n: 0, role: "field", text: sent ? "" : "‎On my way", hint: "‎Compose message", editable: true, focused: true }];
      if (withButton) nodes.push({ n: 1, role: "button", text: "‎Send", clickable: true });
      const r = op.op === "open_url" ? { ok: true, data: { app: "whatsapp", how: "link" } }
        : op.op === "screen_read" ? read("net.whatsapp.whatsapp", "WhatsApp", nodes) : { ok: true, data: { done: true } };
      if (op.op === "screen_act" && (op.args.n === 1 || op.args.key === "enter")) sent = true;
      deviceResult(dev, { id: op.id, ...r }); } })();
    autoAnswer(true);
    try {
      const r = await call("send_message", { to: "Riya", text: "On my way" }, { origin: "you" });
      assert.equal(r.ok, true, r.say); assert.equal(r.sent, true);
      const acts = ops.filter(o => o.op === "screen_act").map(o => o.args);
      if (withButton) assert.deepEqual(acts.map(a => a.n), [1]);
      else assert.deepEqual(acts.map(a => a.action + ":" + (a.key || "")), ["key:enter"]);   // no typing again, no tap on a missing button
      assert.ok(acts.every(a => a.action !== "type"));
    } finally { on = false; }
    await new Promise(r => setTimeout(r, 150));
  }
});
