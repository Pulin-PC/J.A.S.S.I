import { test } from "node:test";
import assert from "node:assert/strict";
import { demoVault } from "../server/questdemo.js";

test("the demo month: 30 days, and one invoice that was never chased", () => {
  const v = demoVault(new Date(2026, 11, 2));
  const names = [...v.files.keys()];
  assert.equal(names.filter(n => n.startsWith("Diary/")).length, 30);
  assert.ok(names.includes("Diary/2026-11-03.md") && names.includes("Diary/2026-12-02.md"));
  const bad = v.files.get("Invoices/INV-1042.md");
  assert.match(bad, /^⚠ 6 days late/m);
  assert.match(bad, /\[\[Rohan Mehta\]\]/);
  assert.match(v.files.get("Diary/2026-11-26.md"), /INV-1042.*expired ⚠/);
  const warned = names.filter(n => /^⚠/m.test(v.files.get(n)));
  assert.deepEqual(warned, ["Invoices/INV-1042.md"], "only one thing is wrong, so it can be found");
  for (const n of ["Invoices/INV-1038.md", "Invoices/INV-1041.md"]) assert.match(v.files.get(n), /Status: Paid on/);
});
