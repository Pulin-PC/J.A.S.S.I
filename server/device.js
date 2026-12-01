// Screen control: the server's end of the private line to a native app (docs/native-contract.md §4).
// The app asks "anything for me?" with short requests (/api/device/next), does one thing, and reports back
// (/api/device/result). Every screen tool in tools.js goes through deviceOp(), after the safety guard.
import { rt, setScopeOf } from "./runtime.js";
import { AsyncLocalStorage } from "node:async_hooks";

// ---------------------------------------------------------------- "this device only"
// A request from a paired app (the Mac, the phone) says which device it is. While that request runs, and while the
// brain works on it, every step, every app and every on-device connection is that device's only: asking on the Mac
// never reaches the phone, even on the same account. A plain browser (no device) can use any device, as before.
// Without a device id (a plain browser, or a page from before ids were sent), the kind of computer or phone the
// request came from (its user agent) decides instead: asked from a Mac, only Macs; from Android, only Android.
const here = new AsyncLocalStorage();
const cleanPage = p => (/^pg_[a-f0-9]{16}$/.test(String(p || "")) ? String(p) : "");
const SHELL = ["openApp", "navigate", "clock", "reminders", "messages"];
const cleanCan = v => String(v || "").split(",").filter(x => SHELL.includes(x));
export const withDevice = (id, fn, platform = "", page = "", can = "") => here.run({ id: String(id || ""), platform: String(platform || ""), page: cleanPage(page), can: cleanCan(can) }, fn);
// What the asking page's own native app can do for it (shell.js). Empty in a plain browser or an older app.
export const hereCan = () => here.getStore()?.can || [];
export function hereDevice() {
  const id = here.getStore()?.id || "";
  return id && rt.state?.devices?.[id] ? id : "";
}
// The device and page this request belongs to (runtime.js uses it to keep cards and events there).
export function hereScope() { return { device: hereDevice(), page: here.getStore()?.page || "" }; }
setScopeOf(hereScope);
// Who is watching a live event stream: a paired device of this account (checked), and the page.
export function viewerOf(device, page) { const d = String(device || ""); return { device: d && rt.state?.devices?.[d] ? d : "", page: cleanPage(page) }; }
export function herePlatform() {
  const id = hereDevice();
  return id ? rt.state.devices[id].platform : here.getStore()?.platform || "";
}
export function platformOf(userAgent = "") {
  const ua = String(userAgent);
  if (/Android/i.test(ua)) return "android";
  if (/iPhone|iPad|iPod/i.test(ua)) return "ios";
  if (/Windows/i.test(ua)) return "windows";
  if (/Macintosh|Mac OS X/i.test(ua)) return "macos";
  return "";
}

const enc = new TextEncoder();
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
const rand = n => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(n)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const hashToken = async t => hex(await crypto.subtle.digest("SHA-256", enc.encode(String(t || ""))));

const PLATFORMS = ["android", "ios", "macos", "windows"];
const ONLINE_MS = 40000;      // the app polls every 25 s at most
const MAX_DEVICES = 8;
export const SESSION_MS = 10 * 60e3;   // "let me work in this app" lasts this long

// One per person, in memory only: nothing about a screen is ever stored.
export function makeDeviceHub() {
  return { queue: [], wakers: new Set(), waiting: new Map(), seen: new Map(), last: null, sessions: new Map() };
}

// ---------------------------------------------------------------- pairing
// A device keeps its id for good: pairing again only gives it a new token. Its app list, reminders and tracked messages
// all hang off the id, so a new id made the device look empty ("pick the chat yourself" instead of sending).
//   replaces: the id this device had. Kept if it is this platform's, or if it was unpaired since (same id again).
//   thisComputer: the Mac / Windows app on the computer running this server. It gets back its existing device even when
//                 the page lost the id (cleared storage, a new storage key), because this computer is one device.
export async function pairDevice({ platform, name, replaces = "", thisComputer = false } = {}) {
  const devices = (rt.state.devices ||= {});
  const p = PLATFORMS.includes(platform) ? platform : "unknown";
  const was = String(replaces || "");
  const mine = Object.values(devices).filter(d => d.platform === p).sort((a, b) => b.at - a.at)[0];
  const keep = devices[was]?.platform === p ? was
    : /^dev_[A-Za-z0-9_-]{4,40}$/.test(was) && !devices[was] ? was
    : thisComputer && (p === "macos" || p === "windows") && mine ? mine.id : "";
  const id = keep || "dev_" + rand(6), token = "jd_" + rand(32);
  if (devices[id]) rt.unregisterDevice?.(devices[id].hash);   // the old token stops working
  const old = Object.values(devices).filter(d => d.id !== id).sort((a, b) => a.at - b.at);
  while (old.length >= MAX_DEVICES) unpairDevice(old.shift().id);
  devices[id] = { id, platform: p, name: String(name || platform || "Device").slice(0, 40), hash: await hashToken(token), at: Date.now() };
  rt.save();
  await rt.registerDevice?.(devices[id].hash);   // Cloudflare: lets the Worker route this token to this person's space
  return { deviceId: id, token };                // the token is shown once and only its hash is kept
}
export function unpairDevice(id) {
  const d = rt.state.devices?.[id];
  if (!d) return false;
  delete rt.state.devices[id]; rt.save();
  rt.deviceHub?.seen.delete(id);
  rt.unregisterDevice?.(d.hash);
  return true;
}
export async function deviceFor(token) {
  if (!String(token || "").startsWith("jd_")) return null;
  const h = await hashToken(token);
  return Object.values(rt.state.devices || {}).find(d => d.hash === h) || null;
}
export function listDevices() {
  const seen = rt.deviceHub?.seen || new Map();
  return Object.values(rt.state.devices || {}).map(d => ({ id: d.id, platform: d.platform, name: d.name, online: Date.now() - (seen.get(d.id) || 0) < ONLINE_MS }));
}
function onlineDevice(platform = "", device = "") {
  const hub = rt.deviceHub;
  let best = null;
  const only = hereDevice(), kind = herePlatform();
  if (only && device && device !== only) return null;    // another device: never from here
  for (const d of Object.values(rt.state.devices || {})) {
    if (only && d.id !== only) continue;
    if (kind && d.platform !== kind) continue;            // asked from a Mac: Macs only
    if (device && d.id !== device) continue;             // a local app lives on one device
    if (platform && d.platform !== platform) continue;
    const at = hub.seen.get(d.id) || 0;
    if (Date.now() - at < ONLINE_MS && (!best || at > best.at)) best = { id: d.id, at };
  }
  return best;
}

export const isOnline = (platform = "", device = "") => !!(rt.deviceHub && onlineDevice(platform, device));

// ---------------------------------------------------------------- the device's side
export async function nextOp(device, waitMs = 0) {
  const hub = rt.deviceHub;
  const take = () => {
    hub.seen.set(device.id, Date.now());
    const i = hub.queue.findIndex(o => o.device === device.id);
    return i < 0 ? null : hub.queue.splice(i, 1)[0];
  };
  let op = take();
  if (!op && waitMs > 0) {
    await new Promise(resolve => {
      const done = () => { clearTimeout(t); hub.wakers.delete(done); resolve(); };
      const t = setTimeout(done, waitMs);
      hub.wakers.add(done);
    });
    op = take();
  }
  return op ? { id: op.id, op: op.op, args: op.args } : null;
}
export function deviceResult(device, { id, ok, data, error } = {}) {
  const hub = rt.deviceHub;
  const w = hub.waiting.get(id);
  if (!w || w.device !== device.id) return false;   // only the device that was asked may answer
  hub.waiting.delete(id);
  w.done({ ok: !!ok, data: ok ? data : undefined, error: ok ? undefined : String(error || "failed").slice(0, 60), device: device.id });
  return true;
}

// ---------------------------------------------------------------- the brain's side
export function deviceOp(op, args = {}, timeoutMs = 20000, where = {}) {
  const t0 = Date.now();
  return deviceOpRaw(op, args, timeoutMs, where).then(r => {
    // The server log gets the step and how it ended, never what it carried or read.
    if (!rt.quiet) console.log(`[device] ${op} ${r.ok ? "ok" : "error=" + r.error} ${Date.now() - t0}ms`);
    return r;
  });
}
function deviceOpRaw(op, args = {}, timeoutMs = 20000, { platform = "", device = "" } = {}) {
  const hub = rt.deviceHub;
  const dev = onlineDevice(platform, device);
  if (!dev) return Promise.resolve({ ok: false, error: "offline" });
  const id = "op_" + rand(9);
  return new Promise(resolve => {
    const t = setTimeout(() => { hub.waiting.delete(id); hub.queue = hub.queue.filter(o => o.id !== id); resolve({ ok: false, error: "timeout" }); }, timeoutMs);
    hub.waiting.set(id, { device: dev.id, done: r => { clearTimeout(t); resolve(r); } });
    hub.queue.push({ id, op, args, device: dev.id });
    for (const w of [...hub.wakers]) w();
  });
}

// ---------------------------------------------------------------- the apps on each device
// One list per device (a Mac and a phone each keep their own), keyed by device id, or "p:<platform>" when the
// page doesn't know its device id. The old single `scan` is moved in the first time it's seen.
export function scans() {
  const st = rt.state;
  st.scans ||= {};
  if (st.scan?.apps) { st.scans["p:" + (st.scan.platform || "unknown")] ||= st.scan; delete st.scan; }
  for (const k of Object.keys(st.scans)) if (!k.startsWith("p:") && !st.devices?.[k]) delete st.scans[k];   // unpaired
  return st.scans;
}
export function scanKey(deviceId, platform) {
  return deviceId && rt.state.devices?.[deviceId] ? deviceId : "p:" + (PLATFORMS.includes(platform) ? platform : "unknown");
}
export function saveScan(key, scan) { scans()[key] = { ...scan, key }; return scans()[key]; }
// The app lists J.A.S.S.I may act on right now: this device's only, when the request came from a device.
export function routeScans() {
  const all = Object.values(scans()), only = hereDevice(), kind = herePlatform();
  if (only) {
    const mine = all.filter(sc => sc.key === only);
    return mine.length ? mine : all.filter(sc => sc.key === "p:" + kind);
  }
  return kind ? all.filter(sc => sc.platform === kind) : all;
}
// Every app on every device (or on this device only), newest scan first (the same app on two devices counts once).
export function allScanned() {
  const seen = new Set(), out = [];
  for (const sc of routeScans().sort((a, b) => (b.at || 0) - (a.at || 0)))
    for (const a of sc.apps || []) if (!seen.has(a.id)) { seen.add(a.id); out.push(a); }
  return out;
}
// The device that has this app, with its scan: the newest one that does.
export function findScanned(id) {
  for (const sc of routeScans().sort((a, b) => (b.at || 0) - (a.at || 0))) {
    const app = (sc.apps || []).find(a => a.id === id);
    if (app) return { app, scan: sc, key: sc.key };
  }
  return null;
}
// Where to send an op for a scan key: that exact device, or any device of that platform.
export const targetFor = key => (String(key || "").startsWith("p:") ? { platform: key.slice(2) } : { device: key });

// Plain words for every way a screen step can fail.
export const DEVICE_SAY = {
  offline: "I can't reach your device. Open the J.A.S.S.I app on your phone or computer and try again.",
  locked: "Your phone is locked, so I didn't touch it. Unlock it and try again.",
  timeout: "Your device didn't answer in time.",
  stopped: "Okay, I stopped.",
  blocked_app: "That app is locked. I never work inside money, ID or password apps.",
  secure_field: "That's a password box. Please type it yourself.",
  protected_screen: "I'm not allowed to touch that screen. Please do this step yourself.",
  unsupported: "This device can't do that.",
  stale: "The screen changed before I could do that. I'll look again.",
  not_found: "That app isn't on your device.",
  not_opened: "The app didn't open in time.",
  not_editable: "That isn't a box I can type in.",
  no_field: "I can't find a box to type in.",
  not_clickable: "I couldn't tap that.",
  no_screen: "I can't see the screen right now. Unlock your phone and try again.",
  no_banner: "I couldn't show the Stop banner, so I didn't touch anything.",
  bad_args: "I couldn't do that step.",
  unknown_op: "Update the J.A.S.S.I app on your device to do that.",
  busy: "A WhatsApp call window is already open on this device, so I didn't call anyone. End or close that call, then ask again.",
  contacts_permission: "J.A.S.S.I needs permission to read your contacts. Allow it on your device, then ask again.",
  notification_access: "Turn on notification access for J.A.S.S.I first. I've opened the page: switch J.A.S.S.I on there.",
  no_permission: "J.A.S.S.I needs permission for that on this device. Allow it in the settings that just opened, then try again.",
};
// The phone app only listens while its screen control switch is on (Android turns it off after some updates): say that.
const PHONE_DEAF = "Your phone isn't listening to me. In Android Settings, under Accessibility, turn J.A.S.S.I on (off and on again if it already shows on), then try again.";
export const deviceSay = e => (e === "offline" && hereDevice() && herePlatform() === "android" ? PHONE_DEAF : DEVICE_SAY[e] || "That didn't work on your device.");
