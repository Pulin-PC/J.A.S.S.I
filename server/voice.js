// Node host: ElevenLabs, for the things a device's own engines can't do well.
// First use: ears for devices whose own speech engine can't listen (the Windows app). WAV in, words out.
// The key lives in .env on this computer (ELEVENLABS_API_KEY) and is only ever sent to ElevenLabs.
const STT = "https://api.elevenlabs.io/v1/speech-to-text";
export const MAX_AUDIO = 3e6;   // bytes: a spoken command, never a recording

export function makeVoice({ key, model = "scribe_v3", fetcher = (...a) => fetch(...a) }) {
  // The words in one short recording. Throws { code } the page already understands: too_long, failed.
  async function transcribe(audio) {
    if (!audio?.byteLength) throw Object.assign(new Error("empty"), { code: "too_long", status: 413 });
    if (audio.byteLength > MAX_AUDIO) throw Object.assign(new Error("too long"), { code: "too_long", status: 413 });
    const form = new FormData();
    form.set("model_id", model);
    form.set("language_code", "en");
    form.set("tag_audio_events", "false");   // words only: no "(laughs)"
    form.set("keyterms", "Jassi");            // its own name, which engines otherwise hear as "just see"
    form.set("file", new Blob([audio], { type: "audio/wav" }), "command.wav");
    let res;
    try { res = await fetcher(STT, { method: "POST", headers: { "xi-api-key": key }, body: form, signal: AbortSignal.timeout(20000) }); }
    catch { throw Object.assign(new Error("unreachable"), { code: "failed", status: 502 }); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error("refused"), { code: "failed", status: 502 });
    return String(data.text || "").trim();
  }
  return { transcribe };
}

// The hosted voice (supabase/functions/voice): the ElevenLabs key stays in the cloud, in Supabase Vault. This computer
// asks as the signed-in person; only approved people get an answer. Same answers and error codes as the local one.
export function makeCloudVoice({ account, fetcher = (...a) => fetch(...a) }) {
  async function transcribe(audio) {
    if (!audio?.byteLength || audio.byteLength > MAX_AUDIO) throw Object.assign(new Error("too long"), { code: "too_long", status: 413 });
    let tok;
    try { tok = await account.token(); } catch { throw Object.assign(new Error("sign in"), { code: "sign_in", status: 401 }); }
    let res;
    try { res = await fetcher(`${account.url}/functions/v1/voice/transcribe`, { method: "POST", headers: { apikey: account.key, authorization: "Bearer " + tok, "content-type": "audio/wav" }, body: audio, signal: AbortSignal.timeout(25000) }); }
    catch { throw Object.assign(new Error("unreachable"), { code: "failed", status: 502 }); }
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) throw Object.assign(new Error("sign in"), { code: "sign_in", status: 401 });
    if (res.status === 403) throw Object.assign(new Error("not approved"), { code: "not_approved", status: 403 });
    if (res.status === 413) throw Object.assign(new Error("too long"), { code: "too_long", status: 413 });
    if (!res.ok || !data.ok) throw Object.assign(new Error("failed"), { code: "failed", status: 502 });
    return String(data.text || "").trim();
  }
  return { transcribe };
}
