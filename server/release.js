// New releases: when a J.A.S.S.I app checks in on its private line (/api/device/next), the server sends it one
// `update_check` op per new version. The app then asks GitHub itself, checks the update is genuine (signature on
// Mac/Windows, checksum + signing key on Android) and shows "J.A.S.S.I x.y is ready" as a system notification.
// The server only reads the public release manifests; it never sends files or links to a device.
import { rt } from "./runtime.js";
import { deviceOp } from "./device.js";

export const RELEASES = "https://github.com/Pulin-PC/J.A.S.S.I/releases/latest/download/";
const EVERY_MS = 10 * 60e3;
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,6}$/;
let cache = { at: 0, desktop: "", android: "" };
let loading = null;

async function manifest(name) {
  try {
    const r = await fetch(RELEASES + name, { headers: { "user-agent": "jassi-server" }, redirect: "follow", signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    const text = await r.text();
    return text.length > 64000 ? null : JSON.parse(text);
  } catch { return null; }
}

// The newest version per kind of app, from the manifests the release workflow publishes.
export async function latest(now = Date.now()) {
  if (now - cache.at < EVERY_MS) return cache;
  loading ||= (async () => {
    const [desk, droid] = await Promise.all([manifest("latest.json"), manifest("version.json")]);
    const d = String(desk?.version || "").replace(/^v/, ""), a = String(droid?.versionName || "").replace(/^v/, "");
    cache = { at: Date.now(), desktop: VERSION.test(d) ? d : "", android: VERSION.test(a) ? a : "" };
    loading = null;
    return cache;
  })();
  return loading;
}

const forPlatform = (c, p) => (p === "macos" || p === "windows" ? c.desktop : p === "android" ? c.android : "");

// Called when a device asks for work. Tells it once per version; never waits for the answer.
export async function tellAboutRelease(dev) {
  if (!rt.checkReleases) return;   // set by the real hosts (server/index.js, worker/index.js), never in tests
  if (!dev || !["macos", "windows", "android"].includes(dev.platform)) return;   // iPhones update through the App Store
  const v = forPlatform(await latest(), dev.platform);
  const d = rt.state.devices?.[dev.id];
  if (!v || !d || d.told === v) return;
  rt.deviceHub?.seen.set(dev.id, Date.now());   // it is asking right now, so it is online
  d.told = v;
  rt.save();
  deviceOp("update_check", { version: v }, 20000, { device: dev.id }).catch(() => {});
}

export function _setCacheForTests(c) { cache = { at: Date.now(), ...c }; loading = null; }
