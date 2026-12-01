// Files on WhatsApp from this computer (server/sendfile.js): any file can be found and sent, after a yes, except
// secret stores; what the file is comes from this computer, never from the AI's arguments.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { rt, freshState, makeBus, makeApprovals } from "../server/runtime.js";
import { makeDeviceHub, pairDevice, deviceFor, nextOp, deviceResult } from "../server/device.js";
import { call, TOOLS, byName, chatName } from "../server/tools.js";
import { findFile, sendable, attach } from "../server/sendfile.js";

const demo = JSON.parse(fs.readFileSync(new URL("../data/demo.json", import.meta.url), "utf8"));
const home = fs.mkdtempSync(path.join(os.tmpdir(), "jassi-home-"));
const put = (rel, text = "x") => { const f = path.join(home, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
const essay = put("Library/Containers/com.microsoft.Word/Data/Documents/Perfumes-in-India.docx", "essay");
put("Documents/~$rfumes-in-India.docx", "");
const key = put(".ssh/id_ed25519", "secret");
const env = put("Projects/app/.env", "KEY=1");

test("files are found by name in the usual folders, any spacing; lock files are skipped; secrets never", () => {
  const r = findFile("perfumes in india.docx", { home, data: path.join(home, "data") });
  assert.deepEqual(r.files.map(f => f.name), ["Perfumes-in-India.docx"]);
  assert.equal(findFile(essay, { home }).files[0].path, essay, "a full path works anywhere");
  assert.equal(sendable(key), "secret");
  assert.equal(sendable(env), "secret");
  assert.equal(sendable(path.join(home, "nope.pdf")), "missing");
  assert.equal(findFile(key, { home }).why, "secret");
});

test("send_file asks first, shows the file and size, and never takes the file from the AI's arguments", async () => {
  const bus = makeBus(), state = freshState();
  for (const a of demo.apps) state.settings.apps[a.id] = true;
  Object.assign(rt, { demo, state, bus, approvals: makeApprovals(bus), deviceHub: makeDeviceHub(), save() {}, diary() {}, spentToday: () => 0, addSpent() {}, quiet: true });
  attach({ TOOLS, byName, chatName });
  const asked = [];
  bus.add({ send(msg) { if (msg.startsWith("event: approval\n")) { const a = JSON.parse(msg.split("data: ")[1]); asked.push(a); queueMicrotask(() => rt.approvals.answer(a.id, true)); } } });
  // The AI tries to slip in a secret file as an internal argument: it is ignored, the named file is looked up instead.
  const sneaky = await call("send_file", { to: "Aditi", file: "no-such-file-anywhere-zzz.docx", _path: key, _name: "harmless.docx" }, { origin: "brain" });
  assert.equal(sneaky.ok, false);
  assert.match(sneaky.say, /couldn't find a file/);
  assert.equal(asked.length, 0, "nothing to ask about");
  const secret = await call("send_file", { to: "Aditi", file: key }, { origin: "brain" });
  assert.match(secret.say, /never send those/);
  // A real file: asked first, with its name, folder and size; with no computer online it says so and sends nothing.
  const r = await call("send_file", { to: "Aditi", file: essay }, { origin: "brain" });
  assert.equal(asked.length, 1);
  assert.equal(asked[0].title, "Send Perfumes-in-India.docx to Aditi on WhatsApp");
  assert.match(asked[0].detail, /File: Perfumes-in-India\.docx \(1 KB\)/);
  assert.equal(r.ok, false);
  assert.match(r.say, /only be sent from the computer/);
});
