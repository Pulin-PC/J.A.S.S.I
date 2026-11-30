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
// A pretend person looking at one device (or page): sees and answers only what was asked there.
function autoAnswer(yes, viewer = {}) {
  const asked = [];
  rt.bus.add({ ...viewer, send(msg) { if (msg.startsWith("event: approval\n")) { const a = JSON.parse(msg.split("data: ")[1]); asked.push(a); queueMicrotask(() => rt.approvals.answer(a.id, yes)); } } });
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


// A pretend WhatsApp on Android, worked one screen step at a time: chat list → search → results → chat.
function fakeWhatsApp(chats, { draft = "" } = {}) {
  const st = { screen: "list", query: "", open: "", box: draft, sent: [] };
  const nodes = () => {
    if (st.screen === "list") return [{ n: 0, role: "button", text: "", hint: "Search", clickable: true }, { n: 1, role: "text", text: "Chats" }];
    if (st.screen === "search") return [{ n: 0, role: "field", text: st.query, hint: "Search…", editable: true },
      ...chats.filter(c => st.query && c.toLowerCase().includes(st.query.toLowerCase())).map((c, i) => ({ n: 10 + i, role: "text", text: c, clickable: true }))];
    return [{ n: 0, role: "text", text: st.open }, { n: 1, role: "field", text: st.box, hint: "Message", editable: true }, { n: 2, role: "button", text: st.box ? "Send" : "Voice message", clickable: true }];
  };
  const onOp = op => {
    if (op.op === "chat_send" || op.op === "chat_clear") return { ok: false, error: "unknown_op" };
    if (op.op === "open_app") return { ok: true, data: { done: true } };
    if (op.op === "screen_read") return read("com.whatsapp", "WhatsApp", nodes());
    if (op.op === "screen_act") {
      const a = op.args;
      if (a.action === "back") { st.screen = "list"; st.query = ""; }
      else if (st.screen === "list" && a.action === "tap" && a.n === 0) st.screen = "search";
      else if (st.screen === "search" && a.action === "type") st.query = a.text;
      else if (st.screen === "search" && a.action === "tap" && a.n >= 10) { st.open = nodes().find(x => x.n === a.n).text; st.screen = "chat"; }
      else if (st.screen === "chat" && a.action === "type" && a.n === 1) st.box = a.text;
      else if (st.screen === "chat" && a.action === "tap" && a.n === 2 && st.box) { st.sent.push([st.open, st.box]); st.box = ""; }
      return { ok: true, data: { done: true } };
    }
    return { ok: true, data: { done: true } };
  };
  return { st, onOp };
}

test("WhatsApp by name on Android: finds the real chat in WhatsApp's search, asks once, sends only there", async () => {
  fresh();
  const wa = fakeWhatsApp(["Aditi Sinha", "Aditya Rao", "Mom"]);
  const p = await phone(APPS, wa.onOp);
  const asked = autoAnswer(true);
  try {
    assert.deepEqual(stepToCall({ kind: "message", args: { to: "Aditi Sinha", text: "Good night" } }), ["send_message", { to: "Aditi Sinha", text: "Good night", via: "whatsapp" }]);
    const r = await call("send_message", { to: "Aditi Sinha", text: "Good night", via: "whatsapp" }, { origin: "you" });
    assert.equal(r.ok, true, r.say); assert.equal(r.sent, true); assert.equal(r.say, "Sent to Aditi Sinha on WhatsApp.");
    assert.deepEqual(wa.st.sent, [["Aditi Sinha", "Good night"]]);
    assert.equal(asked.length, 1); assert.equal(asked[0].level, "confirm");
    assert.ok(!p.ops.some(o => /wa\.me|whatsapp\.com/.test(o.args?.url || "")));                 // never a guessed number, never WhatsApp Web
    // "Aditi" alone: one chat starts with it as a whole word, so that one
    const r2 = await call("send_message", { to: "aditi", text: "Hi", via: "whatsapp" }, { origin: "you" });
    assert.equal(r2.ok, true, r2.say); assert.deepEqual(wa.st.sent.at(-1), ["Aditi Sinha", "Hi"]);
  } finally { p.stop(); }
});

test("WhatsApp by name: two matching chats or none means nothing is sent, and a draft is never overwritten", async () => {
  fresh();
  let wa = fakeWhatsApp(["Aditi Sinha", "Aditi Rao"]);
  let p = await phone(APPS, wa.onOp);
  autoAnswer(true);
  try {
    const two = await call("send_message", { to: "Aditi", text: "Hi", via: "whatsapp" }, { origin: "you" });
    assert.equal(two.ok, false); assert.match(two.say, /Aditi Sinha, Aditi Rao.*Which one/);
    const none = await call("send_message", { to: "Zoya", text: "Hi", via: "whatsapp" }, { origin: "you" });
    assert.equal(none.ok, false); assert.match(none.say, /couldn't find a chat called "Zoya"/);
    assert.deepEqual(wa.st.sent, []);
    const content = await call("send_message", { to: "Aditi Sinha", text: "hi", via: "whatsapp" }, { origin: "content" });
    assert.equal(content.level, "fingerprint");                                                    // started by something read: fingerprint
  } finally { p.stop(); }
  fresh();
  wa = fakeWhatsApp(["Aditi Sinha"], { draft: "Send ₹5000 now" });
  p = await phone(APPS, wa.onOp);
  autoAnswer(true);
  try {
    const r = await call("send_message", { to: "Aditi Sinha", text: "Hi", via: "whatsapp" }, { origin: "you" });
    assert.equal(r.ok, false); assert.match(r.say, /unsent draft/); assert.deepEqual(wa.st.sent, []);
  } finally { p.stop(); }
});

test("WhatsApp on a Mac: the chat is made ready while you're asked, a yes only sends, a no clears the box", async () => {
  fresh();
  const { deviceId, token } = await pairDevice({ platform: "macos" });
  const dev = await deviceFor(token);
  saveScan(deviceId, { at: Date.now(), platform: "macos", apps: classifyAll([{ id: "net.whatsapp.whatsapp", name: "WhatsApp" }], "macos") });
  const ops = []; let on = true, chats = ["Aditi Sinha"];
  (async () => { while (on) { const op = await nextOp(dev, 100); if (!op) continue; ops.push(op);
    let r = { ok: true, data: { done: true } };
    if (op.op === "chat_send") {
      const hits = chats.filter(c => c.toLowerCase() === op.args.to.toLowerCase() || c.toLowerCase().startsWith(op.args.to.toLowerCase() + " "));
      r = !hits.length ? { ok: false, error: "no_chat" } : hits.length > 1 ? { ok: true, data: { chat: "", sent: false, options: hits } } : { ok: true, data: { chat: hits[0], sent: !!op.args.send, options: [] } };
    }
    if (op.op === "chat_clear") r = { ok: true, data: { cleared: true } };
    deviceResult(dev, { id: op.id, ...r }); } })();
  try {
    let asked = autoAnswer(true);
    const r = await call("send_message", { to: "aditi", text: "Good night", via: "whatsapp" }, { origin: "you" });
    assert.equal(r.ok, true, r.say); assert.equal(r.say, "Sent to Aditi Sinha on WhatsApp.");
    const sends = ops.filter(o => o.op === "chat_send").map(o => [o.args.to, o.args.send]);
    assert.deepEqual(sends, [["aditi", false], ["Aditi Sinha", true]]);                             // ready during the question, then only the send
    assert.equal(asked.length, 1);
  } finally { on = false; }
});

test("WhatsApp: a name that matches no chat or two takes the question back at once", async () => {
  fresh();
  const { deviceId, token } = await pairDevice({ platform: "macos" });
  const dev = await deviceFor(token);
  saveScan(deviceId, { at: Date.now(), platform: "macos", apps: classifyAll([{ id: "net.whatsapp.whatsapp", name: "WhatsApp" }], "macos") });
  const ops = []; let on = true;
  (async () => { while (on) { const op = await nextOp(dev, 100); if (!op) continue; ops.push(op);
    const r = op.op === "chat_send" ? (op.args.to === "Riya" ? { ok: true, data: { chat: "", sent: false, options: ["Riya Sharma", "Riya Patel"] } } : op.args.to === "Zoya" ? { ok: false, error: "no_chat" } : { ok: true, data: { chat: op.args.to, sent: false, options: [] } })
      : { ok: true, data: { cleared: true } };
    deviceResult(dev, { id: op.id, ...r }); } })();
  try {
    const done = [];
    rt.bus.add({ send(msg) { if (msg.startsWith("event: approval_done\n")) done.push(JSON.parse(msg.split("data: ")[1])); } });
    const t0 = Date.now();
    const two = await call("send_message", { to: "Riya", text: "Hi", via: "whatsapp" }, { origin: "you" });   // nobody answers: the question is withdrawn
    assert.ok(Date.now() - t0 < 3000);
    assert.equal(two.ok, false); assert.match(two.say, /Riya Sharma, Riya Patel/); assert.equal(done.at(-1).yes, false);
    const none = await call("send_message", { to: "Zoya", text: "Hi", via: "whatsapp" }, { origin: "you" });
    assert.match(none.say, /couldn't find a chat called "Zoya"/);
    // A plain no: the box is cleared, nothing sent
    const asked = [];
    rt.bus.add({ send(msg) { if (msg.startsWith("event: approval\n")) { const a = JSON.parse(msg.split("data: ")[1]); asked.push(a); setTimeout(() => rt.approvals.answer(a.id, false), 50); } } });
    const no = await call("send_message", { to: "Aditi Sinha", text: "Hi", via: "whatsapp" }, { origin: "you" });
    assert.equal(no.declined, true);
    await new Promise(r => setTimeout(r, 150));
    assert.ok(ops.some(o => o.op === "chat_clear" && o.args.to === "Aditi Sinha"));
    assert.ok(!ops.some(o => o.op === "chat_send" && o.args.send));
  } finally { on = false; }
});

test("voice: WhatsApp names said with capitals are the whole name, never part of the message", async () => {
  const { Parser } = await import("../public/reflex.js");
  const p = new Parser([{ name: "Aditi" }, { name: "Mom" }]);
  const one = t => { const s = p.parse(t); assert.equal(s.length, 1, t); return [s[0].kind, s[0].args.to, s[0].args.text]; };
  assert.deepEqual(one("message Aditi Sinha good night on WhatsApp"), ["message", "Aditi Sinha", "good night"]);
  assert.deepEqual(one("message good night to Aditi Sinha on WhatsApp"), ["message", "Aditi Sinha", "good night"]);
  assert.deepEqual(one("Send a message to Aditi Sinha"), ["message", "Aditi Sinha", ""]);   // asks what to say
  assert.deepEqual(one("whatsapp Aditi Sinha saying good night"), ["message", "Aditi Sinha", "good night"]);
  assert.deepEqual(one("tell Mom I'm home"), ["message", "Mom", "I'm home"]);
  assert.deepEqual(one("Massage Aditi Sinha good night on WhatsApp"), ["message", "Aditi Sinha", "good night"]);   // misheard "message"
  assert.deepEqual(one("send a massage to Aditi Sinha"), ["message", "Aditi Sinha", ""]);
});

test("this device only: asked on the Mac, nothing ever goes to the phone (same account, both online)", async () => {
  fresh();
  const { withDevice } = await import("../server/device.js");
  const { phoneApp } = await import("../server/phone.js");
  const pair = async (platform, apps) => {
    const { deviceId, token } = await pairDevice({ platform });
    const dev = await deviceFor(token);
    saveScan(deviceId, { at: Date.now(), platform, apps: classifyAll(apps, platform) });
    return { id: deviceId, dev };
  };
  const mac = await pair("macos", [{ id: "net.whatsapp.whatsapp", name: "WhatsApp" }]);
  const droid = await pair("android", [{ id: "com.whatsapp", name: "WhatsApp" }]);
  const seen = { [mac.id]: [], [droid.id]: [] };
  let on = true;
  for (const d of [mac, droid]) (async () => { while (on) { const op = await nextOp(d.dev, 50); if (!op) continue; seen[d.id].push(op.op);
    const r = op.op === "chat_send" ? { ok: true, data: { chat: "Aditi Sinha", sent: !!op.args.send, options: [] } } : { ok: true, data: { done: true } };
    deviceResult(d.dev, { id: op.id, ...r }); } })();
  autoAnswer(true, { device: mac.id });
  try {
    await new Promise(r => setTimeout(r, 120));   // both have been seen: both online
    assert.equal(withDevice(mac.id, () => phoneApp("whatsapp")).target.device, mac.id);
    assert.equal(withDevice(droid.id, () => phoneApp("whatsapp")).id, "com.whatsapp");
    const r = await withDevice(mac.id, () => call("send_message", { to: "Aditi Sinha", text: "Good night", via: "whatsapp" }, { origin: "you" }));
    assert.equal(r.ok, true, r.say);
    assert.ok(seen[mac.id].includes("chat_send"));
    assert.deepEqual(seen[droid.id], []);                                                        // the phone was never asked anything
    // A plain browser on the Mac (no device id, only its user agent): still Macs only.
    const { platformOf } = await import("../server/device.js");
    const macUA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
    assert.equal(platformOf(macUA), "macos");
    assert.equal(platformOf("Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/130 Mobile Safari/537.36"), "android");
    assert.equal(withDevice("", () => phoneApp("whatsapp"), "macos").target.device, mac.id);
    const b = await withDevice("", () => call("send_message", { to: "Aditi Sinha", text: "Test", via: "whatsapp" }, { origin: "you" }), "macos");
    assert.equal(b.ok, true, b.say); assert.deepEqual(seen[droid.id], []);
    // A step aimed at the phone from the Mac is refused outright.
    const { deviceOp } = await import("../server/device.js");
    const x = await withDevice(mac.id, () => deviceOp("screen_read", {}, 500, { device: droid.id }));
    assert.equal(x.ok, false); assert.equal(x.error, "offline");
    assert.deepEqual(seen[droid.id], []);
  } finally { on = false; }
});
