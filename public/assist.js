// The assistant's day-to-day: the Schedule tab, reminders ringing (and handed to the phone so they fire with
// J.A.S.S.I closed), replies to what you sent, research reports, and the things only the native app can do.
import { native, onNative } from "./native.js";
const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const time = ts => new Date(ts).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true });
const dayName = ts => {
  const d = new Date(ts), t = new Date(), n = new Date(Date.now() + 86400e3);
  return d.toDateString() === t.toDateString() ? "Today" : d.toDateString() === n.toDateString() ? "Tomorrow" : d.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "short" });
};
const local = ts => { const d = new Date(ts); return new Date(d - d.getTimezoneOffset() * 60e3).toISOString().slice(0, 16); };   // for <input type=datetime-local>
const ICON = { event: "📅", reminder: "🔔", alarm: "⏰", timer: "⏱", routine: "🔁" };

let ctx = null;          // { getS, post, get, refresh, toast, speak, sfx, result }
let plan = null;         // the server's schedule: { items, google }
let timers = [];         // what this page rings
let editing = "";
const rung = new Set();

export function initAssist(c) {
  ctx = c;
  const form = $("#sch-add"), kind = form.elements.kind, title = form.elements.title, when = form.elements.when;
  const soon = () => { const d = new Date(Date.now() + 3600e3); d.setMinutes(0, 0, 0); return local(d.getTime() + 3600e3); };
  when.value = soon();
  const toggle = open => { form.hidden = !open; $("#sch-new").setAttribute("aria-expanded", open); $("#sch-new").textContent = open ? "Close" : "＋ Add"; };
  $("#sch-new").onclick = () => { toggle(form.hidden); if (!form.hidden) title.focus(); };
  kind.onchange = () => { title.placeholder = { reminder: "Remind me to…", event: "Event name", alarm: "Alarm name (optional)" }[kind.value]; };
  form.onsubmit = async e => {
    e.preventDefault();
    const at = new Date(when.value).getTime(), text = title.value.trim();
    if (!at) return ctx.toast("Pick a time", "Choose the date and time first.");
    if (!text && kind.value !== "alarm") return ctx.toast("What is it?", "Type a few words first.");
    if (!native && "Notification" in window && Notification.permission === "default") Notification.requestPermission().catch(() => {});
    const hm = when.value.slice(11, 16);
    const r = await run(kind.value === "event" ? "add_event" : kind.value === "alarm" ? "set_alarm" : "remind_me",
      kind.value === "event" ? { title: text, when: at } : kind.value === "alarm" ? { time: hm, at, label: text } : { text, when: at });
    if (r?.ok) { title.value = ""; when.value = soon(); toggle(false); }
  };
  $("#upcoming").onclick = async e => {
    const b = e.target.closest("button[data-act]");
    if (!b) return;
    const li = b.closest("li"), x = plan?.items.find(i => i.id === li.dataset.id);
    if (!x) return;
    if (b.dataset.act === "edit") { editing = x.id; return render(); }
    if (b.dataset.act === "cancel") { editing = ""; return render(); }
    if (b.dataset.act === "del") {
      b.disabled = true;
      return run(x.kind === "event" ? "delete_event" : x.kind === "alarm" ? "cancel_alarm" : "delete_reminder",
        x.kind === "alarm" ? { id: x.id } : x.kind === "event" ? { id: x.id, event: x.title } : { id: x.id, reminder: x.title });
    }
    if (b.dataset.act === "save") {
      const at = new Date(li.querySelector("input[type=datetime-local]").value).getTime(), name = li.querySelector("input[type=text]")?.value.trim();
      if (!at) return;
      editing = "";
      if (x.kind === "alarm") return run("edit_alarm", { id: x.id, new_time: local(at).slice(11, 16) });
      const changed = { ...(Math.abs(at - x.when) >= 60e3 ? { when: at } : {}), ...(name && name !== x.title ? (x.kind === "event" ? { title: name } : { text: name }) : {}) };
      if (!Object.keys(changed).length) return render();
      return run(x.kind === "event" ? "update_event" : "update_reminder", x.kind === "event" ? { id: x.id, event: x.title, ...changed } : { id: x.id, reminder: x.title, ...changed });
    }
  };
  $("#sent").onclick = async e => {
    if (!e.target.closest("button[data-check]")) return;
    ctx.result(await ctx.post("/api/tool", { name: "check_replies", args: {} }));
  };
  onNative("message", d => { phoneReplies([d]); });
  setInterval(() => { if (!$("#tab-schedule").hidden) load(); }, 5 * 60e3);
  setInterval(watchReplies, 60e3);
  setInterval(watchEmail, 2 * 60e3);
}
async function run(name, args) {
  const r = await ctx.post("/api/tool", { name, args }).catch(() => ({ ok: false, say: "I couldn't reach J.A.S.S.I. Check your internet." }));
  ctx.result(r);
  if (!r.ok && r.say) ctx.toast("Not done", r.say);
  load();
  return r;
}

// ---------------------------------------------------------------- the Schedule tab
export async function load() {
  const r = await ctx.get("/api/schedule").catch(() => null);
  if (r?.items) { plan = r; render(); }
}
export const events = () => (plan?.items || []).filter(x => x.kind === "event" && !x.allDay);
function render() {
  if (!plan) return;
  if (editing && $("#upcoming input:focus")) return;   // don't redraw under your fingers
  const now = Date.now(), items = plan.items.filter(x => (x.end || x.when) > now - 60e3 || x.kind === "routine");
  const today = items.filter(x => dayName(x.when) === "Today").length;
  $("#count-schedule").textContent = today || "";
  const g = plan.google;
  $("#sch-note").innerHTML = g.error ? `⚠ ${esc(g.error)}` : g.available && !g.connected ? `Google Calendar isn't connected: events are kept in J.A.S.S.I only. Connect it in Settings, under Apps.` : "";
  let day = "";
  $("#upcoming").innerHTML = items.length ? items.map(x => {
    const head = dayName(x.when) !== day ? `<li class="day">${esc(day = dayName(x.when))}</li>` : "";
    const meta = [x.allDay ? "All day" : time(x.when), x.repeat, x.source].filter(Boolean).join(" · ");
    const can = x.kind !== "routine" && !(x.kind === "timer" && x.source === "Phone Clock");
    if (editing === x.id) return head + `<li data-id="${esc(x.id)}" class="edit">${x.kind === "alarm" ? "" : `<input type="text" value="${esc(x.title)}" aria-label="Name" maxlength="200">`}
      <input type="datetime-local" value="${local(x.when)}" aria-label="When"><span class="btns"><button class="mini on" data-act="save">Save</button><button class="mini" data-act="cancel">Cancel</button></span></li>`;
    return head + `<li data-id="${esc(x.id)}"><span class="ic">${ICON[x.kind] || "•"}</span><span class="what"><b>${esc(x.title)}</b><small>${esc(meta)}</small></span>
      ${can ? `<span class="btns"><button data-act="edit" title="Change" aria-label="Change ${esc(x.title)}">✎</button><button data-act="del" title="Delete" aria-label="Delete ${esc(x.title)}">✕</button></span>` : ""}</li>`;
  }).join("") : `<li class="empty">Nothing coming up. Say "remind me…", "wake me at 7" or "schedule a meeting…".</li>`;
}
export function renderSent() {
  const list = ctx.getS()?.sent || [];
  const how = { whatsapp: "WhatsApp", instagram: "Instagram", sms: "SMS", email: "Email" };
  $("#sent-head").hidden = !list.length;
  $("#sent").innerHTML = list.slice(0, 8).map(s => {
    const reply = s.replies.at(-1);
    const state = s.bounced ? `<em class="bad">Bounced: it didn't arrive</em>` : reply ? `<em class="good">↩ ${esc(reply.text)} · ${esc(time(reply.at))}</em>`
      : !s.canSee ? `<em>Replies can only be seen on the device it was sent from${s.via === "email" ? " with Gmail connected" : " (Android)"}</em>`
      : `<em>${s.confirmed ? "No reply seen yet" : "Sending not confirmed · no reply seen yet"}</em>`;
    return `<li><span class="what"><b>${esc(s.to)}</b><small>${how[s.via] || s.via} · ${esc(dayName(s.at))} ${esc(time(s.at))} · ${esc(s.text)}</small>${state}</span></li>`;
  }).join("") + (list.length ? `<li><button class="mini" data-check="1">Check for replies</button></li>` : "");
}

// ---------------------------------------------------------------- reminders and timers ringing
export function setTimers(list) { timers = list || []; syncPhone(); }
export function addTimer(t) { timers = [...timers.filter(x => x.id !== t.id), t]; syncPhone(); }
export function tick() {
  const now = Date.now();
  for (const t of timers) {
    const key = t.id + "@" + t.fireAt;
    if (t.clock || t.fireAt > now || rung.has(key)) continue;
    rung.add(key);
    const late = now - t.fireAt > 2 * 60e3, kind = t.kind === "timer" || !t.kind ? "Time's up" : late ? "Missed reminder" : "Reminder";
    if (!(t.phone && late)) {   // a late one the phone already notified is only ticked off
      ctx.sfx.ring();
      const tt = ctx.toast(kind, t.label, "ring", { label: "OK", fn: () => {} });
      ctx.speak(kind === "Time's up" ? (t.label === "Timer" ? "Your timer is done." : `Time's up: ${t.label}`) : `${kind}: ${t.label}`);
      if (!(native?.reminders && t.phone)) {
        native?.notify({ title: kind, body: t.label });
        if (!native && "Notification" in window && Notification.permission === "granted") { try { new Notification(kind, { body: t.label }); } catch {} }
      }
      setTimeout(() => tt.remove(), 30000);
    }
    ctx.post("/api/schedule/done", { id: t.id }).then(() => { ctx.refresh(); load(); }).catch(() => rung.delete(key));
  }
}
// Everything still to come is scheduled on the phone, so it notifies you even with J.A.S.S.I closed.
let synced = "";
function syncPhone() {
  if (!native?.reminders) return;
  const set = timers.filter(t => !t.clock && t.fireAt > Date.now()).map(t => ({ id: t.id, title: t.kind === "timer" || !t.kind ? "Time's up" : t.event ? "Coming up" : "Reminder", body: t.label, at: t.fireAt, repeat: t.repeat || "" }));
  const remove = ctx.getS()?.cancelled || [];
  const sig = JSON.stringify([set, remove]);
  if (sig === synced || (!set.length && !remove.length)) return;
  synced = sig;
  native.reminders({ set, remove }).then(r => { if (!r?.ok) synced = ""; }).catch(() => { synced = ""; });
}

// ---------------------------------------------------------------- replies
function announce(replies) {
  for (const r of replies || []) {
    ctx.sfx.ok();
    ctx.toast(`${r.to} replied`, r.text, "ring", { label: "OK", fn: () => {} });
    ctx.speak(`${r.to} replied: ${r.text}`);
  }
  if (replies?.length) ctx.refresh();
}
async function phoneReplies(items) {
  if (!ctx.getS()?.watching?.length || !items.length) return;
  const r = await ctx.post("/api/replies", { items }).catch(() => null);
  announce(r?.replies);
}
let watched = "";
export async function watchReplies() {
  const names = ctx.getS()?.watching || [];
  if (!native?.messages || (!names.length && !watched)) return;
  watched = names.join("|");
  const r = await native.messages({ watch: names, quiet: true }).catch(() => null);   // quiet: never opens a settings page by itself
  if (r?.ok) phoneReplies(r.items || []);
}
async function watchEmail() {
  const waiting = (ctx.getS()?.sent || []).some(s => s.via === "email" && s.canSee && !s.replies.length && !s.bounced && Date.now() - s.at < 86400e3);
  if (!waiting || document.hidden) return;
  const r = await ctx.post("/api/replies", { email: true }).catch(() => null);
  announce(r?.replies);
}

// ---------------------------------------------------------------- the native app does it, and says what happened
const SHELL = ["openApp", "navigate", "clock", "reminders", "messages"];
export async function onShell(d) {
  let r = { ok: false, error: "unsupported" };
  if (SHELL.includes(d.method) && typeof native?.[d.method] === "function") {
    try { r = await native[d.method](d.args || {}); } catch { r = { ok: false, error: "failed" }; }
  }
  await ctx.post("/api/native/result", { id: d.id, result: r }).catch(() => {});
}

// ---------------------------------------------------------------- product research report
let shown = "";
export function showReport(r) {
  if (!r?.id || r.id === shown) return;
  shown = r.id;
  $("#feed .empty")?.remove();
  document.querySelector(".act.report")?.remove();
  const li = document.createElement("li");
  li.className = "act report " + (r.verdict === "buy" ? "ok" : r.verdict === "skip" ? "no" : "need");
  const bullets = (title, list, mark) => list.length ? `<h5>${title}</h5><ul>${list.map(x => `<li>${mark} ${esc(x)}</li>`).join("")}</ul>` : "";
  li.innerHTML = `<div class="row"><span class="ttl">${esc(r.product)}</span></div><div class="verdict ${esc(r.verdict)}">${esc(r.verdictSay)}</div>
    <div class="say">${esc(r.summary)}</div>${r.price ? `<div class="say">Price seen: ${esc(r.price)}</div>` : ""}
    ${r.ratings.length ? `<h5>Ratings</h5><ul>${r.ratings.map(x => `<li>★ <b>${x.rating}</b>/${x.outOf}${x.count ? ` from ${x.count.toLocaleString("en-IN")} ratings` : ""} · <a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.source)}</a></li>`).join("")}</ul>` : `<div class="say">No star ratings found on the pages read.</div>`}
    ${bullets("What people like", r.positives, "✓")}${bullets("Common complaints", r.complaints, "✗")}${bullets("Customer experiences", r.experiences, "“")}
    <h5>Sources</h5><ul class="sources">${r.sources.map(s => `<li><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.title)} ↗</a><small>${esc(new URL(s.url).hostname.replace(/^www\./, ""))}</small></li>`).join("")}</ul>`;
  $("#feed").prepend(li);
  li.scrollIntoView({ behavior: "smooth", block: "nearest" });
}
