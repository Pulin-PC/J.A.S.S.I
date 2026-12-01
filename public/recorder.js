// Speech-to-text on the server, for devices whose own speech engine can't be used. The Windows app is one:
// Windows' dictation engine (Windows.Media.SpeechRecognition) hears nothing for apps installed outside the
// Microsoft Store, even with the microphone allowed. So the page records the mic itself, stops after a short
// silence, and sends 16 kHz mono WAV to /api/transcribe (Whisper on Cloudflare Workers AI).

const RATE = 16000;

// Records until ~1 s of quiet after speech. `done` resolves to a WAV Blob, or null when nothing was said
// (or stop() was called). It rejects with code "denied" when the microphone is blocked.
export function recordUntilSilence({ onLevel, silenceMs = 1000, waitMs = 7000, maxMs = 15000 } = {}) {
  let cancelled = false, finish = null;
  const done = new Promise((resolve, reject) => {
    navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } }).then(stream => {
      if (cancelled) { stream.getTracks().forEach(t => t.stop()); return resolve(null); }
      const ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: RATE });
      const src = ctx.createMediaStreamSource(stream);
      const proc = ctx.createScriptProcessor(4096, 1, 1);
      const chunks = [], t0 = performance.now();
      let heard = false, quietSince = 0, floor = 0, floorN = 0, over = false;
      finish = keep => {
        if (over) return;
        over = true;
        proc.onaudioprocess = null;
        try { proc.disconnect(); src.disconnect(); } catch {}
        stream.getTracks().forEach(t => t.stop());
        ctx.close().catch(() => {});
        onLevel?.(0);
        resolve(keep && heard ? wav(chunks, ctx.sampleRate) : null);
      };
      proc.onaudioprocess = e => {
        const d = e.inputBuffer.getChannelData(0);
        chunks.push(new Float32Array(d));
        let sum = 0;
        for (let i = 0; i < d.length; i++) sum += d[i] * d[i];
        const rms = Math.sqrt(sum / d.length), now = performance.now();
        onLevel?.(Math.min(1, rms * 10));
        if (now - t0 < 300) { floor = (floor * floorN + rms) / ++floorN; return; }   // learn the room's noise first
        const loud = rms > Math.max(0.012, floor * 2.5);
        if (loud) { heard = true; quietSince = 0; }
        else if (heard) { quietSince ||= now; if (now - quietSince > silenceMs) return finish(true); }
        if ((!heard && now - t0 > waitMs) || now - t0 > maxMs) finish(true);
      };
      src.connect(proc);
      proc.connect(ctx.destination);   // a ScriptProcessor only runs while connected; its output is silence
    }, () => reject(Object.assign(new Error("denied"), { code: "denied" })));
  });
  return { done, stop() { cancelled = true; finish?.(false); } };
}

// -> the words. Throws { code }: sign_in, not_approved, too_long, unsupported, or failed (anything else, including no
// connection). A failed try is tried once more: the voice service sometimes drops a single request.
export const VOICE_CODES = ["sign_in", "not_approved", "too_long", "unsupported", "failed"];
export async function transcribe(blob, { retries = 1, wait = 500 } = {}) {
  for (let i = 0; ; i++) {
    let r = null, j = {};
    try {
      r = await fetch("/api/transcribe", { method: "POST", headers: { "content-type": "audio/wav" }, body: blob });
      j = await r.json().catch(() => ({}));
    } catch {}
    if (r?.ok && j.ok) return String(j.text || "").trim();
    const code = VOICE_CODES.includes(j.error) ? j.error : "failed";
    if (code !== "failed" || i >= retries) throw Object.assign(new Error(code), { code, status: r?.status || 0 });
    await new Promise(res => setTimeout(res, wait));
  }
}

// 16-bit PCM WAV, mono.
function wav(chunks, rate) {
  const n = chunks.reduce((a, c) => a + c.length, 0);
  const buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); str(8, "WAVE");
  str(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, "data"); v.setUint32(40, n * 2, true);
  let o = 44;
  for (const c of chunks) for (let i = 0; i < c.length; i++, o += 2) { const s = Math.max(-1, Math.min(1, c[i])); v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true); }
  return new Blob([buf], { type: "audio/wav" });
}
