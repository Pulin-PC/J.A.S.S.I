// J.A.S.S.I as a live voice agent (prototype). A page of its own: nothing in the dashboard (app.js, ear.js) is touched.
// ElevenLabs runs the call: it hears you, knows when you have finished, speaks, and stops when you cut in.
// Its model decides ONE thing only: chat, or work. Work goes through the single tool below, and what runs is the
// words YOU said (never the model's wording), down the same paths the dashboard uses: reflex steps, Code Mode, the
// brain. So the guard sees exactly what it sees today, and something the model read cannot turn into a command.
import { Parser } from "./reflex.js";
import { hereHeaders, eventsUrl } from "./here.js";
import { pickCommand, STILL_WORKING_MS, QUIET_MS } from "./voice-agent-core.js";

const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const post = (url, body) => fetch(url, { method: "POST", headers: { "content-type": "application/json", ...hereHeaders() }, body: JSON.stringify(body || {}) }).then(r => r.json());
const SDK = window.ElevenLabsClient;

let S = null, parser = new Parser();
let conv = null, startedAt = 0, mode = "idle";
let heard = { text: "", used: true, made: false };   // what you said since the last task; `made` = a line this page sent itself
let askText = null;                                    // "Message Aditi" with no words: your next sentence is the message
let working = 0, lastActive = 0, lastVoice = 0, turn = null;
const stats = { chat: [], work: [], cuts: 0 };

// ---------------------------------------------------------------- the screen
function row(kind, who, text, ms) {
  const el = document.createElement("div");
  el.className = "row " + kind;
  el.innerHTML = `<span class="who">${esc(who)}</span>${ms ? `<span class="ms">${esc(ms)}</span>` : ""}${esc(text)}`;
  $("#log").append(el);
  $("#log").scrollTop = $("#log").scrollHeight;
  return el;
}
const LABEL = { idle: "Ready", connecting: "Connecting…", listening: "Listening", speaking: "Speaking", working: "Working on it…" };
function setMode(m) {
  mode = m;
  document.body.className = m;
  $("#mode").textContent = LABEL[m] || m;
  $("#talk").textContent = conv || m === "connecting" ? "End" : "Talk";
}
const avg = a => (a.length ? (a.reduce((x, y) => x + y, 0) / a.length / 1000).toFixed(2) + " s" : "–");
function showStats() {
  $("#s-reply").textContent = avg(stats.chat);
  $("#s-work").textContent = avg(stats.work);
  $("#s-cuts").textContent = stats.cuts;
}
setInterval(() => {
  if (!conv) return;
  const s = Math.round((Date.now() - startedAt) / 1000);
  $("#s-time").textContent = Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
  // Nobody has said anything for a while and nothing is running: hang up, so quiet minutes are not paid for.
  if (!working && !pendingOk && mode !== "speaking" && Date.now() - lastActive > QUIET_MS) end("Closed after 30 s of quiet.");
}, 1000);

// ---------------------------------------------------------------- doing what you asked (the same routes as the dashboard)
function openLink(url) { try { window.open(new URL(url, location.href).href, "_blank", "noopener"); } catch {} }
async function askBrain(text) {
  const r = await post("/api/ask", { text });
  return r.say || "Done.";
}
async function runCommand(text) {
  // Right after "What should I say to Aditi?", what you say next is the message itself.
  const plan = pickCommand(parser, text, { askText, now: Date.now() });
  askText = null;
  if (plan.kind === "say") return plan.say;
  if (plan.kind === "ask_text") { askText = { to: plan.to, at: Date.now() }; return `Ask: "What should I say to ${plan.to}?" Their next sentence is the message.`; }
  if (plan.kind === "brain") return askBrain(plan.text);
  if (plan.kind === "run") {
    const r = await post("/api/run", { steps: plan.steps });
    for (const x of r.results || []) if (x.open) openLink(x.open);
    const gap = (r.results || []).find(x => !x.ok && x.level === "need");
    if (gap && S?.brain?.on) return askBrain(`${text}\n[J.A.S.S.I couldn't do "${gap.title || "one step"}" directly: ${gap.say} Work out what was meant and do it.]`);
    return r.say || "Done.";
  }
  const r = await post("/api/step", { step: plan.step, early: false });
  if (!r.ok && r.level === "need" && S?.brain?.on) return askBrain(`${text}\n[J.A.S.S.I couldn't do "${plan.step.clause}" directly: ${r.say} Work out what was meant and do it.]`);
  if (r.ok && r.open) openLink(r.open);
  return r.say || (r.ok ? "Done." : "That didn't work.");
}

// The one tool the voice model has. It answers within a few seconds whatever happens: a task that takes longer, or
// one waiting for your tap on a "Needs your OK" card, reports "still working" now and its real result when it lands.
async function jassiDo(params) {
  if (heard.made || heard.used || !heard.text.trim()) { row("work", "task", "(skipped: no new request from you)"); return "There is no new request from the user. Do not do anything; just answer them."; }
  const text = heard.text.trim();
  heard.used = true;
  working++; lastActive = Date.now();
  if (turn) turn.work = true;
  setMode("working");
  const line = row("work", "task", text);
  const t0 = performance.now();
  const done = runCommand(text).catch(() => "Something went wrong on this computer while doing that.");
  const finish = say => { line.insertAdjacentHTML("afterbegin", `<span class="ms">${((performance.now() - t0) / 1000).toFixed(1)} s</span>`); row("work", "result", say); working--; lastActive = Date.now(); if (conv && !working && mode === "working") setMode("listening"); };
  let late = false;
  const first = await Promise.race([
    done.then(say => ({ say })),
    new Promise(r => setTimeout(() => r({ wait: "This is taking a little longer. Tell the user you are still on it, in a few words. You will be told the result when it is ready." }), STILL_WORKING_MS)),
    new Promise(r => { onOkShown = a => r({ wait: a.level === "fingerprint" ? `This needs the user's fingerprint, which this test page cannot take: "${a.title}". Tell them, and that it will be cancelled.` : `A card is on the screen: "${a.title}". Ask the user to tap Yes or No on it. Do not say it is done.` }); }),
  ]);
  onOkShown = null;
  if (first.say !== undefined) { finish(first.say); return first.say; }
  late = true;
  done.then(say => {
    finish(say);
    if (!conv || !late) return;
    // The result arrives after the tool already answered: hand it to the model, then nudge it to say so.
    conv.sendContextualUpdate(`Result of the user's earlier request ("${text}"): ${say}`);
    heard = { text: "", used: true, made: true };
    conv.sendUserMessage("(The task has finished. Tell me the result in one short sentence.)");
  });
  return first.wait;
}

// ---------------------------------------------------------------- "Needs your OK" cards for work started on this page
let pendingOk = null, onOkShown = null, okTick = 0;
function showOk(a) {
  pendingOk = a;
  $("#ok").hidden = false;
  $("#ok-tag").textContent = a.level === "fingerprint" ? "Fingerprint needed" : "Needs your OK";
  $("#ok-title").textContent = a.title || "";
  $("#ok-detail").textContent = a.level === "fingerprint" ? "This test page can't take a fingerprint. Use the J.A.S.S.I app for this one." : a.edit ? "Check it, change anything you like, then send." : a.detail || "";
  $("#ok-why").textContent = a.reason ? "Why: " + a.reason : "";
  const NAMES = { to: "To", cc: "Cc", subject: "Subject", text: "Message" };
  $("#ok-edit").hidden = !a.edit;
  $("#ok-edit").innerHTML = a.edit ? Object.entries(a.edit).map(([k, v]) => `<label>${NAMES[k] || esc(k)}${k === "text" ? `<textarea data-k="${esc(k)}" rows="6">${esc(v)}</textarea>` : `<input type="text" data-k="${esc(k)}" value="${esc(v)}" autocomplete="off">`}</label>`).join("") : "";
  $("#ok-yes").hidden = a.level === "fingerprint";
  $("#ok-no").textContent = a.level === "fingerprint" ? "Cancel it" : "No";
  clearInterval(okTick);
  const endsAt = Date.now() + (a.timeoutMs || 60000);
  okTick = setInterval(() => { $("#ok-timer").textContent = Math.max(0, Math.round((endsAt - Date.now()) / 1000)) + " s"; }, 250);
  onOkShown?.(a);
}
function hideOk() { pendingOk = null; $("#ok").hidden = true; clearInterval(okTick); lastActive = Date.now(); }
async function answerOk(yes) {
  if (!pendingOk) return;
  const id = pendingOk.id;
  const edits = yes && pendingOk.edit ? Object.fromEntries([...document.querySelectorAll("#ok-edit [data-k]")].map(i => [i.dataset.k, i.value])) : undefined;
  hideOk();
  row("you", "you", yes ? "(tapped Yes)" : "(tapped No)");
  await post("/api/approve", { id, yes, ...(edits ? { edits } : {}) });
}
$("#ok-yes").onclick = () => answerOk(true);
$("#ok-no").onclick = () => answerOk(false);
function listen() {
  const es = new EventSource(eventsUrl());
  es.addEventListener("approval", e => showOk(JSON.parse(e.data)));
  es.addEventListener("approval_done", e => { if (pendingOk?.id === JSON.parse(e.data).id) hideOk(); });
}

// ---------------------------------------------------------------- the call
function onMessage(m) {
  const who = m.role || (m.source === "ai" ? "agent" : "user");
  lastActive = Date.now();
  if (who === "user") {
    if (heard.made) { heard.made = false; heard.used = true; heard.text = ""; return; }   // this page's own nudge, never a request
    heard = { text: heard.used ? m.message : heard.text + " " + m.message, used: false, made: false };
    turn = { at: performance.now(), voiceEnd: lastVoice, work: false, timed: false };
    row("you", "you", m.message);
  } else row("jassi", "jassi", m.message);
}
function onModeChange({ mode: m }) {
  lastActive = Date.now();
  if (m === "speaking" && turn && !turn.timed) {
    turn.timed = true;
    // From the moment your voice stopped (or, typed, from when the words arrived) to the first sound of the reply.
    const from = turn.voiceEnd && turn.at - turn.voiceEnd < 4000 ? turn.voiceEnd : turn.at;
    (turn.work ? stats.work : stats.chat).push(performance.now() - from);
    showStats();
  }
  if (!working) setMode(m === "speaking" ? "speaking" : "listening");
}
async function start() {
  if (conv || mode === "connecting") return;
  if (!SDK?.Conversation) return row("err", "error", "The ElevenLabs code didn't load on this page.");
  const textOnly = $("#textonly").checked;
  setMode("connecting");
  let pass;
  try { pass = await post("/api/voice-agent/pass", { textOnly }); } catch { pass = { ok: false, say: "This computer's J.A.S.S.I server didn't answer." }; }
  if (!pass.ok) { setMode("idle"); return row("err", "error", pass.say || "Couldn't start the call."); }
  heard = { text: "", used: true, made: false }; turn = null; askText = null;
  try {
    conv = await SDK.Conversation.startSession({
      ...(textOnly ? { signedUrl: pass.signedUrl, connectionType: "websocket", textOnly: true } : { conversationToken: pass.token, connectionType: "webrtc" }),
      workletPaths: { rawAudioProcessor: "/vendor/elevenlabs/worklets/rawAudioProcessor.js", audioConcatProcessor: "/vendor/elevenlabs/worklets/audioConcatProcessor.js" },
      dynamicVariables: { user_name: S?.me?.name || "there" },
      clientTools: { jassi_do: jassiDo },
      onConnect: ({ conversationId }) => { row("work", "call", "Connected · " + conversationId); },
      onDisconnect: d => closed(d?.reason === "error" ? "Call dropped: " + (d.message || "error") : d?.reason === "agent" ? "J.A.S.S.I ended the call." : ""),
      onError: (msg) => row("err", "error", String(msg)),
      onMessage, onModeChange,
      onVadScore: ({ vadScore }) => { document.body.style.setProperty("--level", Math.min(1, vadScore).toFixed(2)); if (vadScore > 0.5) { lastVoice = performance.now(); lastActive = Date.now(); } },
      onInterruption: () => { stats.cuts++; showStats(); },
      onPing: p => { if (p?.ping_ms != null) $("#s-ping").textContent = Math.round(p.ping_ms) + " ms"; },
      onUnhandledClientToolCall: t => row("err", "error", "The agent asked for a tool this page doesn't have: " + t?.tool_name),
    });
  } catch (e) { conv = null; setMode("idle"); return row("err", "error", "Couldn't connect: " + (e?.message || e)); }
  startedAt = lastActive = Date.now();
  setMode("listening");
}
let closing = "";
async function end(why = "") {
  if (!conv) return;
  closing = why;
  try { await conv.endSession(); } catch {}
}
async function closed(why) {
  if (!conv) return;
  const id = (() => { try { return conv.getId(); } catch { return ""; } })();
  conv = null; working = 0;
  setMode("idle");
  row("work", "call", (closing || why || "Call ended.") + " " + $("#s-time").textContent + " long.");
  closing = "";
  if (!id) return;
  // What the call cost: ElevenLabs works it out a few seconds after the call ends.
  for (const wait of [4000, 8000]) {
    await new Promise(r => setTimeout(r, wait));
    const c = await post("/api/voice-agent/cost", { id }).catch(() => null);
    if (c?.ok && c.credits != null) { $("#s-cost").textContent = c.credits + (c.perMinute ? ` (${c.perMinute}/min)` : ""); row("work", "cost", `${c.credits} credits for ${c.seconds} s` + (c.left != null ? ` · ${c.left} credits left this month` : "")); return; }
  }
}
$("#talk").onclick = () => (conv ? end("You ended the call.") : start());
$("#type").onsubmit = async e => {
  e.preventDefault();
  const text = $("#typed").value.trim();
  if (!text) return;
  $("#typed").value = "";
  if (!conv) await start();
  if (!conv) return;
  heard = { text, used: false, made: false };
  turn = { at: performance.now(), voiceEnd: 0, work: false, timed: false };
  lastActive = Date.now();
  row("you", "you", text);
  conv.sendUserMessage(text);
};

// ---------------------------------------------------------------- start
(async () => {
  try { S = await fetch("/api/state", { headers: hereHeaders() }).then(r => r.json()); parser = new Parser(S.contacts || [], S.blocked || []); } catch {}
  listen();
  setMode("idle");
  showStats();
})();
