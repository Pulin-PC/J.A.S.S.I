// The Jobs screen: the big jobs J.A.S.S.I is doing in the background (server/jobs.js). Each job shows its plan, what
// it is doing now, what it needs from you, and what it found. Also here: which Claude model thinks and how hard.
// Self-contained, like the Memory screen: its own button, panel and polling. It never touches the live event stream,
// the approval card or the voice. On the phone (relay mode) its /api calls reach the computer through relay.js.
import { RELAY } from "./relay.js";
import { native } from "./native.js";
import { hereHeaders } from "./here.js";

const POLL_BUSY = RELAY ? 5000 : 2500, POLL_IDLE = RELAY ? 20000 : 10000;
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const ago = t => { const s = (Date.now() - t) / 1000; return s < 60 ? "just now" : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`; };
const get = url => fetch(url, { cache: "no-store", headers: hereHeaders() }).then(r => r.json());
const post = (url, body) => fetch(url, { method: "POST", headers: { "content-type": "application/json", ...hereHeaders() }, body: JSON.stringify(body || {}) }).then(r => r.json());
const STATUS = { queued: ["Waiting its turn", "run"], running: ["Working", "run"], waiting: ["Needs your OK", "ask"], done: ["Done", "ok"], failed: ["Stopped: problem", "bad"], stopped: ["Stopped", "off"] };

const css = document.createElement("link");
css.rel = "stylesheet"; css.href = "jobs.css";
document.head.append(css);

const btn = document.createElement("button");
btn.className = "ghost"; btn.id = "btn-jobs"; btn.type = "button";
btn.title = "Jobs: big tasks J.A.S.S.I is working on in the background";
btn.innerHTML = `Jobs<i id="jobs-count" hidden></i>`;
const root = document.createElement("div");
root.id = "jobs"; root.hidden = true;
root.innerHTML = `
  <aside class="jobs-panel" role="dialog" aria-label="Background jobs">
    <div class="jobs-head"><div><b>JOBS</b><small data-r="sum">Big tasks I work on in the background</small></div><button class="jobs-x" data-a="close" aria-label="Close">✕</button></div>
    <form class="jobs-new" autocomplete="off"><input name="task" maxlength="2000" placeholder="Give me a big job: research, compare, write and send…" aria-label="A big job for J.A.S.S.I"><button type="submit">Start</button></form>
    <div class="jobs-list" data-r="list"></div>
    <details class="jobs-set"><summary>Brain settings</summary><div data-r="set"></div></details>
  </aside>
  <div class="jobs-toasts" data-r="toasts"></div>`;
const $ = sel => root.querySelector(sel);

let data = { jobs: [], settings: null }, seq = 0, open = false, timer = 0, openJob = "", fileView = {}, busy = false, drawn = "";

function mount() {
  const top = document.querySelector(".top-right");
  if (!top || btn.isConnected) return;
  top.insertBefore(btn, document.querySelector("#btn-brief") || top.firstChild);
  document.body.append(root);
  $(".jobs-toasts") && document.body.append($(".jobs-toasts"));   // toasts show even when the panel is closed
}

// ---------------------------------------------------------------- drawing
const modelName = id => data.settings?.models.find(m => m.id === id)?.name || id;
function brainTag(j) {
  const used = j.proof?.used || [], proved = used.includes(j.model) ? modelName(j.model) : used.map(modelName).join(" + ");   // a small helper model may be listed too
  return `<span class="jobs-tag" title="${proved ? "Claude reported answering with this model" : "The model this job was started on"}">${esc(proved || modelName(j.model))}${j.effort ? " · " + esc(j.effort) : ""}${proved ? " ✓" : ""}</span>`;
}
function jobCard(j) {
  const [label, tone] = STATUS[j.status] || [j.status, "off"];
  const isOpen = openJob === j.id || j.status === "waiting" || !!j.ask;
  const plan = j.plan.length ? `<ul class="jobs-plan">${j.plan.map(s => `<li class="${s.done ? "done" : ""}">${esc(s.text)}</li>`).join("")}</ul>` : "";
  const ask = j.ask ? `<div class="jobs-ask"><div class="jobs-ask-t">${j.ask.money ? "Payment needs your OK" : "Needs your OK"}</div><b>${esc(j.ask.title)}</b>${j.ask.detail ? `<p>${esc(j.ask.detail)}</p>` : ""}
      <div class="jobs-btns"><button data-a="no" data-id="${j.id}">No</button>${j.ask.money ? "" : `<button data-a="always" data-id="${j.id}" title="Yes, and don't ask me again for this kind of thing">Yes, always</button>`}<button class="yes" data-a="yes" data-id="${j.id}">${j.ask.money ? "Yes, show me" : "Yes, do it"}</button></div></div>` : "";
  const log = j.log.slice(isOpen ? -14 : -1).map(l => `<li class="k-${esc(l.kind)}"><time>${new Date(l.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time>${esc(l.text)}</li>`).join("");
  const files = j.files.map(f => `<button class="jobs-file" data-a="file" data-id="${j.id}" data-name="${esc(f.name)}">${esc(f.name)}</button>`).join("");
  const shown = fileView.id === j.id ? `<pre class="jobs-doc">${esc(fileView.text)}</pre>` : "";
  return `<article class="jobs-card t-${tone}${isOpen ? " open" : ""}" data-id="${j.id}">
    <header data-a="toggle" data-id="${j.id}"><i class="jobs-dot"></i><div><b>${esc(j.title)}</b><small>${esc(label)} · ${ago(j.status === "running" ? j.createdAt : j.updatedAt)}</small></div>${brainTag(j)}</header>
    ${ask}
    ${isOpen ? `<p class="jobs-task">${esc(j.task)}</p>${plan}` : ""}
    <ol class="jobs-log">${log}</ol>
    ${j.result && (isOpen || j.status === "done") ? `<div class="jobs-result">${esc(j.result)}</div>` : ""}
    ${j.error && j.status === "failed" ? `<div class="jobs-result bad">${esc(j.error)}</div>` : ""}
    ${isOpen && files ? `<div class="jobs-files">${files}</div>${shown}` : ""}
    ${isOpen ? `<div class="jobs-btns foot">${["running", "queued", "waiting"].includes(j.status) ? `<button data-a="stop" data-id="${j.id}">Stop this job</button>` : ""}${j.canResume ? `<button class="yes" data-a="continue" data-id="${j.id}">Continue</button>` : ""}</div>` : ""}
  </article>`;
}
let gsay = { text: "", cls: "" };   // the last Google sign-in message: kept across the panel's redraws
function settingsBox(s) {
  const opts = (list, cur, first = "") => first + list.map(o => `<option value="${esc(o.id ?? o)}"${(o.id ?? o) === cur ? " selected" : ""}>${esc(o.name ? `${o.name} · ${o.note}` : o)}</option>`).join("");
  const row = (which, title, hint, model, effort, def) => `<div class="jobs-row"><div><b>${title}</b><small>${hint}</small></div>
      <select data-set="${which}.model" aria-label="${title}: model">${opts(s.models, model, def ? `<option value=""${model ? "" : " selected"}>${esc(def)}</option>` : "")}</select>
      <select data-set="${which}.effort" aria-label="${title}: effort">${opts(s.efforts, effort, def ? `<option value=""${effort ? "" : " selected"}>default effort</option>` : "")}</select>
      <button data-a="verify" data-which="${which}" title="Ask Claude one word with this setting and show which model answered">Check</button><output data-r="v-${which}"></output></div>`;
  const run = s.brain.running;
  return row("jobs", "Big jobs", "Used by the next job you start.", s.model, s.effort, "")
    + (s.brain.canSwitch ? row("brain", "Quick replies", `Changing this restarts the quick brain (a few seconds).${run ? ` Running now: ${esc(modelName(run.model))}${run.effort ? " · " + esc(run.effort) : ""}.` : ""}`, s.brain.model, s.brain.effort, "Default (Haiku 5.5)") : "")
    // J.A.S.S.I's own browser lives on the computer: signing it in is done there, never from the phone.
    + (RELAY ? "" : `<div class="jobs-row"><div><b>J.A.S.S.I's browser</b><small>Sign it in to Google once so it can use your Gmail, Drive and Calendar. You sign in yourself in its window; it never sees your password.</small></div>
      <button data-a="gsignin">Sign in to Google</button><button data-a="gcheck" title="See whether J.A.S.S.I's browser is signed in">Check</button><output data-r="v-google" class="${gsay.cls}">${esc(gsay.text)}</output></div>`)
    + `<label class="jobs-check"><input type="checkbox" data-set="allowAll"${s.allowAll ? " checked" : ""}><span><b>Don't ask me during jobs</b><small>Jobs then send and change things without asking. Payments always ask.</small></span></label>`
    + (s.tools.length ? `<div class="jobs-always"><small>Always allowed in jobs:</small>${s.tools.map(t => `<button data-a="forget" data-tool="${esc(t.name)}" title="Ask me again for this">${esc(t.title)} ✕</button>`).join("")}</div>` : "");
}
function draw() {
  const active = data.jobs.filter(j => ["running", "queued", "waiting"].includes(j.status)), asking = data.jobs.filter(j => j.ask);
  const n = document.querySelector("#jobs-count");
  if (n) { n.hidden = !active.length; n.textContent = active.length; n.classList.toggle("ask", !!asking.length); }
  if (!open) return;
  $('[data-r="sum"]').textContent = active.length ? `${active.length} in progress${asking.length ? ` · ${asking.length} waiting for you` : ""}` : "Big tasks I work on in the background";
  // Redrawn only when something changed: a button swapped out mid-tap would lose the tap.
  const html = data.jobs.length ? data.jobs.map(jobCard).join("") : `<p class="jobs-empty">No jobs yet. Say something like "do a deep research on electric scooters under one lakh and email it to me", or type it above.</p>`;
  if (html !== drawn) $('[data-r="list"]').innerHTML = drawn = html;
  const box = $('[data-r="set"]');
  if (data.settings && !box.contains(document.activeElement)) box.innerHTML = settingsBox(data.settings);   // never redraw a menu the user has open
}

// ---------------------------------------------------------------- notifications (this device's own)
function tell(a) {
  const t = document.createElement("div");
  t.className = "jobs-toast" + (a.kind === "ask" ? " ask" : a.kind === "fail" ? " bad" : "");
  t.innerHTML = `<b>${esc(a.title)}</b><span>${esc(a.body)}</span>`;
  t.onclick = () => { openJob = a.job; show(true); t.remove(); };
  document.querySelector(".jobs-toasts")?.append(t);
  setTimeout(() => t.remove(), a.kind === "ask" ? 30000 : 12000);
  if (document.hidden || !document.hasFocus()) {
    if (native) native.notify({ title: a.title, body: a.body })?.catch?.(() => {});
    else if ("Notification" in window && Notification.permission === "granted") { try { new Notification(a.title, { body: a.body }); } catch {} }
  }
}

// ---------------------------------------------------------------- keeping up
async function load() {
  if (busy) return;
  busy = true;
  try {
    const r = await get("/api/jobs" + (seq ? "?after=" + seq : ""));
    if (r?.jobs) {
      data = r;
      for (const a of r.alerts || []) tell(a);
      seq = r.seq || seq;
      draw();
    }
  } catch {} finally { busy = false; plan(); }
}
function plan() {
  clearTimeout(timer);
  const live = data.jobs.some(j => ["running", "queued"].includes(j.status));
  timer = setTimeout(load, open || live ? POLL_BUSY : POLL_IDLE);
}
function show(on) {
  open = on; root.hidden = !on;
  root.classList.toggle("on", on);
  if (on) { draw(); load(); }
}

btn.onclick = () => show(!open);
root.addEventListener("click", async e => {
  if (e.target === root) return show(false);
  const b = e.target.closest("[data-a]");
  if (!b) return;
  const { a, id } = b.dataset;
  if (a === "close") return show(false);
  if (a === "toggle") { openJob = openJob === id ? "" : id; return draw(); }
  if (a === "yes" || a === "no" || a === "always") { b.disabled = true; await post("/api/jobs/answer", { id, yes: a !== "no", always: a === "always" }); return load(); }
  if (a === "stop") { await post("/api/jobs/stop", { id }); return load(); }
  if (a === "continue") { await post("/api/jobs/continue", { id }); return load(); }
  if (a === "file") {
    if (fileView.id === id && fileView.name === b.dataset.name) fileView = {};
    else { const text = await fetch(`/api/jobs/file?id=${encodeURIComponent(id)}&name=${encodeURIComponent(b.dataset.name)}`, { cache: "no-store", headers: hereHeaders() }).then(r => (r.ok ? r.text() : "I couldn't open that file.")); fileView = { id, name: b.dataset.name, text }; }
    return draw();
  }
  if (a === "forget") { await post("/api/jobs/settings", { always: data.settings.always.filter(t => t !== b.dataset.tool) }); document.activeElement?.blur(); return load(); }
  if (a === "gsignin" || a === "gcheck") {
    const say = (text, cls = "") => { gsay = { text, cls }; const out = $('[data-r="v-google"]'); if (out) { out.textContent = text; out.className = cls; } };
    if (a === "gsignin") {
      say("Opening…");
      const r = await post("/api/browser/signin", { site: "google" }).catch(() => ({ ok: false, say: "I couldn't reach the computer." }));
      say(r.say || "", r.ok ? "ok" : "bad");
    } else {
      say("Checking…");
      const r = await fetch("/api/browser/status", { cache: "no-store", headers: hereHeaders() }).then(x => x.json()).catch(() => ({}));
      say(!r.on ? "J.A.S.S.I's browser is off." : r.google ? "✓ Signed in to Google" : r.signing ? "Finish signing in and close that window, then tap Check." : r.google === false ? "Not signed in yet" : "I couldn't tell.", r.google ? "ok" : "bad");
    }
    return;
  }
  if (a === "verify") {
    const out = $(`[data-r="v-${b.dataset.which}"]`);
    out.textContent = "Asking Claude…"; out.className = "";
    const r = await post("/api/jobs/verify", { which: b.dataset.which }).catch(() => ({ ok: false, say: "I couldn't reach the computer." }));
    out.textContent = r.say || (r.ok ? "Working." : "That didn't work."); out.className = r.ok ? "ok" : "bad";
  }
});
root.addEventListener("change", async e => {
  const key = e.target.dataset?.set;
  if (!key) return;
  const value = e.target.type === "checkbox" ? e.target.checked : e.target.value;
  const [a, b] = key.split(".");
  const patch = a === "brain" ? { brain: { [b]: value } } : a === "jobs" ? { [b]: value } : { [a]: value };
  const r = await post("/api/jobs/settings", patch).catch(() => null);
  if (r?.settings) { data.settings = r.settings; e.target.blur(); draw(); }
});
$(".jobs-new").addEventListener("submit", async e => {
  e.preventDefault();
  const input = e.target.elements.task, task = input.value.trim();
  if (task.length < 8) return input.focus();
  input.value = ""; input.blur();
  const r = await post("/api/jobs/start", { task }).catch(() => null);
  if (r?.itemId) openJob = r.itemId;
  load();
});
document.addEventListener("keydown", e => { if (open && e.key === "Escape") show(false); });
document.addEventListener("visibilitychange", () => { if (!document.hidden) load(); });

mount();
if (!btn.isConnected) document.addEventListener("DOMContentLoaded", mount, { once: true });
load();
