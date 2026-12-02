// J.A.S.S.I on your computer: dashboard + API + live events + MCP endpoint + Claude Code brain. No dependencies (Node 20+).
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// A fast update (web pack, apps/desktop/src/web.rs) runs from web/<seq>/app, next to its manifest.json: "0.5.4+abc1234" → "abc1234".
const packBuild = () => { try { const v = String(JSON.parse(fs.readFileSync(path.join(ROOT, "..", "manifest.json"), "utf8")).version || ""); return /\+([0-9a-f]{4,12})$/.exec(v)?.[1] || ""; } catch { return ""; } };
// Tiny .env loader. Settings and keys for this computer: next to the code when run from source, and in the
// data folder when run inside the installed app (whose code folder is read-only and the same for everyone).
for (const file of [path.join(ROOT, ".env"), ...(process.env.JASSI_DATA ? [path.join(process.env.JASSI_DATA, ".env")] : [])]) {
  try {
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && m[2] && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  } catch {}
}

const { rt, makeBus } = await import("./runtime.js");
await import("./store.js");
const { viewerOf } = await import("./device.js");
rt.checkReleases = true;   // tell paired apps about new J.A.S.S.I versions (server/release.js)
rt.runScript = (await import("./sandbox.js")).runScript;   // Code Mode (server/isolate.js)
const { api } = await import("./api.js");
const { tokenOk, bearer } = await import("./brain.js");
const { DATA } = await import("./store.js");
(await import("./vault.js")).attach();   // diary entries also become linked People/App notes (Obsidian vault)
rt.memoryRoute = (await import("./memory.js")).memoryRoute;   // the Memory screen's data: /api/memory/…
const jobs = (await import("./jobs.js")).attach({ dir: path.join(DATA, "jobs") });   // background jobs and the Jobs screen: /api/jobs… (server/jobs.js)
let browser = null;
{ const T = await import("./tools.js"); (await import("./sendfile.js")).attach({ TOOLS: T.TOOLS, byName: T.byName, chatName: T.chatName });   // files on WhatsApp from this computer (server/sendfile.js)
  if (process.env.JASSI_BROWSER !== "off") browser = (await import("./browser.js")).attach({ TOOLS: T.TOOLS, byName: T.byName }); }   // J.A.S.S.I's own browser: browse_open / browse_read / browse_act (server/browser.js)
(await import("./vaultlog.js")).attach();   // what was said and what jobs do also go to the vault, as it happens (server/vaultlog.js)

const PORT = +(process.env.PORT || 7777);
const HOST = process.env.HOST || "127.0.0.1";
const PUBLIC = path.join(ROOT, "public");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".ico": "image/x-icon", ".json": "application/json" };

// the private link to the Claude Code brain
rt.brainToken = process.env.BRAIN_TOKEN || crypto.randomBytes(24).toString("hex");
const brainBus = makeBus();
rt.brainLink = { count: () => brainBus.size, send: q => brainBus.emit("ask", q) };
const activity = (await import("./activity.js")).attach();   // what J.A.S.S.I is doing right now, step by step, for the screen: /api/activity (server/activity.js)
rt.origin = `http://localhost:${PORT}`;   // where connected apps send the browser back after sign-in

// Real Google Calendar + Gmail, signed in on this computer only (server/localgoogle.js). Off until a Google
// "Desktop app" client is set in .env: the tiles then say "being set up", exactly as before.
let google = null;
if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
  const { makeLocalGoogle } = await import("./localgoogle.js");
  google = makeLocalGoogle({ clientId: process.env.GOOGLE_CLIENT_ID, clientSecret: process.env.GOOGLE_CLIENT_SECRET, file: path.join(DATA, "google.json"),
    redirect: process.env.GOOGLE_REDIRECT || `http://127.0.0.1:${PORT}/auth/google/callback`, home: rt.origin + "/" });
  rt.google = google.api;
}

// J.A.S.S.I Pay on Razorpay test mode (server/razorpay.js). Off until RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET (test keys)
// are in .env: payments then stay demo-only, exactly as before. A live key is refused.
{
  const { makeRazorpay } = await import("./razorpay.js");
  rt.razorpay = makeRazorpay({ keyId: process.env.RAZORPAY_KEY_ID || "", keySecret: process.env.RAZORPAY_KEY_SECRET || "" });
  if (rt.razorpay.live) console.log("  Razorpay              →  live key refused: J.A.S.S.I Pay only uses test keys (rzp_test_…)");
}

// Your J.A.S.S.I account and the relay: signing in here is what lets your phone reach this computer from anywhere
// (server/account.js, server/relay.js). J.A.S.S.I on this computer works the same without it.
const { makeAccount } = await import("./account.js");
const { makeRelay, eventsPoll } = await import("./relay.js");
const computer = (() => {   // this computer as one of your devices: an id made once and kept
  const file = path.join(DATA, "computer.json");
  try { const c = JSON.parse(fs.readFileSync(file, "utf8")); if (/^dev_[A-Za-z0-9_-]{4,40}$/.test(c.id)) return c; } catch {}
  const c = { id: "dev_" + crypto.randomBytes(9).toString("base64url") };
  fs.writeFileSync(file, JSON.stringify(c), { mode: 0o600 });
  return c;
})();
let relay = null, access = null;
const account = makeAccount({ file: path.join(DATA, "account.json"), redirect: `http://localhost:${PORT}/auth/account/callback`, home: rt.origin + "/",
  onChange: async () => { account.signedIn ? (relay?.start(), access?.start(), logSync?.start()) : (relay?.stop(), access?.stop(), logSync?.stop());
    try { if (account.signedIn) await access.check(); } catch {} refreshMe?.(); rt.bus.emit("brain", {}); } });
let logSync = null;
access = (await import("./access.js")).makeAccess({ account, log: m => console.log("  [access]", m) });
// Your phone, over the relay, gets the same API plus the sign-in requests (so the owner can approve from the phone).
const relayApi = async (method, pathname, body, headers, query) => {
  const out = obj => ({ status: 200, type: "application/json", body: JSON.stringify(obj) });
  if (pathname === "/api/access" && method === "GET") return out(await access.list());
  if (pathname === "/api/access/decide" && method === "POST") { let b = {}; try { b = JSON.parse(body || "{}"); } catch {} return out(await access.decide(b.user_id, b.approve === true)); }
  if (method === "POST" && isVoiceRoute(pathname)) return out(await voiceRoute(pathname, body));   // J.A.S.S.I's voice on the phone
  if (pathname.startsWith("/api/jobs") && pathname !== "/api/jobs/mcp") { const r = await jobs.route(method, pathname, body, headers, query); if (r) return r; }   // the Jobs screen on the phone
  if (pathname === "/api/activity") { const r = activity.route(method, pathname, body, headers, query); if (r) return r; }   // the live steps on the phone
  return api(method, pathname, body, headers, query);
};
relay = makeRelay({ account, api: relayApi, log: m => console.log("  [relay]", m),
  me: { id: computer.id, platform: process.platform === "win32" ? "windows" : "macos", name: (process.env.JASSI_COMPUTER_NAME || (await import("node:os")).hostname()).replace(/\.local$/, "").slice(0, 60) } });
// A copy of the event log goes to J.A.S.S.I's cloud to improve J.A.S.S.I (server/logsync.js). The diary never does.
const { LOG_DIR } = await import("./store.js");
logSync = (await import("./logsync.js")).makeLogSync({ account, access, logDir: LOG_DIR, bookmark: path.join(DATA, "log-sent.json"), deviceId: computer.id, log: m => console.log("  [logs]", m) });
{ const clearHere = rt.logClear; rt.logClear = () => { clearHere(); logSync.clearCloud(); }; }   // "clear my log" clears both copies

// The profile the app shows is the person signed in to J.A.S.S.I on this computer: their Google name, email and
// picture, "Owner" or "Invited". Before anyone signs in it is just "You". (It used to show the demo data's name to everyone.)
const me = rt.me;
function refreshMe() {
  const u = account.signedIn ? account.user : null;
  Object.assign(me, { name: u?.name || (u?.email ? u.email.split("@")[0] : ""), email: u?.email || "", picture: u?.picture || "",
    role: !u || access.me.owner ? "owner" : "member", local: true });
}
refreshMe();
setInterval(refreshMe, 10e3);   // picks up the owner/invited answer once the cloud has said

const accountInfo = () => ({ signedIn: account.signedIn, user: account.user, relay: { on: relay.on, live: relay.live }, computer: computer.id, access: access.me.access, owner: access.me.owner, pending: access.pending });

// Ears for devices whose own engine can't listen (the Windows app): ElevenLabs speech-to-text (server/voice.js).
// Normally the hosted voice (the key stays in the cloud, for approved accounts); a developer's own key in .env wins.
const voiceLib = await import("./voice.js");
const voice = process.env.ELEVENLABS_API_KEY ? voiceLib.makeVoice({ key: process.env.ELEVENLABS_API_KEY }) : voiceLib.makeCloudVoice({ account });
const readBytes = (req, max) => new Promise(r => { const parts = []; let n = 0; req.on("data", c => { n += c.length; if (n > max) { req.destroy(); return r(null); } parts.push(c); }); req.on("end", () => r(Buffer.concat(parts))); req.on("error", () => r(null)); });

// The same page rules the hosted site sent: only our own scripts, no framing, no sniffing.
const SECURITY_HEADERS = {
  "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self' https://*.elevenlabs.io wss://*.elevenlabs.io; media-src 'self' data: blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
};

// J.A.S.S.I's voice: live ElevenLabs calls and the spoken replies (server/voiceagent.js, public/live.js).
const voiceAgent = (await import("./voiceagent.js")).makeVoiceAgent({ key: process.env.ELEVENLABS_API_KEY || "", file: path.join(DATA, "voice-agent.json"), account });
const voiceRoute = async (pathname, body) => { let b = {}; try { b = JSON.parse(body || "{}"); } catch {} return voiceAgent.route(pathname === "/api/speak" ? "speak" : pathname.slice("/api/voice-agent/".length), b); };
const isVoiceRoute = p => p === "/api/speak" || p.startsWith("/api/voice-agent/");

// Only this dashboard and local apps may use the API: a web page you visit must not drive J.A.S.S.I on your computer.
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
function trusted(req, url) {
  if (LOOPBACK.has(HOST === "::1" ? "[::1]" : HOST) && !LOOPBACK.has(url.hostname)) return false;   // DNS rebinding
  const origin = req.headers.origin;
  return !origin || origin === `${url.protocol}//${url.host}`;                                        // another website
}

const readBody = req => new Promise(r => { let b = ""; req.on("data", c => { b += c; if (b.length > 1e6) req.destroy(); }); req.on("end", () => r(b)); });

function stream(req, res, bus, hello, viewer = {}) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  res.write(`event: hello\ndata: ${JSON.stringify(hello)}\n\n`);
  const off = bus.add({ send: m => res.write(m), ...viewer });
  const ping = setInterval(() => res.write(": ping\n\n"), 15000);
  return new Promise(done => res.on("close", () => { off(); clearInterval(ping); done(); }));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  const send = r => { res.writeHead(r.status, { "content-type": r.type, ...(r.headers || {}) }); res.end(r.body); };
  const json = (status, obj) => send({ status, type: "application/json", body: JSON.stringify(obj) });
  try {
    // Google sign-in for Calendar and Gmail: the browser leaves for Google and comes back to this computer.
    if (google && req.method === "GET" && LOOPBACK.has(url.hostname)) {
      if (url.pathname === "/auth/google/start") return send(await google.start(url.searchParams));
      if (url.pathname === "/auth/google/callback") return send(await google.callback(url.searchParams));
    }
    if ((url.pathname.startsWith("/api/") || url.pathname === "/mcp") && !trusted(req, url)) { res.writeHead(403, { "content-type": "application/json" }); return res.end('{"error":"forbidden"}'); }
    if (url.pathname === "/api/events") return stream(req, res, rt.bus, { at: Date.now() }, viewerOf(url.searchParams.get("device"), url.searchParams.get("page")));
    if (url.pathname === "/api/brain/listen") {
      if (!tokenOk(bearer(req.headers))) { res.writeHead(401); return res.end(); }
      rt.bus.emit("brain", { on: true });
      await stream(req, res, brainBus, { at: Date.now() });
      return rt.bus.emit("brain", { on: brainBus.size > 0 });
    }
    // Your account: sign in through the browser on this computer, see who is signed in, sign out.
    if (req.method === "GET" && LOOPBACK.has(url.hostname)) {
      if (url.pathname === "/auth/account/start") return send(await account.start(url.searchParams));
      if (url.pathname === "/auth/account/callback") return send(await account.callback(url.searchParams));
    }
    if (url.pathname === "/api/account") { if (account.signedIn) await access.check(); refreshMe(); return json(200, accountInfo()); }
    // Sign-in requests (the owner sees them all and decides; everyone else sees only their own state).
    if (url.pathname === "/api/access" && req.method === "GET") return json(200, await access.list());
    if (url.pathname === "/api/access/decide" && req.method === "POST") {
      let b = {}; try { b = JSON.parse(await readBody(req) || "{}"); } catch {}
      return json(200, await access.decide(b.user_id, b.approve === true));
    }
    if (url.pathname === "/api/account/signout" && req.method === "POST") { await account.signOut(); return json(200, accountInfo()); }
    if (url.pathname === "/api/events/poll") return send(await eventsPoll(url.searchParams));
    if (url.pathname === "/api/build") return json(200, { build: packBuild() });   // the fast-update build running, shown in the corner
    if (url.pathname === "/api/transcribe" && req.method === "POST") {   // WAV in, words out
      if (!voice) return json(501, { ok: false, error: "unsupported" });
      const audio = await readBytes(req, 3e6);
      if (!audio?.length) return json(413, { ok: false, error: "too_long" });
      try { return json(200, { ok: true, text: await voice.transcribe(audio) }); }
      catch (e) { return json(e.status || 502, { ok: false, error: e.code || "failed" }); }
    }
    if (isVoiceRoute(url.pathname) && req.method === "POST") return json(200, await voiceRoute(url.pathname, await readBody(req)));   // a live call's pass, a spoken reply
    if (url.pathname === "/api/google/disconnect" && req.method === "POST") {
      let b = {}; try { b = JSON.parse(await readBody(req) || "{}"); } catch {}
      return json(200, google ? await google.disconnect(b.which) : { ok: true });
    }
    // Native apps ask for a ticket before opening the browser; on your own computer there is nobody else to tell apart.
    if (url.pathname === "/api/auth/ticket") return json(200, { ticket: "local" });
    if (url.pathname === "/api/activity" || url.pathname === "/api/brain/progress") { const r = activity.route(req.method, url.pathname, req.method === "POST" ? await readBody(req) : "", req.headers, url.searchParams); if (r) return send(r); }
    // Signing J.A.S.S.I's browser in to a site: only from this computer's own window (the browser is here), never
    // over the phone link. The user signs in themselves; J.A.S.S.I opens the page and steps back (server/browser.js).
    if (url.pathname === "/api/browser/signin" && req.method === "POST") {
      let b = {}; try { b = JSON.parse(await readBody(req) || "{}"); } catch {}
      if (!browser) return json(200, { ok: false, say: "J.A.S.S.I's browser is switched off on this computer." });
      try { return json(200, await browser.signIn(b.site)); } catch (e) { return json(200, { ok: false, say: e.friendly ? e.message : "I couldn't open the browser." }); }
    }
    if (url.pathname === "/api/browser/status") {
      if (!browser) return json(200, { on: false });
      if (browser.signingIn) return json(200, { on: true, signing: true, google: null });
      try { return json(200, { on: true, google: await browser.signedIn("google") }); } catch { return json(200, { on: true, google: undefined }); }
    }
    if (url.pathname.startsWith("/api/jobs")) { const r = await jobs.route(req.method, url.pathname, req.method === "POST" ? await readBody(req) : "", req.headers, url.searchParams); if (r) return send(r); }
    if (url.pathname.startsWith("/api/") || url.pathname === "/mcp" || url.pathname === "/auth/mcp/callback") {
      const r = await api(req.method, url.pathname, req.method === "POST" ? await readBody(req) : "", req.headers, url.searchParams);
      if (r) { res.writeHead(r.status, { "content-type": r.type, ...(r.headers || {}) }); return res.end(r.body); }
      res.writeHead(404, { "content-type": "application/json" }); return res.end('{"error":"not found"}');
    }
    if (req.method !== "GET") { res.writeHead(405); return res.end(); }
    const file = path.normalize(path.join(PUBLIC, url.pathname === "/" ? "index.html" : url.pathname));
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end("not found"); }
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream", "cache-control": "no-cache" });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) { res.writeHead(500, { "content-type": "application/json" }); res.end(JSON.stringify({ ok: false, say: "Server error: " + e.message })); }
  }
});

// "localhost" can mean 127.0.0.1 or ::1. Hold both, so no other program on this computer can sit on the one
// we left free and be shown inside the app in our place. (Some computers have no ::1: that is fine.)
if (HOST === "127.0.0.1") http.createServer((req, res) => server.emit("request", req, res)).on("error", () => {}).listen(PORT, "::1");

server.listen(PORT, HOST, () => {
  const local = `http://localhost:${PORT}`;
  console.log(`\n  J.A.S.S.I is running →  ${local}`);
  console.log(`  MCP endpoint          →  ${local}/mcp`);
  console.log(`  Diary                 →  ${rt.diaryLabel}`);
  console.log(`  Phone link            →  ${account.signedIn ? "on · signed in as " + account.user.email : "off (sign in under Settings to reach this computer from your phone)"}`);
  if (account.signedIn) { relay.start(); access.start(); logSync.start(); }
  if (process.env.JASSI_BRAIN === "off") return console.log("  Brain                 →  off (JASSI_BRAIN=off)\n");
  console.log("  Brain                 →  starting Claude Code…\n");
  // Same idea as the JARVIS dashboard: one warm Claude Code process is the brain. The model and effort picked under
  // Jobs → Brain settings only take hold when it starts, so a change starts it again (rt.restartBrain). With nothing
  // picked, it starts exactly as before.
  let child = null;
  const startBrain = () => {
    const b = rt.state.settings?.brain || {};
    rt.brainLaunch = { model: b.model || process.env.JASSI_CLAUDE_MODEL || "claude-haiku-5-5", effort: b.effort || process.env.JASSI_CLAUDE_EFFORT || "medium" };
    child = spawn(process.execPath, [path.join(ROOT, "brain", "bridge.js")], {
      env: { ...process.env, JASSI_URL: local, JASSI_BRAIN_TOKEN: rt.brainToken, ...(b.model ? { JASSI_CLAUDE_MODEL: b.model } : {}), ...(b.effort ? { JASSI_CLAUDE_EFFORT: b.effort } : {}) }, stdio: ["ignore", "inherit", "inherit"],
    });
  };
  startBrain();
  rt.restartBrain = () => { try { child.kill(); } catch {} startBrain(); };
  const stop = () => { try { child.kill(); } catch {} process.exit(0); };
  process.on("SIGINT", stop); process.on("SIGTERM", stop);
});
