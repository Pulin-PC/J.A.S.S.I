// Node host: your J.A.S.S.I account (Supabase). The computer runs J.A.S.S.I by itself and needs no account for
// that; signing in is what lets YOUR phone find YOUR computer, and keeps your devices and log under your name.
// The sign-in is kept in one private file on this computer. The address and key below are public by design
// (every app carries them); what a signed-in person may touch is decided by the database's row rules.
import fs from "node:fs";
import { pkce, randomId } from "./oauth.js";

export const SUPABASE_URL = (process.env.SUPABASE_URL || "https://lblbqtocylorieofqmzi.supabase.co").replace(/\/$/, "");
export const SUPABASE_KEY = process.env.SUPABASE_KEY || "sb_publishable_r3SAC-GP-nLRtvHFrjxiVA_e9dGaMim";

const PENDING_MS = 10 * 60e3;

export function makeAccount({ file, redirect, home = "/", url = SUPABASE_URL, key = SUPABASE_KEY, fetcher = (...a) => fetch(...a), onChange = () => {} }) {
  let s = null;   // { access_token, refresh_token, expires_at, user: { id, email, name, picture } }
  try { s = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
  const keep = () => {
    if (!s) { try { fs.unlinkSync(file); } catch {} return; }
    fs.writeFileSync(file, JSON.stringify(s), { mode: 0o600 });
    try { fs.chmodSync(file, 0o600); } catch {}
  };
  const pending = new Map();   // state -> { verifier, app, exp }
  let refreshing = null;

  async function auth(path, body) {
    const res = await fetcher(`${url}/auth/v1/${path}`, { method: "POST", headers: { apikey: key, "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error_description || data.msg || data.error || "sign-in failed"), { status: res.status });
    return data;
  }
  function take(t) {
    const u = t.user || {}, m = u.user_metadata || {};
    s = { access_token: t.access_token, refresh_token: t.refresh_token, expires_at: Date.now() + (t.expires_in || 3600) * 1000,
      user: { id: u.id || s?.user?.id || "", email: u.email || s?.user?.email || "", name: m.full_name || m.name || s?.user?.name || "", picture: m.avatar_url || m.picture || s?.user?.picture || "" } };
    keep();
  }

  // A token that is good for at least another minute; renewed when it is about to run out.
  async function token() {
    if (!s) throw new Error("not signed in");
    if (s.expires_at > Date.now() + 60e3) return s.access_token;
    refreshing ||= auth("token?grant_type=refresh_token", { refresh_token: s.refresh_token })
      .then(take)
      .catch(e => { if (e.status === 400 || e.status === 401) { s = null; keep(); onChange(); } throw e; })   // the sign-in was ended elsewhere
      .finally(() => { refreshing = null; });
    await refreshing;
    return s.access_token;
  }

  const redirectTo = to => ({ status: 302, type: "text/plain", headers: { location: to }, body: "" });
  const page = (title, line) => ({ status: 200, type: "text/html; charset=utf-8", body: `<!doctype html><meta charset="utf-8"><title>J.A.S.S.I</title><body style="font:16px system-ui;background:#0b0f14;color:#e8eef5;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center;max-width:28rem;padding:1rem"><h2>${title}</h2><p>${line}</p></div>` });
  const done = (app, error) => app
    ? page(error ? "That didn't work" : "Signed in", error ? "Go back to J.A.S.S.I and try again." : "You can close this tab and go back to J.A.S.S.I.")
    : redirectTo(home + (error ? "?error=" + encodeURIComponent(error) : "?account=1"));

  // GET /auth/account/start[?app=…]: off to Google through Supabase, with PKCE.
  async function start(query) {
    for (const [k, p] of pending) if (p.exp < Date.now()) pending.delete(k);
    const { verifier, challenge } = await pkce();
    const state = randomId(16);
    pending.set(state, { verifier, app: !!query.get("app"), exp: Date.now() + PENDING_MS });
    const back = new URL(redirect); back.searchParams.set("s", state);
    const p = new URLSearchParams({ provider: "google", redirect_to: back.href, code_challenge: challenge, code_challenge_method: "s256" });
    return redirectTo(`${url}/auth/v1/authorize?${p}`);
  }
  // GET /auth/account/callback?s=&code=: back on this computer.
  async function callback(query) {
    const p = pending.get(query.get("s") || "");
    if (p) pending.delete(query.get("s"));
    if (!p || p.exp < Date.now()) return done(false, "Sign-in expired. Please try again.");
    if (!query.get("code")) return done(p.app, "Sign-in was cancelled.");
    try {
      take(await auth("token?grant_type=pkce", { auth_code: query.get("code"), code_verifier: p.verifier }));
      onChange();
      return done(p.app);
    } catch (e) {
      return done(p.app, "Sign-in failed: " + e.message);
    }
  }
  async function signOut() {
    if (s) fetcher(`${url}/auth/v1/logout?scope=local`, { method: "POST", headers: { apikey: key, authorization: "Bearer " + s.access_token } }).catch(() => {});
    s = null; keep(); onChange();
    return { ok: true };
  }
  // For tests and scripts: sign in with an email and password.
  async function signInWithPassword(email, password) { take(await auth("token?grant_type=password", { email, password })); onChange(); return s.user; }

  // One call to the database's own API, as this person.
  async function db(path, init = {}) {
    return fetcher(`${url}/rest/v1/${path}`, { ...init, headers: { apikey: key, authorization: "Bearer " + await token(), "content-type": "application/json", ...(init.headers || {}) } });
  }

  return { start, callback, signOut, signInWithPassword, token, db, url, key,
    get user() { return s?.user || null; }, get signedIn() { return !!s; } };
}
