// What J.A.S.S.I is doing right now. When a request goes to the thinking brain, three things happen here:
//   1. "On it." is said (and shown) as soon as the brain starts its first step, or after a few seconds of thinking,
//      so you are never left in silence while it searches and works.
//   2. A map grows around the figure: every real step is a ring on the right (a web search, a page it reads, each
//      J.A.S.S.I tool, the moment it waits for your OK), and every memory note that step touches (the person, the
//      app, and what they link to in your vault) is a dot on the left, the same colours as the Memory screen.
//      Lines run between them while the step is running. Nothing is decoration: each ring and dot is real.
//   3. One line under the figure (and the caption beside the bubble) says the step it is on, in words.
// Self-contained, like the Jobs screen: its own canvas, its own short polling of /api/activity (server/activity.js),
// only while J.A.S.S.I is working. It never touches the live event stream, the approval card, the mic or the modes.
import { RELAY } from "./relay.js";
import { native } from "./native.js";
import { hereHeaders } from "./here.js";
import { trace } from "./trace.js";

const POLL = RELAY ? 1400 : 350;
const ACK_TEXT = "On it.", ACK_QUIET = 6000;     // still thinking after this long, with no step yet: say it anyway
const HOLD = 6000, LEAVE = 900, SHOWN = 6, MEM_SHOWN = 4;
const COLOR = { person: "#ff5c8a", app: "#46ecff", day: "#ffb547", note: "#b18cff" };   // as on the Memory screen
const STATE = { run: "#ffb547", ask: "#ffb547", ok: "#4dffb0", bad: "#ff4d63", no: "#93c1d1", stop: "#93c1d1" };
const body = document.body;
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
const store = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
const voiceOn = () => store.get("jassi.voice") !== "off";
const has = c => body.classList.contains(c);

const css = document.createElement("link");
css.rel = "stylesheet"; css.href = "activity.css";
document.head.append(css);
const canvas = document.createElement("canvas");
canvas.id = "act-map"; canvas.setAttribute("aria-hidden", "true");
const line = document.createElement("button");
line.id = "act-line"; line.type = "button"; line.title = "Open the activity list";
line.setAttribute("aria-live", "polite");
line.innerHTML = "<i></i><b></b><span></span><small></small>";
line.addEventListener("click", () => document.querySelector("#tick")?.click());
const mount = () => { if (!canvas.isConnected) body.append(canvas, line); };
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount, { once: true }); else mount();

// ---------------------------------------------------------------- the request being worked on
let run = null;        // { id, text, n, steps: Map(i -> step), done, seen, acked, spoke, doneAt }
let known = null;      // the newest request id the server has told us about (null: not asked yet)
let timer = 0, busy = false, slow = 0;   // slow: polls in a row with nothing live (or no answer): ask less often

const working = () => has("thinking") || (!!run && !run.done);
function schedule(now = false) {
  if (timer || busy || !working()) return;
  timer = setTimeout(poll, now ? 0 : Math.min(3000, POLL * 2 ** Math.min(slow, 4)));
}
async function poll() {
  timer = 0; busy = true;
  try {
    const q = run && !run.done ? `?run=${encodeURIComponent(run.id)}&after=${run.n}` : "";
    const r = await fetch("/api/activity" + q, { cache: "no-store", headers: hereHeaders() });
    if (r.ok) { take(await r.json()); slow = run && !run.done ? 0 : slow + 1; } else slow++;
  } catch { slow = 4; }
  busy = false;
  schedule();
}
function take(a) {
  const first = known === null;
  if (!a.id) { known = ""; return; }
  if (a.id !== run?.id) {
    const fresh = a.id !== known && (!a.done || (!first && a.steps.length > 0));   // not something finished before this page looked
    known = a.id;
    if (!fresh) return;
    run = { id: a.id, text: a.text || "", n: 0, steps: new Map(), done: false, seen: performance.now(), acked: false, spoke: has("speaking"), doneAt: 0 };
    leaving = 0; nodes.clear();
    warmClip();
  }
  run.n = a.n; if (a.text) run.text = a.text;
  for (const s of a.steps) { const old = run.steps.get(s.i); run.steps.set(s.i, { ...s, changed: performance.now(), born: old?.born || performance.now() }); if (!old) said(s); }
  if (a.done && !run.done) { run.done = true; run.doneAt = performance.now(); hushClip(); }
  if (run.done && !run.steps.size) return void stop(true);   // it only talked: nothing to show
  show(); ack(); draw();
}

// ---------------------------------------------------------------- "On it."
let clip = "", clipWait = null, audio = null;
function warmClip() {
  if (clip || clipWait || !voiceOn()) return clipWait;
  try { const c = JSON.parse(store.get("jassi.ack") || "null"); if (c?.text === ACK_TEXT && Date.now() - c.at < 7 * 864e5 && c.audio) { clip = c.audio; return null; } } catch {}
  clipWait = fetch("/api/speak", { method: "POST", headers: { "content-type": "application/json", ...hereHeaders() }, body: JSON.stringify({ text: ACK_TEXT }) })
    .then(r => r.json()).then(r => { if (r?.ok && r.audio) { clip = r.audio; store.set("jassi.ack", JSON.stringify({ text: ACK_TEXT, at: Date.now(), audio: clip })); } })
    .catch(() => {}).finally(() => { clipWait = null; });
  return clipWait;
}
function hushClip() { const a = audio; audio = null; try { a?.pause(); } catch {} }
// Said once per request, and only when nothing else has been said for it: not when a background job's own reply
// says it, not when J.A.S.S.I is already asking for your OK, and never over its own answer.
async function ack() {
  if (!run || run.acked || run.done) return;
  const steps = [...run.steps.values()];
  if (run.spoke || has("speaking") || steps.some(s => s.tool === "start_job" || s.state === "ask")) return void (run.acked = true);
  if (!steps.length && performance.now() - run.seen < ACK_QUIET) return;
  const mine = run;
  mine.acked = true;
  caption(ACK_TEXT);
  if (!voiceOn()) return;
  await warmClip();
  if (!clip || run !== mine || mine.done || mine.spoke || has("speaking") || !has("thinking")) return;
  audio = new Audio("data:audio/mpeg;base64," + clip);
  audio.onended = () => { if (audio && audio.ended) audio = null; };
  audio.play().then(() => trace("said", { text: ACK_TEXT, voice: "elevenlabs", ack: true })).catch(() => { audio = null; });
}
// The caption beside the floating bubble (native apps, hands-free on): only shown while the bubble itself is up.
function caption(text) {
  if (!native?.bubble || store.get("jassi.handsfree") === "off" || has("speaking")) return;
  try { native.bubble({ text: String(text).slice(0, 200), who: "jassi" })?.catch?.(() => {}); } catch {}
}
const words = s => s.state === "ask" ? `Waiting for your OK: ${s.label}` : s.detail ? `${s.label}: ${s.detail}` : s.label;
function said(s) { if (run?.acked && s.state === "run") caption(words(s)); }

// ---------------------------------------------------------------- the one line under the figure
function show() {
  if (!run) return line.classList.remove("on");
  const steps = [...run.steps.values()].sort((a, b) => a.i - b.i);
  const now = [...steps].reverse().find(s => s.state === "ask") || [...steps].reverse().find(s => s.state === "run") || steps.at(-1);
  const failed = steps.some(s => s.state === "bad"), count = steps.length;
  const [tag, text] = run.done ? [failed ? "DONE, WITH A PROBLEM" : "DONE", now ? now.say || now.label : ""]
    : now?.state === "ask" ? ["NEEDS YOUR OK", now.label]
    : now?.state === "run" ? ["ON IT", now.detail ? `${now.label} · ${now.detail}` : now.label]
    : ["ON IT", now ? "Putting it together" : "Thinking"];
  line.className = "on" + (run.done ? (failed ? " bad" : " ok") : now?.state === "ask" ? " ask" : "");
  line.children[1].textContent = tag;
  line.children[2].textContent = text;
  line.children[3].textContent = count ? `${count} step${count === 1 ? "" : "s"}` : "";
  const heard = document.querySelector("#heard")?.getBoundingClientRect();
  line.style.top = Math.max(70, (heard?.top || innerHeight - 250) - 46) + "px";
}

// ---------------------------------------------------------------- the map
const ctx = canvas.getContext("2d");
const nodes = new Map();   // key -> { x, y, vx, vy, seed, a }
let raf = 0, leaving = 0, W = 0, H = 0, G = null;
function size() {
  const d = Math.min(2, devicePixelRatio || 1);
  W = innerWidth; H = innerHeight;
  canvas.width = Math.round(W * d); canvas.height = Math.round(H * d);
  ctx.setTransform(d, 0, 0, d, 0, 0);
  const r = document.querySelector("#reactor")?.getBoundingClientRect();
  const cx = r?.width ? r.left + r.width / 2 : W / 2, cy = r?.height ? r.top + r.height * .5 : H * .4;
  const rx = Math.max(96, Math.min((r?.width || W * .5) * .5 + 26, W / 2 - 22)), ry = Math.max(110, Math.min((r?.height || H * .6) * .44, H * .36));
  const room = Math.max(0, W / 2 - rx - 60);   // space for words beside a node, clear of the two edge tabs
  G = { cx, cy, rx: room >= 110 ? rx : Math.max(80, Math.min(rx, W / 2 - 74)), ry, wide: W >= 900, room };
}
addEventListener("resize", () => { if (raf) size(); });
const rad = deg => deg * Math.PI / 180;
const at = deg => [G.cx + G.rx * Math.cos(rad(deg)), G.cy + G.ry * Math.sin(rad(deg))];
const nameOf = m => { const d = m.g === "day" && /^\d{4}-\d{2}-\d{2}$/.test(m.name) ? new Date(m.name + "T00:00") : null; return d && !isNaN(d) ? d.toLocaleDateString(undefined, { day: "numeric", month: "short" }) : m.name; };
const rgba = (hex, a) => `rgba(${parseInt(hex.slice(1, 3), 16)},${parseInt(hex.slice(3, 5), 16)},${parseInt(hex.slice(5, 7), 16)},${a})`;
function fit(text, max) {
  text = String(text || "");
  if (max < 24) return "";
  if (ctx.measureText(text).width <= max) return text;
  let n = text.length;
  while (n > 1 && ctx.measureText(text.slice(0, n) + "…").width > max) n--;
  return text.slice(0, n).trimEnd() + "…";
}
// Where everything belongs right now: the newest steps down the right side, the memory they touch down the left,
// and each note's strongest real links circling it.
function plan(t) {
  const out = [], links = [];
  const core = { key: "core", tx: G.cx, ty: G.cy + G.ry * .08 };
  const steps = [...run.steps.values()].sort((a, b) => a.i - b.i);
  const shown = steps.slice(-SHOWN), old = steps.slice(0, -SHOWN).slice(-8);
  old.forEach((s, k) => { const [tx, ty] = at(-44 - (old.length - k) * 5); out.push({ key: "s" + s.i, kind: "old", s, tx, ty }); });
  shown.forEach((s, k) => {
    const [tx, ty] = at(shown.length === 1 ? -6 : -38 + (96 * k) / (shown.length - 1));
    out.push({ key: "s" + s.i, kind: "step", s, tx, ty });
  });
  const stepsOut = out.filter(n => n.s);
  stepsOut.forEach((n, k) => links.push({ a: k ? stepsOut[k - 1].key : "core", b: n.key, live: n.s.state === "run" || n.s.state === "ask", hue: STATE[n.s.state] || STATE.run, born: n.s.born }));
  // memory notes, newest touch last
  const mem = new Map();
  for (const s of steps) for (const m of s.mem || []) { mem.delete(m.id); mem.set(m.id, { m, s }); }
  const main = [...mem.values()].slice(-MEM_SHOWN), mainIds = new Set(main.map(x => x.m.id));
  main.forEach(({ m, s }, k) => {
    const [tx, ty] = at(main.length === 1 ? 184 : 142 + (76 * k) / (main.length - 1));
    out.push({ key: "m" + m.id, kind: "mem", m, tx, ty });
    for (const st of steps) if ((st.mem || []).some(x => x.id === m.id) && out.some(n => n.key === "s" + st.i))
      links.push({ a: "s" + st.i, b: "m" + m.id, live: st.state === "run" || st.state === "ask", hue: COLOR[m.g] || COLOR.note, across: true, born: st.born });
    (m.near || []).forEach((x, j) => {
      if (mainIds.has(x.id)) { if (m.id < x.id) links.push({ a: "m" + m.id, b: "m" + x.id, hue: COLOR.note, thin: true }); return; }
      const ang = .7 + (j - 1) * .85 + (still ? 0 : Math.sin(t * .0006 + j * 2 + k) * .35), d = 36 + j * 8;
      out.push({ key: "n" + m.id + ">" + x.id, kind: "near", m: x, from: "m" + m.id, ox: Math.cos(ang) * d * 1.25, oy: Math.sin(ang) * d });
      links.push({ a: "m" + m.id, b: "n" + m.id + ">" + x.id, hue: COLOR[x.g] || COLOR.note, thin: true });
    });
    void s;
  });
  return { core, out, links };
}
function frame(t) {
  raf = 0;
  if (!run || !G) return void stop();
  const now = performance.now();
  if (run.done && !leaving && !has("speaking") && now - run.doneAt > HOLD) leaving = now;
  const gone = leaving ? Math.min(1, (now - leaving) / LEAVE) : 0;
  if (gone >= 1) return void stop(true);
  const { core, out, links } = plan(t);
  ctx.clearRect(0, 0, W, H);
  // move every node toward its place (or back into the figure when it is over)
  const pos = new Map([["core", { x: core.tx, y: core.ty, a: 1 }]]);
  for (const n of out) {
    const parent = n.from && nodes.get(n.from);
    let tx = n.kind === "near" ? (parent?.x ?? core.tx) + n.ox : n.tx, ty = n.kind === "near" ? (parent?.y ?? core.ty) + n.oy : n.ty;
    let p = nodes.get(n.key);
    if (!p) nodes.set(n.key, p = n.kind === "mem" ? { x: -40, y: ty + 60, vx: 0, vy: 0, seed: Math.random() * 9, a: 0 }
      : n.kind === "near" ? { x: tx, y: ty, vx: 0, vy: 0, seed: Math.random() * 9, a: 0 }
      : { x: core.tx, y: core.ty, vx: 0, vy: 0, seed: Math.random() * 9, a: 0 });
    if (!still && n.kind !== "near") { tx += Math.sin(t * .0011 + p.seed) * 5; ty += Math.cos(t * .0014 + p.seed * 1.7) * 4; }
    if (gone) { tx = core.tx; ty = core.ty; }
    if (still) { p.x = tx; p.y = ty; } else if (n.kind === "near") { p.x += (tx - p.x) * .18; p.y += (ty - p.y) * .18; }
    else { p.vx = (p.vx + (tx - p.x) * .045) * .8; p.vy = (p.vy + (ty - p.y) * .045) * .8; p.x += p.vx; p.y += p.vy; }
    p.a = Math.min(1 - gone, p.a + .05);
    pos.set(n.key, p);
  }
  for (const k of nodes.keys()) if (!pos.has(k)) nodes.delete(k);
  if (!out.length && !still && !gone) for (let k = 0; k < 2; k++) {   // thinking, no step yet: a heartbeat at the core
    const u = (t * .0007 + k / 2) % 1;
    ctx.strokeStyle = rgba(STATE.run, (1 - u) * .55); ctx.lineWidth = 1.4; ctx.beginPath(); ctx.arc(core.tx, core.ty, 10 + u * 46, 0, 6.3); ctx.stroke();
  }
  // lines first
  ctx.lineCap = "round";
  for (const l of links) {
    const A = pos.get(l.a), B = pos.get(l.b);
    if (!A || !B) continue;
    const alpha = Math.min(A.a, B.a) * (l.live ? .75 : l.thin ? .22 : .32);
    // a line that crosses the figure bends through its core, like a thought passing through
    const mx = l.across ? core.tx + (A.y - B.y) * .08 : (A.x + B.x) / 2, my = l.across ? core.ty + (B.y + A.y - 2 * core.ty) * .25 : (A.y + B.y) / 2;
    ctx.strokeStyle = rgba(l.hue, alpha); ctx.lineWidth = l.live ? 1.5 : 1;
    ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.quadraticCurveTo(mx, my, B.x, B.y); ctx.stroke();
    if (l.live && !still) for (let k = 0; k < (l.across ? 3 : 1); k++) {
      const u = ((t * .0009 + k / 3 + (l.born % 1000) / 1000) % 1), v = 1 - u;
      const x = v * v * A.x + 2 * v * u * mx + u * u * B.x, y = v * v * A.y + 2 * v * u * my + u * u * B.y;
      ctx.fillStyle = rgba(l.hue, Math.min(A.a, B.a)); ctx.shadowColor = l.hue; ctx.shadowBlur = 10;
      ctx.beginPath(); ctx.arc(x, y, 2.2, 0, 6.3); ctx.fill(); ctx.shadowBlur = 0;
    }
  }
  // then the rings (steps) and dots (memory), with their words
  for (const n of out) {
    const p = pos.get(n.key), a = p.a;
    if (a <= 0) continue;
    if (n.s) {
      const hue = STATE[n.s.state] || STATE.run, small = n.kind === "old", r = small ? 3 : 7;
      const live = n.s.state === "run" || n.s.state === "ask";
      if (live && !still) { const u = (t * .0012 + p.seed) % 1; ctx.strokeStyle = rgba(hue, a * (1 - u) * .7); ctx.lineWidth = 1.2; ctx.beginPath(); ctx.arc(p.x, p.y, r + 2 + u * 16, 0, 6.3); ctx.stroke(); }
      ctx.shadowColor = hue; ctx.shadowBlur = live ? 16 : 8;
      ctx.strokeStyle = rgba(hue, a); ctx.lineWidth = small ? 1 : 1.8; ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, 6.3); ctx.stroke();
      ctx.fillStyle = rgba(hue, a * (live ? .95 : .7)); ctx.beginPath(); ctx.arc(p.x, p.y, small ? 1.2 : 2.6, 0, 6.3); ctx.fill();
      ctx.shadowBlur = 0;
      if (!small) label(p, a, n.s.state === "ask" ? "Needs your OK" : n.s.label, n.s.state === "ask" ? n.s.label : n.s.state === "run" ? n.s.detail : n.s.say || n.s.detail, hue, 1, live);
    } else {
      const hue = COLOR[n.m.g] || COLOR.note, main = n.kind === "mem", r = main ? 5.5 : 2.6;
      ctx.shadowColor = hue; ctx.shadowBlur = main ? 14 : 6;
      ctx.fillStyle = rgba(hue, a * (main ? 1 : .7)); ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, 6.3); ctx.fill();
      ctx.shadowBlur = 0;
      if (main) label(p, a, nameOf(n.m), n.m.g === "person" ? "Person · in memory" : n.m.g === "app" ? "App · in memory" : "In memory", hue, -1, false);
      else if (G.wide) { ctx.font = "500 11px Rajdhani, system-ui, sans-serif"; ctx.fillStyle = rgba("#93c1d1", a * .7); ctx.textAlign = "center"; ctx.textBaseline = "top"; ctx.fillText(fit(nameOf(n.m), 90), p.x, p.y + 6); }
    }
  }
  raf = requestAnimationFrame(frame);
}
// Words beside a node: outward where there is room, under it on a narrow screen.
function label(p, a, title, sub, hue, side, strong) {
  const beside = G.room >= 110;
  const max = beside ? (side > 0 ? W - p.x - 56 : p.x - 56) : 128;
  ctx.textBaseline = "middle"; ctx.textAlign = beside ? (side > 0 ? "left" : "right") : "center";
  const x = beside ? p.x + side * 15 : p.x, y = beside ? p.y - (sub ? 7 : 0) : p.y + 18;
  ctx.font = `${strong ? 700 : 600} ${beside ? 14 : 12}px Rajdhani, system-ui, sans-serif`;
  ctx.fillStyle = rgba(strong ? "#ffffff" : "#d9f7ff", a * (strong ? 1 : .86));
  ctx.fillText(fit(title, max), x, y);
  if (sub && beside) { ctx.font = "500 12px Rajdhani, system-ui, sans-serif"; ctx.fillStyle = rgba(strong ? hue : "#93c1d1", a * .9); ctx.fillText(fit(sub, max), x, y + 15); }
}
function draw() {
  if (!run || raf) return;
  if (!canvas.isConnected) mount();
  size();
  canvas.classList.add("on");
  raf = requestAnimationFrame(frame);
}
function stop(over = false) {
  cancelAnimationFrame(raf); raf = 0;
  canvas.classList.remove("on");
  if (over) { line.classList.remove("on"); nodes.clear(); run = null; leaving = 0; ctx.clearRect(0, 0, W, H); }
}

// ---------------------------------------------------------------- follow J.A.S.S.I's modes (read only)
let wasThinking = false;
new MutationObserver(() => {
  if (has("speaking")) { if (run) run.spoke = true; hushClip(); }
  if (has("thinking") && !wasThinking) { slow = 0; schedule(true); }
  wasThinking = has("thinking");
}).observe(body, { attributes: true, attributeFilter: ["class"] });
setInterval(() => { if (run && !run.done) ack(); }, 400);
document.addEventListener("visibilitychange", () => { if (!document.hidden) { schedule(true); if (run) draw(); } });
if (has("thinking")) schedule(true);
