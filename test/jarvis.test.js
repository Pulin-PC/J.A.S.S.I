// The Jarvis layer (server/jarvis.js): jobs at once, protocols, calls, texts, device controls, notifications, eyes.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { rt, freshState, makeBus, makeApprovals } from "../server/runtime.js";
import { classifyAll } from "../server/catalog.js";
import { makeDeviceHub, pairDevice, deviceFor, nextOp, deviceResult, saveScan, withDevice } from "../server/device.js";
import { call, stepToCall } from "../server/tools.js";
import { mcpRespond } from "../server/mcp.js";

const demo = JSON.parse(fs.readFileSync(new URL("../data/demo.json", import.meta.url), "utf8"));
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

const BOOK = [
  { name: "Mom", numbers: [{ number: "+91 98000 00002", label: "mobile" }] },
  { name: "Riya", numbers: [{ number: "080 2345 6789", label: "home" }, { number: "+919800000003", label: "mobile" }] },
  { name: "Pulin Chaudhari", numbers: [{ number: "+91 90000 11111", label: "mobile", primary: true }] },
  { name: "Aditi Sinha", numbers: [{ number: "9000022222" }] }, { name: "Aditi Rao", numbers: [{ number: "9000033333" }] },
];
const contactsOp = op => ({ ok: true, data: { matches: BOOK.filter(c => op.args.name.toLowerCase().split(" ").every(w => c.name.toLowerCase().includes(w))) } });

test("a scheduled protocol that sends something still asks", async () => {
  fresh();
  const phone = await device("android", [], contactsOp);
  const asked = autoAnswer(false);
  await call("protocol_save", { name: "nag", steps: [{ tool: "call_person", args: { to: "Mom" } }], at: "09:00" }, { origin: "you" });
  const r = await call("protocol_run", { name: "nag", scheduled: true }, { origin: "you" });
  assert.equal(asked.length, 1); assert.equal(r.results[0].ok, false);
  phone.stop();
});

test("call_person and send_sms: asked first, dialer's Call pressed, text checked before Send", async () => {
  fresh();
  let sent = false;
  const p = await device("android", [], op => {
    if (op.op === "contacts") return contactsOp(op);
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

test("calls use the contacts on the device: the real number is in the question, doubts are asked about", async () => {
  fresh();
  const p = await device("android", [], op => op.op === "contacts" ? contactsOp(op) : { ok: true, data: { how: "calling" } });
  const asked = autoAnswer(true);
  try {
    const r = await call("call_person", { to: "pulin chaudhari", number: "+911111111111" }, { origin: "you" });   // a caller can't slip in a number
    assert.equal(r.say, "Calling Pulin Chaudhari.");
    assert.equal(p.ops.find(o => o.op === "call").args.number, "+919000011111");
    assert.equal(asked[0].title, "Call Pulin Chaudhari"); assert.match(asked[0].detail, /\+919000011111/);
    const two = await call("call_person", { to: "Aditi" }, { origin: "you" });
    assert.equal(two.level, "need"); assert.match(two.say, /More than one contact matches "Aditi": Aditi Sinha, Aditi Rao\. Which one\?/);
    const none = await call("call_person", { to: "Nobody" }, { origin: "you" });
    assert.match(none.say, /couldn't find "Nobody" in your contacts/);
    assert.equal((await call("call_person", { to: "Riya" }, { origin: "you" })).ok, true);
    assert.equal(p.ops.filter(o => o.op === "call").at(-1).args.number, "+919800000003");   // the mobile, not the landline
    const n = p.ops.length;
    await call("call_person", { to: "+91 97417 59571" }, { origin: "you" });                  // a spoken number needs no lookup
    assert.deepEqual(p.ops.slice(n).map(o => o.op), ["call"]);
    assert.equal(asked.length, 3);                                                            // nothing was asked for the two doubts
  } finally { p.stop(); }
});

test("calls: no contacts permission, an old app, and a phone that isn't listening are each said plainly", async () => {
  fresh();
  for (const [error, words] of [["contacts_permission", /permission to read your contacts/], ["unknown_op", /Update the J\.A\.S\.S\.I app/], ["locked", /locked/]]) {
    const p = await device("android", [], () => ({ ok: false, error }));
    try { assert.match((await call("call_person", { to: "Mom" }, { origin: "you" })).say, words); } finally { p.stop(); rt.state.devices = {}; rt.deviceHub = makeDeviceHub(); }
  }
  const { deviceId } = await pairDevice({ platform: "android" });   // paired, but the app never asks for work
  const r = await withDevice(deviceId, () => call("call_person", { to: "+919741759571" }, { origin: "you" }));
  assert.equal(r.ok, false); assert.match(r.say, /Your phone isn't listening.*Accessibility/);
});

test("calls from an iPhone: a number opens the phone's own Call box; a name is asked for as a number", async () => {
  fresh();
  const asked = autoAnswer(true);
  const from = fn => withDevice("", fn, "ios");
  const r = await from(() => call("call_person", { to: "+91 97417 59571" }, { origin: "you" }));
  assert.equal(r.open, "tel:+919741759571"); assert.equal(r.dialed, false);
  assert.match((await from(() => call("call_person", { to: "Mom" }, { origin: "you" }))).say, /can't read the contacts.*call Mom on WhatsApp/);
  assert.equal((await from(() => call("call_person", { to: "Mom", via: "whatsapp" }, { origin: "you" }))).open, "https://wa.me/");
  assert.equal(asked.length, 2);
});

test("WhatsApp call on a Mac is one step, to the Mac only", async () => {
  fresh();
  const apps = [{ id: "net.whatsapp.whatsapp", name: "WhatsApp" }];
  const phone = await device("android", [{ id: "com.whatsapp", name: "WhatsApp" }], () => ({ ok: true, data: {} }));
  const mac = await device("macos", apps, op => ({ ok: true, data: { chat: "Aditi Sinha", calling: true, options: [] } }));
  const macId = Object.values(rt.state.devices).find(d => d.platform === "macos").id;
  autoAnswer(true, { device: macId });
  try {
    const r = await withDevice(macId, () => call("call_person", { to: "Aditi Sinha", via: "whatsapp", video: true }, { origin: "you" }));
    assert.equal(r.say, "Calling Aditi Sinha on WhatsApp video.");
    assert.deepEqual(mac.ops.map(o => [o.op, o.args.video]), [["chat_call", true]]);
    assert.equal(phone.ops.length, 0);
  } finally { phone.stop(); mac.stop(); }
});

test("a call asked on one device never looks up contacts or dials on another", async () => {
  fresh();
  const phone = await device("android", [], contactsOp);
  const mac = await device("macos", [], op => op.op === "contacts" ? contactsOp(op) : { ok: true, data: { how: "dial" } });
  const macId = Object.values(rt.state.devices).find(d => d.platform === "macos").id;
  autoAnswer(true, { device: macId });
  try {
    const r = await withDevice(macId, () => call("call_person", { to: "Mom" }, { origin: "you" }));
    assert.equal(r.say, "Mom's number is ready to dial. Tap Call.");
    assert.equal(phone.ops.length, 0);
    assert.deepEqual(mac.ops.map(o => o.op), ["contacts", "call"]);
  } finally { phone.stop(); mac.stop(); }
});

// A pretend WhatsApp on the phone: chat list -> search -> chat -> call button (-> "Start voice call?") -> ringing.
function fakeWhatsApp({ menu = false, ask = false, names = ["Aditi Sinha"] } = {}) {
  let screen = "list", q = "";
  const app = { id: "com.whatsapp", name: "WhatsApp" };
  const t = (n, text, extra = {}) => ({ n, role: "item", text, ...extra });
  const nodes = () => screen === "list" ? [t(0, "Search", { clickable: true })]
    : screen === "search" ? [t(0, q, { editable: true, hint: "Search…" }), ...(q ? names.map((x, i) => t(i + 1, x, { clickable: true })) : [])]
    : screen === "chat" ? [t(0, names[0]), ...(menu ? [t(1, "Call", { clickable: true })] : [t(1, "Video call", { clickable: true }), t(2, "Voice call", { clickable: true })]), t(3, "", { editable: true, hint: "Message" })]
    : screen === "menu" ? [t(0, "Voice call", { clickable: true }), t(1, "Video call", { clickable: true })]
    : screen === "ask" ? [t(0, "Start voice call?"), t(1, "Cancel", { clickable: true }), t(2, "Call", { clickable: true })]
    : [t(0, names[0]), t(1, "Ringing…")];
  const taps = [];
  return { taps, op: op => {
    if (op.op === "screen_read") return { ok: true, data: { app, nodes: nodes() } };
    if (op.op === "screen_act") {
      const hit = nodes().find(x => x.n === op.args.n);
      if (op.args.action === "type") q = op.args.text;
      else if (op.args.action === "tap") {
        taps.push(hit.text);
        if (screen === "list") screen = "search";
        else if (screen === "search") screen = "chat";
        else if (screen === "chat" && menu) screen = "menu";
        else if ((screen === "chat" || screen === "menu") && ask) screen = "ask";
        else screen = "ringing";
      }
      return { ok: true, data: { done: true } };
    }
    return op.op === "chat_call" ? { ok: false, error: "unknown_op" } : { ok: true, data: { done: true } };
  } };
}

for (const [label, opts, video, taps] of [
  ["voice", {}, false, ["Search", "Aditi Sinha", "Voice call"]],
  ["video", {}, true, ["Search", "Aditi Sinha", "Video call"]],
  ["one call button, then a confirm box", { menu: true, ask: true }, false, ["Search", "Aditi Sinha", "Call", "Voice call", "Call"]],
]) test(`WhatsApp ${label}: the chat is found by name, asked first, then its call button`, async () => {
  fresh();
  const wa = fakeWhatsApp(opts);
  const p = await device("android", [{ id: "com.whatsapp", name: "WhatsApp" }], wa.op);
  const asked = autoAnswer(true);
  try {
    const r = await call("call_person", { to: "Aditi Sinha", via: "whatsapp", video }, { origin: "you" });
    assert.equal(r.called, true, r.say); assert.deepEqual(wa.taps, taps);
    assert.equal(asked[0].title, `WhatsApp ${video ? "video" : "voice"} call Aditi Sinha`);
    assert.equal(p.ops.some(o => o.op === "contacts"), false);
  } finally { p.stop(); }
});

test("WhatsApp call: a no, or two chats with that name, calls nobody", async () => {
  fresh();
  const wa = fakeWhatsApp({ names: ["Aditi Sinha", "Aditi Rao"] });
  const p = await device("android", [{ id: "com.whatsapp", name: "WhatsApp" }], wa.op);
  try {
    autoAnswer(false);
    assert.equal((await call("call_person", { to: "Aditi", via: "whatsapp" }, { origin: "you" })).declined, true);
    assert.equal(p.ops.length, 0);
    rt.bus = makeBus(); rt.approvals = makeApprovals(rt.bus); autoAnswer(true);
    const r = await call("call_person", { to: "Aditi", via: "whatsapp" }, { origin: "you" });
    assert.equal(r.ok, false); assert.match(r.say, /More than one chat matches "Aditi".*I didn't call anyone/);
    assert.deepEqual(wa.taps, ["Search"]);
  } finally { p.stop(); }
});

test("voice: phone and WhatsApp calls are understood", async () => {
  const { Parser } = await import("../public/reflex.js");
  const first = t => { const s = new Parser([], []).parse(t); const x = [].concat(s.steps ?? s)[0]; return [x.kind, x.args]; };
  assert.deepEqual(first("call Pulin Chaudhari"), ["call", { to: "Pulin Chaudhari" }]);
  assert.deepEqual(first("WhatsApp call Mom"), ["call", { to: "Mom", via: "whatsapp" }]);
  assert.deepEqual(first("call Aditi Sinha on WhatsApp"), ["call", { to: "Aditi Sinha", via: "whatsapp" }]);
  assert.deepEqual(first("video call Riya"), ["call", { to: "Riya", via: "whatsapp", video: true }]);
  assert.deepEqual(stepToCall({ kind: "call", args: { to: "Riya", via: "whatsapp", video: true } }), ["call_person", { to: "Riya", via: "whatsapp", video: true }]);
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

test("timers ring only on the device that set them", async () => {
  fresh();
  rt.state.settings.apps = {};
  const phone = (await pairDevice({ platform: "android" })).deviceId, mac = (await pairDevice({ platform: "macos" })).deviceId;
  await withDevice(phone, () => call("set_timer", { seconds: 600, label: "Tea" }, { origin: "you" }));
  const { snapshot } = await import("../server/api.js");
  assert.equal((await withDevice(phone, () => snapshot())).timers.length, 1);
  assert.equal((await withDevice(mac, () => snapshot())).timers.length, 0);
});

test("the brain works one person's questions one at a time, each on the device it was asked on", async () => {
  fresh();
  const { ask } = await import("../server/brain.js");
  const phone = (await pairDevice({ platform: "android" })).deviceId, mac = (await pairDevice({ platform: "macos" })).deviceId;
  const during = [];
  rt.brainOnline = async () => true;
  rt.brainAsk = async q => { during.push([q.text, rt.brainCtx.from]); await sleep(40); during.push([q.text, rt.brainCtx.from]); return { say: "ok" }; };
  try {
    await Promise.all([withDevice(phone, () => ask("call Aditi")), withDevice(mac, () => ask("open Keynote"))]);
    // each question also tells the brain which device it was asked on, so it picks tools that work there
    assert.deepEqual(during, [["[asked on: Android phone]\ncall Aditi", phone], ["[asked on: Android phone]\ncall Aditi", phone], ["[asked on: Mac computer]\nopen Keynote", mac], ["[asked on: Mac computer]\nopen Keynote", mac]]);
    assert.equal(rt.brainCtx, null);   // between questions the brain's tools reach no device
  } finally { rt.brainOnline = null; rt.brainAsk = null; rt.brainTurn = null; }
});

test("the brain's tools reach no device when no question is open, and other AI apps never borrow a question's device", async () => {
  fresh();
  const { api } = await import("../server/api.js");
  rt.brainToken = "brain-secret";
  const p = await device("android", [], () => ({ ok: true, data: { how: "calling" } }));
  const callIt = auth => api("POST", "/mcp", JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "device", arguments: { action: "flashlight_on" } } }),
    { authorization: "Bearer " + auth, "content-type": "application/json" });
  try {
    rt.brainCtx = null;
    const r = JSON.parse((await callIt("brain-secret")).body);
    assert.match(r.result.content[0].text, /can't reach your phone/i);
    assert.equal(p.ops.length, 0);
    const macId = (await pairDevice({ platform: "macos" })).deviceId;
    rt.brainCtx = { id: "q1", from: macId, platform: "macos", page: "" };      // the Mac's question is open
    await callIt("brain-secret");
    assert.equal(p.ops.length, 0);                                            // the brain, working for the Mac, can't reach the phone
  } finally { p.stop(); rt.brainToken = ""; rt.brainCtx = null; }
});

test("WhatsApp call on a Mac: a call already open is said plainly; a call it couldn't see start is never called 'nobody was called'", async () => {
  // The button was pressed but no call window was seen: the call may well be ringing, so J.A.S.S.I asks you to check.
  for (const [reply, words] of [[{ ok: false, error: "busy" }, /already open.*didn't call anyone/], [{ ok: true, data: { chat: "Aditi Sinha", calling: false, options: [] } }, /tapped the voice call button for Aditi Sinha.*couldn't see the call start\. Please check/]]) {
    fresh();
    const mac = await device("macos", [{ id: "net.whatsapp.whatsapp", name: "WhatsApp" }], () => reply);
    const macId = Object.values(rt.state.devices).find(d => d.platform === "macos").id;
    autoAnswer(true, { device: macId });
    try {
      const r = await withDevice(macId, () => call("call_person", { to: "Aditi Sinha", via: "whatsapp" }, { origin: "you" }));
      assert.match(r.say, words); assert.notEqual(r.called, true);
    } finally { mac.stop(); }
  }
});
