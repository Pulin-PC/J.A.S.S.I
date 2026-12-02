// The Quest room page: pairs the headset, then opens mixed reality (your real room, with J.A.S.S.I's memory in it).
// New code only. On a flat screen (the computer, or the headset before you step in) the same scene runs as a preview,
// with the mouse as your hand: point at a dot and click it, drag a dot to the bin, turn the wheel to open the map.
//
//   pairing     POST /quest/pair        (server/questdoor.js)
//   the memory  GET  /api/memory/graph, /api/memory/note   (read only)
//   the voice   POST /quest/speak       (./voice.js)
//   the scene   ./stage.js
import { makeStage } from "./stage.js";
import { makeVoice } from "./voice.js";

const $ = s => document.querySelector(s);
const canvas = $("#gl"), statusEl = $("#status"), pairForm = $("#pair"), codeIn = $("#code"), errEl = $("#err"), enterBtn = $("#enter"), hints = $("#hints");
const say = text => { statusEl.textContent = text; };
const voice = makeVoice();

// ---------------------------------------------------------------- small sounds, made here (no files to load)
const tone = (f0, f1, dur, gain = .06, type = "sine") => {
  const ac = voice.ctx();
  if (!ac || ac.state !== "running") return;
  const t = ac.currentTime, o = ac.createOscillator(), g = ac.createGain();
  o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + dur);
  g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(gain, t + .01); g.gain.exponentialRampToValueAtTime(.0001, t + dur);
  o.connect(g).connect(ac.destination); o.start(t); o.stop(t + dur + .03);
};
const CUES = {
  pinch: () => tone(1500, 2100, .06, .035),
  grab: () => { tone(300, 540, .15, .08); tone(900, 1350, .11, .03, "triangle"); },
  stretch: () => tone(420, 720, .24, .055, "triangle"),
  drop: () => tone(620, 290, .17, .055),
  enter: () => { tone(196, 784, 1.0, .05); tone(294, 1176, 1.25, .03, "triangle"); },
};

const getNote = async id => { const r = await fetch("/api/memory/note?id=" + encodeURIComponent(id), { cache: "no-store" }); return r.ok ? r.json() : null; };
const gl = canvas.getContext("webgl2", { xrCompatible: true, alpha: true, antialias: true, powerPreference: "high-performance" });
let stage = null;
try { if (gl) stage = makeStage(gl, { cue: name => CUES[name]?.(), voice, getNote }); } catch (e) { console.error(e); }
let who = "", greeted = false;
const greet = () => { if (greeted || !stage) return; greeted = true; stage.greet(who); };

// ---------------------------------------------------------------- the preview on a flat screen
function perspective(fovY, aspect, near, far) {
  const f = 1 / Math.tan(fovY / 2), m = new Float32Array(16);
  m[0] = f / aspect; m[5] = f; m[10] = (far + near) / (near - far); m[11] = -1; m[14] = 2 * far * near / (near - far);
  return m;
}
function lookAt(eye, at) {
  let zx = eye[0] - at[0], zy = eye[1] - at[1], zz = eye[2] - at[2]; const zl = Math.hypot(zx, zy, zz) || 1; zx /= zl; zy /= zl; zz /= zl;
  let xx = zz, xz = -zx; const xl = Math.hypot(xx, xz) || 1; xx /= xl; xz /= xl;                 // right = up × back, with up = (0,1,0)
  const yx = zy * xz, yy = zz * xx - zx * xz, yz = -zy * xx;                                      // true up = back × right
  return new Float32Array([xx, yx, zx, 0, 0, yy, zy, 0, xz, yz, zz, 0,
    -(xx * eye[0] + xz * eye[2]), -(yx * eye[0] + yy * eye[1] + yz * eye[2]), -(zx * eye[0] + zy * eye[1] + zz * eye[2]), 1]);
}
const look = { a: 0, b: 0, down: false, x: 0, y: 0 }, mouse = { x: 0, y: 0, down: false, seen: false };
canvas.addEventListener("pointerdown", e => {
  voice.unlock(); greet();
  mouse.x = e.clientX; mouse.y = e.clientY; mouse.seen = true;
  if (stage?.hot) mouse.down = true; else { look.down = true; look.x = e.clientX; look.y = e.clientY; }   // on something: that is a pinch. On nothing: turn the view
});
addEventListener("pointerup", () => { look.down = mouse.down = false; });
addEventListener("pointermove", e => {
  mouse.x = e.clientX; mouse.y = e.clientY; mouse.seen = true;
  if (!look.down) return;
  look.a -= (e.clientX - look.x) * .006; look.b = Math.max(-.5, Math.min(.6, look.b + (e.clientY - look.y) * .004)); look.x = e.clientX; look.y = e.clientY;
});
addEventListener("wheel", e => { if (stage && !session) stage.wheel(e.deltaY); }, { passive: true });

let session = null, ref = null, last = 0;
const FLAT_HEAD = { pos: [0, 1.5, 0], fwd: [0, 0, -1] };
let seen = null;                                  // the last view drawn on the flat screen (for ?debug)
function flatFrame(ms) {
  if (session || !stage) return;
  requestAnimationFrame(flatFrame);
  flatTick(ms);
}
function flatTick(ms) {
  const dpr = Math.min(devicePixelRatio || 1, 2), cw = canvas.clientWidth, ch = canvas.clientHeight, w = Math.round(cw * dpr), h = Math.round(ch * dpr);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const dt = last ? (ms - last) / 1000 : 0.016; last = ms;
  const c = stage.orb.pos, r = 1.3 + (stage.orb.scale - 1) * .2, at = [c[0], c[1] + 0.06, c[2]];
  const eye = [c[0] + Math.sin(look.a) * r, c[1] + 0.2 + look.b, c[2] + Math.cos(look.a) * r];
  const proj = perspective(.9, w / Math.max(1, h), .05, 60), view = lookAt(eye, at);
  // where the mouse points, as a line from the eye into the room
  const nx = (mouse.x / Math.max(1, cw)) * 2 - 1, ny = 1 - (mouse.y / Math.max(1, ch)) * 2, ax = nx / proj[0], ay = ny / proj[5];
  let dx = view[0] * ax + view[1] * ay - view[2], dy = view[4] * ax + view[5] * ay - view[6], dz = view[8] * ax + view[9] * ay - view[10];
  const dl = Math.hypot(dx, dy, dz) || 1; dx /= dl; dy /= dl; dz /= dl;
  const fl = Math.hypot(at[0] - eye[0], at[1] - eye[1], at[2] - eye[2]) || 1;
  stage.update(dt, { hands: [], head: { pos: eye, fwd: [(at[0] - eye[0]) / fl, (at[1] - eye[1]) / fl, (at[2] - eye[2]) / fl] }, pointer: mouse.seen ? { origin: eye, dir: [dx, dy, dz], down: mouse.down } : null });
  canvas.style.cursor = stage.hot ? "pointer" : "grab";
  gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, w, h); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
  stage.draw(proj, view, h, eye);
  seen = { proj, view, cw, ch };
}

// With ?debug on the address, the page hands its scene to the console, so it can be stepped and checked without a headset.
if (new URLSearchParams(location.search).has("debug")) window.__room = {
  get stage() { return stage; }, voice, mouse, look,
  step: (n = 60, dt = 16.7) => { for (let i = 0; i < n; i++) flatTick(last + dt); },
  at: p => {
    const { proj: P, view: V, cw, ch } = seen, x = V[0] * p[0] + V[4] * p[1] + V[8] * p[2] + V[12], y = V[1] * p[0] + V[5] * p[1] + V[9] * p[2] + V[13], z = V[2] * p[0] + V[6] * p[1] + V[10] * p[2] + V[14];
    return [Math.round((P[0] * x / -z * .5 + .5) * cw), Math.round((1 - (P[5] * y / -z * .5 + .5)) * ch)];
  },
};

// ---------------------------------------------------------------- mixed reality: the real room with the scene in it
const joints = [new Float32Array(25 * 16), new Float32Array(25 * 16)];
function roomFrame(ms, frame) {
  if (!session) return;
  session.requestAnimationFrame(roomFrame);
  const pose = frame.getViewerPose(ref);
  if (!pose) return;
  const dt = last ? (ms - last) / 1000 : 0.011; last = ms;
  const hands = [null, null];
  for (const src of session.inputSources) {
    const i = src.handedness === "left" ? 0 : 1;
    if (src.hand) hands[i] = { joints: frame.fillPoses(src.hand.values(), ref, joints[i]) ? joints[i] : null };
    else if (src.gripSpace) { const g = frame.getPose(src.gripSpace, ref)?.transform.position; hands[i] = { point: g ? [g.x, g.y, g.z] : null, pinch: !!src.gamepad?.buttons?.[0]?.pressed }; }
  }
  const m = pose.transform.matrix;
  stage.update(dt, { hands, head: { pos: [m[12], m[13], m[14]], fwd: [-m[8], -m[9], -m[10]] } });
  const layer = session.renderState.baseLayer;
  gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
  gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);   // clear to nothing: the room shows through
  for (const view of pose.views) {
    const v = layer.getViewport(view), e = view.transform.position;
    gl.viewport(v.x, v.y, v.width, v.height);
    stage.draw(view.projectionMatrix, view.transform.inverse.matrix, v.height, [e.x, e.y, e.z]);
  }
}

async function enter() {
  if (session || !stage) return;
  voice.unlock();
  enterBtn.disabled = true;
  try {
    const s = await navigator.xr.requestSession("immersive-ar", { requiredFeatures: ["local-floor"], optionalFeatures: ["hand-tracking"] });
    await gl.makeXRCompatible();
    s.updateRenderState({ baseLayer: new XRWebGLLayer(s, gl, { alpha: true, antialias: true }) });
    ref = await s.requestReferenceSpace("local-floor");
    s.addEventListener("end", () => { session = null; last = 0; voice.stop(); stage.place(FLAT_HEAD); document.body.classList.remove("in-room"); enterBtn.disabled = false; requestAnimationFrame(flatFrame); });
    session = s; last = 0; stage.reset();
    document.body.classList.add("in-room");
    CUES.enter();
    s.requestAnimationFrame(roomFrame);
    greeted = true; setTimeout(() => { if (session === s) stage.greet(who); }, 2600);   // it greets you once it has formed
  } catch (e) {
    console.error(e); enterBtn.disabled = false;
    say("The room couldn't open. Check that hand tracking is on in the headset's settings, then try again.");
  }
}
enterBtn.addEventListener("click", enter);

// ---------------------------------------------------------------- the memory: the map first, then every note's text, then the voice lines likely to be asked for
async function memories() {
  try {
    const r = await fetch("/api/memory/graph", { cache: "no-store" });
    if (!r.ok) return "";
    const g = await r.json(), ids = (g.nodes || []).map(n => n.id).slice(0, 400);
    stage.setGraph(g);
    let k = 0;
    Promise.all(Array.from({ length: 6 }, async () => { while (k < ids.length) { const id = ids[k++]; try { const note = await getNote(id); if (note) stage.setNote(id, note); } catch {} } }))
      .then(() => { for (const line of stage.lines(who)) voice.preload(line); });
    const n = g.total ?? ids.length;
    return Number.isFinite(n) ? `${n} ${n === 1 ? "memory" : "memories"} ready` : "";
  } catch { return ""; }
}

// ---------------------------------------------------------------- pairing, and what to show when
async function ready(onThisComputer) {
  pairForm.hidden = true;
  const count = await memories();
  const can = stage && navigator.xr && await navigator.xr.isSessionSupported("immersive-ar").catch(() => false);
  if (can) { enterBtn.hidden = false; hints.hidden = false; say(count ? `Paired · ${count}` : "Paired"); enterBtn.focus(); }
  else if (onThisComputer) say(`Preview on this computer${count ? " · " + count : ""}. Turn the wheel to open the map, click a dot to read it, drag a dot to the bin.`);
  else say(`Paired${count ? " · " + count : ""}. Open this page in the Meta Quest's own browser to step into the room.`);
}
pairForm.addEventListener("submit", async e => {
  e.preventDefault(); errEl.textContent = "";
  const code = codeIn.value.replace(/\D/g, "");
  if (code.length !== 6) { errEl.textContent = "The code has 6 digits."; return; }
  try {
    const r = await fetch("/quest/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }) });
    const b = await r.json().catch(() => ({}));
    if (r.ok && b.ok) { try { who = (await (await fetch("/quest/me", { cache: "no-store" })).json()).name || ""; } catch {} return ready(false); }
    codeIn.value = "";
    errEl.textContent = r.status === 429 ? `Too many wrong tries. Wait ${b.wait || 60} seconds; the computer now shows a new code.`
      : `That code didn't match. ${b.left ? b.left + (b.left === 1 ? " try" : " tries") + " left." : ""}`;
  } catch { errEl.textContent = "The computer didn't answer. Check that both are on the same Wi-Fi."; }
});

(async function boot() {
  if (!stage) { say("This browser can't draw the room (WebGL 2 is missing)."); return; }
  stage.place(FLAT_HEAD);
  requestAnimationFrame(flatFrame);
  let me = null;
  try { const r = await fetch("/quest/me", { cache: "no-store" }); if (r.ok && (r.headers.get("content-type") || "").includes("json")) me = await r.json(); } catch {}
  if (!me) { voice.mute(); return ready(true); }  // opened on the computer itself: there is no door here, only the preview (and no voice to fetch)
  who = me.name || "";
  if (me.paired) return ready(false);
  say("This headset isn't paired with your computer yet.");
  pairForm.hidden = false; codeIn.focus();
})();
