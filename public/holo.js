// J.A.S.S.I's body: a figure drawn in lines of light, who forms from a spark, listens, thinks and talks.
// New code only. It reads what the page already shows (the body's state class, the --lvl mic level, the voice
// that is playing) and draws it. It never calls into app.js and app.js never calls into it.

const TAU = Math.PI * 2;
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;
const SMALL = Math.min(screen.width, screen.height) < 700 || matchMedia("(pointer: coarse)").matches;

// ================================================================ the voice that is playing, as a loudness curve
// app.js speaks with `new Audio("data:audio/mpeg;base64,…")`. We keep the same real <audio> element and only
// work out how loud each 1/60 s of it is, so the face can move with the words. Nothing is rerouted.
const voice = { el: null };
(() => {
  const Native = window.Audio;
  if (!Native) return;
  const Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  let dec = null;
  const envelope = (el, src) => {
    const m = /^data:audio\/[\w.+-]+;base64,(.+)$/.exec(src || "");
    if (!m || !Ctx) return;
    const bin = atob(m[1]), buf = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
    dec = dec || new Ctx(1, 1, 44100);
    const done = ab => {
      const d = ab.getChannelData(0), hop = Math.max(1, Math.floor(ab.sampleRate / 60)), n = Math.ceil(d.length / hop), env = new Float32Array(n);
      let peak = 1e-4;
      for (let i = 0; i < n; i++) {
        let s = 0; const a = i * hop, b = Math.min(d.length, a + hop);
        for (let j = a; j < b; j += 4) s += d[j] * d[j];
        env[i] = Math.sqrt(s / Math.max(1, (b - a) / 4)); if (env[i] > peak) peak = env[i];
      }
      for (let i = 0; i < n; i++) env[i] = Math.min(1, env[i] / (peak * .8));
      el.__env = env;
    };
    const p = dec.decodeAudioData(buf.buffer, done, () => {});
    p?.catch?.(() => {});
  };
  const Wrapped = function (src) {
    const el = new Native(src);
    try {
      const off = () => { if (voice.el === el) voice.el = null; };
      el.addEventListener("playing", () => { voice.el = el; });
      el.addEventListener("pause", off); el.addEventListener("ended", off); el.addEventListener("error", off);
      envelope(el, src);
    } catch {}
    return el;
  };
  Wrapped.prototype = Native.prototype;
  window.Audio = Wrapped;
})();

// ================================================================ the figure, worked out from a few curves
// Each height has an outline (an ellipse, boxier at the chest). The head, the neck and the shoulders are three
// such shapes; where they overlap the outer one wins. The face is small bumps and hollows on the head.
// These curves use their own ruler (the head is 1 tall, chin at .56); K and wy() place the result on the stage.
const gss = (x, c, w) => Math.exp(-(((x - c) / w) ** 2));
const CHIN = .56, CROWN = 1.56, FLOOR = -.5, K = .48, TOP = 1.735;
const wy = y => TOP - (CROWN - y) * K;
function head(y) {
  const t = (y - CHIN) / (CROWN - CHIN);
  if (t < 0 || t > 1) return null;
  let a, b;
  if (t > .62) { const k = Math.pow(Math.max(0, 1 - Math.pow((t - .62) / .38, 2.3)), 1 / 2.3); a = .36 * k; b = .43 * k; }
  else { const s = Math.sin(Math.PI / 2 * t / .62); a = .36 * (.33 + .67 * Math.pow(s, .62)); b = .43 * (.47 + .53 * Math.pow(s, .7)); }
  return { a, b, cz: .03 + .05 * (1 - sstep(0, .4, t)), t };
}
function face(th, t) {
  const A = Math.abs(th);
  return .07 * gss(th, 0, .15) * (gss(t, .40, .065) + .45 * gss(t, .50, .08))     // nose
    + .018 * gss(t, .615, .04) * gss(A, .3, .5)                                    // brow
    - .034 * gss(A, .36, .16) * gss(t, .545, .042)                                 // eyes
    + .02 * gss(th, 0, .24) * gss(t, .25, .035)                                    // lips
    - .01 * gss(th, 0, .3) * gss(t, .31, .02)
    + .028 * gss(th, 0, .3) * gss(t, .07, .07)                                     // chin
    + .012 * gss(A, .8, .25) * gss(t, .44, .1)                                     // cheeks
    + .05 * gss(A, 1.6, .1) * gss(t, .47, .1);                                     // ears
}
const rEll = (a, b, cz, th) => {
  const s = Math.sin(th), c = Math.cos(th), A = s * s / (a * a) + c * c / (b * b), B = -2 * c * cz / (b * b), C = cz * cz / (b * b) - 1;
  return (-B + Math.sqrt(Math.max(0, B * B - 4 * A * C))) / (2 * A);
};
const rSup = (a, b, cz, n, th) => {
  const s = Math.abs(Math.sin(th)), c = Math.cos(th);
  let lo = 0, hi = 1.7;
  for (let i = 0; i < 16; i++) { const r = (lo + hi) / 2; if (Math.pow(r * s / a, n) + Math.pow(Math.abs(r * c - cz) / b, n) < 1) lo = r; else hi = r; }
  return (lo + hi) / 2;
};
function surfR(th, y) {
  let r = 0;
  const h = head(y);
  if (h && h.a > .012) r = rEll(h.a, h.b, h.cz, th) + face(th, h.t) * sstep(.02, .12, h.a);
  if (y > .28 && y < .74) { const fl = 1 - sstep(.3, .52, y); r = Math.max(r, rEll(.17 + .05 * fl, .18 + .04 * fl, -.03, th)); }
  if (y < .47) {
    const w = 1 - Math.exp(-Math.pow((.47 - y) / .135, 1.7));
    let a = .15 + .78 * w; if (y < -.03) a -= .09 * ((-.03 - y) / .47);
    const b = .16 + .15 * w, cz = -.02 - .02 * w, n = 2 + .7 * w;
    r = Math.max(r, n < 2.05 ? rEll(a, b, cz, th) : rSup(a, b, cz, n, th));
  }
  return r;
}
const surfP = (th, y, o) => { const r = surfR(th, y); o[0] = r * Math.sin(th); o[1] = y; o[2] = r * Math.cos(th); return o; };
const _a = [0, 0, 0], _b = [0, 0, 0], _c = [0, 0, 0], _d = [0, 0, 0];
function surfN(th, y, o) {
  const e = .012;
  surfP(th + e, y, _a); surfP(th - e, y, _b); surfP(th, y + e, _c); surfP(th, y - e, _d);
  const ux = _a[0] - _b[0], uy = _a[1] - _b[1], uz = _a[2] - _b[2], vx = _c[0] - _d[0], vy = _c[1] - _d[1], vz = _c[2] - _d[2];
  let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  if (nx * Math.sin(th) + nz * Math.cos(th) < 0) { nx = -nx; ny = -ny; nz = -nz; }
  const l = Math.hypot(nx, ny, nz) || 1;
  o[0] = nx / l; o[1] = ny / l; o[2] = nz / l; return o;
}
// How warm a point on the head is: the glowing core sits in the face.
const heatAt = (th, y) => { const h = head(y); return h ? gss(th, 0, .62) * gss(h.t, .42, .3) * (Math.cos(th) > 0 ? 1 : 0) : 0; };
const fadeAt = (x, y) => sstep(FLOOR + .02, FLOOR + .34, y - .1 * x * x);

// kinds: 0 the body's contour lines · 1 dust on the skin · 2 the core behind the face · 3 veins · 4 particles drifting off
//        5 ribbons across the room · 6 rings round the resting ball · 7 motes · 8 the spark it all comes from
//        9 rings round the head
function build(q) {
  const out = [];
  let seedN = 0;
  const rnd = () => { seedN = (seedN * 1664525 + 1013904223) >>> 0; return seedN / 4294967296; };
  // everything about the body is worked out on its own ruler and placed on the stage here
  const put = (x, y, z, nx, ny, nz, kind, a = 0, b = 0, c = 1) => out.push(x * K, wy(y), z * K, rnd(), nx, ny, nz, kind, a, b, c);
  const raw = (x, y, z, kind, a = 0, b = 0) => out.push(x, y, z, rnd(), 0, 0, 1, kind, a, b, 1);
  const p = [0, 0, 0], n = [0, 0, 0];

  // 0 · contour lines: where a sheet at a fixed depth cuts the figure, like the height lines on a map.
  //     From the front they nest inside the outline; when the head turns you see they are its relief.
  const zAt = (th, y) => surfR(th, y) * Math.cos(th);
  const D = 330 * q, dy = .004 / q, dz = .02 / Math.sqrt(q);
  const emit = (line, z) => {
    let len = 0; const L = [0];
    for (let i = 1; i < line.length; i++) { len += Math.hypot(line[i][2] - line[i - 1][2], line[i][1] - line[i - 1][1]); L.push(len); }
    const count = Math.round(len * D), off = rnd();
    let k = 0;
    for (let i = 0; i < count; i++) {
      const d = ((i + off) / count) * len;
      while (k < line.length - 2 && L[k + 1] < d) k++;
      const f = clamp((d - L[k]) / Math.max(1e-6, L[k + 1] - L[k])), A = line[k], B = line[k + 1];
      const th = A[0] + (B[0] - A[0]) * f, y = A[1] + (B[1] - A[1]) * f, x = A[2] + (B[2] - A[2]) * f;
      const fade = fadeAt(x, y);
      if (rnd() > fade * 1.25 + .06) continue;                    // the bottom thins out into loose points
      surfN(th, y, n);
      const heat = heatAt(th, y);
      for (const sd of [1, -1]) {
        const j = (1 - fade) * .07;
        put(sd * x + (rnd() - .5) * j, y + (rnd() - .7) * j, z + (rnd() - .5) * j, sd * n[0], n[1], n[2], 0, heat, 0, .35 + .65 * fade);
      }
    }
  };
  for (let z = -.46; z <= .58; z += dz) {
    const front = z >= 0, end = front ? 0 : Math.PI;
    let line = [], was = false;
    for (let y = FLOOR + .03; y <= CROWN + dy; y += dy) {
      const edge = zAt(end, y), has = front ? edge >= z : edge <= z;
      if (!has) { if (was) { line.push([end, y, 0]); if (line.length > 2) emit(line, z); line = []; } was = false; continue; }
      if (!was && line.length === 0 && y > FLOOR + .03 + dy) line.push([end, y - dy, 0]);
      let lo = front ? 0 : Math.PI / 2, hi = front ? Math.PI / 2 : Math.PI;
      for (let i = 0; i < 13; i++) { const m = (lo + hi) / 2; if (zAt(m, y) > z) lo = m; else hi = m; }
      const th = (lo + hi) / 2;
      line.push([th, y, surfR(th, y) * Math.sin(th)]);
      was = true;
    }
    if (line.length > 2) emit(line, z);
  }
  // 0 (flagged) · level lines across the face: they only light up where the core is, and carry the voice
  for (let y = CHIN + .05; y < CHIN + .82; y += .0195) {
    const c = Math.round(2.6 * .4 * 250 * q);
    for (let i = 0; i < c; i++) {
      const th = ((i + rnd()) / c * 2 - 1) * 1.3, heat = heatAt(th, y);
      if (heat < .05) continue;
      surfP(th, y, p); surfN(th, y, n);
      put(p[0], y, p[2], n[0], n[1], n[2], 0, heat, 1, 1);
    }
  }
  // 1 · dust clinging to the surface
  for (let i = 0; i < 5200 * q; i++) {
    const y = FLOOR + .05 + rnd() * (CROWN - FLOOR - .06), th = (rnd() * 2 - 1) * Math.PI;
    surfP(th, y, p); surfN(th, y, n);
    const o = rnd() * .035;
    put(p[0] + n[0] * o, y + n[1] * o, p[2] + n[2] * o, n[0], n[1], n[2], 1, heatAt(th, y) * .6, 0, fadeAt(p[0], y));
  }
  // 4 · particles that leave the skin, rise and fade
  for (let i = 0; i < 7500 * q; i++) {
    const y = FLOOR + .05 + rnd() * (CROWN - FLOOR - .06), th = (rnd() * 2 - 1) * Math.PI;
    surfP(th, y, p); surfN(th, y, n);
    const fade = fadeAt(p[0], y);
    if (rnd() > fade * 1.2 + .05) continue;
    put(p[0], y, p[2], n[0], n[1], n[2], 4, rnd(), 0, fade);
  }
  // 2 · the core behind the face
  for (let i = 0; i < 5200 * q; i++) {
    const u = rnd() * TAU, v = Math.acos(2 * rnd() - 1), r = Math.pow(rnd(), .6);
    put(Math.sin(v) * Math.cos(u) * r * .19, .98 + Math.cos(v) * r * .27, .17 + Math.sin(v) * Math.sin(u) * r * .13, 0, 0, 1, 2, 1 - r * r);
  }
  // 3 · veins: from the jaw, down the throat, out along the collarbones and over the chest
  const veins = [
    [[.34, .64], [.26, .54], [.17, .44], [.09, .35], [.035, .24], [0, .08], [0, -.12], [0, -.34]],
    [[.09, .35], [.3, .36], [.62, .33], [.9, .27], [1.12, .2], [1.27, .1]],
    [[.035, .24], [.3, .15], [.56, .02], [.72, -.14], [.8, -.32]],
    [[.5, .66], [.44, .55], [.47, .45], [.62, .33]],
    [[.56, .02], [.9, -.02], [1.15, -.1]],
  ];
  const cr = (a, b, c, d, t) => .5 * ((2 * b) + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (-a + 3 * b - 3 * c + d) * t * t * t);
  veins.forEach((v, vi) => {
    for (const side of [1, -1]) {
      let len = vi * .13;
      for (let s = 0; s < v.length - 1; s++) {
        const a = v[Math.max(0, s - 1)], b = v[s], c = v[s + 1], d = v[Math.min(v.length - 1, s + 2)];
        const steps = Math.ceil(Math.hypot(c[0] - b[0], (c[1] - b[1]) * 2.4) * 150 * q);
        for (let i = 0; i < steps; i++) {
          const t = i / steps, th = side * cr(a[0], b[0], c[0], d[0], t), y = cr(a[1], b[1], c[1], d[1], t);
          surfP(th, y, p); surfN(th, y, n);
          len += 1 / (150 * q);
          put(p[0] + n[0] * .008, y + n[1] * .008, p[2] + n[2] * .008, n[0], n[1], n[2], 3, 0, len, fadeAt(p[0], y));
        }
      }
    }
  });

  // 5 ribbons of light that cross the whole room (placed by the shader)
  for (let i = 0; i < 9; i++) for (let k = 0, c = Math.round(1500 * q); k < c; k++) raw((k + rnd()) / c, i, 0, 5);
  // 6 the thin rings round him when he rests as a ball (placed by the shader)
  for (let i = 0; i < 2; i++) for (let k = 0, c = Math.round((i ? 520 : 1100) * q); k < c; k++) raw(0, 0, i, 6, 0, k / c);
  // 7 motes
  for (let i = 0; i < 1500 * q; i++) raw(rnd() * 2.6 - 1.3, rnd() * 2.4 - 1.2, -1.6 + rnd() * 2.2, 7);
  // 8 the spark
  raw(0, 0, 0, 8);
  // 9 rings that travel round the head while it listens or talks (placed by the shader)
  for (let i = 0; i < 7; i++) for (let k = 0, c = Math.round(330 * q); k < c; k++) { const a = k / c * TAU; raw(Math.cos(a), Math.sin(a), i, 9, 0, k / c); }
  return new Float32Array(out);
}

// ================================================================ shaders
const VERT = `
precision highp float;
attribute vec4 aA;   // where it belongs (xyz), its own random number
attribute vec4 aB;   // which way the skin faces (xyz), what kind of point it is
attribute vec3 aC;   // two numbers that depend on the kind, and how much it fades near the bottom
uniform vec3 uCam, uEmit, uBase, uHi, uSkin, uSkinHi, uCoreA, uCoreB, uWarm;
uniform vec3 uPtr;   // where the pointer is on him (xy) and how much it has stirred him up (0 to 1)
uniform vec3 uHit;   // where he was last tapped (xy) and how long ago, in seconds
uniform vec4 uView;  // the middle of what the camera sees (xy) and half its width and height
uniform vec2 uF, uHead, uBody;
uniform float uTime, uForm, uDraw, uLevel, uListen, uThink, uSpeak, uDissolve, uPx, uHaloCut, uCore, uAwake, uRest, uOrbR, uBack, uSpread, uRipple, uRipPhase;
uniform mediump float uHalo;
varying vec3 vCol;
float hash(float n) { return fract(sin(n) * 43758.5453); }
float arc0(float x) { return sin(x * 3.1416); }
vec3 rotY(vec3 p, float a) { float c = cos(a), s = sin(a); return vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z); }
vec3 rotX(vec3 p, float a) { float c = cos(a), s = sin(a); return vec3(p.x, c * p.y - s * p.z, s * p.y + c * p.z); }
vec3 turn(vec3 v, float y0) {            // the head turns on the neck, the body follows a little
  float w = smoothstep(1.149, 1.341, y0);
  v = rotX(rotY(v, uHead.x * w), uHead.y * w);
  return rotX(rotY(v, uBody.x), uBody.y);
}
vec3 pose(vec3 p, float y0) {
  float w = smoothstep(1.149, 1.341, y0);
  vec3 q = p - vec3(0., 1.226, 0.);
  q = rotX(rotY(q, uHead.x * w), uHead.y * w) + vec3(0., .326, 0.);
  return rotX(rotY(q, uBody.x), uBody.y) + vec3(0., .9, 0.);
}
void main() {
  vec3 T = aA.xyz, N = aB.xyz;
  float seed = aA.w, kind = aB.w;
  float n1 = hash(seed * 91.7), n2 = hash(seed * 37.3), n3 = hash(seed * 11.9);
  vec3 W, col = uBase;
  float bright = 0., size = 1.3, halo = 0.;

  if (kind < 4.5) {
    // --- the body
    float delay = seed * .34 + clamp(distance(T.xy, uEmit.xy) / .95, 0., 1.) * .36;   // what is near the spark arrives first
    float p = clamp(uForm * 1.7 - delay, 0., 1.);
    float e = p * p * (3. - 2. * p);
    vec3 R = T;
    if (kind < .5) {                                                  // the lines move together: breath, and the voice running over the skin
      R += N * (uLevel * .0115 * (sin(T.y * 95.8 - uTime * 7.) * .5 + .5) * (.3 + aC.x * 1.7) + .0024 * sin(uTime * 1.3 + T.y * 6.25));
      R.y += aC.x * uLevel * .0058 * sin(T.x * 70.8 + uTime * 13.);    // a voiceprint across the face
    } else {
      R += N * (.004 * sin(uTime * (1.1 + n1 * 1.7) + seed * 60.) + uLevel * .014 * (.3 + n2));   // loose points never hold quite still
      R += .0032 * vec3(sin(uTime * .9 + seed * 31.), cos(uTime * .7 + seed * 47.), sin(uTime * 1.3 + seed * 13.));
    }
    float fadeOut = 1.;
    if (kind > 3.5) {                                                 // these leave the skin, rise and fade
      float life = fract(uTime * (.06 + .09 * n1) * (1. + uLevel * 1.4 + uAwake * .7) + seed * 7.);
      R += N * life * (.07 + .2 * n2) * (1. + uLevel * 1.6);
      R += vec3(sin(seed * 40. + uTime * .6) * .06 * life, life * life * (.14 + .22 * n3), 0.);
      fadeOut = (1. - life) * smoothstep(0., .12, life);
    }
    if (kind > 1.5 && kind < 2.5) {
      vec3 c = vec3(0., 1.457, .0816);
      R = c + (T - c) * (1. + uLevel * .5 + .06 * sin(uTime * 2. + seed * 40.)) + .0067 * vec3(sin(uTime * 1.7 + seed * 90.), cos(uTime * 1.3 + seed * 70.), 0.);
    }
    float dz = uDissolve * (.25 + .75 * n1);                          // thinking: the body loosens and turns
    R += N * dz * .11;
    R = rotY(R, dz * (n2 - .35) * 1.3);
    R.y += dz * .05 * sin(uTime * 2.2 + seed * 50.);
    W = pose(R, T.y);
    // resting: the same particles gather into a living ball, turning like a flock of birds
    float m = smoothstep(0., 1., clamp(uRest * 1.5 - n2 * .5, 0., 1.)), orbR = 0., glow = 0.;
    if (m > 0.) {
      orbR = pow(hash(seed * 53.1), .42);
      vec3 o = rotY(normalize(vec3(n1, n2, n3) * 2. - 1. + 1e-4) * orbR, uTime * (.2 + .5 * (1. - orbR)) + seed * 6.);
      o = rotX(o, .45 * sin(uTime * .31 + orbR * 3.));
      o += .22 * orbR * vec3(sin(o.y * 4. + uTime * .9), sin(o.z * 4. + uTime * .7), sin(o.x * 4. + uTime * .8));
      if (kind > 1.5 && kind < 2.5) o *= .3;
      vec3 O = vec3(uView.x, uEmit.y, 0.) + o * uOrbR * (1. + uLevel * .2);
      W = mix(W, O, m) + vec3(.5 - n1, n3 - .5, 0.) * .26 * sin(m * 3.1416);
    }
    // a tap sends a ring of light through him
    float hd = distance(W.xy, uHit.xy);
    float ring = exp(-pow((hd - uHit.z * 1.25) / .05, 2.)) * exp(-uHit.z * 1.7);
    W.xy += normalize(W.xy - uHit.xy + 1e-5) * ring * .03;
    glow = ring * 1.6;
    // the pointer stirs him up, a little. The points near it lift off and drift, never further than his own
    // width (or the screen's, on a narrow one), and he stays a man the whole time. When the pointer rests they
    // come home, the far ones first, curling back the other way round, and each one flashes as it lands.
    vec2 dp = W.xy - uPtr.xy;
    float E = uPtr.z, near = exp(-dot(dp, dp) / (.012 + .09 * E * E));
    float fly = smoothstep(0., 1., clamp(E * (.1 + 1.3 * near) * 1.4 - n1 * .6, 0., 1.)) * .62;
    if (fly > 0.) {
      vec2 spot = vec2((hash(seed * 17.3) * 2. - 1.) * uSpread, W.y - uView.y + (hash(seed * 29.1) - .5) * .34);
      float ph = seed * 40.;
      spot += vec2(sin(uTime * (.3 + .5 * n2) + ph), cos(uTime * (.26 + .44 * n3) + ph * 1.3)) * .05;         // each drifts on its own slow loop
      spot += vec2(sin(uTime * .9 + spot.y * 5.), cos(uTime * .8 + spot.x * 5.)) * .025;                       // and they sway together, like a shoal
      float arc = sin(fly / .62 * 3.1416);
      vec2 off = (uView.xy + spot - W.xy) * fly;
      float ang = arc * (.5 + n2 * .6) * mix(1., -1.7, uBack), ca = cos(ang), sa = sin(ang);                  // out one way, home the other
      W.xy += vec2(ca * off.x - sa * off.y, sa * off.x + ca * off.y) + normalize(dp + 1e-5) * arc * .03 * (1. - uBack);
      W.z += (n1 - .5) * .3 * fly;
      glow += uBack * exp(-pow((fly - .07) / .06, 2.)) * 1.2;                                                  // the flash as it lands
    }
    float flight = 0.;
    if (e < 1.) {                                                     // still flying in from the spark
      vec3 piv = vec3(uView.x, uEmit.y, 0.), q = W - piv;
      float ang = (1. - e) * (1. - e) * (3.6 + n1 * 2.8), c = cos(ang), s = sin(ang);
      q = vec3(c * q.x - s * q.y, s * q.x + c * q.y, q.z) * (1. + (1. - e) * .5 * sin(p * 3.1416));
      vec3 F = piv + q + (vec3(n1, n2, n3) - .5) * .32 * (1. - e) * sin(p * 3.1416);
      W = mix(uEmit, F, smoothstep(0., .5, p));
      flight = 1. - e;
    }
    vec3 Nw = turn(N, T.y), V = normalize(uCam - W);
    float ndv = dot(Nw, V);
    float rim = pow(1. - abs(ndv), 2.1);
    float facing = mix(.14, 1., smoothstep(-.1, .25, ndv));
    float dif = max(dot(Nw, normalize(vec3(-.5, .5, .7))), 0.);        // a soft light from the upper left gives the muscles shape
    float tw = .5 + .5 * sin(uTime * (1. + 3. * n1) + seed * 100.);
    if (kind < .5) {
      float heat = aC.x, h = heat * uCore * facing;
      bright = (.18 + 1.15 * rim) * facing * (1. - aC.y * .92) * (.86 + .14 * tw);   // bright at the edge: that is the outline
      col = mix(uSkin, uSkinHi, clamp(rim * .55, 0., 1.));
      col = mix(col, mix(uCoreA, uCoreB, heat * (.45 + uLevel * .7)), clamp(h * 1.25, 0., 1.));
      bright += h * (.55 + uLevel * 1.7);
      size = 1.6;
      halo = step(seed, uHaloCut) * (.35 + rim + h);
    } else if (kind < 1.5) {
      bright = (.1 + .5 * tw * tw) * facing;
      col = mix(mix(uSkin, uSkinHi, tw * .5), uCoreB, aC.x * uCore);
      size = 1.25;
    } else if (kind < 2.5) {
      float heat = aC.x, lookAtUs = mix(.45, 1., smoothstep(-.1, .5, turn(vec3(0., 0., 1.), 1.5).z));
      col = mix(uCoreA, uCoreB, heat * (.5 + uLevel * .6));
      bright = uCore * heat * (.2 + uLevel * .8 + .06 * sin(uTime * 3. + seed * 30.)) * lookAtUs;
      size = 2.6 + uLevel * 2.2;
      halo = 1.2;
    } else if (kind < 3.5) {
      float pulse = pow(.5 + .5 * sin(aC.y * 17. - uTime * (2. + uSpeak * 5. + uThink * 7. + uListen * 2.)), 6.);
      col = mix(uCoreA, uCoreB, pulse);
      bright = facing * (.3 + pulse * (.55 + uLevel * 1.6) + uSpeak * .25) * uCore * 1.25 * clamp(1. - uDissolve * 1.6, 0., 1.);
      size = 1.7 + pulse * 1.2;
      halo = .5 + pulse;
    } else {
      bright = .42 * fadeOut * (.45 + uLevel * 1.6 + uAwake * .5) * n2;
      col = mix(uSkin, uSkinHi, .45);
      size = .9 + n3 * 1.5;
    }
    if (fly > 0.) {                                                   // in the air: a plain spark that keeps its own colour
      bright = mix(bright, (.16 + .6 * tw) * (.55 + .45 * n2) * 1.3, fly);
      col = mix(col, mix(col, uSkinHi, .5 + .5 * tw), fly * .7);
      size = mix(size, 1. + n3 * 1.6, fly);
    }
    if (m > 0.) {                                                     // as a ball: plain sparks, some of them gold
      float ob = (.14 + .5 * tw) * (.4 + .6 * orbR) * (kind > 1.5 && kind < 2.5 ? 1.3 : 1.);
      vec3 oc = mix(mix(uBase, uHi, .15 + tw * .7), uWarm, step(.74, n3) * .9);
      bright = mix(bright, ob, m); col = mix(col, oc, m); size = mix(size, 1. + n1 * 1.3, m);
    }
    bright = bright * (1. + glow * 1.7) + glow * .12;
    col = mix(col, uHi, clamp(glow, 0., 1.) * .7);
    bright = bright * mix(aC.z, 1., max(m * .6, fly * .7)) * smoothstep(0., .04, p) * (1. + flight * .5);
    col = mix(col, uHi, flight * .6);
    size *= 1. + flight * .7;
  } else if (kind < 5.5) {
    // --- ribbons: long lines of light that drift across the whole screen, like silk in water
    float i = T.y, h1 = hash(i * 7.31 + 1.), h2 = hash(i * 3.17 + 2.), h3 = hash(i * 5.71 + 3.);
    float s = (T.x - .5) * 2.5;
    float a = .1 + .2 * h2 + uLevel * .05, f = 1.4 + 2.4 * h3, sp = .1 + .16 * h1;
    float yN = (h1 * 2. - 1.) * .82 + a * sin(s * f + uTime * sp + i * 2.4) + a * .5 * sin(s * f * 2.3 - uTime * sp * 1.4 + i * 4.1);
    yN += (n1 - .5) * .012 * (1. + 4. * pow(.5 + .5 * sin(s * 2. + i + uTime * .2), 2.));    // each ribbon is many threads, wider in places
    W = vec3(uView.x + s * uView.z - uHead.x * (.1 + h2 * .16), uView.y + yN * uView.w + uHead.y * .1, -1.1 + h2 * .5);   // they shift a little as he turns: depth
    float g = pow(.5 + .5 * sin(s * 5. - uTime * (.35 + h1 * .5) + i * 1.9), 8.);
    bright = (.2 + .8 * g) * (.6 + uAwake * .7 + uLevel * 1.2) * (.45 + .55 * smoothstep(0., .5, uForm)) * (.4 + .6 * n2);
    col = mix(uBase, uHi, .25 + g * .6);
    col = mix(col, mix(uWarm, vec3(1.), g * .4), step(.7, h3) * .85);
    size = 1. + g * 1.1;
  } else if (kind < 6.5) {
    // --- two thin rings round the resting ball
    float oi = T.z, a = aC.y * 6.2832 + uTime * (oi < .5 ? .05 : -.09), rad = uOrbR * (1.16 + oi * .11);
    W = vec3(uView.x + cos(a) * rad, uEmit.y + sin(a) * rad, 0.);
    float glint = pow(.5 + .5 * sin(aC.y * 6.2832 * (1. + oi) - uTime * .9), 14.);
    bright = uRest * uRest * (oi < .5 ? .42 : .2 * step(.45, fract(aC.y * 36.))) * (1. + glint * 2.5) * smoothstep(.5, 1., uForm);
    col = mix(mix(uBase, uHi, .5 + glint * .5), uWarm, oi * .7);
    size = 1.15 + glint;
  } else if (kind < 7.5) {
    W = vec3(uView.x + T.x * uView.z - uHead.x * (T.z + 1.6) * .09, uView.y + (mod(T.y + uTime * .012 * (.4 + seed) + 1.2, 2.4) - 1.2) * uView.w + uHead.y * (T.z + 1.6) * .05, T.z);
    bright = .3 * (.3 + .7 * sin(uTime * (.4 + n1) + seed * 60.)) * (.4 + .6 * smoothstep(0., .4, uForm));
    col = mix(mix(uBase, uHi, n2), uWarm, step(.86, n3) * .8);
    size = .9 + n2 * n2 * 2.6;
  } else if (kind > 8.5) {
    // --- rings round the head: out from it while it talks, in toward it while it listens
    float f = fract(T.z / 7. + uRipPhase);
    float r = (.5 + f * 1.15 + uLevel * .04 * sin(aC.y * 6.2832 * 9. + uTime * 6. + T.z * 2.)) * .48;
    W = pose(vec3(0., 1.485, .019), 1.485) + vec3(T.x * r * .94, T.y * r, 0.);
    bright = uRipple * sin(f * 3.1416) * (1. - f * .5) * 1.3;
    col = mix(uSkin, uSkinHi, .35);
    size = 1.45;
  } else {
    W = vec3(uView.x, uEmit.y, uEmit.z);
    float f = 1. - smoothstep(.45, 1., uForm);
    bright = (1.3 * f + uRest * (.2 + .1 * sin(uTime * 2.))) * smoothstep(0., .03, uForm + .03);
    col = mix(uHi, vec3(1.), .6);
    size = 4. + 15. * f * (.75 + .25 * sin(uTime * 11.)) + uLevel * 5.;
    halo = 5.;
  }

  vec3 v = W - uCam;
  gl_Position = vec4(v.x * uF.x, v.y * uF.y, 0., -v.z);
  float px = uPx * (uCam.z / max(.5, -v.z));
  if (uHalo > .5) { gl_PointSize = halo > 0. ? size * px * 5.5 : 0.; bright *= halo * .5; if (halo <= 0.) gl_Position = vec4(2., 2., 2., 1.); }
  else gl_PointSize = max(1., size * px);
  vCol = col * bright;
}`;
const FRAG = `
precision mediump float;
uniform float uHalo;
varying vec3 vCol;
void main() {
  float r = length(gl_PointCoord - .5) * 2.;
  if (r > 1.) discard;
  float a = uHalo > .5 ? pow(1. - r, 2.4) * .13 : smoothstep(1., .2, r);
  gl_FragColor = vec4(vCol * a, 1.);
}`;

// ================================================================ the stage
// Drawn in three steps: a smoky background, the points, then a glow made by blurring the points and laying it back on top.
const QUAD_V = `attribute vec2 aP; varying vec2 vUv; void main() { vUv = aP * .5 + .5; gl_Position = vec4(aP, 0., 1.); }`;
const BLUR_F = `
precision mediump float;
varying vec2 vUv; uniform sampler2D uTex; uniform vec2 uDir;
void main() {
  vec3 c = texture2D(uTex, vUv).rgb * .227;
  c += (texture2D(uTex, vUv + uDir * 1.385).rgb + texture2D(uTex, vUv - uDir * 1.385).rgb) * .316;
  c += (texture2D(uTex, vUv + uDir * 3.231).rgb + texture2D(uTex, vUv - uDir * 3.231).rgb) * .0703;
  gl_FragColor = vec4(c, 1.);
}`;
const HIGH = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif`;
const SMOKE_F = HIGH + `
varying vec2 vUv; uniform float uTime, uLevel, uAspect; uniform vec3 uTint; uniform vec2 uHeadUv;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1., 0.)), f.x), mix(hash(i + vec2(0., 1.)), hash(i + vec2(1., 1.)), f.x), f.y);
}
float fbm(vec2 p) { float a = .5, s = 0.; for (int i = 0; i < 5; i++) { s += a * noise(p); p = p * 2.03 + vec2(1.7, 9.2); a *= .5; } return s; }
void main() {
  vec2 p = (vUv - .5) * vec2(uAspect, 1.) * 2.4;
  float t = uTime * .028;
  vec2 q = vec2(fbm(p + vec2(t, -t * .7)), fbm(p + vec2(5.2, 1.3) - t));
  float n = fbm(p + q * 1.7 + vec2(-t * .5, t * .3));
  float c = smoothstep(.28, .82, n);
  vec2 h = (vUv - uHeadUv - vec2(0., -.16)) * vec2(uAspect, 1.);
  float glow = exp(-dot(h, h) * 2.6);
  vec3 col = vec3(.004, .007, .034) + uTint * (c * c * .3 + c * .05 + glow * .2 * (1. + uLevel * .8));
  col *= 1. - dot(vUv - .5, vUv - .5) * .9;
  gl_FragColor = vec4(col, 1.);
}`;
const COMP_F = HIGH + `
varying vec2 vUv; uniform sampler2D uS, uB1, uB2, uB3, uBg; uniform float uTime; uniform vec2 uRes;
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  vec3 c = texture2D(uS, vUv).rgb * 1.15 + texture2D(uB1, vUv).rgb * .8 + texture2D(uB2, vUv).rgb * .9 + texture2D(uB3, vUv).rgb * .85;
  c = 1. - exp(-c * 1.5);
  float g = (hash(vUv * uRes + fract(uTime) * 91.) - .5) * .014;
  gl_FragColor = vec4(texture2D(uBg, vUv).rgb + c + g, 1.);
}`;

const canvas = document.getElementById("holo");
const root = document.documentElement, body = document.body;
const CAM = [0, 1.1, 4.2], EMIT = [0, 1.14, .16];
const REST_AFTER = 75000;   // left alone this long (ms), he settles back into a ball; any move or word brings him back
// The body is drawn in violet-blue, with a warm light in the face and down the throat.
const SKIN = {
  idle:   { s: [.30, .18, 1.0], sh: [.66, .56, 1.0], a: [1.0, .36, .04], b: [1.0, .84, .30] },
  listen: { s: [.34, .24, 1.0], sh: [.80, .72, 1.0], a: [1.0, .40, .04], b: [1.0, .88, .34] },
  think:  { s: [.52, .18, 1.0], sh: [.92, .72, 1.0], a: [.60, .36, 1.0], b: [1.0, .78, 1.0] },
  speak:  { s: [.32, .20, 1.0], sh: [.72, .62, 1.0], a: [1.0, .38, .03], b: [1.0, .90, .38] },
  alert:  { s: [1.0, .50, .08], sh: [1.0, .84, .42], a: [1.0, .46, .06], b: [1.0, .92, .50] },
  danger: { s: [1.0, .12, .18], sh: [1.0, .58, .58], a: [1.0, .18, .12], b: [1.0, .72, .58] },
};
const PAL = {
  idle:   { base: [.10, .24, 1.0], hi: [.70, .82, 1.0], a: [.25, .50, 1.0], b: [.92, .96, 1.0], w: [1.0, .72, .34] },
  listen: { base: [.04, .52, 1.0], hi: [.84, 1.0, 1.0], a: [.20, .80, 1.0], b: [1.0, 1.0, 1.0], w: [.60, 1.0, .92] },
  think:  { base: [.42, .20, 1.0], hi: [.90, .76, 1.0], a: [.70, .36, 1.0], b: [1.0, .86, 1.0], w: [1.0, .58, .90] },
  speak:  { base: [.12, .28, 1.0], hi: [.80, .88, 1.0], a: [.36, .62, 1.0], b: [1.0, 1.0, 1.0], w: [1.0, .78, .40] },
  alert:  { base: [1.0, .46, .06], hi: [1.0, .84, .44], a: [1.0, .55, .10], b: [1.0, .94, .60], w: [1.0, .92, .62] },
  danger: { base: [1.0, .10, .16], hi: [1.0, .58, .58], a: [1.0, .22, .16], b: [1.0, .80, .70], w: [1.0, .70, .60] },
};
const S = { form: REDUCED ? 1 : 0, draw: REDUCED ? 1 : 0, t0: 0, listen: 0, think: 0, speak: 0, level: 0, head: [0, 0], ptr: [0, 0], ptrAt: -1e9,
  rest: REDUCED ? 0 : 1, woke: REDUCED, formedAt: 0, active: performance.now(), busy: false, busyAt: 0, pw: [0, 9], push: 0, moveAt: -1e9, hit: [0, 9], hitAt: -1e9,
  energy: 0, back: 0, pws: [0, 9], lastXY: null, rip: 0,
  base: [...PAL.idle.base], hi: [...PAL.idle.hi], a: [...SKIN.idle.a], b: [...SKIN.idle.b], w: [...PAL.idle.w], s: [...SKIN.idle.s], sh: [...SKIN.idle.sh] };
let gl = null, P = null, B = null, C2 = null, SM = null, bufP = null, bufQ = null, rt = null, count = 0;
let W = 0, H = 0, F = [1, 1], view = [0, 1.1, 1, .72], px = 1, orbR = .3, headUv = [.5, .7], quality = SMALL ? .5 : 1, slow = 0;
const toWorld = (cx, cy) => { const w = CAM[2] - .1; return [((cx / W) * 2 - 1) * w / F[0] + CAM[0], (1 - (cy / H) * 2) * w / F[1] + CAM[1]]; };

function program(vs, fs, attribs) {
  const p = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
    const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || "shader");
    gl.attachShader(p, s);
  }
  attribs.forEach((a, i) => gl.bindAttribLocation(p, i, a));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || "link");
  const u = {};
  for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) { const x = gl.getActiveUniform(p, i); u[x.name] = gl.getUniformLocation(p, x.name); }
  return { p, u };
}
function target(w, h) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const fb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { tex, fb, w, h, ok };
}
function targets() {
  if (rt) for (const t of Object.values(rt)) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fb); }
  const w = canvas.width, h = canvas.height, at = d => [Math.max(2, Math.round(w / d)), Math.max(2, Math.round(h / d))];
  rt = { scene: target(w, h), a1: target(...at(2)), a2: target(...at(2)), b1: target(...at(4)), b2: target(...at(4)), c1: target(...at(8)), c2: target(...at(8)), bg: target(...at(4)) };
  if (!Object.values(rt).every(t => t.ok)) rt = null;      // no glow on this device: the plain drawing is used
}
function start() {
  gl = canvas.getContext("webgl", { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: "high-performance" }) || canvas.getContext("experimental-webgl");
  if (!gl) throw new Error("no webgl");
  P = program(VERT, FRAG, ["aA", "aB", "aC"]);
  B = program(QUAD_V, BLUR_F, ["aP"]);
  SM = program(QUAD_V, SMOKE_F, ["aP"]);
  C2 = program(QUAD_V, COMP_F, ["aP"]);
  const data = build(quality);
  count = data.length / 11;
  canvas.dataset.points = String(count);
  bufP = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, bufP); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  bufQ = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, bufQ); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.disable(gl.DEPTH_TEST); gl.blendFunc(gl.ONE, gl.ONE);
  rt = null;
  size();
}

// Fit the figure to the window: his head just under the top bar, his hips at the bottom, the room around him.
// Then tell the page (as CSS numbers) where the head is, so the label can sit beside it.
function project(x, y, z) {
  const vx = x - CAM[0], vy = y - CAM[1], w = -(z - CAM[2]);
  return [((vx * F[0] / w) * .5 + .5) * W, (1 - ((vy * F[1] / w) * .5 + .5)) * H];
}
function size() {
  const dpr = Math.min(window.devicePixelRatio || 1, SMALL ? 1.75 : 2);
  W = canvas.clientWidth || innerWidth; H = canvas.clientHeight || innerHeight;
  const cw = Math.round(W * dpr), ch = Math.round(H * dpr), resized = canvas.width !== cw || canvas.height !== ch;
  if (resized) { canvas.width = cw; canvas.height = ch; }
  const aspect = W / H;
  const halfH = Math.max(.72, .5 / aspect);                 // on a tall phone, fit his shoulders to the width instead
  // on a tall phone the figure is as wide as it can be, so it is placed in the middle of the free space instead
  // (between the top bar and the words and the box you type in), not left hanging under the top bar
  const figPx = (TOP - wy(FLOOR + .1)) / (2 * halfH) * H, room = H - 64 - 260;
  const topPx = aspect < .75 && room > figPx ? 64 + (room - figPx) / 2 : 64;
  CAM[1] = TOP + halfH * 2 * clamp(topPx / H, .07, .3) - halfH;
  const f = CAM[2] / halfH;
  F = [f / aspect, f];
  view = [0, CAM[1], halfH * aspect, halfH];
  EMIT[1] = CAM[1] + halfH * .16;                          // the ball rests a little above the middle
  orbR = Math.min(halfH * .4, halfH * aspect * .62);
  px = dpr * clamp(H / (2 * halfH) / 640, .55, 1.7);
  if (gl && (resized || !rt)) targets();
  const c = project(0, wy(1.04), .1 * K), top = project(0, TOP, 0), ear = project(.4 * K, wy(1.04), 0), sh = project(.95 * K, wy(.02), 0), base = project(0, wy(FLOOR + .1), 0);
  headUv = [c[0] / W, 1 - c[1] / H];
  const set = (k, v) => root.style.setProperty(k, v.toFixed(1) + "px");
  set("--hx", c[0]); set("--hy", c[1]); set("--hr", ear[0] - c[0]); set("--htop", top[1]); set("--sx", sh[0] - c[0]); set("--by", Math.min(H, base[1]));
}

const lerp3 = (a, b, k) => { a[0] += (b[0] - a[0]) * k; a[1] += (b[1] - a[1]) * k; a[2] += (b[2] - a[2]) * k; };
let last = 0;
function frame(now) {
  requestAnimationFrame(frame);
  if (!gl || gl.isContextLost()) return;
  const t = now / 1000, dt = Math.min(.05, t - last || .016); last = t;
  const cl = body.classList;
  const mode = cl.contains("listening") ? "listen" : cl.contains("thinking") ? "think" : cl.contains("speaking") ? "speak" : "idle";
  const k = r => 1 - Math.exp(-dt * r);
  S.listen += ((mode === "listen") - S.listen) * k(7);
  S.think += ((mode === "think") - S.think) * k(5);
  S.speak += ((mode === "speak") - S.speak) * k(8);

  // how loud: the mic level the page publishes, or the voice that is playing; a soft pulse when neither is known
  let raw = parseFloat(root.style.getPropertyValue("--lvl")) || 0;
  if (mode === "speak") {
    const el = voice.el, env = el?.__env;
    if (env && el && !el.paused) raw = env[Math.min(env.length - 1, Math.floor(el.currentTime * 60))] || 0;
    else if (raw < .02) raw = clamp(.34 + .3 * Math.sin(t * 9.1) * Math.sin(t * 3.7) + .22 * Math.sin(t * 23.3) * Math.sin(t * 1.9), .05, 1);
  } else if (mode === "listen" && raw < .02) raw = .1 + .08 * Math.sin(t * 2.6);
  S.level += (raw - S.level) * k(raw > S.level ? 26 : 9);

  // the start: a spark, a swirl of particles, a body, and then the lines of light are drawn onto it
  // the start: a spark, then a ball of particles that turns like a flock, and out of the ball the man.
  // Left alone for a while he settles back into the ball; a move, a key or a word brings him back.
  if (S.form < 1) { S.t0 = S.t0 || t; const u = clamp((t - S.t0 - .7) / 3.2); S.form = 1 - Math.pow(1 - u, 2.2); if (S.form >= 1) S.formedAt = t; }
  if (now - S.busyAt > 700) { S.busyAt = now; S.busy = !!document.querySelector(".overlay:not([hidden]), .drawer-wrap:not([hidden]), body.sheet-l, body.sheet-r"); }
  if (mode !== "idle" || S.busy) S.active = now;
  if (!S.woke && S.form >= 1 && t - S.formedAt > 1.3) { S.woke = true; S.active = now; }
  const wantRest = !S.woke ? 1 : now - S.active > REST_AFTER ? 1 : 0;
  S.rest = clamp(S.rest + clamp(wantRest - S.rest, -dt / 1.7, dt / 2.8));
  if (S.rest > .6) S.draw = 0;
  else if (S.rest < .2 && S.form >= 1 && S.draw < 1) { S.draw = Math.min(1, S.draw + dt / 1.9); if (S.draw >= 1) hello(); }
  if ((S.rest > .5) !== cl.contains("resting")) cl.toggle("resting", S.rest > .5);
  // how stirred up he is: it builds as the pointer moves over him, and drains once the pointer rests
  const still = now - S.moveAt > 380;
  if (still) S.energy = Math.max(0, S.energy - dt / 1.5);
  S.back += ((still ? 1 : 0) - S.back) * k(6);
  S.pws[0] += (S.pw[0] - S.pws[0]) * k(9); S.pws[1] += (S.pw[1] - S.pws[1]) * k(9);

  const pal = cl.contains("danger") ? PAL.danger : cl.contains("alert") ? PAL.alert : PAL[mode];
  const kc = k(5);
  const skin = cl.contains("danger") ? SKIN.danger : cl.contains("alert") ? SKIN.alert : SKIN[mode];
  lerp3(S.base, pal.base, kc); lerp3(S.hi, pal.hi, kc); lerp3(S.a, skin.a, kc); lerp3(S.b, skin.b, kc); lerp3(S.w, pal.w, kc); lerp3(S.s, skin.s, kc); lerp3(S.sh, skin.sh, kc);

  // he looks toward the pointer for a while, then goes back to a slow sway
  const look = clamp(1 - (now - S.ptrAt) / 5000);
  const yaw = S.ptr[0] * .5 * look + Math.sin(t * .37) * .2 * (1 - look * .7) + Math.sin(t * 1.1) * .012;
  const pitch = S.ptr[1] * .16 * look + Math.sin(t * .29) * .03 + S.listen * .05 - S.speak * S.level * .05 * Math.sin(t * 5.3);
  S.head[0] += (yaw - S.head[0]) * k(4); S.head[1] += (pitch - S.head[1]) * k(4);

  const u = P.u, awake = Math.max(S.think, S.listen * .7, S.speak * .55);
  gl.useProgram(P.p);
  gl.bindBuffer(gl.ARRAY_BUFFER, bufP);
  for (const [i, n, off] of [[0, 4, 0], [1, 4, 16], [2, 3, 32]]) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, 44, off); }
  gl.uniform3fv(u.uCam, CAM); gl.uniform3fv(u.uEmit, EMIT); gl.uniform2fv(u.uF, F); gl.uniform4fv(u.uView, view); gl.uniform1f(u.uPx, px);
  gl.uniform1f(u.uTime, t % 4096); gl.uniform1f(u.uForm, S.form); gl.uniform1f(u.uDraw, S.draw); gl.uniform1f(u.uLevel, S.level);
  gl.uniform1f(u.uListen, S.listen); gl.uniform1f(u.uThink, S.think); gl.uniform1f(u.uSpeak, S.speak);
  gl.uniform1f(u.uDissolve, REDUCED ? 0 : S.think * (.36 + .16 * Math.sin(t * 1.7)));
  gl.uniform1f(u.uAwake, awake);
  gl.uniform1f(u.uCore, .55 + S.listen * .25 + S.speak * .45 + S.think * .12 + .06 * Math.sin(t * 1.4));
  const man = 1 - S.rest;
  gl.uniform2f(u.uHead, S.head[0] * man, S.head[1] * man); gl.uniform2f(u.uBody, S.head[0] * .4 * man, S.head[1] * .3 * man);
  gl.uniform3fv(u.uBase, S.base); gl.uniform3fv(u.uHi, S.hi); gl.uniform3fv(u.uCoreA, S.a); gl.uniform3fv(u.uCoreB, S.b);
  gl.uniform3fv(u.uSkin, S.s); gl.uniform3fv(u.uSkinHi, S.sh); gl.uniform1f(u.uBack, S.back);
  S.rip += dt * (S.listen > S.speak ? -.2 : .24) * (1 + S.level * .8);
  gl.uniform1f(u.uRipPhase, S.rip - Math.floor(S.rip));
  gl.uniform1f(u.uRipple, Math.max(S.speak * (.3 + S.level * 1.25), S.listen * (.34 + S.level * 1.1)) * (S.form >= 1 ? 1 : 0) * (1 - S.rest));
  gl.uniform1f(u.uSpread, Math.min(view[2] * .95, .95 * K * 1.45));   // as wide as him and a little more, or the screen if that is narrower
  gl.uniform1f(u.uHaloCut, quality < 1 ? .14 : .3);
  gl.uniform3fv(u.uWarm, S.w); gl.uniform1f(u.uRest, S.rest); gl.uniform1f(u.uOrbR, orbR);
  gl.uniform3f(u.uPtr, S.pws[0], S.pws[1], S.energy * S.energy * (3 - 2 * S.energy) * (1 - S.think * .5)); gl.uniform3f(u.uHit, S.hit[0], S.hit[1], Math.min(9, (now - S.hitAt) / 1000));
  gl.enable(gl.BLEND);
  if (rt) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, rt.scene.fb); gl.viewport(0, 0, rt.scene.w, rt.scene.h);
    gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform1f(u.uHalo, 0); gl.drawArrays(gl.POINTS, 0, count);
    gl.disable(gl.BLEND);
    gl.bindBuffer(gl.ARRAY_BUFFER, bufQ); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.useProgram(SM.p);                                    // the smoke, small: it is soft, so it does not need to be sharp
    gl.bindFramebuffer(gl.FRAMEBUFFER, rt.bg.fb); gl.viewport(0, 0, rt.bg.w, rt.bg.h);
    gl.uniform1f(SM.u.uTime, t % 4096); gl.uniform1f(SM.u.uLevel, S.level); gl.uniform1f(SM.u.uAspect, W / H);
    gl.uniform3fv(SM.u.uTint, S.base); gl.uniform2f(SM.u.uHeadUv, headUv[0], headUv[1]);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.useProgram(B.p); gl.activeTexture(gl.TEXTURE0); gl.uniform1i(B.u.uTex, 0);
    const blur = (src, dst, dx, dy) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fb); gl.viewport(0, 0, dst.w, dst.h);
      gl.bindTexture(gl.TEXTURE_2D, src.tex); gl.uniform2f(B.u.uDir, dx, dy); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };
    blur(rt.scene, rt.a1, 1 / rt.a1.w, 0); blur(rt.a1, rt.a2, 0, 1 / rt.a2.h);
    blur(rt.a2, rt.b1, 1 / rt.b1.w, 0); blur(rt.b1, rt.b2, 0, 1 / rt.b2.h);
    blur(rt.b2, rt.c1, 1 / rt.c1.w, 0); blur(rt.c1, rt.c2, 0, 1 / rt.c2.h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, canvas.width, canvas.height);
    gl.useProgram(C2.p);
    [rt.scene, rt.a2, rt.b2, rt.c2, rt.bg].forEach((x, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, x.tex); });
    gl.uniform1i(C2.u.uS, 0); gl.uniform1i(C2.u.uB1, 1); gl.uniform1i(C2.u.uB2, 2); gl.uniform1i(C2.u.uB3, 3); gl.uniform1i(C2.u.uBg, 4);
    gl.uniform1f(C2.u.uTime, t % 4096); gl.uniform2f(C2.u.uRes, canvas.width, canvas.height);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.activeTexture(gl.TEXTURE0);
  } else {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(.004, .008, .04, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform1f(u.uHalo, 1); gl.drawArrays(gl.POINTS, 0, count);
    gl.uniform1f(u.uHalo, 0); gl.drawArrays(gl.POINTS, 0, count);
  }

  drawWave(t);

  // slow machine: halve the points once, early, rather than stutter forever
  if (quality > .5 && S.form < 1 && document.hasFocus()) { slow = dt > .034 ? slow + 1 : Math.max(0, slow - 1); if (slow > 60) { quality = .5; slow = 0; try { start(); } catch {} } }
}

if (canvas) {
  try { start(); body.classList.add("holo-on"); requestAnimationFrame(frame); }
  catch (e) { console.warn("hologram off:", e.message); body.classList.add("no-gl"); gl = null; }
  addEventListener("resize", size);
  new ResizeObserver(size).observe(canvas);
  canvas.addEventListener("webglcontextlost", e => e.preventDefault());
  canvas.addEventListener("webglcontextrestored", () => { try { start(); } catch {} });
  const stir = () => { S.active = performance.now(); };
  const onHim = el => el === canvas || el === body || el?.id === "reactor" || !!el?.classList?.contains("center");
  addEventListener("pointermove", e => {
    stir();
    const at = performance.now();
    if (e.pointerType !== "touch") { S.ptr = [(e.clientX / innerWidth) * 2 - 1, (e.clientY / innerHeight) * 2 - 1]; S.ptrAt = at; }
    if (!onHim(e.target)) { S.lastXY = null; return; }
    S.pw = toWorld(e.clientX, e.clientY);
    if (S.lastXY && !REDUCED) {
      const moved = Math.hypot(e.clientX - S.lastXY[0], e.clientY - S.lastXY[1]) / Math.min(W, H);
      if (moved > .002) { S.energy = Math.min(1, S.energy + moved * 1.1 * (1 - S.rest)); S.moveAt = at; }
    }
    S.lastXY = [e.clientX, e.clientY];
  }, { passive: true });
  addEventListener("pointerdown", e => {
    stir();
    const on = e.target;
    if (onHim(on)) { S.hit = toWorld(e.clientX, e.clientY); S.hitAt = performance.now(); }
  }, { passive: true });
  addEventListener("keydown", stir); addEventListener("wheel", stir, { passive: true });
  // a phone has no pointer: he looks the way you tilt it (where the phone allows that without asking)
  addEventListener("deviceorientation", e => {
    if (e.gamma == null || e.beta == null || !SMALL) return;
    S.ptr = [clamp(e.gamma / 28, -1, 1), clamp((e.beta - 50) / 40, -1, 1)]; S.ptrAt = performance.now();
  }, { passive: true });
}

// A thin wave above the box you type in: it moves with your voice while he listens, and with his while he talks.
const wave = document.getElementById("wave"), wctx = wave?.getContext("2d");
function drawWave(t) {
  if (!wctx) return;
  const amp = clamp(S.level * (S.listen + S.speak) * 2.3 + S.think * .1), on = amp > .012;
  if (on !== wave.classList.contains("on")) wave.classList.toggle("on", on);
  if (!on && !wave.dataset.dirty) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2), w = wave.clientWidth, h = wave.clientHeight;
  if (wave.width !== Math.round(w * dpr)) { wave.width = Math.round(w * dpr); wave.height = Math.round(h * dpr); }
  wctx.setTransform(dpr, 0, 0, dpr, 0, 0); wctx.clearRect(0, 0, w, h);
  wave.dataset.dirty = on ? "1" : "";
  if (!on) return;
  const rgb = S.hi.map(v => Math.round(v * 255)).join(",");
  for (let L = 0; L < 3; L++) {
    wctx.beginPath();
    for (let x = 0; x <= w; x += 3) {
      const u = x / w, env = Math.pow(Math.sin(u * Math.PI), 2.2);
      const y = h / 2 + Math.sin(u * (9 + L * 5) + t * (5.5 + L * 1.8) + L * 1.3) * (.55 + .45 * Math.sin(u * 3.1 - t * 1.3 + L * 2)) * env * amp * h * .48 * (1 - L * .2);
      x ? wctx.lineTo(x, y) : wctx.moveTo(x, y);
    }
    wctx.strokeStyle = `rgba(${rgb},${.85 - L * .28})`; wctx.lineWidth = 1.7 - L * .45; wctx.stroke();
  }
}

// The first time he stands there, he says hello by name (the name the page already shows on the account button).
let greeted = false;
function hello() {
  const el = document.getElementById("greet");
  if (greeted || !el || document.querySelector(".screen:not([hidden])")) return;
  greeted = true;
  const name = (document.getElementById("btn-me")?.title || "").split(" · ")[0].trim().split(" ")[0], h = new Date().getHours();
  el.querySelector("b").textContent = `Good ${h < 12 ? "morning" : h < 17 ? "afternoon" : "evening"}${name ? ", " + name : ""}`;
  body.classList.add("greeting");
  setTimeout(() => body.classList.remove("greeting"), 5600);
}

// ================================================================ the shell: two side sheets and a one-line ticker
const $ = s => document.querySelector(s);
const sheet = (side, open) => {
  body.classList.toggle("sheet-l", side === "l" && open); body.classList.toggle("sheet-r", side === "r" && open);
  $("#sheet-l-btn")?.setAttribute("aria-expanded", String(side === "l" && open));
  $("#sheet-r-btn")?.setAttribute("aria-expanded", String(side === "r" && open));
  if (side === "r" && open) { unseen = 0; badge(); }
};
let unseen = 0;
const badge = () => { const b = $("#sheet-r-count"); if (b) { b.textContent = unseen ? String(Math.min(99, unseen)) : ""; b.hidden = !unseen; } };
$("#sheet-l-btn")?.addEventListener("click", () => sheet("l", !body.classList.contains("sheet-l")));
$("#sheet-r-btn")?.addEventListener("click", () => sheet("r", !body.classList.contains("sheet-r")));
$("#sheet-scrim")?.addEventListener("click", () => sheet("", false));
for (const x of document.querySelectorAll(".sheet-x")) x.addEventListener("click", () => sheet("", false));
addEventListener("keydown", e => { if (e.key === "Escape" && (body.classList.contains("sheet-l") || body.classList.contains("sheet-r"))) sheet("", false); });

// The newest thing J.A.S.S.I did shows beside the figure for a few seconds. A report opens the sheet itself.
const feed = $("#feed"), tick = $("#tick");
let tickTimer = 0;
const showTick = li => {
  if (!tick || !li || li.classList.contains("empty")) return;
  const ttl = li.querySelector(".ttl")?.textContent?.trim() || li.textContent.trim().slice(0, 90);
  if (!ttl) return;
  tick.querySelector("b").textContent = ttl;
  tick.querySelector("span").textContent = li.querySelector(".say")?.textContent?.trim().slice(0, 140) || "";
  tick.className = "tick on " + (li.classList.contains("block") || li.classList.contains("blocked") ? "bad" : li.classList.contains("run") ? "run" : "ok");
  clearTimeout(tickTimer); tickTimer = setTimeout(() => tick.classList.remove("on"), 6500);
};
if (feed) new MutationObserver(muts => {
  let added = null;
  for (const m of muts) for (const n of m.addedNodes) if (n.nodeType === 1 && n.parentNode === feed) added = n;
  if (added) {
    S.active = performance.now();
    if (added.classList.contains("report") || added.querySelector?.(".report")) return sheet("r", true);
    if (!body.classList.contains("sheet-r") && !added.classList.contains("empty")) { unseen++; badge(); }
    showTick(added);
  } else if (tick?.classList.contains("on") && feed.firstElementChild) showTick(feed.firstElementChild);
}).observe(feed, { childList: true, subtree: true, characterData: true });
tick?.addEventListener("click", () => sheet("r", true));
