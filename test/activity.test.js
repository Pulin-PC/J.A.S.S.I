// The live steps (server/activity.js): while the brain works, each real step is kept in order for the screen that
// asked, with the memory notes it touches. It only listens: events and answers pass through unchanged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { rt, freshState, makeBus, setScopeOf } from "../server/runtime.js";
import { makeActivity } from "../server/activity.js";

const memory = () => ({
  nodes: [{ id: "People/Aditi", name: "Aditi", g: "person" }, { id: "Apps/WhatsApp", name: "WhatsApp", g: "app" }, { id: "Diary/2026-12-02", name: "2026-12-02", g: "day" }],
  links: [[0, 2, 4], [1, 2, 2], [0, 1, 1]],
});

function fresh(scope = { device: "", page: "pg_00000000000000a1" }) {
  const bus = makeBus(), got = [];
  bus.add({ page: scope.page, device: scope.device, send: m => { got.push(m); } });
  Object.assign(rt, { demo: { apps: [] }, state: { ...freshState(), devices: { devA: {} } }, bus, brainToken: "tok", brainCtx: null });
  const sent = [];
  rt.brainLink = { count: () => 1, send: q => sent.push(q) };
  setScopeOf(() => scope);
  const A = makeActivity({ memory }).attach();
  const get = (run = "", after = 0, headers = { "x-here-page": "pg_00000000000000a1" }) => JSON.parse(A.route("GET", "/api/activity", "", headers, new URLSearchParams({ run, after: String(after) })).body);
  const ask = (id, text) => { rt.brainCtx = { id }; rt.bus.emit("thinking", { id }); rt.brainLink.send({ id, text: `[asked on: Mac computer]\n${text}` }); };
  const told = (id, name, input) => JSON.parse(A.route("POST", "/api/brain/progress", JSON.stringify({ id, name, input }), { authorization: "Bearer tok" }).body).ok;
  return { A, got, sent, get, ask, told };
}

test("a browse-then-send request shows every step in order, with the memory notes it touches", async () => {
  const { get, ask, told, got, sent } = fresh();
  ask("q1", "Quick browse, find the best perfume under 599 and send that link to Aditi on WhatsApp.");
  assert.equal(sent.length, 1, "the question still reaches the brain");
  assert.ok(got.some(m => m.startsWith("event: thinking")), "the page still gets its thinking event");
  let a = get();
  assert.equal(a.id, "q1"); assert.equal(a.done, false); assert.equal(a.steps.length, 0);
  assert.equal(a.text, "Quick browse, find the best perfume under 599 and send that link to Aditi on WhatsApp.");

  assert.equal(told("q1", "WebSearch", { query: "best perfume under 599 India" }), true);
  a = get("q1", a.n);
  assert.deepEqual(a.steps.map(s => [s.label, s.detail, s.state]), [["Searching the web", "best perfume under 599 India", "run"]]);

  assert.equal(told("q1", "WebSearch", { query: "second search, started together" }), true);
  assert.deepEqual(get("q1", a.n).steps.map(s => s.state), ["run"], "two searches started together are both running");
  await new Promise(r => setTimeout(r, 520));
  assert.equal(told("q1", "mcp__jassi__send_message", { to: "Aditi" }), false, "J.A.S.S.I's own tools report themselves");
  rt.bus.emit("action", { phase: "start", id: "act1", tool: "send_message", via: "brain", title: "Send a WhatsApp message to Aditi" });
  rt.bus.emit("approval", { id: "ok1", tool: "send_message", title: "Send a WhatsApp message to Aditi" });
  a = get("q1", a.n);
  assert.deepEqual(a.steps.map(s => [s.i, s.state]), [[1, "ok"], [2, "ok"], [3, "ask"]], "the searches are over once the next step starts; the send waits for a yes");
  assert.equal(a.steps[2].wait, true);
  assert.deepEqual(a.steps[2].mem.map(m => [m.id, m.near.map(x => x.name)]), [["People/Aditi", ["2026-12-02", "WhatsApp"]], ["Apps/WhatsApp", ["2026-12-02", "Aditi"]]]);

  rt.bus.emit("approval_done", { id: "ok1", yes: true });
  rt.bus.emit("action", { phase: "end", id: "act1", tool: "send_message", via: "brain", ok: true, say: "Sent to Aditi Sinha on WhatsApp." });
  rt.brainCtx = null;   // the brain answered
  a = get("q1", a.n);
  assert.deepEqual(a.steps.map(s => [s.i, s.state, s.say]), [[3, "ok", "Sent to Aditi Sinha on WhatsApp."]]);
  assert.equal(a.done, true);
  assert.equal(get("q1", a.n).steps.length, 0, "nothing new, nothing sent again");
});

test("steps are only for the screen that asked, and only the brain's own calls count", () => {
  const { A, get, ask } = fresh();
  ask("q2", "what's on my calendar");
  rt.bus.emit("action", { phase: "start", id: "v1", tool: "take_note", via: "voice", title: "Note: x" });   // a direct command, not the brain
  assert.equal(get().steps.length, 0);
  rt.bus.emit("action", { phase: "start", id: "b1", tool: "list_events", via: "brain", title: "Check your schedule" });
  assert.equal(get().steps.length, 1);
  assert.equal(get("", 0, { "x-here-page": "pg_00000000000000c3" }).id, "", "another page sees nothing");
  assert.equal(A.route("POST", "/api/brain/progress", "{}", { authorization: "Bearer wrong" }).status, 401);
});

test("a paired device gets its own steps, a new request replaces the last, and a declined step says so", () => {
  const { get, ask, told } = fresh({ device: "devA", page: "pg_00000000000000b2" });
  ask("q3", "first");
  told("q3", "WebFetch", { url: "https://www.nykaa.com/p/1" });
  const mine = { "x-here-device": "devA", "x-here-page": "pg_00000000000000b2" };
  assert.deepEqual(get("", 0, mine).steps.map(s => [s.label, s.detail]), [["Reading a page", "nykaa.com"]]);
  assert.equal(get("", 0, { "x-here-device": "not-paired", "x-here-page": "pg_00000000000000d4" }).id, "", "an unknown device id is not believed");
  ask("q4", "second");
  rt.bus.emit("action", { phase: "start", id: "a9", tool: "send_message", via: "brain", title: "Send a WhatsApp message to Aditi" });
  rt.bus.emit("approval", { id: "ok9", tool: "send_message" });
  rt.bus.emit("approval_done", { id: "ok9", yes: false });
  const a = get("", 0, mine);
  assert.equal(a.id, "q4"); assert.equal(a.text, "second");
  assert.deepEqual(a.steps.map(s => s.state), ["no"]);
  assert.equal(told("q3", "WebSearch", { query: "late" }), false, "a step for a finished request is dropped");
});
