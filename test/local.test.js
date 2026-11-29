// Apps on the user's computer: one app list per device, connections routed to the device that has the app,
// the guard's rules for local scripts, and Code Mode calling a local app through a pretend Mac.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { rt, freshState, makeBus, makeApprovals } from "../server/runtime.js";
import { makeDeviceHub, pairDevice, deviceFor, nextOp, deviceResult } from "../server/device.js";
import { api } from "../server/api.js";
import { call } from "../server/tools.js";
import { runScript } from "../server/sandbox.js";

const demo = JSON.parse(fs.readFileSync(new URL("../data/demo.json", import.meta.url), "utf8"));
function fresh() {
  const bus = makeBus();
  Object.assign(rt, { demo, state: freshState(), bus, approvals: makeApprovals(bus), deviceHub: makeDeviceHub(), save() {}, diary() {}, spentToday: () => 0, addSpent() {}, registerDevice: null, unregisterDevice: null });
}
const post = async (path, body) => JSON.parse((await api("POST", path, JSON.stringify(body))).body);
const state = async () => JSON.parse((await api("GET", "/api/state", "")).body);
// A pretend native app that answers ops and remembers which ones reached it.
function pretend(dev, answer) {
  const got = [];
  let on = true;
  (async () => { while (on) { const op = await nextOp(dev, 100); if (op) { got.push(op); deviceResult(dev, { id: op.id, ...answer(op) }); } } })();
  return { got, stop: () => { on = false; } };
}
const MAC_APPS = [{ id: "org.blenderfoundation.blender", name: "Blender", local: "blender" }, { id: "com.apple.iwork.keynote", name: "Keynote", local: "script" }, { id: "com.apple.textedit", name: "TextEdit", local: "" }];
const PHONE_APPS = [{ id: "com.whatsapp", name: "WhatsApp" }, { id: "com.spotify.music", name: "Spotify" }];
const blenderAnswer = op => op.op === "local_connect" ? { ok: true, data: { kind: "blender", info: { version: "5.2.2 LTS" } } }
  : { ok: true, data: { kind: "blender", response: { status: "ok", result: { made: "Cube.001", code: op.args.code } } } };

test("each device keeps its own app list: scanning the phone keeps the Mac's apps and connections", async () => {
  fresh();
  const mac = await pairDevice({ platform: "macos", name: "Mac" }), phone = await pairDevice({ platform: "android", name: "Phone" });
  const macDev = await deviceFor(mac.token), phoneDev = await deviceFor(phone.token);
  const m = pretend(macDev, blenderAnswer), p = pretend(phoneDev, () => ({ ok: false, error: "unsupported" }));
  try {
    await post("/api/device/apps", { deviceId: mac.deviceId, platform: "macos", apps: MAC_APPS });
    const c = await post("/api/local/connect", { id: "org.blenderfoundation.blender" });
    assert.equal(c.ok, true, c.say);
    await post("/api/device/apps", { deviceId: phone.deviceId, platform: "android", apps: PHONE_APPS });   // the bug: this used to wipe the Mac
    const s = await state();
    assert.equal(Object.keys(s.scans).length, 2);
    assert.equal(s.scans[mac.deviceId].apps.find(a => a.id === "org.blenderfoundation.blender").tier, "local");
    assert.ok(s.scans[phone.deviceId].apps.some(a => a.id === "com.whatsapp"));
    assert.equal(s.local["org.blenderfoundation.blender"].on, true);
    assert.equal(s.local["org.blenderfoundation.blender"].device, mac.deviceId);
    // Blender calls go to the Mac only, even though the phone was heard from last.
    const r = await call("blender/run_python", { code: "import bpy\nresult = {}" }, { origin: "brain" });
    assert.equal(r.ok, true, r.say);
    assert.ok(m.got.some(o => o.op === "local_call"));
    assert.ok(!p.got.some(o => o.op.startsWith("local_")));
    // Rescanning the Mac without Blender removes only the Mac's Blender connection.
    await post("/api/device/apps", { deviceId: mac.deviceId, platform: "macos", apps: MAC_APPS.slice(1) });
    assert.equal((await state()).local["org.blenderfoundation.blender"], undefined);
  } finally { m.stop(); p.stop(); }
});

test("an old single app list is kept, and a page without its device id still gets its own list", async () => {
  fresh();
  rt.state.scan = { at: 1, platform: "macos", apps: [{ id: "org.blenderfoundation.blender", name: "Blender", tier: "local", local: "blender" }] };
  const s = await state();
  assert.equal(s.scans["p:macos"].apps[0].id, "org.blenderfoundation.blender");
  await post("/api/device/apps", { platform: "android", apps: PHONE_APPS });
  assert.deepEqual(Object.keys((await state()).scans).sort(), ["p:android", "p:macos"]);
  const mac = await pairDevice({ platform: "macos" });
  await post("/api/device/apps", { deviceId: mac.deviceId, platform: "macos", apps: MAC_APPS });
  assert.deepEqual(Object.keys((await state()).scans).sort(), [mac.deviceId, "p:android"].sort());   // the old Mac list is replaced
});

test("guard: saving or deleting in a local app asks first, scene work doesn't; Code Mode reaches the app", async () => {
  fresh();
  const mac = await pairDevice({ platform: "macos" });
  const m = pretend(await deviceFor(mac.token), blenderAnswer);
  const asked = [];
  rt.bus.add({ send(msg) { if (msg.startsWith("event: approval\n")) { const a = JSON.parse(msg.split("data: ")[1]); asked.push(a); queueMicrotask(() => rt.approvals.answer(a.id, false)); } } });
  try {
    await post("/api/device/apps", { deviceId: mac.deviceId, platform: "macos", apps: MAC_APPS });
    await post("/api/local/connect", { id: "org.blenderfoundation.blender" });
    assert.equal((await call("blender/run_python", { code: "bpy.ops.mesh.primitive_cube_add()" }, { origin: "brain" })).level, "auto");
    const save = await call("blender/run_python", { code: "bpy.ops.wm.save_mainfile()" }, { origin: "brain" });
    assert.equal(save.declined, true);
    assert.match(asked[0].reason, /save over/);
    const r = await runScript('const a = await blender.run_python({ code: "x = 1" }); const s = await blender.scene({}); return done("made " + a.result.made);', { origin: "brain" });
    assert.equal(r.say, "made Cube.001");
    assert.equal(r.calls, 2);
  } finally { m.stop(); }
});
