// Calendar events, reminders, alarms and timers.
//   Event     a thing that happens at a time (meeting, appointment, flight). Goes into Google Calendar when it's
//             connected, and is read back from there before J.A.S.S.I says it's saved.
//   Reminder  a nudge ("remind me to…"). On the Android app it becomes a scheduled phone notification that fires even
//             when J.A.S.S.I is closed; elsewhere it rings in the open J.A.S.S.I.
//   Alarm     on the Android app, a real alarm in the phone's Clock app. Never a calendar event or a notification.
// Reminders and alarms ring only on the device they were set from.
import { rt, hhmm, hereScope, sees, TZ } from "./runtime.js";
import { herePlatform } from "./device.js";
import { shell, canShell, shellSay } from "./shell.js";

const friendly = msg => Object.assign(new Error(msg), { friendly: true });
const need = (cond, msg) => { if (!cond) throw friendly(msg); };
const uid = p => p + "_" + Math.random().toString(36).slice(2, 8);
const cut = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const S = (props, required = []) => ({ type: "object", properties: props, required });
const str = d => ({ type: "string", description: d });
const num = d => ({ type: "number", description: d });
const DAY = 86400e3;
const DEP = /\b(the eta|eta|delivery time|when (it|the food|the order) (arrives|comes)|the order|it arrives)\b/i;
const lastEta = () => { const o = rt.state.lastOrder; return o && o.eta > Date.now() - 3 * 3600e3 ? o.eta : null; };

// ---------------------------------------------------------------- plain words for times (India time)
const dayKey = ts => new Date(ts).toLocaleDateString("en-CA", { timeZone: TZ });
export function whenSay(ts) {
  const today = dayKey(Date.now()), key = dayKey(ts);
  const day = key === today ? "today" : key === dayKey(Date.now() + DAY) ? "tomorrow"
    : new Date(ts).toLocaleDateString("en-IN", { timeZone: TZ, weekday: "short", day: "numeric", month: "short" });
  return `${day} at ${hhmm(ts)}`;
}
const hm = ts => { const [h, m] = new Date(ts).toLocaleTimeString("en-GB", { timeZone: TZ, hour12: false }).split(":"); return [+h % 24, +m]; };
const hmSay = (h, m) => `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;

// ---------------------------------------------------------------- repeats
export const REPEATS = ["daily", "weekly", "monthly", "weekdays"];
export function nextTime(ts, repeat) {
  const d = new Date(ts);
  if (repeat === "monthly") { d.setUTCMonth(d.getUTCMonth() + 1); return d.getTime(); }
  let next = ts + (repeat === "weekly" ? 7 * DAY : DAY);
  if (repeat === "weekdays") while ([0, 6].includes(new Date(next + 5.5 * 3600e3).getUTCDay())) next += DAY;
  return next;
}
// Old items go, repeating ones move on to their next time.
export function tidy(now = Date.now()) {
  const st = rt.state;
  for (const t of st.timers) if (REPEATS.includes(t.repeat) && t.fireAt < now - 60e3) { while (t.fireAt < now - 60e3) t.fireAt = nextTime(t.fireAt, t.repeat); t.done = false; }
  st.timers = st.timers.filter(t => t.fireAt > now - 2 * DAY);
  st.events = st.events.filter(e => e.when > now - 7 * DAY);
}
// A reminder or timer rings where it was set. One set in a plain browser rings in whichever browser page is open.
export function ringsHere(t, viewer = hereScope()) {
  if (!t.to || (!t.to.device && !t.to.page)) return true;
  return t.to.device ? viewer.device === t.to.device : !viewer.device;
}
const publicItem = ({ to, ...t }) => t;
// What this page should ring: still to come, or missed in the last 12 hours and never shown.
export const timersHere = (now = Date.now()) => rt.state.timers.filter(t => !t.clock && !t.done && t.fireAt > now - 12 * 3600e3 && ringsHere(t)).map(publicItem);
export function markDone(id) {
  const t = rt.state.timers.find(x => x.id === id && ringsHere(x));
  if (!t) return false;
  if (t.repeat) t.fireAt = nextTime(t.fireAt, t.repeat); else t.done = true;
  rt.save();
  return true;
}
const changed = () => rt.bus.emit("calendar", {});

// ---------------------------------------------------------------- the phone's scheduled notifications
// -> how this reminder will reach you, in plain words. `phone: true` only when the phone confirmed it.
const note = t => ({ id: t.id, title: t.kind === "event" ? "Coming up" : "Reminder", body: t.label, at: t.fireAt, repeat: t.repeat || "" });
async function onPhone(item) {
  const r = await shell("reminders", { set: [note(item)] });
  if (!r) {
    return { phone: false, how: herePlatform() === "android" ? "Update J.A.S.S.I on your phone to get it when the app is closed; until then it rings while J.A.S.S.I is open."
      : "It rings here while J.A.S.S.I is open." };
  }
  if (!r.ok) return { phone: false, how: `${shellSay(r.error)} Until then it only rings while J.A.S.S.I is open.` };
  if (r.notifications === false) return { phone: false, how: "It's scheduled on your phone, but notifications are off for J.A.S.S.I. Turn them on, or you won't see it." };
  return { phone: true, how: r.exact === false ? "Your phone will notify you around then, even if J.A.S.S.I is closed." : "Your phone will notify you, even if J.A.S.S.I is closed." };
}
// Taken off: the phone drops it now if it can be asked from here, and any phone that has it drops it when it next opens.
async function offPhone(id) {
  (rt.state.cancelled ||= []).push(id);
  rt.state.cancelled = rt.state.cancelled.slice(-60);
  await shell("reminders", { remove: [id] }, 8000);
}

// ---------------------------------------------------------------- finding what you mean
const words = s => String(s || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter(w => w && !FILLER.test(w));
const FILLER = /^(the|my|a|an|to|for|of|on|at|in|event|events|meeting|reminder|reminders|appointment|calendar)$/;
const titleScore = (title, query) => {
  const q = words(query), t = " " + String(title).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ") + " ";
  if (!q.length) return 1;   // "cancel my meeting": any, narrowed by time
  const hit = q.filter(w => t.includes(" " + w)).length;
  return hit === q.length ? 2 : hit / q.length >= 0.6 ? 1 : 0;
};
// "Move it to 6 pm" keeps the day it was on; "move it to Friday" keeps its time (India time).
function movedTo(was, a) {
  const t = Number(a.when);
  if (!t) return 0;
  const clockPart = x => x - new Date(dayKey(x) + "T00:00:00+05:30").getTime();
  if (a.keepDate) return new Date(dayKey(was) + "T00:00:00+05:30").getTime() + clockPart(t);
  if (a.keepTime) return new Date(dayKey(t) + "T00:00:00+05:30").getTime() + clockPart(was);
  return t;
}
// One item or a question: never a guess between two.
function pick(list, { id, query, on }, what, nameOf, timeOf) {
  if (id) { const hit = list.find(x => x.id === id); need(hit, `I can't find that ${what} any more.`); return hit; }
  let found = list.map(x => [titleScore(nameOf(x), query), x]).filter(([s]) => s > 0);
  const best = Math.max(0, ...found.map(([s]) => s));
  found = found.filter(([s]) => s === best).map(([, x]) => x);
  if (on) {
    const exact = found.filter(x => Math.abs(timeOf(x) - on) < 60e3), day = found.filter(x => dayKey(timeOf(x)) === dayKey(on));
    found = exact.length ? exact : day;
  }
  need(found.length, `I couldn't find ${query ? `"${cut(query, 60)}"` : `that ${what}`} in your ${what}s${on ? " on that day" : ""}.`);
  const names = new Set(found.map(x => nameOf(x).toLowerCase()));
  found.sort((a, b) => timeOf(a) - timeOf(b));
  // The same thing several times (a repeating event): the next one. Different things: ask which.
  need(names.size === 1 && (found.length === 1 || (query && words(query).length)), `Which one? ${found.slice(0, 4).map(x => `${nameOf(x)}, ${whenSay(timeOf(x))}`).join("; ")}.`);
  return found.find(x => timeOf(x) > Date.now() - 3600e3) || found.at(-1);
}

const gcal = () => (rt.google?.has("calendar") ? rt.google : null);
async function findEvent(a) {
  const local = rt.state.events.map(e => ({ ...e, google: false }));
  let cloud = [];
  if (gcal()) cloud = a.id && !local.some(e => e.id === a.id) ? [await gcal().getEvent(a.id)].filter(Boolean)
    : await gcal().listEvents({ from: Date.now() - DAY, to: Date.now() + 120 * DAY, max: 100 });
  return pick([...cloud, ...local], { id: a.id, query: a.event, on: a.on }, "calendar event", e => e.title, e => e.when);
}

// Everything coming up, for the Schedule tab and "what's my day".
export async function schedule({ days = 30 } = {}) {
  tidy();
  const now = Date.now(), from = new Date(dayKey(now) + "T00:00:00+05:30").getTime(), to = now + days * DAY;
  const items = [];
  const google = { available: !!rt.google, connected: !!gcal(), error: "" };
  if (gcal()) {
    try {
      for (const e of await gcal().listEvents({ from, to, max: 60 })) items.push({ id: e.id, kind: "event", title: e.title, when: e.when, end: e.end, allDay: e.allDay, link: e.link, source: "Google Calendar" });
    } catch (e) { google.error = e.friendly ? e.message : "I couldn't read your Google Calendar just now."; }
  }
  for (const e of rt.state.events) if (e.when >= from && e.when <= to) items.push({ id: e.id, kind: "event", title: e.title, when: e.when, end: e.end, repeat: e.repeat || "", source: "J.A.S.S.I only" });
  for (const t of rt.state.timers) {
    if (t.done || t.event || t.fireAt < from || t.fireAt > to) continue;
    const kind = t.kind || "timer";
    items.push({ id: t.id, kind, title: t.label, when: t.fireAt, repeat: t.repeat || "", source: t.clock ? "Phone Clock" : t.phone ? "Phone notification" : "Rings in J.A.S.S.I", here: ringsHere(t), ...(t.clock ? { hour: t.hour, minute: t.minute } : {}) });
  }
  for (const [name, p] of Object.entries(rt.state.protocols || {})) if (p.at) {
    const [h, m] = p.at.split(":");
    let when = new Date(`${dayKey(now)}T${h.padStart(2, "0")}:${m}:00+05:30`).getTime();
    if (when < now) when += DAY;
    items.push({ id: "pr_" + name, kind: "routine", title: `${name} protocol`, when, repeat: "daily", source: "Routine" });
  }
  return { items: items.sort((a, b) => a.when - b.when), google };
}

// ---------------------------------------------------------------- alarms (the phone's Clock app)
// "07:30", or epoch ms, or hour + minute -> [hour, minute]
export function clockTime(a, field = "time", atField = "at") {
  const m = String(a[field] || "").trim().match(/^(\d{1,2})(?:[:.](\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?$/i);
  if (m) {
    let h = +m[1];
    const ap = (m[3] || "").toLowerCase()[0];
    if (ap) h = (h % 12) + (ap === "p" ? 12 : 0);
    return h < 24 && +(m[2] || 0) < 60 ? [h, +(m[2] || 0)] : null;
  }
  return Number(a[atField]) > 0 ? hm(Number(a[atField])) : null;
}
// The next time the clock shows h:m (India time).
export function nextAt(h, m, now = Date.now()) {
  let at = new Date(`${dayKey(now)}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00+05:30`).getTime();
  return at <= now ? at + DAY : at;
}
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
export function alarmDays(v) {
  const list = (Array.isArray(v) ? v : String(v || "").split(/[,\s]+/)).map(x => String(x).toLowerCase()).filter(Boolean);
  const out = new Set();
  for (const w of list) {
    if (/^(daily|everyday|every)$/.test(w)) DAYS.forEach((_, i) => out.add(i + 1));
    else if (/^weekdays?$/.test(w)) [2, 3, 4, 5, 6].forEach(i => out.add(i));
    else if (/^weekends?$/.test(w)) [1, 7].forEach(i => out.add(i));
    else { const i = DAYS.findIndex(d => w.length >= 3 && d.startsWith(w.replace(/s$/, "").slice(0, 3))); if (i >= 0) out.add(i + 1); }
  }
  return [...out].sort();   // Android's Calendar numbers: 1 = Sunday
}
const daysSay = d => !d.length ? "" : d.length === 7 ? " every day" : d.join() === "2,3,4,5,6" ? " on weekdays" : " every " + d.map(i => DAYS[i - 1].replace(/^./, c => c.toUpperCase())).join(", ");

const alarms = () => rt.state.timers.filter(t => t.kind === "alarm" && !t.done);
const noClock = () => herePlatform() === "android" ? "Update J.A.S.S.I on your phone first: this version can't reach the Clock app." : "Real alarms are set in the Clock app by J.A.S.S.I on your Android phone. Ask me there.";
async function clock(args) {
  const r = await shell("clock", args, 25000);
  need(r, noClock());
  need(r.ok, r.error === "unsupported" ? "Your phone's Clock app doesn't support that." : shellSay(r.error));
  return r;
}
// Sets it in the Clock app and reports exactly how sure we are.
async function createAlarm({ hour, minute, days, label }) {
  const r = await clock({ action: "set", hour, minute, label, days });
  const when = `${hmSay(hour, minute)}${daysSay(days)}`;
  const say = r.verified ? `Alarm set in your Clock app for ${when}.`
    : r.next ? `I gave your Clock app the ${when} alarm. Its next alarm is ${hhmm(r.next)}, so please check the list it opened.`
    : `I gave your Clock app the ${when} alarm, but your phone didn't confirm it. Please check the Clock app.`;
  const item = { id: uid("al"), kind: "alarm", clock: true, label: label || "Alarm", hour, minute, days, fireAt: nextAt(hour, minute), repeat: days.length === 7 ? "daily" : "", verified: !!r.verified, to: hereScope() };
  rt.state.timers.push(item); rt.save(); changed();
  return { say, verified: !!r.verified, id: item.id, hour, minute };
}
// The alarm J.A.S.S.I set that matches what was said (by time or label), or just the time itself.
function alarmFor(a) {
  const mine = alarms().filter(t => ringsHere(t));
  if (a.id) return mine.find(t => t.id === a.id) || null;
  const t = clockTime(a, "time", "at");
  if (t) return mine.find(x => x.hour === t[0] && x.minute === t[1]) || { hour: t[0], minute: t[1], label: "" };
  if (a.label) { const hit = mine.filter(x => titleScore(x.label, a.label) > 0); if (hit.length === 1) return hit[0]; }
  if (mine.length === 1) return mine[0];
  return null;
}
async function dismissAlarm(item) {
  const r = await clock({ action: "dismiss", hour: item.hour, minute: item.minute, label: item.label && item.label !== "Alarm" ? item.label : "" });
  if (item.id) { rt.state.timers = rt.state.timers.filter(t => t.id !== item.id); rt.save(); changed(); }
  return r;
}

// ---------------------------------------------------------------- the tools
export const scheduleTools = () => [
  {
    name: "add_event", kind: "self", app: "calendar",
    description: "Add an event to the user's calendar (Google Calendar when connected): meetings, appointments, classes, flights, anything that happens at a time. For a nudge ('remind me to…') use remind_me; for waking up use set_alarm. 'when' and 'end' are epoch milliseconds. If the title is about a food delivery and no time is given, the last order's arrival time is used.",
    inputSchema: S({ title: str("event title"), when: num("start time, epoch ms"), end: num("end time, epoch ms (optional)"), duration_min: num("length in minutes (optional, default 30)"), location: str("place (optional)"), repeat: str("daily | weekly | monthly | weekdays (optional)") }, ["title"]),
    title: a => `Add "${cut(a.title, 60)}" to calendar`,
    prep(a) {
      if (!a.when && (DEP.test(a.title || "") || /deliver/i.test(a.title || "")) && lastEta()) a.when = lastEta();
      a.when = Number(a.when) || 0;
      a.end = Number(a.end) > a.when ? Number(a.end) : a.when + (Number(a.duration_min) > 0 ? Math.min(1440, Number(a.duration_min)) : 30) * 60e3;
    },
    check(a) {
      need(String(a.title || "").trim(), "What should I call the event?");
      need(a.when, "When is it? Say a time, like 'tomorrow at 6 pm'.");
      need(a.when > Date.now() - 3600e3, `That time has already passed (${a.when ? whenSay(a.when) : ""}). Say a time in the future.`);
    },
    async run(a) {
      const title = cut(a.title, 200);
      if (gcal()) {
        const e = await gcal().addEvent({ title, when: a.when, end: a.end, location: cut(a.location, 200), repeat: a.repeat });
        changed();
        return { say: `Saved "${title}" in your Google Calendar for ${whenSay(a.when)}.`, id: e.id, title, when: a.when, when_text: hhmm(a.when), open: e.link, google: true, verified: true };
      }
      const ev = { id: uid("ev"), title, when: a.when, end: a.end, ...(REPEATS.includes(a.repeat) ? { repeat: a.repeat } : {}) };
      rt.state.events.push(ev);
      // Without Google Calendar nothing else would nudge you: a phone notification 10 minutes before.
      let how = "";
      if (canShell("reminders") && a.when - 10 * 60e3 > Date.now()) {
        const t = { id: uid("rm"), kind: "reminder", event: ev.id, label: `${title} at ${hhmm(a.when)}`, fireAt: a.when - 10 * 60e3, to: hereScope() };
        const sent = await onPhone({ ...t, kind: "event" });
        if (sent.phone) { rt.state.timers.push({ ...t, phone: true }); how = " Your phone will nudge you 10 minutes before."; }
      }
      rt.save(); changed();
      const why = rt.google ? " Google Calendar isn't connected, so it's saved in J.A.S.S.I only. Connect it in Settings, under Apps." : "";
      return { say: `Added "${title}" for ${whenSay(a.when)}.${why}${how}`, ...ev, when_text: hhmm(ev.when), ics: `/api/ics/${ev.id}`, google: false };
    },
  },
  {
    name: "update_event", kind: "self", app: "calendar",
    description: "Move or rename a calendar event. Say which one with 'event' (words from its title) and, if there may be several, 'on' (epoch ms of the day or time it is on now). Give the new 'when' (epoch ms), 'title' or 'duration_min'.",
    inputSchema: S({ event: str("which event: words from its title"), on: num("when it is now, epoch ms (optional)"), when: num("new start, epoch ms"), title: str("new title"), duration_min: num("new length in minutes"), keepDate: { type: "boolean", description: "only the time of day in 'when' changes" }, keepTime: { type: "boolean", description: "only the date in 'when' changes" }, id: str("event id, if known") }),
    title: a => a.found ? `Move "${cut(a.found.title, 60)}"` : `Change ${cut(a.event, 60) || "an event"}`,
    prep(a) { delete a.found; },
    check: a => need(a.when || a.title || a.duration_min, "What should I change: the time or the name?"),
    async resolve(a) { a.found = await findEvent(a); },
    async run(a) {
      const e = a.found, length = Number(a.duration_min) > 0 ? Number(a.duration_min) * 60e3 : (e.end > e.when ? e.end - e.when : 30 * 60e3);
      const start = movedTo(e.when, a) || e.when, title = cut(a.title, 200) || e.title;
      const moved = a.when || a.duration_min;
      if (e.google) {
        const saved = await gcal().updateEvent(e.id, { ...(a.title ? { title } : {}), ...(moved ? { when: start, end: start + length } : {}) });
        changed();
        return { say: `Done. "${saved.title}" is now ${whenSay(saved.when)} in your Google Calendar.`, id: saved.id, open: saved.link, google: true, verified: true };
      }
      const ev = rt.state.events.find(x => x.id === e.id);
      Object.assign(ev, { title, when: start, end: start + length });
      for (const t of rt.state.timers.filter(t => t.event === ev.id)) { t.fireAt = start - 10 * 60e3; t.label = `${title} at ${hhmm(start)}`; await onPhone({ ...t, kind: "event" }); }
      rt.save(); changed();
      return { say: `Done. "${title}" is now ${whenSay(start)}.`, id: ev.id };
    },
  },
  {
    name: "delete_event", kind: "commit", app: "calendar",
    description: "Delete (cancel) a calendar event. Say which one with 'event' (words from its title) and, if needed, 'on' (epoch ms of its day or time). The user is asked first.",
    inputSchema: S({ event: str("which event: words from its title"), on: num("when it is, epoch ms (optional)"), id: str("event id, if known") }),
    title: a => a.found ? `Delete "${cut(a.found.title, 60)}"` : "Delete an event",
    detail: a => `${a.found.title}\n${whenSay(a.found.when)}${a.found.google ? " · Google Calendar" : ""}${a.found.guests ? ` · ${a.found.guests} guest${a.found.guests > 1 ? "s" : ""}` : ""}`,
    prep(a) { delete a.found; },
    async resolve(a) { a.found = await findEvent(a); },
    async run(a) {
      const e = a.found;
      if (e.google) await gcal().deleteEvent(e.id);
      else {
        rt.state.events = rt.state.events.filter(x => x.id !== e.id);
        for (const t of rt.state.timers.filter(t => t.event === e.id)) await offPhone(t.id);
        rt.state.timers = rt.state.timers.filter(t => t.event !== e.id);
        rt.save();
      }
      changed();
      return { say: `Deleted "${e.title}" (${whenSay(e.when)})${e.google ? " from your Google Calendar" : ""}.`, deleted: e.id, google: !!e.google, verified: true };
    },
  },
  {
    name: "list_events", kind: "read", app: "calendar",
    description: "The user's schedule: calendar events, reminders and alarms coming up. 'days' looks further ahead (default 2).",
    inputSchema: S({ days: num("how many days ahead") }),
    title: () => "Check your schedule",
    async run(a) {
      const { items, google } = await schedule({ days: Math.max(1, Math.min(60, Number(a.days) || 2)) });
      const up = items.filter(x => (x.end || x.when) > Date.now());
      const line = x => `${x.kind === "event" ? "" : x.kind + ": "}${x.title}, ${whenSay(x.when)}`;
      const say = up.length ? `Coming up: ${up.slice(0, 4).map(line).join(". ")}.${up.length > 4 ? ` And ${up.length - 4} more.` : ""}` : "Nothing coming up on your schedule.";
      return { say: say + (google.error ? " " + google.error : ""), events: up.map(x => ({ ...x, when_text: hhmm(x.when) })), google: google.connected && !google.error };
    },
  },
  {
    name: "remind_me", kind: "self", app: "clock",
    description: "A reminder notification at a time (epoch ms), for 'remind me to…' or 'don't let me forget…'. On the Android app it fires even when J.A.S.S.I is closed. 'repeat' makes it recur. For calendar things use add_event; for waking up use set_alarm. 'the ETA' uses the last order's arrival time.",
    inputSchema: S({ text: str("what to remind about"), when: num("when, epoch ms"), repeat: str("daily | weekly | monthly | weekdays (optional)") }, ["text"]),
    title: a => `Reminder: ${cut(a.text, 60)}`,
    prep(a) { if (!a.when && DEP.test(a.text || "") && lastEta()) a.when = lastEta(); a.when = Number(a.when) || 0; if (!REPEATS.includes(a.repeat)) delete a.repeat; if (a.repeat && a.when && a.when < Date.now()) a.when = nextTime(a.when, a.repeat); },
    check(a) {
      need(String(a.text || "").trim(), "Remind you about what?");
      need(a.when, "When should I remind you? Say a time, like 'at 6 pm'.");
      need(a.when > Date.now() - 60e3, "That time has already passed. Say a time in the future.");
    },
    async run(a) {
      const t = { id: uid("rm"), kind: "reminder", label: cut(a.text, 200), fireAt: a.when, ...(a.repeat ? { repeat: a.repeat } : {}) };
      const sent = await onPhone(t);
      const saved = { ...t, phone: sent.phone };
      rt.state.timers.push({ ...saved, to: hereScope() }); rt.save(); rt.bus.emit("timer", saved); changed();
      return { say: `I'll remind you ${whenSay(t.fireAt)}${a.repeat ? `, ${a.repeat}` : ""}: ${t.label}. ${sent.how}`, ...saved };
    },
  },
  {
    name: "update_reminder", kind: "self", app: "clock",
    description: "Change a reminder: say which with 'reminder' (words from it), then the new 'when' (epoch ms) or 'text'.",
    inputSchema: S({ reminder: str("which reminder"), when: num("new time, epoch ms"), text: str("new words"), id: str("reminder id, if known") }),
    title: a => `Change reminder ${cut(a.reminder, 50)}`,
    prep(a) { delete a.found; },
    check: a => need(a.when || a.text, "What should I change: the time or the words?"),
    resolve(a) { a.found = pick(rt.state.timers.filter(t => t.kind === "reminder" && !t.done && !t.event), { id: a.id, query: a.reminder }, "reminder", t => t.label, t => t.fireAt); },
    async run(a) {
      const t = rt.state.timers.find(x => x.id === a.found.id);
      if (a.when) { const to = movedTo(t.fireAt, a); need(to > Date.now() - 60e3, "That time has already passed."); t.fireAt = to; t.done = false; }
      if (a.text) t.label = cut(a.text, 200);
      const sent = await onPhone(t);
      t.phone = sent.phone; rt.save(); changed();
      return { say: `Done. I'll remind you ${whenSay(t.fireAt)}: ${t.label}. ${sent.how}`, id: t.id, fireAt: t.fireAt, label: t.label };
    },
  },
  {
    name: "delete_reminder", kind: "self", app: "clock",
    description: "Delete a reminder or a timer: say which with 'reminder' (words from it).",
    inputSchema: S({ reminder: str("which reminder"), on: num("when it is, epoch ms (optional)"), id: str("reminder id, if known") }),
    title: a => `Delete reminder ${cut(a.reminder, 50)}`,
    prep(a) { delete a.found; },
    resolve(a) { a.found = pick(rt.state.timers.filter(t => t.kind !== "alarm" && !t.done && !t.event), { id: a.id, query: a.reminder, on: a.on }, "reminder", t => t.label, t => t.fireAt); },
    async run(a) {
      const t = a.found;
      rt.state.timers = rt.state.timers.filter(x => x.id !== t.id);
      await offPhone(t.id); rt.save(); changed();
      return { say: `Deleted the reminder "${t.label}" (${whenSay(t.fireAt)}).`, deleted: t.id };
    },
  },
  {
    name: "set_alarm", kind: "self", app: "clock",
    description: "Set a REAL alarm in the Android phone's Clock app (for waking up or 'set an alarm'). Give 'time' as 24-hour \"HH:MM\" (or 'at' epoch ms). 'days' makes it repeat: 'daily', 'weekdays', 'weekends' or day names. The Clock app can only set a one-time alarm within the next 24 hours; for a later date use remind_me.",
    inputSchema: S({ time: str("HH:MM, 24-hour"), at: num("or epoch ms"), days: str("repeat: daily | weekdays | weekends | monday,friday…"), label: str("name") }),
    title: a => { const t = clockTime(a); return t ? `Alarm at ${hmSay(...t)}` : "Alarm"; },
    prep(a) { if (Array.isArray(a.days)) a.days = a.days.join(","); },
    check(a) {
      need(clockTime(a), "What time should the alarm be? Say something like '7:30 am'.");
      need(!(Number(a.at) - Date.now() > DAY + 60e3) || alarmDays(a.days).length, "The Clock app can only set an alarm for the next 24 hours. Say \"remind me\" with that date instead.");
    },
    async run(a) {
      const [hour, minute] = clockTime(a), days = alarmDays(a.days);
      if (canShell("clock")) return createAlarm({ hour, minute, days, label: cut(a.label, 60) });
      need(herePlatform() !== "android", noClock());
      // No Clock app to reach from here: say plainly that this rings in J.A.S.S.I only.
      const t = { id: uid("tm"), kind: "timer", label: cut(a.label, 60) || "Alarm", fireAt: nextAt(hour, minute), ...(days.length === 7 ? { repeat: "daily" } : {}) };
      rt.state.timers.push({ ...t, to: hereScope() }); rt.save(); rt.bus.emit("timer", t); changed();
      return { say: `This isn't a Clock alarm: J.A.S.S.I will ring here ${whenSay(t.fireAt)}, only while it's open. For a real alarm, ask me on your Android phone.`, ...t, clock: false };
    },
  },
  {
    name: "edit_alarm", kind: "self", app: "clock",
    description: "Change an alarm's time in the phone's Clock app: 'time' is the current one (HH:MM), 'new_time' the new one. The old alarm is turned off and a new one set.",
    inputSchema: S({ time: str("current HH:MM"), new_time: str("new HH:MM"), new_at: num("or new epoch ms"), label: str("which alarm, or its new name"), days: str("new repeat days"), id: str("alarm id, if known") }),
    title: a => { const t = clockTime(a, "new_time", "new_at"); return t ? `Move alarm to ${hmSay(...t)}` : "Change alarm"; },
    check: a => need(clockTime(a, "new_time", "new_at"), "What time should I change it to?"),
    async run(a) {
      const old = alarmFor(a);
      need(old, "Which alarm should I change? Say its time, like 'change my 7 am alarm to 8'.");
      const [hour, minute] = clockTime(a, "new_time", "new_at");
      const gone = await dismissAlarm(old);
      const made = await createAlarm({ hour, minute, days: a.days !== undefined ? alarmDays(a.days) : old.days || [], label: old.label && old.label !== "Alarm" ? old.label : "" });
      const was = hmSay(old.hour, old.minute);
      return { ...made, say: `${made.say} ${gone.verified ? `I turned off the ${was} one.` : `Please check the ${was} alarm is off in the Clock app: your phone didn't confirm it.`}`, oldVerified: !!gone.verified };
    },
  },
  {
    name: "cancel_alarm", kind: "self", app: "clock",
    description: "Turn off an alarm in the phone's Clock app, by its 'time' (HH:MM) or 'label'. A repeating alarm only skips its next ring.",
    inputSchema: S({ time: str("HH:MM"), at: num("or epoch ms"), label: str("name"), ringing: { type: "boolean", description: "stop the alarm that is ringing now" }, id: str("alarm id, if known") }),
    title: a => { const t = clockTime(a); return t ? `Cancel the ${hmSay(...t)} alarm` : "Cancel alarm"; },
    async run(a) {
      if (a.ringing && !clockTime(a)) {
        await clock({ action: "dismiss", ringing: true });
        return { say: "I told your Clock app to stop the alarm." };
      }
      const old = alarmFor(a);
      if (!old) {
        const here = rt.state.timers.find(t => !t.clock && !t.done && (a.id ? t.id === a.id : /alarm/i.test(t.label)) && ringsHere(t));
        if (here && !canShell("clock")) { rt.state.timers = rt.state.timers.filter(t => t !== here); await offPhone(here.id); rt.save(); changed(); return { say: "Cancelled it.", deleted: here.id }; }
        need(false, "Which alarm? Say its time, like 'cancel my 7 am alarm'.");
      }
      const r = await dismissAlarm(old);
      const what = `the ${hmSay(old.hour, old.minute)} alarm`;
      return { say: r.verified ? `Turned off ${what} in your Clock app.${old.days?.length ? " It repeats, so only the next ring is skipped." : ""}` : `I asked your Clock app to turn off ${what}, but your phone didn't confirm it. Please check the list.`, verified: !!r.verified };
    },
  },
  {
    name: "snooze_alarm", kind: "self", app: "clock",
    description: "Snooze the alarm that is ringing right now on the Android phone, for 'minutes' (default 10).",
    inputSchema: S({ minutes: num("snooze length") }),
    title: a => `Snooze ${a.minutes || 10} minutes`,
    prep(a) { a.minutes = Math.max(1, Math.min(60, Math.round(Number(a.minutes) || 10))); },
    async run(a) {
      await clock({ action: "snooze", minutes: a.minutes });
      return { say: `I told your Clock app to snooze for ${a.minutes} minutes. This works only while an alarm is ringing.`, minutes: a.minutes };
    },
  },
  {
    name: "show_alarms", kind: "link", app: "clock",
    description: "Open the alarm list in the phone's Clock app.",
    inputSchema: S({}),
    title: () => "Show alarms",
    async run() {
      if (!canShell("clock")) {
        const mine = alarms();
        return { say: mine.length ? `Alarms I set: ${mine.map(t => `${hmSay(t.hour, t.minute)}${daysSay(t.days || [])}`).join(", ")}. Open the Clock app on your phone for the full list.` : noClock() };
      }
      const r = await clock({ action: "show" });
      return { say: r.next ? `Here are your alarms. The next one is ${whenSay(r.next)}.` : "Here are your alarms." };
    },
  },
  {
    name: "set_timer", kind: "self", app: "clock",
    description: "Start a timer for 'seconds'. On the Android app it is a real timer in the phone's Clock app; elsewhere it rings in J.A.S.S.I. For an alarm at a clock time use set_alarm.",
    inputSchema: S({ seconds: num("length"), label: str("what it's for") }, ["seconds"]),
    title: a => a.at ? `Alarm at ${hhmm(a.at)}` : `Timer for ${fmtDur(a.seconds)}`,
    check: a => need(a.seconds > 0 || a.at > Date.now(), "For how long?"),
    async run(a, ctx) {
      if (a.at) return byName.set_alarm.run({ at: a.at, label: a.label === "Alarm" ? "" : a.label }, ctx);   // older callers set alarms this way
      const label = cut(a.label, 60) || "Timer", seconds = Math.round(a.seconds);
      if (canShell("clock") && seconds <= 86400) {
        const r = await clock({ action: "timer", seconds, label });
        const t = { id: uid("tm"), kind: "timer", clock: true, label, fireAt: Date.now() + seconds * 1000 };
        rt.state.timers.push({ ...t, to: hereScope() }); rt.save(); changed();
        return { say: r.verified === false ? `I asked your Clock app for a ${fmtDur(seconds)} timer. Please check it started.` : `${fmtDur(seconds)} timer started in your Clock app.`, ...t };
      }
      const t = { id: uid("tm"), kind: "timer", label, fireAt: Date.now() + seconds * 1000 };
      const sent = canShell("reminders") ? await onPhone(t) : { phone: false };
      rt.state.timers.push({ ...t, phone: sent.phone, to: hereScope() }); rt.save(); rt.bus.emit("timer", { ...t, phone: sent.phone }); changed();
      return { say: `Timer set for ${fmtDur(seconds)}.`, ...t };
    },
  },
];
export const fmtDur = s => s >= 3600 ? `${Math.round(s / 360) / 10} hour` : s >= 60 ? `${Math.round(s / 6) / 10} minute` : `${s} second`;
const byName = {};
export const scheduleByName = () => byName;
for (const t of scheduleTools()) byName[t.name] = t;
