// J.A.S.S.I's voice: one live ElevenLabs call (ElevenLabs Agents). The mic button, Space, the bubble and "Jassi"
// open it; ElevenLabs hears you, knows when you've finished, speaks, and stops when you cut in. The call closes
// after 30 s of quiet, so quiet minutes aren't paid for.
//
// The voice model decides one thing: chat, or work. Work goes through its one tool (jassi_do), and what runs is the
// words YOU said (never the model's wording), down the routes the typed box uses: a reflex step, Code Mode, or the
// brain. So the guard sees exactly what it sees for typed commands, and text the model read can't become a command.
// Works the same in the Mac and Windows windows, the Android app (through the phone link, public/relay.js) and a browser.
import { Parser } from "./reflex.js";
import { pickCommand, STILL_WORKING_MS, QUIET_MS } from "./voice-agent-core.js";

const SDK_URL = "vendor/elevenlabs/client.js";
const WORKLETS = { rawAudioProcessor: "vendor/elevenlabs/worklets/rawAudioProcessor.js", audioConcatProcessor: "vendor/elevenlabs/worklets/audioConcatProcessor.js" };
const abs = p => new URL(p, location.href).href;

// The ElevenLabs code (1 MB) loads the first time you talk, not with the page.
let sdk = null;
function loadSdk() {
  if (window.ElevenLabsClient?.Conversation) return Promise.resolve(window.ElevenLabsClient);
  return (sdk ||= new Promise((ok, fail) => {
    const s = document.createElement("script");
    s.src = SDK_URL; s.onload = () => window.ElevenLabsClient?.Conversation ? ok(window.ElevenLabsClient) : fail(new Error("sdk"));
    s.onerror = () => { sdk = null; fail(new Error("sdk")); };
    document.head.appendChild(s);
  }));
}

/**
 * hooks: post(url, body) · state() -> server snapshot · openLink(url, r) · onUser(text) -> true if the page used it
 * (a spoken yes/no for a card) · onAgent(text) · onMode("connecting"|"listening"|"speaking"|"thinking") ·
 * onEnd(why) · onError(title, body) · name() -> the user's first name
 */
export function createLive(hooks) {
  setTimeout(() => loadSdk().catch(() => {}), 2500);   // ready before the first tap: no 1 MB download while you wait
  let conv = null, connecting = false, closing = "";
  let heard = { text: "", used: true, made: false };   // what you said since the last task; `made` = a line this page sent itself
  let askText = null;                                    // "Message Aditi" with no words: your next sentence is the message
  let working = 0, lastActive = 0, okWaiter = null, quiet = null, mode = "idle";
  const setMode = m => { mode = m; hooks.onMode?.(m); };
  const parser = () => { const S = hooks.state?.(); return S ? new Parser(S.contacts || [], S.blocked || []) : new Parser(); };

  async function askBrain(text) { const r = await hooks.post("/api/ask", { text }); if (r.report) hooks.onReport?.(r.report); return r.say || "Done."; }
  async function runCommand(text) {
    const plan = pickCommand(parser(), text, { askText, now: Date.now() });
    askText = null;
    const brainOn = !!hooks.state?.()?.brain?.on;
    if (plan.kind === "say") return plan.say;
    if (plan.kind === "ask_text") { askText = { to: plan.to, at: Date.now() }; return `Ask: "What should I say to ${plan.to}?" Their next sentence is the message.`; }
    if (plan.kind === "brain") return askBrain(plan.text);
    if (plan.kind === "run") {
      const r = await hooks.post("/api/run", { steps: plan.steps });
      for (const x of r.results || []) if (x.open) hooks.openLink?.(x.open, x);
      const gap = (r.results || []).find(x => !x.ok && x.level === "need");
      if (gap && brainOn) return askBrain(`${text}\n[J.A.S.S.I couldn't do "${gap.title || "one step"}" directly: ${gap.say} Work out what was meant and do it.]`);
      return r.say || "Done.";
    }
    const r = await hooks.post("/api/step", { step: plan.step, early: false });
    if (!r.ok && r.level === "need" && brainOn) return askBrain(`${text}\n[J.A.S.S.I couldn't do "${plan.step.clause}" directly: ${r.say} Work out what was meant and do it.]`);
    if (r.ok && r.open) hooks.openLink?.(r.open, r);
    if (r.ok && r.report) hooks.onReport?.(r.report);
    return r.say || (r.ok ? "Done." : "That didn't work.");
  }

  // The voice model's one tool. It answers within a few seconds whatever happens: a task that takes longer, or one
  // waiting for your yes on a "Needs your OK" card, reports "still working" now and its real result when it lands.
  // A clear command (one the reflex parser understands, never one that needs the brain) starts as soon as your words
  // arrive, like the typed box does; the tool call picks up the same run. Anything else waits for the model.
  let early = null;   // { text, taken, done }
  let typed = null;   // the last line typed into the call, which the call echoes back as a user message
  function startEarly() {
    const text = heard.text.trim();
    if (!text || heard.used) return;
    const plan = pickCommand(parser(), text, { askText, now: Date.now() });
    if (plan.kind !== "step" && plan.kind !== "run") return;
    const e = early = { text, taken: false, settled: false, done: runCommand(text).catch(() => "Something went wrong on this device while doing that.") };
    working++; setMode("thinking");
    // Finished before the model asked for it: it stays here (never run twice) for the tool call to pick up, and ends
    // its own "working" so the screen doesn't stay on "Working" if the model just talks instead.
    e.done.then(() => { e.settled = true; if (!e.taken) { working--; if (conv && !working && mode === "thinking") setMode("listening"); hooks.refresh?.(); } });
  }
  async function jassiDo() {
    if (heard.made || heard.used || !heard.text.trim()) return "There is no new request from the user. Do not do anything; just answer them.";
    const text = heard.text.trim();
    heard.used = true;
    const pre = early?.text === text ? early : null;
    if (pre) { pre.taken = true; if (pre.settled) working++; } else working++;   // finish() below ends it once
    early = null;
    lastActive = Date.now();
    setMode("thinking");
    const done = pre ? pre.done : runCommand(text).catch(() => "Something went wrong on this device while doing that.");
    const finish = () => { working--; lastActive = Date.now(); if (conv && !working && mode === "thinking") setMode("listening"); hooks.refresh?.(); };
    const first = await Promise.race([
      done.then(say => ({ say })),
      new Promise(r => setTimeout(() => r({ wait: "This is taking a little longer. Tell the user you are still on it, in a few words. You will be told the result when it is ready." }), STILL_WORKING_MS)),
      new Promise(r => { okWaiter = a => r({ wait: a.level === "fingerprint" ? `This needs the user's fingerprint: "${a.title}". Tell them to approve it on the screen.` : `A "Needs your OK" card is on the screen: "${a.title}". Ask the user to say yes or no, or tap the card. Do not say it is done.` }); }),
    ]);
    okWaiter = null;
    if (first.say !== undefined) { finish(); return first.say; }
    done.then(say => {
      finish();
      if (!conv) return;
      // The result arrives after the tool already answered: hand it to the model, then nudge it to say so.
      conv.sendContextualUpdate(`Result of the user's earlier request ("${text}"): ${say}`);
      heard = { text: "", used: true, made: true };
      conv.sendUserMessage("(The task has finished. Tell me the result in one short sentence.)");
    });
    return first.wait;
  }

  function onMessage(m) {
    const who = m.role || (m.source === "ai" ? "agent" : "user");
    lastActive = Date.now();
    if (who !== "user") return void hooks.onAgent?.(m.message);
    if (typed && m.message.trim() === typed.text && Date.now() - typed.at < 15000) { typed = null; return; }   // the call echoing what you typed
    if (heard.made) { heard = { text: "", used: true, made: false }; return; }   // this page's own nudge, never a request
    if (hooks.onUser?.(m.message)) { heard = { text: "", used: true, made: false }; return; }   // a spoken yes/no for a card
    const fresh = heard.used;   // a new request (not more words added to one the model hasn't acted on yet)
    heard = { text: fresh ? m.message : heard.text + " " + m.message, used: false, made: false };
    if (fresh) startEarly();
  }

  async function start({ say = "" } = {}) {
    if (conv || connecting) return;
    connecting = true; setMode("connecting");
    try {
      const [SDK, pass] = await Promise.all([loadSdk(), hooks.post("/api/voice-agent/pass", {}).catch(() => ({ ok: false, say: "Your computer's J.A.S.S.I didn't answer." }))]);
      if (!pass.ok) throw Object.assign(new Error(pass.error || "failed"), { say: pass.say, code: pass.error });
      heard = { text: "", used: true, made: false }; askText = null; working = 0; early = null;
      conv = await SDK.Conversation.startSession({
        conversationToken: pass.token, connectionType: "webrtc", stripAudioTags: true,
        workletPaths: { rawAudioProcessor: abs(WORKLETS.rawAudioProcessor), audioConcatProcessor: abs(WORKLETS.audioConcatProcessor) },
        dynamicVariables: { user_name: hooks.name?.() || "there" },
        clientTools: { jassi_do: jassiDo },
        onMessage,
        onModeChange: ({ mode: m }) => { lastActive = Date.now(); if (!working) setMode(m === "speaking" ? "speaking" : "listening"); },
        onVadScore: ({ vadScore }) => { hooks.onLevel?.(vadScore); if (vadScore > 0.5) lastActive = Date.now(); },
        onDisconnect: d => ended(d?.reason === "error" ? "dropped" : d?.reason === "agent" ? "agent" : "user"),
        onError: msg => hooks.onDebug?.(String(msg)),
      });
    } catch (e) {
      connecting = false; conv = null; setMode("idle");
      const why = e.code === "sign_in" ? ["Sign in to talk", e.say] : e.code === "not_approved" ? ["Waiting for approval", e.say] : e.code === "limit" ? ["Voice is resting", e.say]
        : /Permission|NotAllowed/i.test(String(e?.name || e?.message)) ? ["Microphone is off", "Allow the microphone for J.A.S.S.I, then try again."]
        : ["Can't start voice", e.say || "Check your internet and try again, or type instead."];
      hooks.onError?.(...why, e.code);
      hooks.onEnd?.("failed");
      return false;
    }
    connecting = false; lastActive = Date.now();
    setMode("listening");
    clearInterval(quiet);
    quiet = setInterval(() => { if (conv && !working && !okWaiter && mode !== "speaking" && Date.now() - lastActive > QUIET_MS) end("quiet"); }, 1000);
    if (say) { heard = { text: say, used: false, made: false }; conv.sendUserMessage(say); }
    return true;
  }
  async function end(why = "user") {
    if (!conv) return;
    closing = why;
    try { await conv.endSession(); } catch { ended(why); }
  }
  function ended(why) {
    if (!conv && !connecting) return;
    conv = null; connecting = false; working = 0; okWaiter = null; early = null; clearInterval(quiet);
    setMode("idle");
    hooks.onEnd?.(closing || why);
    closing = "";
  }

  return {
    start, end,
    get active() { return !!conv || connecting; },
    // Something typed while a call is open: the call takes it, so the voice answers it.
    type(text) { if (!conv) return false; text = String(text).trim(); typed = { text, at: Date.now() }; heard = { text, used: false, made: false }; lastActive = Date.now(); conv.sendUserMessage(text); startEarly(); return true; },
    // A "Needs your OK" card reached this page: a task waiting on it tells the voice to ask.
    okShown(a) { lastActive = Date.now(); okWaiter?.(a); },
    // The card was answered by tap or voice: keep the call open while the task finishes.
    touch() { lastActive = Date.now(); },
  };
}
