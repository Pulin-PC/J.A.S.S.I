// The phone-to-computer link (server/relay.js, server/account.js): a relayed request runs through the same api()
// as a local one, carries nothing it shouldn't, and never reaches the brain's private line; live events keep the
// "this device only" rule; the account sign-in stays in a private file on the computer.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { rt, freshState, makeBus, makeApprovals } from "../server/runtime.js";
import { makeDeviceHub, pairDevice, withDevice } from "../server/device.js";
import { runCall, eventsPoll, makeRelay } from "../server/relay.js";
import { makeAccount } from "../server/account.js";

const fresh = () => { const bus = makeBus(); Object.assign(rt, { state: freshState(), save() {}, bus, approvals: makeApprovals(bus), deviceHub: makeDeviceHub() }); };
const q = o => new URLSearchParams(o);
const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "jassi-relay-")), "account.json");

test("a relayed request reaches api() with only the headers a page may send", async () => {
  fresh();
  let got;
  const api = async (method, pathname, body, headers, query) => { got = { method, pathname, body, headers, q: query.get("x") }; return { status: 200, type: "application/json", body: '{"ok":true}' }; };
  const r = await runCall({ method: "post", path: "/api/step?x=1", body: '{"a":1}', headers: { "X-Here-Page": "pg_00000000000000aa", "x-here-device": "dev_abc123", Authorization: "Bearer jd_x", "x-jassi-me": '{"role":"owner"}', "x-jassi-origin": "https://evil", cookie: "s=1", "x-forwarded-for": "1.2.3.4", "user-agent": "JassiAndroid/1" } }, api);
  assert.deepEqual(r, { status: 200, type: "application/json", body: '{"ok":true}' });
  assert.equal(got.method, "POST"); assert.equal(got.pathname, "/api/step"); assert.equal(got.body, '{"a":1}'); assert.equal(got.q, "1");
  assert.deepEqual(Object.keys(got.headers).sort(), ["authorization", "user-agent", "x-here-device", "x-here-page"]);
});

test("the brain's private line, MCP and anything outside /api can't be reached over the relay", async () => {
  fresh();
  let calls = 0;
  const api = async () => { calls++; return { status: 200, type: "application/json", body: "{}" }; };
  for (const path of ["/api/brain/poll", "/api/brain/answer", "/api/brain/listen", "/mcp", "/auth/google/start", "/", "//evil.example/api/x", "https://evil.example/api/x"]) {
    const r = await runCall({ method: "GET", path }, api);
    assert.equal(r.status, 403, path);
  }
  assert.equal((await runCall({ method: "DELETE", path: "/api/state" }, api)).status, 403);
  assert.equal(calls, 0);
  assert.equal((await runCall({ method: "GET", path: "/api/nothing" }, async () => null)).status, 404);
  assert.equal((await runCall({ method: "GET", path: "/api/state" }, async () => { throw new Error("boom"); })).status, 500);
});

test("live events over the relay: a phone hears its own cards, never another device's", async () => {
  fresh();
  const phone = (await pairDevice({ platform: "android" })).deviceId, mac = (await pairDevice({ platform: "macos" })).deviceId;
  const poll = async (device, page, cursor = 0, wait = 0) => JSON.parse((await eventsPoll(q({ device, page, cursor, wait }))).body);
  assert.deepEqual((await poll(phone, "pg_aaaaaaaaaaaaaaaa")).events, []);   // registers the phone as a listener
  assert.deepEqual((await poll(mac, "pg_bbbbbbbbbbbbbbbb")).events, []);
  withDevice(phone, () => rt.bus.emit("approval", { id: "ok_1", title: "Send to Aditi" }), "", "pg_aaaaaaaaaaaaaaaa");
  rt.bus.emit("diary", { title: "account-wide" });
  const p = await poll(phone, "pg_aaaaaaaaaaaaaaaa"), m = await poll(mac, "pg_bbbbbbbbbbbbbbbb");
  assert.deepEqual(p.events.map(e => e.type), ["approval", "diary"]);
  assert.equal(p.events[0].data.title, "Send to Aditi");
  assert.deepEqual(m.events.map(e => e.type), ["diary"]);                     // the Mac never sees the phone's card
  assert.deepEqual((await poll(phone, "pg_aaaaaaaaaaaaaaaa", p.cursor)).events, []);   // nothing is delivered twice
  // A waiting poll returns the moment something arrives.
  const waiting = poll(phone, "pg_aaaaaaaaaaaaaaaa", p.cursor, 5);
  const t = Date.now();
  setTimeout(() => withDevice(phone, () => rt.bus.emit("action", { phase: "start" }), "", "pg_aaaaaaaaaaaaaaaa"), 30);
  assert.deepEqual((await waiting).events.map(e => e.type), ["action"]);
  assert.ok(Date.now() - t < 2000);
  // A device id that isn't this account's is just a page: it gets no device's cards.
  assert.deepEqual((await poll("dev_not_mine", "pg_cccccccccccccccc")).events, []);
  withDevice(phone, () => rt.bus.emit("approval", { id: "ok_2" }), "", "pg_aaaaaaaaaaaaaaaa");
  assert.deepEqual((await poll("dev_not_mine", "pg_cccccccccccccccc")).events, []);
});

test("the relay worker answers each waiting row once and writes the answer back as this person", async () => {
  fresh();
  const sent = [];
  const rows = [{ id: "r1", request: { method: "GET", path: "/api/hello" } }];
  const account = { signedIn: true, user: { id: "u1" }, url: "https://x.supabase.co", key: "k", token: async () => "tok",
    db: async (p, init = {}) => { sent.push({ p, method: init.method || "GET", body: init.body ? JSON.parse(init.body) : null });
      return { ok: true, status: 200, json: async () => (p.startsWith("relay_calls?response=is.null") ? rows : p.startsWith("devices?id=eq.") ? [] : []) }; } };
  let n = 0;
  const relay = makeRelay({ account, api: async () => { n++; return { status: 200, type: "application/json", body: '{"hi":1}' }; }, me: { id: "dev_test1", platform: "macos", name: "Mac" }, WebSocketImpl: null });
  relay.start();
  await new Promise(r => setTimeout(r, 30));
  await relay.check(); await new Promise(r => setTimeout(r, 30));
  relay.stop();
  assert.equal(n >= 1, true);
  const patch = sent.filter(s => s.method === "PATCH" && s.p.startsWith("relay_calls?id=eq.r1"));
  assert.ok(patch.length >= 1);
  assert.deepEqual(patch[0].body.response, { status: 200, type: "application/json", body: '{"hi":1}' });
  assert.ok(sent.some(s => s.method === "POST" && s.p === "devices" && s.body.kind === "computer" && s.body.id === "dev_test1"));   // "this computer is on"
});

test("account sign-in: PKCE through the browser, kept in a private file, renewed, and dropped when it's ended elsewhere", async () => {
  const file = tmp(), calls = [];
  let refreshOk = true, changed = 0;
  const fetcher = async (url, opts = {}) => {
    const body = opts.body ? JSON.parse(opts.body) : {};
    calls.push({ url: String(url), body });
    if (String(url).includes("grant_type=pkce")) return { ok: true, status: 200, json: async () => ({ access_token: "a1", refresh_token: "r1", expires_in: -5, user: { id: "u1", email: "p@example.com", user_metadata: { full_name: "Pulin" } } }) };
    if (String(url).includes("grant_type=refresh_token")) return refreshOk
      ? { ok: true, status: 200, json: async () => ({ access_token: "a2", refresh_token: "r2", expires_in: 3600, user: { id: "u1", email: "p@example.com" } }) }
      : { ok: false, status: 400, json: async () => ({ error_description: "Invalid Refresh Token" }) };
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const acc = makeAccount({ file, redirect: "http://localhost:7777/auth/account/callback", home: "http://localhost:7777/", url: "https://x.supabase.co", key: "pub", fetcher, onChange: () => changed++ });
  assert.equal(acc.signedIn, false);
  const go = await acc.start(q({}));
  const u = new URL(go.headers.location);
  assert.equal(u.origin + u.pathname, "https://x.supabase.co/auth/v1/authorize");
  assert.equal(u.searchParams.get("provider"), "google");
  assert.equal(u.searchParams.get("code_challenge_method"), "s256");
  const back = new URL(u.searchParams.get("redirect_to"));
  assert.equal(back.origin + back.pathname, "http://localhost:7777/auth/account/callback");
  // A made-up state signs nobody in.
  assert.match((await acc.callback(q({ s: "nope", code: "c" }))).headers.location, /error=/);
  assert.equal(acc.signedIn, false);
  const done = await acc.callback(q({ s: back.searchParams.get("s"), code: "c1" }));
  assert.equal(done.headers.location, "http://localhost:7777/?account=1");
  assert.equal(calls.find(c => c.url.includes("grant_type=pkce")).body.code_verifier.length > 20, true);
  assert.equal(acc.user.email, "p@example.com"); assert.equal(acc.user.name, "Pulin");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(await acc.token(), "a2");                                   // it had run out: renewed
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).refresh_token, "r2");
  assert.equal(acc.user.name, "Pulin");                                    // the name survives a renewal
  // A new start reads the same file; when the server says the sign-in is over, the file goes.
  const again = makeAccount({ file, redirect: "http://x/", url: "https://x.supabase.co", key: "pub", fetcher, onChange: () => changed++ });
  assert.equal(again.signedIn, true);
  const stale = JSON.parse(fs.readFileSync(file, "utf8")); stale.expires_at = 0; fs.writeFileSync(file, JSON.stringify(stale));
  const third = makeAccount({ file, redirect: "http://x/", url: "https://x.supabase.co", key: "pub", fetcher, onChange: () => changed++ });
  refreshOk = false;
  await assert.rejects(() => third.token());
  assert.equal(third.signedIn, false);
  assert.equal(fs.existsSync(file), false);
  assert.ok(changed >= 2);
});

test("Windows ears: a short recording goes to ElevenLabs with the key and J.A.S.S.I's name as a hint; failures are plain codes", async () => {
  const { makeVoice, MAX_AUDIO } = await import("../server/voice.js");
  let sent;
  const ok = makeVoice({ key: "sk_test", fetcher: async (url, o) => { sent = { url, key: o.headers["xi-api-key"], model: o.body.get("model_id"), terms: o.body.get("keyterms"), file: o.body.get("file") }; return { ok: true, json: async () => ({ text: " Jassi, open YouTube. " }) }; } });
  assert.equal(await ok.transcribe(Buffer.from("RIFFfakewav")), "Jassi, open YouTube.");
  assert.equal(sent.url, "https://api.elevenlabs.io/v1/speech-to-text");
  assert.equal(sent.key, "sk_test"); assert.equal(sent.terms, "Jassi"); assert.equal(sent.file.size, 11);
  await assert.rejects(() => ok.transcribe(Buffer.alloc(0)), { code: "too_long" });
  await assert.rejects(() => ok.transcribe(Buffer.alloc(MAX_AUDIO + 1)), { code: "too_long" });
  const refused = makeVoice({ key: "k", fetcher: async () => ({ ok: false, json: async () => ({ detail: "quota" }) }) });
  await assert.rejects(() => refused.transcribe(Buffer.from("x")), { code: "failed" });
  const down = makeVoice({ key: "k", fetcher: async () => { throw new Error("offline"); } });
  await assert.rejects(() => down.transcribe(Buffer.from("x")), { code: "failed" });
});

test("hosted voice from the computer: asks the cloud as the signed-in person; not approved and not signed in are plain codes", async () => {
  const { makeCloudVoice } = await import("../server/voice.js");
  let sent;
  const account = { url: "https://x.supabase.co", key: "pub", token: async () => "tok" };
  const ok = makeCloudVoice({ account, fetcher: async (url, o) => { sent = { url, auth: o.headers.authorization, key: o.headers.apikey, size: o.body.length }; return { ok: true, status: 200, json: async () => ({ ok: true, text: " Jassi, hi. " }) }; } });
  assert.equal(await ok.transcribe(Buffer.from("RIFF")), "Jassi, hi.");
  assert.deepEqual(sent, { url: "https://x.supabase.co/functions/v1/voice/transcribe", auth: "Bearer tok", key: "pub", size: 4 });
  const no = code => makeCloudVoice({ account, fetcher: async () => ({ ok: false, status: code, json: async () => ({ ok: false }) }) });
  await assert.rejects(() => no(403).transcribe(Buffer.from("x")), { code: "not_approved" });
  await assert.rejects(() => no(401).transcribe(Buffer.from("x")), { code: "sign_in" });
  await assert.rejects(() => no(500).transcribe(Buffer.from("x")), { code: "failed" });
  const out = makeCloudVoice({ account: { ...account, token: async () => { throw new Error("not signed in"); } } });
  await assert.rejects(() => out.transcribe(Buffer.from("x")), { code: "sign_in" });
});

test("sign-in requests: the owner hears about new ones once, decides through the database, and nobody else sees any", async () => {
  const { makeAccess } = await import("../server/access.js");
  fresh();
  const heard = [];
  rt.bus.add({ send: m => { if (m.startsWith("event: access")) heard.push(JSON.parse(m.split("\n")[1].slice(6))); } });
  let isOwner = true, requests = [{ user_id: "11111111-1111-1111-1111-111111111111", email: "a@b.c", name: "A" }];
  const decided = [];
  const account = { signedIn: true, db: async (p, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    const reply = v => ({ ok: true, status: 200, json: async () => v });
    if (p === "rpc/my_access") return reply("approved");
    if (p === "rpc/is_owner") return reply(isOwner);
    if (p === "rpc/decide_access") { decided.push(body); requests = []; return reply(true); }
    if (p.startsWith("access_requests?status=eq.pending")) return reply(requests);
    return reply([]);
  } };
  const a = makeAccess({ account });
  await a.check(); await a.check();
  assert.equal(heard.length, 1);                                   // told once, not on every check
  assert.deepEqual(heard[0].fresh, [{ name: "A", email: "a@b.c" }]);
  assert.equal(a.pending, 1);
  assert.equal((await a.decide("nope", true)).ok, false);         // not a real request id: the database isn't even asked
  assert.equal(decided.length, 0);
  assert.equal((await a.decide("11111111-1111-1111-1111-111111111111", true)).ok, true);
  assert.deepEqual(decided[0], { p_user: "11111111-1111-1111-1111-111111111111", p_approve: true });
  assert.equal(a.pending, 0);
  isOwner = false; requests = [{ user_id: "22222222-2222-2222-2222-222222222222", email: "x@y.z" }];
  const l = await a.list();
  assert.equal(l.owner, false); assert.deepEqual(l.pending, []);  // not the owner: no one else's requests
});
