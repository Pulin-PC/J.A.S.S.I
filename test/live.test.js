// The live call (public/live.js): J.A.S.S.I never hears itself, the mic shuts the moment you finish a sentence,
// 5 s of silence closes the call, and mute. A pretend Scribe, speaker and speech connection stand in for ElevenLabs.
import { test } from "node:test";
import assert from "node:assert/strict";

const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (ok, ms = 3000) => { const t = Date.now(); while (!ok()) { if (Date.now() - t > ms) throw new Error("timed out"); await sleep(10); } };

// ---- pretend Scribe: records mute()/unmute(), and the test plays words into it
const scribes = [];
const Scribe = {
  connect() {
    const c = { subs: {}, micOff: false, closed: false,
      on(ev, fn) { (c.subs[ev] ||= []).push(fn); },
      emit(ev, m) { for (const f of c.subs[ev] || []) f(m); },
      mute() { c.micOff = true; }, unmute() { c.micOff = false; },
      close() { c.closed = true; },
      partial(text) { c.emit("partial_transcript", { text }); },
      final(text) { c.emit("committed_transcript", { text }); } };
    scribes.push(c);
    setTimeout(() => c.emit("session_started"), 5);
    return c;
  },
};
const RealtimeEvents = { SESSION_STARTED: "session_started", PARTIAL_TRANSCRIPT: "partial_transcript", COMMITTED_TRANSCRIPT: "committed_transcript",
  CLOSE: "close", ERROR: "error", AUTH_ERROR: "auth_error", QUOTA_EXCEEDED: "quota_exceeded", UNACCEPTED_TERMS: "unaccepted_terms",
  RATE_LIMITED: "rate_limited", RESOURCE_EXHAUSTED: "resource_exhausted", SESSION_TIME_LIMIT_EXCEEDED: "session_time_limit_exceeded" };

// ---- pretend speaker: sound "plays" in real time
const t0 = Date.now();
class FakeAudio {
  state = "running"; destination = {};
  get currentTime() { return (Date.now() - t0) / 1000; }
  resume() { return Promise.resolve(); }
  createBuffer(_c, n, rate) { return { duration: n / rate, getChannelData: () => new Float32Array(n) }; }
  createBufferSource() {
    const ac = this, s = { buffer: null, onended: null, connect() {}, stop() { clearTimeout(s.t); },
      start(at) { s.t = setTimeout(() => s.onended?.(), Math.max(0, (at - ac.currentTime + s.buffer.duration) * 1000)); } };
    return s;
  }
}
// ---- pretend speech connection: every reply is SPEECH_MS of sound, in two pieces
const SPEECH_MS = 500;
const piece = ms => Buffer.alloc(Math.round(24000 * ms / 1000) * 2).toString("base64");
class FakeSocket {
  readyState = 0;
  constructor() { setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 5); }
  send(raw) {
    const m = JSON.parse(raw);
    if (m.text !== "") return;   // the last message of a reply: now the sound comes back
    setTimeout(() => this.onmessage?.({ data: JSON.stringify({ audio: piece(SPEECH_MS / 2) }) }), 20);
    setTimeout(() => this.onmessage?.({ data: JSON.stringify({ audio: piece(SPEECH_MS / 2), isFinal: true }) }), 40);
  }
  close() { this.readyState = 3; }
}
globalThis.window = { ElevenLabsClient: { Scribe, RealtimeEvents, CommitStrategy: { VAD: "vad" } }, AudioContext: FakeAudio };
globalThis.location = { href: "http://localhost/" };
globalThis.WebSocket = FakeSocket;

const { createLive, QUIET_MS, TAIL_MS } = await import("../public/live.js");

async function call(more = {}) {
  const log = { partials: [], finals: [], modes: [], ends: [] };
  const app = { thinking: false, pendingOk: false };
  const live = createLive({
    post: async url => url.endsWith("/listen") ? { ok: true, token: "t" } : { ok: true, token: "t", voice: "v" },
    busy: () => app.thinking || app.pendingOk, hold: () => app.thinking && !app.pendingOk,
    onPartial: t => log.partials.push(t), onFinal: t => { log.finals.push(t); more.onFinal?.(t, live, app); },
    onMode: m => log.modes.push(m), onEnd: why => log.ends.push(why), ...more.hooks,
  });
  assert.equal(await live.start(), true);
  return { live, log, app, mic: scribes[scribes.length - 1] };
}
const say = (live, text) => new Promise(done => { const got = { words: [] }; live.say(text, { onStart: () => (got.started = Date.now()), onWords: n => got.words.push(n), onEnd: how => done({ ...got, how, ended: Date.now() }) }); });

test("J.A.S.S.I never hears itself: the mic is shut while it talks and for a tail after, and words from then are dropped", async () => {
  const { live, log, mic } = await call();
  assert.equal(mic.micOff, false);
  const talking = say(live, "I've set an alarm for seven tomorrow morning.");
  await until(() => mic.micOff);
  assert.equal(live.mode, "busy");
  mic.partial("I've set an alarm");              // its own voice, coming back through the mic
  mic.final("I've set an alarm for seven.");
  const r = await talking;
  assert.equal(r.how, "done");
  assert.equal(mic.micOff, true, "still shut right after the last sound");
  mic.final("tomorrow morning");                 // the room's echo of the last words
  await until(() => !mic.micOff);
  assert.ok(Date.now() - r.ended >= TAIL_MS - 120, "opened only after the tail");
  assert.deepEqual([log.partials, log.finals], [[], []], "nothing of its own voice reached J.A.S.S.I");
  mic.partial("what time is it"); mic.final("What time is it?");
  assert.deepEqual(log.finals, ["What time is it?"]);
  live.end();
});

test("the moment you finish a sentence the mic shuts; it opens again when J.A.S.S.I has answered", async () => {
  const { live, log, app, mic } = await call({ onFinal: (_t, _l, app) => { app.thinking = true; } });
  mic.partial("wake me up"); mic.final("Wake me up at seven.");
  assert.equal(mic.micOff, true, "shut in the same instant as the end of the sentence");
  assert.equal(log.modes.at(-1), "busy");
  mic.final("Extra words while it works.");
  await sleep(TAIL_MS + 200);
  assert.equal(mic.micOff, true, "stays shut while J.A.S.S.I is working");
  app.thinking = false;
  const r = await say(live, "Alarm set for seven.");
  assert.equal(mic.micOff, true);
  await until(() => !mic.micOff);
  assert.ok(Date.now() - r.ended >= TAIL_MS - 120);
  assert.equal(log.modes.at(-1), "listening");
  assert.deepEqual(log.finals, ["Wake me up at seven."]);
  live.end();
});

test("mid-sentence the mic stays open, and a reply waits for the end of your sentence", async () => {
  const { live, log, app, mic } = await call();
  mic.partial("open youtube and");
  app.thinking = true;                            // a clear command fired early and is running
  let started = 0;
  live.say("Opening YouTube.", { onStart: () => (started = Date.now()), onEnd() {} });
  await sleep(250);
  assert.equal(mic.micOff, false, "you keep the floor");
  assert.equal(started, 0, "J.A.S.S.I doesn't talk over you");
  assert.equal(live.speaking, true);
  mic.partial("open youtube and search for lo-fi music");
  app.thinking = false;
  mic.final("Open YouTube and search for lo-fi music.");
  assert.equal(mic.micOff, true);
  await until(() => started > 0);
  assert.deepEqual(log.partials, ["open youtube and", "open youtube and search for lo-fi music"]);
  live.end();
});

test("waiting for your yes, the mic is open even though the action is still 'working'", async () => {
  const { live, log, app, mic } = await call();
  mic.final("Send hi to Aditi on WhatsApp.");
  app.thinking = true; app.pendingOk = true;
  await say(live, "Send a WhatsApp message to Aditi. Shall I?");
  await until(() => !mic.micOff);
  mic.final("Yes.");
  assert.deepEqual(log.finals, ["Send hi to Aditi on WhatsApp.", "Yes."]);
  live.end();
});

test("a short answer that repeats J.A.S.S.I's words is yours; a longer run of its own last words is not", async () => {
  const { live, log, mic } = await call();
  await say(live, "Should I send it on WhatsApp, or by SMS?");
  await until(() => !mic.micOff);
  mic.final("it on WhatsApp, or by SMS?");        // a slow, far speaker still playing the end of the question
  mic.final("WhatsApp.");
  assert.deepEqual(log.finals, ["WhatsApp."]);
  live.end();
});

test("mute: the call stays open and nothing is heard; unmute listens again", async () => {
  const { live, log, mic } = await call();
  assert.equal(live.mute(), true);
  assert.deepEqual([mic.micOff, live.mode, log.modes.at(-1)], [true, "muted", "muted"]);
  mic.partial("private chat"); mic.final("A private chat with someone else.");
  assert.equal(live.mute(), false);
  assert.deepEqual([mic.micOff, live.mode, live.active], [false, "listening", true]);
  mic.final("Jassi, what's next?");
  assert.deepEqual(log.finals, ["Jassi, what's next?"]);
  live.end();
  assert.deepEqual([live.active, live.muted, log.ends], [false, false, ["user"]]);
});

test("5 s with nobody talking closes the call; not while J.A.S.S.I is busy, muted, or you are mid-sentence", async () => {
  const quiet = await call(), busy = await call(), muted = await call();
  busy.app.pendingOk = true;
  muted.live.mute(true);
  const began = Date.now();
  await sleep(QUIET_MS - 800);
  assert.equal(quiet.live.active, true, "not before 5 s");
  await until(() => !quiet.live.active, 2000);
  assert.ok(Date.now() - began >= QUIET_MS - 150 && Date.now() - began < QUIET_MS + 700);
  assert.deepEqual(quiet.log.ends, ["quiet"]);
  assert.equal(quiet.mic.closed, true, "speech-to-text is really closed");
  assert.deepEqual([busy.live.active, muted.live.active], [true, true]);
  busy.live.end(); muted.live.end();
});

test("the live caption: how much of the reply has been spoken so far, up to all of it", async () => {
  const { live } = await call();
  const text = "This month you've sold rupees 48,200 of your target.";
  const r = await say(live, text);
  assert.ok(r.words.length >= 2, "told several times while talking");
  assert.deepEqual(r.words, [...r.words].sort((a, b) => a - b));
  assert.equal(r.words.at(-1), text.length);
  live.end();
});

// ---------------------------------------------------------------- talking over J.A.S.S.I: say "Jassi"
// The rule above all: J.A.S.S.I never stops because of its own voice. The wake word is the one way to cut in.
const { STEADY_MS } = await import("../public/live.js");
async function cutCall() {
  const cuts = [], st = { talking: false, cutIn: true };
  let c = null;
  c = await call({ hooks: { talking: () => st.talking, cutIn: () => st.cutIn, onCutIn: (how, text) => { cuts.push([how, text]); st.talking = false; c.live.stopSaying(); } } });
  c.app = st;
  c.talk = text => { c.live.say(text, {}); st.talking = true; };
  c.cuts = cuts;
  return c;
}

test("talking over: 'Jassi' stops J.A.S.S.I at once, and what you say after it is your request", async () => {
  const c = await cutCall(), { mic, log, cuts, live } = c;
  c.talk("I found the Bella Vita gift set on Nykaa for you, at about five hundred rupees.");
  await sleep(150);
  assert.equal(mic.micOff, false, "the mic stays open while it talks");
  mic.partial("the bella vita gift set");
  assert.equal(cuts.length, 0);
  mic.partial("the bella vita gift set jassi");
  assert.deepEqual(cuts.map(x => x[0]), ["wake"], "the first time the wake word is heard, it stops");
  mic.partial("the bella vita gift set jassi send it");
  mic.partial("the bella vita gift set jassi send it to riya");
  mic.final("the bella vita gift set jassi send it to riya");
  assert.deepEqual(log.partials, ["send it", "send it to riya"], "only what follows 'Jassi' is yours");
  assert.deepEqual(log.finals, ["send it to riya"]);
  live.end();
});

test("talking over: just 'Jassi' stops it and it listens; anything else said over it never stops it", async () => {
  const c = await cutCall(), { mic, log, cuts, live } = c;
  c.talk("Here are the top three perfumes. Say stop if you want me to stop.");
  await sleep(100);
  for (const t of ["no wait", "stop", "stop it stop it", "hold on", "play the other song", "here are the top three perfumes say stop"]) { mic.partial(t); await sleep(20); }
  mic.final("here are the top three perfumes say stop");
  assert.equal(cuts.length, 0, "only the wake word cuts in, nothing else, not even stop");
  assert.deepEqual([log.partials, log.finals], [[], []], "and nothing heard under its voice is passed on");
  mic.partial("jassi");
  assert.equal(cuts.length, 1);
  mic.final("jassi");
  assert.deepEqual(log.finals, [], "the wake word alone is not a request");
  await sleep(TAIL_MS + 100);
  mic.partial("what time is it"); mic.final("what time is it");
  assert.deepEqual(log.finals, ["what time is it"], "the next thing you say is heard as usual");
  live.end();
});

test("talking over: its own reply never cuts itself: it never says its name, a reply with a wake-like word can't be cut, and near-sounds must hold", async () => {
  const c = await cutCall(), { mic, cuts, live, app } = c;
  // a contact called Jessie in the reply: its own voice saying "Jessie" must not stop it
  c.talk("I sent Jessie the link on WhatsApp.");
  await sleep(50);
  mic.partial("i sent jessie the link"); mic.final("i sent jessie the link on whatsapp");
  assert.equal(cuts.length, 0, "a reply holding a wake-like word can't be cut by voice");
  app.talking = false; await sleep(TAIL_MS + 150);
  // "just see" can run together into the wake word: it has to hold steady before it counts
  c.talk("Just see the link I sent.");
  await sleep(50);
  mic.partial("jassi the link");
  assert.equal(cuts.length, 0, "seen once in a reply with near-sounds: not yet");
  mic.partial("jassi the link i"); await sleep(10);
  assert.equal(cuts.length, 0, "a flicker is not steady");
  await sleep(STEADY_MS + 30);
  mic.partial("jassi the link i sent");
  assert.equal(cuts.length, 1, "held steady: it is you");
  live.end();
});

test("talking over: switched off, the mic is simply shut while J.A.S.S.I talks, as before", async () => {
  const c = await cutCall(), { mic, cuts, live, app } = c;
  app.cutIn = false;
  c.talk("Here is your schedule for today.");
  await sleep(150);
  assert.equal(mic.micOff, true);
  mic.partial("jassi");
  assert.equal(cuts.length, 0);
  live.end();
});
