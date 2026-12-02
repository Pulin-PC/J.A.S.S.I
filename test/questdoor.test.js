import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import https from "node:https";
import crypto from "node:crypto";
import { makeCert, startQuestDoor } from "../server/questdoor.js";

// A throwaway data folder and a throwaway public/quest folder; the memory map is a stand-in.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jassi-quest-"));
fs.mkdirSync(path.join(tmp, "public", "quest"), { recursive: true });
fs.writeFileSync(path.join(tmp, "public", "quest", "index.html"), "<h1>room</h1>");
fs.writeFileSync(path.join(tmp, "public", "secret.js"), "not for the headset");
let clock = Date.now();
const asked = [];
const memoryRoute = (method, p, body, platform, query) => { asked.push([method, p, platform]); return { status: 200, type: "application/json", body: JSON.stringify({ total: 3, id: query.get("id") }) }; };
const spoken = [];
const speak = async text => { spoken.push(text); return text === "silence" ? null : Buffer.from("mp3:" + text); };
const door = startQuestDoor({ dataDir: tmp, publicDir: path.join(tmp, "public"), memoryRoute, speak, name: "Pulin", port: 0, host: "127.0.0.1", log: () => {}, now: () => clock });
await door.ready;
after(() => door.close());

const call = (method, p, { body, cookie, origin } = {}) => new Promise((done, fail) => {
  const req = https.request({ host: "127.0.0.1", port: door.port, path: p, method, rejectUnauthorized: false,
    headers: { ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), ...(origin ? { origin } : {}) } }, res => {
    let text = ""; res.on("data", c => text += c);
    res.on("end", () => { let json = null; try { json = JSON.parse(text); } catch {} done({ status: res.statusCode, headers: res.headers, text, json }); });
  });
  req.on("error", fail); req.end(body ? JSON.stringify(body) : undefined);
});
const cookieFrom = r => String(r.headers["set-cookie"]?.[0] || "").split(";")[0];

test("the certificate is a real one, for the names asked", () => {
  const c = makeCert(["localhost", "192.168.1.20"]);
  const x = new crypto.X509Certificate(c.cert);
  assert.match(x.subjectAltName, /DNS:localhost/);
  assert.match(x.subjectAltName, /IP Address:192\.168\.1\.20/);
  assert.equal(x.checkIP("192.168.1.20"), "192.168.1.20");
  assert.ok(x.verify(x.publicKey), "signed by its own key");
  assert.ok(x.checkPrivateKey(crypto.createPrivateKey(c.key)));
  assert.ok(new Date(x.validTo).getTime() > Date.now() + 300 * 864e5);
});

test("the room page is served, the rest of public/ is not", async () => {
  assert.equal((await call("GET", "/quest/")).text, "<h1>room</h1>");
  assert.equal((await call("GET", "/")).headers.location, "/quest/");
  assert.equal((await call("GET", "/secret.js")).status, 404);
  assert.equal((await call("GET", "/quest/../secret.js")).status, 404);
  assert.equal((await call("GET", "/quest/%2e%2e/secret.js")).status, 404);
  assert.equal((await call("GET", "/api/state")).status, 404);
});

test("memory is closed until the headset is paired, then read-only", async () => {
  assert.equal((await call("GET", "/quest/me")).json.paired, false);
  assert.equal((await call("GET", "/api/memory/graph")).status, 401);
  assert.equal((await call("GET", "/api/memory/graph", { cookie: "jq=" + "a".repeat(43) })).status, 401);

  const bad = await call("POST", "/quest/pair", { body: { code: "000000" === door.code ? "111111" : "000000" } });
  assert.equal(bad.status, 401); assert.equal(bad.json.left, 4);
  assert.equal((await call("POST", "/quest/pair", { body: { code: door.code }, origin: "https://evil.example" })).status, 403);

  const used = door.code;
  const ok = await call("POST", "/quest/pair", { body: { code: used } });
  assert.equal(ok.status, 200);
  assert.match(ok.headers["set-cookie"][0], /HttpOnly; Secure; SameSite=Strict/);
  assert.notEqual(door.code, used, "a code works once");
  const cookie = cookieFrom(ok);

  assert.equal((await call("GET", "/quest/me", { cookie })).json.paired, true);
  assert.deepEqual((await call("GET", "/api/memory/note?id=People/Aditi", { cookie })).json, { total: 3, id: "People/Aditi" });
  assert.deepEqual(asked.at(-1), ["GET", "/api/memory/note", "quest"]);
  assert.equal((await call("POST", "/api/memory/graph", { cookie, body: {} })).status, 405);
  assert.equal((await call("POST", "/api/memory/open", { cookie, body: { id: "x" } })).status, 404, "the headset cannot open things on the computer");
  assert.ok(!fs.readFileSync(path.join(tmp, "quest-door.json"), "utf8").includes(cookie.slice(3)), "only a fingerprint of the headset's key is kept");
});

test("five wrong codes lock pairing for a minute and change the code", async () => {
  const before = door.code, wrong = before === "999999" ? "888888" : "999999";
  let last;
  for (let i = 0; i < 5; i++) last = await call("POST", "/quest/pair", { body: { code: wrong } });
  assert.equal(last.status, 429);
  assert.notEqual(door.code, before);
  assert.equal((await call("POST", "/quest/pair", { body: { code: door.code } })).status, 429, "locked even with the right code");
  clock += 61e3;
  assert.equal((await call("POST", "/quest/pair", { body: { code: door.code } })).status, 200);
});

test("the code is shown to this computer only (here the test is this computer)", async () => {
  const r = await call("GET", "/quest/code");
  assert.equal(r.json.code, door.code);
});

test("the voice: paired headsets only, each line made once", async () => {
  assert.equal((await call("POST", "/quest/speak", { body: { text: "hello" } })).status, 401);
  const code = (await call("GET", "/quest/code")).json.code;
  const cookie = cookieFrom(await call("POST", "/quest/pair", { body: { code } }));
  const me = (await call("GET", "/quest/me", { cookie })).json;
  assert.deepEqual(me, { paired: true, name: "Pulin", voice: true });
  assert.deepEqual((await call("GET", "/quest/me")).json, { paired: false });
  const a = await call("POST", "/quest/speak", { body: { text: "  One thing   needs you. " }, cookie });
  assert.equal(a.status, 200); assert.equal(a.headers["content-type"], "audio/mpeg"); assert.equal(a.text, "mp3:One thing needs you.");
  await call("POST", "/quest/speak", { body: { text: "One thing needs you." }, cookie });
  assert.equal(spoken.filter(t => t === "One thing needs you.").length, 1, "the second time comes from the saved file");
  assert.equal((await call("POST", "/quest/speak", { body: { text: "silence" }, cookie })).status, 503);
  assert.equal((await call("POST", "/quest/speak", { body: {}, cookie })).status, 503);
});
