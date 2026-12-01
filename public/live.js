// J.A.S.S.I's voice, as a natural conversation built from two ElevenLabs pieces (no ElevenLabs Agents):
//   ears   Scribe, ElevenLabs' live speech-to-text. The mic streams to it; words come back while you talk
//          (partials, which J.A.S.S.I's own parser acts on mid-sentence) and as a final line when you finish a turn.
//   mouth  ElevenLabs streaming text-to-speech: the reply starts playing on its first chunk.
// The mic stays open after J.A.S.S.I answers, so you can follow up without "Jassi", and speaking over J.A.S.S.I
// cuts it off. The call closes after 30 s with nobody talking and nothing running.
// Both connections go straight from this page to ElevenLabs with one-use passes from this computer
// (/api/voice-agent/listen and /say): the key never reaches the page. Same in the Mac/Windows windows, the
// Android app (passes come through the phone link, public/relay.js) and a browser.
const SDK_URL = "vendor/elevenlabs/client.js";
const SCRIBE_WORKLET = "vendor/elevenlabs/worklets/scribeAudioProcessor.js";
export const QUIET_MS = 30000;
// Listening: Scribe's realtime model, and the turn ends after this much silence (short: snappy, like a person).
// English first: Hindi words come out in English letters, never Devanagari; people's names are given as key terms.
export const EARS = { modelId: "scribe_v2_realtime", vadSilenceThresholdSecs: 0.7, languageCode: "en" };
// Talking: the fastest ElevenLabs voice model, raw audio played as it arrives.
export const MOUTH = { model: "eleven_flash_v2_5", rate: 24000 };
const abs = p => new URL(p, location.href).href;

// The ElevenLabs code (1 MB) loads in the background soon after the page opens, not on the first tap.
let sdk = null;
function loadSdk() {
  if (window.ElevenLabsClient?.Scribe) return Promise.resolve(window.ElevenLabsClient);
  return (sdk ||= new Promise((ok, fail) => {
    const s = document.createElement("script");
    s.src = SDK_URL; s.onload = () => window.ElevenLabsClient?.Scribe ? ok(window.ElevenLabsClient) : fail(new Error("sdk"));
    s.onerror = () => { sdk = null; fail(new Error("sdk")); };
    document.head.appendChild(s);
  }));
}

// ---------------------------------------------------------------- the mouth: streaming text-to-speech
// A speech connection is opened ahead of time and kept ready (up to a minute), so a reply only has to send its words:
// no pass to fetch and no connection to open while you wait.
function createMouth(post) {
  let ac = null, spare = null, ready = null, playing = null;
  const fresh = p => p && Date.now() - p.at < 12 * 60e3;   // passes last 15 minutes
  const fetchPass = () => post("/api/voice-agent/say", {}).then(r => (r?.ok && r.token && r.voice ? { ...r, at: Date.now() } : null)).catch(() => null);
  async function pass() { const p = fresh(spare) ? spare : await fetchPass(); spare = null; fetchPass().then(n => { spare = n; }); return p; }
  const INIT = JSON.stringify({ text: " ", voice_settings: { stability: 0.6, similarity_boost: 0.85, style: 0, use_speaker_boost: true, speed: 1 }, generation_config: { chunk_length_schedule: [50, 90, 120, 150] } });
  function open(p) {
    const ws = new WebSocket(`wss://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(p.voice)}/stream-input?model_id=${MOUTH.model}&output_format=pcm_${MOUTH.rate}&auto_mode=true&language_code=en&inactivity_timeout=60&single_use_token=${encodeURIComponent(p.token)}`);
    const c = { ws, at: Date.now() };
    c.opened = new Promise((ok, no) => { ws.onopen = () => { ws.send(INIT); ok(); }; ws.onerror = () => no(new Error("ws")); ws.onclose = () => no(new Error("closed")); });
    c.opened.catch(() => { if (ready === c) ready = null; });
    return c;
  }
  const usable = c => c && Date.now() - c.at < 50e3 && c.ws.readyState <= 1;
  async function prepare() {
    if (usable(ready)) return;
    const p = await pass();
    if (p && !usable(ready)) ready = open(p);
  }

  function stop() { const p = playing; playing = null; p?.stop(); }
  // say(text, {onStart, onEnd(how)}): how is "done", "cut" (stopped) or "failed" (nothing was heard).
  async function say(text, { onStart, onEnd } = {}) {
    stop();
    const me = { stopped: false, sources: [], ws: null, started: false, ended: false };
    const end = how => { if (me.ended) return; me.ended = true; if (playing === me) playing = null; onEnd?.(how); prepare().catch(() => {}); };
    me.stop = () => { me.stopped = true; try { me.ws?.close(); } catch {} for (const s of me.sources) { try { s.stop(); } catch {} } end("cut"); };
    playing = me;
    try { ac ||= new (window.AudioContext || window.webkitAudioContext)(); if (ac.state !== "running") await ac.resume(); } catch {}
    if (!ac || ac.state !== "running") return end("failed");
    let c = usable(ready) ? ready : null;
    ready = null;
    if (!c) { const p = await pass(); if (me.stopped) return; if (!p) return end("failed"); c = open(p); }
    try { await c.opened; } catch { return me.stopped ? undefined : end("failed"); }
    if (me.stopped) { try { c.ws.close(); } catch {} return; }
    const ws = me.ws = c.ws;
    let next = 0, last = null, finalSeen = false;
    const done = () => { if (!finalSeen || me.stopped) return; if (!last) return end(me.started ? "done" : "failed"); last.onended = () => end("done"); };
    ws.onmessage = e => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (me.stopped) return;
      if (m.audio) {
        const bin = atob(m.audio), n = bin.length >> 1;
        if (!n) return;
        const buf = ac.createBuffer(1, n, MOUTH.rate), ch = buf.getChannelData(0);
        for (let i = 0; i < n; i++) { const v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8); ch[i] = (v > 32767 ? v - 65536 : v) / 32768; }
        const src = ac.createBufferSource();
        src.buffer = buf; src.connect(ac.destination);
        const at = Math.max(ac.currentTime + 0.02, next);
        src.start(at); next = at + buf.duration; last = src;
        me.sources.push(src);
        if (!me.started) { me.started = true; onStart?.(); }
      }
      if (m.isFinal) { finalSeen = true; done(); }
    };
    ws.onerror = () => { if (!me.started) end("failed"); };
    ws.onclose = () => { finalSeen = true; done(); };
    ws.send(JSON.stringify({ text: text.trim() + " ", try_trigger_generation: true }));
    ws.send(JSON.stringify({ text: "" }));   // that's all: finish and close
  }
  return { say, stop, warm: () => prepare().catch(() => {}), get speaking() { return !!playing; } };
}

// ---------------------------------------------------------------- the ears: Scribe live speech-to-text
/**
 * hooks: post(url, body) · onPartial(text) while you talk · onFinal(text) when you finish a turn ·
 * onMode("connecting"|"listening"|"idle") · onEnd(why) · onError(title, body, code) ·
 * busy() -> true while J.A.S.S.I is working, talking or waiting for your OK (the call stays open)
 */
export function createLive(hooks) {
  const mouth = createMouth(hooks.post);
  let conn = null, connecting = false, lastHeard = 0, quiet = null, closing = "";
  setTimeout(() => { loadSdk().catch(() => {}); }, 2500);

  async function start({ wakeText = "" } = {}) {
    if (conn || connecting) return true;
    connecting = true; hooks.onMode?.("connecting");
    mouth.warm();
    try {
      const [SDK, pass] = await Promise.all([loadSdk(), hooks.post("/api/voice-agent/listen", {}).catch(() => ({ ok: false, say: "Your computer's J.A.S.S.I didn't answer." }))]);
      if (!pass?.ok) throw Object.assign(new Error(pass?.error || "failed"), { say: pass?.say, code: pass?.error });
      const E = SDK.RealtimeEvents;
      const c = SDK.Scribe.connect({
        token: pass.token, modelId: EARS.modelId, commitStrategy: SDK.CommitStrategy.VAD, vadSilenceThresholdSecs: EARS.vadSilenceThresholdSecs,
        languageCode: EARS.languageCode,
        keyterms: [...new Set(["Jassi", ...(hooks.keyterms?.() || [])])].slice(0, 50),
        microphone: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, workletPaths: { scribeAudioProcessor: abs(SCRIBE_WORKLET) } },
      });
      await new Promise((ok, fail) => {
        const t = setTimeout(() => fail(new Error("timeout")), 10000);
        c.on(E.SESSION_STARTED, () => { clearTimeout(t); ok(); });
        for (const ev of [E.AUTH_ERROR, E.ERROR, E.QUOTA_EXCEEDED, E.UNACCEPTED_TERMS, E.RATE_LIMITED, E.RESOURCE_EXHAUSTED]) c.on(ev, m => { clearTimeout(t); fail(Object.assign(new Error(m?.error || ev), { code: ev })); });
        c.on(E.CLOSE, () => { clearTimeout(t); fail(new Error("closed")); });
      });
      conn = c;
      c.on(E.PARTIAL_TRANSCRIPT, m => { const text = String(m?.text || "").trim(); if (!text) return; lastHeard = Date.now(); hooks.onPartial?.(text); });
      c.on(E.COMMITTED_TRANSCRIPT, m => { const text = String(m?.text || "").trim(); if (!text) return; lastHeard = Date.now(); hooks.onFinal?.(text); });
      c.on(E.CLOSE, () => ended(closing || "closed"));
      for (const ev of [E.ERROR, E.QUOTA_EXCEEDED, E.SESSION_TIME_LIMIT_EXCEEDED, E.RESOURCE_EXHAUSTED]) c.on(ev, () => end(ev));
    } catch (e) {
      connecting = false; conn = null; hooks.onMode?.("idle");
      const why = e.code === "sign_in" ? ["Sign in to talk", e.say] : e.code === "not_approved" ? ["Waiting for approval", e.say] : e.code === "limit" ? ["Voice is resting", e.say]
        : /Permission|NotAllowed|denied/i.test(String(e?.name || e?.message)) ? ["Microphone is off", "Allow the microphone for J.A.S.S.I, then try again."]
        : ["Can't start voice", e.say || "Check your internet and try again, or type instead."];
      hooks.onError?.(...why, e.code);
      hooks.onEnd?.("failed");
      return false;
    }
    connecting = false; lastHeard = Date.now();
    hooks.onMode?.("listening");
    clearInterval(quiet);
    quiet = setInterval(() => { if (conn && !mouth.speaking && !hooks.busy?.() && Date.now() - lastHeard > QUIET_MS) end("quiet"); }, 1000);
    if (wakeText) hooks.onFinal?.(wakeText);
    return true;
  }
  function end(why = "user") {
    if (!conn) return;
    closing = why;
    const c = conn;
    try { c.close(); } catch {}
    ended(why);
  }
  function ended(why) {
    if (!conn && !connecting) return;
    conn = null; connecting = false; clearInterval(quiet);
    hooks.onMode?.("idle");
    hooks.onEnd?.(closing || why);
    closing = "";
  }
  return {
    start, end,
    get active() { return !!conn || connecting; },
    // J.A.S.S.I's voice, in or out of a call. -> calls onEnd("done" | "cut" | "failed")
    say: (text, cb) => { lastHeard = Date.now(); return mouth.say(text, { ...cb, onEnd: how => { lastHeard = Date.now(); cb?.onEnd?.(how); } }); },
    stopSaying: () => mouth.stop(),
    get speaking() { return mouth.speaking; },
  };
}
