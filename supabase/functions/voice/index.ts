// Voice for approved J.A.S.S.I users, without anyone ever holding the ElevenLabs key.
// The key lives encrypted in Supabase Vault and is read here with the service role (public.voice_key(), callable by
// the service role only). It is never sent to a caller, logged, or put in an error. Callers are checked first:
// signed in (the platform verifies the token) AND approved (invite list or the owner's yes).
//   POST /voice/transcribe   body: WAV audio (≤3 MB)        -> {ok, text}
//   POST /voice/speak        {text, voice?} (≤1000 chars)   -> audio/mpeg
const SB = Deno.env.get("SUPABASE_URL")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? (() => { try { return JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}").default ?? ""; } catch { return ""; } })();
const MAX_AUDIO = 3_000_000, MAX_TEXT = 1000, DEFAULT_VOICE = "JBFqnCBsd6RMkjVDRZzb";
const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, apikey, content-type, x-client-info", "access-control-allow-methods": "POST, OPTIONS" };
const json = (status: number, obj: unknown) => new Response(JSON.stringify(obj), { status, headers: { ...cors, "content-type": "application/json" } });

let cachedKey = "", cachedAt = 0;
async function voiceKey(): Promise<string> {
  if (cachedKey && Date.now() - cachedAt < 5 * 60_000) return cachedKey;
  const r = await fetch(`${SB}/rest/v1/rpc/voice_key`, { method: "POST", headers: { apikey: SERVICE, authorization: `Bearer ${SERVICE}`, "content-type": "application/json" }, body: "{}" });
  if (!r.ok) throw new Error("no key");
  const k = await r.json();
  if (typeof k !== "string" || !k) throw new Error("no key");
  cachedKey = k; cachedAt = Date.now();
  return k;
}
async function access(req: Request): Promise<string> {
  const r = await fetch(`${SB}/rest/v1/rpc/my_access`, { method: "POST", headers: { apikey: req.headers.get("apikey") ?? "", authorization: req.headers.get("authorization") ?? "", "content-type": "application/json" }, body: "{}" });
  if (r.status === 401 || r.status === 403) return "sign_in";
  return r.ok ? String(await r.json()) : "error";
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return json(405, { ok: false, error: "method" });
  const what = new URL(req.url).pathname.split("/").filter(Boolean).pop();
  try {
    const a = await access(req);
    if (a === "sign_in") return json(401, { ok: false, error: "sign_in" });
    if (a !== "approved") return json(403, { ok: false, error: "not_approved", status: a });

    if (what === "transcribe") {
      const audio = await req.arrayBuffer();
      if (!audio.byteLength || audio.byteLength > MAX_AUDIO) return json(413, { ok: false, error: "too_long" });
      const form = new FormData();
      form.set("model_id", "scribe_v3"); form.set("language_code", "en"); form.set("tag_audio_events", "false"); form.set("keyterms", "Jassi");
      form.set("file", new Blob([audio], { type: "audio/wav" }), "command.wav");
      const r = await fetch("https://api.elevenlabs.io/v1/speech-to-text", { method: "POST", headers: { "xi-api-key": await voiceKey() }, body: form });
      if (!r.ok) return json(502, { ok: false, error: "failed" });
      const d = await r.json().catch(() => ({}));
      return json(200, { ok: true, text: String(d.text ?? "").trim() });
    }
    if (what === "speak") {
      const b = await req.json().catch(() => ({}));
      const text = String(b.text ?? "").trim();
      if (!text || text.length > MAX_TEXT) return json(413, { ok: false, error: "too_long" });
      const voice = /^[A-Za-z0-9]{10,40}$/.test(String(b.voice ?? "")) ? b.voice : DEFAULT_VOICE;
      const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voice}?output_format=mp3_44100_64`, {
        method: "POST", headers: { "xi-api-key": await voiceKey(), "content-type": "application/json", accept: "audio/mpeg" },
        body: JSON.stringify({ text, model_id: "eleven_flash_v2_5" }) });
      if (!r.ok || !r.body) return json(502, { ok: false, error: "failed" });
      return new Response(r.body, { status: 200, headers: { ...cors, "content-type": "audio/mpeg" } });
    }
    return json(404, { ok: false, error: "not_found" });
  } catch (_e) {
    return json(502, { ok: false, error: "failed" });
  }
});
