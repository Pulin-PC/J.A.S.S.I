// Calendar, reminders, alarms, email review, replies, navigation, research: only what really happened is reported.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { rt, freshState, makeBus, makeApprovals } from "../server/runtime.js";
import { makeDeviceHub, pairDevice, withDevice } from "../server/device.js";
import { call, stepToCall } from "../server/tools.js";
import { schedule, timersHere, markDone, tidy } from "../server/schedule.js";
import { shellResult } from "../server/shell.js";
import { makeGoogle } from "../server/google.js";
import { matchReplies, isReply } from "../server/replies.js";
import { api, snapshot } from "../server/api.js";

const demo = JSON.parse(fs.readFileSync(new URL("../data/demo.json", import.meta.url), "utf8"));
const PAGE = "pg_aaaaaaaaaaaaaaaa", H = 3600e3;
rt.quiet = true;
function fresh() {
  const bus = makeBus();
  Object.assign(rt, { demo, state: freshState(), bus, approvals: makeApprovals(bus), deviceHub: makeDeviceHub(), google: null, brainCtx: null, nativeWaiting: new Map(), fetchPage: null,
    me: { name: "Pulin" }, save() {}, diary() {}, spentToday: () => 0, addSpent() {}, registerDevice: null, unregisterDevice: null });
  for (const k of ["calendar", "gmail", "maps", "youtube"]) rt.state.settings.apps[k] = true;
}
// A J.A.S.S.I page inside the Android app: it answers what the server asks its app to do, and answers approvals.
async function androidPage({ native = () => ({ ok: true }), yes = true, edits } = {}) {
  const { deviceId } = await pairDevice({ platform: "android" });
  const asked = [], approvals = [];
  const off = rt.bus.add({ page: PAGE, device: deviceId, send(msg) {
    const type = msg.slice(7, msg.indexOf("\n")), data = JSON.parse(msg.split("data: ")[1]);
    if (type === "native") { asked.push(data); queueMicrotask(() => shellResult(data.id, native(data.method, data.args), PAGE)); }
    if (type === "approval") { approvals.push(structuredClone(data)); queueMicrotask(() => rt.approvals.answer(data.id, yes, undefined, undefined, edits)); }
  } });
  const run = fn => withDevice(deviceId, fn, "android", PAGE, "openApp,navigate,clock,reminders,messages");
  return { deviceId, asked, approvals, off, run, call: (n, a = {}) => run(() => call(n, a, { origin: "you" })) };
}

// A pretend Google Calendar + Gmail, behind the real server/google.js.
function pretendGoogle() {
  const events = new Map(), mails = [];
  let n = 0, broken = "";
  const res = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });
  const google = makeGoogle({ has: () => true, canWrite: () => true, email: () => "me@gmail.com", token: async () => { if (broken === "token") throw new Error("invalid_grant"); return "t"; },
    fetcher: async (url, o) => {
      const u = new URL(url), method = o.method || "GET", body = o.body ? JSON.parse(o.body) : null;
      if (u.pathname.includes("/calendar/")) {
        const id = decodeURIComponent(u.pathname.split("/events/")[1] || "");
        if (method === "POST") { const e = { id: "g" + ++n, status: "confirmed", ...body }; events.set(e.id, e); return res(e); }
        if (!id) return res({ items: [...events.values()].filter(e => !u.searchParams.get("q") || e.summary.includes(u.searchParams.get("q"))) });
        const e = events.get(id);
        if (!e) return res({ error: { message: "Not Found" } }, 404);
        if (method === "PATCH") Object.assign(e, body);
        if (method === "DELETE") { events.delete(id); return res({}, 204); }
        return res(e);
      }
      if (u.pathname.endsWith("/messages/send")) { mails.push(Buffer.from(body.raw, "base64url").toString()); return res({ id: "m" + mails.length, threadId: "th1" }); }
      if (u.pathname.includes("/threads/")) return res({ messages: [{ labelIds: ["SENT"], internalDate: String(Date.now()), payload: { headers: [{ name: "From", value: "me@gmail.com" }] } },
        { labelIds: ["INBOX"], internalDate: String(Date.now() + 5000), snippet: "Yes, see you at 5", payload: { headers: [{ name: "From", value: "Aditi Sinha <aditi@work.in>" }] } }] });
      if (/\/messages\/m\d+$/.test(u.pathname)) return res({ labelIds: ["SENT"] });
      if (u.pathname.endsWith("/messages")) return res({ messages: [{ id: "x1" }] });
      if (u.pathname.endsWith("/messages/x1")) return res({ payload: { headers: [{ name: "From", value: "Aditi Sinha <aditi@work.in>" }, { name: "To", value: "me@gmail.com" }] } });
      return res({ error: { message: "unexpected " + u.pathname } }, 500);
    } });
  return { google, events, mails, breakToken: () => { broken = "token"; } };
}

test("Google Calendar: created, moved and deleted for real, read back each time; delete asks first", async () => {
  fresh();
  const g = pretendGoogle(); rt.google = g.google;
  const p = await androidPage();
  const when = Date.now() + 26 * H;
  const made = await p.call("add_event", { title: "Dentist appointment", when, duration_min: 45 });
  assert.equal(made.ok, true, made.say); assert.equal(made.verified, true); assert.match(made.say, /Google Calendar/);
  assert.equal(g.events.size, 1);
  const moved = await p.call("update_event", { event: "dentist", when: when + H });
  assert.equal(moved.ok, true, moved.say); assert.equal(Date.parse([...g.events.values()][0].start.dateTime), when + H);
  assert.ok((await p.run(() => schedule())).items.some(x => x.title === "Dentist appointment" && x.source === "Google Calendar"));
  const gone = await p.call("delete_event", { event: "dentist appointment" });
  assert.equal(gone.ok, true, gone.say); assert.equal(g.events.size, 0);
  assert.equal(p.approvals.length, 1); assert.match(p.approvals[0].detail, /Dentist appointment/);
  assert.match((await p.call("delete_event", { event: "yoga" })).say, /couldn't find/);
  g.breakToken();
  const fail = await p.call("add_event", { title: "Lunch", when });
  assert.equal(fail.ok, false); assert.match(fail.say, /Reconnect it in Settings/);
  p.off();
});

test("a delete you say no to changes nothing; two different matches ask which", async () => {
  fresh();
  const p = await androidPage({ yes: false });
  await p.call("add_event", { title: "Call with Riya", when: Date.now() + 5 * H });
  await p.call("add_event", { title: "Call with Rahul", when: Date.now() + 6 * H });
  assert.match((await p.call("delete_event", { event: "call" })).say, /Which one/);
  const r = await p.call("delete_event", { event: "call with riya" });
  assert.equal(r.declined, true); assert.equal(rt.state.events.length, 2);
  p.off();
});

test("reminders are scheduled on the phone and say so only when the phone confirms", async () => {
  fresh();
  let ok = true;
  const p = await androidPage({ native: () => (ok ? { ok: true, exact: true, notifications: true } : { ok: false, error: "permission" }) });
  const r = await p.call("remind_me", { text: "call Mom", when: Date.now() + H });
  assert.match(r.say, /even if J\.A\.S\.S\.I is closed/); assert.equal(r.phone, true);
  assert.equal(p.asked[0].method, "reminders"); assert.equal(p.asked[0].args.set[0].body, "call Mom");
  ok = false;
  const bad = await p.call("remind_me", { text: "water", when: Date.now() + H });
  assert.equal(bad.phone, false); assert.match(bad.say, /Notifications are off/);
  ok = true;
  const moved = await p.call("update_reminder", { reminder: "mom", when: Date.now() + 2 * H });
  assert.equal(moved.ok, true, moved.say);
  const del = await p.call("delete_reminder", { reminder: "mom" });
  assert.equal(del.ok, true, del.say); assert.deepEqual(p.asked.at(-1).args.remove, [r.itemId]); assert.ok(rt.state.cancelled.includes(r.itemId));
  p.off();
});

test("a plain browser reminder rings here, survives a reload, and a repeating one moves on", async () => {
  fresh();
  const web = (fn, page) => withDevice("", fn, "macos", page);
  const r = await web(() => call("remind_me", { text: "stretch", when: Date.now() + H, repeat: "daily" }, { origin: "you" }), PAGE);
  assert.match(r.say, /rings here while J\.A\.S\.S\.I is open/);
  assert.equal(web(() => timersHere(), "pg_bbbbbbbbbbbbbbbb").length, 1);
  const first = rt.state.timers[0].fireAt;
  assert.equal(web(() => markDone(r.itemId), PAGE), true); assert.equal(rt.state.timers[0].fireAt, first + 24 * H);
  tidy(first + 100 * H); assert.ok(rt.state.timers[0].fireAt > first + 99 * H);
});

test("alarms go to the Clock app, never faked: verified, edited, cancelled", async () => {
  fresh();
  const p = await androidPage({ native: (m, a) => ({ ok: true, verified: a.action !== "snooze" }) });
  const [tool, args] = stepToCall({ kind: "alarm", args: { time: "07:30", days: "weekdays" } });
  const r = await p.call(tool, args);
  assert.equal(r.ok, true, r.say); assert.match(r.say, /Alarm set in your Clock app for 7:30 am on weekdays/);
  assert.deepEqual(p.asked[0].args, { action: "set", hour: 7, minute: 30, label: "", days: [2, 3, 4, 5, 6] });
  assert.equal(rt.state.events.length, 0); assert.equal(rt.state.timers[0].clock, true); assert.equal(timersHere.length >= 0, true);
  assert.equal(p.run(() => timersHere()).length, 0);   // the Clock rings it, not J.A.S.S.I
  const e = await p.call("edit_alarm", { time: "07:30", new_time: "08:00" });
  assert.equal(e.ok, true, e.say); assert.deepEqual(p.asked.slice(1).map(x => x.args.action), ["dismiss", "set"]);
  const c = await p.call("cancel_alarm", { time: "8:00 am" });
  assert.match(c.say, /Turned off the 8:00 am alarm/); assert.equal(rt.state.timers.length, 0);
  assert.equal((await p.call("snooze_alarm", { minutes: 5 })).ok, true);
  p.off();
  const q = await androidPage({ native: () => ({ ok: true, verified: false }) });
  assert.match((await q.call("set_alarm", { time: "06:00" })).say, /didn't confirm/);
  q.off();
});

test("no Clock app to reach: an older phone app is told to update; a computer says it isn't a Clock alarm", async () => {
  fresh();
  const old = await withDevice("", () => call("set_alarm", { time: "07:00" }, { origin: "you" }), "android", PAGE);
  assert.equal(old.ok, false); assert.match(old.say, /Update J\.A\.S\.S\.I/); assert.equal(rt.state.timers.length, 0);
  const mac = await withDevice("", () => call("set_alarm", { time: "07:00" }, { origin: "you" }), "macos", PAGE);
  assert.match(mac.say, /isn't a Clock alarm/);
});

test("navigation starts Google Maps itself; no extra Start step", async () => {
  fresh();
  const p = await androidPage({ native: () => ({ ok: true, how: "maps", location: "on", permission: true }) });
  const r = await p.call("directions", { to: "Lal Bagh" });
  assert.equal(r.say, "Navigating to Lal Bagh in Google Maps."); assert.equal(r.open, undefined);
  assert.deepEqual(p.asked[0].args, { to: "Lal Bagh", mode: "driving" });
  p.off();
  const web = await call("directions", { to: "Mumbai airport", mode: "walking" }, { origin: "you" });
  assert.equal(web.go, true); assert.equal(web.open, "https://www.google.com/maps/dir/?api=1&destination=Mumbai%20airport&travelmode=walking&dir_action=navigate");
});

test("a shopping app opens through the phone's own app, and says when it isn't installed", async () => {
  fresh();
  let installed = true;
  const p = await androidPage({ native: () => (installed ? { ok: true, how: "app", id: "com.ril.ajio", name: "AJIO" } : { ok: false, error: "not_installed" }) });
  const r = await p.call("open_app", { app: "ajio" });
  assert.equal(r.say, "Opening AJIO."); assert.equal(r.open, undefined); assert.deepEqual(p.asked[0].args.packages, ["com.ril.ajio"]);
  installed = false;
  const n = await p.call("open_app", { app: "ajio" });
  assert.match(n.say, /isn't installed/); assert.equal(n.open, "https://www.ajio.com");
  p.off();
});

test("email: real address from Gmail, formatted, edited on the card, confirmed sent, then the real reply", async () => {
  fresh();
  const g = pretendGoogle(); rt.google = g.google;
  const p = await androidPage({ edits: { subject: "Catch up at five", to: "aditi@work.in" } });
  const r = await p.call("send_email", { to: "Aditi", text: "can we meet at 5 today" });
  assert.equal(r.sent, true, r.say); assert.match(r.say, /Gmail Sent/);
  assert.equal(p.approvals[0].edit.to, "aditi@work.in");
  assert.equal(p.approvals[0].edit.text, "Hi Aditi,\n\nCan we meet at 5 today?\n\nBest regards,\nPulin");
  assert.match(g.mails[0], /^To: aditi@work\.in\r\nSubject: =\?UTF-8\?B\?Q2F0Y2ggdXAgYXQgZml2ZQ==\?=/);
  const c = await p.call("check_replies", { to: "Aditi" });
  assert.match(c.say, /replied by email .*Yes, see you at 5/);
  p.off();
  const bad = await androidPage({ edits: { to: "not an address" } });
  const x = await bad.call("send_email", { to: "aditi@work.in", text: "hi" });
  assert.equal(x.ok, false); assert.match(x.say, /nothing was sent/i); assert.equal(g.mails.length, 1);
  bad.off();
});

test("replies: only a newer message from that very chat counts, never your own words", async () => {
  const sent = { via: "whatsapp", to: "Aditi Sinha", text: "Good night", at: 1000000 };
  const n = o => ({ app: "WhatsApp", from: "Aditi Sinha", text: "night!", at: 1010000, ...o });
  assert.equal(isReply(sent, n()), true);
  assert.equal(isReply(sent, n({ from: "Aditi Sinha (2 messages)" })), true);
  for (const no of [n({ at: 900000 }), n({ from: "Aditi" }), n({ from: "Aditi Sharma" }), n({ app: "Instagram" }), n({ text: "Good night" }), n({ mine: true }), n({ text: "2 new messages" })]) assert.equal(isReply(sent, no), false, JSON.stringify(no));
  fresh();
  const p = await androidPage({ native: m => (m === "messages" ? { ok: true, items: [] } : { ok: true }) });
  assert.match((await p.call("check_replies", {})).say, /haven't sent any/);
  rt.state.sent.push({ ...sent, id: "s1", at: Date.now() - 60e3, device: p.deviceId, platform: "android", replies: [] });
  assert.match((await p.call("check_replies", {})).say, /No reply from Aditi Sinha/);
  assert.equal(p.run(() => matchReplies([n({ at: Date.now() })])).length, 1);
  assert.match((await p.call("check_replies", {})).say, /Aditi Sinha replied by WhatsApp.*night!/);
  const other = await withDevice("", () => call("check_replies", {}, { origin: "you" }), "macos", "pg_cccccccccccccccc");
  assert.match(other.say, /replied/);
  p.off();
});

test("research report: needs real pages from two sites, ratings tied to them", async () => {
  fresh();
  rt.fetchPage = async url => ({ ok: !url.includes("gone"), status: url.includes("gone") ? 404 : 200 });
  const base = { product: "Boat Airdopes", verdict: "consider", summary: "Good value, weak mic.", positives: ["battery"], complaints: ["mic"] };
  assert.equal((await call("show_report", { ...base, sources: [{ title: "A", url: "https://www.amazon.in/p" }] }, { origin: "brain" })).ok, false);
  assert.match((await call("show_report", { ...base, sources: [{ title: "A", url: "https://www.amazon.in/p" }, { title: "B", url: "https://reviews.site.com/gone" }] }, { origin: "brain" })).say, /sources opened/);
  const r = await call("show_report", { ...base, sources: [{ title: "A", url: "https://www.amazon.in/p" }, { title: "B", url: "https://www.gsmarena.com/r" }],
    ratings: [{ source: "Amazon", rating: 4.1, count: 100, url: "https://www.amazon.in/p" }, { source: "Made up", rating: 5, url: "https://nowhere.org/x" }] }, { origin: "brain" });
  assert.equal(r.ok, true, r.say); assert.equal(r.report.ratings.length, 1); assert.equal(r.report.sources.length, 2);
  assert.equal((await call("show_report", { ...base, sources: [{ url: "http://localhost/a" }, { url: "http://192.168.1.1/b" }] }, { origin: "brain" })).ok, false);
});

test("the schedule API lists it all and marks reminders shown", async () => {
  fresh();
  await call("remind_me", { text: "pay rent", when: Date.now() + H }, { origin: "you" });
  const s = JSON.parse((await api("GET", "/api/schedule", "", {}, new URLSearchParams())).body);
  assert.equal(s.items[0].title, "pay rent"); assert.equal(s.google.connected, false);
  const done = JSON.parse((await api("POST", "/api/schedule/done", JSON.stringify({ id: s.items[0].id }), {})).body);
  assert.equal(done.ok, true); assert.equal((await snapshot()).timers.length, 0);
});

test("plain words choose the right thing: alarm, reminder, calendar, navigation, research", async () => {
  const { Parser, parseWhen } = await import("../public/reflex.js");
  const p = new Parser([{ name: "Rahul", aliases: [] }], []);
  const one = t => { const s = p.parse(t); assert.equal(s.length, 1, t + " → " + s.map(x => x.kind)); return [s[0].kind, s[0].args]; };
  const kind = (t, k, args = {}) => { const [kk, a] = one(t); assert.equal(kk, k, t); for (const [key, v] of Object.entries(args)) assert.deepEqual(a[key], v, `${t}: ${key}`); return a; };
  kind("set an alarm for 7 am", "alarm", { time: "07:00" });
  kind("wake me up at 6:30", "alarm", { time: "06:30" });
  kind("set an alarm for 6 every weekday", "alarm", { time: "06:00", days: "weekdays" });
  kind("set an alarm for 8 pm called medicine", "alarm", { time: "20:00", label: "medicine" });
  kind("change my 7 am alarm to 8 am", "alarm_edit", { time: "07:00", to: "08:00" });
  kind("cancel my 6:30 alarm", "alarm_cancel", { time: "06:30" });
  kind("stop the alarm", "alarm_cancel", { ringing: true });
  kind("snooze for 5 minutes", "alarm_snooze", { minutes: 5 });
  kind("remind me to call Mom at 6 pm", "reminder", { text: "call Mom" });
  kind("set a reminder for 5pm to call Riya", "reminder", { text: "call Riya" });
  kind("remind me to drink water every day at 11", "reminder", { text: "drink water", repeat: "daily" });
  kind("move my rent reminder to 7 pm", "reminder_move", { reminder: "rent", keepDate: true });
  kind("delete my reminder to buy milk", "reminder_delete", { reminder: "buy milk" });
  kind("schedule a meeting with Rahul tomorrow at 3 pm for 45 minutes", "event", { title: "Meeting with Rahul", duration: 45 });
  kind("book a meeting from 3 to 4 pm on Monday", "event", { duration: 60 });
  kind("add dentist appointment to my calendar on Friday at 5pm", "event", { title: "Dentist appointment" });
  kind("move my dentist appointment to 6 pm", "event_move", { event: "dentist appointment", keepDate: true });
  kind("cancel my meeting with Rahul tomorrow", "event_delete", { event: "meeting with Rahul" });
  kind("what's on my calendar tomorrow", "calendar_list", { days: 2 });
  kind("did Riya reply?", "replies", { to: "Riya" });
  kind("start navigation to Lal Bagh", "directions", { to: "Lal Bagh" });
  kind("Direct me the way to lal bagh using google maps", "directions", { to: "lal bagh" });
  kind("open google maps and navigate to Indiranagar", "directions", { to: "Indiranagar" });
  kind("walking directions to the metro station", "directions", { mode: "walking" });
  kind("is the Boat Airdopes 141 worth buying", "research", { product: "Boat Airdopes 141" });
  kind("send an email to riya at gmail dot com subject Lunch saying are you free", "email", { to: "riya at gmail dot com", subject: "Lunch", text: "are you free" });
  assert.equal(p.parse("email Rahul about the deck")[0].kind, "unknown");   // the brain writes it properly
  const now = new Date(2026, 10, 30, 10, 0);   // Monday 30 Nov
  const at = t => new Date(parseWhen(t, now).when).toString().slice(0, 21);
  assert.equal(at("on Friday at 5pm"), "Fri Dec 04 2026 17:00");
  assert.equal(at("on 5th December at 1 pm"), "Sat Dec 05 2026 13:00");
  assert.equal(at("January 3 at 9:30 am"), "Sun Jan 03 2027 09:30");
  assert.equal(at("tomorrow evening"), "Tue Dec 01 2026 18:00");
  assert.equal(at("in 3 days at noon"), "Thu Dec 03 2026 12:00");
  assert.equal(at("at 9"), "Mon Nov 30 2026 21:00");
});
