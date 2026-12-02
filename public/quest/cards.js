// Flat things that float in the room: the long side panel that shows a memory's text, the words under J.A.S.S.I's
// figure, and name tags. Each is painted on an ordinary canvas (so text is sharp and wraps properly), then shown in the
// room as a picture on a rectangle.
import { program, GROUPS, RED_CSS, kindOf } from "./kit.js";

const VERT = `#version 300 es
layout(location=0) in vec2 aP;
uniform mat4 uVP; uniform vec3 uC, uR, uU; uniform vec4 uUV;
out vec2 vUv;
void main() { vUv = uUV.xy + vec2(aP.x * .5 + .5, .5 - aP.y * .5) * uUV.zw; gl_Position = uVP * vec4(uC + uR * aP.x + uU * aP.y, 1.); }`;
const FRAG = `#version 300 es
precision mediump float;
uniform sampler2D uTex; uniform float uAlpha;
in vec2 vUv; out vec4 o;
void main() { o = texture(uTex, vUv) * uAlpha; }`;

/** Draws pictures on rectangles in the room. A rectangle is its middle, half its width (a direction) and half its height. */
export function makeQuads(gl) {
  const prog = program(gl, VERT, FRAG), u = prog.u;
  const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);
  const ALL = [0, 0, 1, 1];
  return {
    begin(VP) { gl.useProgram(prog.p); gl.uniformMatrix4fv(u.uVP, false, VP); gl.uniform1i(u.uTex, 0); gl.activeTexture(gl.TEXTURE0); gl.bindVertexArray(vao); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); },
    draw(tex, c, r, up, uv = ALL, alpha = 1) {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform3fv(u.uC, c); gl.uniform3fv(u.uR, r); gl.uniform3fv(u.uU, up); gl.uniform4fv(u.uUV, uv); gl.uniform1f(u.uAlpha, alpha);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
    end() { gl.bindVertexArray(null); },
  };
}

/** A canvas to paint on, and the picture of it the room can show. Call upload() after painting. */
export function makeCard(gl, w, h) {
  const canvas = document.createElement("canvas"); canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext("2d"), tex = gl.createTexture();
  const upload = () => {
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  };
  upload();
  return { canvas, ctx, tex, upload };
}

// ---------------------------------------------------------------- reading a note
const plain = s => s.replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g, (_, a, b) => b || a.split("/").pop()).replace(/\*\*|__|`/g, "");
const WHEN = /^(\S+ ){0,2}\d{1,2}:\d\d(:\d\d)?$/;

/** A note's text, taken apart for showing: its title, the line J.A.S.S.I says for it, its warning, and its lines. */
export function readNote(text) {
  let body = String(text || "").replace(/\r/g, ""), say = "";
  const fm = /^---\n([\s\S]*?)\n---\n?/.exec(body);
  if (fm) { body = body.slice(fm[0].length); const m = /^say:\s*(.+)$/m.exec(fm[1]); if (m) { try { say = String(JSON.parse(m[1])); } catch { say = m[1]; } } }
  const blocks = []; let title = "", alert = "", warns = 0, entries = 0;
  for (const raw of body.split("\n")) {
    const l = raw.trim();
    if (!l || l.startsWith("<!--")) continue;
    if (l.startsWith("# ")) { if (!title) title = plain(l.slice(2)); else blocks.push({ k: "h", text: plain(l.slice(2)) }); }
    else if (/^#{2,}\s/.test(l)) blocks.push({ k: "h", text: plain(l.replace(/^#+\s*/, "")) });
    else if (l.startsWith("⚠")) alert = plain(l.replace(/^⚠\s*/, ""));
    else if (/^[-*]\s/.test(l)) {
      const parts = plain(l.slice(2)).split(" · "), warn = l.includes("⚠");
      let head = "", tail = "";
      if (parts.length > 1 && WHEN.test(parts[0])) head = parts.shift();
      if (parts.length > 2) tail = parts.splice(-2).join(" · "); else if (parts.length === 2 && parts[1].length < 24) tail = parts.pop();
      if (warn) warns++;
      if (head) entries++;
      blocks.push({ k: "li", head, text: parts.join(" · "), tail, warn });
    } else blocks.push({ k: "p", text: plain(l) });
  }
  return { title, say, alert, warns, entries, blocks };
}

// ---------------------------------------------------------------- painting
const FONT = 'ui-rounded, system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", sans-serif';
const INK = "#eafcff", SOFT = "rgba(170, 200, 255, .78)", AMBER = "#ffb547";
const tint = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${a})`; };
function box(ctx, x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function wrap(ctx, text, max) {
  const out = []; let line = "";
  for (const word of String(text).split(/\s+/)) {
    const next = line ? line + " " + word : word;
    if (line && ctx.measureText(next).width > max) { out.push(line); line = word; } else line = next;
  }
  if (line) out.push(line);
  return out;
}
const spaced = (ctx, px) => { try { ctx.letterSpacing = px + "px"; } catch {} };

/** Paint the side panel for one memory. Returns how far it can be scrolled (0 when everything fits). */
export function drawNote(card, node, note, scroll = 0) {
  const { ctx, canvas } = card, W = canvas.width, H = canvas.height, pad = 46, g = GROUPS[kindOf(node)], edge = note?.alert ? RED_CSS : g.css;
  ctx.clearRect(0, 0, W, H); ctx.textBaseline = "alphabetic"; ctx.textAlign = "left";
  box(ctx, 5, 5, W - 10, H - 10, 42); ctx.fillStyle = "rgba(2, 9, 22, .9)"; ctx.fill();
  const glow = ctx.createLinearGradient(0, 0, 0, 300); glow.addColorStop(0, tint(edge, .26)); glow.addColorStop(1, tint(edge, 0)); ctx.fillStyle = glow; ctx.fill();
  ctx.lineWidth = 3; ctx.strokeStyle = tint(edge, .8); ctx.stroke();

  let y = 86;
  ctx.font = `700 22px ${FONT}`; spaced(ctx, 5); ctx.fillStyle = g.css; ctx.fillText(g.name.toUpperCase(), pad, y);
  ctx.textAlign = "right"; ctx.fillStyle = "rgba(223, 252, 255, .6)"; ctx.fillText("✕  CLOSE", W - pad, y); ctx.textAlign = "left"; spaced(ctx, 0);
  ctx.font = `600 46px ${FONT}`; ctx.fillStyle = "#f4feff";
  for (const l of wrap(ctx, note?.title || node.name, W - pad * 2).slice(0, 2)) { y += 58; ctx.fillText(l, pad, y); }
  y += 42; ctx.font = `400 24px ${FONT}`; ctx.fillStyle = SOFT;
  ctx.fillText(note ? [note.links ? `${note.links} linked` : "", note.entries ? `${note.entries} ${note.entries === 1 ? "entry" : "entries"}` : ""].filter(Boolean).join("  ·  ") || "A note" : "Reading…", pad, y);
  y += 26; ctx.fillStyle = tint(edge, .35); ctx.fillRect(pad, y, W - pad * 2, 2); y += 22;

  if (note?.alert) {                              // the thing that went wrong, said first and in red
    ctx.font = `600 28px ${FONT}`;
    const lines = wrap(ctx, note.alert, W - pad * 2 - 96), h = lines.length * 38 + 34;
    box(ctx, pad, y, W - pad * 2, h, 20); ctx.fillStyle = "rgba(255, 70, 58, .2)"; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = "rgba(255, 96, 84, .9)"; ctx.stroke();
    ctx.font = `700 40px ${FONT}`; ctx.fillStyle = "#ff8076"; ctx.fillText("!", pad + 30, y + 52);
    ctx.font = `600 28px ${FONT}`; ctx.fillStyle = "#ffd9d4";
    lines.forEach((l, i) => ctx.fillText(l, pad + 74, y + 46 + i * 38));
    y += h + 22;
  }

  const top = y, bottom = H - 76, inner = W - pad * 2 - 24;
  ctx.save(); ctx.beginPath(); ctx.rect(0, top, W, bottom - top); ctx.clip();
  let cy = top + 8 - scroll;
  for (const b of note?.blocks || []) {
    if (b.k === "h") {
      cy += 20; ctx.font = `700 22px ${FONT}`; spaced(ctx, 4); ctx.fillStyle = g.css; ctx.fillText(b.text.toUpperCase(), pad, cy + 22); spaced(ctx, 0); cy += 46;
    } else if (b.k === "p") {
      ctx.font = `400 28px ${FONT}`; ctx.fillStyle = INK;
      for (const l of wrap(ctx, b.text, W - pad * 2)) { cy += 38; ctx.fillText(l, pad, cy); }
      cy += 16;
    } else {
      ctx.font = `400 28px ${FONT}`;
      const lines = wrap(ctx, b.text, inner), h = (b.head ? 34 : 0) + lines.length * 38 + (b.tail ? 32 : 0) + 12;
      if (cy + h > top - 40 && cy < bottom + 40) {
        if (b.warn) { box(ctx, pad - 14, cy - 2, W - pad * 2 + 28, h + 6, 14); ctx.fillStyle = "rgba(255, 70, 58, .16)"; ctx.fill(); }
        ctx.fillStyle = b.warn ? RED_CSS : tint(g.css, .55); ctx.fillRect(pad, cy + 8, 4, h - 14);
        let ly = cy;
        if (b.head) { ly += 32; ctx.font = `600 24px ${FONT}`; ctx.fillStyle = b.warn ? "#ff9d94" : AMBER; ctx.fillText(b.head, pad + 24, ly); }
        ctx.font = `400 28px ${FONT}`; ctx.fillStyle = INK;
        for (const l of lines) { ly += 38; ctx.fillText(l, pad + 24, ly); }
        if (b.tail) { ly += 32; ctx.font = `500 22px ${FONT}`; ctx.fillStyle = b.warn ? "#ff9d94" : SOFT; ctx.fillText(b.tail, pad + 24, ly); }
      }
      cy += h + 14;
    }
  }
  ctx.restore();
  const max = Math.max(0, Math.round(cy + scroll - bottom + 20));
  if (max > 0) {                                  // more below: fade the edge, show where you are, say how to move
    const fade = ctx.createLinearGradient(0, bottom - 70, 0, bottom); fade.addColorStop(0, "rgba(2, 9, 22, 0)"); fade.addColorStop(1, "rgba(2, 9, 22, .96)");
    ctx.fillStyle = fade; ctx.fillRect(8, bottom - 70, W - 16, 70);
    const track = bottom - top - 20, knob = Math.max(60, track * (bottom - top) / (bottom - top + max));
    ctx.fillStyle = "rgba(223, 252, 255, .12)"; box(ctx, W - 26, top + 10, 6, track, 3); ctx.fill();
    ctx.fillStyle = tint(g.css, .85); box(ctx, W - 26, top + 10 + (track - knob) * Math.min(1, scroll / max), 6, knob, 3); ctx.fill();
    ctx.font = `500 22px ${FONT}`; ctx.fillStyle = SOFT; ctx.textAlign = "center"; ctx.fillText("pinch here and drag to read more", W / 2, H - 34); ctx.textAlign = "left";
  }
  card.upload();
  return max;
}

/** Paint the words J.A.S.S.I is saying (shown under the figure). */
export function drawCaption(card, text) {
  const { ctx, canvas } = card, W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  if (text) {
    ctx.font = `500 34px ${FONT}`; ctx.textAlign = "center"; ctx.textBaseline = "alphabetic";
    const lines = wrap(ctx, text, W - 110).slice(0, 4), h = lines.length * 46 + 40, y0 = (H - h) / 2;
    const w = Math.min(W - 12, Math.max(...lines.map(l => ctx.measureText(l).width)) + 96);
    box(ctx, (W - w) / 2, y0, w, h, 30); ctx.fillStyle = "rgba(8, 5, 30, .84)"; ctx.fill(); ctx.lineWidth = 2.5; ctx.strokeStyle = "rgba(177, 140, 255, .75)"; ctx.stroke();
    ctx.fillStyle = "#f3eeff"; lines.forEach((l, i) => ctx.fillText(l, W / 2, y0 + 54 + i * 46));
  }
  card.upload();
}

/** Paint the bin's sign. */
export function drawBinSign(card, count) {
  const { ctx, canvas } = card, W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H); ctx.textAlign = "center"; ctx.textBaseline = "alphabetic";
  ctx.shadowColor = "rgba(0, 4, 14, .95)"; ctx.shadowBlur = 12;
  ctx.font = `700 34px ${FONT}`; spaced(ctx, 8); ctx.fillStyle = count ? AMBER : "#b18cff"; ctx.fillText(count ? `BIN · ${count}` : "BIN", W / 2, 50); spaced(ctx, 0);
  ctx.font = `500 26px ${FONT}`; ctx.fillStyle = INK; ctx.fillText(count ? "pinch the bin to bring them back" : "drag a dot here to set it aside", W / 2, 96);
  ctx.shadowBlur = 0;
  card.upload();
}

/** Paint one name tag into its cell of the shared sheet of tags. */
export function drawTag(ctx, x, y, w, h, text, colour) {
  ctx.clearRect(x, y, w, h);
  ctx.save(); ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
  ctx.font = `600 38px ${FONT}`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.shadowColor = "rgba(0, 5, 16, 1)"; ctx.shadowBlur = 9; ctx.fillStyle = colour;
  ctx.fillText(text, x + w / 2, y + h / 2 + 2, w - 16); ctx.fillText(text, x + w / 2, y + h / 2 + 2, w - 16);
  ctx.restore();
}
