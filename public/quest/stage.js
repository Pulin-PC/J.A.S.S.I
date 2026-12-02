// What floats in the room, and what your hands can do to it:
//   · the memory ball: pull it apart with both hands and it opens into the exploded map (./graph.js)
//   · a dot: pinch it and a long panel opens beside you with that memory's text, and J.A.S.S.I reads it out
//   · the bin: pinch a dot, drag it there and let go, and it is set aside (hidden, not deleted); pinch the bin to bring all back
//   · J.A.S.S.I's figure, standing to your left, speaking (./figure.js)
// It knows nothing about the headset or the page: public/quest/room.js feeds it "where the head and hands are" each
// frame and asks it to draw once per eye. On a flat screen the mouse stands in for a hand.
//
// Dots, lines and the figure are light added on top of the real room, so they never hide it. Only the panels are solid.
import { TAU, clamp, sstep, dist, mid, add, sub, mulS, dot3, norm, len, rightOf, mul4, program, GROUPS } from "./kit.js";
import { makeGraph } from "./graph.js";
import { makeFigure } from "./figure.js";
import { makeQuads, makeCard, drawNote, drawCaption, drawBinSign } from "./cards.js";

const R = 0.16;                                   // the ball's radius in metres at size 1
const CYAN = [0.27, 0.93, 1.0], AMBER = [1.0, 0.71, 0.28], VIOLET = [0.69, 0.55, 1.0], WHITE = [0.87, 0.99, 1.0];
const TIP = new Set([4, 9, 14, 19, 24]);          // thumb, index, middle, ring, little fingertip
const parentOf = i => (i === 1 || i === 5 || i === 10 || i === 15 || i === 20 ? 0 : i - 1);
const PANEL_W = .18, PANEL_H = .36, PANEL_PX = 1440 / (PANEL_H * 2);   // half the panel's size in metres; canvas pixels per metre

// One soft dot: a wide halo with a hot centre. Colour is added to the room behind it.
const FRAG = `#version 300 es
precision mediump float;
in vec4 vCol; out vec4 o;
void main() {
  float d = length(gl_PointCoord - .5) * 2.;
  float halo = smoothstep(1., 0., d); halo *= halo;
  float core = smoothstep(.42, 0., d);
  float a = (halo * .7 + core * .9) * vCol.a;
  o = vec4(vCol.rgb * a, a * .45);
}`;

// The ball is worked out on the graphics chip from a direction and three random numbers per dot, so thousands of
// dots cost nothing per frame. Four layers: a breathing shell, a bright core, three comet rings, and slow dust.
const ORB_VERT = `#version 300 es
precision highp float;
layout(location=0) in vec3 aDir;
layout(location=1) in vec4 aSeed;                 // x, y, z: random 0..1 · w: layer
uniform mat4 uVP; uniform vec3 uPos;
uniform float uScale, uTime, uForm, uPx, uEnergy, uR, uFade;
out vec4 vCol;
const float TAU = 6.2831853;
mat3 rotY(float a) { float c = cos(a), s = sin(a); return mat3(c, 0., -s, 0., 1., 0., s, 0., c); }
mat3 rotX(float a) { float c = cos(a), s = sin(a); return mat3(1., 0., 0., 0., c, s, 0., -s, c); }
void main() {
  float layer = aSeed.w, t = uTime, size, alpha; vec3 p, col;
  if (layer < .5) {                               // shell: a skin of light that breathes, and ripples when held
    vec3 d = rotY(t * .18) * aDir;
    float wob = .07 * sin(dot(d, vec3(5.1, 3.7, 4.3)) + t * 1.3 + aSeed.x * TAU) + .05 * sin(d.y * 9. - t * 1.9);
    p = d * (1. + wob * (1. + uEnergy * 1.6));
    col = mix(vec3(${CYAN}), vec3(${VIOLET}), smoothstep(.25, -.95, d.y) * .85);
    size = mix(.009, .021, aSeed.y);
    alpha = (.45 + .4 * sin(t * 2.1 + aSeed.z * TAU) + uEnergy * .15) * .6;
  } else if (layer < 1.5) {                       // core: the bright heart
    float r = .34 * sqrt(aSeed.x) * (1. + .12 * sin(t * 3.1 + aSeed.y * TAU) + uEnergy * .3);
    p = rotY(-t * .5) * aDir * r;
    col = vec3(${WHITE}); size = mix(.012, .03, aSeed.z); alpha = .3;
  } else if (layer < 2.5) {                       // rings: three tilted orbits, each with a comet running round it
    float k = floor(aSeed.z * 2.999), a = aSeed.x * TAU;
    vec3 q = vec3(cos(a), (aSeed.y - .5) * .03, sin(a)) * (1.42 + k * .15);
    p = rotY(k * 2.1 + t * .07) * rotX(.45 + k * .52) * q;
    float comet = pow(fract(aSeed.x - t * (.11 + k * .035)), 7.);
    col = mix(vec3(${AMBER}), vec3(${WHITE}), comet * .6);
    size = .006 + .016 * comet; alpha = .1 + .9 * comet;
  } else {                                        // dust: a faint, slow halo
    vec3 d = rotY(t * .05 + aSeed.x) * aDir;
    p = d * (1.75 + aSeed.y * 1.5 + .1 * sin(t * .7 + aSeed.z * TAU));
    col = vec3(${CYAN}); size = .005 + .008 * aSeed.z;
    alpha = .22 * (.5 + .5 * sin(t * 1.3 + aSeed.x * 40.));
  }
  // it forms from a single point of light: each dot leaves a little later than the last and spirals out
  float delay = aSeed.y * .4, g = clamp((uForm - delay) / (1. - delay), 0., 1.);
  g = 1. - pow(1. - g, 3.);
  p = rotY((1. - g) * 2.6) * p * g;
  gl_Position = uVP * vec4(uPos + p * uR * uScale, 1.);
  float w = max(gl_Position.w, .01);
  gl_PointSize = clamp(size * mix(1., uScale, .55) * uPx / w, 1., 72.);
  alpha *= smoothstep(.06, .28, w) * uFade;       // dots about to touch your eyes fade instead of flaring; opened, the ball thins away
  vCol = vec4(col, alpha * (.25 + .75 * g));
}`;

const PTS_VERT = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos; layout(location=1) in vec4 aCol; layout(location=2) in float aSize;
uniform mat4 uVP; uniform float uPx;
out vec4 vCol;
void main() {
  gl_Position = uVP * vec4(aPos, 1.);
  float w = max(gl_Position.w, .01);
  gl_PointSize = clamp(aSize * uPx / w, 1., 72.);
  vCol = vec4(aCol.rgb, aCol.a * smoothstep(.04, .16, w));
}`;

export function makeStage(gl, { cue = () => {}, voice = null, getNote = async () => null } = {}) {
  const orbProg = program(gl, ORB_VERT, FRAG), ptsProg = program(gl, PTS_VERT, FRAG);

  // ---- the ball's dots: a direction and three random numbers each
  const LAYERS = [[0, 3200], [1, 520], [2, 780], [3, 520]];
  const N = LAYERS.reduce((s, l) => s + l[1], 0), orbData = new Float32Array(N * 7);
  let o = 0;
  for (const [layer, n] of LAYERS) for (let i = 0; i < n; i++) {
    let x, y, z;
    if (layer === 0) { y = 1 - 2 * (i + .5) / n; const r = Math.sqrt(1 - y * y), a = i * 2.39996323; x = Math.cos(a) * r; z = Math.sin(a) * r; }   // evenly spread (a sunflower spiral)
    else { y = Math.random() * 2 - 1; const r = Math.sqrt(1 - y * y), a = Math.random() * TAU; x = Math.cos(a) * r; z = Math.sin(a) * r; }
    orbData.set([x, y, z, Math.random(), Math.random(), Math.random(), layer], o); o += 7;
  }
  const orbVao = gl.createVertexArray(); gl.bindVertexArray(orbVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, orbData, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
  gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);

  // ---- loose dots that change every frame: the map's dots, fingertips, the bin, sparks
  const MAX = 7000, dyn = new Float32Array(MAX * 8);
  const dynVao = gl.createVertexArray(); gl.bindVertexArray(dynVao);
  const dynBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, dynBuf); gl.bufferData(gl.ARRAY_BUFFER, dyn.byteLength, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 32, 0);
  gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 32, 12);
  gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 32, 28);
  gl.bindVertexArray(null);
  let count = 0, front = 0;
  const dot = (p, c, a, size) => { if (count >= MAX) return; const k = count * 8; dyn[k] = p[0]; dyn[k + 1] = p[1]; dyn[k + 2] = p[2]; dyn[k + 3] = c[0]; dyn[k + 4] = c[1]; dyn[k + 5] = c[2]; dyn[k + 6] = a; dyn[k + 7] = size; count++; };
  const late = [];                                // your hands: drawn last, so they show in front of the panel
  const handDot = (p, c, a, size) => late.push(p, c, a, size);

  const SPARKS = 320, sparks = [];
  const burst = (at, n, col, speed) => {
    for (let i = 0; i < n; i++) {
      const y = Math.random() * 2 - 1, r = Math.sqrt(1 - y * y), a = Math.random() * TAU, v = speed * (.25 + Math.random() * .75), life = .35 + Math.random() * .55;
      if (sparks.length >= SPARKS) sparks.shift();
      sparks.push({ p: [...at], v: [Math.cos(a) * r * v, y * v + .08, Math.sin(a) * r * v], life, life0: life, col });
    }
  };

  const graph = makeGraph(gl, { dot }), fig = makeFigure(gl), quads = makeQuads(gl);
  const panelCard = makeCard(gl, 720, 1440), capCard = makeCard(gl, 1024, 224), binCard = makeCard(gl, 512, 128);
  drawBinSign(binCard, 0);

  const orb = { pos: [0, 1.25, -0.9], tPos: [0, 1.25, -0.9], scale: 1, tScale: 1, form: 0, energy: 0 };
  const frame = { right: [1, 0, 0], toUser: [0, 0, 1] };
  const bin = { pos: [.46, .9, -.6], heat: 0, want: 0 };
  const panel = { node: -1, on: 0, pos: [.5, 1.4, -.8], right: [1, 0, 0], normal: [0, 0, 1], scroll: 0, max: 0, drawn: -1 };
  const cap = { text: "", a: 0, hold: 0 };
  const hand = [{ on: false }, { on: false }, { on: false }];
  const hover = new Set();
  let time = 0, placed = false, grab = null, two = null, press = null, drag = null, selected = -1, picked = 0, hot = false, mousePanel = false, head = { pos: [0, 1.5, 0], fwd: [0, 0, -1] };

  /** Put everything in front of the person: the ball ahead, J.A.S.S.I to the left, the bin low on the right. */
  function place(h) {
    const f = norm([h.fwd[0], 0, h.fwd[2]]), r = [-f[2], 0, f[0]], at = (fw, rt, y) => [h.pos[0] + f[0] * fw + r[0] * rt, y, h.pos[2] + f[2] * fw + r[2] * rt];
    orb.pos = at(.9, 0, Math.max(.75, h.pos[1] - .25)); orb.tPos = [...orb.pos]; orb.scale = orb.tScale = 1; orb.form = 0;
    frame.right = r; frame.toUser = [-f[0], 0, -f[2]];
    const stand = at(1.3, -.8, Math.max(.9, h.pos[1] - .2));
    fig.place(stand, Math.atan2(h.pos[0] - stand[0], h.pos[2] - stand[2]));
    bin.pos = at(.62, .46, Math.max(.55, h.pos[1] - .62));
    placed = true; grab = two = press = drag = null; selected = -1; panel.node = -1; panel.on = 0;
    graph.reset(); drawBinSign(binCard, 0);
  }

  // ---- the panel beside you
  const paint = () => { if (panel.node < 0) return; const n = graph.nodes[panel.node]; panel.max = drawNote(panelCard, n, n.note, panel.scroll); panel.scroll = Math.min(panel.scroll, panel.max); panel.drawn = panel.scroll; };
  const scrollTo = y => { panel.scroll = clamp(y, 0, panel.max); if (Math.abs(panel.scroll - panel.drawn) >= 6) paint(); };
  function openPanel(i) {
    const to = sub(panel.pos, head.pos), far = len(to), f = norm([head.fwd[0], 0, head.fwd[2]]);
    if (panel.node < 0 || far > 1.5 || far < .35 || dot3(norm([to[0], 0, to[2]]), f) < .5) {   // not open, or you have turned or walked away from it: bring it to you
      const r = [-f[2], 0, f[0]];
      panel.pos = [head.pos[0] + f[0] * .72 + r[0] * .44, Math.max(.8, head.pos[1] - .1), head.pos[2] + f[2] * .72 + r[2] * .44];
      panel.normal = norm([head.pos[0] - panel.pos[0], 0, head.pos[2] - panel.pos[2]]);
      panel.right = rightOf(panel.normal);
      panel.on = Math.min(panel.on, .2);
    }
    panel.node = i; panel.scroll = 0; paint();
  }
  const closePanel = () => { panel.node = -1; selected = -1; voice?.stop(); cue("drop"); };

  // ---- what J.A.S.S.I says
  const lineFor = n => n.note?.say || `${n.note?.title || n.name}.${n.note?.entries ? ` ${n.note.entries} ${n.note.entries === 1 ? "entry" : "entries"}.` : ""}`;
  function greeting(name) {
    const days = graph.nodes.filter(n => n.kind === "day").length, bad = graph.nodes.filter(n => n.alert === 2).length;
    return `Welcome back${name ? ", " + name : ""}. ${days ? `I've kept the last ${days} days here.` : `I have ${graph.nodes.length} memories here.`} `
      + (bad ? `${bad === 1 ? "One thing needs" : bad + " things need"} your attention. Pull the ball apart with both hands, and find the red dot.` : "Everything went through. Pull the ball apart with both hands to look around.");
  }
  /** The lines most likely to be asked for first (the greeting, the trouble and what it is tied to), to fetch ahead. */
  function lines(name) {
    const out = [greeting(name)];
    for (const n of graph.nodes) if (n.alert === 2) { out.push(lineFor(n)); for (const k of graph.near(n.i).keys()) out.push(lineFor(graph.nodes[k])); }
    return [...new Set(out)].slice(0, 16);
  }

  function select(i) {
    const n = graph.nodes[i], mine = ++picked;
    selected = i; cue("grab"); burst(n.cur, 20, GROUPS[n.kind].rgb, .32);
    openPanel(i);
    Promise.resolve(n.note || getNote(n.id).then(raw => graph.setNote(n.id, raw)).catch(() => null)).then(() => {
      if (mine !== picked || panel.node !== i) return;
      paint(); voice?.say(lineFor(n));
    });
  }
  function setAside(i) {
    graph.hide(i); cue("drop"); burst(bin.pos, 30, VIOLET, .42);
    if (selected === i) { selected = -1; panel.node = -1; voice?.stop(); }
    drawBinSign(binCard, graph.hiddenCount());
  }
  function bringBack() {
    if (!graph.hiddenCount()) return;
    graph.restoreAll(); cue("stretch"); burst(bin.pos, 46, CYAN, .9); drawBinSign(binCard, 0);
  }

  // ---- what a hand (or the mouse) is pointing at: the panel first (it is in front), then the bin, then a dot
  const overBin = p => { const to = sub(bin.pos, p.origin), t = dot3(to, p.dir); return (t > 0 && len(sub(to, mulS(p.dir, t))) / t < .11) || dist(p.point, bin.pos) < .16; };
  function pointedAt(p) {
    if (panel.node >= 0 && panel.on > .5) {
      const d = dot3(p.dir, panel.normal);
      if (d < -1e-4) {
        const t = dot3(sub(panel.pos, p.origin), panel.normal) / d;
        if (t > 0) { const at = sub(add(p.origin, mulS(p.dir, t)), panel.pos), u = dot3(at, panel.right) / PANEL_W, v = at[1] / PANEL_H; if (Math.abs(u) <= 1 && Math.abs(v) <= 1) return { panel: true, v, node: -1 }; }
      }
    }
    if (overBin(p)) return { bin: true, node: -1 };
    if (graph.ready && orb.scale > 1.5) { const i = graph.pick(p.origin, p.dir, p.tol); if (i >= 0) return { node: i }; }
    return null;
  }

  function update(dt, input) {
    dt = Math.max(0, Math.min(dt, 0.05)); time += dt;
    if (input.head) head = input.head;
    if (!placed) place(head);
    orb.form = Math.min(1, orb.form + dt / 2.4);
    count = 0; late.length = 0;

    // ---- hands: read each pinch (thumb tip meets index tip), draw the fingertips
    const ptrs = [];
    for (let i = 0; i < 2; i++) {
      const h = input.hands?.[i], st = hand[i];
      let on = false, point = null;
      if (h?.joints) {
        const J = h.joints, at = k => [J[k * 16 + 12], J[k * 16 + 13], J[k * 16 + 14]];
        const thumb = at(4), index = at(9), d = dist(thumb, index);
        on = st.on ? d < 0.035 : d < 0.018;       // closes easily, has to open clearly: no flicker at the edge
        point = mid(thumb, index);
        for (let k = 0; k < 25; k++) {
          const p = at(k);
          if (TIP.has(k)) handDot(p, k === 4 || k === 9 ? WHITE : CYAN, .85, .013);
          else handDot(p, CYAN, .3, .006);
          if (k > 0) { const q = at(parentOf(k)); handDot([(p[0] * 2 + q[0]) / 3, (p[1] * 2 + q[1]) / 3, (p[2] * 2 + q[2]) / 3], CYAN, .16, .004); handDot([(p[0] + q[0] * 2) / 3, (p[1] + q[1] * 2) / 3, (p[2] + q[2] * 2) / 3], CYAN, .16, .004); }
        }
      } else if (h?.point) { on = !!h.pinch; point = h.point; handDot(point, CYAN, .7, .014); }   // a controller: the trigger is the pinch
      if (point) {
        const p = { slot: i, origin: head.pos, dir: norm(sub(point, head.pos)), point, on, started: on && !st.on, tol: .055 };   // you point by lining your pinch up with a dot, as you see it
        if (p.started) { burst(point, 22, CYAN, .45); cue("pinch"); }
        if (on) handDot(point, WHITE, .95, .03 + .006 * Math.sin(time * 18));
        st.last = p; ptrs.push(p);
      } else if (st.on && st.last) ptrs.push({ ...st.last, on: false, started: false });   // the hand left the cameras' view: that ends its pinch
      st.on = on;
    }
    if (input.pointer) {                          // on a flat screen the mouse is a hand: point with it, press to pinch
      const m = input.pointer, st = hand[2];
      ptrs.push({ slot: 2, origin: m.origin, dir: m.dir, point: add(m.origin, mulS(m.dir, .5)), on: !!m.down, started: !!m.down && !st.on, tol: .03, mouse: true });
      st.on = !!m.down;
    }

    hover.clear(); hot = false;
    for (const p of ptrs) {
      p.hit = two || grab || (press && press.slot !== p.slot) || (press && press.slot === p.slot && !press.bin && !press.panel) ? null : pointedAt(p);
      if (p.hit) { hot = true; if (p.hit.node >= 0) hover.add(p.hit.node); }
      if (p.mouse) mousePanel = !!p.hit?.panel;
    }
    if (press) hot = true;

    // ---- two hands pinching: pull apart to open the map, push together to close it, move together to carry it
    const hands = ptrs.filter(p => p.on && !p.mouse);
    bin.want = 0;
    if (hands.length === 2) {
      const a = hands[0].point, b = hands[1].point, d = Math.max(dist(a, b), 0.02), m = mid(a, b);
      if (!two) { two = { d0: d, s0: orb.tScale, m0: m, p0: [...orb.tPos] }; grab = press = drag = null; cue("stretch"); }
      orb.tScale = clamp(two.s0 * d / two.d0, 0.5, 7);
      orb.tPos = add(two.p0, sub(m, two.m0));
      for (let k = 1; k < 16; k++) { const t = k / 16, w = .5 + .5 * Math.sin(time * 9 - t * 14); handDot([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t], AMBER, .25 + .5 * w, .006 + .005 * w); }
    } else {
      if (two) { two = null; cue("drop"); }
      for (const p of ptrs) {
        if (!p.started || press || grab) continue;
        const h = p.hit;
        if (h?.node >= 0) press = { slot: p.slot, node: h.node, p0: [...p.point], d0: [...p.dir], range: Math.max(.25, dot3(sub(graph.nodes[h.node].cur, p.origin), p.dir)), drag: false, over: false };
        else if (h?.panel) press = { slot: p.slot, panel: true, p0: [...p.point], s0: panel.scroll, v: h.v, moved: false };
        else if (h?.bin) press = { slot: p.slot, bin: true };
        else if (!p.mouse && dist(p.point, orb.pos) < Math.min(R * orb.scale + .12, .5)) { grab = { slot: p.slot, off: sub(orb.tPos, p.point) }; cue("grab"); burst(p.point, 20, AMBER, .55); }
      }
      if (press) {
        const p = ptrs.find(x => x.slot === press.slot);
        if (!p) press = drag = null;
        else if (press.node >= 0) {
          // a pinch that stays put picks the dot; a pinch that moves carries it
          if (!press.drag && p.on && (p.mouse ? 1 - dot3(p.dir, press.d0) > .0005 : dist(p.point, press.p0) > .045)) { press.drag = true; cue("grab"); }
          if (press.drag) {
            press.over = overBin(p); bin.want = press.over ? 1 : .35;
            drag = { i: press.node, pos: press.over ? [bin.pos[0], bin.pos[1] + .1, bin.pos[2]] : add(p.origin, mulS(p.dir, press.range)) };
          }
          if (!p.on) {
            if (!press.drag) select(press.node); else if (press.over) setAside(press.node); else cue("drop");
            press = drag = null;
          }
        } else if (press.panel) {
          const dy = p.mouse ? 0 : p.point[1] - press.p0[1];
          if (Math.abs(dy) > .012) press.moved = true;
          if (press.moved) scrollTo(press.s0 + dy * PANEL_PX);                // drag up to read on, like paper under your fingers
          if (!p.on) { if (!press.moved && press.v > .82) closePanel(); press = null; }
        } else if (press.bin && !p.on) { if (p.hit?.bin) bringBack(); press = null; }
      }
      if (grab) {
        const p = ptrs.find(x => x.slot === grab.slot && x.on);
        if (p) orb.tPos = add(p.point, grab.off); else { grab = null; cue("drop"); burst(orb.pos, 16, VIOLET, .3 * orb.scale); }
      }
    }

    // ---- everything follows smoothly rather than snapping
    const k = 1 - Math.exp(-dt * 14), k6 = 1 - Math.exp(-dt * 6), held = grab || two ? 1 : 0;
    for (let i = 0; i < 3; i++) orb.pos[i] += (orb.tPos[i] - orb.pos[i]) * k;
    orb.scale += (orb.tScale - orb.scale) * k;
    orb.energy += (held - orb.energy) * k6;
    bin.heat += (bin.want - bin.heat) * k6;
    panel.on += ((panel.node >= 0 ? 1 : 0) - panel.on) * (1 - Math.exp(-dt * 9));

    // ---- J.A.S.S.I: the figure moves with its own voice, and the words show under it
    const loud = voice ? voice.tick() : 0, speaking = !!voice?.speaking;
    fig.update(dt, { level: loud, speaking, eye: head.pos });
    if (voice && speaking && voice.line !== cap.text) { cap.text = voice.line; drawCaption(capCard, cap.text); }
    cap.hold = speaking ? 1.3 : cap.hold - dt;
    cap.a += ((cap.hold > 0 ? 1 : 0) - cap.a) * k6;

    graph.update(dt, { center: orb.pos, scale: orb.scale, right: frame.right, toUser: frame.toUser, time, head: head.pos, hover, selected, drag, bin: bin.pos });

    // ---- a thread of light from your pinch to the dot you are pointing at
    for (const p of ptrs) if (!p.mouse && p.hit?.node >= 0) { const to = graph.nodes[p.hit.node].cur; for (let j = 1; j < 9; j++) { const t = j / 9; handDot([p.point[0] + (to[0] - p.point[0]) * t, p.point[1] + (to[1] - p.point[1]) * t, p.point[2] + (to[2] - p.point[2]) * t], CYAN, .1 + .3 * t, .004); } }

    // ---- the bin: a small whirlpool of light, hotter when a dot is held over it
    const full = graph.ready ? graph.hiddenCount() : 0, bc = bin.heat > .5 ? AMBER : VIOLET, spin = time * (1.1 + bin.heat * 3.5);
    for (let j = 0; j < 64; j++) {
      const h = j / 64, a = j * 2.39996 + spin * (1.6 - h), r = .03 + .085 * h * h + .012 * bin.heat;
      dot([bin.pos[0] + Math.cos(a) * r, bin.pos[1] - .05 + h * .13, bin.pos[2] + Math.sin(a) * r], h > .7 ? bc : CYAN, (.22 + .5 * h) * (.7 + .3 * bin.heat), .005 + .005 * h);
    }
    for (let j = 0; j < 40; j++) { const a = j / 40 * TAU - time * .4, r = .118 + .01 * bin.heat; dot([bin.pos[0] + Math.cos(a) * r, bin.pos[1] + .085, bin.pos[2] + Math.sin(a) * r], bc, .35 + .5 * bin.heat + (full ? .15 : 0), .006); }
    for (let j = 0; j < Math.min(full, 12); j++) { const a = j * 2.1 + time * 1.3; dot([bin.pos[0] + Math.cos(a) * .045, bin.pos[1] + .01 + .02 * Math.sin(time * 2 + j), bin.pos[2] + Math.sin(a) * .045], AMBER, .8, .012); }

    // ---- sparks: fly out, slow down, fade
    const slow = Math.exp(-dt * 3.2);
    for (let i = sparks.length - 1; i >= 0; i--) {
      const s = sparks[i]; s.life -= dt;
      if (s.life <= 0) { sparks.splice(i, 1); continue; }
      for (let j = 0; j < 3; j++) { s.v[j] *= slow; s.p[j] += s.v[j] * dt; }
      const a = s.life / s.life0; dot(s.p, s.col, a * a, .004 + .009 * a);
    }
    front = count;
    for (let i = 0; i < late.length; i += 4) dot(late[i], late[i + 1], late[i + 2], late[i + 3]);
    gl.bindBuffer(gl.ARRAY_BUFFER, dynBuf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, dyn, 0, count * 8);
  }

  const VP = new Float32Array(16);
  /** Draw once for one eye (or once for the preview on a flat screen). `eye` is where that eye is in the room. */
  function draw(proj, view, viewportHeight, eye = head.pos) {
    mul4(VP, proj, view);
    const px = proj[5] * viewportHeight * 0.5;    // how many pixels one metre covers at one metre away
    gl.disable(gl.DEPTH_TEST); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(orbProg.p);
    gl.uniformMatrix4fv(orbProg.u.uVP, false, VP); gl.uniform3fv(orbProg.u.uPos, orb.pos);
    gl.uniform1f(orbProg.u.uScale, Math.min(orb.scale, 2.6)); gl.uniform1f(orbProg.u.uTime, time); gl.uniform1f(orbProg.u.uForm, orb.form);
    gl.uniform1f(orbProg.u.uPx, px); gl.uniform1f(orbProg.u.uEnergy, orb.energy); gl.uniform1f(orbProg.u.uR, R);
    gl.uniform1f(orbProg.u.uFade, 1 - .94 * sstep(1.25, 2.4, orb.scale));
    gl.bindVertexArray(orbVao); gl.drawArrays(gl.POINTS, 0, N);
    graph.draw(VP);
    fig.draw(VP, px, eye);
    const points = (from, n) => { if (n <= 0) return; gl.useProgram(ptsProg.p); gl.uniformMatrix4fv(ptsProg.u.uVP, false, VP); gl.uniform1f(ptsProg.u.uPx, px); gl.bindVertexArray(dynVao); gl.drawArrays(gl.POINTS, from, n); };
    points(0, front);

    // ---- the solid things: name tags, the bin's sign, J.A.S.S.I's words, the panel
    quads.begin(VP);
    graph.drawTags(quads, head.pos, orb.scale);
    const toMe = at => norm([head.pos[0] - at[0], 0, head.pos[2] - at[2]]);
    { const c = [bin.pos[0], bin.pos[1] + .2, bin.pos[2]], r = rightOf(toMe(c)); quads.draw(binCard.tex, c, mulS(r, .13), [0, .0325, 0], undefined, .9); }
    if (cap.a > .02) { const n = toMe(fig.pos), c = [fig.pos[0] + n[0] * .1, fig.pos[1] - .33, fig.pos[2] + n[2] * .1], r = rightOf(n); quads.draw(capCard.tex, c, mulS(r, .31), [0, .068, 0], undefined, cap.a); }
    if (panel.on > .02) { const s = .92 + .08 * panel.on; quads.draw(panelCard.tex, panel.pos, mulS(panel.right, PANEL_W * s), [0, PANEL_H * s, 0], undefined, panel.on); }
    quads.end();

    gl.blendFunc(gl.ONE, gl.ONE);
    points(front, count - front);
    gl.bindVertexArray(null);
  }

  return {
    orb, graph, figure: fig, update, draw, place, greeting, lines,
    reset: () => { placed = false; },
    setGraph: json => { graph.load(json); },
    setNote: (id, raw) => { const note = graph.setNote(id, raw); if (note && panel.node >= 0 && graph.nodes[panel.node].id === id) paint(); },
    greet: name => { const text = greeting(name); voice?.say(text); return text; },
    /** The mouse wheel: over the panel it scrolls the text, anywhere else it opens or closes the map. */
    wheel: dy => { if (panel.node >= 0 && mousePanel) scrollTo(panel.scroll + dy); else orb.tScale = clamp(orb.tScale * Math.exp(-dy * .0015), .5, 7); },
    get hot() { return hot; },
    get dots() { return N + count + fig.count; },
  };
}
