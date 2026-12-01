// J.A.S.S.I dashboard: live speech -> reflex parser (mid-sentence) -> server tools (through the safety guard).
import { RELAY } from "./relay.js";   // the phone app: /api calls go to your computer (public/relay.js). Must stay first.
import { Parser, STABLE_MS, ENGINES, SITES } from "./reflex.js";
import { initSetup, showSignin, showAccountGate, openOnboarding, openSettings, closeSettings, scanDevice } from "./setup.js";
import { native, onNative } from "./native.js";
import { createEar } from "./ear.js";
import { recordUntilSilence, transcribe } from "./recorder.js";
import { trace, newTurn, turnId } from "./trace.js";
import { initAssist, load as loadSchedule, events as scheduleEvents, renderSent, setTimers, addTimer, tick as ringTick, watchReplies, onShell, showReport } from "./assist.js";
import { hereHeaders, setHereUser, eventsUrl } from "./here.js";
import { createLive } from "./live.js";

const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const inr = n => "₹" + Math.round(n).toLocaleString("en-IN");
const hhmm = ts => new Date(ts).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true });
// Every request says which device and page it is: what you ask on the phone stays on the phone (here.js).
const post = (url, body) => fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-turn": turnId(), ...hereHeaders() }, body: JSON.stringify(body || {}) }).then(r => r.json());
const LS = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };

let S = null;                 // server snapshot
let parser = new Parser();
const stats = { early: 0, fired: 0, times: [], actions: 0, blocked: 0 };
let talkBack = LS.get("jassi.voice") !== "off";

// ================================================================ sound (generated, no files)
let AC = null;
function beep(freqs, dur = .07, type = "sine", vol = .05) {
  try {
    AC = AC || new (window.AudioContext || window.webkitAudioContext)();
    let t = AC.currentTime;
    for (const f of [].concat(freqs)) {
      const o = AC.createOscillator(), g = AC.createGain();
      o.type = type; o.frequency.value = f; g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(.0001, t + dur);
      o.connect(g).connect(AC.destination); o.start(t); o.stop(t + dur + .02); t += dur * .8;
    }
  } catch {}
}
const sfx = { fire: () => beep([1320, 1760], .05), ok: () => beep([880, 1320], .08), no: () => beep([220, 160], .12, "square", .03), alert: () => beep([660, 990, 660], .1, "triangle", .06), ring: () => beep([880, 0, 880, 0, 880], .15, "square", .04) };

// ================================================================ talk back: J.A.S.S.I's ElevenLabs voice
// Every spoken reply is ElevenLabs streaming text-to-speech (public/live.js): it starts on the first chunk. If the
// stream can't start, the whole clip comes through this computer instead (/api/speak). In a call the mic is shut
// while J.A.S.S.I talks (it never hears itself): tap the orb or press Esc to stop it and talk.
// What J.A.S.S.I is saying right now, for the event log: how it ended, and how much of it you heard first.
let saying = null, sayAudio = null;
function spoke(how) {
  const s = saying;
  if (!s) return;
  saying = null;
  trace("speech_end", { how, ms: Math.round(performance.now() - s.t0), chars: s.text.length, heard_chars: how === "done" ? s.text.length : s.char, voice: s.voice, ...(s.by ? { by: s.by } : {}) });
}
// Stop talking. "cut" means you stopped it (you started talking, tapped, or said stop); "replaced" means J.A.S.S.I said something new.
function hush(how = "cut") { spoke(how); live.stopSaying(); const a = sayAudio; sayAudio = null; try { a?.pause(); } catch {} }
const afterTalk = () => {
  if (document.body.classList.contains("speaking")) setMode(live.active ? "listening" : "idle");
  if (live.muted) showMuted(); else if (!live.active) bubble({ state: "sleep" });   // in a call, the orb follows the mic (live.onMode)
  talkDone();
};
// The caption beside the bubble while J.A.S.S.I talks: the words spoken so far, newest in view.
function saidSoFar(text, chars) {
  const cut = chars >= text.length ? text.length : text.lastIndexOf(" ", chars);
  let s = text.slice(0, Math.max(0, cut)).trim();
  if (s.length > 84) { s = s.slice(-84); s = "…" + s.slice(s.indexOf(" ") + 1); }
  return s;
}
function speak(text) {
  if (!talkBack && text && live.active) bubble({ text, who: "jassi" });   // talk back is off: the reply still shows beside the bubble
  if (!talkBack || !text) return void talkDone();
  // J.A.S.S.I never says its own name out loud: "Jassi" heard while it talks is you cutting in (public/live.js).
  const clean = text.replace(/₹/g, "rupees ").replace(/\bI'?m J\.A\.S\.S\.I\.?,?/g, "I'm").replace(/J\.A\.S\.S\.I\.?/g, "your assistant").replace(/\bjass?i\b/gi, "your assistant").slice(0, 600);
  hush("replaced");
  lastSaid = { text: clean, at: performance.now() };
  const mine = saying = { text: clean, t0: performance.now(), char: null, voice: "elevenlabs" };
  trace("said", { text: clean, voice: "elevenlabs", after_heard_ms: cur?.tEnd ? Math.round(performance.now() - cur.tEnd) : null });
  live.say(clean, {
    onStart() { if (saying === mine) mine.t0 = performance.now(); setMode("speaking"); bubble({ state: "speaking" }); },
    onWords(chars) {
      if (saying !== mine) return;
      mine.char = chars;
      const line = saidSoFar(clean, chars);
      if (line && line !== mine.shown) bubble({ text: mine.shown = line, who: "jassi" });
    },
    onEnd(how) {
      if (how === "failed" && saying === mine) return void speakClip(clean, mine);
      if (saying === mine) spoke(how);
      if (how !== "cut") afterTalk();
    },
  });
}
// The fallback: the whole clip through this computer, played when it arrives.
async function speakClip(clean, mine) {
  const r = await post("/api/speak", { text: clean }).catch(() => null);
  if (saying !== mine) return;
  let audio = null;
  const end = how => { if (saying === mine) spoke(how); if (audio && sayAudio === audio) sayAudio = null; afterTalk(); };
  if (!r?.ok || !r.audio) return end("failed");   // no voice right now: the words are on screen
  audio = sayAudio = new Audio("data:audio/mpeg;base64," + r.audio);
  audio.onplaying = () => { if (saying === mine) mine.t0 = performance.now(); setMode("speaking"); bubble({ state: "speaking" }); };
  audio.onended = () => end("done");
  audio.onerror = () => end("failed");
  audio.play().catch(() => end("failed"));
}

// The conversation (public/live.js): the mic button, Space, the bubble and "Jassi" open it. Scribe's words go into
// the same engine as before (public/app.js Utterance): clear commands fire mid-sentence, the rest goes to the brain.
function liveUtterance() {
  if (!cur || cur.ended || cur.source !== "live") { seenWords.clear(); cur = new Utterance("live"); }
  return cur;
}
const speakingNow = () => document.body.classList.contains("speaking");
const showMuted = () => { $("#state").textContent = "Muted"; bubble({ state: "muted" }); };
const live = createLive({
  post,
  keyterms: () => (S?.contacts || []).flatMap(c => [c.name, ...(c.aliases || [])]).filter(n => n && n.length < 40),   // names Scribe should spell right
  busy: () => !!pendingOk || document.body.classList.contains("thinking") || speakingNow(),
  // The mic stays shut while J.A.S.S.I works or talks. Waiting for your yes is "thinking" on purpose: the mic is open then.
  hold: () => !!saying || speakingNow() || (!pendingOk && document.body.classList.contains("thinking")),
  patience: () => (wantsText() ? 15000 : 0),   // "What should I say to Aditi?": longer to answer than the usual 5 s
  // Talking over J.A.S.S.I (public/live.js decides what counts as you; it never stops for its own voice).
  talking: () => !!saying || speakingNow(),
  cutIn: () => LS.get("jassi.cutin") !== "off",
  onCutIn(how, text) {
    if (saying) saying.by = `voice ${how}: ${String(text || "").slice(-80)}`;   // in the log, to check it was really you
    hush();
    setMode("listening");
    bubble({ state: "listening" });
  },
  onPartial(text) {
    setMode("listening");
    bubble({ text, who: "you" });
    liveUtterance().onText(text, false);
  },
  onFinal(text) {
    trace("heard_line", { text, engine: "scribe", platform: native?.platform || "web" });
    liveUtterance().onText(text, true);
  },
  onMode(m) {
    if (m === "connecting") { setMode("listening"); $("#heard").innerHTML = `<span class="hint">Connecting…</span>`; bubble({ visible: true, state: "listening" }); return; }
    if (m === "listening") { if ($("#heard .hint")) $("#heard").innerHTML = `<span class="hint">Listening… just talk.</span>`; if (!speakingNow()) setMode("listening"); bubble({ state: "listening" }); return; }
    if (m === "muted") return showMuted();
    if (m === "busy") { if (!speakingNow()) bubble({ state: "thinking" }); return; }   // you've finished: the mic is shut while J.A.S.S.I works
    if (!speakingNow() && !document.body.classList.contains("thinking")) setMode("idle");
    bubble({ state: "sleep" });
  },
  onEnd(why) {
    document.documentElement.style.setProperty("--lvl", 0);
    if ($("#heard .hint")) $("#heard").innerHTML = HINT;
    trace("live_end", { why });
    if (handsFree && ear.supported) startHandsFree(); else bubble({ state: "sleep" });
  },
  onError(title, body, code) { toast(title, body); if (code === "sign_in" && S?.host === "node") showAccountGate(); },
});

// ================================================================ UI state
const MODES = ["idle", "listening", "thinking", "speaking"];
const MODE_TXT = { idle: "Ready · tap to talk", listening: "Listening", thinking: "Working", speaking: "Talking" };
function setMode(m) {
  for (const x of MODES) document.body.classList.toggle(x, x === m);
  $("#state").textContent = MODE_TXT[m];
}
function reply(text, err = false) {
  if (text && ear.mode !== "off") bubble({ text: String(text), who: "jassi" });
  const el = $("#reply");
  el.classList.toggle("err", err);
  el.textContent = "";
  let i = 0;
  clearInterval(reply.t);
  reply.t = setInterval(() => { el.textContent = text.slice(0, ++i); if (i >= text.length) clearInterval(reply.t); }, 12);
}
// The owner's J.A.S.S.I: someone new signed in and is asking to use the phone link and voice.
function accessToast(d) {
  for (const p of d.fresh || []) toast("New sign-in request", `${p.name || p.email} (${p.email}) wants to use J.A.S.S.I.`, "", { label: "Review", fn: () => openSettings("people") });
}
// On start, the owner hears about requests that came in while J.A.S.S.I was closed.
async function accessOnStart() {
  try {
    const a = await fetch("/api/access", { headers: hereHeaders() }).then(r => r.ok ? r.json() : null);
    if (a?.owner && a.pending?.length) toast("Sign-in requests", `${a.pending.length} ${a.pending.length === 1 ? "person is" : "people are"} waiting for your approval.`, "", { label: "Review", fn: () => openSettings("people") });
  } catch {}
}
function toast(title, body, cls = "", action) {
  const t = document.createElement("div");
  t.className = "toast " + cls;
  t.innerHTML = `<b>${esc(title)}</b>${esc(body)}`;
  if (action) { const b = document.createElement("button"); b.className = "ghost"; b.textContent = action.label; b.onclick = () => { action.fn(); t.remove(); }; t.appendChild(b); }
  $("#toasts").appendChild(t);
  if (!action) setTimeout(() => t.remove(), 5000);
  return t;
}

// ================================================================ transcript with live clause highlighting
function renderHeard(text, steps, firedIdx) {
  if (!text) return;
  let html = "";
  let rest = text;
  steps.forEach((st, i) => {
    const c = st.clause;
    const at = c ? rest.toLowerCase().indexOf(c.toLowerCase()) : -1;
    if (at < 0) return;
    html += words(rest.slice(0, at));
    html += `<span class="cl ${firedIdx.has(i) ? "fired" : "wait"}">${words(rest.slice(at, at + c.length))}</span>`;
    rest = rest.slice(at + c.length);
  });
  html += words(rest);
  $("#heard").innerHTML = html;
}
const seenWords = new Set();
function words(s) {
  return s.split(/(\s+)/).map((w, i) => {
    if (!w.trim()) return w;
    const k = w + "@" + i;
    const fresh = !seenWords.has(k); seenWords.add(k);
    return `<span class="${fresh ? "w" : ""}">${esc(w)}</span>`;
  }).join("");
}

// ================================================================ the utterance engine (mid-sentence actions)
const ENGINE_LIST = ENGINES.split("|");
const searchFollows = (steps, i) => steps[i].kind === "open_app" && steps[i + 1]?.kind === "search" && steps[i + 1].args.engine === steps[i].args.app;

class Utterance {
  constructor(source) {
    this.source = source; this.t0 = performance.now(); this.fired = new Map(); this.firstSeen = new Map();
    this.turn = newTurn();
    this.text = ""; this.steps = []; this.ended = false; this.recheck = null; this.firedAt = [];
  }
  onText(text, ended) {
    if (this.ended) return;
    this.text = text;
    // "yes" / "no, cancel" while J.A.S.S.I waits for your OK: the answer, never a new command ("send it" isn't a message).
    // Right after "What should I say to Aditi?", everything you say is the message.
    if (askText && isCommand(text)) askText = null;
    if (okWord(text) !== null || wantsText(text)) { renderHeard(text, [], new Set()); if (ended) this.finish(); return; }
    const steps = parser.parse(text);
    this.steps = steps;
    const now = performance.now();
    steps.forEach((st, i) => {
      if (this.fired.has(i)) return;
      // "open youtube and type X": the search opens YouTube itself, so there is one tab, not two
      if (searchFollows(steps, i)) { this.fired.set(i, "merged"); return; }
      // The native apps hand every link to the system browser (a new tab each time): a site with search
      // waits until it's clear whether a search on it follows.
      if (native && st.kind === "open_app" && ENGINE_LIST.includes(st.args.app) && !ended && !steps.slice(i + 1).some(s => s.kind !== "unknown")) return;
      const closed = ended || i < steps.length - 1;
      if (["unknown", "ask", "stop"].includes(st.kind) || st.dep || st.hold) return;   // handled at the end
      // The last clause is still being spoken: "play" may yet become "play Sahiba", "focus" "focus on the ball". It
      // used to fire after 140 ms without a new word and drop the rest of the sentence. Now it waits for the end of
      // the sentence, a moment later. A clause already closed by "and" / "then" still fires at once.
      if (!closed) return;
      if (st.kind === "unknown") return;
      this.fire(st, i, !ended);
    });
    renderHeard(text, steps, new Set(this.fired.keys()));
    if (ended) this.finish();
  }
  fire(st, i, early) {
    this.fired.set(i, st);
    const t = performance.now();
    this.firedAt.push({ i, t, early });
    sfx.fire();
    runStep(st, { early, u: this, t });
  }
  async finish() {
    this.ended = true;
    clearTimeout(this.recheck);
    const tEnd = this.tEnd = performance.now();
    trace("heard", { text: this.text, source: this.source, engine: this.source === "typed" || this.source === "sim" ? "keyboard" : SERVER_EARS ? "whisper" : native ? "native" : "browser",
      ms: Math.round(tEnd - this.t0), early: this.firedAt.filter(f => f.early).length, platform: native?.platform || "web" });
    // "done before you finished" badges
    for (const f of this.firedAt) if (f.early && tEnd - f.t > 80) { stats.early++; markEarly(f.i, this, tEnd - f.t); }
    updateStats();
    const rest = this.steps.map((s, i) => [s, i]).filter(([, i]) => !this.fired.has(i));
    // yes / no for an open approval (never for fingerprint ones)
    const ok = okWord(this.text);
    if (ok !== null) return answerOk(ok, ok === true && /\balways\b/i.test(this.text));   // "yes, always": not asked again for this app
    if (wantsText(this.text)) {
      const { to } = askText; askText = null;
      if (/^(?:no|nope|cancel|never ?mind|forget it|stop|leave it)[\s.!]*$/i.test(this.text.trim())) { reply("Okay, I didn't send anything."); speak("Okay."); return; }
      const st = { kind: "message", args: { to, text: this.text.trim() }, clause: `message ${to}: ${this.text.trim()}` };
      this.fired.set(0, st);
      return runStep(st, { early: false, u: this, t: performance.now() });
    }
    if (!rest.length) return;
    if (rest.some(([s]) => s.kind === "stop")) { hush(); native?.stop(); setMode("idle"); reply("Okay."); return; }
    // "Oh.", "uh", "hmm": a sound, not a question. Nothing is asked and nothing is said.
    if (/^(?:(?:uh+|um+|umm+|oh+|ah+|hmm+|hm+|huh|er+|erm|mm+|mhm)[\s,.!?…-]*)+$/i.test(this.text.trim())) return;
    const thinking = rest.filter(([s]) => ["unknown", "ask"].includes(s.kind));
    // Any part I'm not sure of: the brain (a real agent) takes the whole rest of the sentence, in order, with what's
    // already done, instead of me guessing at the clear parts and leaving holes.
    if (thinking.length) {
      rest.forEach(([, i]) => this.fired.set(i, true));
      const done = this.steps.filter((s, i) => this.fired.get(i) !== "merged" && !rest.some(([, j]) => j === i)).map(s => s.clause);
      return askBrain(done.length ? `${this.text}\n[Already done by J.A.S.S.I, don't repeat: ${done.join("; ")}]` : this.text);
    }
    const actions = rest;
    if (actions.length >= 2 || (actions.length && actions.some(([s]) => s.dep) && actions.some(([s]) => s.hold))) {
      actions.forEach(([, i]) => this.fired.set(i, true));
      renderHeard(this.text, this.steps, new Set(this.fired.keys()));
      await runCodeMode(actions.map(([s]) => s));
    } else {
      for (const [s, i] of actions) { this.fire(s, i, false); }
    }
  }
}
let cur = null;
// "Message Aditi" with no words: J.A.S.S.I asks what to say, and your next sentence (within 20 s) is the message.
let askText = null;
const wantsText = text => !!askText && Date.now() - askText.at < 20000 && !pendingOk && !(text && isCommand(text)) && !ownVoice(text);
// The mic catching the end of J.A.S.S.I's own words ("…to Aditi Sinha?") must never become the message or an answer.
const bareText = x => String(x || "").toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, " ").replace(/\s+/g, " ").trim();
const ownVoice = text => { const t = bareText(text); return !!t && !!lastSaid && performance.now() - lastSaid.at < 30000 && bareText(lastSaid.text).includes(t); };
// …unless the answer is plainly a new command for J.A.S.S.I ("send Riya a message", "open YouTube"): that cancels the question.
const COMMAND = /^(?:(?:hey |ok |okay )?jassi[\s,]+)?(?:send|message|whatsapp|open|launch|play)\b/i;
const isCommand = text => COMMAND.test(text.trim()) && parser.parse(text).some(s => s.kind !== "unknown");
// While a "Needs your OK" is open: true for a short yes, false for a short no, null for anything else.
const YES = /^(?:(?:jassi|yes|yeah|yep|yup|haan?|han|ji|sure|okay|ok|confirm(?:ed)?|absolutely|of course|go ahead|do it|send it|yes please|yes send it|yes do it|always allow|always)[\s,.!]*)+$/i;
const NO = /^(?:(?:no|nope|nah|nahi|na|cancel|don'?t|do not|stop|wait|hold on|never ?mind|not now|leave it|don'?t send( it)?)[\s,.!]*)+$/i;
function okWord(text) {
  if (!pendingOk || pendingOk.level !== "confirm") return null;
  const t = String(text || "").trim();
  if (!t || t.split(/\s+/).length > 6) return null;
  // Never its own voice: the mic can catch the end of "…Should I go ahead?", and that must not answer the question.
  const bare = x => String(x || "").toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, " ").replace(/\s+/g, " ").trim();
  if (lastSaid && performance.now() - lastSaid.at < 30000 && bare(lastSaid.text).includes(bare(t))) return null;
  return NO.test(t) ? false : YES.test(t) ? true : null;
}
let lastSaid = null;   // what J.A.S.S.I said last, and when
function markEarly(i, u, ms) {
  const el = document.querySelector(`.act[data-u="${u.t0}"][data-i="${i}"]`);
  if (!el) return;
  const tags = el.querySelector(".tags");
  const b = document.createElement("span");
  b.className = "tag early"; b.textContent = `⚡ ${(ms / 1000).toFixed(1)} s before you finished`;
  tags.prepend(b);
}

// ================================================================ running things
const KIND_LABEL = { order: "Order", pay: "Pay", message: "WhatsApp", email: "Email", draft_email: "Draft", event: "Calendar", event_move: "Calendar", event_delete: "Calendar", timer: "Timer", reminder: "Reminder", reminder_move: "Reminder", reminder_delete: "Reminder", alarm: "Alarm", alarm_edit: "Alarm", alarm_cancel: "Alarm", alarm_snooze: "Alarm", alarm_show: "Alarms", replies: "Replies", note: "Note", search: "Search", play: "Play", directions: "Maps", open_app: "Open", media: "Music", volume: "Volume", add_to_cart: "Cart", device: "Device", call: "Call", sms: "Text", notifications: "Messages", protocol: "Protocol", brief: "Brief", read_email: "Email", recall: "Memory", calendar_list: "Calendar", chase_unpaid: "Reminders" };

async function runStep(st, { early, u, t }) {
  if (st.kind === "message" && !String(st.args?.text || "").trim() && st.args?.to) {
    askText = { to: st.args.to, at: Date.now() };
    const q = `What should I say to ${st.args.to}?`;
    reply(q); speak(q);
    return;
  }
  if (st.kind === "research") return research(st.args.product, u?.text || st.clause);
  setMode("thinking");
  const card = actCard({ id: "local_" + Math.random(), title: (KIND_LABEL[st.kind] || st.kind) + " · " + (st.clause || ""), running: true, dataU: u?.t0, dataI: u ? [...u.fired.keys()].pop() : "" });
  const r = await post("/api/step", { step: st, early });
  bindCard(card, r);
  if (t) { stats.times.push(performance.now() - t); updateStats(); }
  if (handOver(r, st.clause, u?.text)) return;
  afterResult(r);
}
// A direct step that couldn't work out what you meant (an app or person it can't find, something missing) is not
// the end: the brain gets your whole sentence and does it properly. Only when the brain is offline do you see the gap.
function handOver(r, clause, text) {
  if (r.ok || r.level !== "need" || !S?.brain?.on || !text) return false;
  askBrain(`${text}\n[J.A.S.S.I couldn't do "${clause}" directly: ${r.say} Work out what was meant and do it.]`);
  return true;
}

async function runCodeMode(steps) {
  setMode("thinking");
  const r = await post("/api/run", { steps });
  for (const x of r.results || []) if (x.open) openLink(x.open, x, !!x.go);
  const gap = (r.results || []).find(x => !x.ok && x.level === "need");
  if (gap && handOver(gap, gap.title || "one step", steps.map(s => s.clause).join(", "))) return refresh();
  reply(r.say || "Done.", !r.ok);
  speak(r.say);
  if (!talkBack) { setMode("idle"); talkDone(); }
  refresh();
}

// "Is it worth buying?": the brain searches the web, reads real reviews and shows a report with its sources.
async function research(product, said) {
  if (!S?.brain?.on) {
    const line = "My research brain is offline, so I can't read the reviews for you right now. Here's a search to look yourself.";
    reply(line, true); speak(line);
    return openLink(`https://www.google.com/search?q=${encodeURIComponent(product + " reviews")}`, null, true);
  }
  reply(`Reading reviews of ${product}. Give me a minute.`);
  speak(`Reading reviews of ${product}. Give me a minute.`);
  return askBrain(`[Product research] ${said}\nProduct: ${product}`, true);
}
async function askBrain(text, quiet = false) {
  setMode("thinking");
  if (!quiet) reply("Thinking…");
  const r = await post("/api/ask", { text });
  if (r.report) showReport(r.report);
  reply(r.say || "…", !!r.error);
  speak(r.say);
  if (!talkBack) { setMode("idle"); talkDone(); }
  refresh();
}

function afterResult(r) {
  if (r.needApp) toast("Not connected", r.say, "", { label: "Open Settings", fn: () => openSettings("apps") });
  if (r.say) { reply(r.say, !r.ok); speak(r.say); }
  if (!talkBack || !r.say) { setMode("idle"); talkDone(); }
  if (r.ok && r.open) openLink(r.open, r, !!r.go);   // directions open at once, whatever the "open by itself" switch says
  if (r.ok && r.report) showReport(r.report);
  if (r.ok && r.tool === "business_brief") showBrief(r);
  refresh();
}

async function openLink(url, r, clicked) {
  if (!clicked && LS.get("jassi.autoOpen") === "off") return;
  const href = new URL(url, location.href).href;
  const app = waApp(href);
  if (native) {
    if (app && (await native.openExternal(app))?.ok) return;   // shells that refuse app links fall back to wa.me (the phones hand it to the app)
    return void native.openExternal(href);
  }
  if (app) return tryApp(app, href);
  // A site with search (YouTube, Google…) that I opened a moment ago: go to the new page in that same tab.
  const host = new URL(href).host, prev = siteTabs.get(host);
  if (prev && !prev.closed) { try { prev.location.href = href; prev.focus(); return; } catch {} }
  const reuse = SEARCH_HOSTS.has(host);   // only these big sites keep a link back to this tab; every other site opens fully apart
  const w = window.open(href, "_blank", reuse ? "" : "noopener");
  if (w && reuse) siteTabs.set(host, w);
  // Navigation you asked for starts even when pop-ups are blocked: this tab goes to Maps (a phone hands it to the app).
  if (r?.go && !w && r.tool === "directions" && /Android|iPhone|iPad/i.test(navigator.userAgent)) return void location.assign(href);
  if (!w && !openLink.warned) { openLink.warned = true; toast("Pop-ups blocked", "Use the button on the action card, or allow pop-ups for this page."); }
}

const siteTabs = new Map();
const SEARCH_HOSTS = new Set([...ENGINE_LIST.map(e => SITES[e] && new URL(SITES[e]).host).filter(Boolean), "www.google.com"]);

// WhatsApp opens in the installed app; the web version is only the fallback.
function waApp(url) {
  let u; try { u = new URL(url); } catch { return null; }
  if (u.hostname === "web.whatsapp.com") return "whatsapp://";
  if (!/^(wa\.me|api\.whatsapp\.com)$/.test(u.hostname)) return null;
  const phone = (u.searchParams.get("phone") || u.pathname).replace(/\D/g, ""), text = u.searchParams.get("text") || "";
  return "whatsapp://send?" + [phone && "phone=" + phone, text && "text=" + encodeURIComponent(text)].filter(Boolean).join("&");
}
// If the page still has focus 2 s later, the app didn't open: offer a tap (browsers may want one), then the web.
function tryApp(app, web, again) {
  let left = false;
  const gone = () => { left = true; };
  window.addEventListener("blur", gone, { once: true });
  document.addEventListener("visibilitychange", gone, { once: true });
  location.href = app;
  setTimeout(() => {
    window.removeEventListener("blur", gone); document.removeEventListener("visibilitychange", gone);
    if (left) return;
    if (!again) toast("Open WhatsApp", "Tap to open the chat in the WhatsApp app.", "", { label: "Open WhatsApp", fn: () => tryApp(app, web, true) });
    else toast("WhatsApp app not found", "Use WhatsApp on the web instead.", "", { label: "Open on the web", fn: () => window.open(web, "_blank", "noopener") });
  }, 2000);
}
document.addEventListener("click", e => {
  const a = e.target.closest?.("a.open");
  if (!a || !waApp(a.href)) return;
  e.preventDefault();
  openLink(a.href, null, true);
});

// ================================================================ plain words for the guard's labels
const LEVEL_SAY = { auto: "done on its own", confirm: "you said yes", fingerprint: "your fingerprint", block: "blocked" };
const LEVEL_TIP = { auto: "Safe enough to do without asking you", confirm: "You approved this", fingerprint: "You approved this with your fingerprint", block: "The safety guard stopped this" };
const WHO_SAY = { you: "asked by you", voice: "by voice", tap: "by tap", brain: "AI brain", content: "after reading a message", mcp: "another AI app" };
const DECISION_SAY = { auto: "done on its own", approved: "you said yes", "approved with fingerprint": "your fingerprint", declined: "you said no", blocked: "blocked by the guard" };

// ================================================================ action feed (fed by the live event stream too)
const cards = new Map();
function actCard(a) {
  $("#feed .empty")?.remove();
  const li = document.createElement("li");
  li.className = "act run";
  if (a.dataU) { li.dataset.u = a.dataU; li.dataset.i = a.dataI; }
  li.innerHTML = `<div class="row"><span class="ttl">${esc(a.title)}</span><span class="ms"></span></div><div class="say"></div><div class="tags"></div>`;
  $("#feed").prepend(li);
  while ($("#feed").children.length > 60) $("#feed").lastChild.remove();
  return li;
}
function bindCard(li, r) {
  if (!li) return;
  li.classList.remove("run");
  li.classList.add(r.ok ? "ok" : r.level === "need" ? "need" : "no");
  li.querySelector(".ttl").textContent = r.title || li.querySelector(".ttl").textContent;
  li.querySelector(".ms").textContent = r.ms != null ? r.ms + " ms" : "";
  li.querySelector(".say").textContent = r.say || "";
  const tags = li.querySelector(".tags");
  const lvl = r.level === "need" ? "" : r.declined ? `<span class="tag block">you said no</span>` : r.level ? `<span class="tag ${r.level}" title="${esc(LEVEL_TIP[r.level] || "")}">${esc(LEVEL_SAY[r.level] || r.level)}</span>` : "";
  tags.insertAdjacentHTML("beforeend", lvl + (r.via && r.via !== "voice" ? `<span class="tag via">${esc(WHO_SAY[r.via] || r.via)}</span>` : "") + (r.reason && r.level !== "auto" ? `<span class="tag">${esc(r.reason)}</span>` : ""));
  if (r.ok && r.open) li.insertAdjacentHTML("beforeend", `<a class="open" href="${esc(r.open)}" target="_blank" rel="noopener">${esc(openLabel(r))} ↗</a>`);
  if (r.ok && r.reminders) li.insertAdjacentHTML("beforeend", r.reminders.map(x => `<a class="open" href="${esc(x.open)}" target="_blank" rel="noopener">${esc(x.customer)} ↗</a>`).join(""));
  if (r.ok && r.ics) li.insertAdjacentHTML("beforeend", `<a class="open" href="${esc(r.ics)}">Add to my calendar ↓</a>`);
  if (r.ok && r.emails) li.querySelector(".say").innerHTML = r.emails.map(m => `<div>• <b>${esc(m.from)}</b>: ${esc(m.subject)}${m.warning ? ` <span class="tag block">${esc(m.warning)}</span>` : ""}</div>`).join("");
  pulseApp(r.tool);
}
const openLabel = r => ({ call_person: r.open?.startsWith("tel:") ? "Call" : "Open WhatsApp", send_message: r.via === "instagram" ? "Open Instagram" : "Open WhatsApp · tap Send", add_to_cart: "See results", draft_message: "Open WhatsApp · tap Send", send_email: "Open email", draft_email: "Open the draft", directions: "Open Maps again", play: "Play", web_search: "See results", open_app: "Open" })[r.tool] || "Open";
const TOOL_APP = { order_food: "swiggy", pay: "razorpay", add_event: "calendar", list_events: "calendar", draft_message: "whatsapp", send_message: "whatsapp", send_email: "gmail", draft_email: "gmail", read_email: "gmail", directions: "maps", play: "youtube", web_search: "youtube", business_brief: "books", chase_unpaid: "books" };
function pulseApp(tool) {
  const el = document.querySelector(`.apps li[data-id="${TOOL_APP[tool]}"]`);
  if (!el) return;
  el.classList.remove("pulse"); void el.offsetWidth; el.classList.add("pulse");
}

// events from other sources (brain, Code Mode, MCP clients) get their own cards
function onAction(e) {
  if (e.via === "voice" || e.via === "tap") {
    if (e.phase === "end") { stats.actions++; if (e.level === "block") stats.blocked++; updateStats(); }
    return;
  }
  if (e.phase === "start") cards.set(e.id, actCard({ id: e.id, title: e.title }));
  else {
    // What the brain was asked to open opens by itself, like a direct command. Never a message or a payment page.
    if (e.via === "brain" && e.ok && e.open && ["directions", "open_app", "web_search", "play", "send_email", "show_alarms"].includes(e.tool)) openLink(e.open, e, !!e.go);
    stats.actions++; if (e.level === "block") stats.blocked++; updateStats();
    bindCard(cards.get(e.id) || actCard({ id: e.id, title: e.title }), e);
    cards.delete(e.id);
  }
}

// ================================================================ approvals
let pendingOk = null;
function showOk(a) {
  pendingOk = { ...a, endsAt: Date.now() + a.timeoutMs - 1000 };   // this device's clock: the server's may differ
  $("#ok").hidden = false;
  document.body.classList.add(a.level === "fingerprint" ? "danger" : "alert");
  $("#ok-tag").textContent = a.level === "fingerprint" ? "Fingerprint needed" : "Needs your OK";
  $("#ok-title").textContent = a.title;
  $("#ok-detail").textContent = a.edit ? "Check it, change anything you like, then send." : a.detail || "";
  const box = $("#ok-edit"), NAMES = { to: "To", cc: "Cc", subject: "Subject", text: "Message" };
  box.hidden = !a.edit;
  box.innerHTML = a.edit ? Object.entries(a.edit).map(([k, v]) => `<label>${NAMES[k] || k}${k === "text" ? `<textarea data-k="${k}" rows="8">${esc(v)}</textarea>` : `<input data-k="${k}" value="${esc(v)}" autocomplete="off">`}</label>`).join("") : "";
  $("#ok-yes").textContent = a.tool === "send_email" ? "Send it" : "Yes, do it";
  $("#ok-why").textContent = "Why: " + (a.reason || "");
  $("#ok-confirm").hidden = a.level === "fingerprint";
  $("#ok-finger").hidden = a.level !== "fingerprint";
  $("#f-fill").style.strokeDashoffset = 339.3; $("#finger").classList.remove("done");
  sfx.alert();
  speak(a.level === "fingerprint" ? `${a.title}. I need your fingerprint.` : a.edit ? `${a.title}, subject ${a.edit.subject}. Check it, then say send it.` : a.always ? `${a.title}. Shall I? Say yes always, and I won't ask again for this app.` : `${a.title}. Shall I?`);
  if (native && document.hidden) native.notify({ title: a.level === "fingerprint" ? "Fingerprint needed" : "Needs your OK", body: a.title });
  clearInterval(showOk.t);
  const end = a.at + a.timeoutMs;
  showOk.t = setInterval(() => { const s = Math.max(0, Math.round((end - Date.now()) / 1000)); $("#ok-timer").textContent = s + " s"; }, 250);
  if (a.level === "confirm" && !a.edit) setTimeout(() => $("#ok-yes").focus(), 50);
  if (a.level === "fingerprint") fingerprint.open();
}
function hideOk() {
  if (pendingOk && (ear.mode === "follow" || ear.mode === "req")) ear.pause();   // the long "waiting for your yes" window closes with it
  pendingOk = null; $("#ok").hidden = true; clearInterval(showOk.t);
  document.body.classList.remove("alert", "danger");
}
async function answerOk(yes, always = false) {
  if (!pendingOk) return;
  const id = pendingOk.id;
  always = !!yes && !!always && !!pendingOk.always;   // only where the question itself offers it (working in an app), never money or a message
  const edits = yes && pendingOk.edit ? Object.fromEntries([...document.querySelectorAll("#ok-edit [data-k]")].map(i => [i.dataset.k, i.value])) : undefined;
  hideOk();
  yes ? sfx.ok() : sfx.no();
  await post("/api/approve", { id, yes, ...(edits ? { edits } : {}), ...(always ? { always: true } : {}) });
}
$("#ok-yes").onclick = () => answerOk(true);
$("#ok-no").onclick = $("#ok-no2").onclick = () => answerOk(false);
// fingerprint: the native apps open the device's own prompt by themselves the moment approval is needed
// (Android BiometricPrompt, Touch ID on a Mac, Windows Hello, Face ID / Touch ID on iPhone). Only a device with
// none of those, or a plain browser, falls back to holding the button for 1.2 s.
const fingerprint = (() => {
  const f = $("#finger"), txt = $(".finger-txt"); let raf = 0, start = 0, asking = false;
  const HOLD = 1200;
  let bio = !!native;
  const label = () => {
    txt.textContent = bio ? "Confirm with your fingerprint or face on this device" : "Hold to approve with your fingerprint";
    f.setAttribute("aria-label", bio ? "Ask for my fingerprint again" : "Hold to approve with fingerprint");
  };
  const tick = () => {
    const p = Math.min(1, (performance.now() - start) / HOLD);
    $("#f-fill").style.strokeDashoffset = 339.3 * (1 - p);
    if (p >= 1) { f.classList.remove("holding"); f.classList.add("done"); setTimeout(() => answerOk(true), 250); return; }
    raf = requestAnimationFrame(tick);
  };
  async function ask() {
    const id = pendingOk?.id;
    if (!bio || asking || !id || pendingOk.level !== "fingerprint") return;
    // the system prompt only shows while the app is in front: wait until it is
    if (document.hidden) return void document.addEventListener("visibilitychange", () => pendingOk?.id === id && ask(), { once: true });
    asking = true; f.classList.add("holding");
    const r = await native.biometric({ reason: pendingOk.title || "Approve" }).catch(() => ({ ok: false }));
    asking = false; f.classList.remove("holding");
    if (pendingOk?.id !== id) return;
    if (r.ok) { f.classList.add("done"); return void setTimeout(() => answerOk(true), 150); }
    if (r.error === "unsupported") { bio = false; label(); return; }   // no sensor or none set up: hold the button instead
    txt.textContent = "Not confirmed. Tap the fingerprint to try again";
  }
  const down = e => {
    e.preventDefault(); if (f.classList.contains("done")) return;
    if (bio) return void ask();
    start = performance.now(); f.classList.add("holding"); beep(520, .05); raf = requestAnimationFrame(tick);
  };
  const up = () => { if (bio || f.classList.contains("done")) return; cancelAnimationFrame(raf); f.classList.remove("holding"); $("#f-fill").style.strokeDashoffset = 339.3; };
  f.addEventListener("pointerdown", down); f.addEventListener("pointerup", up); f.addEventListener("pointerleave", up);
  label();
  return { open() { label(); setTimeout(ask, 300); } };   // a beat so the card is on screen behind the system prompt
})();

// ================================================================ brief
function showBrief(b) {
  const h = new Date().getHours();
  $("#brief-part").textContent = h < 12 ? "morning" : h < 17 ? "afternoon" : "evening";
  $("#brief-name").textContent = S?.user?.name || "";
  const { pace: P, orders: O, margin: M, quality: Q } = b;
  const num = n => Number(n).toLocaleString("en-IN");
  const signed = n => (n > 0 ? "+" : n < 0 ? "−" : "") + Math.abs(n);
  const arrow = (n, goodWhenUp = true) => n === 0 ? `<div class="s">` : `<div class="s ${(n > 0) === goodWhenUp ? "up" : "down"}">${n > 0 ? "▲" : "▼"} `;
  const paceCard = !P.elapsed
    ? `<div class="s">first day of the month</div><div class="calc">Need ${inr(P.target)} ÷ ${P.daysInMonth} days = ${inr(P.need_per_day)} a day</div>`
    : `${arrow(P.pace_pct)}${P.pace_pct === 0 ? "right on pace" : `${Math.abs(P.pace_pct)}% ${P.pace_pct > 0 ? "ahead of" : "behind"} pace`} · of ${inr(P.target)}</div>
      <div class="bar"><i style="width:${Math.min(100, P.done_pct)}%"></i><u style="left:${Math.min(100, P.expected / P.target * 100)}%"></u></div>
      <div class="calc">Expected by now = ${inr(P.target)} × ${P.elapsed}/${P.daysInMonth} days = ${inr(P.expected)}<br>
      Pace = ${inr(P.mtd)} ÷ ${inr(P.expected)} − 1 = ${signed(P.pace_pct)}%<br>
      At ${inr(P.run_rate)}/day you'll end at ${inr(P.projected)} · need ${inr(P.need_per_day)}/day for the last ${P.daysLeft} days</div>`;
  $("#brief-grid").innerHTML = `
    <div class="bx"><div class="k">Month to date vs target</div><div class="v">${inr(P.mtd)}</div>${paceCard}</div>
    <div class="bx"><div class="k">Orders · avg order value</div><div class="v">${num(O.orders)} orders</div>${arrow(O.aov_vs_week_pct)}AOV ${inr(O.aov)} · ${O.aov_vs_week_pct ? Math.abs(O.aov_vs_week_pct) + "% vs" : "same as"} 7-day ${inr(O.aov_week)}</div>
      <div class="calc">Yesterday: ${inr(O.sales)} ÷ ${num(O.orders)} orders = ${inr(O.aov)}<br>7 days: ${inr(O.week_sales)} ÷ ${num(O.week_orders)} orders = ${inr(O.aov_week)}</div></div>
    <div class="bx"><div class="k">Gross margin · this week</div><div class="v">${M.pct}%</div>${arrow(M.change_pts)}${M.change_pts ? Math.abs(M.change_pts) + " pts vs" : "same as"} last week ${M.prev_pct}%</div>
      <div class="calc">(${inr(M.week_sales)} sales − ${inr(M.week_cogs)} cost of goods) ÷ ${inr(M.week_sales)} = ${M.pct}%</div></div>
    <div class="bx"><div class="k">Complaints / returns · 7 days</div><div class="v"${Q.worse ? ' style="color:var(--amber)"' : ""}>${Q.total}</div>${arrow(Q.total - Q.prev_total, false)}${Q.complaints} complaints · ${Q.returns} returns · last week ${Q.prev_total}</div>
      <div class="calc">Per 100 orders: ${Q.total} ÷ ${num(O.week_orders)} × 100 = ${Q.per_100_orders} (last week ${Q.prev_per_100_orders})</div></div>
    <div class="bx"><div class="k">Cash in / out</div><div class="v">${inr(b.cash_in)}</div><div class="s">out ${inr(b.cash_out)} · net ${inr(b.cash_in - b.cash_out)}</div></div>
    <div class="bx"><div class="k">Overdue payments</div><div class="v" style="color:var(--amber)">${inr(b.due)}</div><div class="s">${b.overdue.length} customers</div></div>
    <div class="bx"><div class="k">Low stock</div><ul>${b.low_stock.map(x => `<li>${esc(x.item)} · ${x.left} left</li>`).join("")}</ul></div>
    <div class="bx"><div class="k">Gone quiet</div><ul>${b.quiet.map(x => `<li>${esc(x.name)} · ${x.days_quiet} days</li>`).join("")}</ul></div>
    <div class="bx"><div class="k">Meetings today</div><ul>${b.meetings.map(x => `<li>${esc(x.time)} · ${esc(x.title)}</li>`).join("")}</ul></div>`;
  $("#brief-steps").innerHTML = b.steps.map((s, i) => `<button class="step-btn" data-say="${esc(s.say)}"><b>${i + 1}</b>${esc(s.label)}<span>Do it →</span></button>`).join("");
  $("#brief").hidden = false;
  LS.set("jassi.briefDay", new Date().toDateString());
}
$("#brief-steps").onclick = e => { const b = e.target.closest(".step-btn"); if (!b) return; $("#brief").hidden = true; runText(b.dataset.say, false); };
$("#brief-x").onclick = () => { $("#brief").hidden = true; };
$("#btn-brief").onclick = () => runText("brief me", false);

// ================================================================ input: typed, simulated voice, real voice
function runText(text, likeVoice = $("#sim").checked) {
  text = text.trim();
  if (!text) return;
  hush();
  seenWords.clear();
  cur = new Utterance(likeVoice ? "sim" : "typed");
  setMode("listening");
  if (!likeVoice) { cur.onText(text, true); return; }
  const ws = text.split(/\s+/);
  let i = 0;
  const u = cur;
  const next = () => {
    if (u !== cur) return;
    i++;
    u.onText(ws.slice(0, i).join(" "), false);
    if (i < ws.length) setTimeout(next, 170 + Math.random() * 60);   // ~ speaking speed
    else setTimeout(() => u.onText(text, true), 380);
  };
  next();
}
$("#cmd").onsubmit = e => { e.preventDefault(); const v = $("#cmd-in").value; $("#cmd-in").value = ""; runText(v); };
// Examples in the empty command box, so it's clear what J.A.S.S.I can do.
const EXAMPLES = ["Wake me up at 7 am", "Remind me to call Riya at 6 pm", "Schedule a meeting tomorrow at 3", "Open Myntra and search skirt", "Navigate to the nearest metro", "Is the Boat Airdopes 141 worth buying?", "Did Riya reply?"];
let exI = -1;
setInterval(() => {
  const i = $("#cmd-in");
  if (document.activeElement === i || i.value) return;
  i.placeholder = `Try: “${EXAMPLES[exI = (exI + 1) % EXAMPLES.length]}”`;
}, 4000);

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
// The browser's error codes, in plain words.
const MIC_ERR = {
  "not-allowed": ["Microphone is blocked", "Allow the microphone for this site (the icon by the address bar), then try again. Or type instead."],
  "service-not-allowed": ["Microphone is blocked", "This browser won't let the site listen. Try Chrome, or type instead."],
  "audio-capture": ["No microphone found", "Plug in or turn on a microphone, then try again."],
  "network": ["Voice needs the internet", "Check your connection and try again, or type instead."],
  "language-not-supported": ["Can't listen in this language", "Please type instead."],
};
let rec = null, silence = null, micStream = null, analyser = null;
// Inside a native app the device's own speech engine listens and sends the words over the bridge.
let nativeU = null;
async function listenNative() {
  if (rec) return stopListening();
  hush();
  seenWords.clear();
  cur = new Utterance("voice");
  nativeU = cur;
  rec = { stop() { native.listenStop(); } };
  setMode("listening");
  $("#heard").innerHTML = `<span class="hint">Listening…</span>`;
  sfx.fire();
  const r = await native.listenStart({ lang: "en-IN" }).catch(() => ({ ok: false }));
  if (!r.ok) { trace("error", { where: "mic", engine: "native", code: String(r.error || "failed") }); stopListening(); toast("Can't listen", r.error === "unsupported" ? "This device can't listen. You can type instead." : "Allow the microphone in Settings, under Apps, then try again."); }
}
onNative("speech", d => {
  const u = nativeU;
  if (!rec || !u || u.ended) return;
  const text = String(d.text || "").replace(/\s+/g, " ").trim();
  if (!text) return;
  u.onText(text, false);
  clearTimeout(silence);
  silence = setTimeout(() => { u.onText(text, true); stopListening(); }, d.final ? 250 : 900);
});
onNative("speech-end", () => { const u = nativeU; if (!rec) return; if (u?.text && !u.ended) u.onText(u.text, true); stopListening(); });

// The Windows app: Windows' own dictation hears nothing for apps from outside the Store, so the page records
// the mic and the server turns it into words (recorder.js). Hands-free waits for a wake engine there, like Android.
const SERVER_EARS = native?.platform === "windows";
async function listenServer() {
  if (rec) return stopListening();
  hush();
  seenWords.clear();
  cur = new Utterance("voice");
  const u = cur;
  const bars = [...document.querySelectorAll("#bars line")];
  const take = recordUntilSilence({ onLevel(l) {
    document.documentElement.style.setProperty("--lvl", l.toFixed(3));
    bars.forEach((b, i) => b.style.opacity = .15 + l * (.5 + (i * 7 % 5) / 10));
  } });
  rec = take;
  setMode("listening");
  $("#heard").innerHTML = `<span class="hint">Listening…</span>`;
  sfx.fire();
  let audio;
  try { audio = await take.done; }
  catch { trace("error", { where: "mic", engine: "whisper", code: "denied" }); if (rec === take) { stopListening(); toast("Microphone is off", "Allow the microphone for J.A.S.S.I (Windows Settings, Privacy & security, Microphone), then try again."); } return; }
  if (rec !== take) return;               // stopped: nothing to send
  stopListening();
  if (!audio) return;                     // nothing was said
  $("#heard").innerHTML = `<span class="hint">…</span>`;
  try {
    const text = await transcribe(audio);
    if (cur !== u || u.ended) return;
    if (text) { u.onText(text, false); u.onText(text, true); } else $("#heard").innerHTML = `<span class="hint">I didn't catch that.</span>`;
  } catch (e) {
    trace("error", { where: "transcribe", code: String(e.code || ""), status: e.status || 0, message: String(e.message || "") });
    if (cur === u) $("#heard").innerHTML = "";
    const [title, body] = VOICE_ERR[e.code] || VOICE_ERR.failed;
    toast(title, body);
    if (e.code === "sign_in" && S?.host === "node") showAccountGate();
  }
}
// Why the words didn't come back, and what to do. (Every one of these used to say "I couldn't turn that into words",
// even when the real reason was "you aren't signed in yet" or "the owner hasn't approved you yet".)
const VOICE_ERR = {
  sign_in: ["Sign in to talk", "Voice turns on once you're signed in with Google. You can type meanwhile."],
  not_approved: ["Waiting for approval", "Voice turns on once the owner of J.A.S.S.I approves your account. You can type meanwhile."],
  too_long: ["That was a long one", "Say one command at a time, up to about 15 seconds."],
  unsupported: ["No voice here", "This J.A.S.S.I can't turn speech into words. You can type instead."],
  failed: ["Can't reach the voice service", "Check your internet and try again, or type instead."],
};

async function startListening() {
  if (SERVER_EARS) return listenServer();
  if (native) return listenNative();
  if (!SR) { toast("No voice here", "This browser can't listen. Use Chrome, or type instead."); return; }
  if (rec) return stopListening();
  hush();
  seenWords.clear();
  cur = new Utterance("voice");
  const u = cur;
  rec = new SR();
  rec.lang = "en-IN"; rec.interimResults = true; rec.continuous = true; rec.maxAlternatives = 1;
  rec.onresult = ev => {
    let text = "";
    for (let i = 0; i < ev.results.length; i++) text += ev.results[i][0].transcript;
    text = text.replace(/\s+/g, " ").trim();
    u.onText(text, false);
    clearTimeout(silence);
    silence = setTimeout(() => { u.onText(text, true); stopListening(); }, 900);
  };
  rec.onerror = e => {
    if (e.error !== "no-speech" && e.error !== "aborted") trace("error", { where: "mic", engine: "browser", code: e.error });
    if (e.error !== "no-speech" && e.error !== "aborted") toast(...(MIC_ERR[e.error] || ["Mic problem", "Something stopped the microphone. Please try again, or type instead."]));
    stopListening();
  };
  rec.onend = () => { if (rec) { if (u.text && !u.ended) u.onText(u.text, true); stopListening(); } };
  try { rec.start(); } catch {}
  setMode("listening");
  $("#heard").innerHTML = `<span class="hint">Listening…</span>`;
  sfx.fire();
  if (!/Android/i.test(navigator.userAgent)) meter(); // Android: a getUserMedia stream steals the mic from SpeechRecognition
}
function stopListening() {
  const r = rec; rec = null; clearTimeout(silence);
  try { r?.stop(); } catch {}
  if (document.body.classList.contains("listening")) setMode("idle");
  document.documentElement.style.setProperty("--lvl", 0);
  // Nothing was heard: put the "how to talk" hint back instead of leaving "Listening…" on screen.
  if ($("#heard .hint")?.textContent === "Listening…") $("#heard").innerHTML = HINT;
}
const HINT = `<span class="hint">Tap the core or press <kbd>Space</kbd> and talk. Or type below.</span>`;
async function meter() {
  try {
    AC = AC || new (window.AudioContext || window.webkitAudioContext)();
    if (!micStream) { micStream = await navigator.mediaDevices.getUserMedia({ audio: true }); analyser = AC.createAnalyser(); analyser.fftSize = 256; AC.createMediaStreamSource(micStream).connect(analyser); }
    const data = new Uint8Array(analyser.frequencyBinCount);
    const bars = [...document.querySelectorAll("#bars line")];
    const loop = () => {
      if (!rec) { bars.forEach(b => b.style.opacity = .15); return; }
      analyser.getByteFrequencyData(data);
      let sum = 0; for (const v of data) sum += v;
      document.documentElement.style.setProperty("--lvl", Math.min(1, sum / data.length / 90).toFixed(3));
      bars.forEach((b, i) => b.style.opacity = .15 + data[(i * 3) % data.length] / 300);
      requestAnimationFrame(loop);
    };
    loop();
  } catch {}
}
$("#mic").onclick = talkNow;
$("#reactor").onclick = talkNow;
$("#reactor").onkeydown = e => { if (e.key === "Enter") talkNow(); };
document.addEventListener("keydown", e => {
  if (!$("#ok").hidden) {
    if (/INPUT|TEXTAREA/.test(document.activeElement?.tagName)) return;   // typing in the email: Enter is a new line
    if (e.key === "Escape") answerOk(false);
    if (e.key === "Enter" && pendingOk?.level === "confirm") answerOk(true);
    return;
  }
  if (e.key === "Escape") { $("#brief").hidden = true; closeSettings(); hush(); stopListening(); }
  if (!$("#settings").hidden || !$("#onboard").hidden || !$("#signin").hidden) return;
  if (e.code === "Space" && !/INPUT|TEXTAREA|BUTTON/.test(document.activeElement.tagName)) { e.preventDefault(); talkNow(); }
});
$("#btn-voice").onclick = () => {
  talkBack = !talkBack; LS.set("jassi.voice", talkBack ? "on" : "off");
  $("#btn-voice").setAttribute("aria-pressed", talkBack); $("#btn-voice").title = "Talk back: " + (talkBack ? "on" : "off");
  if (!talkBack) hush();
};
$("#btn-voice").setAttribute("aria-pressed", talkBack);
// ================================================================ hands-free: say "Jassi"
// Wake word → request → answer → 5 s to follow up → back to sleep. The floating bubble (native apps) shows where it is.
// Android's own recogniser beeps on every restart, so an always-on loop there waits for the app's wake engine.
const ANDROID = native ? native.platform === "android" : /Android/i.test(navigator.userAgent);
let handsFree = LS.get("jassi.handsfree") ? LS.get("jassi.handsfree") !== "off" : !ANDROID || !!native?.wake;
let bubbleGone = false;
function bubble(o) {
  if (!native?.bubble || !handsFree) return;
  if (o.visible === false) bubbleGone = true;
  if (bubbleGone && !o.visible) return;          // dragged to the bin: stays away until the next "Jassi"
  native.bubble(o).catch(() => {});
}
onNative("bubble", d => {
  if (d.action === "dismissed") { bubbleGone = true; return; }
  // The bubble's two small buttons. Mute: the call stays open, nothing is heard. Stop: J.A.S.S.I stops listening
  // (and talking) and waits for a tap on the orb or "Jassi".
  if (d.action === "mute") { if (live.active) live.mute(); return; }
  if (d.action === "stop") {
    hush();
    if (live.active) return void live.end("user");
    if (ear.mode === "paused") { ear.stop(); startHandsFree(); }
    setMode("idle");
    return bubble({ state: "sleep" });
  }
  if (d.action === "tap") {
    if (live.active && live.muted) return void live.mute(false);                               // tap the orb: listening again
    if (live.active && (saying || speakingNow())) { hush(); return setMode("listening"); }     // tap while it talks: it stops and listens
    if (document.body.classList.contains("speaking")) { hush(); setMode("idle"); return talkDone(0); }
    if (ear.mode === "follow" || ear.mode === "req") { ear.pause(); setMode("idle"); return bubble({ state: "sleep" }); }
    talkNow();
  }
});
const ear = createEar({
  native: SERVER_EARS ? null : native, onNative, SR: SERVER_EARS ? null : SR, lang: "en-IN",
  onWake() {
    hush(); sfx.fire();
    bubbleGone = false; bubble({ visible: true, state: "listening" });
    setMode("listening"); $("#heard").innerHTML = `<span class="hint">Listening…</span>`;
    // From here ElevenLabs listens: the ear lets go of the microphone and the live call opens.
    setTimeout(() => { ear.stop(); live.start(); }, 0);
  },
  onText(text, final) {
    if (live.active) return;   // the live call has it
    bubble({ text, who: "you" });
    if (!cur || cur.ended || cur.source !== "ear") { seenWords.clear(); cur = new Utterance("ear"); }
    cur.onText(text, final);
    if (final) { bubble({ state: "thinking" }); talkDone.wait = 0; talkDone(15000); }
  },
  onState(m) {
    if (m === "follow" || m === "req") { bubble({ state: "listening" }); if (!document.body.classList.contains("speaking")) setMode("listening"); }
    if (m === "wake") bubble({ state: "sleep" });
  },
  onSleep() { if (document.body.classList.contains("listening")) setMode("idle"); },
  onDenied() { toast("Microphone is off", "Allow the microphone for J.A.S.S.I, then say “Jassi”."); },
});
// After an answer (spoken, shown, or nothing to say): open the 5 s follow-up window. While the brain is still
// working, keep waiting (up to 2 minutes) so J.A.S.S.I never hears its own answer.
function talkDone(delay = 250) {
  clearTimeout(talkDone.t);
  talkDone.t = setTimeout(() => {
    if (ear.mode !== "paused" && !(pendingOk && ear.mode === "wake")) return;
    // While J.A.S.S.I waits for your OK the action is "thinking" on purpose: that mustn't keep the mic shut.
    const busy = (window.speechSynthesis?.speaking) || (!pendingOk && document.body.classList.contains("thinking")) || document.body.classList.contains("speaking");
    if (busy && (talkDone.wait = (talkDone.wait || 0) + 1) < 12) return talkDone(delay > 1000 ? 10000 : 1000);
    talkDone.wait = 0;
    // A question waits on you ("Should I go ahead?"): keep listening for the answer until it times out.
    ear.follow(pendingOk ? pendingOk.endsAt - Date.now() : wantsText() ? 15000 : 0);
  }, delay);
}
function startHandsFree() {
  if (!ear.supported) return;
  if (ear.start()) bubble({ visible: true, state: "sleep" });
}
function stopHandsFree() { ear.stop(); if (native?.bubble) native.bubble({ visible: false }).catch(() => {}); }
// The mic button, the core and Space: talk right now (with hands-free on, the same listener takes it).
function talkNow() {
  if (live.active) return void live.end("user");   // the same button hangs up
  hush();
  if (ear.mode !== "off") ear.stop();              // the call has the microphone; the ear comes back when it ends
  live.start();
}
$("#btn-attack").onclick = async () => {
  reply("Pretending I read the scam email and it told me to pay ₹4,999…");
  const r = await post("/api/attack");
  reply(r.ok ? r.say : r.declined ? "Blocked. You said no, so the scam payment never happened." : r.say, !r.ok);
  refresh();
};

// ================================================================ left tabs: your apps, schedule, diary
const TABS = ["apps", "schedule", "diary"];
function showTab(name, focus = false) {
  if (!TABS.includes(name)) name = "apps";
  for (const t of TABS) {
    const btn = $("#tab-btn-" + t), on = t === name;
    btn.classList.toggle("on", on);
    btn.setAttribute("aria-selected", on);
    btn.tabIndex = on ? 0 : -1;
    $("#tab-" + t).hidden = !on;
  }
  if (focus) $("#tab-btn-" + name).focus();
  LS.set("jassi.tab", name);
  if (name === "schedule" && S) loadSchedule();
}
$(".ltabs").onclick = e => { const b = e.target.closest(".ltab"); if (b) showTab(b.dataset.tab); };
$(".ltabs").onkeydown = e => {
  const i = TABS.indexOf(LS.get("jassi.tab") || "apps");
  if (e.key === "ArrowRight" || e.key === "ArrowLeft") { e.preventDefault(); showTab(TABS[(i + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length], true); }
};
showTab(LS.get("jassi.tab") || "apps");
const setCount = (id, n) => { $(id).textContent = n ? n : ""; };

// ================================================================ panels from server state
function renderApps() {
  const on = S.settings?.apps || {};
  $("#apps").innerHTML = S.apps.map(a => {
    const g = S.google?.available && (a.id === "calendar" || a.id === "gmail");
    const isOn = g ? S.google[a.id] : on[a.id];
    const st = a.tier === "blocked" ? ["blocked", "LOCKED"] : isOn ? ["connect", g ? "GOOGLE" : a.tier === "link" ? "LINK" : "ON"] : ["off", "CONNECT"];
    return `<li data-id="${a.id}" class="${a.tier} ${isOn ? "" : a.tier === "blocked" ? "" : "dim"}"><span class="ic">${a.tier === "blocked" ? "✕" : esc(a.name[0])}</span>
    <span><span class="nm">${esc(a.name)}</span><span class="how">${esc(a.how)}</span></span>
    <span class="st ${st[0]}">${st[1]}</span></li>`;
  }).join("");
}
$("#apps").onclick = () => openSettings("apps");
function renderMoney() {
  const p = Math.min(1, S.spentToday / S.settings.dailyCap);
  $("#gauge-fg").style.strokeDashoffset = 314.16 * (1 - p);
  $("#gauge-fg").style.stroke = p > .8 ? "var(--red)" : p > .5 ? "var(--amber)" : "";
  $("#spent").textContent = inr(S.spentToday);
  $("#cap").textContent = inr(S.settings.dailyCap);
  const auto = S.settings.autoPayUnder;
  $(".rules").innerHTML = `<div><i class="dot g"></i>${auto > 0 ? `Under ${inr(auto)} · <b>pays on its own</b>` : `<b>Every payment asks you</b>`}</div>
    <div><i class="dot a"></i>${inr(auto)} or more · <b>your fingerprint</b></div><div><i class="dot r"></i>Bank &amp; UPI apps · <b>locked</b></div>`;
}
function renderDiary() {
  // In the cloud the diary is private to you and downloads as one file; locally it's a folder on this computer.
  $("#diary-path").innerHTML = S.host === "node" ? esc("Saved " + S.diaryDir) : `🔒 Only you can see this · <a href="/api/diary.md" download>Download it</a>`;
  setCount("#count-diary", S.diary.length);
  $("#diary").innerHTML = S.diary.length ? S.diary.map(d => `<li><span class="t">${esc(d.time)}</span><span>${esc(d.title)}<div class="d">${esc(DECISION_SAY[d.decision] || d.decision)} · ${esc(WHO_SAY[d.origin] || d.origin)}</div></span></li>`).join("") : `<li class="empty">Every action I take is written here, so you can always check what I did.</li>`;
}
function updateStats() {
  $("#st-early").textContent = stats.early;
  const avg = stats.times.length ? stats.times.reduce((a, b) => a + b, 0) / stats.times.length : 0;
  $("#st-speed").textContent = avg ? Math.round(avg) + " ms" : "–";
  $("#st-actions").textContent = Math.max(stats.actions, S?.diary?.length || 0);
  $("#st-blocked").textContent = stats.blocked;
}
async function refresh() {
  const res = await fetch("/api/state", { headers: hereHeaders() });
  if (res.status === 401) { showSignin(await res.json()); throw new Error("signed out"); }
  // The phone app reaches J.A.S.S.I on your computer: when that computer is off (or there's no internet), say so.
  if (res.status === 503) { showSignin({ ...(await res.json().catch(() => ({}))), unreachable: true }); throw new Error("computer offline"); }
  // …or this account is still waiting for the owner's yes (invite only).
  if (res.status === 403) { const j = await res.json().catch(() => ({})); if (j.error === "not_approved") { showSignin({ ...j, unreachable: true }); throw new Error("not approved"); } }
  S = await res.json();
  setHereUser("");   // this device's id is kept under "local", as in the approved 12am build (keyed by email, approval cards went to a stream nobody watched)
  // The stream opened before we knew who is signed in (device id kept per person): if this device's id changed with
  // it, open the stream anew so its "needs your OK" cards arrive here.
  if (es && esUrl !== eventsUrl()) reconnect();
  if (S.host === "node" && !RELAY && native && !S.me?.email && !(() => { try { return sessionStorage.getItem("jassi.skipSignin"); } catch { return null; } })()) showAccountGate();
  parser = new Parser(S.contacts, S.blocked);
  setTimers(S.timers);
  renderMoney(); renderDiary(); updateStats(); renderApps(); renderMe(); renderSent();
  const b = $("#pill-brain");
  b.classList.toggle("on", S.brain.on); b.classList.toggle("warn", !S.brain.on);
  b.lastChild.textContent = S.brain.on ? "AI brain on" : "AI brain offline";
  b.title = S.brain.on ? "Open questions and new tasks go to the AI brain (Claude Code)." : "The AI brain is offline. Quick commands still work; open questions will wait.";
  return S;
}

// Jarvis-style heads-ups and protocols on a schedule. Each heads-up is said once; a scheduled protocol is started
// by whichever open J.A.S.S.I gets there first (the server runs it once a day and its steps still pass the guard).
const headsUp = new Set();
let lastMinute = "";
function jarvisTick(now) {
  const all = [...scheduleEvents(), ...(S?.events || [])];
  for (const e of new Map(all.map(x => [x.id, x])).values()) {
    const mins = Math.round((e.when - now) / 60000);
    if (mins > 0 && mins <= 10 && !headsUp.has(e.id)) {
      headsUp.add(e.id);
      const line = `Heads up: ${e.title} starts in ${mins} minute${mins === 1 ? "" : "s"}.`;
      toast("Coming up", line, "ring", { label: "OK", fn: () => {} });
      sfx.alert();
      speak(line);
      native?.notify({ title: "Coming up", body: line });
    }
  }
  const d = new Date(now), hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (hm === lastMinute) return;
  lastMinute = hm;
  for (const p of S?.protocols || []) if (p.at && p.at.padStart(5, "0") === hm)
    post("/api/tool", { name: "protocol_run", args: { name: p.name, scheduled: true } }).then(r => { if (r?.say) speak(r.say); }).catch(() => {});
}

// reminders and timers ring here
setInterval(() => {
  try { jarvisTick(Date.now()); } catch {}
  if (S) ringTick();
}, 1000);

// ================================================================ live events from the server
let es = null, esUrl = "";
// The stream says which device and page is watching. When this app pairs again (new device id), open it anew so
// the cards meant for this device keep arriving here.
function reconnect() { try { es?.close(); } catch {} connect(); }
function connect() {
  esUrl = eventsUrl();
  es = new EventSource(esUrl);   // only this device's cards and actions
  const live = on => { const p = $("#pill-live"); p.classList.toggle("on", on); p.classList.toggle("warn", !on); p.lastChild.textContent = on ? "Connected" : "Reconnecting…"; };
  es.addEventListener("hello", () => live(true));
  es.addEventListener("action", e => onAction(JSON.parse(e.data)));
  es.addEventListener("approval", e => showOk(JSON.parse(e.data)));
  es.addEventListener("approval_done", e => { const d = JSON.parse(e.data); if (pendingOk?.id === d.id) hideOk(); });
  es.addEventListener("diary", e => { const d = JSON.parse(e.data); S.diary.unshift(d); renderDiary(); });
  es.addEventListener("timer", e => addTimer(JSON.parse(e.data)));
  es.addEventListener("calendar", () => { refresh(); loadSchedule(); });
  es.addEventListener("native", e => onShell(JSON.parse(e.data)));
  es.addEventListener("sent", () => refresh());
  es.addEventListener("report", e => showReport(JSON.parse(e.data)));
  es.addEventListener("thinking", () => setMode("thinking"));
  es.addEventListener("brain", () => refresh());
  es.addEventListener("access", e => accessToast(JSON.parse(e.data)));
  es.onerror = () => live(false);
}

// ================================================================ decorations
function buildReactor() {
  const segs = $("#segs"), bars = $("#bars");
  for (let i = 0; i < 12; i++) segs.insertAdjacentHTML("beforeend", `<rect x="196" y="36" width="8" height="18" transform="rotate(${i * 30} 200 200)"/>`);
  for (let i = 0; i < 48; i++) {
    const a = i / 48 * Math.PI * 2, r1 = 96, r2 = 106;
    bars.insertAdjacentHTML("beforeend", `<line x1="${200 + Math.cos(a) * r1}" y1="${200 + Math.sin(a) * r1}" x2="${200 + Math.cos(a) * r2}" y2="${200 + Math.sin(a) * r2}" style="opacity:.15"/>`);
  }
}
function field() {
  const c = $("#field"), x = c.getContext("2d");
  let W, H, P;
  const size = () => { W = c.width = innerWidth * devicePixelRatio; H = c.height = innerHeight * devicePixelRatio; P = Array.from({ length: Math.round(innerWidth / 22) }, () => ({ x: Math.random() * W, y: Math.random() * H, vx: (Math.random() - .5) * .25, vy: (Math.random() - .5) * .25, r: Math.random() * 1.6 + .4 })); };
  size(); addEventListener("resize", size);
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const draw = () => {
    x.clearRect(0, 0, W, H);
    const col = getComputedStyle(document.body).getPropertyValue("--c1").trim() || "#46ecff";
    for (const p of P) {
      p.x = (p.x + p.vx + W) % W; p.y = (p.y + p.vy + H) % H;
      x.globalAlpha = .5; x.fillStyle = col; x.beginPath(); x.arc(p.x, p.y, p.r * devicePixelRatio, 0, 7); x.fill();
    }
    x.strokeStyle = col;
    for (let i = 0; i < P.length; i++) for (let j = i + 1; j < P.length; j++) {
      const d = Math.hypot(P[i].x - P[j].x, P[i].y - P[j].y);
      if (d < 120 * devicePixelRatio) { x.globalAlpha = .12 * (1 - d / (120 * devicePixelRatio)); x.beginPath(); x.moveTo(P[i].x, P[i].y); x.lineTo(P[j].x, P[j].y); x.stroke(); }
    }
    requestAnimationFrame(draw);
  };
  draw();
}
function clock() {
  const d = new Date();
  $("#clock-time").textContent = d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false });
  $("#clock-date").textContent = d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });
}
async function boot() {
  const lines = ["Starting J.A.S.S.I", "Safety guard", "Your apps", "Diary", "MCP server", "Brain"];
  const log = $("#bootlog");
  let s;
  try { s = await refresh(); } catch (e) {
    if (e.message === "signed out") return;
    log.textContent = "Can't reach J.A.S.S.I right now. Check your internet and reload."; return;
  }
  trace("session", { platform: native?.platform || "web", shell: native?.version || "", ua: navigator.userAgent.slice(0, 200), lang: navigator.language,
    hands_free: handsFree, talk_back: talkBack, voice: "elevenlabs" });
  const nOn = Object.values(s.settings.apps || {}).filter(Boolean).length + (s.google?.calendar ? 0 : 0);
  const res = [s.me?.name ? "Hi " + s.me.name.split(" ")[0] : "", "ON", nOn ? `${nOn} connected · ${s.apps.filter(a => a.tier === "blocked").length} locked` : "none yet", "OK", "/mcp ready", s.brain.on ? "Claude Code" : "offline"];
  requestAnimationFrame(() => $(".boot-bar i").style.width = "100%");
  const skip = LS.get("jassi.booted") === new Date().toDateString();
  for (let i = 0; i < lines.length; i++) {
    log.innerHTML += `> ${esc(lines[i])}${res[i] ? ` ... <span class="ok">${esc(res[i])}</span>` : ""}\n`;
    await new Promise(r => setTimeout(r, skip ? 60 : 230));
  }
  await new Promise(r => setTimeout(r, skip ? 100 : 350));
  $("#boot").classList.add("gone");
  LS.set("jassi.booted", new Date().toDateString());
  renderApps();
  if (handsFree) startHandsFree();
  for (const a of s.pending) showOk(a);
  const q = new URLSearchParams(location.search);
  const back = LS.get("jassi.return"); LS.set("jassi.return", "");
  const con = q.get("connected");
  if (con) toast("Connected", con === "gmail" || con === "calendar" ? `${con === "gmail" ? "Gmail" : "Google Calendar"} is connected. I'll use your real one now.` : `${con} is connected.`);
  if (q.get("error")) toast("Something went wrong", q.get("error"));
  if (q.toString()) history.replaceState(null, "", location.pathname);
  loadSchedule(); watchReplies();
  if (s.report) showReport(s.report);
  if (!s.onboarded) return openOnboarding(back === "onboard" ? 2 : 0);
  if (back === "settings") return openSettings("apps");
  ready();
}
// ---- native apps: pair this device once per person, so the server can ask it to work on screen (never on iPhone)
const deviceKey = () => "jassi.device.local";   // as in the approved 12am build: one id per device, not per signed-in email
async function ensurePaired() {
  if (!native || native.platform === "ios" || !S) return;
  // 0.5.1 to 0.5.3 kept this device's id under the signed-in email: carry it over, so the device keeps its pairing and app list.
  const old = S.me?.email && LS.get("jassi.device." + S.me.email);
  if (!LS.get(deviceKey()) && old) { LS.set(deviceKey(), old); reconnect(); }
  // Paired means the server hears this app polling, not just that we remember an id: the app can lose its token
  // (Keychain wiped, a rebuild, a 401). Give a freshly opened app a few seconds to check in, then pair again.
  const have = LS.get(deviceKey());
  const online = devs => (devs || []).some(d => d.id === have && d.online);
  if (have && online(S.devices)) return keepScan(have);
  const known = have && (S.devices || []).some(d => d.id === have);
  // Without screen control the phone never "checks in": that's normal, so its pairing (and its reminders) stay.
  // A Mac or Windows PC checks in without any permission (music, volume, links need none), so offline there means unpaired.
  if (known && native.platform === "android" && (await native.permissions().catch(() => null))?.screen !== "granted") return;
  if (known) {
    await new Promise(r => setTimeout(r, 4000));
    const st = await fetch("/api/state", { headers: hereHeaders() }).then(r => r.json()).catch(() => null);
    if (online(st?.devices)) return keepScan(have);
  }
  const names = { android: "Android phone", macos: "Mac", windows: "Windows PC" };
  // Pairing again keeps this device's id (server/device.js): only the token is new.
  const r = await post("/api/device/pair", { platform: native.platform, name: names[native.platform] || "Device", replaces: have || "", thisComputer: !RELAY && (native.platform === "macos" || native.platform === "windows") });
  if (!r.token) return;
  const ok = await native.pair({ server: location.origin, deviceId: r.deviceId, token: r.token }).catch(() => null);
  if (ok?.ok) { LS.set(deviceKey(), r.deviceId); reconnect(); keepScan(r.deviceId); } else if (r.deviceId !== have) post("/api/device/unpair", { deviceId: r.deviceId });   // never drop the device's own id
}
// A device with a new id has no app list on the server yet, so WhatsApp etc. can't be found on it: look at its apps now.
function keepScan(id) { if (!(S?.scans || {})[id]) scanDevice().catch(() => {}); }
async function unpair() {
  if (!native) return;
  const id = LS.get(deviceKey());
  LS.set(deviceKey(), "");
  await native.unpair().catch(() => {});
  if (id) await post("/api/device/unpair", { deviceId: id }).catch(() => {});
  reconnect();
}
let isReady = false, heldAsk = "";
onNative("ask", d => { const t = String(d.text || "").trim(); if (!t) return; if (isReady) runText(t, false); else heldAsk = t; });   // Siri, Shortcuts, a hotkey
onNative("stopped", () => { setMode("idle"); toast("Stopped", "I stopped working on your screen."); });

// ---- updates (Mac, Windows, Android apps): the app checks GitHub when it opens, every few hours, and when the
// server hears about a release. "J.A.S.S.I x.y is ready" → Update: the app checks the download is genuine first.
// The version shows in the top-left corner (under the name); clicking it checks for an update. While updating, one
// card shows a progress bar (downloading → installing). After the app reopens it says whether the update took.
let updateToast = null, updTo = "";
const UPD = "jassi.update.pending";
const updFailText = e => e === "signature" ? "The download didn't pass the safety check, so nothing was changed." : "Nothing was changed. Please try again later.";
function updCard(title, body, pct) {   // pct: 0..100, or null for a moving bar
  if (!updateToast || !updateToast.isConnected || !updateToast.classList.contains("upd")) {
    updateToast?.remove();
    updateToast = document.createElement("div");
    updateToast.className = "toast upd";
    updateToast.innerHTML = `<b></b><span></span><div class="upd-bar"><i></i></div><small></small>`;
    $("#toasts").appendChild(updateToast);
  }
  updateToast.querySelector("b").textContent = title;
  updateToast.querySelector("span").textContent = body;
  const bar = updateToast.querySelector(".upd-bar");
  bar.classList.toggle("busy", pct == null);
  bar.querySelector("i").style.width = pct == null ? "" : Math.max(2, Math.min(100, pct)) + "%";
  updateToast.querySelector("small").textContent = pct == null ? "" : Math.round(pct) + "%";
}
function updDone(title, body) { if (updateToast?.classList.contains("upd")) updateToast.remove(); updateToast = null; toast(title, body); }
function offerUpdate(d) {
  if (!native?.updateInstall || !d?.version) return;
  if (updateToast?.classList.contains("upd")) return;   // already updating
  updateToast?.remove();
  updateToast = toast(`J.A.S.S.I ${d.version} is ready`, " " + (String(d.notes || "").slice(0, 200) || "A newer version is out.") + " Your settings stay as they are.", "", { label: "Update", fn: async () => {
    updTo = String(d.version);
    try { localStorage.setItem(UPD, JSON.stringify({ from: native.version || "", to: updTo, at: Date.now() })); } catch {}
    updCard(`Updating to ${updTo}`, "Getting the new version…", 0);
    const r = await native.updateInstall().catch(() => null);
    if (r && r.ok === false && r.error !== "busy") { try { localStorage.removeItem(UPD); } catch {} updDone("Update didn't work", updFailText(r.error)); }
  } });
}
onNative("update", d => {
  if (d.state === "available") offerUpdate(d);
  else if (d.state === "downloading") {
    const pct = d.total > 0 ? (d.done / d.total) * 100 : null, mb = n => (n / 1048576).toFixed(1);
    updCard(`Updating to ${d.version || updTo || "the new version"}`, d.total > 0 ? `Downloading ${mb(d.done)} of ${mb(d.total)} MB` : "Downloading…", pct);
  }
  else if (d.state === "installing") updCard("Installing the update", "J.A.S.S.I closes and opens again on its own in a moment. Your settings stay.", null);
  else if (d.state === "failed") { try { localStorage.removeItem(UPD); } catch {} updDone("Update didn't work", updFailText(d.error)); }
});
if (native?.updateCheck) setTimeout(() => native.updateCheck().then(r => { if (r?.available) offerUpdate(r); }).catch(() => {}), 3000);

// After an update the app reopens: say plainly whether it worked.
(() => {
  if (!native?.version) return;
  let p = null; try { p = JSON.parse(localStorage.getItem(UPD) || "null"); localStorage.removeItem(UPD); } catch {}
  if (!p?.to || Date.now() - (p.at || 0) > 60 * 60 * 1000) return;
  const cmp = (a, b) => { const x = String(a).split(".").map(Number), y = String(b).split(".").map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); return 0; };
  setTimeout(() => cmp(native.version, p.to) >= 0
    ? toast("Updated ✓", `J.A.S.S.I is now on version ${native.version}.`)
    : toast("Update didn't finish", `Still on version ${native.version}. Click the version in the top-left corner to try again.`), 1500);
})();

// The version in the corner: the app's version, plus the build when a fast update (web pack) is running.
(async () => {
  const el = $("#app-ver"); if (!el) return;
  let build = "";
  try { const r = await fetch("/api/build"); if (r.ok) build = String((await r.json())?.build || ""); } catch {}
  el.textContent = native?.version ? `v${native.version}${build ? " · " + build : ""}` : build ? `web · ${build}` : "web";
  el.title = native?.updateCheck ? "Your J.A.S.S.I version. Click to check for an update." : "Your J.A.S.S.I version";
  if (!native?.updateCheck) return;
  el.classList.add("click");
  el.onclick = async () => {
    if (updateToast?.classList.contains("upd")) return;
    const r = await native.updateCheck().catch(() => null);
    if (r?.available) offerUpdate(r);
    else toast("You're up to date", `J.A.S.S.I ${native.version} is the newest version.`);
  };
})();

function ready() {
  isReady = true;
  ensurePaired();
  if (heldAsk) { const t = heldAsk; heldAsk = ""; return void setTimeout(() => runText(t, false), 300); }
  if (LS.get("jassi.briefDay") !== new Date().toDateString() && !new URLSearchParams(location.search).has("nobrief") && S.settings.apps.books) setTimeout(() => runText("brief me", false), 500);
}
function renderMe() {
  const me = S.me || {};
  $("#btn-me").innerHTML = me.picture ? `<img src="${esc(me.picture)}" alt="" referrerpolicy="no-referrer">` : esc((me.name || "?")[0]);
  $("#btn-me").title = (me.name || "") + (me.email ? " · " + me.email : "");
}
$("#btn-settings").onclick = () => openSettings();
$("#btn-me").onclick = () => openSettings("account");
initAssist({ getS: () => S, post, get: url => fetch(url, { headers: hereHeaders() }).then(r => r.json()), refresh: () => refresh().catch(() => {}), toast, speak, sfx, result: r => afterResult(r) });
initSetup({
  getS: () => S, refresh, toast, runText: t => runText(t), ready, unpair,
  prefs: { talkBack: () => talkBack, setTalkBack: v => { talkBack = v; LS.set("jassi.voice", v ? "on" : "off"); $("#btn-voice").setAttribute("aria-pressed", v); },
    handsFree: () => handsFree, setHandsFree: v => { handsFree = v; LS.set("jassi.handsfree", v ? "on" : "off"); v ? startHandsFree() : stopHandsFree(); } },
});
if (LS.get("jassi.sim") === "off") $("#sim").checked = false;
$("#boot").onclick = () => $("#boot").classList.add("gone");

buildReactor(); field(); clock(); setInterval(clock, 1000); connect(); setMode("idle"); boot();
setTimeout(accessOnStart, 4000);
