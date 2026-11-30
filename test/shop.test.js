// Shopping apps: "open myntra and search skirt" searches inside Myntra, never on Google.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { Parser } from "../public/reflex.js";
import { rt, freshState, makeBus, makeApprovals } from "../server/runtime.js";
import { makeDeviceHub, pairDevice, deviceFor, nextOp, deviceResult, saveScan, withDevice } from "../server/device.js";
import { classifyAll } from "../server/catalog.js";
import { call, stepToCall } from "../server/tools.js";

const demo = JSON.parse(fs.readFileSync(new URL("../data/demo.json", import.meta.url), "utf8"));
const parser = new Parser(demo.contacts, demo.blocked_apps);
const steps = t => parser.parse(t).map(s => [s.kind, s.args]);

test("Aditi's sentences: the search stays inside the shopping app", () => {
  for (const [said, app, q] of [["open myntra and search skirt", "myntra", "skirt"], ["Open Myntra nd search skirt", "myntra", "skirt"],
    ["Open ajio app and search for mini skirt", "ajio", "mini skirt"], ["open meesho & search kurta", "meesho", "kurta"]]) {
    assert.deepEqual(steps(said), [["open_app", { app }], ["search", { q, engine: app }]], said);
  }
  assert.deepEqual(steps("show me sneakers on ajio"), [["search", { q: "sneakers", engine: "ajio" }]]);
  assert.deepEqual(steps("search for skirt on myntra"), [["search", { q: "skirt", engine: "myntra" }]]);
  assert.deepEqual(steps("open ajio website"), [["open_app", { app: "ajio", web: true }]]);
  assert.equal(steps("open ajio web and search mini skirt")[1][1].web, true);
  // Any other app: searched inside that app (by the brain), never turned into a Google search.
  assert.deepEqual(steps("open pharmeasy and search crocin").map(s => s[0]), ["unknown"]);
  assert.deepEqual(steps("open myntra and search skirt on google")[1], ["search", { q: "skirt", engine: "google" }]);
});

async function onPhone(how, screen) {
  const bus = makeBus();
  Object.assign(rt, { demo, state: freshState(), bus, approvals: makeApprovals(bus), deviceHub: makeDeviceHub(), save() {}, diary() {}, spentToday: () => 0, addSpent() {}, registerDevice: null, unregisterDevice: null });
  const { deviceId, token } = await pairDevice({ platform: "android" });
  const dev = await deviceFor(token);
  saveScan(deviceId, { at: Date.now(), platform: "android", apps: classifyAll([{ id: "com.ril.ajio", name: "AJIO" }, { id: "com.myntra.android", name: "Myntra" }], "android") });
  const ops = [];
  let on = true, typed = "";
  (async () => { while (on) { const op = await nextOp(dev, 100); if (!op) continue; ops.push(op);
    if (op.args.action === "type") typed = op.args.text;
    deviceResult(dev, { id: op.id, ok: true, data: op.op === "open_url" ? { app: op.args.id, how } : op.op === "screen_read" ? screen(typed) : { done: true } }); } })();
  return { deviceId, ops, stop: () => { on = false; } };
}

test("the search opens in the installed app with its own search link", async () => {
  const p = await onPhone("link");
  try {
    const [, args] = stepToCall(parser.parse("open ajio and search mini skirt")[1]);
    const r = await withDevice(p.deviceId, () => call("web_search", args, { origin: "you" }), "android");
    assert.equal(r.ok, true, r.say); assert.equal(r.open, undefined);
    assert.match(r.say, /Searching AJIO for "mini skirt"/);
    assert.deepEqual(p.ops.map(o => [o.op, o.args.id, o.args.url]), [["open_url", "com.ril.ajio", "https://www.ajio.com/search/?text=mini%20skirt"]]);
  } finally { p.stop(); }
});

test("an app that only opens its home screen: the words are typed into its search bar", async () => {
  const p = await onPhone("home", typed => ({ app: { id: "com.myntra.android", name: "Myntra" }, nodes: [{ n: 0, role: "field", text: typed, hint: "Search for products", editable: true }] }));
  try {
    const r = await withDevice(p.deviceId, () => call("web_search", { q: "skirt", engine: "myntra" }, { origin: "you" }), "android");
    assert.equal(r.ok, true, r.say); assert.equal(r.searched, true); assert.equal(r.open, undefined);
    assert.equal(p.ops.find(o => o.args.action === "type").args.text, "skirt");
  } finally { p.stop(); }
});

test("no phone to work with: the app's own search link is opened (the phone hands it to the app)", async () => {
  const bus = makeBus();
  Object.assign(rt, { demo, state: freshState(), bus, approvals: makeApprovals(bus), deviceHub: makeDeviceHub(), save() {}, diary() {}, spentToday: () => 0, addSpent() {} });
  const r = await call("web_search", { q: "skirt", engine: "myntra" }, { origin: "you" });
  assert.equal(r.open, "https://www.myntra.com/skirt?rawQuery=skirt");
  const o = await call("open_app", { app: "ajio" }, { origin: "you" });
  assert.equal(o.ok, true, o.say); assert.equal(o.open, "https://www.ajio.com");
});
