// The Memory screen: everything J.A.S.S.I remembers (the vault: server/vault.js, server/memory.js) as a live map.
// People, apps and days are glowing dots; a line means one note links to the other; particles flow along the lines,
// and when something new is remembered, a burst runs along the new line. Tap a dot to read its note.
// Self-contained: its own button, overlay, canvas and polling. It never touches the live event stream or approvals.
// On the phone (relay mode) /api calls reach the computer through relay.js, exactly like every other screen.
import { RELAY } from "./relay.js";
import { native } from "./native.js";

const COLOR = { person: "#ff5c8a", app: "#46ecff", day: "#ffb547", note: "#b18cff" };
const NAME = { person: "People", app: "Apps", day: "Days", note: "Notes" };
const ONE = { person: "Person", app: "App", day: "Day", note: "Note" };
const POLL = RELAY ? 8000 : 4000;
const CALM = matchMedia("(prefers-reduced-motion: reduce)");
const TOUCH = matchMedia("(pointer: coarse)");
const LS = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch {} } };
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const rgba = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; };
const ease = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
const DAY_RE = /^(\d{4})-(\d\d)-(\d\d)$/;
const dayDate = s => { const m = DAY_RE.exec(s); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
const label = n => { const d = n.g === "day" && dayDate(n.name); return d ? d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }) : n.name; };
const longName = n => { const d = n.g === "day" && dayDate(n.name); return d ? d.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" }) : n.name; };
const ago = t => { const s = (Date.now() - t) / 1000; return s < 90 ? "just now" : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 129600 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`; };

// ---------------------------------------------------------------- the screen
const root = document.createElement("div");
root.id = "mem"; root.hidden = true;
root.setAttribute("role", "dialog"); root.setAttribute("aria-label", "Memory");
root.innerHTML = `
  <canvas aria-label="Map of what J.A.S.S.I remembers"></canvas>
  <div class="mem-top">
    <button class="mem-back" data-a="close" aria-label="Back to J.A.S.S.I"><svg viewBox="0 0 24 24"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M15 5l-7 7 7 7"/></svg>Back</button>
    <div class="mem-title"><b>MEMORY<span class="mem-live" title="Updates by itself"><i></i>LIVE</span></b><small data-r="count">Loading…</small></div>
    <div class="mem-search"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" stroke-width="2"/><path d="M20 20l-4-4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
      <input type="search" placeholder="Find a person, app or day" aria-label="Find in memory" autocomplete="off" spellcheck="false">
      <ul class="mem-sugg" role="listbox" hidden></ul></div>
    <div class="mem-chips" role="group" aria-label="Show or hide"></div>
  </div>
  <div class="mem-ribbon" aria-live="polite"></div>
  <div class="mem-msg" hidden></div>
  <div class="mem-hint"><b>Tap a dot</b> to see what J.A.S.S.I remembers. <b>Drag</b> to move around, <b>${TOUCH.matches ? "pinch" : "scroll"}</b> to zoom.</div>
  <div class="mem-ctrl">
    <button data-a="in" aria-label="Zoom in" title="Zoom in">+</button>
    <button data-a="out" aria-label="Zoom out" title="Zoom out">−</button>
    <button data-a="fit" aria-label="Show everything" title="Show everything"><svg viewBox="0 0 24 24"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/><circle cx="12" cy="12" r="2.5" fill="currentColor"/></svg></button>
  </div>
  <aside class="mem-panel" aria-label="Note" aria-hidden="true"><div class="mem-grip"></div>
    <div class="mem-ph"><span class="mem-kind"></span><h2></h2><p></p><button class="x" data-a="unselect" aria-label="Close note">✕</button></div>
    <div class="mem-pb"></div><div class="mem-pf"></div></aside>`;
document.body.append(root);
const $ = s => root.querySelector(s);
const cv = $("canvas"), ctx = cv.getContext("2d");
const input = $(".mem-search input"), sugg = $(".mem-sugg"), panel = $(".mem-panel"), hint = $(".mem-hint"), ribbon = $(".mem-ribbon"), msg = $(".mem-msg");

// ---------------------------------------------------------------- data
let nodes = [], links = [], byId = new Map(), rev = "", total = 0;
let show = new Set(["person", "app", "day", "note"]);
let open = false, selected = null, hovered = null, query = "", matches = new Set(), labelMin = 0;
let alpha = 0, poller = 0, lastOk = 0, failing = false;
const cam = { x: 0, y: 0, k: 1 }; let fly = null;
let W = 0, H = 0, DPR = 1;

const radius = n => Math.min(24, 5.5 + Math.sqrt(n.d) * 2.3);
const visible = n => show.has(n.g);
const neighbors = n => n.adj;

function setGraph(g) {
  const old = byId, oldLinks = new Map(links.map(l => [`${l.a.id}\n${l.b.id}`, l.w]));
  const fresh = [], burstLinks = [];
  nodes = g.nodes.map(x => {
    const had = old.get(x.id);
    const n = had ? Object.assign(had, { name: x.name, g: x.g, d: x.d, t: x.t }) : { ...x, x: NaN, y: NaN, vx: 0, vy: 0, born: 0, pulse: 0, ph: Math.random() * 6.28 };
    n.adj = new Set(); n.r = radius(n);
    if (!had) fresh.push(n);
    return n;
  });
  byId = new Map(nodes.map(n => [n.id, n]));
  links = g.links.map(([a, b, w]) => {
    const l = { a: nodes[a], b: nodes[b], w, ph: Math.random() };
    l.a.adj.add(l.b); l.b.adj.add(l.a);
    const k1 = `${l.a.id}\n${l.b.id}`, k2 = `${l.b.id}\n${l.a.id}`, was = oldLinks.get(k1) ?? oldLinks.get(k2) ?? 0;
    if (old.size && w > was) burstLinks.push(l);
    return l;
  });
  // New dots start next to something they link to (or in a ring), and grow in.
  const first = !old.size;
  for (const n of fresh) {
    const near = [...n.adj].find(m => !fresh.includes(m) && Number.isFinite(m.x));
    const a = Math.random() * 6.28, d = near ? 40 + Math.random() * 30 : 120 + Math.random() * 260;
    n.x = (near ? near.x : 0) + Math.cos(a) * d; n.y = (near ? near.y : 0) + Math.sin(a) * d;
    if (!first) { n.born = performance.now(); n.pulse = 1; }
  }
  const degs = nodes.map(n => n.d).sort((a, b) => b - a);
  labelMin = degs[Math.min(degs.length - 1, 13)] ?? 0;
  rev = g.rev; total = g.total;
  alpha = first ? 1 : Math.max(alpha, fresh.length || burstLinks.length ? .35 : .05);
  if (selected) selected = byId.get(selected.id) || null;
  if (!first) for (const l of burstLinks.slice(0, 12)) { burst(l); l.a.pulse = l.b.pulse = 1; }
  if (!first && burstLinks.length) announce(burstLinks[0]);
  renderChips(); renderCount(); runSearch();
  if (first) { settle(220); fit(false); }
  msg.hidden = !!nodes.length;
  if (!nodes.length) showMsg("Nothing remembered yet", "Ask J.A.S.S.I to do something, like “WhatsApp Riya hi”. The people, apps and days it touches show up here as glowing dots.", "");
}

async function load() {
  try {
    const r = await fetch(`/api/memory/graph?rev=${encodeURIComponent(rev)}`, { cache: "no-store" });
    if (!r.ok) throw new Error(r.status);
    const g = await r.json();
    lastOk = Date.now(); setLive(true);
    if (!g.same) { setGraph(g); told(); }
  } catch {
    setLive(false);
    if (!nodes.length) showMsg(RELAY ? "Can't reach your computer" : "Can't reach J.A.S.S.I",
      RELAY ? "Your memory lives on your computer. Make sure it is on, awake and running J.A.S.S.I, then try again." : "J.A.S.S.I isn't answering right now. Try again in a moment.", "Try again");
  }
}
function setLive(ok) { failing = !ok; const l = $(".mem-live"); l.classList.toggle("off", !ok); l.lastChild.textContent = ok ? "LIVE" : "OFFLINE"; l.title = ok ? "Updates by itself" : "Can't reach J.A.S.S.I right now; showing the last map"; }
function showMsg(title, text, button) {
  msg.hidden = false;
  msg.innerHTML = `<h3>${esc(title)}</h3><p>${esc(text)}</p>${button ? `<button data-a="retry">${esc(button)}</button>` : ""}`;
}

// ---------------------------------------------------------------- physics: dots push apart, lines pull together, gently to the middle
function tick() {
  const vis = nodes.filter(visible), n = vis.length;
  if (!n) return;
  const rep = 2600 * alpha;
  for (let i = 0; i < n; i++) {
    const a = vis[i];
    for (let j = i + 1; j < n; j++) {
      const b = vis[j];
      let dx = b.x - a.x, dy = b.y - a.y, d2 = dx * dx + dy * dy;
      if (d2 > 250000) continue;   // far apart: no push (keeps big maps fast)
      if (d2 < 1) { dx = Math.random() - .5; dy = Math.random() - .5; d2 = 1; }
      const d = Math.sqrt(d2), min = a.r + b.r + 10;
      let f = rep / d2;
      if (d < min) f += (min - d) * .25;
      const fx = dx / d * f, fy = dy / d * f;
      a.vx -= fx; a.vy -= fy; b.vx += fx; b.vy += fy;
    }
  }
  for (const l of links) {
    if (!visible(l.a) || !visible(l.b)) continue;
    const dx = l.b.x - l.a.x, dy = l.b.y - l.a.y, d = Math.sqrt(dx * dx + dy * dy) || 1;
    const want = 70 + (l.a.r + l.b.r) * 1.6, f = (d - want) / d * .045 * alpha * Math.min(2, 1 + Math.log2(l.w) * .25);
    l.a.vx += dx * f; l.a.vy += dy * f; l.b.vx -= dx * f; l.b.vy -= dy * f;
  }
  for (const a of vis) {
    a.vx -= a.x * .006 * alpha; a.vy -= a.y * .006 * alpha;
    if (a === drag?.node) { a.vx = a.vy = 0; continue; }
    a.vx *= .58; a.vy *= .58;
    a.x += a.vx; a.y += a.vy;
  }
  alpha = Math.max(0, alpha - .012);
}
function settle(steps) { for (let i = 0; i < steps && alpha > .02; i++) tick(); }

// ---------------------------------------------------------------- camera
const toScreen = (x, y) => [(x - cam.x) * cam.k + W / 2, (y - cam.y) * cam.k + H / 2];
const toWorld = (sx, sy) => [(sx - W / 2) / cam.k + cam.x, (sy - H / 2) / cam.k + cam.y];
const clampK = k => Math.max(.12, Math.min(4, k));
// What part of the screen the map may use: not under the note panel.
function viewBox() {
  const p = panel.classList.contains("on"), phone = innerWidth <= 900;
  return { cx: p && !phone ? (W - 424) / 2 : W / 2, cy: p && phone ? H * .26 : H / 2 + 30, w: p && !phone ? W - 424 : W, h: p && phone ? H * .4 : H - 140 };
}
function flyTo(x, y, k, ms = 750) {
  const v = viewBox();
  const tx = x - (v.cx - W / 2) / k, ty = y - (v.cy - H / 2) / k;
  if (CALM.matches || ms <= 0) { cam.x = tx; cam.y = ty; cam.k = k; fly = null; return; }
  fly = { from: { ...cam }, to: { x: tx, y: ty, k }, t0: performance.now(), ms };
}
function fit(animate = true) {
  const vis = nodes.filter(visible);
  if (!vis.length) return;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const n of vis) { x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y); x1 = Math.max(x1, n.x); y1 = Math.max(y1, n.y); }
  const v = viewBox(), k = clampK(Math.min(1.5, v.w / (x1 - x0 + 160), v.h / (y1 - y0 + 160)));
  flyTo((x0 + x1) / 2, (y0 + y1) / 2, k, animate ? 750 : 0);
}
function zoomAt(f, sx = W / 2, sy = H / 2) {
  fly = null;
  const [wx, wy] = toWorld(sx, sy), k = clampK(cam.k * f);
  cam.k = k; cam.x = wx - (sx - W / 2) / k; cam.y = wy - (sy - H / 2) / k;
}

// ---------------------------------------------------------------- drawing
const glow = {};
for (const [g, c] of Object.entries(COLOR)) {
  const s = document.createElement("canvas"); s.width = s.height = 128;
  const x = s.getContext("2d"), gr = x.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, rgba(c, .95)); gr.addColorStop(.18, rgba(c, .5)); gr.addColorStop(.45, rgba(c, .12)); gr.addColorStop(1, rgba(c, 0));
  x.fillStyle = gr; x.fillRect(0, 0, 128, 128); glow[g] = s;
}
const stars = Array.from({ length: 150 }, () => ({ x: Math.random(), y: Math.random(), s: Math.random() * 1.3 + .3, p: Math.random() * 6.28, z: Math.random() * .6 + .2 }));
let bursts = [];
function burst(l) { const t = performance.now(); bursts.push({ l, t0: t, back: false }, { l, t0: t + 350, back: true }); }
function announce(l) {
  const a = l.a.g === "day" ? l.b : l.a, b = a === l.a ? l.b : l.a;
  ribbon.innerHTML = `<small>NEW MEMORY</small>${esc(label(a))} ↔ ${esc(label(b))}`;
  ribbon.classList.add("on"); clearTimeout(announce.t); announce.t = setTimeout(() => ribbon.classList.remove("on"), 4200);
}

// What was just remembered, in words: the newest lines J.A.S.S.I wrote to the vault (what you said, what it
// answered, what a job did). Its dot pulses and the ribbon reads the line out.
let toldN = 0;
async function told() {
  try {
    const r = await (await fetch(`/api/memory/latest?after=${toldN}`, { cache: "no-store" })).json();
    const was = toldN; toldN = r.n || toldN;
    const x = was ? r.items?.at(-1) : null;
    if (!x) return;
    const n = byId.get(x.id);
    if (n) n.pulse = 1;
    ribbon.innerHTML = `<small>NEW MEMORY</small>${esc(x.who)}: ${esc(x.text)}`;
    ribbon.classList.add("on"); clearTimeout(announce.t); announce.t = setTimeout(() => ribbon.classList.remove("on"), 5200);
  } catch {}
}

function draw(now) {
  const t = now / 1000, calm = CALM.matches;
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  ctx.clearRect(0, 0, W, H);
  // stars, drifting a little with the camera
  for (const s of stars) {
    const x = ((s.x * W - cam.x * cam.k * .04 * s.z) % W + W) % W, y = ((s.y * H - cam.y * cam.k * .04 * s.z) % H + H) % H;
    ctx.globalAlpha = calm ? .35 : .18 + .3 * (.5 + .5 * Math.sin(t * 1.3 + s.p));
    ctx.fillStyle = "#9fe9ff"; ctx.fillRect(x, y, s.s, s.s);
  }
  ctx.globalAlpha = 1;
  const focus = selected || hovered;
  const near = focus ? neighbors(focus) : null;
  const lit = n => !focus || n === focus || near.has(n) || matches.has(n);
  const pos = n => { const b = calm ? 0 : Math.sin(t * .7 + n.ph) * 1.6; return toScreen(n.x + b, n.y + Math.cos(t * .6 + n.ph) * 1.6); };
  const P = new Map();
  for (const n of nodes) if (visible(n)) P.set(n, pos(n));

  // lines
  ctx.lineCap = "round";
  for (const l of links) {
    const A = P.get(l.a), B = P.get(l.b);
    if (!A || !B) continue;
    const on = focus && (l.a === focus || l.b === focus);
    const a = on ? .75 : focus ? .05 : .2;
    ctx.strokeStyle = on ? (() => { const gr = ctx.createLinearGradient(A[0], A[1], B[0], B[1]); gr.addColorStop(0, rgba(COLOR[l.a.g], a)); gr.addColorStop(1, rgba(COLOR[l.b.g], a)); return gr; })() : rgba(COLOR[l.a.g === "day" ? l.b.g : l.a.g], a);
    ctx.lineWidth = Math.min(3, (on ? 1.4 : .8) + Math.log2(l.w) * .35) * Math.max(.6, Math.min(1.4, cam.k));
    ctx.beginPath(); ctx.moveTo(A[0], A[1]); ctx.lineTo(B[0], B[1]); ctx.stroke();
  }

  // particles flowing along the lines (fewer on big maps)
  if (!calm && cam.k > .3) {
    ctx.globalCompositeOperation = "lighter";
    const per = links.length > 260 ? 1 : 2, size = Math.max(5, 8 * Math.min(1.4, cam.k));
    for (const l of links) {
      const A = P.get(l.a), B = P.get(l.b);
      if (!A || !B) continue;
      const on = focus && (l.a === focus || l.b === focus);
      if (focus && !on) continue;
      const n = on ? 3 : Math.min(per, 1 + (l.w > 2)), speed = .12 + (l.ph % .1);
      for (let i = 0; i < n; i++) {
        const p = (l.ph + t * speed + i / n) % 1, dir = i % 2 ? 1 - p : p;
        const x = A[0] + (B[0] - A[0]) * dir, y = A[1] + (B[1] - A[1]) * dir;
        ctx.globalAlpha = (on ? .95 : .55) * Math.sin(p * Math.PI);
        const g = glow[(i % 2 ? l.b : l.a).g], s = on ? size * 1.5 : size;
        ctx.drawImage(g, x - s / 2, y - s / 2, s, s);
      }
    }
    // a new memory: bright sparks with a tail, there and back
    bursts = bursts.filter(b => now - b.t0 < 1600);
    for (const b of bursts) {
      const A = P.get(b.l.a), B = P.get(b.l.b);
      if (!A || !B || now < b.t0) continue;
      const p = ease(Math.min(1, (now - b.t0) / 1100));
      for (let k = 0; k < 6; k++) {
        const q = Math.max(0, p - k * .035), d = b.back ? 1 - q : q;
        const x = A[0] + (B[0] - A[0]) * d, y = A[1] + (B[1] - A[1]) * d, s = (26 - k * 3.5) * Math.max(.7, cam.k);
        ctx.globalAlpha = (1 - k / 6) * (1 - Math.max(0, (now - b.t0 - 1100) / 500));
        ctx.drawImage(glow[(b.back ? b.l.b : b.l.a).g], x - s / 2, y - s / 2, s, s);
      }
    }
    ctx.globalCompositeOperation = "source-over";
  }

  // dots
  for (const n of nodes) {
    const p = P.get(n);
    if (!p) continue;
    const grow = n.born ? ease(Math.min(1, (now - n.born) / 700)) : 1;
    n.pulse = Math.max(0, n.pulse - .012);
    const r = n.r * Math.max(.55, Math.min(1.6, cam.k)) * grow, on = lit(n);
    ctx.globalAlpha = on ? 1 : .14;
    const gs = r * (5 + n.pulse * 4 + (n === focus ? 2 : 0) + (calm ? 0 : Math.sin(t * 2 + n.ph) * .4));
    ctx.globalCompositeOperation = "lighter";
    ctx.drawImage(glow[n.g], p[0] - gs / 2, p[1] - gs / 2, gs, gs);
    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = COLOR[n.g];
    ctx.beginPath(); ctx.arc(p[0], p[1], r, 0, 6.283); ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,.85)";
    ctx.beginPath(); ctx.arc(p[0] - r * .25, p[1] - r * .25, r * .32, 0, 6.283); ctx.fill();
    if (n.pulse > 0) {   // a ring going out when it was just remembered
      ctx.strokeStyle = rgba(COLOR[n.g], n.pulse); ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(p[0], p[1], r + (1 - n.pulse) * 40, 0, 6.283); ctx.stroke();
    }
    if (n === selected || matches.has(n)) {   // the hologram ring, turning
      ctx.strokeStyle = rgba(COLOR[n.g], .9); ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 6]); ctx.lineDashOffset = calm ? 0 : -t * 14;
      ctx.beginPath(); ctx.arc(p[0], p[1], r + 7, 0, 6.283); ctx.stroke();
      ctx.setLineDash([]);
    }
  }
  // names: the big ones always, the rest when zoomed in or lit
  ctx.textAlign = "center"; ctx.textBaseline = "top"; ctx.lineJoin = "round";
  for (const n of nodes) {
    const p = P.get(n);
    if (!p) continue;
    const special = n === focus || matches.has(n) || (focus && near.has(n));
    if (!special && (focus || (cam.k < 1.15 && n.d < labelMin) || cam.k < .45)) continue;
    const r = n.r * Math.max(.55, Math.min(1.6, cam.k));
    ctx.font = `${n === focus ? 700 : 600} ${n === focus ? 15 : 13}px Rajdhani, system-ui, sans-serif`;
    ctx.globalAlpha = lit(n) ? (special ? 1 : .82) : .2;
    const s = label(n), y = p[1] + r + 6;
    ctx.strokeStyle = "rgba(1,6,12,.9)"; ctx.lineWidth = 4; ctx.strokeText(s, p[0], y);
    ctx.fillStyle = n === focus ? "#ffffff" : "#d9f7ff"; ctx.fillText(s, p[0], y);
  }
  ctx.globalAlpha = 1;
}

let raf = 0, lastFrame = 0;
function frame(now) {
  raf = 0;
  if (!open) return;
  if (fly) {
    const p = Math.min(1, (now - fly.t0) / fly.ms), e = ease(p);
    cam.x = fly.from.x + (fly.to.x - fly.from.x) * e; cam.y = fly.from.y + (fly.to.y - fly.from.y) * e;
    cam.k = fly.from.k + (fly.to.k - fly.from.k) * e;
    if (p >= 1) fly = null;
  }
  if (alpha > .02) { const t0 = performance.now(); do tick(); while (alpha > .02 && performance.now() - t0 < 6 && nodes.length < 120); }
  draw(now); lastFrame = now;
  raf = requestAnimationFrame(frame);
}
const go = () => { if (open && !raf && !document.hidden) raf = requestAnimationFrame(frame); };

function resize() {
  DPR = Math.min(2, devicePixelRatio || 1);
  W = root.clientWidth; H = root.clientHeight;
  cv.width = Math.round(W * DPR); cv.height = Math.round(H * DPR);
}

// ---------------------------------------------------------------- touch, mouse and keys
const pts = new Map();
let drag = null, pinch = null;
function hit(sx, sy) {
  let best = null, bd = Infinity;
  const pad = TOUCH.matches ? 16 : 7;
  for (const n of nodes) {
    if (!visible(n)) continue;
    const [x, y] = toScreen(n.x, n.y), r = n.r * Math.max(.55, Math.min(1.6, cam.k)) + pad;
    const d = Math.hypot(x - sx, y - sy);
    if (d < r && d < bd) { best = n; bd = d; }
  }
  return best;
}
function dismissHint() { if (!hint.classList.contains("gone")) { hint.classList.add("gone"); LS.set("jassi.mem.hint", "1"); } }
cv.addEventListener("pointerdown", e => {
  cv.setPointerCapture(e.pointerId);
  pts.set(e.pointerId, [e.offsetX, e.offsetY]);
  fly = null;
  if (pts.size === 2) {
    const [a, b] = [...pts.values()];
    pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]) }; drag = null; return;
  }
  const n = hit(e.offsetX, e.offsetY);
  drag = { node: n, x: e.offsetX, y: e.offsetY, cx: cam.x, cy: cam.y, moved: 0, t: performance.now() };
  cv.classList.add("grabbing");
});
cv.addEventListener("pointermove", e => {
  if (!pts.has(e.pointerId)) {   // just the mouse passing over
    if (e.pointerType === "mouse") { const n = hit(e.offsetX, e.offsetY); if (n !== hovered) { hovered = n; cv.classList.toggle("point", !!n); } }
    return;
  }
  pts.set(e.pointerId, [e.offsetX, e.offsetY]);
  if (pinch && pts.size === 2) {
    const [a, b] = [...pts.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
    zoomAt(d / (pinch.d || d), (a[0] + b[0]) / 2, (a[1] + b[1]) / 2); pinch.d = d; dismissHint(); return;
  }
  if (!drag) return;
  const dx = e.offsetX - drag.x, dy = e.offsetY - drag.y;
  drag.moved = Math.max(drag.moved, Math.hypot(dx, dy));
  if (drag.moved < 5) return;
  dismissHint();
  if (drag.node) { const [wx, wy] = toWorld(e.offsetX, e.offsetY); drag.node.x = wx; drag.node.y = wy; alpha = Math.max(alpha, .25); }
  else { cam.x = drag.cx - dx / cam.k; cam.y = drag.cy - dy / cam.k; }
});
const up = e => {
  pts.delete(e.pointerId);
  if (pts.size < 2) pinch = null;
  cv.classList.remove("grabbing");
  if (!drag || pts.size) { drag = null; return; }
  const d = drag; drag = null;
  if (d.moved < 6 && performance.now() - d.t < 600) { dismissHint(); d.node ? select(d.node) : unselect(); }
};
cv.addEventListener("pointerup", up);
cv.addEventListener("pointercancel", up);
cv.addEventListener("pointerleave", e => { if (e.pointerType === "mouse" && !pts.size) { hovered = null; cv.classList.remove("point"); } });
cv.addEventListener("wheel", e => { e.preventDefault(); dismissHint(); zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? .01 : .0016)), e.offsetX, e.offsetY); }, { passive: false });
cv.addEventListener("dblclick", e => { if (!hit(e.offsetX, e.offsetY)) fit(); });

root.addEventListener("click", e => {
  const b = e.target.closest("[data-a],[data-id],[data-g]");
  if (!b) return;
  if (b.dataset.id) { const n = byId.get(b.dataset.id); if (n) { if (!visible(n)) { show.add(n.g); renderChips(); } select(n); } return; }
  if (b.dataset.g) { const g = b.dataset.g; show.has(g) ? show.delete(g) : show.add(g); if (selected && !visible(selected)) unselect(); alpha = Math.max(alpha, .3); renderChips(); return; }
  const a = b.dataset.a;
  if (a === "close") close();
  else if (a === "in") zoomAt(1.35);
  else if (a === "out") zoomAt(1 / 1.35);
  else if (a === "fit") fit();
  else if (a === "unselect") unselect();
  else if (a === "retry") { msg.hidden = true; load(); }
  else if (a === "obsidian") openObsidian(b);
});
// Keys while the map is open. An approval card (#ok) always comes first: then nothing here answers.
addEventListener("keydown", e => {
  if (!open || !document.getElementById("ok")?.hidden) return;
  const typing = e.target === input;
  if (e.key === "Escape") { e.stopImmediatePropagation(); if (typing && input.value) { input.value = ""; runSearch(); } else if (!sugg.hidden) sugg.hidden = true; else if (selected) unselect(); else close(); return; }
  if (typing) return;
  if (e.key === "/" || (e.key === "f" && (e.metaKey || e.ctrlKey))) { e.preventDefault(); input.focus(); }
  else if (e.key === "+" || e.key === "=") zoomAt(1.25);
  else if (e.key === "-") zoomAt(1 / 1.25);
  else if (e.key === "0") fit();
  if (e.code === "Space") e.stopImmediatePropagation();   // the page's "talk" key stays off while the map is open
}, true);

// ---------------------------------------------------------------- search and filters
let sIdx = 0, sList = [];
function runSearch() {
  query = input.value.trim().toLowerCase();
  matches = new Set();
  if (!query) { sugg.hidden = true; return; }
  const score = n => { const a = n.name.toLowerCase(), b = label(n).toLowerCase(); return a.startsWith(query) || b.startsWith(query) ? 0 : a.includes(query) || b.includes(query) ? 1 : 9; };
  sList = nodes.filter(n => score(n) < 9).sort((a, b) => score(a) - score(b) || b.d - a.d).slice(0, 8);
  matches = new Set(sList);
  sIdx = 0;
  sugg.innerHTML = sList.length ? sList.map((n, i) => `<li role="option" data-id="${esc(n.id)}" class="${i ? "" : "on"}" style="--c:${COLOR[n.g]}"><span class="mem-dot"></span>${esc(label(n))}<small>${ONE[n.g]}</small></li>`).join("")
    : `<li class="none">Nothing called “${esc(input.value.trim())}” yet</li>`;
  sugg.hidden = document.activeElement !== input;
}
input.addEventListener("input", runSearch);
input.addEventListener("focus", () => { if (input.value) runSearch(); });
input.addEventListener("blur", () => setTimeout(() => { sugg.hidden = true; }, 150));
input.addEventListener("keydown", e => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault(); if (!sList.length) return;
    sIdx = (sIdx + (e.key === "ArrowDown" ? 1 : -1) + sList.length) % sList.length;
    sugg.querySelectorAll("li").forEach((li, i) => li.classList.toggle("on", i === sIdx));
  } else if (e.key === "Enter" && sList[sIdx]) { const n = sList[sIdx]; sugg.hidden = true; input.blur(); if (!visible(n)) { show.add(n.g); renderChips(); } select(n); }
});
sugg.addEventListener("pointerdown", e => e.preventDefault());   // keep focus so the click lands

function renderChips() {
  const count = g => nodes.filter(n => n.g === g).length;
  $(".mem-chips").innerHTML = ["person", "app", "day", "note"].filter(g => count(g) || g !== "note")
    .map(g => `<button class="mem-chip" data-g="${g}" aria-pressed="${show.has(g)}" style="--c:${COLOR[g]}"><i></i>${NAME[g]} <em>${count(g)}</em></button>`).join("");
}
function renderCount() {
  $('[data-r="count"]').textContent = `${nodes.length} ${nodes.length === 1 ? "memory" : "memories"} · ${links.length} links${total > nodes.length ? ` · showing the ${nodes.length} most active of ${total}` : ""}`;
}

// ---------------------------------------------------------------- the note panel
let noteFor = "";
async function select(n) {
  selected = n; hovered = null;
  panel.classList.add("on"); root.classList.add("panel-on"); panel.setAttribute("aria-hidden", "false");
  flyTo(n.x, n.y, clampK(Math.max(cam.k, 1.2)));
  const head = panel.querySelector(".mem-ph");
  head.style.setProperty("--c", COLOR[n.g]);
  head.querySelector(".mem-kind").innerHTML = `<span class="mem-dot" style="--c:${COLOR[n.g]}"></span>${ONE[n.g]}`;
  head.querySelector("h2").textContent = longName(n);
  // When it last happened: the newest day it is linked to (the file's own time changes whenever J.A.S.S.I starts).
  const days = [...n.adj].filter(m => m.g === "day" && dayDate(m.name)).sort((a, b) => b.name.localeCompare(a.name));
  const links = `${n.adj.size} ${n.adj.size === 1 ? "link" : "links"}`;
  head.querySelector("p").textContent = n.g === "day" ? `${links} · ${[...n.adj].filter(m => m.g === "person").length} people`
    : days.length ? `${links} · last seen ${label(days[0])}` : `${links} · edited ${ago(n.t)}`;
  const near = [...n.adj].sort((a, b) => b.d - a.d);
  const nearHtml = near.length ? `<h4>Connected to</h4><div class="mem-near">${near.slice(0, 30).map(m => `<button data-id="${esc(m.id)}" style="--c:${COLOR[m.g]}"><span class="mem-dot"></span>${esc(label(m))}</button>`).join("")}${near.length > 30 ? `<small>+${near.length - 30} more</small>` : ""}</div>` : "";
  const body = panel.querySelector(".mem-pb");
  body.innerHTML = nearHtml + `<h4>Note</h4><div class="mem-note"><p style="color:var(--dim)">Loading…</p></div>`;
  body.scrollTop = 0;
  panel.querySelector(".mem-pf").innerHTML = "";
  noteFor = n.id;
  try {
    const r = await fetch(`/api/memory/note?id=${encodeURIComponent(n.id)}`, { cache: "no-store" });
    const d = r.ok ? await r.json() : null;
    if (noteFor !== n.id) return;
    body.querySelector(".mem-note").innerHTML = d ? markdown(d.text, n) : `<p>This note couldn't be opened.</p>`;
    panel.querySelector(".mem-pf").innerHTML = RELAY ? `<small>Open Obsidian on your computer to edit this note.</small>`
      : `<button class="mem-act" data-a="obsidian">Open in Obsidian</button><small data-r="said"></small>`;
  } catch {
    if (noteFor === n.id) body.querySelector(".mem-note").innerHTML = `<p>Can't reach ${RELAY ? "your computer" : "J.A.S.S.I"} right now.</p>`;
  }
}
function unselect() {
  selected = null; noteFor = "";
  panel.classList.remove("on"); root.classList.remove("panel-on"); panel.setAttribute("aria-hidden", "true");
}
async function openObsidian(b) {
  if (!selected) return;
  const said = panel.querySelector('[data-r="said"]');
  b.disabled = true;
  try {
    const r = await (await fetch("/api/memory/open", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: selected.id }) })).json();
    if (said) said.textContent = r.say || "";
    if (r.install) native?.openExternal ? native.openExternal(r.install) : window.open(r.install, "_blank", "noopener");
  } catch { if (said) said.textContent = "Couldn't reach J.A.S.S.I."; }
  b.disabled = false;
}

// A small, safe markdown: headings, lists, bold, code and [[links]] that jump to their dot. Everything is escaped first.
function markdown(text, n) {
  let t = String(text || "").replace(/\r/g, "");
  t = t.replace(/^---\n[\s\S]*?\n---\n?/, "").replace(/<!--[\s\S]*?-->/g, "");
  const lines = t.split("\n");
  if (lines.findIndex(l => l.trim()) >= 0 && /^#\s+/.test(lines.find(l => l.trim())) && lines.find(l => l.trim()).replace(/^#\s+/, "").trim() === n.name) lines.splice(lines.findIndex(l => l.trim()), 1);
  const names = new Map(); for (const m of nodes) { names.set(m.id.toLowerCase(), m); if (!names.has(m.name.toLowerCase())) names.set(m.name.toLowerCase(), m); }
  const inline = s => esc(s)
    .replace(/\[\[([^\]|#^]+)(?:[#^][^\]|]*)?(?:\|([^\]]*))?\]\]/g, (_, id, alias) => {
      const m = names.get(id.trim().toLowerCase()) || names.get(id.trim().split("/").pop().toLowerCase());
      const show = alias || (m ? label(m) : id);
      return m ? `<button class="lk" data-id="${esc(m.id)}" style="--c:${COLOR[m.g]}">${show}</button>` : `<span class="ghost-lk">${show}</span>`;
    })
    .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>").replace(/`([^`]+)`/g, "<code>$1</code>");
  let html = "", list = false;
  for (const raw of lines) {
    const l = raw.trimEnd();
    const li = /^\s*[-*]\s+(.*)$/.exec(l), h = /^(#{1,3})\s+(.*)$/.exec(l);
    if (!li && list) { html += "</ul>"; list = false; }
    if (li) { if (!list) { html += "<ul>"; list = true; } html += `<li>${inline(li[1])}</li>`; }
    else if (h) html += `<h${h[1].length + 1 > 3 ? 3 : h[1].length + 1}>${inline(h[2])}</h${h[1].length + 1 > 3 ? 3 : h[1].length + 1}>`;
    else if (l.trim()) html += `<p>${inline(l)}</p>`;
  }
  if (list) html += "</ul>";
  return html || `<p style="color:var(--dim)">This note is empty.</p>`;
}

// ---------------------------------------------------------------- open and close
function openMemory() {
  if (open) return;
  open = true; root.hidden = false;
  if (LS.get("jassi.mem.hint")) hint.classList.add("gone");
  resize(); requestAnimationFrame(() => root.classList.add("on"));
  load(); clearInterval(poller); poller = setInterval(() => { if (!document.hidden) load(); }, POLL);
  go();
  setTimeout(() => (innerWidth > 900 ? input : $(".mem-back")).focus({ preventScroll: true }), 50);
}
function close() {
  if (!open) return;
  open = false; clearInterval(poller); unselect(); input.value = ""; runSearch();
  root.classList.remove("on");
  setTimeout(() => { if (!open) root.hidden = true; }, 360);
  document.getElementById("btn-memory")?.focus({ preventScroll: true });
}
addEventListener("resize", () => { if (open) resize(); });
document.addEventListener("visibilitychange", () => { if (!document.hidden && open) { load(); go(); } });

const btn = document.getElementById("btn-memory");
if (btn) btn.onclick = openMemory;
export { openMemory, close as closeMemory };
