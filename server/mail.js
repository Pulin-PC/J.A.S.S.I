// Email: who it goes to (a real address, never a guess), a properly laid out message, your review and yes (you can
// edit it on the approval card), then Gmail's own proof that it was sent.
import { rt } from "./runtime.js";
import { isEmail } from "./mime.js";

const friendly = msg => Object.assign(new Error(msg), { friendly: true });
const need = (cond, msg) => { if (!cond) throw friendly(msg); };
const S = (props, required = []) => ({ type: "object", properties: props, required });
const str = d => ({ type: "string", description: d });
const FAKE = /@example\.(com|org|net)$/i;   // the demo contacts' made-up addresses: never used with a real Gmail

// "aditi at gmail dot com" -> aditi@gmail.com (speech writes addresses out)
export function spokenAddress(s) {
  const t = String(s || "").trim().replace(/[<>.,;]+$/, "");
  if (isEmail(t)) return t.toLowerCase();
  const j = t.toLowerCase().replace(/\s+at\s+(?:the rate\s+(?:of\s+)?)?/, "@").replace(/\s+dot\s+/g, ".").replace(/\s+underscore\s+/g, "_").replace(/\s+/g, "");
  return /\bat\b.*\bdot\b|@/i.test(t) && isEmail(j) ? j : "";
}
export const splitRecipients = v => (Array.isArray(v) ? v : String(v || "").split(/\s*(?:,|;|\band\b|&)\s*/i)).map(x => String(x).trim()).filter(Boolean).slice(0, 10);
const contact = name => {
  const n = String(name || "").toLowerCase().trim();
  return rt.demo.contacts.find(c => c.name.toLowerCase() === n || (c.aliases || []).includes(n));
};
// One recipient -> { to, name }. With Gmail connected the address comes from your own mail.
async function addressFor(who) {
  need(!/[<>\r\n]/.test(String(who)), `"${String(who).replace(/\s+/g, " ").slice(0, 60)}" isn't a plain email address.`);
  const direct = spokenAddress(who);
  if (direct) return { to: direct, name: direct };
  const c = contact(who), real = !!rt.google?.has("gmail");
  if (c?.email && !(real && FAKE.test(c.email))) return { to: c.email, name: c.name };
  if (real) {
    const found = await rt.google.findAddresses(who);
    need(found.length, `I couldn't find an email address for "${who}" in your Gmail. Say the address, or type it.`);
    const exact = found.filter(a => a.name.toLowerCase() === String(who).toLowerCase().trim());
    const pool = exact.length ? exact : found;
    need(pool.length === 1 || pool[0].n >= 3 * pool[1].n, `More than one "${who}" in your mail: ${pool.slice(0, 4).map(a => a.email).join(", ")}. Which one?`);
    return { to: pool[0].email, name: pool[0].name || who };
  }
  throw friendly(`I don't know "${who}". Say their email address.`);
}

const GREETING = /^\s*(hi|hello|hey|dear|good (morning|afternoon|evening)|respected|namaste)\b/i;
const SIGNOFF = /\b(regards|thanks|thank you|cheers|sincerely|best|yours (truly|faithfully)|warmly)\s*[,.!]?\s*(\n\s*[^\n]{0,60})?\s*$/i;
const ASKS = /^(?:are|is|am|can|could|will|would|do|does|did|have|has|when|what|where|why|how|who|which|shall|should|may)\b/i;
const sentence = s => {
  const t = String(s).trim().replace(/^./, c => c.toUpperCase()).replace(/\bi\b/g, "I")
    .replace(/\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/g, d => d[0].toUpperCase() + d.slice(1));
  return /[.!?…:]$/.test(t) ? t : t + (ASKS.test(t) ? "?" : ".");
};
// Greeting, body, sign-off. Text that already has them is left exactly as written.
export function formatEmail({ text, name, from }) {
  let body = String(text || "").replace(/\r\n/g, "\n").trim();
  const hasGreeting = GREETING.test(body), hasSignoff = SIGNOFF.test(body);
  if (!body.includes("\n") && !hasGreeting) body = sentence(body);
  const first = name && !name.includes("@") ? name.split(/\s+/)[0] : "";
  if (!hasGreeting) body = `${first ? `Hi ${first}` : "Hello"},\n\n${body}`;
  if (!hasSignoff) body += `\n\nBest regards,${from && from !== "You" ? "\n" + from : ""}`;
  return body;
}
export function subjectFrom(text) {
  const line = String(text || "").replace(GREETING, "").replace(/^[\s,!]+/, "").split(/[.!?\n]/).find(x => x.trim()) || "";
  const w = line.trim().split(/\s+/);
  const s = w.slice(0, 8).join(" ").replace(/[,;:]$/, "");
  return s ? s.replace(/^./, c => c.toUpperCase()) + (w.length > 8 ? "…" : "") : "A quick note";
}

function prep(a) {
  delete a.recipients;
  a.text = String(a.text || ""); a.subject = String(a.subject || "").replace(/\s+/g, " ").trim();
}
function check(a) {
  need(splitRecipients(a.to).length, "Who should the email go to?");
  need(a.text.trim() && a.text.length <= 20000, "What should the email say?");
}
// Before you're asked: the real addresses and the finished message, exactly as it will be sent.
async function resolve(a) {
  const list = [];
  for (const who of splitRecipients(a.to)) list.push(await addressFor(who));
  const cc = [];
  for (const who of splitRecipients(a.cc)) cc.push((await addressFor(who)).to);
  a.recipients = list;
  a.subject = a.subject || subjectFrom(a.text);
  a.text = formatEmail({ text: a.text, name: list.length === 1 ? list[0].name : "", from: rt.me?.name });
  a.to = list.map(x => x.to).join(", ");
  if (cc.length) a.cc = cc.join(", "); else delete a.cc;
}
// What is actually sent: re-checked, because the user may have edited it on the card.
function finalMail(a) {
  const to = splitRecipients(a.to).map(spokenAddress), cc = splitRecipients(a.cc).map(spokenAddress);
  need(to.length && to.every(Boolean) && cc.every(Boolean), "One of the addresses isn't a valid email address, so nothing was sent.");
  need(String(a.text || "").trim(), "The email is empty, so nothing was sent.");
  return { to, cc, subject: String(a.subject || "").trim() || subjectFrom(a.text), text: a.text };
}
const names = (a, to) => (a.recipients?.length && a.recipients.map(x => x.to).join() === to.join() ? a.recipients.map(x => x.name) : to).join(", ");
const mailto = m => `mailto:${m.to.join(",")}?${m.cc.length ? `cc=${m.cc.join(",")}&` : ""}subject=${encodeURIComponent(m.subject)}&body=${encodeURIComponent(m.text)}`;
export const emailDetail = a => `To: ${a.to}${a.cc ? `\nCc: ${a.cc}` : ""}\nSubject: ${a.subject}\n\n${a.text}`;

export const mailTools = () => [
  {
    name: "draft_email", kind: "self", app: "gmail",
    description: "Write an email and leave it in the user's Gmail Drafts for them to read over and send. Nothing is sent. Use this whenever the user says draft, or when they haven't clearly asked to send. 'to' is a name or address (several: comma separated). Write a clear subject and a complete, polite body with a greeting and sign-off.",
    inputSchema: S({ to: str("name(s) or email address(es)"), cc: str("optional"), subject: str("subject"), text: str("the full body") }, ["to", "text"]),
    title: a => `Draft an email to ${a.to}`,
    prep, check, resolve,
    async run(a) {
      const m = finalMail(a), who = names(a, m.to);
      if (rt.google?.has("gmail")) {
        need(rt.google.canWrite(), "I can read your Gmail but not write in it yet. Reconnect Gmail in Settings, under Apps.");
        const d = await rt.google.draftEmail(m);
        return { say: `Your draft to ${who}, "${m.subject}", is saved in Gmail Drafts. Nothing was sent.`, to: m.to.join(", "), subject: m.subject, draftId: d.id, open: "https://mail.google.com/mail/#drafts", google: true, verified: true };
      }
      return { say: `Gmail isn't connected, so I opened your draft to ${who} in your mail app. Nothing was sent.`, to: m.to.join(", "), subject: m.subject, open: mailto(m) };
    },
  },
  {
    name: "send_email", kind: "send", app: "gmail",
    description: "Send an email from the user's Gmail. Write a clear subject and a complete, well formatted body (greeting, short paragraphs, sign-off with the user's name). The user sees the recipients, subject and text, can edit them, and must say yes before it goes. Report exactly what the result says: it is sent only when sent is true.",
    inputSchema: S({ to: str("name(s) or email address(es), comma separated"), cc: str("optional"), subject: str("subject"), text: str("the full body") }, ["to", "text"]),
    title: a => `Email ${a.to}`,
    editable: ["to", "cc", "subject", "text"],
    prep, check, resolve, detail: emailDetail,
    async run(a) {
      const m = finalMail(a), who = names(a, m.to);
      if (rt.google?.canWrite?.()) {
        const r = await rt.google.sendEmail(m);
        rt.state.outbox.push({ to: m.to.join(", "), subject: m.subject, at: Date.now(), id: r.id }); rt.state.outbox = rt.state.outbox.slice(-50); rt.save();
        const say = r.confirmed && r.checked !== false ? `Email sent to ${who}: "${m.subject}". It's in your Gmail Sent folder.`
          : `Gmail accepted your email to ${who}, but I couldn't confirm it's in Sent. Please check Gmail.`;
        return { say, to: m.to.join(", "), subject: m.subject, sent: r.confirmed && r.checked !== false ? true : "unconfirmed", threadId: r.threadId, messageId: r.id, who, google: true };
      }
      need(!rt.google?.has("gmail"), "Not sent: J.A.S.S.I can read your Gmail but isn't allowed to send. Reconnect Gmail in Settings, under Apps.");
      return { say: `Not sent yet: Gmail isn't connected. I opened the email to ${who} in your mail app, ready for you to press Send.`, to: m.to.join(", "), subject: m.subject, sent: false, open: mailto(m) };
    },
    track: (a, r) => (r.sent ? { via: "email", to: r.who, address: r.to, text: r.subject, threadId: r.threadId, confirmed: r.sent === true } : null),
  },
];
