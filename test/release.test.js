// New releases reach each running app once per version, as an update_check op on its private line.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { rt, freshState, makeBus, makeApprovals } from "../server/runtime.js";
import { makeDeviceHub, pairDevice } from "../server/device.js";
import { api } from "../server/api.js";
import { _setCacheForTests } from "../server/release.js";

const demo = JSON.parse(fs.readFileSync(new URL("../data/demo.json", import.meta.url), "utf8"));
const next = async token => { const r = await api("GET", "/api/device/next", "", { authorization: "Bearer " + token }, new URLSearchParams("wait=0")); return r.status === 200 ? JSON.parse(r.body) : null; };

test("each app hears about a new version once, iPhones never", async () => {
  const bus = makeBus();
  Object.assign(rt, { demo, state: freshState(), bus, approvals: makeApprovals(bus), deviceHub: makeDeviceHub(), save() {}, diary() {}, spentToday: () => 0, addSpent() {}, registerDevice: null, unregisterDevice: null, checkReleases: true });
  _setCacheForTests({ desktop: "0.2.0", android: "0.2.0" });
  const mac = await pairDevice({ platform: "macos" }), phone = await pairDevice({ platform: "android" }), ios = await pairDevice({ platform: "ios" });
  const m1 = await next(mac.token);
  assert.equal(m1.op, "update_check");
  assert.deepEqual(m1.args, { version: "0.2.0" });
  assert.equal(await next(mac.token), null);                 // only once
  assert.equal((await next(phone.token)).op, "update_check");
  assert.equal(await next(ios.token), null);
  _setCacheForTests({ desktop: "0.2.1", android: "0.2.0" });
  assert.equal((await next(mac.token)).args.version, "0.2.1"); // the next version: told again
  assert.equal(await next(phone.token), null);
});

test("tests and other hosts never ask GitHub unless they opt in", async () => {
  rt.checkReleases = false;
  _setCacheForTests({ desktop: "9.9.9", android: "9.9.9" });
  const dev = await pairDevice({ platform: "android" });
  assert.equal(await next(dev.token), null);
  rt.checkReleases = true;
});

