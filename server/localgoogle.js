// Node host: real Google Calendar + Gmail on your own computer.
// Google's flow for installed apps: the browser on this computer signs in at Google and comes back to this computer
// only (a loopback address), with PKCE. The tokens are kept in one private file here and never leave the computer.
// Needs a Google OAuth client of type "Desktop app": GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env.
import fs from "node:fs";
import { rt } from "./runtime.js";
import { makeGoogle } from "./google.js";
import { SCOPES, googleAuthUrl, googleToken, pkce, randomId, readIdToken } from "./oauth.js";

const KINDS = ["calendar", "gmail"];
const PENDING_MS = 10 * 60e3;
const page = (title, line) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>J.A.S.S.I</title>
<body style="font:16px system-ui;background:#0b0f14;color:#e8eef5;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center;max-width:28rem;padding:1rem"><h2>${title}</h2><p>${line}</p></div>`;
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// file: where the tokens live. redirect: this computer's own callback address. home: where a plain browser goes back to.
export function makeLocalGoogle({ clientId, clientSecret, file, redirect, home = "/", fetcher = (...a) => fetch(...a) }) {
  let g = null;
  try { g = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
  const keep = () => {
    if (!g) { try { fs.unlinkSync(file); } catch {} return; }
    fs.writeFileSync(file, JSON.stringify(g), { mode: 0o600 });
    try { fs.chmodSync(file, 0o600); } catch {}
  };
  const pending = new Map();   // state -> { verifier, connect, app, exp }: one sign-in in progress, single use

  const has = k => !!g?.refresh_token && (g.scopes || []).includes(SCOPES[k][0]);
  async function token() {
    if (!g) throw new Error("not connected");
    if (g.access_token && g.expires_at > Date.now() + 60e3) return g.access_token;
    const t = await googleToken({ client_id: clientId, client_secret: clientSecret, grant_type: "refresh_token", refresh_token: g.refresh_token }, fetcher);
    g.access_token = t.access_token; g.expires_at = Date.now() + (t.expires_in || 3600) * 1000;
    keep();
    return g.access_token;
  }
  const api = makeGoogle({ token, has, email: () => g?.email || "", canWrite: () => has("gmail") && (g.scopes || []).includes(SCOPES.gmail[1]), fetcher });

  const redirectTo = to => ({ status: 302, type: "text/plain", headers: { location: to }, body: "" });
  const done = (app, connected, error) => app
    ? { status: error ? 400 : 200, type: "text/html; charset=utf-8", body: error ? page("That didn't work", esc(error) + " Go back to J.A.S.S.I and try again.") : page("Connected", `${connected === "gmail" ? "Gmail" : "Google Calendar"} is connected. You can close this tab and go back to J.A.S.S.I.`) }
    : redirectTo(home + (error ? "?error=" + encodeURIComponent(error) : "?connected=" + connected));

  // GET /auth/google/start?connect=calendar|gmail[&app=…]: off to Google. `app` means a native app opened this in the
  // system browser, so the answer is a small page instead of a trip back to the dashboard.
  async function start(query) {
    const connect = query.get("connect");
    if (!KINDS.includes(connect)) return redirectTo(home);
    for (const [k, p] of pending) if (p.exp < Date.now()) pending.delete(k);
    const { verifier, challenge } = await pkce();
    const state = randomId(16);
    pending.set(state, { verifier, connect, app: !!query.get("app"), exp: Date.now() + PENDING_MS });
    return redirectTo(googleAuthUrl({ clientId, redirectUri: redirect, state, challenge, connect }));
  }

  // GET /auth/google/callback?code=&state=: Google sent the browser back to this computer.
  async function callback(query) {
    const p = pending.get(query.get("state") || "");
    if (p) pending.delete(query.get("state"));
    if (!p || p.exp < Date.now()) return done(false, "", "Sign-in expired. Please try again.");
    if (query.get("error")) return done(p.app, "", "Google sign-in was cancelled.");
    try {
      const t = await googleToken({ code: query.get("code") || "", client_id: clientId, client_secret: clientSecret, redirect_uri: redirect, grant_type: "authorization_code", code_verifier: p.verifier }, fetcher);
      const id = readIdToken(t.id_token, clientId);
      const refresh = t.refresh_token || (g?.email === id.email ? g.refresh_token : "");
      if (!refresh) return done(p.app, "", "Google didn't give access. Please try again.");
      g = { access_token: t.access_token, refresh_token: refresh, expires_at: Date.now() + (t.expires_in || 3600) * 1000, scopes: String(t.scope || "").split(" ").filter(Boolean), email: id.email };
      keep();
      const apps = (rt.state.settings.apps ||= {});
      for (const k of KINDS) if (g.scopes.includes(SCOPES[k][0])) apps[k] = true;
      rt.save();
      rt.bus?.emit("calendar", {});   // open pages refresh: the app now shows it as connected
      return done(p.app, p.connect);
    } catch (e) {
      return done(p.app, "", "Google sign-in failed: " + e.message);
    }
  }

  // POST /api/google/disconnect {which?}: forget one (or both); Google is told to revoke when nothing is left.
  async function disconnect(which) {
    const kinds = KINDS.includes(which) ? [which] : KINDS;
    if (g) {
      const drop = kinds.flatMap(k => SCOPES[k]);
      const left = (g.scopes || []).filter(s => !drop.includes(s));
      if (!left.some(s => s.includes("calendar") || s.includes("gmail"))) {
        fetcher("https://oauth2.googleapis.com/revoke?token=" + encodeURIComponent(g.refresh_token), { method: "POST" }).catch(() => {});
        g = null;
      } else g.scopes = left;
      keep();
    }
    const apps = (rt.state.settings.apps ||= {});
    for (const k of kinds) apps[k] = false;
    rt.save();
    return { ok: true };
  }

  return { api, start, callback, disconnect, has };
}
