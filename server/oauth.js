// Small, dependency-free helpers for Google sign-in on your own computer: PKCE and Google's OAuth endpoints.
// (The Cloudflare host has its own copy in worker/auth.js; this one has no cookies because nothing here is shared.)
const enc = new TextEncoder();

export const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), c => c.charCodeAt(0));
export const randomId = (n = 24) => b64url(crypto.getRandomValues(new Uint8Array(n)));

export async function pkce() {
  const verifier = randomId(32);
  const challenge = b64url(await crypto.subtle.digest("SHA-256", enc.encode(verifier)));
  return { verifier, challenge };
}

export const SCOPES = {
  signin: ["openid", "email", "profile"],
  calendar: ["https://www.googleapis.com/auth/calendar.events"],
  // readonly = read your inbox; compose = write drafts and send (only ever after your yes).
  gmail: ["https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.compose"],
};

export function googleAuthUrl({ clientId, redirectUri, state, challenge, connect }) {
  const scopes = [...SCOPES.signin, ...(connect ? SCOPES[connect] || [] : [])];
  const p = new URLSearchParams({
    client_id: clientId, redirect_uri: redirectUri, response_type: "code", scope: scopes.join(" "),
    state, code_challenge: challenge, code_challenge_method: "S256",
  });
  if (connect) { p.set("access_type", "offline"); p.set("prompt", "consent"); p.set("include_granted_scopes", "true"); }
  else p.set("prompt", "select_account");
  return "https://accounts.google.com/o/oauth2/v2/auth?" + p;
}

export async function googleToken(params, fetcher = (...a) => fetch(...a)) {
  const res = await fetcher("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(params) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error_description || data.error || "token exchange failed");
  return data;
}

// The id_token comes straight from Google's token endpoint over TLS; we still check who it is for and when it expires.
export function readIdToken(idToken, clientId) {
  const p = JSON.parse(new TextDecoder().decode(fromB64url(String(idToken).split(".")[1] || "")));
  if (p.aud !== clientId) throw new Error("token is for another app");
  if (!["accounts.google.com", "https://accounts.google.com"].includes(p.iss)) throw new Error("token not from Google");
  if (p.exp * 1000 < Date.now()) throw new Error("token expired");
  return p;
}
