// Placeholder memory for the Quest room demo: 30 days of a made-up AI agency ("Helix AI", about $1M a year),
// written as the same kind of notes J.A.S.S.I's real vault holds (Diary/, People/, Apps/) plus Invoices/.
// Everything here is invented and scripted. One thing is wrong on purpose so it can be found live:
// invoice INV-1042 was never chased, because its reminder waited for an OK that never came.
//
//   node server/questdemo.js <folder>     writes the vault into <folder> (which is emptied of old demo notes first)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DAYS = 30;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEK = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const PEOPLE = {
  "Rohan Mehta": { role: "Head of operations, Meridian Retail (client)", say: "Rohan Mehta runs operations at Meridian Retail. He owes invoice 1042, and nobody has chased him." },
  "Kavya Rao": { role: "Founder, Bluepeak Clinics (client)" },
  "Arjun Nair": { role: "Product lead, Orbit Logistics (client)" },
  "Neha Kapoor": { role: "Marketing head, Saffron Foods (client)" },
  "Vikram Shah": { role: "CTO, Kestrel Fintech (client)" },
  "Aditi": { role: "Design lead, Helix AI (team)" },
  "Gatik": { role: "Engineer, Helix AI (team)" },
  "Sana Iyer": { role: "Accountant (outside)" },
};
const APPS = ["Gmail", "WhatsApp", "Google Calendar", "Razorpay", "Zoho Books", "HubSpot", "Slack", "Notion"];
// number, client, person, amount ($), day sent, day due, day paid (null = not paid)
const INVOICES = [
  [1038, "Bluepeak Clinics", "Kavya Rao", 12000, 1, 15, 14],
  [1039, "Orbit Logistics", "Arjun Nair", 22500, 3, 17, 17],
  [1040, "Saffron Foods", "Neha Kapoor", 9800, 6, 20, 19],
  [1041, "Kestrel Fintech", "Vikram Shah", 15000, 8, 22, 21],
  [1042, "Meridian Retail", "Rohan Mehta", 18500, 9, 23, null],     // the one that went wrong
  [1043, "Bluepeak Clinics", "Kavya Rao", 6200, 20, 34, null],
  [1044, "Orbit Logistics", "Arjun Nair", 11000, 24, 38, null],
];
const BROKEN = 1042;
const money = n => "$" + n.toLocaleString("en-US");
const inv = n => `INV-${n}`;

// Everyday work, spread over the month the same way every time (no dice: a fixed pattern).
const ROUTINE = [
  ["10:00", "Google Calendar", "Kavya Rao", "Weekly check-in with [[Kavya Rao]] about the clinic booking agent", "done"],
  ["11:30", "Slack", "Gatik", "Asked [[Gatik]] for the build status of the Orbit routing agent", "auto"],
  ["12:15", "HubSpot", "Vikram Shah", "Moved the [[Vikram Shah]] deal to Proposal sent", "auto"],
  ["14:00", "Gmail", "Neha Kapoor", "Sent [[Neha Kapoor]] the campaign report", "approved"],
  ["15:30", "Notion", "Aditi", "Updated the design review notes with [[Aditi]]", "auto"],
  ["16:10", "WhatsApp", "Arjun Nair", "Sent a WhatsApp message to [[Arjun Nair]] about the pilot go-live", "approved"],
  ["17:00", "Gmail", "Sana Iyer", "Sent [[Sana Iyer]] this week's expense receipts", "approved"],
  ["10:30", "Google Calendar", "Vikram Shah", "Demo call with [[Vikram Shah]] and his engineers", "done"],
  ["13:00", "Slack", "Aditi", "Shared the new landing page with [[Aditi]] for feedback", "auto"],
  ["15:00", "HubSpot", "Neha Kapoor", "Logged the renewal talk with [[Neha Kapoor]]", "auto"],
  ["11:00", "WhatsApp", "Kavya Rao", "Sent a WhatsApp message to [[Kavya Rao]] confirming Thursday's visit", "approved"],
  ["16:45", "Notion", "Gatik", "Wrote the handover checklist with [[Gatik]]", "auto"],
];

export function demoVault(end = new Date()) {
  const day0 = new Date(Date.UTC(end.getFullYear(), end.getMonth(), end.getDate()) - (DAYS - 1) * 864e5);
  const at = i => new Date(day0.getTime() + i * 864e5);
  const iso = i => at(i).toISOString().slice(0, 10);
  const nice = i => `${at(i).getUTCDate()} ${MONTHS[at(i).getUTCMonth()]}`;
  const link = i => `[[${iso(i)}|${nice(i)}]]`;

  // every event: { d, t, app, who, inv, text, status, warn }
  const events = [];
  const add = (d, t, app, who, text, status, extra = {}) => { if (d >= 0 && d < DAYS) events.push({ d, t, app, who, text, status, ...extra }); };
  for (let d = 0, k = 0; d < DAYS; d++) {
    const wd = at(d).getUTCDay(), n = wd === 0 ? 0 : wd === 6 ? 1 : 2 + (d % 2);
    for (let i = 0; i < n; i++, k++) { const r = ROUTINE[k % ROUTINE.length]; add(d, r[0], r[1], r[2], r[3], r[4]); }
  }
  for (const [n, client, who, amount, sent, due, paid] of INVOICES) {
    const L = `[[${inv(n)}]]`;
    add(sent, "09:20", "Zoho Books", who, `Created invoice ${L} for ${client}, ${money(amount)}`, "auto", { inv: n });
    add(sent, "09:25", "Gmail", who, `Emailed invoice ${L} to [[${who}]]`, "approved", { inv: n });
    if (n === BROKEN) {
      add(due, "09:00", "Gmail", who, `Reminder for ${L} to [[${who}]] needed your OK. No answer, so it expired and was not sent`, "expired ⚠", { inv: n, warn: true });
    } else if (paid != null) {
      add(due - 3, "09:00", "Gmail", who, `Sent [[${who}]] a reminder for ${L}`, "approved", { inv: n });
      add(paid, "13:40", "Razorpay", who, `Payment received for ${L}: ${money(amount)} from ${client}`, "auto", { inv: n });
      add(paid, "13:45", "Zoho Books", who, `Marked ${L} as paid`, "auto", { inv: n });
    }
  }
  events.sort((a, b) => a.d - b.d || a.t.localeCompare(b.t));

  const files = new Map();
  const NOTE = "<!-- J.A.S.S.I keeps this list. Write your own notes above the Activity heading. -->";
  const head = (type, extra = {}) => ["---", `type: ${type}`, `tags: [jassi, ${type}]`, ...Object.entries(extra).filter(([, v]) => v).map(([k, v]) => `${k}: ${JSON.stringify(v)}`), "---"].join("\n");

  for (let d = 0; d < DAYS; d++) {
    const list = events.filter(e => e.d === d), wd = WEEK[at(d).getUTCDay()];
    const broke = list.some(e => e.warn);
    const lines = list.map(e => `- ${e.t} · ${e.text} · [[${e.app}]] · ${e.status}`);
    files.set(`Diary/${iso(d)}.md`, [head("day", { say: broke ? `${nice(d)}. The reminder for invoice ${BROKEN} waited for your OK, got no answer and expired. Nothing was sent.` : `${wd}, ${nice(d)}. ${list.length ? list.length + (list.length === 1 ? " action" : " actions") + ", all went through." : "A quiet day. Nothing was done."}` }),
      `# ${wd}, ${nice(d)} ${at(d).getUTCFullYear()}`, "", lines.length ? lines.join("\n") : "- A quiet day. Nothing was done."].join("\n") + "\n");
  }
  for (const [name, p] of Object.entries(PEOPLE)) {
    const list = events.filter(e => e.who === name).reverse();
    files.set(`People/${name}.md`, [head("person", { say: p.say }), `# ${name}`, "", p.role, "", "## Activity", NOTE,
      ...list.map(e => `- ${link(e.d)} ${e.t} · ${e.text.replaceAll(`[[${name}]]`, name)} · [[${e.app}]] · ${e.status}`)].join("\n") + "\n");
  }
  for (const app of APPS) {
    const list = events.filter(e => e.app === app).reverse();
    files.set(`Apps/${app}.md`, [head("app"), `# ${app}`, "", "## Activity", NOTE,
      ...list.map(e => `- ${link(e.d)} ${e.t} · ${e.text} · ${e.status}`)].join("\n") + "\n");
  }
  for (const [n, client, who, amount, sent, due, paid] of INVOICES) {
    const late = DAYS - 1 - due, broken = n === BROKEN;
    const state = paid != null ? `Paid on ${link(paid)}` : late > 0 ? `Not paid. ${late} days late` : `Not due yet (due ${nice(Math.min(due, DAYS - 1))}${due >= DAYS ? " or later" : ""})`;
    const say = broken ? `Invoice ${n}. ${money(amount)} from ${client}. It was due on ${nice(due)} and is ${late} days late. The reminder needed your OK, got no answer and expired, so ${who.split(" ")[0]} was never chased.`
      : paid != null ? `Invoice ${n}. ${money(amount)} from ${client}. Paid on ${nice(paid)}.` : `Invoice ${n}. ${money(amount)} from ${client}. Not due yet.`;
    files.set(`Invoices/${inv(n)}.md`, [head("invoice", { say }), `# Invoice ${inv(n)}`, "",
      ...(broken ? [`⚠ ${late} days late and nobody was chased. The reminder on ${link(due)} needed your OK, got no answer and expired. It was never sent.`, ""] : []),
      `- Client: ${client} ([[${who}]])`, `- Amount: ${money(amount)}`, `- Sent: ${link(sent)}`, `- Due: ${due < DAYS ? link(due) : "after this month"}`, `- Status: ${state}`, "", "## What happened",
      ...events.filter(e => e.inv === n).map(e => `- ${link(e.d)} ${e.t} · ${e.text.replaceAll(`[[${inv(n)}]]`, inv(n))} · [[${e.app}]] · ${e.status}`)].join("\n") + "\n");
  }
  const billed = INVOICES.reduce((s, i) => s + i[3], 0), got = INVOICES.filter(i => i[6] != null).reduce((s, i) => s + i[3], 0);
  files.set("Start here.md", [head("note"), "# Helix AI: the last 30 days", "", "Placeholder data for the Quest room demo. Every name, client and number here is made up.", "",
    `- Billed: ${money(billed)}`, `- Collected: ${money(got)}`, `- Still owed: ${money(billed - got)}`, `- Actions J.A.S.S.I took: ${events.length}`].join("\n") + "\n");
  return { files, events: events.length, days: DAYS, broken: inv(BROKEN) };
}

/** Write the demo vault into a folder. Only the demo's own folders inside it are replaced. */
export function writeDemoVault(dir, end = new Date()) {
  const v = demoVault(end);
  for (const sub of ["Diary", "People", "Apps", "Invoices"]) fs.rmSync(path.join(dir, sub), { recursive: true, force: true });
  for (const [rel, text] of v.files) { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); }
  return v;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2];
  if (!dir) { console.error("usage: node server/questdemo.js <folder>"); process.exit(1); }
  const v = writeDemoVault(path.resolve(dir));
  console.log(`  Demo vault            →  ${v.files.size} notes, ${v.events} actions over ${v.days} days in ${path.resolve(dir)}`);
}
