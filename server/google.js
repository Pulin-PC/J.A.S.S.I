// Real Google Calendar + Gmail, for whoever connected them. Host-neutral: the host passes how to get a token.
// Every write is read back before J.A.S.S.I says it happened, and Google's errors come out in plain words.
import { rawEmail } from "./mime.js";
import { hhmm, TZ } from "./runtime.js";

const friendly = (msg, extra = {}) => Object.assign(new Error(msg), { friendly: true, ...extra });
const CAL = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me/";
const unescape = s => String(s || "").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

// "Aditi Sinha <aditi@x.com>, bob@y.com" -> [{name, email}]
export function parseAddresses(header) {
  const out = [];
  for (const part of String(header || "").match(/(?:"[^"]*"|[^,])+/g) || []) {
    const m = part.match(/^\s*"?([^"<]*?)"?\s*<([^<>\s]+@[^<>\s]+)>\s*$/) || part.match(/^\s*()([^<>\s,"]+@[^<>\s,"]+)\s*$/);
    if (m) out.push({ name: m[1].trim(), email: m[2].toLowerCase() });
  }
  return out;
}

export function makeGoogle({ token, has, canWrite, email, fetcher = (...a) => fetch(...a) }) {
  async function api(url, opts = {}, service = "Google") {
    let bearer;
    try { bearer = await token(); }
    catch { throw friendly(`Your ${service} access has expired. Reconnect it in Settings, under Apps. Nothing was changed.`, { auth: true }); }
    let res;
    try { res = await fetcher(url, { ...opts, headers: { authorization: "Bearer " + bearer, "content-type": "application/json", ...(opts.headers || {}) } }); }
    catch { throw friendly(`I couldn't reach ${service}. Check the internet and try again.`, { network: true }); }
    const data = res.status === 204 ? {} : await res.json().catch(() => ({}));
    if (res.ok) return data;
    const why = String(data.error?.message || res.status);
    if (res.status === 401 || /insufficient|invalid[_ ]grant|invalid credentials/i.test(why))
      throw friendly(`J.A.S.S.I doesn't have ${service} access any more. Reconnect it in Settings, under Apps. Nothing was changed.`, { auth: true, status: res.status });
    if (res.status === 404 || res.status === 410) throw friendly(`${service} says that item no longer exists.`, { status: res.status });
    if (res.status === 429 || /rate limit|quota/i.test(why)) throw friendly(`${service} is limiting requests right now. Try again in a minute.`, { status: res.status });
    throw friendly(`${service} refused: ${why.slice(0, 160)}`, { status: res.status });
  }
  const cal = (path = "", opts) => api(CAL + path, opts, "Google Calendar");
  const gm = (path, opts) => api(GMAIL + path, opts, "Gmail");

  const when = e => Date.parse(e?.dateTime || (e?.date ? e.date + "T00:00:00+05:30" : ""));
  const event = e => ({ id: e.id, title: e.summary || "(no title)", when: when(e.start), end: when(e.end), allDay: !!e.start?.date && !e.start?.dateTime,
    when_text: e.start?.dateTime ? hhmm(when(e.start)) : "all day", link: e.htmlLink || "", location: e.location || "", guests: (e.attendees || []).filter(a => !a.self).length, google: true });
  const times = (start, end) => ({ start: { dateTime: new Date(start).toISOString(), timeZone: TZ }, end: { dateTime: new Date(end).toISOString(), timeZone: TZ } });
  const RRULE = { daily: "RRULE:FREQ=DAILY", weekly: "RRULE:FREQ=WEEKLY", monthly: "RRULE:FREQ=MONTHLY", weekdays: "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR" };

  // The address in a header list that belongs to this name: every word of the name is in the display name or the address.
  const matches = (who, a) => {
    const hay = (a.name + " " + a.email.split("@")[0]).toLowerCase();
    const words = who.toLowerCase().split(/\s+/).filter(Boolean);
    return words.length && words.every(w => new RegExp(`(^|[^a-z])${w.replace(/[^a-z0-9]/g, "")}`).test(hay));
  };

  return {
    has, canWrite,
    get email() { return email(); },

    // ---------------------------------------------------------- calendar
    async addEvent({ title, when: start, end, location, repeat }) {
      const made = await cal("", { method: "POST", body: JSON.stringify({ summary: title, ...times(start, end || start + 30 * 60e3), ...(location ? { location } : {}),
        ...(RRULE[repeat] ? { recurrence: [RRULE[repeat]] } : {}), reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 10 }] } }) });
      const saved = made.id && await cal("/" + encodeURIComponent(made.id));
      if (!saved || saved.status === "cancelled" || Math.abs(when(saved.start) - start) > 60e3) throw friendly("Google Calendar didn't confirm the event. Please check your calendar.");
      return event(saved);
    },
    async getEvent(id) {
      const e = await cal("/" + encodeURIComponent(id));
      return e.status === "cancelled" ? null : event(e);
    },
    async updateEvent(id, { title, when: start, end }) {
      await cal("/" + encodeURIComponent(id), { method: "PATCH", body: JSON.stringify({ ...(title ? { summary: title } : {}), ...(start ? times(start, end) : {}) }) });
      const saved = await this.getEvent(id);
      if (!saved || (title && saved.title !== title) || (start && Math.abs(saved.when - start) > 60e3)) throw friendly("Google Calendar didn't confirm the change. Please check your calendar.");
      return saved;
    },
    async deleteEvent(id) {
      await cal("/" + encodeURIComponent(id), { method: "DELETE" });
      const still = await this.getEvent(id).catch(e => { if (e.status === 404 || e.status === 410) return null; throw e; });
      if (still) throw friendly("Google Calendar still shows that event. Please delete it there.");
    },
    async listEvents({ from = Date.now(), to, q, max = 25 } = {}) {
      const p = new URLSearchParams({ timeMin: new Date(from).toISOString(), singleEvents: "true", orderBy: "startTime", maxResults: String(max) });
      if (to) p.set("timeMax", new Date(to).toISOString());
      if (q) p.set("q", q);
      const d = await cal("?" + p);
      return (d.items || []).filter(e => e.status !== "cancelled").map(event);
    },

    // ---------------------------------------------------------- Gmail
    async draftEmail(mail) {
      const d = await gm("drafts", { method: "POST", body: JSON.stringify({ message: { raw: rawEmail(mail) } }) });
      if (!d.id) throw friendly("Gmail didn't save the draft.");
      return { id: d.id };
    },
    // Only ever called after your yes (guard kind "send"). "Sent" means Gmail shows it in Sent.
    async sendEmail(mail) {
      const sent = await gm("messages/send", { method: "POST", body: JSON.stringify({ raw: rawEmail(mail) }) });
      if (!sent.id) throw friendly("Gmail didn't accept the email. Nothing was sent.");
      const check = await gm(`messages/${sent.id}?format=minimal`).catch(() => null);
      return { id: sent.id, threadId: sent.threadId || "", confirmed: !check || (check.labelIds || []).includes("SENT"), checked: !!check };
    },
    async latestEmails() {
      const d = await gm("messages?maxResults=5&q=in%3Ainbox");
      return Promise.all((d.messages || []).map(async m => {
        const x = await gm(`messages/${m.id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject`);
        const h = n => (x.payload?.headers || []).find(y => y.name === n)?.value || "";
        return { from: h("From").replace(/\s*<.*>$/, "").replace(/"/g, ""), subject: h("Subject"), body: unescape(x.snippet) };
      }));
    },
    // Real addresses you've written to or heard from, for a name you said. Best (most used) first.
    async findAddresses(who) {
      const name = String(who || "").replace(/["(){}]/g, " ").trim();
      if (!name) return [];
      const d = await gm("messages?maxResults=20&q=" + encodeURIComponent(`from:(${name}) OR to:(${name})`));
      const seen = new Map(), me = String(email() || "").toLowerCase();
      await Promise.all((d.messages || []).map(async m => {
        const x = await gm(`messages/${m.id}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Cc`);
        for (const h of x.payload?.headers || []) for (const a of parseAddresses(h.value)) {
          if (a.email === me || /no-?reply|mailer-daemon|notification/i.test(a.email) || !matches(name, a)) continue;
          const hit = seen.get(a.email) || { ...a, n: 0 };
          hit.n++; hit.name ||= a.name; seen.set(a.email, hit);
        }
      }));
      return [...seen.values()].sort((a, b) => b.n - a.n);
    },
    // What came back on a thread after our email: real replies from other people, and bounces.
    async threadReplies(threadId, after) {
      const t = await gm(`threads/${encodeURIComponent(threadId)}?format=metadata&metadataHeaders=From`);
      const out = [], me = String(email() || "").toLowerCase();
      for (const m of t.messages || []) {
        const from = (m.payload?.headers || []).find(h => h.name === "From")?.value || "";
        const a = parseAddresses(from)[0] || { name: from, email: "" };
        if ((m.labelIds || []).includes("SENT") || (me && a.email === me) || Number(m.internalDate) < after - 5000) continue;
        out.push({ from: a.name || a.email, text: unescape(m.snippet).slice(0, 300), at: Number(m.internalDate), bounce: /mailer-daemon|postmaster/i.test(a.email) });
      }
      return out;
    },
  };
}
