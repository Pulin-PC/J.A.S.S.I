// The live voice agent's passes, for approved J.A.S.S.I users, without anyone ever holding the ElevenLabs key.
// The key and the shared agent's id live in Supabase Vault (public.voice_agent_config(), service role only) and are
// never sent to a caller, logged, or put in an error. Callers are checked first: signed in AND approved.
//   POST /voice-agent/pass   {textOnly?}  -> {ok, token} (voice, WebRTC) or {ok, signedUrl} (text only)
//   POST /voice-agent/cost   {id}         -> {ok, pending} or {ok, credits, seconds, perMinute, left}
//   POST /voice-agent/voice               -> {ok, voice}  the agent's voice id, for spoken replies outside a call
//   POST /voice-agent/listen              -> {ok, token}  a one-use pass for Scribe live speech-to-text (counts as a call)
//   POST /voice-agent/say                 -> {ok, token, voice}  a one-use pass for streaming text-to-speech
// listen/say use the voice key (speech-to-text + text-to-speech, public.voice_key()); the rest use the agents key.
// Each person may open USER_CAP calls a day and everyone together TOTAL_CAP, so nobody can drain the credits.
const SB = Deno.env.get("SUPABASE_URL")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? (() => { try { return JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}").default ?? ""; } catch { return ""; } })();
const EL = "https://api.elevenlabs.io/v1";
const USER_CAP = 40, TOTAL_CAP = 200;
const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, apikey, content-type, x-client-info", "access-control-allow-methods": "POST, OPTIONS" };
const json = (status: number, obj: unknown) => new Response(JSON.stringify(obj), { status, headers: { ...cors, "content-type": "application/json" } });
const svc = (fn: string, body: unknown = {}) => fetch(`${SB}/rest/v1/rpc/${fn}`, { method: "POST", headers: { apikey: SERVICE, authorization: `Bearer ${SERVICE}`, "content-type": "application/json" }, body: JSON.stringify(body) });

let cached: { key: string; agent: string } | null = null, cachedAt = 0;
async function config() {
  if (cached && Date.now() - cachedAt < 5 * 60_000) return cached;
  const r = await svc("voice_agent_config");
  const c = r.ok ? await r.json() : null;
  if (!c?.key || !c?.agent) throw new Error("not set up");
  cached = { key: c.key, agent: c.agent }; cachedAt = Date.now();
  return cached;
}
// Who is asking: { user } when signed in and approved, else the reason.
async function caller(req: Request): Promise<{ user?: string; error?: string; status?: string }> {
  const h = { apikey: req.headers.get("apikey") ?? "", authorization: req.headers.get("authorization") ?? "" };
  const a = await fetch(`${SB}/rest/v1/rpc/my_access`, { method: "POST", headers: { ...h, "content-type": "application/json" }, body: "{}" });
  if (a.status === 401 || a.status === 403) return { error: "sign_in" };
  const access = a.ok ? String(await a.json()) : "error";
  if (access !== "approved") return { error: "not_approved", status: access };
  const u = await fetch(`${SB}/auth/v1/user`, { headers: h });
  const id = u.ok ? (await u.json())?.id : "";
  return id ? { user: id } : { error: "sign_in" };
}
// The speech key (speech-to-text + text-to-speech), the same one the "voice" function uses.
let vkCached = "", vkAt = 0;
async function voiceKey() {
  if (vkCached && Date.now() - vkAt < 5 * 60_000) return vkCached;
  const r = await svc("voice_key");
  const k = r.ok ? await r.json() : "";
  if (typeof k !== "string" || !k) throw new Error("no key");
  vkCached = k; vkAt = Date.now();
  return k;
}
// The voice set on the agent in the ElevenLabs dashboard (one place to change J.A.S.S.I's voice), kept 10 minutes.
let voiceCached = "", voiceAt = 0;
async function agentVoice(key: string, agent: string) {
  if (voiceCached && Date.now() - voiceAt < 10 * 60_000) return voiceCached;
  const r = await el(`/convai/agents/${encodeURIComponent(agent)}`, key);
  const d = await r.json().catch(() => ({}));
  if (r.ok && d?.conversation_config?.tts?.voice_id) { voiceCached = d.conversation_config.tts.voice_id; voiceAt = Date.now(); }
  return voiceCached;
}
const el = (path: string, key: string) => fetch(EL + path, { headers: { "xi-api-key": key }, signal: AbortSignal.timeout(15000) });

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return json(405, { ok: false, error: "method" });
  const what = new URL(req.url).pathname.split("/").filter(Boolean).pop();
  try {
    const who = await caller(req);
    if (who.error === "sign_in") return json(401, { ok: false, error: "sign_in" });
    if (who.error) return json(403, { ok: false, error: "not_approved", status: who.status });
    const b = await req.json().catch(() => ({}));
    const { key, agent } = await config();

    if (what === "pass") {
      const allowed = await (await svc("voice_agent_charge", { p_user: who.user, p_user_cap: USER_CAP, p_total_cap: TOTAL_CAP })).json().catch(() => false);
      if (allowed !== true) return json(429, { ok: false, error: "limit" });
      const id = encodeURIComponent(agent);
      if (b.textOnly) {
        const r = await el(`/convai/conversation/get-signed-url?agent_id=${id}`, key);
        const d = await r.json().catch(() => ({}));
        return r.ok && d.signed_url ? json(200, { ok: true, signedUrl: d.signed_url }) : json(502, { ok: false, error: "failed" });
      }
      const r = await el(`/convai/conversation/token?agent_id=${id}`, key);
      const d = await r.json().catch(() => ({}));
      return r.ok && d.token ? json(200, { ok: true, token: d.token }) : json(502, { ok: false, error: "failed" });
    }
    if (what === "listen" || what === "say") {
      if (what === "listen") {
        const allowed = await (await svc("voice_agent_charge", { p_user: who.user, p_user_cap: USER_CAP, p_total_cap: TOTAL_CAP })).json().catch(() => false);
        if (allowed !== true) return json(429, { ok: false, error: "limit" });
      }
      const vk = await voiceKey();
      const r = await fetch(`${EL}/single-use-token/${what === "listen" ? "realtime_scribe" : "tts_websocket"}`, { method: "POST", headers: { "xi-api-key": vk }, signal: AbortSignal.timeout(10000) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.token) return json(502, { ok: false, error: "failed" });
      if (what === "listen") return json(200, { ok: true, token: d.token });
      return json(200, { ok: true, token: d.token, voice: await agentVoice(key, agent) });
    }
    if (what === "voice") {   // the agent's voice (set in the ElevenLabs dashboard), so spoken replies sound the same
      const r = await el(`/convai/agents/${encodeURIComponent(agent)}`, key);
      const d = await r.json().catch(() => ({}));
      const voice = d?.conversation_config?.tts?.voice_id;
      return r.ok && voice ? json(200, { ok: true, voice }) : json(502, { ok: false, error: "failed" });
    }
    if (what === "cost") {
      const id = String(b.id ?? "");
      if (!/^[A-Za-z0-9_-]{6,80}$/.test(id)) return json(400, { ok: false, error: "failed" });
      const r = await el(`/convai/conversations/${id}`, key);
      const d = await r.json().catch(() => ({}));
      if (!r.ok || d.agent_id !== agent) return json(404, { ok: false, error: "failed" });   // only calls with our agent
      const m = d.metadata ?? {};
      if (d.status !== "done" || m.cost == null) return json(200, { ok: true, pending: true });
      const seconds = Math.round(Number(m.call_duration_secs) || 0), credits = Math.round(Number(m.cost) || 0);
      const s = await el("/user/subscription", key);
      const sub = s.ok ? await s.json().catch(() => ({})) : {};
      const left = Number.isFinite(sub.character_limit - sub.character_count) ? sub.character_limit - sub.character_count : null;
      return json(200, { ok: true, credits, seconds, perMinute: seconds >= 5 ? Math.round(credits / seconds * 60) : null, left });
    }
    return json(404, { ok: false, error: "not_found" });
  } catch (_e) {
    return json(502, { ok: false, error: "failed" });
  }
});
