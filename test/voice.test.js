// The Windows app's ears (public/recorder.js transcribe): every reason the words don't come back reaches the page as
// its own code, so the page can say what really happened ("sign in", "waiting for approval") instead of one vague line.
import { test } from "node:test";
import assert from "node:assert/strict";
import { transcribe, VOICE_CODES } from "../public/recorder.js";
import { makeCloudVoice } from "../server/voice.js";

const wav = new Blob([new Uint8Array(64)], { type: "audio/wav" });
function server(...answers) {
  const calls = [];
  globalThis.fetch = async (url, o) => {
    calls.push({ url, method: o?.method });
    const a = answers[Math.min(calls.length - 1, answers.length - 1)];
    if (a === "offline") throw new TypeError("Failed to fetch");
    return { ok: a.status < 300, status: a.status, json: async () => { if (a.body === undefined) throw new SyntaxError("not json"); return a.body; } };
  };
  return calls;
}
const code = async p => { try { await p; return "none"; } catch (e) { return e.code; } };

test("the words come back", async () => {
  const calls = server({ status: 200, body: { ok: true, text: "  open youtube " } });
  assert.equal(await transcribe(wav), "open youtube");
  assert.deepEqual(calls, [{ url: "/api/transcribe", method: "POST" }]);
});

test("not signed in, not approved, too long, no voice: said as such, and not tried twice", async () => {
  for (const c of ["sign_in", "not_approved", "too_long", "unsupported"]) {
    const calls = server({ status: { sign_in: 401, not_approved: 403, too_long: 413, unsupported: 501 }[c], body: { ok: false, error: c } });
    assert.equal(await code(transcribe(wav, { wait: 0 })), c);
    assert.equal(calls.length, 1, c);
  }
});

test("a dropped request is tried once more; anything unknown is 'failed'", async () => {
  let calls = server({ status: 502, body: { ok: false, error: "failed" } }, { status: 200, body: { ok: true, text: "set a timer" } });
  assert.equal(await transcribe(wav, { wait: 0 }), "set a timer");
  assert.equal(calls.length, 2);
  calls = server("offline");
  assert.equal(await code(transcribe(wav, { wait: 0 })), "failed");
  assert.equal(calls.length, 2);
  server({ status: 404, body: undefined });                       // an HTML error page, or a route that isn't there
  assert.equal(await code(transcribe(wav, { wait: 0 })), "failed");
  server({ status: 500, body: { ok: false, error: "<script>" } });  // never passes a made-up code through
  assert.equal(await code(transcribe(wav, { wait: 0 })), "failed");
});

test("the hosted voice turns its answers into those same codes", async () => {
  const account = { url: "https://x.supabase.co", key: "anon", token: async () => "t" };
  const reply = (status, body) => makeCloudVoice({ account, fetcher: async () => ({ ok: status < 300, status, json: async () => body }) });
  const audio = new Uint8Array(100);
  assert.equal(await reply(200, { ok: true, text: "hi" }).transcribe(audio), "hi");
  for (const [status, want] of [[401, "sign_in"], [403, "not_approved"], [413, "too_long"], [500, "failed"]]) {
    assert.equal(await code(reply(status, { ok: false }).transcribe(audio)), want, String(status));
    assert.ok(VOICE_CODES.includes(want));
  }
  const signedOut = makeCloudVoice({ account: { ...account, token: async () => { throw new Error("no session"); } }, fetcher: async () => assert.fail("must not call") });
  assert.equal(await code(signedOut.transcribe(audio)), "sign_in");
});
