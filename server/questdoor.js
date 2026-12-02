// The Quest room's own door: a second, small, secure (https) server that a Meta Quest on the same Wi-Fi can reach.
// New code only. The main server (server/index.js) keeps answering this computer alone, exactly as before.
//
// Why a separate door: the headset's mixed-reality mode only runs on a secure address, and the headset is another
// device on the Wi-Fi. So this door is the only part of J.A.S.S.I that listens on the network, and it gives out
// very little: the room page (public/quest/…) and, once the headset is paired, the memory map to read.
//
//   GET  /quest/…                 -> the room page's own files (nothing else from public/)
//   GET  /quest/me                -> { paired }
//   POST /quest/pair {code}       -> pairs this headset with the 6-digit code shown on the computer
//   GET  /quest/code              -> { code, addresses }   (this computer only)
//   GET  /api/memory/graph, /api/memory/note   -> the Memory screen's data, read-only, paired headsets only
//   POST /quest/speak {text}      -> J.A.S.S.I's voice saying that line (mp3), paired headsets only; each line is made once and kept
//
// It is off unless JASSI_QUEST=on. No dependencies: the certificate is made here with node:crypto.
import https from "node:https";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";

// ---------------------------------------------------------------- a self-signed certificate, written by hand (DER)
const der = (tag, ...parts) => {
  const body = Buffer.concat(parts), n = body.length;
  const head = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255];
  return Buffer.concat([Buffer.from([tag, ...head]), body]);
};
const seq = (...p) => der(0x30, ...p);
const oid = hex => der(0x06, Buffer.from(hex, "hex"));
const int = buf => der(0x02, buf[0] & 0x80 ? Buffer.concat([Buffer.from([0]), buf]) : buf);
const utc = d => der(0x17, Buffer.from(d.toISOString().replace(/[-:T]/g, "").slice(2, 14) + "Z", "ascii"));
const pem = (label, buf) => `-----BEGIN ${label}-----\n${buf.toString("base64").match(/.{1,64}/g).join("\n")}\n-----END ${label}-----\n`;
const isIp = s => /^\d{1,3}(\.\d{1,3}){3}$/.test(s);

/** A certificate for these names and addresses, good for a year. The headset shows a warning once; that is expected. */
export function makeCert(names, days = 365, from = new Date()) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const serial = crypto.randomBytes(8); serial[0] = (serial[0] & 0x7f) | 0x01;
  const sha256ecdsa = seq(oid("2a8648ce3d040302"));
  const name = seq(der(0x31, seq(oid("550403"), der(0x0c, Buffer.from("J.A.S.S.I Room", "utf8")))));
  const alt = seq(...names.map(n => isIp(n) ? der(0x87, Buffer.from(n.split(".").map(Number))) : der(0x82, Buffer.from(n, "ascii"))));
  const extensions = der(0xa3, seq(
    seq(oid("551d11"), der(0x04, alt)),                                              // the names it is for
    seq(oid("551d13"), der(0x01, Buffer.from([0xff])), der(0x04, seq())),            // not an authority
    seq(oid("551d25"), der(0x04, seq(oid("2b06010505070301")))),                     // a web server
  ));
  const to = new Date(from.getTime() + days * 864e5);
  const tbs = seq(der(0xa0, int(Buffer.from([2]))), int(serial), sha256ecdsa, name, seq(utc(from), utc(to)), name,
    publicKey.export({ type: "spki", format: "der" }), extensions);
  const sig = crypto.sign("sha256", tbs, privateKey);
  return { cert: pem("CERTIFICATE", seq(tbs, sha256ecdsa, der(0x03, Buffer.from([0]), sig))), key: privateKey.export({ type: "pkcs8", format: "pem" }), names, until: to.getTime() };
}

/** This computer's addresses on the Wi-Fi (or cable), the ones a headset can type. */
export function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if (a.family === "IPv4" && !a.internal && !a.address.startsWith("169.254.")) out.push(a.address);
  return out;
}

// ---------------------------------------------------------------- the door
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".json": "application/json", ".webmanifest": "application/manifest+json" };
const HEADERS = {
  "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; media-src 'self' data: blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
  "x-frame-options": "DENY", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
};
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const MEMORY = new Set(["/api/memory/graph", "/api/memory/note"]);
const TRIES = 5, LOCK_MS = 60e3, MAX_HEADSETS = 5, YEAR_S = 31536000;
const VOICE_MAX = 500, VOICE_NEW = 80, VOICE_WINDOW = 10 * 60e3;      // a line's longest length; how many new lines may be made in ten minutes
const hash = s => crypto.createHash("sha256").update(s).digest("hex");
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

/** J.A.S.S.I's voice for the room: text in, mp3 out (or null). ElevenLabs directly when this computer has a key, else the way the app already speaks. */
export function questVoice(key, cloud, { voice = process.env.JASSI_QUEST_VOICE || "82VgjfAfA0Aw3NTeD45x", fetcher = (...a) => fetch(...a) } = {}) {
  return async text => {
    try {
      if (key) {
        const r = await fetcher(`https://api.elevenlabs.io/v1/text-to-speech/${voice}?output_format=mp3_44100_64`, { method: "POST", headers: { "xi-api-key": key, "content-type": "application/json" }, body: JSON.stringify({ text, model_id: "eleven_flash_v2_5" }) });
        if (r.ok) return Buffer.from(await r.arrayBuffer());
      }
      const c = await cloud?.(text);
      if (c?.ok && c.audio) return Buffer.from(c.audio, "base64");
    } catch {}
    return null;
  };
}

export function startQuestDoor({ dataDir, publicDir, memoryRoute, speak = null, name = "", port = 7778, host = "0.0.0.0", log = console.log, now = Date.now }) {
  const file = path.join(dataDir, "quest-door.json");
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
  const save = () => { try { fs.writeFileSync(file, JSON.stringify(saved), { mode: 0o600 }); } catch {} };

  // Keep the same certificate while it still covers this computer's addresses, so the headset isn't warned again.
  const names = ["localhost", "127.0.0.1", ...lanAddresses()];
  const tls = saved.tls;
  if (!tls?.cert || !tls?.key || !(tls.until > now() + 7 * 864e5) || names.some(n => !tls.names?.includes(n))) { saved.tls = makeCert(names, 365, new Date(now())); save(); }
  saved.headsets = Array.isArray(saved.headsets) ? saved.headsets : [];

  // The code on the computer's screen: six digits, new after every pairing and after too many wrong tries.
  let code = "", wrong = 0, lockedUntil = 0;
  const fresh = () => { code = String(crypto.randomInt(0, 1e6)).padStart(6, "0"); wrong = 0; };
  fresh();

  const cookieOf = req => /(?:^|;\s*)jq=([A-Za-z0-9_-]{20,80})/.exec(req.headers.cookie || "")?.[1] || "";
  const paired = req => { const c = cookieOf(req); if (!c) return false; const h = hash(c); return saved.headsets.some(x => same(x.hash, h)); };
  const voiceDir = path.join(dataDir, "quest-voice");
  let voiced = [];
  const readBody = req => new Promise(r => { let b = ""; req.on("data", c => { b += c; if (b.length > 1e4) req.destroy(); }); req.on("end", () => r(b)); req.on("error", () => r("")); });

  const server = https.createServer({ cert: saved.tls.cert, key: saved.tls.key }, async (req, res) => {
    for (const [k, v] of Object.entries(HEADERS)) res.setHeader(k, v);
    const json = (status, obj, headers = {}) => { res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers }); res.end(JSON.stringify(obj)); };
    try {
      const url = new URL(req.url, `https://${req.headers.host || "localhost"}`);
      const p = url.pathname;
      // another website must not post here in the headset's name
      if (req.method !== "GET" && req.headers.origin && req.headers.origin !== `https://${req.headers.host}`) return json(403, { error: "forbidden" });

      if (p === "/" && req.method === "GET") { res.writeHead(302, { location: "/quest/" }); return res.end(); }
      if (p === "/quest/me" && req.method === "GET") { const ok = paired(req); return json(200, { paired: ok, ...(ok ? { name: String(name).slice(0, 40), voice: !!speak } : {}) }); }
      if (p === "/quest/code" && req.method === "GET") {
        if (!LOOPBACK.has(req.socket.remoteAddress || "")) return json(403, { error: "forbidden" });
        return json(200, { code, addresses: lanAddresses().map(a => `https://${a}:${server.address().port}`) });
      }
      if (p === "/quest/pair" && req.method === "POST") {
        if (now() < lockedUntil) return json(429, { ok: false, wait: Math.ceil((lockedUntil - now()) / 1000) });
        let b = {}; try { b = JSON.parse(await readBody(req) || "{}"); } catch {}
        if (!same(String(b.code || "").replace(/\D/g, ""), code)) {
          if (++wrong >= TRIES) { lockedUntil = now() + LOCK_MS; fresh(); log(`  Quest room            →  too many wrong codes; new code ${code}`); return json(429, { ok: false, wait: LOCK_MS / 1000 }); }
          return json(401, { ok: false, left: TRIES - wrong });
        }
        const token = crypto.randomBytes(32).toString("base64url");
        saved.headsets = [...saved.headsets, { hash: hash(token), at: now() }].slice(-MAX_HEADSETS);
        save(); fresh();
        log(`  Quest room            →  a headset was paired. Next code ${code}`);
        return json(200, { ok: true }, { "set-cookie": `jq=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${YEAR_S}` });
      }
      if (p === "/quest/speak" && req.method === "POST") {
        if (!paired(req)) return json(401, { error: "pair first" });
        let b = {}; try { b = JSON.parse(await readBody(req) || "{}"); } catch {}
        const text = String(b.text || "").replace(/\s+/g, " ").trim().slice(0, VOICE_MAX);
        if (!text || !speak) return json(503, { ok: false });
        const f = path.join(voiceDir, hash(text).slice(0, 40) + ".mp3");
        let audio = null; try { audio = fs.readFileSync(f); } catch {}
        if (!audio) {                                                      // a new line: made once, then kept on this computer
          voiced = voiced.filter(t => t > now() - VOICE_WINDOW);
          if (voiced.length >= VOICE_NEW) return json(429, { ok: false });
          voiced.push(now());
          audio = await speak(text).catch(() => null);
          if (!audio?.length) return json(503, { ok: false });
          try { fs.mkdirSync(voiceDir, { recursive: true }); fs.writeFileSync(f, audio, { mode: 0o600 }); } catch {}
        }
        res.writeHead(200, { "content-type": "audio/mpeg", "cache-control": "no-store", "content-length": audio.length }); return res.end(audio);
      }
      if (MEMORY.has(p)) {
        if (req.method !== "GET") return json(405, { error: "read only" });
        if (!paired(req)) return json(401, { error: "pair first" });
        const r = memoryRoute?.("GET", p, "", "quest", url.searchParams);
        if (!r) return json(404, { error: "not found" });
        res.writeHead(r.status, { "content-type": r.type, "cache-control": "no-store" }); return res.end(r.body);
      }
      if (req.method === "GET" && (p === "/quest" || p.startsWith("/quest/"))) {
        if (p === "/quest") { res.writeHead(302, { location: "/quest/" }); return res.end(); }
        const root = path.join(publicDir, "quest");
        const f = path.normalize(path.join(root, p === "/quest/" ? "index.html" : decodeURIComponent(p.slice("/quest/".length))));
        if (!f.startsWith(root + path.sep) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end("not found"); }
        res.writeHead(200, { "content-type": TYPES[path.extname(f)] || "application/octet-stream", "cache-control": "no-cache" });
        return fs.createReadStream(f).pipe(res);
      }
      res.writeHead(404, { "content-type": "application/json" }); res.end('{"error":"not found"}');
    } catch (e) {
      if (!res.headersSent) json(500, { error: "server error" });
    }
  });
  server.on("error", e => log(`  Quest room            →  could not start (${e.code || e.message})`));
  const ready = new Promise(done => server.listen(port, host, () => {
    const at = lanAddresses().map(a => `https://${a}:${server.address().port}`);
    log(`  Quest room            →  ${at[0] || "no Wi-Fi address found"}   ·   pairing code ${code}`);
    done();
  }));
  return { server, ready, get code() { return code; }, get port() { return server.address()?.port; }, close: () => new Promise(r => server.close(r)) };
}
