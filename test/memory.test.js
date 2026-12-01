import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// A throwaway vault with a diary day, a person, an app and a loose note, set before the server's files load.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jassi-mem-"));
process.env.JASSI_DATA = tmp;
process.env.JASSI_DIARY = path.join(tmp, "Diary");
process.env.JASSI_VAULT = tmp;
const w = (rel, text) => { fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true }); fs.writeFileSync(path.join(tmp, rel), text); };
w("Diary/2026-12-01.md", "# day\n## 10:00 · Send a WhatsApp message to Aditi\n");
w("People/Aditi.md", "# Aditi\n## Activity\n- [[2026-12-01]] 10:00 · Send a WhatsApp message to Aditi · approved · [[WhatsApp]]\n- [[2026-12-01|that day]] again\n");
w("Apps/WhatsApp.md", "# WhatsApp\n- [[2026-12-01]] · [[Aditi]]\n- [[Nobody]]\n");
w("Ideas.md", "See [[People/Aditi#Activity]].\n");
w(".obsidian/hidden.md", "[[Aditi]]");
w("log/2026-12-01.md", "[[Aditi]]");
fs.writeFileSync(path.join(tmp, "state.json"), "{}");

const { rt } = await import("../server/runtime.js");
rt.quiet = true;
await import("../server/store.js");
const { graph, note, linksIn, memoryRoute, openInObsidian } = await import("../server/memory.js");
const get = (p, q = {}) => JSON.parse(memoryRoute("GET", p, "", "macos", new URLSearchParams(q)).body);

test("reads [[links]] the way Obsidian writes them", () => {
  assert.deepEqual(linksIn("a [[One]] b [[Two|shown]] [[Three#part]] [[Folder/Four]] [[Five.md]]"), ["One", "Two", "Three", "Folder/Four", "Five"]);
});

test("the map: notes are dots by kind, links are lines with a weight, hidden folders and the event log are left out", () => {
  const g = graph();
  const ids = g.nodes.map(n => n.id).sort();
  assert.deepEqual(ids, ["Apps/WhatsApp", "Diary/2026-12-01", "Ideas", "People/Aditi"]);
  const kind = Object.fromEntries(g.nodes.map(n => [n.id, n.g]));
  assert.deepEqual(kind, { "Apps/WhatsApp": "app", "Diary/2026-12-01": "day", Ideas: "note", "People/Aditi": "person" });
  const at = id => g.nodes.findIndex(n => n.id === id);
  const line = (a, b) => g.links.find(([x, y]) => (x === at(a) && y === at(b)) || (x === at(b) && y === at(a)));
  assert.equal(line("People/Aditi", "Diary/2026-12-01")[2], 2, "two links between Aditi and the day");
  assert.equal(line("People/Aditi", "Apps/WhatsApp")[2], 2, "both notes link each other");
  assert.ok(line("Ideas", "People/Aditi"), "a folder/name#part link resolves");
  assert.equal(g.total, 4);
});

test("asking again with the same rev says nothing changed; a change gives a new rev", () => {
  const first = get("/api/memory/graph");
  assert.deepEqual(get("/api/memory/graph", { rev: first.rev }), { rev: first.rev, same: true });
  w("People/Riya.md", "# Riya\n- [[WhatsApp]]\n");
  const next = get("/api/memory/graph", { rev: first.rev });
  assert.notEqual(next.rev, first.rev);
  assert.ok(next.nodes.some(n => n.id === "People/Riya"));
});

test("one note: its text, what it links to and what links to it", () => {
  const n = get("/api/memory/note", { id: "People/Aditi" });
  assert.equal(n.name, "Aditi"); assert.equal(n.g, "person");
  assert.match(n.text, /Send a WhatsApp message/);
  assert.deepEqual(n.links.sort(), ["Apps/WhatsApp", "Diary/2026-12-01"]);
  assert.deepEqual(n.backlinks.sort(), ["Apps/WhatsApp", "Ideas"]);
});

test("only notes inside the vault can be read: no climbing out, no hidden folders, no other files", () => {
  fs.writeFileSync(path.join(path.dirname(tmp), "outside-secret.md"), "secret");
  for (const id of ["../outside-secret", "People/../../outside-secret", ".obsidian/hidden", "/etc/passwd", "", "People//Aditi", "state"])
    assert.equal(note(id), null, id);
  assert.equal(memoryRoute("GET", "/api/memory/note", "", "macos", new URLSearchParams({ id: "../outside-secret" })).status, 404);
});

test("Open in Obsidian never runs from a phone, and only for real notes", () => {
  assert.equal(openInObsidian("People/Aditi", "android").ok, false);
  assert.equal(openInObsidian("People/Aditi", "ios").ok, false);
  assert.equal(openInObsidian("../outside-secret", "macos").ok, false);
});

test("other paths are not the Memory screen's", () => {
  assert.equal(memoryRoute("GET", "/api/memory/other", "", "macos", new URLSearchParams()), null);
  assert.equal(memoryRoute("DELETE", "/api/memory/note", "", "macos", new URLSearchParams()), null);
});
