// J.A.S.S.I's voice, as a natural conversation built from two ElevenLabs pieces (no ElevenLabs Agents):
//   ears   Scribe, ElevenLabs' live speech-to-text. The mic streams to it; words come back while you talk
//          (partials, which J.A.S.S.I's own parser acts on mid-sentence) and as a final line when you finish a turn.
//   mouth  ElevenLabs streaming text-to-speech: the reply starts playing on its first chunk.
// Turn taking: the moment you finish a sentence (Scribe's own end-of-speech) the mic shuts. It stays shut while
// J.A.S.S.I works and talks, plus a short tail, so J.A.S.S.I never hears itself. Then it opens for a follow-up
// (no "Jassi" needed); 5 s with nobody talking and nothing running closes the call. Because the mic is shut while
// J.A.S.S.I talks, you can't cut in by voice: tap the orb (or press Esc) and it stops and listens.
// Cutting in by voice (added 2 Dec 2026, see "talking over J.A.S.S.I" below): while J.A.S.S.I TALKS the mic now
// stays open, but nothing heard then is ever taken as a request unless it is unmistakably you. While it WORKS in
// silence the mic is shut exactly as before.
// Both connections go straight from this page to ElevenLabs with one-use passes from this computer
// (/api/voice-agent/listen and /say): the key never reaches the page. Same in the Mac/Windows windows, the
// Android app (passes come through the phone link, public/relay.js) and a browser.
const SDK_URL = "vendor/elevenlabs/client.js";
const SCRIBE_WORKLET = "vendor/elevenlabs/worklets/scribeAudioProcessor.js";
export const QUIET_MS = 5000;        // nobody talking and nothing running for this long: the call closes
export const TAIL_MS = 400;          // after J.A.S.S.I's last sound the mic stays shut this long (room echo, speaker lag)
export const ECHO_MS = 4000;         // for this long after J.A.S.S.I talked, a line made of its own last words is dropped
export const MUTE_MAX_MS = 120000;   // muted and forgotten for this long: the call closes
const TURN_MS = 2000;                // a sentence Scribe never finished stops holding a reply back after this long
// Talking over J.A.S.S.I. The one rule that outranks everything: J.A.S.S.I must never stop because of its own voice.
// So every call starts by assuming the speakers CAN be heard by the mic ("leak"), and then only a clear stop phrase
// cuts in. Only after J.A.S.S.I has talked for CLEAN_MS with the mic hearing nothing at all (headphones, or echo
// cancelling that works) does plain speech cut in too, and one word of its own voice coming back ends that for the call.
export const STEADY_MS = 250;        // what cuts in has to be heard twice, this far apart (a flicker of a guess is not you)
export const CLEAN_MS = 4000;        // this much of J.A.S.S.I talking with nothing heard: its voice doesn't reach the mic
export const TAINT_MS = 3000;        // a line that began under J.A.S.S.I's voice is dropped for at most this long after it
const STOP2 = new Set(["jassi stop", "stop jassi", "stop stop", "stop it", "stop talking", "okay stop", "ok stop", "hold on", "wait wait", "be quiet", "shut up", "that's enough", "thats enough"]);
const STOP1 = new Set(["stop", "wait", "enough", "quiet", "pause"]);
const STOP_KEY = new Set(["stop", "hold", "wait", "quiet", "shut", "enough", "pause"]);   // if J.A.S.S.I is saying one of these, that phrase can't cut in
// Words everybody says all the time: hearing one says nothing about whose voice it is.
const COMMON = new Set("i you he she we they it me my your our the a an and or but so to of in on at for with as is am are was be do did can will would that this there here not have has had just yes okay ok".split(" "));
// Words a speech engine may write for sounds J.A.S.S.I makes without them being in its text (a price, a link read out).
const FILLER = new Set(("a an the and of to in on is it uh um oh ah hmm rupees rupee percent point dot com www http https colon slash dash hyphen underscore " +
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand lakh crore").split(" "));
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
  // say(text, {onStart, onWords(chars), onEnd(how)}): how is "done", "cut" (stopped) or "failed" (nothing was heard).
  // onWords says how many characters of the text have been spoken so far, a few times a second (the live caption).
  async function say(text, { onStart, onWords, onEnd } = {}) {
    stop();
    const me = { stopped: false, sources: [], ws: null, started: false, ended: false };
    // Each piece of sound: when it plays (the audio clock) and how many characters it carries. ElevenLabs says so
    // when it sends timings; otherwise the count is spread evenly over the sound (about 15 characters a second
    // until the whole reply has arrived).
    const marks = []; let told = 0, total = 0, known = true;
    const spokenChars = () => {
      const now = ac.currentTime; let n = 0;
      for (const k of marks) { if (now >= k.t1) n = k.c1; else { if (now > k.t0) n = k.c0 + (k.c1 - k.c0) * (now - k.t0) / (k.t1 - k.t0); break; } }
      if (!known && finalSeen && total > 0) { let played = 0; for (const k of marks) played += Math.max(0, Math.min(now, k.t1) - k.t0); n = text.length * played / total; }
      return Math.min(text.length, Math.round(n));
    };
    const tell = setInterval(() => { if (!me.started || me.ended) return; const n = spokenChars(); if (n > told) onWords?.(told = n); }, 90);
    const end = how => { if (me.ended) return; if (how === "done" && told < text.length) onWords?.(text.length); me.ended = true; clearInterval(tell); if (playing === me) playing = null; onEnd?.(how); prepare().catch(() => {}); };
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
        const from = marks.length ? marks[marks.length - 1].c1 : 0, timed = (m.alignment || m.normalizedAlignment)?.chars?.length;
        if (!timed) known = false;
        marks.push({ t0: at, t1: next, c0: from, c1: from + (timed || buf.duration * 15) }); total += buf.duration;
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
  return {
    say, stop, warm: () => prepare().catch(() => {}), get speaking() { return !!playing; },
    // How long the speakers lag behind the audio clock (Bluetooth can be a quarter second), in ms.
    get lag() { const l = Number(ac?.outputLatency); return l > 0 ? Math.min(1500, l * 1000) : 0; },
  };
}

// ---------------------------------------------------------------- the ears: Scribe live speech-to-text
const bare = x => String(x || "").toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, " ").replace(/\s+/g, " ").trim();
/**
 * hooks: post(url, body) · onPartial(text) while you talk · onFinal(text) when you finish a turn ·
 * onMode("connecting"|"listening"|"busy"|"muted"|"idle") · onEnd(why) · onError(title, body, code) ·
 * busy() -> true while J.A.S.S.I is working, talking or waiting for your OK (the call stays open) ·
 * hold() -> true while J.A.S.S.I is working or talking (the mic stays shut; not while it waits for your yes) ·
 * patience() -> ms to wait for you when J.A.S.S.I has just asked something (0: the usual 5 s) ·
 * talking() -> true while J.A.S.S.I is saying something · cutIn() -> false switches cutting in by voice off ·
 * onCutIn("stop"|"talk", text) -> you talked over J.A.S.S.I: stop its voice now (without this hook nothing cuts in)
 */
export function createLive(hooks) {
  const mouth = createMouth(hooks.post);
  let conn = null, connecting = false, lastHeard = 0, quiet = null, closing = "";
  let mode = "idle";
  let muted = false, mutedAt = 0;   // you pressed mute: nothing is heard until you unmute
  let shut = null;                  // whether the mic is shut right now (null: not set yet)
  let lastBusy = 0;                 // the last moment J.A.S.S.I was working or talking
  let turnOpen = false;             // you are mid-sentence: words heard, the line not finished yet
  let waiting = null;               // a reply held back until you finish your sentence
  let spoken = "";                  // what J.A.S.S.I said last, as bare words
  let mine = new Set();             // the words of its last two replies (anything like them is its own voice)
  let said = "  ";                  // those two replies as " word word word ", to spot its words coming back in order
  let leak = true;                  // assume J.A.S.S.I's voice reaches the mic until this call proves it doesn't
  let leakSeen = false;             // its own words did come back in this call: stays strict to the end
  let cleanMs = 0;                  // how long it has talked in this call with nothing heard at all
  let wasTalking = false, echoed = false, lastTick = 0;   // (echoed: something was heard under this reply)
  let tainted = 0;                  // until when the line Scribe is on may hold J.A.S.S.I's own voice: dropped
  let cand = null, over = null;     // what may be you cutting in ({ key, at }); your clean words under the reply's end
  setTimeout(() => { loadSdk().catch(() => {}); }, 2500);

  const working = () => mouth.speaking || !!hooks.hold?.();
  // J.A.S.S.I is talking and you may cut in (hooks.cutIn() false: the old way, the mic is simply shut while it talks).
  const talking = () => mouth.speaking || !!hooks.talking?.();
  const watching = () => talking() && hooks.cutIn?.() !== false && !!hooks.onCutIn;
  // Is the mic shut? Never mid-sentence (J.A.S.S.I acts on clear commands while you are still talking, and you
  // keep the floor); otherwise while J.A.S.S.I works or talks, and for a short tail after its last sound.
  function deaf(now = Date.now()) {
    if (muted) return true;
    if (turnOpen) return false;
    if (working()) lastBusy = now;
    if (watching()) return false;   // talking: the mic stays open so you can cut in (overheard() decides what counts)
    return now - lastBusy < TAIL_MS + mouth.lag;
  }
  // ---- talking over J.A.S.S.I
  const wordsOf = text => bare(text).split(" ").filter(Boolean);
  // Is this word one J.A.S.S.I is saying? The same word, or the same start of a longer one ("perfume", "perfumes").
  function isMine(w) {
    if (mine.has(w)) return true;
    if (w.length >= 4) for (const m of mine) if (m.length >= 4 && (m.startsWith(w.slice(0, 4)) || w.startsWith(m.slice(0, 4)))) return true;
    return false;
  }
  const weak = w => w.length < 2 || COMMON.has(w) || FILLER.has(w) || /^\d/.test(w);   // says nothing about who is talking
  // Something was heard while J.A.S.S.I talks (or in the line that began under its voice). It is never passed on as
  // it is. It cuts in only when it is unmistakably you, heard twice STEADY_MS apart (or as a finished line):
  //   - a stop phrase ("Jassi stop", "stop it", "hold on"…), unless J.A.S.S.I is saying that very word itself; or
  //   - once this call has proved its voice doesn't reach the mic: a line that opens with two words of your own
  //     and holds next to nothing of what J.A.S.S.I is saying.
  function overheard(text, final, now) {
    const words = wordsOf(text), live = talking();
    if (live) { echoed = true; cleanMs = 0; }
    const strong = words.filter(w => !weak(w));
    const back = strong.filter(isMine).length;                                    // its own real words, heard back
    const run = words.some((w, i) => i && (!weak(w) || !weak(words[i - 1])) && said.includes(` ${words[i - 1]} ${w} `));   // two in a row, in its order
    if (run || back >= 2) { leak = true; leakSeen = true; }                      // its voice reaches the mic: strict to the end of the call
    const last = words.slice(-6);
    let stop = "";
    for (let i = 0; i < last.length - 1 && !stop; i++) if (STOP2.has(last[i] + " " + last[i + 1])) stop = last[i] + " " + last[i + 1];
    if (!stop && !leak && words.length === 1 && STOP1.has(words[0])) stop = words[0];
    if (stop && stop.split(" ").some(w => STOP_KEY.has(w) && isMine(w))) stop = "";   // J.A.S.S.I is saying "stop" or "wait" itself right now
    const head = words.slice(0, 5);
    const talk = !stop && !leak && !run && words.length <= 14 && head.filter(w => !weak(w) && !isMine(w) || w === "no").length >= 2
      && !head.some(w => !weak(w) && isMine(w)) && back * 3 <= words.length;
    const key = stop ? "stop" : talk ? "talk" : "";
    if (!live) {                                   // J.A.S.S.I has finished: this is the end of the line that ran under its voice
      if (final) { tainted = 0; cand = null; }
      return;
    }
    over = talk ? text : null;                     // your clean words, in case its reply ends before they are steady
    if (!key) { cand = null; return; }
    if (!final && !(cand && cand.key === key && now - cand.at >= STEADY_MS)) { if (cand?.key !== key) cand = { key, at: now }; return; }
    // It is you. J.A.S.S.I stops at once.
    cand = null; over = null; lastHeard = now;
    hooks.onCutIn(key, text);
    if (stop) {                                    // nothing to pass on; the line (it may hold J.A.S.S.I's voice too) is dropped
      tainted = final ? 0 : now + TAINT_MS;
      if (!final) try { conn.commit?.(); } catch {}
    } else if (final) { lastBusy = now; hooks.onFinal?.(text); }
    else { turnOpen = true; hooks.onPartial?.(text); }   // your sentence goes on as a normal turn
    sync(now);
  }
  // Each tick: has J.A.S.S.I's voice been proved not to reach the mic, and did its reply just end?
  function watch(now) {
    const live = talking(), dt = lastTick ? Math.min(250, now - lastTick) : 0;
    lastTick = now;
    if (live && watching() && !leakSeen && !echoed) { cleanMs += dt; if (cleanMs >= CLEAN_MS) leak = false; }
    if (wasTalking && !live) {                     // the reply is over
      if (echoed && over && !leak) { turnOpen = true; lastHeard = now; hooks.onPartial?.(over); }   // you began under its last words: yours
      else if (echoed) { tainted = now + TAINT_MS; try { conn.commit?.(); } catch {} }               // close the line its voice was in, and drop it
      echoed = false; cand = null; over = null;
    }
    wasTalking = live;
    if (tainted && now > tainted) tainted = 0;
  }
  // A line made of J.A.S.S.I's own last words, right after it talked (a far, slow speaker): never yours.
  function own(text, now) {
    if (!spoken || now - lastBusy > ECHO_MS) return false;
    const t = bare(text);
    return t.split(" ").length >= 3 && (" " + spoken + " ").includes(" " + t + " ");
  }
  // Shut or open the real microphone (a shut mic sends silence, so the connection stays up) and say what the call is doing.
  function sync(now = Date.now()) {
    if (!conn) return;
    const off = deaf(now);
    if (off !== shut) {
      let done = true;
      try { off ? conn.mute() : conn.unmute(); } catch { done = !off; }   // the mic isn't up yet: it starts open, a mute is tried again
      if (done) { shut = off; if (!off) lastHeard = now; }                // open again: a fresh 5 s to say something
    }
    const m = muted ? "muted" : off || (watching() && !turnOpen) ? "busy" : "listening";   // (talking with the mic open for a cut-in still shows as busy)
    if (m !== mode) { mode = m; hooks.onMode?.(m); }
  }
  const speakNow = w => mouth.say(w.text, w.cb);
  function closeTurn() { turnOpen = false; const w = waiting; waiting = null; if (w) speakNow(w); }
  function heard(m, final) {
    const text = String(m?.text || "").trim(), now = Date.now();
    if (!conn || !text) return;
    if (!muted && !turnOpen && (watching() || tainted)) return overheard(text, final, now);   // under J.A.S.S.I's voice: only a clear cut-in counts
    if (deaf(now) || own(text, now)) return;   // nothing said, the mic was shut, or J.A.S.S.I's own words
    lastHeard = now;
    if (!final) { turnOpen = true; hooks.onPartial?.(text); return; }
    turnOpen = false; lastBusy = now;   // you've finished: the mic shuts at once, and opens again when J.A.S.S.I has answered
    sync(now);
    hooks.onFinal?.(text);
    closeTurn();
  }
  function tick() {
    if (!conn) return;
    const now = Date.now();
    watch(now);
    if (turnOpen && now - lastHeard > TURN_MS) closeTurn();
    sync(now);
    if (muted) { if (now - mutedAt > MUTE_MAX_MS) end("quiet"); return; }
    if (!shut && !turnOpen && !hooks.busy?.() && now - lastHeard > (hooks.patience?.() || QUIET_MS)) end("quiet");
  }

  async function start({ wakeText = "" } = {}) {
    if (conn || connecting) return true;
    connecting = true; mode = "connecting"; hooks.onMode?.("connecting");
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
      c.on(E.PARTIAL_TRANSCRIPT, m => heard(m, false));
      c.on(E.COMMITTED_TRANSCRIPT, m => heard(m, true));
      c.on(E.CLOSE, () => ended(closing || "closed"));
      for (const ev of [E.ERROR, E.QUOTA_EXCEEDED, E.SESSION_TIME_LIMIT_EXCEEDED, E.RESOURCE_EXHAUSTED]) c.on(ev, () => end(ev));
    } catch (e) {
      connecting = false; conn = null; mode = "idle"; hooks.onMode?.("idle");
      const why = e.code === "sign_in" ? ["Sign in to talk", e.say] : e.code === "not_approved" ? ["Waiting for approval", e.say] : e.code === "limit" ? ["Voice is resting", e.say]
        : /Permission|NotAllowed|denied/i.test(String(e?.name || e?.message)) ? ["Microphone is off", "Allow the microphone for J.A.S.S.I, then try again."]
        : ["Can't start voice", e.say || "Check your internet and try again, or type instead."];
      hooks.onError?.(...why, e.code);
      hooks.onEnd?.("failed");
      return false;
    }
    connecting = false; lastHeard = Date.now(); shut = null; muted = false; turnOpen = false;
    leak = true; leakSeen = false; cleanMs = 0; wasTalking = false; echoed = false; lastTick = 0; tainted = 0; cand = null; over = null;
    sync();
    clearInterval(quiet);
    quiet = setInterval(tick, 100);
    if (wakeText) { lastBusy = Date.now(); sync(); hooks.onFinal?.(wakeText); }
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
    muted = false; shut = null; mode = "idle";
    closeTurn();   // a reply that was waiting for the end of your sentence is spoken now
    hooks.onMode?.("idle");
    hooks.onEnd?.(closing || why);
    closing = "";
  }
  return {
    start, end,
    get active() { return !!conn || connecting; },
    get mode() { return mode; },
    // Mute: the call stays open but nothing is heard until you unmute. mute() flips it; mute(true/false) sets it.
    get muted() { return muted; },
    mute(on = !muted) {
      if (!conn) return false;
      muted = !!on; mutedAt = Date.now();
      if (muted) closeTurn();
      sync();
      return muted;
    },
    // J.A.S.S.I's voice, in or out of a call. -> calls onEnd("done" | "cut" | "failed")
    // Mid-sentence (you are still talking) the reply waits for the end of your sentence: J.A.S.S.I never talks over you.
    say(text, cb) {
      lastHeard = Date.now();
      mine = new Set([...wordsOf(spoken), ...wordsOf(text)]);   // this reply and the one before it
      said = ` ${spoken} | ${bare(text)} `;
      spoken = bare(text);
      const w = { text, cb: { ...cb, onEnd: how => { lastHeard = Date.now(); cb?.onEnd?.(how); } } };
      const old = waiting; waiting = null; old?.cb.onEnd?.("cut");
      if (conn && turnOpen) { waiting = w; return; }
      return speakNow(w);
    },
    stopSaying() { const w = waiting; waiting = null; w?.cb.onEnd?.("cut"); mouth.stop(); },
    get speaking() { return mouth.speaking || !!waiting; },
  };
}
