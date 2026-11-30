// Who to ring or text: a number the user said, or the person's number from the address book of the device being asked
// (the same device-only rule as every other step). Names and numbers are used for that one request and never stored.
import { deviceOp, deviceSay, isOnline, herePlatform } from "./device.js";

const friendly = msg => Object.assign(new Error(msg), { friendly: true });
const clean = (s, n = 80) => String(s ?? "").replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "").replace(/\s+/g, " ").trim().slice(0, n);
const norm = s => clean(s).toLowerCase();

// A number said out loud (+91…, 10 digits). Never a guess.
export function spokenNumber(who) {
  const w = String(who || "").trim();
  const digits = w.replace(/[\s().-]/g, "");
  if (!/^\+?\d{10,15}$/.test(digits)) return null;
  return { name: w, number: digits.startsWith("+") ? digits : digits.length === 10 ? "+91" + digits : "+" + digits };
}
// A number exactly as saved, without the spaces and dashes.
const dialable = raw => { const s = String(raw ?? "").replace(/[^\d+]/g, "").replace(/(?!^)\+/g, ""); return /^\+?\d{6,15}$/.test(s) ? s : ""; };

// The saved people that name can mean: exactly that name, otherwise every said word starts a word of the name.
export function matchContacts(list, who) {
  const want = norm(who), words = want.split(" ");
  const people = new Map();
  for (const c of Array.isArray(list) ? list.slice(0, 40) : []) {
    const name = clean(c?.name);
    const numbers = (Array.isArray(c?.numbers) ? c.numbers.slice(0, 12) : [])
      .map(x => ({ number: dialable(x?.number), label: norm(x?.label), primary: !!x?.primary })).filter(x => x.number);
    if (!name || !numbers.length) continue;
    const key = name.toLowerCase(), had = people.get(key);
    people.set(key, { name: had?.name || name, numbers: [...(had?.numbers || []), ...numbers] });
  }
  const all = [...people.values()];
  const exact = all.filter(p => norm(p.name) === want);
  if (exact.length) return exact;
  return all.filter(p => { const parts = norm(p.name).split(" "); return words.every(w => parts.some(q => q.startsWith(w))); });
}
const bestNumber = numbers => (numbers.find(x => x.primary) || numbers.find(x => /mobile|iphone|cell/.test(x.label)) || numbers[0]).number;

export async function lookupNumber(who) {
  const said = spokenNumber(who);
  if (said) return said;
  const name = clean(who);
  if (!name) throw friendly("Who should I call?");
  const noBook = `I can't read the contacts on this device. Tell me the number, or say "call ${name} on WhatsApp".`;
  if (herePlatform() === "ios") throw friendly(noBook);
  const target = isOnline("android") ? { platform: "android" } : {};
  if (!isOnline(target.platform || "")) throw friendly(deviceSay("offline"));
  const r = await deviceOp("contacts", { name }, 8000, target);
  if (!r.ok) throw friendly(r.error === "unsupported" ? noBook : deviceSay(r.error));
  const found = matchContacts(r.data?.matches, name);
  if (!found.length) throw friendly(`I couldn't find "${name}" in your contacts. Tell me the number, or say "call ${name} on WhatsApp".`);
  if (found.length > 1) throw friendly(`More than one contact matches "${name}": ${found.slice(0, 4).map(p => p.name).join(", ")}. Which one?`);
  return { name: found[0].name, number: bestNumber(found[0].numbers), device: r.device };
}
