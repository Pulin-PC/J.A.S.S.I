// J.A.S.S.I Pay on Razorpay test mode (server/razorpay.js): test keys only, orders under the limit, links over it.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { rt, freshState, makeBus } from "../server/runtime.js";
import { makeDeviceHub } from "../server/device.js";
import { makeRazorpay, watchLink } from "../server/razorpay.js";
import { call } from "../server/tools.js";

const demo = JSON.parse(fs.readFileSync(new URL("../data/demo.json", import.meta.url), "utf8"));

function fakeRazorpay(statuses = ["created", "paid"]) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, method: init.method, body, auth: init.headers.authorization });
    const reply = url.endsWith("/orders") ? { id: "order_T1", status: "created", amount: body.amount }
      : url.endsWith("/payment_links") ? { id: "plink_T1", short_url: "https://rzp.io/rzp/T1", status: "created" }
      : url.includes("/payment_links/") ? { id: "plink_T1", status: statuses.shift() || "paid" }
      : null;
    return { ok: !!reply, status: reply ? 200 : 400, json: async () => reply || { error: { description: "bad request" } } };
  };
  return { calls, rp: makeRazorpay({ keyId: "rzp_test_abc", keySecret: "s3cret", fetchImpl }) };
}

function setup(rp) {
  const diary = [], spent = [];
  Object.assign(rt, { demo, state: freshState(), bus: makeBus(), deviceHub: makeDeviceHub(), save() {}, diary: e => diary.push(e),
    spentToday: () => 0, addSpent: n => spent.push(n), razorpay: rp,
    approvals: { request: async () => true, list: () => [] } });   // the fingerprint is given
  rt.state.settings.apps = { razorpay: true };
  return { diary, spent };
}

test("only test keys are used; a live key is refused", () => {
  assert.equal(makeRazorpay({ keyId: "rzp_test_x", keySecret: "y" }).ready, true);
  const live = makeRazorpay({ keyId: "rzp_live_x", keySecret: "y" });
  assert.equal(live.ready, false);
  assert.equal(live.live, true);
  assert.equal(makeRazorpay({ keyId: "rzp_test_x", keySecret: "" }).ready, false);
});

test("under the limit: a Razorpay test order in paise, paid from the allowance", async () => {
  const { calls, rp } = fakeRazorpay();
  const { spent } = setup(rp);
  const r = await call("pay", { to: "Riya", amount: 180, note: "chai" }, { origin: "you" });
  assert.equal(r.ok, true);
  assert.equal(r.level, "auto");
  assert.match(r.say, /Paid ₹180 to Riya .*order_T1/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.amount, 18000);
  assert.equal(calls[0].body.currency, "INR");
  assert.equal(calls[0].auth, "Basic " + Buffer.from("rzp_test_abc:s3cret").toString("base64"));
  assert.deepEqual(spent, [180]);
  assert.equal(rt.state.payments.at(-1).id, "order_T1");
});

test("a stricter 'pay on its own' setting sends a smaller amount to a payment link", async () => {
  const { calls, rp } = fakeRazorpay();
  setup(rp);
  rt.state.settings.autoPayUnder = 1000;
  const r = await call("pay", { to: "Ravi", amount: 1500 }, { origin: "you" });
  assert.equal(r.level, "fingerprint");
  assert.equal(r.open, "https://rzp.io/rzp/T1");
  assert.ok(calls[0].url.endsWith("/payment_links"));
});

test("at or over the limit: fingerprint, then a test payment link opens; nothing is spent until it's paid", async () => {
  const { calls, rp } = fakeRazorpay();
  const { spent } = setup(rp);
  const r = await call("pay", { to: "Ravi", amount: 6200, note: "rent" }, { origin: "you" });
  assert.equal(r.ok, true);
  assert.equal(r.level, "fingerprint");
  assert.equal(r.open, "https://rzp.io/rzp/T1");
  assert.match(r.say, /success@razorpay/);
  const b = calls[0].body;
  assert.equal(b.amount, 620000);
  assert.deepEqual(b.notify, { sms: false, email: false });
  assert.ok(b.expire_by > Date.now() / 1000 + 15 * 60);
  assert.deepEqual(spent, []);
});

test("a watched link reports paid once Razorpay says so", async () => {
  const { rp } = fakeRazorpay(["created", "created", "paid"]);
  const status = await new Promise(res => watchLink(rp, "plink_T1", res, { every: 5 }));
  assert.equal(status, "paid");
});

test("a Razorpay error comes back as a plain sentence, and nothing is spent", async () => {
  const rp = makeRazorpay({ keyId: "rzp_test_x", keySecret: "y", fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ error: { description: "Authentication failed" } }) }) });
  const { spent } = setup(rp);
  const r = await call("pay", { to: "Riya", amount: 100 }, { origin: "you" });
  assert.equal(r.ok, false);
  assert.equal(r.say, "Razorpay said: Authentication failed");
  assert.deepEqual(spent, []);
});

test("without keys J.A.S.S.I Pay stays the demo it was", async () => {
  setup(null);
  const r = await call("pay", { to: "Riya", amount: 180 }, { origin: "you" });
  assert.equal(r.ok, true);
  assert.equal(r.say, "Paid ₹180 to Riya.");
  assert.equal(r.mode, "test");
});
