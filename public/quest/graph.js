// The memory map in 3D: the same notes and links the Memory screen shows (GET /api/memory/graph), laid out as a cloud
// of dots you can pull apart. Closed, it is a small ball. Opened, it becomes an exploded view in front of you: the
// days run round the outside like a ring (today nearest you), and the people, apps and invoices hang inside, tied by
// lines to the days they were used. A dot whose note carries a warning glows red and sends out rings.
//
// It reads; it never changes a note. "Setting a dot aside" only hides it here, until it is brought back.
import { program, TAU, clamp, sstep, mix, GROUPS, RED, RED_CSS, kindOf, shortName, len, rightOf } from "./kit.js";
import { makeCard, drawTag, readNote } from "./cards.js";

const LINE_VERT = `#version 300 es
layout(location=0) in vec3 aPos; layout(location=1) in vec4 aCol;
uniform mat4 uVP; out vec4 vCol;
void main() { gl_Position = uVP * vec4(aPos, 1.); vCol = aCol; }`;
const LINE_FRAG = `#version 300 es
precision mediump float; in vec4 vCol; out vec4 o;
void main() { o = vec4(vCol.rgb * vCol.a, vCol.a * .4); }`;

const SPREAD = 0.2;                               // metres from the middle to the ring of days, at size 1
const WHITE = [0.92, 0.99, 1.0];
const SIZE = { day: .011, person: .017, app: .018, invoice: .018, note: .014 };
const MAX_LINES = 3000, CELL_W = 512, CELL_H = 64, COLS = 4, ROWS = 32;

export function makeGraph(gl, { dot }) {
  const prog = program(gl, LINE_VERT, LINE_FRAG);
  const lines = new Float32Array(MAX_LINES * 14);
  const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
  const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, lines.byteLength, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
  gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);
  gl.bindVertexArray(null);
  const tags = makeCard(gl, CELL_W * COLS, CELL_H * ROWS);

  const G = { nodes: [], links: [], ready: false };
  let adj = [], byId = new Map(), lineCount = 0, spin = 0, tagsDirty = false;

  // ---- where each dot belongs when the map is open (a shape about 2 wide, 1.2 tall and 1 deep; "z" points at you)
  function layout() {
    let s = 7; const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
    const days = G.nodes.filter(n => n.kind === "day").sort((a, b) => (a.id < b.id ? -1 : 1)), m = days.length;
    days.forEach((n, i) => {                      // a tilted ring: the newest day at the front, low; a fortnight ago at the back, high
      const a = ((m - 1 - i) / Math.max(1, m)) * TAU, c = Math.cos(a);
      n.home = [Math.sin(a), -.05 - .42 * c, .42 * c - .08]; n.fixed = true;
    });
    const rest = G.nodes.filter(n => !n.fixed), R = [.72, .42, .3], C = [0, 0, -.08];
    for (const n of rest) { const u = rnd() * TAU, v = Math.acos(2 * rnd() - 1), r = Math.cbrt(rnd()) * .8; n.home = [C[0] + Math.sin(v) * Math.cos(u) * r * R[0], C[1] + Math.cos(v) * r * R[1], C[2] + Math.sin(v) * Math.sin(u) * r * R[2]]; }
    for (let step = 0; step < 260; step++) {
      const heat = .5 * (1 - step / 260) + .05;
      for (const n of rest) {
        let fx = 0, fy = 0, fz = 0;
        for (const o of rest) {                   // dots keep apart
          if (o === n) continue;
          const dx = n.home[0] - o.home[0], dy = (n.home[1] - o.home[1]) * 1.6, dz = (n.home[2] - o.home[2]) * 2, d2 = dx * dx + dy * dy + dz * dz + .002;
          fx += dx / d2 * .012; fy += dy / d2 * .012; fz += dz / d2 * .012;
        }
        let cx = 0, cy = 0, cz = 0, cw = 0;       // and lean toward what they are tied to
        for (const [o, w] of adj[n.i]) { const t = G.nodes[o], k = Math.log(1 + w) * (t.fixed ? .6 : 1.3); cx += t.home[0] * k; cy += t.home[1] * k; cz += t.home[2] * k; cw += k; }
        if (cw) { fx += (cx / cw * .7 - n.home[0]) * .5; fy += (cy / cw * .7 - n.home[1]) * .5; fz += (cz / cw * .7 + C[2] * .3 - n.home[2]) * .5; }
        n.home[0] += clamp(fx, -1, 1) * heat * .2; n.home[1] += clamp(fy, -1, 1) * heat * .2; n.home[2] += clamp(fz, -1, 1) * heat * .2;
        const ex = (n.home[0] - C[0]) / R[0], ey = (n.home[1] - C[1]) / R[1], ez = (n.home[2] - C[2]) / R[2], e = Math.hypot(ex, ey, ez);
        if (e > 1) { n.home[0] = C[0] + ex / e * R[0]; n.home[1] = C[1] + ey / e * R[1]; n.home[2] = C[2] + ez / e * R[2]; }
      }
    }
  }
  const tagOf = n => {
    if (n.cell < 0) return;
    const x = (n.cell % COLS) * CELL_W, y = Math.floor(n.cell / COLS) * CELL_H;
    drawTag(tags.ctx, x, y, CELL_W, CELL_H, n.label, n.alert === 2 ? RED_CSS : GROUPS[n.kind].css);
    n.uv = [x / tags.canvas.width, y / tags.canvas.height, CELL_W / tags.canvas.width, CELL_H / tags.canvas.height];
    tagsDirty = true;
  };

  /** Take the map as the Memory screen gets it: { nodes: [{id, name, g, d}], links: [[a, b, weight]] }. */
  G.load = json => {
    G.nodes = (json?.nodes || []).map((n, i) => ({ id: n.id, name: n.name, g: n.g, d: n.d || 0, i, kind: kindOf(n), label: shortName(n.name), home: [0, 0, 0], cur: null, vis: 0, hidden: false,
      alert: 0, note: null, seed: (i * .61803) % 1, fixed: false, cell: -1, uv: null, hot: false, dim: 1 }));
    G.links = (json?.links || []).filter(l => G.nodes[l[0]] && G.nodes[l[1]]);
    adj = G.nodes.map(() => new Map());
    for (const [a, b, w] of G.links) { adj[a].set(b, w); adj[b].set(a, w); }
    byId = new Map(G.nodes.map(n => [n.id, n]));
    for (const n of G.nodes) n.size = (SIZE[n.kind] || .014) + Math.min(.008, n.d * .0005);
    [...G.nodes].sort((a, b) => (b.kind !== "day") - (a.kind !== "day") || b.d - a.d).slice(0, COLS * ROWS).forEach((n, k) => { n.cell = k; });
    layout();
    G.nodes.forEach(tagOf);
    G.ready = G.nodes.length > 0;
  };
  /** Keep a note's text with its dot (so the panel opens at once), and mark the dot if the note carries a warning. */
  G.setNote = (id, raw) => {
    const n = byId.get(id);
    if (!n || !raw) return null;
    n.note = { ...readNote(raw.text), links: (raw.links?.length || 0) + (raw.backlinks?.length || 0) };
    const alert = n.note.alert ? 2 : n.note.warns ? 1 : 0;
    if (alert !== n.alert) { n.alert = alert; tagOf(n); }
    return n.note;
  };
  G.near = i => adj[i] || new Map();
  G.hide = i => { const n = G.nodes[i]; if (n) n.hidden = true; };
  G.restoreAll = () => { for (const n of G.nodes) n.hidden = false; };
  G.hiddenCount = () => G.nodes.reduce((s, n) => s + (n.hidden ? 1 : 0), 0);
  G.reset = () => { for (const n of G.nodes) { n.cur = null; n.vis = 0; n.hidden = false; } };

  /** The dot this ray points at, or -1. `tol` is how far off (as an angle) still counts. */
  G.pick = (origin, dir, tol) => {
    let best = -1, bestA = 1e9;
    for (const n of G.nodes) {
      if (n.hidden || n.vis < .5 || !n.cur) continue;
      const vx = n.cur[0] - origin[0], vy = n.cur[1] - origin[1], vz = n.cur[2] - origin[2], t = vx * dir[0] + vy * dir[1] + vz * dir[2];
      if (t < .08) continue;
      const off = Math.hypot(vx - dir[0] * t, vy - dir[1] * t, vz - dir[2] * t) / t;
      if (off < Math.max(tol, n.size * 1.4 / t) && off < bestA) { bestA = off; best = n.i; }
    }
    return best;
  };

  let lo = 0;
  const line = (a, b, ca, cb, alA, alB) => {
    if (lineCount >= MAX_LINES) return;
    lines.set([a[0], a[1], a[2], ca[0], ca[1], ca[2], alA, b[0], b[1], b[2], cb[0], cb[1], cb[2], alB], lo); lo += 14; lineCount++;
  };
  const colOf = n => (n.alert === 2 ? RED : GROUPS[n.kind].rgb);

  /** Move every dot toward where it belongs, and lay out this frame's dots and lines. */
  G.update = (dt, e) => {
    if (!G.ready) { lineCount = 0; return; }
    if (tagsDirty) { tags.upload(); tagsDirty = false; }
    const open = sstep(1.3, 2.2, e.scale), rad = SPREAD * e.scale, X = e.right, Z = e.toUser, t = e.time;
    spin += dt * .32 * (1 - open);                                    // closed, it turns slowly; open, it settles so dots hold still
    spin += (Math.round(spin / TAU) * TAU - spin) * (1 - Math.exp(-dt * 3)) * open;
    const cs = Math.cos(spin), sn = Math.sin(spin), sel = e.selected, near = sel >= 0 ? adj[sel] : null;
    const up = [0, 1, 0], toHead = [e.head[0] - e.center[0], 0, e.head[2] - e.center[2]], side = rightOf(len(toHead) > .01 ? toHead : Z);
    for (const n of G.nodes) {
      const hx = n.home[0] * cs + n.home[2] * sn, hz = -n.home[0] * sn + n.home[2] * cs, bob = .004 * open * Math.sin(t * (.6 + n.seed) + n.seed * 40);
      let tx = e.center[0] + (X[0] * hx + Z[0] * hz) * rad, ty = e.center[1] + n.home[1] * rad + bob, tz = e.center[2] + (X[2] * hx + Z[2] * hz) * rad;
      const held = e.drag && e.drag.i === n.i;
      if (n.hidden) { tx = e.bin[0]; ty = e.bin[1] + .03; tz = e.bin[2]; }
      if (held) { tx = e.drag.pos[0]; ty = e.drag.pos[1]; tz = e.drag.pos[2]; }
      if (!n.cur) n.cur = [e.center[0], e.center[1], e.center[2]];
      const k = 1 - Math.exp(-dt * (held ? 24 : 4.5 + 5 * n.seed));  // each dot has its own pace, so the cloud opens like a living thing
      n.cur[0] += (tx - n.cur[0]) * k; n.cur[1] += (ty - n.cur[1]) * k; n.cur[2] += (tz - n.cur[2]) * k;
      n.vis += ((n.hidden ? 0 : 1) - n.vis) * (1 - Math.exp(-dt * (n.hidden ? 5 : 7)));
      if (n.vis < .01) continue;
      n.hot = e.hover.has(n.i) || n.i === sel || held;
      n.dim = sel >= 0 && !n.hot && !near.has(n.i) ? .26 : 1;
      const col = colOf(n);
      let size = n.size * mix(.5, 1, open) * (n.hot ? 1.5 : 1) * (.4 + .6 * n.vis);
      if (n.alert === 2) {                                            // trouble: it throbs, and rings go out from it
        const beat = .5 + .5 * Math.sin(t * 5.2);
        size *= 1.3 + .35 * beat;
        for (let r = 0; r < 2; r++) {
          const ph = (t * .55 + r * .5) % 1, rr = size * (1.6 + 5.5 * ph), a = (1 - ph) * .55 * n.vis;
          for (let j = 0; j < 16; j++) { const an = j / 16 * TAU + r; dot([n.cur[0] + side[0] * Math.cos(an) * rr, n.cur[1] + Math.sin(an) * rr, n.cur[2] + side[2] * Math.cos(an) * rr], RED, a, .005 + .003 * (1 - ph)); }
        }
      } else if (n.alert === 1) size *= 1.12;
      dot(n.cur, col, (n.hot ? 1 : .82 * n.dim) * n.vis, size * 2.5);
      if (n.hot) dot(n.cur, WHITE, .9 * n.vis, size * 1.15);
      n.rad = size;
    }
    lo = 0; lineCount = 0;
    const idle = mix(.2, .075, open);
    for (const [a, b, w] of G.links) {
      const A = G.nodes[a], B = G.nodes[b], v = Math.min(A.vis, B.vis);
      if (v < .02 || !A.cur || !B.cur) continue;
      const lit = sel >= 0 && (a === sel || b === sel);
      if (lit) {
        const from = a === sel ? A : B, to = a === sel ? B : A, c = colOf(to);
        line(from.cur, to.cur, colOf(from), c, .8 * v, .8 * v);
        for (let j = 0; j < 4; j++) {                                 // light running along the lines out of what you picked
          const f = (t * .45 + j / 4 + to.seed) % 1;
          dot([from.cur[0] + (to.cur[0] - from.cur[0]) * f, from.cur[1] + (to.cur[1] - from.cur[1]) * f, from.cur[2] + (to.cur[2] - from.cur[2]) * f], c, Math.sin(f * Math.PI) * .9 * v, .008);
        }
      } else {
        const al = (sel >= 0 ? .028 : idle * Math.min(1, .55 + w * .15)) * v, warn = A.alert === 2 || B.alert === 2;
        line(A.cur, B.cur, colOf(A), colOf(B), warn && sel < 0 ? al * 3 : al, warn && sel < 0 ? al * 3 : al);
      }
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, lines, 0, lineCount * 14);
  };

  /** The lines between dots. Expects additive blending to be on. */
  G.draw = VP => {
    if (!lineCount) return;
    gl.useProgram(prog.p); gl.uniformMatrix4fv(prog.u.uVP, false, VP);
    gl.bindVertexArray(vao); gl.drawArrays(gl.LINES, 0, lineCount * 2); gl.bindVertexArray(null);
  };
  /** The name tags: all of them once the map is open, and always for a dot you point at or picked. They face you. */
  G.drawTags = (quads, head, scale) => {
    const open = sstep(1.7, 2.7, scale);
    for (const n of G.nodes) {
      if (!n.uv || !n.cur) continue;
      const a = n.vis * (n.hot ? 1 : open * (n.dim < 1 ? .22 : n.kind === "day" ? .8 : 1));
      if (a < .03) continue;
      const tx = head[0] - n.cur[0], tz = head[2] - n.cur[2], l = Math.hypot(tx, tz) || 1, d = Math.hypot(tx, head[1] - n.cur[1], tz);
      const k = clamp(d * .85, .7, 2.4) * (n.hot ? 1.3 : 1), hw = .1 * k, hh = hw * CELL_H / CELL_W;
      quads.draw(tags.tex, [n.cur[0], n.cur[1] + (n.rad || .02) * 1.2 + hh + .006, n.cur[2]], [tz / l * hw, 0, -tx / l * hw], [0, hh, 0], n.uv, a);
    }
  };
  return G;
}
