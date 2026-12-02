// J.A.S.S.I's figure, standing in the room: the purple head-and-shoulders made of contour lines, with the orange-gold
// light in the face and down the throat. This is a copy (a fork) of the figure in public/holo.js, which is not touched:
// the same curves, the same kinds of points, the same colours. What changed is only where it is drawn: in the real
// room, life size, seen from any side, instead of flat on a screen. The screen-only parts (ribbons, motes, the resting
// ball, the mouse stir) are left out.
import { program, clamp, sstep, TAU } from "./kit.js";

// ================================================================ the figure, worked out from a few curves (as in holo.js)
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
const heatAt = (th, y) => { const h = head(y); return h ? gss(th, 0, .62) * gss(h.t, .42, .3) * (Math.cos(th) > 0 ? 1 : 0) : 0; };
const fadeAt = (x, y) => sstep(FLOOR + .02, FLOOR + .34, y - .1 * x * x);

// kinds: 0 the body's contour lines · 1 dust on the skin · 2 the core behind the face · 3 veins · 4 particles drifting off
//        8 the spark it all comes from · 9 rings round the head while it talks
function build(q) {
  const out = [];
  let seedN = 0;
  const rnd = () => { seedN = (seedN * 1664525 + 1013904223) >>> 0; return seedN / 4294967296; };
  const put = (x, y, z, nx, ny, nz, kind, a = 0, b = 0, c = 1) => out.push(x * K, wy(y), z * K, rnd(), nx, ny, nz, kind, a, b, c);
  const raw = (x, y, z, kind, a = 0, b = 0) => out.push(x, y, z, rnd(), 0, 0, 1, kind, a, b, 1);
  const p = [0, 0, 0], n = [0, 0, 0];

  // 0 · contour lines: where a sheet at a fixed depth cuts the figure, like the height lines on a map
  const zAt = (th, y) => surfR(th, y) * Math.cos(th);
  const D = 330 * q, dy = .004 / q, dz = .02 / Math.sqrt(q);
  const emit = (line, z) => {
    let total = 0; const L = [0];
    for (let i = 1; i < line.length; i++) { total += Math.hypot(line[i][2] - line[i - 1][2], line[i][1] - line[i - 1][1]); L.push(total); }
    const count = Math.round(total * D), off = rnd();
    let k = 0;
    for (let i = 0; i < count; i++) {
      const d = ((i + off) / count) * total;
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
      let run = vi * .13;
      for (let s = 0; s < v.length - 1; s++) {
        const a = v[Math.max(0, s - 1)], b = v[s], c = v[s + 1], d = v[Math.min(v.length - 1, s + 2)];
        const steps = Math.ceil(Math.hypot(c[0] - b[0], (c[1] - b[1]) * 2.4) * 150 * q);
        for (let i = 0; i < steps; i++) {
          const t = i / steps, th = side * cr(a[0], b[0], c[0], d[0], t), y = cr(a[1], b[1], c[1], d[1], t);
          surfP(th, y, p); surfN(th, y, n);
          run += 1 / (150 * q);
          put(p[0] + n[0] * .008, y + n[1] * .008, p[2] + n[2] * .008, n[0], n[1], n[2], 3, 0, run, fadeAt(p[0], y));
        }
      }
    }
  });
  // 8 the spark
  raw(0, 0, 0, 8);
  // 9 rings that travel out from the head while it talks (placed by the shader)
  for (let i = 0; i < 7; i++) for (let k = 0, c = Math.round(330 * q); k < c; k++) { const a = k / c * TAU; raw(Math.cos(a), Math.sin(a), i, 9, 0, k / c); }
  return new Float32Array(out);
}

// ================================================================ shaders: the body's own motion and light are as in holo.js
const VERT = `#version 300 es
precision highp float;
layout(location=0) in vec4 aA;   // where it belongs (xyz), its own random number
layout(location=1) in vec4 aB;   // which way the skin faces (xyz), what kind of point it is
layout(location=2) in vec3 aC;   // two numbers that depend on the kind, and how much it fades near the bottom
uniform mat4 uVP;
uniform vec3 uOrigin;            // where the figure stands in the room (the base of its neck)
uniform vec3 uCam;               // the eye, in the figure's own space
uniform vec3 uHi, uSkin, uSkinHi, uCoreA, uCoreB;
uniform vec2 uHead;
uniform float uYaw, uS, uTime, uForm, uLevel, uSpeak, uCore, uPx, uUnit, uGain, uHaloCut, uRipple, uRipPhase;
uniform mediump float uHalo;
out vec3 vCol;
const vec3 EMIT = vec3(0., 1.14, .16);
float hash(float n) { return fract(sin(n) * 43758.5453); }
vec3 rotY(vec3 p, float a) { float c = cos(a), s = sin(a); return vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z); }
vec3 rotX(vec3 p, float a) { float c = cos(a), s = sin(a); return vec3(p.x, c * p.y - s * p.z, s * p.y + c * p.z); }
vec3 turn(vec3 v, float y0) {            // the head turns on the neck
  float w = smoothstep(1.149, 1.341, y0);
  return rotX(rotY(v, uHead.x * w), uHead.y * w);
}
vec3 pose(vec3 p, float y0) {
  float w = smoothstep(1.149, 1.341, y0);
  vec3 q = p - vec3(0., 1.226, 0.);
  return rotX(rotY(q, uHead.x * w), uHead.y * w) + vec3(0., 1.226, 0.);
}
void main() {
  vec3 T = aA.xyz, N = aB.xyz;
  float seed = aA.w, kind = aB.w;
  float n1 = hash(seed * 91.7), n2 = hash(seed * 37.3), n3 = hash(seed * 11.9);
  vec3 W, col = uSkin;
  float bright = 0., size = 1.3, halo = 0.;

  if (kind < 4.5) {
    // --- the body
    float delay = seed * .34 + clamp(distance(T.xy, EMIT.xy) / .95, 0., 1.) * .36;   // what is near the spark arrives first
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
      float life = fract(uTime * (.06 + .09 * n1) * (1.7 + uLevel * 1.4) + seed * 7.);
      R += N * life * (.07 + .2 * n2) * (1. + uLevel * 1.6);
      R += vec3(sin(seed * 40. + uTime * .6) * .06 * life, life * life * (.14 + .22 * n3), 0.);
      fadeOut = (1. - life) * smoothstep(0., .12, life);
    }
    if (kind > 1.5 && kind < 2.5) {
      vec3 c = vec3(0., 1.457, .0816);
      R = c + (T - c) * (1. + uLevel * .5 + .06 * sin(uTime * 2. + seed * 40.)) + .0067 * vec3(sin(uTime * 1.7 + seed * 90.), cos(uTime * 1.3 + seed * 70.), 0.);
    }
    W = pose(R, T.y);
    float flight = 0.;
    if (e < 1.) {                                                     // still flying in from the spark
      vec3 piv = vec3(0., EMIT.y, 0.), q = W - piv;
      float ang = (1. - e) * (1. - e) * (3.6 + n1 * 2.8), c = cos(ang), s = sin(ang);
      q = vec3(c * q.x - s * q.y, s * q.x + c * q.y, q.z) * (1. + (1. - e) * .5 * sin(p * 3.1416));
      vec3 F = piv + q + (vec3(n1, n2, n3) - .5) * .32 * (1. - e) * sin(p * 3.1416);
      W = mix(EMIT, F, smoothstep(0., .5, p));
      flight = 1. - e;
    }
    vec3 Nw = turn(N, T.y), V = normalize(uCam - W);
    float ndv = dot(Nw, V);
    float rim = pow(1. - abs(ndv), 2.1);
    float facing = mix(.14, 1., smoothstep(-.1, .25, ndv));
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
      float heat = aC.x, lookAtUs = mix(.3, 1., smoothstep(-.1, .5, dot(turn(vec3(0., 0., 1.), 1.5), V)));
      col = mix(uCoreA, uCoreB, heat * (.5 + uLevel * .6));
      bright = uCore * heat * (.2 + uLevel * .8 + .06 * sin(uTime * 3. + seed * 30.)) * lookAtUs;
      size = 2.6 + uLevel * 2.2;
      halo = 1.2;
    } else if (kind < 3.5) {
      float pulse = pow(.5 + .5 * sin(aC.y * 17. - uTime * (2. + uSpeak * 5.)), 6.);
      col = mix(uCoreA, uCoreB, pulse);
      bright = facing * (.3 + pulse * (.55 + uLevel * 1.6) + uSpeak * .25) * uCore * 1.25;
      size = 1.7 + pulse * 1.2;
      halo = .5 + pulse;
    } else {
      bright = .42 * fadeOut * (.7 + uLevel * 1.6) * n2;
      col = mix(uSkin, uSkinHi, .45);
      size = .9 + n3 * 1.5;
    }
    bright = bright * aC.z * smoothstep(0., .04, p) * (1. + flight * .5);
    col = mix(col, uHi, flight * .6);
    size *= 1. + flight * .7;
  } else if (kind > 8.5) {
    // --- rings round the head, travelling outward while it talks
    float f = fract(T.z / 7. + uRipPhase);
    float r = (.5 + f * 1.15 + uLevel * .04 * sin(aC.y * 6.2832 * 9. + uTime * 6. + T.z * 2.)) * .48;
    W = pose(vec3(0., 1.485, .019), 1.485) + vec3(T.x * r * .94, T.y * r, 0.);
    bright = uRipple * sin(f * 3.1416) * (1. - f * .5) * 1.3;
    col = mix(uSkin, uSkinHi, .35);
    size = 1.45;
  } else {
    // --- the spark everything flies out of
    W = EMIT;
    float f = 1. - smoothstep(.45, 1., uForm);
    bright = 1.3 * f * smoothstep(0., .03, uForm);
    col = mix(uHi, vec3(1.), .6);
    size = 4. + 15. * f * (.75 + .25 * sin(uTime * 11.));
    halo = 5.;
  }

  // out of the figure's own space and into the room: life size, turned to face whoever is looking
  vec3 P = uOrigin + rotY((W - vec3(0., 1.24, 0.)) * uS, uYaw);
  gl_Position = uVP * vec4(P, 1.);
  float w = max(gl_Position.w, .01);
  float px = uUnit * uS * uPx / w;
  bright *= uGain * smoothstep(.08, .3, w);
  if (uHalo > .5) {
    if (halo <= 0.) { gl_Position = vec4(2., 2., 2., 1.); gl_PointSize = 1.; }
    else { gl_PointSize = min(size * px * 5.5, 110.); bright *= halo * .5; }
  } else {
    float ps = size * px;
    gl_PointSize = clamp(ps, 1., 40.);
    bright *= min(1., ps + .25);                 // a point smaller than one pixel is dimmer, not bigger
  }
  vCol = col * bright;
}`;
const FRAG = `#version 300 es
precision mediump float;
uniform float uHalo;
in vec3 vCol; out vec4 o;
void main() {
  float r = length(gl_PointCoord - .5) * 2.;
  if (r > 1.) discard;
  float a = uHalo > .5 ? pow(1. - r, 2.4) * .13 : smoothstep(1., .2, r);
  vec3 c = vCol * a;
  o = vec4(c, max(c.r, max(c.g, c.b)) * .5);
}`;

// The approved colours: violet-blue body, a warm light in the face and down the throat (holo.js: SKIN.idle / SKIN.speak).
const IDLE = { s: [.30, .18, 1.0], sh: [.66, .56, 1.0], a: [1.0, .36, .04], b: [1.0, .84, .30] };
const SPEAK = { s: [.32, .20, 1.0], sh: [.72, .62, 1.0], a: [1.0, .38, .03], b: [1.0, .90, .38] };
const HI = [.70, .82, 1.0];
const SCALE = .5;                 // the curves' own ruler to metres: the head comes out about 24 cm tall
const blend = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

export function makeFigure(gl, { quality = .8 } = {}) {
  const prog = program(gl, VERT, FRAG), data = build(quality), count = data.length / 11;
  const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 44, 0);
  gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 44, 16);
  gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 44, 32);
  gl.bindVertexArray(null);

  const f = { pos: [0, 1.3, -1.3], yaw: 0, form: 0, level: 0, speak: 0, head: [0, 0], on: false, count, scale: SCALE };
  let time = 0, rip = 0;

  /** Stand here (the base of the neck), facing that way, and form again out of a spark. */
  f.place = (pos, yaw) => { f.pos = [...pos]; f.yaw = yaw; f.form = 0; f.on = true; };
  /** Where its face is, for anything that wants to sit beside it. */
  f.face = () => [f.pos[0], f.pos[1] + .125, f.pos[2]];

  f.update = (dt, { level = 0, speaking = false, eye = null } = {}) => {
    time += dt;
    if (f.on) f.form = Math.min(1, f.form + dt / 3.4);
    f.level += (level - f.level) * (1 - Math.exp(-dt * 18));
    f.speak += ((speaking ? 1 : 0) - f.speak) * (1 - Math.exp(-dt * 5));
    rip += dt * (.22 + f.speak * .3);
    let lead = 0;
    if (eye) {                                    // it turns to whoever is looking: the head first, the shoulders after
      const want = Math.atan2(eye[0] - f.pos[0], eye[2] - f.pos[2]);
      let d = want - f.yaw; d = Math.atan2(Math.sin(d), Math.cos(d));
      f.yaw += d * (1 - Math.exp(-dt * 1.1));
      lead = clamp(d, -.7, .7);
    }
    f.head[0] = lead + .06 * Math.sin(time * .37);
    f.head[1] = .035 * Math.sin(time * .53) + f.level * .03;
  };

  const cam = [0, 0, 0];
  /** Draw once for one eye. `eye` is where that eye is in the room. Expects additive blending to be on. */
  f.draw = (VP, px, eye) => {
    if (!f.on) return;
    const dx = (eye[0] - f.pos[0]) / SCALE, dy = (eye[1] - f.pos[1]) / SCALE, dz = (eye[2] - f.pos[2]) / SCALE, c = Math.cos(-f.yaw), s = Math.sin(-f.yaw);
    cam[0] = c * dx + s * dz; cam[1] = dy + 1.24; cam[2] = -s * dx + c * dz;
    const u = prog.u, t = f.speak, A = blend(IDLE.a, SPEAK.a, t), B = blend(IDLE.b, SPEAK.b, t);
    gl.useProgram(prog.p);
    gl.uniformMatrix4fv(u.uVP, false, VP); gl.uniform3fv(u.uOrigin, f.pos); gl.uniform3fv(u.uCam, cam);
    gl.uniform3fv(u.uHi, HI); gl.uniform3fv(u.uSkin, blend(IDLE.s, SPEAK.s, t)); gl.uniform3fv(u.uSkinHi, blend(IDLE.sh, SPEAK.sh, t));
    gl.uniform3fv(u.uCoreA, A); gl.uniform3fv(u.uCoreB, B); gl.uniform2fv(u.uHead, f.head);
    gl.uniform1f(u.uYaw, f.yaw); gl.uniform1f(u.uS, SCALE); gl.uniform1f(u.uTime, time); gl.uniform1f(u.uForm, f.form);
    gl.uniform1f(u.uLevel, f.level); gl.uniform1f(u.uSpeak, f.speak); gl.uniform1f(u.uCore, .55 + f.speak * .45 + .06 * Math.sin(time * 1.4));
    gl.uniform1f(u.uPx, px); gl.uniform1f(u.uUnit, .0032); gl.uniform1f(u.uGain, .85); gl.uniform1f(u.uHaloCut, .14);
    gl.uniform1f(u.uRipple, f.speak * (.3 + f.level * 1.25) * (f.form >= 1 ? 1 : 0)); gl.uniform1f(u.uRipPhase, rip - Math.floor(rip));
    gl.bindVertexArray(vao);
    gl.uniform1f(u.uHalo, 0); gl.drawArrays(gl.POINTS, 0, count);
    gl.uniform1f(u.uHalo, 1); gl.drawArrays(gl.POINTS, 0, count);
    gl.bindVertexArray(null);
  };
  return f;
}
