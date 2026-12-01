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

// ---------------------------------------------------------------- talking over J.A.S.S.I (cutting in by voice)
// The rule above all: J.A.S.S.I never stops because of its own voice.
const { STEADY_MS, CLEAN_MS } = await import("../public/live.js");
async function cutCall() {
  const cuts = [], st = { talking: false, cutIn: true };
  let c = null;
  c = await call({ hooks: { talking: () => st.talking, cutIn: () => st.cutIn, onCutIn: (how, text) => { cuts.push([how, text]); st.talking = false; c.live.stopSaying(); } } });
  const app = c.app = st;
  // J.A.S.S.I says `text` and keeps talking until the test says it stopped
  c.talk = text => { c.live.say(text, {}); app.talking = true; };
  c.twice = async text => { c.mic.partial(text); await sleep(STEADY_MS + 60); c.mic.partial(text); await sleep(20); };
  c.cuts = cuts;
  return c;
}

test("talking over: a call starts strict, so only a clear stop phrase cuts in, and nothing heard under J.A.S.S.I's voice is passed on", async () => {
  const c = await cutCall(), { mic, log, cuts, live } = c;
  c.talk("I found the Bella Vita gift set on Nykaa for you.");
  await sleep(150);
  assert.equal(mic.micOff, false, "the mic stays open while it talks");
  assert.equal(log.modes.at(-1) !== "listening", true, "but the call still shows as busy, not listening");
  await c.twice("no wait play the other song");
  assert.equal(cuts.length, 0, "plain speech does not cut in until the call has proved its voice can't be heard");
  await c.twice("the bella vita gift set jassi stop");
  assert.deepEqual(cuts.map(x => x[0]), ["stop"]);
  mic.final("the bella vita gift set jassi stop");
  await sleep(30);
  assert.deepEqual([log.partials, log.finals], [[], []], "the stop line itself is never a request");
  await sleep(TAIL_MS + 150);
  mic.partial("play the other song"); mic.final("play the other song");
  assert.deepEqual(log.finals, ["play the other song"], "what you say next is heard as usual");
  live.end();
});

test("talking over: J.A.S.S.I's own voice coming back never stops it, however it is misheard", async () => {
  const c = await cutCall(), { mic, log, cuts, live, app } = c;
  c.talk("It costs rupees 549 at https://nykaa.com/bella-vita. Say stop if you want me to stop the search.");
  await sleep(100);
  for (const echo of ["it costs rupees", "it costs rupees 549 at", "five hundred forty nine https colon slash slash", "nykaa dot com slash bella vita", "say stop if you want me to stop", "stop stop the search", "stop it stop it"]) await c.twice(echo);
  assert.equal(cuts.length, 0, "its own words, a price and a link read out, and its own 'stop' never cut in");
  app.talking = false;                      // the reply ends
  await sleep(150);
  mic.final("say stop if you want me to stop the search");
  await sleep(TAIL_MS + 200);
  assert.deepEqual([log.partials, log.finals], [[], []], "and the line that ran under its voice is dropped whole");
  mic.partial("yes"); mic.final("yes");
  assert.deepEqual(log.finals, ["yes"]);
  live.end();
});

test("talking over: once its voice is proved not to reach the mic, your own words cut in and become your request", async () => {
  const c = await cutCall(), { mic, log, cuts, live, app } = c;
  c.talk("I sent Aditi the Engage perfume link on WhatsApp, and the price was about rupees 196.");
  await sleep(CLEAN_MS + 400);              // it talks, and the mic hears nothing at all
  mic.partial("five hundred forty"); await sleep(STEADY_MS + 60); mic.partial("five hundred forty nine");
  assert.equal(cuts.length, 0, "sounds that could be a price are still nobody's");
  mic.partial("no i want"); await sleep(STEADY_MS + 60);
  assert.equal(cuts.length, 0, "heard once: not yet");
  mic.partial("no i want the other one");
  await sleep(20);
  assert.deepEqual(cuts.map(x => x[0]), ["talk"]);
  assert.deepEqual(log.partials, ["no i want the other one"], "your sentence starts a normal turn");
  mic.final("no i want the other one from amazon");
  assert.deepEqual(log.finals, ["no i want the other one from amazon"]);
  // The next reply: this time its own words come back (the headphones came off). Strict again, for the rest of the call.
  await sleep(TAIL_MS + 100);
  c.talk("Okay, here is the Amazon listing for the other perfume.");
  await sleep(100);
  await c.twice("here is the amazon listing");
  await c.twice("hey listen change that");
  assert.equal(cuts.length, 1, "after its own voice was heard once, plain speech no longer cuts in");
  await c.twice("listing for the hold on");
  assert.deepEqual(cuts.map(x => x[0]), ["talk", "stop"]);
  live.end();
});

test("talking over: switched off, the mic is simply shut while J.A.S.S.I talks, as before", async () => {
  const c = await cutCall(), { mic, cuts, live, app } = c;
  app.cutIn = false;
  c.talk("Here is your schedule for today.");
  await sleep(150);
  assert.equal(mic.micOff, true);
  await c.twice("jassi stop");
  assert.equal(cuts.length, 0);
  live.end();
});
