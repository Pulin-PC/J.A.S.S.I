import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// A throwaway vault, set before the server's files load.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jassi-vault-"));
process.env.JASSI_DATA = tmp;
process.env.JASSI_DIARY = path.join(tmp, "Diary");
process.env.JASSI_VAULT = tmp;
const { rt } = await import("../server/runtime.js");
await import("../server/store.js");
const { attach, rebuild, personOf, appOf, safe, VAULT } = await import("../server/vault.js");
rt.quiet = true;
const read = (...p) => fs.readFileSync(path.join(VAULT, ...p), "utf8");

test("finds the person in each kind of action title", () => {
  assert.equal(personOf("Send a WhatsApp message to Aditi"), "Aditi");
  assert.equal(personOf("Send an Instagram message to @riya"), "@riya");
  assert.equal(personOf("WhatsApp Riya"), "Riya");
  assert.equal(personOf("WhatsApp video call Mom"), "Mom");
  assert.equal(personOf("Call Gatik"), "Gatik");
  assert.equal(personOf("Not done: Send a WhatsApp message to Aditi"), "Aditi");
  assert.equal(personOf("Pay ₹250 to Ramesh"), "Ramesh");
  assert.equal(personOf("Reply to the message"), "");
  assert.equal(personOf("Open YouTube"), "");
  assert.equal(personOf("Flashlight on"), "");
});

test("finds the app from the title, else from the tool", () => {
  assert.equal(appOf("Send a WhatsApp message to Aditi", "send_message"), "WhatsApp");
  assert.equal(appOf("Open YouTube", "open_app"), "YouTube");
  assert.equal(appOf("Order Paneer Tikka · ₹250", "order_food"), "Swiggy");
  assert.equal(appOf("Flashlight on", "device_control"), "");
});

test("names are safe file names on Mac, Windows and Android, and safe Obsidian links", () => {
  assert.equal(safe('a/b\\c:d*e?"f<g>h|i#j^k[l]m'), "a b c d e f g h i j k l m");
  assert.equal(safe("Riya."), "Riya");
});

test("old diary days are read into People and Apps notes, linked to the day", () => {
  fs.mkdirSync(process.env.JASSI_DIARY, { recursive: true });
  fs.writeFileSync(path.join(process.env.JASSI_DIARY, "2026-11-30.md"),
    "---\ntype: jassi-diary\n---\n# x\n\n## 00:30:16 · Send a WhatsApp message to Aditi\n- tool: `send_message`\n- asked by: brain\n- decision: approved (it goes to other people)\n");
  assert.deepEqual(rebuild(), { people: 1, apps: 1 });
  assert.match(read("People", "Aditi.md"), /- \[\[2026-11-30\]\] 00:30:16 · Send a WhatsApp message to Aditi · approved · \[\[WhatsApp\]\]/);
  assert.match(read("Apps", "WhatsApp.md"), /\[\[2026-11-30\]\].*\[\[Aditi\]\]/);
});

test("a new diary entry still writes the diary, then updates the notes; your own text stays", () => {
  const file = path.join(VAULT, "People", "Aditi.md");
  fs.writeFileSync(file, read("People", "Aditi.md").replace("# Aditi\n", "# Aditi\n\nNever call before 10.\n"));
  attach();
  const item = rt.diary({ title: "Call Aditi", tool: "call_person", origin: "you", decision: "approved" });
  assert.equal(item.title, "Call Aditi");
  assert.ok(rt.diaryToday().some(e => e.title === "Call Aditi"), "diary still written");
  const note = read("People", "Aditi.md");
  assert.match(note, /Never call before 10\./);
  assert.match(note, /Call Aditi · approved/);
  assert.ok(note.indexOf("Call Aditi") < note.indexOf("Send a WhatsApp"), "newest first");
});

test("a broken vault never stops the diary", () => {
  fs.rmSync(path.join(VAULT, "Apps"), { recursive: true, force: true });
  fs.writeFileSync(path.join(VAULT, "Apps"), "not a folder");
  const item = rt.diary({ title: "Send a WhatsApp message to Riya", tool: "send_message", origin: "brain", decision: "approved" });
  assert.equal(item.title, "Send a WhatsApp message to Riya");
  assert.ok(rt.diaryToday().some(e => e.title === "Send a WhatsApp message to Riya"));
});
