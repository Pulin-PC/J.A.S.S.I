// The live voice agent (prototype): which route your words take (public/voice-agent-core.js), and the three things the
// server does with the ElevenLabs key (server/voiceagent.js): make the agent once, hand out a pass, report a call's cost.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Parser } from "../public/reflex.js";
import { pickCommand } from "../public/voice-agent-core.js";
import { makeVoiceAgent, agentConfig, TOOL } from "../server/voiceagent.js";

const parser = new Parser([{ name: "Aditi Sinha", aliases: ["aditi"] }], []);

test("a clear command is one reflex step; two are a Code Mode run; anything unclear goes to the brain", () => {
  const one = pickCommand(parser, "open spotify");
  assert.equal(one.kind, "step");
  assert.equal(one.step.kind, "open_app");
  assert.equal(pickCommand(parser, "open spotify and set a timer for 5 minutes").kind, "run");
  assert.deepEqual(pickCommand(parser, "why is the sky blue and what should I cook tonight"), { kind: "brain", text: "why is the sky blue and what should I cook tonight" });
  assert.equal(pickCommand(parser, "mummy ko bol do main late aaunga").kind, "brain");
  assert.equal(pickCommand(parser, "   ").kind, "say");
});

test("'message Aditi' with no words asks what to say, and the next sentence is the message", () => {
  const first = pickCommand(parser, "message Aditi");
  assert.deepEqual(first, { kind: "ask_text", to: "Aditi Sinha" });
  const askText = { to: first.to, at: 1000 };
  const next = pickCommand(parser, "running ten minutes late", { askText, now: 5000 });
  assert.equal(next.kind, "step");
  assert.deepEqual(next.step.args, { to: "Aditi Sinha", text: "running ten minutes late" });
  assert.equal(pickCommand(parser, "never mind", { askText, now: 5000 }).kind, "say");                 // cancelled: nothing is sent
  assert.equal(pickCommand(parser, "open youtube", { askText, now: 5000 }).step.kind, "open_app");    // a new command, not the message
  assert.notEqual(pickCommand(parser, "running late", { askText, now: 40000 }).step?.kind, "message"); // 20 s have passed
});

// A stand-in for ElevenLabs: answers by "METHOD /path", and keeps what it was asked.
function eleven(answers) {
  const calls = [];
  const fetcher = async (url, o) => {
    const at = `${o.method} ${new URL(url).pathname.replace("/v1", "")}`;
    calls.push({ at, key: o.headers["xi-api-key"], body: o.body ? JSON.parse(o.body) : null });
    const a = answers[at];
    if (!a) throw new TypeError("offline");
    return { ok: a.status < 300, status: a.status, json: async () => a.body };
  };
  return { calls, fetcher };
}
const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "jassi-va-")), "voice-agent.json");
const OK = {
  "POST /convai/tools": { status: 200, body: { id: "tool_1" } },
  "POST /convai/agents/create": { status: 200, body: { agent_id: "agent_1" } },
  "GET /convai/conversation/token": { status: 200, body: { token: "tok" } },
  "GET /convai/conversation/get-signed-url": { status: 200, body: { signed_url: "wss://x" } },
};

test("no key and not signed in: said plainly, and ElevenLabs is never called", async () => {
  const { calls, fetcher } = eleven(OK);
  const r = await makeVoiceAgent({ key: "", file: tmp(), fetcher, env: {} }).pass();
  assert.equal(r.ok, false);
  assert.equal(r.error, "sign_in");
  assert.equal(calls.length, 0);
});

test("first call makes the tool and the agent once; later calls only fetch a pass", async () => {
  const { calls, fetcher } = eleven(OK);
  const file = tmp();
  const va = makeVoiceAgent({ key: "k", file, fetcher, env: {} });
  assert.deepEqual(await va.pass(), { ok: true, token: "tok" });
  assert.deepEqual(calls.map(c => c.at), ["POST /convai/tools", "POST /convai/agents/create", "GET /convai/conversation/token"]);
  const made = calls[1].body;
  assert.deepEqual(made.conversation_config.agent.prompt.tool_ids, ["tool_1"]);
  assert.equal(made.platform_settings.auth.enable_auth, true);        // private: a pass is needed
  assert.equal(made.conversation_config.agent.first_message, "");     // you speak first
  assert.deepEqual(await va.pass({ textOnly: true }), { ok: true, signedUrl: "wss://x" });
  assert.equal(calls.length, 4);                                       // nothing made twice
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).agentId, "agent_1");
  assert.ok(calls.every(c => c.key === "k"));
  // a new server process with the same settings reuses the saved agent
  const again = eleven(OK);
  await makeVoiceAgent({ key: "k", file, fetcher: again.fetcher, env: {} }).pass();
  assert.deepEqual(again.calls.map(c => c.at), ["GET /convai/conversation/token"]);
});

test("the agent is never changed from here: edits in the ElevenLabs dashboard stay", async () => {
  const file = tmp();
  await makeVoiceAgent({ key: "k", file, fetcher: eleven(OK).fetcher, env: {} }).pass();
  const { calls, fetcher } = eleven(OK);
  await makeVoiceAgent({ key: "k", file, fetcher, env: { JASSI_VOICE_LLM: "gpt-5.4-nano" } }).pass();   // different settings
  assert.deepEqual(calls.map(c => c.at), ["GET /convai/conversation/token"]);
  const fixed = eleven(OK);
  await makeVoiceAgent({ key: "k", file: tmp(), fetcher: fixed.fetcher, env: { JASSI_VOICE_AGENT_ID: "agent_shared" } }).pass();
  assert.deepEqual(fixed.calls.map(c => c.at), ["GET /convai/conversation/token"]);   // a given agent: nothing made
});

// Everyone's installed app has no key: the pass comes from J.A.S.S.I's cloud, as the signed-in person.
function cloud(status, body) {
  const calls = [];
  const fetcher = async (url, o) => { calls.push({ url, auth: o.headers.authorization, body: JSON.parse(o.body) }); if (status === "offline") throw new TypeError("offline"); return { ok: status < 300, status, json: async () => body }; };
  return { calls, fetcher };
}
const signedIn = { signedIn: true, url: "https://sb.example", key: "pub", token: async () => "user-token" };

test("no key on this computer: the pass comes from the cloud, as the signed-in person", async () => {
  const { calls, fetcher } = cloud(200, { ok: true, token: "tok" });
  const va = makeVoiceAgent({ key: "", file: tmp(), account: signedIn, fetcher });
  assert.deepEqual(await va.pass({ textOnly: false }), { ok: true, token: "tok" });
  assert.equal(calls[0].url, "https://sb.example/functions/v1/voice-agent/pass");
  assert.equal(calls[0].auth, "Bearer user-token");
  assert.deepEqual(calls[0].body, { textOnly: false });
});

test("cloud pass: not signed in, not approved, out of calls today, offline: each said as such", async () => {
  assert.equal((await makeVoiceAgent({ file: tmp(), account: { signedIn: false } }).pass()).error, "sign_in");
  assert.equal((await makeVoiceAgent({ file: tmp() }).pass()).error, "sign_in");
  for (const [status, error] of [[401, "sign_in"], [403, "not_approved"], [429, "limit"], [502, "failed"], ["offline", "unreachable"]])
    assert.equal((await makeVoiceAgent({ file: tmp(), account: signedIn, fetcher: cloud(status, { ok: false }).fetcher }).pass()).error, error);
});

test("a refused key, an ElevenLabs error and no internet are each said as such, without the key", async () => {
  const refused = await makeVoiceAgent({ key: "secret-key", file: tmp(), fetcher: eleven({ "POST /convai/tools": { status: 401, body: { detail: { message: "bad" } } } }).fetcher, env: {} }).pass();
  assert.equal(refused.error, "refused");
  const failed = await makeVoiceAgent({ key: "secret-key", file: tmp(), fetcher: eleven({ "POST /convai/tools": { status: 422, body: { detail: { message: "llm not allowed" } } } }).fetcher, env: {} }).pass();
  assert.equal(failed.error, "failed");
  assert.match(failed.say, /422.*llm not allowed/);
  const offline = await makeVoiceAgent({ key: "secret-key", file: tmp(), fetcher: eleven({}).fetcher, env: {} }).pass();
  assert.equal(offline.error, "unreachable");
  for (const r of [refused, failed, offline]) assert.ok(!JSON.stringify(r).includes("secret-key"));
});

test("a call's cost: pending until ElevenLabs has worked it out, then credits, seconds and credits a minute", async () => {
  const conv = body => eleven({ "GET /convai/conversations/conv_abc123": { status: 200, body }, "GET /user/subscription": { status: 200, body: { character_limit: 131000, character_count: 1000 } } });
  const va = b => makeVoiceAgent({ key: "k", file: tmp(), fetcher: conv(b).fetcher, env: {} });
  assert.deepEqual(await va({ status: "processing", metadata: {} }).cost({ id: "conv_abc123" }), { ok: true, pending: true });
  assert.deepEqual(await va({ status: "done", metadata: { cost: 440, call_duration_secs: 60 } }).cost({ id: "conv_abc123" }),
    { ok: true, credits: 440, seconds: 60, perMinute: 440, left: 130000 });
  assert.equal((await va({}).cost({ id: "../../user" })).ok, false);   // only a call id reaches ElevenLabs
});

test("the agent's settings: one client tool that always answers, Hindi allowed, quiet tolerated", () => {
  const c = agentConfig({ toolId: "t" });
  assert.deepEqual(Object.keys(c.conversation_config.agent.prompt.built_in_tools), ["end_call", "skip_turn", "language_detection"]);
  assert.ok(c.conversation_config.language_presets.hi);
  assert.equal(TOOL.tool_config.type, "client");
  assert.equal(TOOL.tool_config.expects_response, true);
});

test("spoken replies: the agent's own voice through the cloud, as base64 so the phone link can carry it", async () => {
  const calls = [];
  const fetcher = async (url, o) => {
    calls.push({ url, body: JSON.parse(o.body) });
    if (url.endsWith("/voice-agent/voice")) return { ok: true, status: 200, json: async () => ({ ok: true, voice: "v_agent" }) };
    return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
  };
  const va = makeVoiceAgent({ key: "", file: tmp(), account: signedIn, fetcher });
  assert.deepEqual(await va.route("speak", { text: "Hello there" }), { ok: true, audio: "AQID" });
  assert.equal(calls[1].url, "https://sb.example/functions/v1/voice/speak");
  assert.deepEqual(calls[1].body, { text: "Hello there", voice: "v_agent" });
  await va.speak({ text: "x".repeat(5000) });
  assert.equal(calls.at(-1).body.text.length, 600);                       // long replies are cut, never sent whole
  assert.equal(calls.filter(c => c.url.endsWith("/voice")).length, 1);    // the voice is looked up once, then kept
  assert.equal((await makeVoiceAgent({ file: tmp() }).speak({ text: "hi" })).error, "sign_in");
});

test("listening and speaking passes: one-use ElevenLabs tokens, from the key here or from the cloud", async () => {
  const { calls, fetcher } = eleven({ ...OK,
    "POST /single-use-token/realtime_scribe": { status: 200, body: { token: "sutkn_listen" } },
    "POST /single-use-token/tts_websocket": { status: 200, body: { token: "sutkn_say" } },
    "GET /convai/agents/agent_1": { status: 200, body: { conversation_config: { tts: { voice_id: "v_jassi" } } } } });
  const file = tmp();
  fs.writeFileSync(file, JSON.stringify({ agentId: "agent_1", toolId: "tool_1" }));
  const va = makeVoiceAgent({ key: "k", file, fetcher, env: {} });
  assert.deepEqual(await va.route("listen"), { ok: true, token: "sutkn_listen" });
  assert.deepEqual(await va.route("say"), { ok: true, token: "sutkn_say", voice: "v_jassi" });   // the voice set on the agent
  assert.ok(calls.every(c => c.key === "k"));
  const c = cloud(200, { ok: true, token: "sutkn_cloud" });
  assert.deepEqual(await makeVoiceAgent({ file: tmp(), account: signedIn, fetcher: c.fetcher }).route("listen"), { ok: true, token: "sutkn_cloud" });
  assert.equal(c.calls[0].url, "https://sb.example/functions/v1/voice-agent/listen");
  assert.equal((await makeVoiceAgent({ file: tmp(), account: signedIn, fetcher: cloud(429, { ok: false }).fetcher }).route("listen")).error, "limit");
});
