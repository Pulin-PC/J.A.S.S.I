// Google Calendar + Gmail on your own computer (server/localgoogle.js): sign-in comes back to this computer only,
// the tokens stay in one private file, and nothing is connected until Google really said yes.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { rt, freshState, makeBus } from "../server/runtime.js";
import { makeLocalGoogle } from "../server/localgoogle.js";
import { SCOPES } from "../server/oauth.js";

const CLIENT = "client-123.apps.googleusercontent.com";
const b64 = o => Buffer.from(JSON.stringify(o)).toString("base64url");
const idToken = (email, aud = CLIENT) => `x.${b64({ aud, iss: "https://accounts.google.com", exp: Math.floor(Date.now() / 1000) + 600, email })}.y`;
const q = o => new URLSearchParams(o);

function setup(reply) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jassi-google-"));
  const file = path.join(dir, "google.json");
  const calls = [], events = [];
  const bus = makeBus();
  bus.add({ send: m => { events.push(m.split("\n")[0]); } });
  Object.assign(rt, { state: freshState(), save() {}, bus });
  const fetcher = async (url, opts = {}) => {
    calls.push({ url: String(url), body: opts.body ? Object.fromEntries(opts.body) : null });
    const r = reply(String(url), opts) || {};
    return { ok: r.ok !== false, status: r.status || 200, json: async () => r.data || {} };
  };
  const g = makeLocalGoogle({ clientId: CLIENT, clientSecret: "shh", file, redirect: "http://127.0.0.1:7777/auth/google/callback", home: "http://localhost:7777/", fetcher });
  return { g, file, calls, events };
}
const stateOf = r => new URL(r.headers.location).searchParams.get("state");

test("connecting Calendar: off to Google with PKCE and a loopback address, back to this computer, tokens in a private file", async () => {
  const { g, file, calls, events } = setup(url => url.includes("/token") && { data: { access_token: "at1", refresh_token: "rt1", expires_in: 3600, scope: ["openid", ...SCOPES.calendar].join(" "), id_token: idToken("pulin@example.com") } });
  const go = await g.start(q({ connect: "calendar" }));
  assert.equal(go.status, 302);
  const u = new URL(go.headers.location);
  assert.equal(u.origin + u.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(u.searchParams.get("redirect_uri"), "http://127.0.0.1:7777/auth/google/callback");
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  assert.ok(u.searchParams.get("scope").includes(SCOPES.calendar[0]));
  assert.equal(g.has("calendar"), false);                                  // nothing is connected before Google answers

  const back = await g.callback(q({ code: "c1", state: u.searchParams.get("state") }));
  assert.equal(back.status, 302);
  assert.equal(back.headers.location, "http://localhost:7777/?connected=calendar");
  assert.equal(calls[0].body.code_verifier.length > 20, true);
  assert.equal(calls[0].body.redirect_uri, "http://127.0.0.1:7777/auth/google/callback");
  assert.equal(g.has("calendar"), true); assert.equal(g.has("gmail"), false);
  assert.equal(rt.state.settings.apps.calendar, true);
  assert.equal(g.api.email, "pulin@example.com");
  assert.ok(events.includes("event: calendar"));                           // open pages hear about it
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);                     // only this user can read the tokens
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).refresh_token, "rt1");
  // The same answer from Google can't be used twice.
  const again = await g.callback(q({ code: "c1", state: u.searchParams.get("state") }));
  assert.match(again.headers.location, /error=Sign-in%20expired/);
});

test("a made-up or missing state never connects anything; a cancelled sign-in says so", async () => {
  const { g, calls } = setup(() => ({ data: {} }));
  assert.match((await g.callback(q({ code: "c", state: "nope" }))).headers.location, /error=/);
  assert.equal(calls.length, 0);                                           // Google is never asked for tokens
  const st = stateOf(await g.start(q({ connect: "gmail" })));
  assert.match((await g.callback(q({ error: "access_denied", state: st }))).headers.location, /cancelled/);
  assert.equal(g.has("gmail"), false);
  assert.equal((await g.start(q({ connect: "drive" }))).headers.location, "http://localhost:7777/");   // only Calendar and Gmail
});

test("a token meant for another app, or no lasting access, is refused", async () => {
  let reply = { data: { access_token: "at", refresh_token: "rt", scope: SCOPES.gmail.join(" "), id_token: idToken("a@b.c", "someone-else") } };
  const { g } = setup(url => url.includes("/token") && reply);
  let st = stateOf(await g.start(q({ connect: "gmail" })));
  assert.match((await g.callback(q({ code: "c", state: st }))).headers.location, /another%20app/);
  reply = { data: { access_token: "at", scope: SCOPES.gmail.join(" "), id_token: idToken("a@b.c") } };   // no refresh token
  st = stateOf(await g.start(q({ connect: "gmail" })));
  assert.match((await g.callback(q({ code: "c", state: st }))).headers.location, /didn%27t%20give%20access|didn't%20give%20access/);
  assert.equal(g.has("gmail"), false);
});

test("opened from the native app: the browser shows a small 'go back to J.A.S.S.I' page instead of the dashboard", async () => {
  const { g } = setup(url => url.includes("/token") && { data: { access_token: "at", refresh_token: "rt", scope: SCOPES.gmail.join(" "), id_token: idToken("a@b.c") } });
  const st = stateOf(await g.start(q({ connect: "gmail", app: "challenge" })));
  const back = await g.callback(q({ code: "c", state: st }));
  assert.equal(back.status, 200);
  assert.match(back.type, /text\/html/);
  assert.match(back.body, /Gmail is connected/);
  assert.equal(g.api.canWrite(), true);
});

test("the access token is renewed when it runs out, and tokens survive a restart", async () => {
  let n = 0;
  const reply = (url, opts) => {
    if (!url.includes("/token")) return { data: { items: [] } };
    return opts.body.get("grant_type") === "refresh_token"
      ? { data: { access_token: "fresh" + (++n), expires_in: 3600 } }
      : { data: { access_token: "old", refresh_token: "rt", expires_in: -10, scope: SCOPES.calendar.join(" "), id_token: idToken("a@b.c") } };
  };
  const { g, file, calls } = setup(reply);
  await g.callback(q({ code: "c", state: stateOf(await g.start(q({ connect: "calendar" }))) }));
  await g.api.listEvents?.({ from: Date.now(), to: Date.now() + 86400e3 }).catch(() => {});
  assert.ok(calls.some(c => c.body?.grant_type === "refresh_token"));
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).access_token, "fresh1");
  // A new start reads the same file.
  const g2 = makeLocalGoogle({ clientId: CLIENT, clientSecret: "shh", file, redirect: "http://127.0.0.1:7777/auth/google/callback", fetcher: async () => ({ ok: true, json: async () => ({}) }) });
  assert.equal(g2.has("calendar"), true);
});

test("disconnecting one keeps the other; disconnecting the last tells Google and deletes the file", async () => {
  const { g, file, calls } = setup(url => url.includes("/token") && { data: { access_token: "at", refresh_token: "rt9", expires_in: 3600, scope: [...SCOPES.calendar, ...SCOPES.gmail].join(" "), id_token: idToken("a@b.c") } });
  await g.callback(q({ code: "c", state: stateOf(await g.start(q({ connect: "gmail" }))) }));
  assert.equal(g.has("calendar") && g.has("gmail"), true);
  await g.disconnect("gmail");
  assert.equal(g.has("gmail"), false); assert.equal(g.has("calendar"), true);
  assert.equal(rt.state.settings.apps.gmail, false); assert.equal(rt.state.settings.apps.calendar, true);
  assert.ok(fs.existsSync(file));
  await g.disconnect("calendar");
  assert.equal(g.has("calendar"), false);
  assert.equal(fs.existsSync(file), false);
  assert.ok(calls.some(c => c.url.includes("/revoke?token=rt9")));
});
