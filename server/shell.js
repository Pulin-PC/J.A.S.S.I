// Things only the native app on the asking device can do (open an installed app, start navigation, the Clock app,
// scheduled notifications, message notifications). The server asks the page that made the request, the page asks its
// app, and the app's real answer comes back here: nothing is reported as done unless the device said so.
// Device scope: the question goes to that one page only (runtime.js `sees`), never to another device.
import { rt, hereScope } from "./runtime.js";
import { hereCan } from "./device.js";

let seq = 0;
const waiting = () => (rt.nativeWaiting ||= new Map());

export const canShell = method => hereCan().includes(method) && !!hereScope().page;

// -> the app's answer ({ ok, ... } | { ok: false, error }), or null when this device's app can't do it.
export function shell(method, args = {}, ms = 20000) {
  if (!canShell(method)) return Promise.resolve(null);
  const id = "nat_" + (++seq) + "_" + Date.now().toString(36);
  const to = { page: hereScope().page };
  return new Promise(resolve => {
    const done = r => { clearTimeout(timer); waiting().delete(id); resolve(r); };
    const timer = setTimeout(() => done({ ok: false, error: "timeout" }), ms);
    waiting().set(id, { done, page: to.page });
    rt.bus.emit("native", { id, method, args }, to);
  });
}

// The page's report. Only the page that was asked can answer.
export function shellResult(id, result, page) {
  const w = waiting().get(String(id || ""));
  if (!w || w.page !== page) return false;
  w.done(result && typeof result === "object" ? result : { ok: false, error: "failed" });
  return true;
}

export const SHELL_SAY = {
  timeout: "Your phone didn't answer in time. Keep J.A.S.S.I open and try again.",
  locked: "Your phone is locked, so I didn't touch it. Unlock it and try again.",
  unsupported: "Your phone's apps don't support that.",
  permission: "Notifications are off for J.A.S.S.I. Turn them on in your phone's settings.",
  notification_access: "Turn on notification access for J.A.S.S.I first. I've opened the page: switch J.A.S.S.I on there.",
  blocked_app: "That app is locked. I never work inside money, ID or password apps.",
  not_installed: "That app isn't installed on your phone.",
  failed: "Your phone couldn't do that.",
  bad_args: "Your phone couldn't do that.",
};
export const shellSay = e => SHELL_SAY[e] || SHELL_SAY.failed;
