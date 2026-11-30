// The phone app's relay mode in the page (public/relay.js): /api calls and live events go to the computer through
// jassiNative.relayCall; the page's own files are fetched as normal; audio never goes over the relay.
import test from "node:test";
import assert from "node:assert/strict";

test("relay mode: /api goes through the app, files don't, events arrive in turns", async () => {
  const calls = [];
  let events = [{ type: "approval", data: { id: "ok_1", title: "Send to Aditi" } }, { type: "diary", data: { t: 1 } }];
  const native = { contract: 1, relay: true, relayCall: async c => {
    calls.push(c);
    if (c.path.startsWith("/api/events/poll")) { const out = { cursor: calls.length, events }; events = []; await new Promise(r => setTimeout(r, 10)); return { status: 200, type: "application/json", body: JSON.stringify(out) }; }
    if (c.path === "/api/state") return { status: 200, type: "application/json", body: '{"host":"node"}' };
    if (c.path.startsWith("/api/offline")) return { status: 503, type: "application/json", body: '{"error":"computer_offline","say":"Your computer is off"}' };
    return { status: 404, type: "application/json", body: '{"error":"not found"}' };
  } };
  const realFetches = [];
  globalThis.window = { jassiNative: native, fetch: async u => { realFetches.push(String(u)); return new Response("file"); }, EventSource: class {} };
  globalThis.location = new URL("https://appassets.androidplatform.net/index.html");
  const { RELAY } = await import("../public/relay.js?" + Date.now());
  assert.equal(RELAY, true);

  const st = await window.fetch("/api/state", { headers: { "x-here-page": "pg_00000000000000aa" } });
  assert.equal(st.status, 200); assert.deepEqual(await st.json(), { host: "node" });
  assert.equal(calls[0].method, "GET"); assert.equal(calls[0].headers["x-here-page"], "pg_00000000000000aa");

  await window.fetch("/api/step", { method: "POST", headers: { "content-type": "application/json" }, body: '{"a":1}' });
  assert.deepEqual([calls[1].method, calls[1].path, calls[1].body], ["POST", "/api/step", '{"a":1}']);

  const off = await window.fetch("https://appassets.androidplatform.net/api/offline?x=1");
  assert.equal(off.status, 503);
  assert.equal(calls[2].path, "/api/offline?x=1");

  const audio = await window.fetch("/api/transcribe", { method: "POST", body: new Blob(["RIFF"]) });
  assert.equal(audio.status, 501);                                 // audio never goes over the relay
  assert.equal(calls.length, 3);

  await window.fetch("app.js"); await window.fetch("https://fonts.googleapis.com/x");
  assert.deepEqual(realFetches, ["app.js", "https://fonts.googleapis.com/x"]);   // the page's own files: normal fetch
  assert.equal(calls.length, 3);

  const es = new window.EventSource("/api/events?page=pg_00000000000000aa&device=dev_abc123");
  const got = [];
  es.onopen = () => got.push("open");
  for (const t of ["hello", "approval", "diary"]) es.addEventListener(t, e => got.push(t + ":" + e.data));
  await new Promise(r => setTimeout(r, 120));
  es.close();
  assert.deepEqual(got.slice(0, 4), ["open", "hello:" + got[1].slice(6), 'approval:{"id":"ok_1","title":"Send to Aditi"}', 'diary:{"t":1}']);
  const polls = calls.filter(c => c.path.startsWith("/api/events/poll"));
  const q = new URLSearchParams(polls[0].path.split("?")[1]);
  assert.equal(q.get("page"), "pg_00000000000000aa"); assert.equal(q.get("device"), "dev_abc123"); assert.equal(q.get("wait"), "0");
  assert.equal(new URLSearchParams(polls[1].path.split("?")[1]).get("wait"), "25");   // then it waits on the computer
  delete globalThis.window; delete globalThis.location;
});

test("outside the phone app relay.js does nothing", async () => {
  globalThis.window = { jassiNative: { contract: 1 }, fetch: () => "real", EventSource: "real" };
  const { RELAY } = await import("../public/relay.js?" + (Date.now() + 1));
  assert.equal(RELAY, false);
  assert.equal(window.fetch(), "real"); assert.equal(window.EventSource, "real");
  delete globalThis.window;
});
