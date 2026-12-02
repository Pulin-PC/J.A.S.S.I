// Small shared tools for the Quest room: vector maths, shader set-up, and the colours each kind of memory has.
export const TAU = Math.PI * 2;
export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
export const mix = (a, b, t) => a + (b - a) * t;
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mulS = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const len = a => Math.hypot(a[0], a[1], a[2]);
export const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
export const norm = a => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
export const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
/** Which way is "right" for something standing upright and facing `to` (a flat direction). */
export const rightOf = to => norm([to[2], 0, -to[0]]);

export function mul4(out, a, b) {                 // out = a · b (column-major, as WebGL and WebXR give them)
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++)
    out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return out;
}

export function program(gl, vert, frag) {
  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || "shader"); return s; };
  const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, vert)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, frag)); gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || "link");
  const u = {}; for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) { const name = gl.getActiveUniform(p, i).name; u[name] = gl.getUniformLocation(p, name); }
  return { p, u };
}

// The same colours as the Memory screen (person, app, day, note), plus green for invoices and red for trouble.
export const GROUPS = {
  person: { name: "Person", css: "#ff5c8a", rgb: [1.0, 0.36, 0.54] },
  app: { name: "App", css: "#46ecff", rgb: [0.27, 0.93, 1.0] },
  day: { name: "Day", css: "#ffb547", rgb: [1.0, 0.71, 0.28] },
  invoice: { name: "Invoice", css: "#6bffb8", rgb: [0.42, 1.0, 0.72] },
  note: { name: "Note", css: "#b18cff", rgb: [0.69, 0.55, 1.0] },
};
export const RED = [1.0, 0.2, 0.16], RED_CSS = "#ff5a4f";
export const kindOf = n => (String(n.id).startsWith("Invoices/") ? "invoice" : GROUPS[n.g] ? n.g : "note");
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** A short name to float beside a dot: "2026-11-26" becomes "26 Nov". */
export const shortName = name => (/^\d{4}-\d\d-\d\d$/.test(name) ? `${+name.slice(8)} ${MON[+name.slice(5, 7) - 1] || ""}` : String(name).length > 22 ? String(name).slice(0, 21) + "…" : String(name));
