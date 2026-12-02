// J.A.S.S.I's voice in the room. A line of text goes to the computer (POST /quest/speak, server/questdoor.js), comes
// back as sound, and is played here. While it plays, level() says how loud it is right now, so the figure can move
// with it. If no voice is set up, the line is still "said" silently for about as long as it would take, so the words
// on screen and the figure's movement still work.
export function makeVoice() {
  let muted = false, ac = null, analyser = null, wave = null, src = null, turn = 0, level = 0, speaking = false, line = "", silentUntil = 0, playing = false;
  const kept = new Map();
  const ctx = () => {
    if (!ac) {
      try {
        ac = new (window.AudioContext || window.webkitAudioContext)();
        analyser = ac.createAnalyser(); analyser.fftSize = 512; analyser.smoothingTimeConstant = .4;
        wave = new Uint8Array(analyser.fftSize); analyser.connect(ac.destination);
      } catch { ac = null; }
    }
    return ac;
  };
  /** Fetch a line's sound ahead of time, so it starts the moment it is needed. */
  const preload = text => {
    text = String(text || "").trim();
    if (!text || muted) return Promise.resolve(null);
    if (!kept.has(text)) kept.set(text, (async () => {
      const r = await fetch("/quest/speak", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });
      if (!r.ok || !(r.headers.get("content-type") || "").startsWith("audio/")) return null;
      const bytes = await r.arrayBuffer(), a = ctx();
      return a ? await a.decodeAudioData(bytes) : null;
    })().catch(() => null));
    return kept.get(text);
  };
  const stop = () => { turn++; if (src) { try { src.onended = null; src.stop(); } catch {} src = null; } speaking = playing = false; };
  async function say(text) {
    text = String(text || "").trim();
    if (!text) return;
    stop();
    const mine = turn; line = text; speaking = true;
    const sound = await preload(text);
    if (mine !== turn) return;
    if (sound && ac) {
      try { await ac.resume(); } catch {}
      src = ac.createBufferSource(); src.buffer = sound; src.connect(analyser);
      src.onended = () => { if (mine === turn) { speaking = playing = false; src = null; } };
      src.start(); playing = true;
    } else silentUntil = performance.now() + Math.max(1800, text.length * 62);
  }
  /** Call once a frame: how loud the voice is right now, 0 to 1. */
  function tick() {
    let want = 0;
    if (speaking && playing && analyser) {
      analyser.getByteTimeDomainData(wave);
      let sum = 0; for (let i = 0; i < wave.length; i++) { const v = (wave[i] - 128) / 128; sum += v * v; }
      want = Math.min(1, Math.sqrt(sum / wave.length) * 4.5);
    } else if (speaking && !playing && silentUntil) {
      const t = performance.now();
      if (t > silentUntil) { speaking = false; silentUntil = 0; }
      else want = Math.max(0, .34 + .3 * Math.sin(t * .011) * Math.sin(t * .0031) + .12 * Math.sin(t * .023));
    }
    level += (want - level) * .5;
    return level;
  }
  return { ctx, preload, say, stop, tick, mute: () => { muted = true; }, unlock: () => { try { ctx()?.resume(); } catch {} }, get speaking() { return speaking; }, get line() { return line; } };
}
