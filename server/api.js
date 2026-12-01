// Host-neutral API routes (Node server and Cloudflare Durable Object both use this).
// Live streams (/api/events, /api/brain/listen) and static files are handled by each host.
import { withDevice, platformOf, hereScope } from "./device.js";
import { rt, freshState } from "./runtime.js";
import { tidy, timersHere, markDone, schedule } from "./schedule.js";
import { shellResult } from "./shell.js";
import { sentView, watching, matchReplies, checkEmails } from "./replies.js";
import { call, stepToCall, TOOLS } from "./tools.js";
import { buildScript, runPlan } from "./codemode.js";
import { ask, answer, brainInfo, tokenOk, bearer } from "./brain.js";
import { mcpRespond } from "./mcp.js";
import { LIMITS } from "./guard.js";
import { pairDevice, unpairDevice, deviceFor, listDevices, nextOp, deviceResult, scans, scanKey, saveScan, allScanned } from "./device.js";
import { classifyAll } from "./catalog.js";
import { connectStart, connectFinish, disconnect, connectionsView } from "./mcpclient.js";
import { connectLocal, disconnectLocal, localView } from "./local.js";
import { tellAboutRelease } from "./release.js";
import { cleanBatch, keeping, logged, toJsonl, KEEP_ROWS } from "./eventlog.js";

const J = (status, obj) => ({ status, type: "application/json", body: JSON.stringify(obj) });
const parse = t => { try { return JSON.parse(t || "{}") || {}; } catch { return {}; } };

export async function snapshot() {
  const { demo, state } = rt;
  return {
    me: rt.me, settings: state.settings, onboarded: !!state.onboarded,
    google: rt.google ? { available: true, calendar: rt.google.has("calendar"), gmail: rt.google.has("gmail"), gmailWrite: !!rt.google.canWrite?.(), email: rt.google.email || "" } : { available: false },
    user: { ...demo.user, name: rt.me?.name || "" }, apps: demo.apps,   // the brief greets whoever is signed in, not the demo name
    contacts: demo.contacts.map(c => ({ name: c.name, aliases: c.aliases })),
    blocked: demo.blocked_apps, limits: LIMITS, spentToday: rt.spentToday(),
    razorpay: rt.razorpay?.ready ? "test" : rt.razorpay?.live ? "live key refused" : "",
    events: (tidy(), state.events.filter(e => e.when > Date.now() - 3600e3).sort((a, b) => a.when - b.when)),
    timers: timersHere(), cancelled: state.cancelled || [], sent: sentView(), watching: watching(), report: state.report && Date.now() - state.report.at < 3600e3 ? state.report : null,
    protocols: Object.entries(state.protocols || {}).map(([name, p]) => ({ name, at: p.at || "", steps: p.steps.length })),
    lastOrder: state.lastOrder,
    diary: rt.diaryToday().slice(0, 40),
    pending: rt.approvals.list(hereScope()),
    brain: await brainInfo(),
    tools: TOOLS.map(t => ({ name: t.name, kind: t.kind, app: t.app })),
    diaryDir: rt.diaryLabel, host: rt.host,
    devices: listDevices(), scans: scans(), scan: Object.values(scans()).sort((a, b) => b.at - a.at)[0] || null, connections: connectionsView(), local: localView(), codeMode: !!rt.runScript,
  };
}

function ics(id) {
  const ev = rt.state.events.find(e => e.id === id);
  if (!ev) return J(404, { error: "not found" });
  const f = t => new Date(t).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  return { status: 200, type: "text/calendar", headers: { "content-disposition": `attachment; filename="${ev.id}.ics"` },
    body: ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//JASSI//EN", "BEGIN:VEVENT", `UID:${ev.id}@jassi`, `DTSTAMP:${f(Date.now())}`,
      `DTSTART:${f(ev.when)}`, `DTEND:${f(ev.when + 30 * 60e3)}`, `SUMMARY:${ev.title}`, "END:VEVENT", "END:VCALENDAR"].join("\r\n") };
}

// returns { status, type, body, headers? } or null when the path isn't an API route
export async function api(method, path, bodyText, headers = {}, query = null) {
  // A paired app says which device it is: everything this request does stays on that device (device.js, withDevice).
  // The brain's own tool calls (/mcp) stay on the device the question was asked on.
  // The brain's /mcp calls with no question open reach no device at all ("none" matches no device).
  const brain = path === "/mcp" && tokenOk(bearer(headers));
  const ctx = brain ? rt.brainCtx : null;
  const from = brain ? ctx?.from : headers?.["x-here-device"];
  const kind = brain ? (ctx ? ctx.platform : "none") : platformOf(headers?.["user-agent"]);
  const page = brain ? ctx?.page : headers?.["x-here-page"];
  const can = brain ? ctx?.can : headers?.["x-here-can"];
  return withDevice(String(from || "").slice(0, 40), () => route(method, path, bodyText, headers, query), kind, page, can);
}
async function route(method, path, bodyText, headers = {}, query = null) {
  if (path === "/mcp") return mcpRespond(method, bodyText, headers);
  // The native app's private line (docs/native-contract.md §4). No session here: the device token is the key.
  if (path === "/api/device/next" || path === "/api/device/result") {
    const dev = await deviceFor(bearer(headers));
    if (!dev) return J(401, { ok: false });
    if (path.endsWith("/result")) return method === "POST" ? J(200, { ok: deviceResult(dev, parse(bodyText)) }) : J(405, { ok: false });
    await tellAboutRelease(dev);   // a new J.A.S.S.I version: this app hears about it once (server/release.js)
    const op = await nextOp(dev, Math.max(0, Math.min(25, Number(query?.get?.("wait")) || 0)) * 1000);
    return op ? J(200, op) : { status: 204, type: "text/plain", body: "" };
  }
  // A connected app's sign-in page sends the browser back here. The host turns `app` into a link back to the native app.
  if (path === "/auth/mcp/callback") {
    const r = await connectFinish({ state: query?.get?.("state") || "", code: query?.get?.("code") || "", error: query?.get?.("error") || "" });
    return { status: 302, type: "text/plain", body: "", headers: { location: r.ok ? "/?connected=" + encodeURIComponent(r.connected) : "/?error=" + encodeURIComponent(r.say) },
      app: r.app || "", data: r.ok ? { connected: r.connected } : { error: r.say } };
  }
  const m = path.match(/^\/api\/ics\/([\w-]+)$/);
  if (m) return ics(m[1]);
  if (rt.memoryRoute && path.startsWith("/api/memory/")) { const r = rt.memoryRoute(method, path, bodyText, platformOf(headers?.["user-agent"]), query); if (r) return r; }   // the Memory screen (server/memory.js; Node host only)
  if (method === "GET" && path === "/api/diary.md") return { status: 200, type: "text/markdown; charset=utf-8", body: rt.readDiary(1).map(d => d.text).join("\n") || "# Diary is empty\n" };
  // Your event log (server/eventlog.js): the app sends what it heard and said; download it as one JSON line per event.
  if (method === "GET" && path === "/api/log.jsonl") return { status: 200, type: "application/x-ndjson; charset=utf-8",
    headers: { "content-disposition": `attachment; filename="jassi-log.jsonl"` }, body: toJsonl(rt.logRead({ limit: KEEP_ROWS }).reverse()) };
  if (method === "GET" && path === "/api/log") return J(200, { keep: keeping(), events: rt.logRead({ limit: Math.max(1, Math.min(1000, Number(query?.get?.("limit")) || 200)) }) });
  const b = method === "POST" ? parse(bodyText) : {};
  switch (`${method} ${path}`) {
    case "GET /api/state": return J(200, await snapshot());
    // Settings: which apps are connected, money rules, onboarding done. Money rules are clamped by the guard too.
    case "POST /api/settings": {
      const st = rt.state.settings;
      if (b.apps && typeof b.apps === "object") {
        const ok = new Set(rt.demo.apps.filter(a => a.tier !== "blocked").map(a => a.id));
        for (const [k, v] of Object.entries(b.apps)) if (ok.has(k)) st.apps[k] = !!v;
      }
      if (b.autoPayUnder !== undefined) st.autoPayUnder = Math.max(0, Math.min(LIMITS.autoPayUnder, Math.round(+b.autoPayUnder || 0)));
      if (b.dailyCap !== undefined) st.dailyCap = Math.max(500, Math.min(50000, Math.round(+b.dailyCap || 0)));
      if (b.onboarded !== undefined) rt.state.onboarded = !!b.onboarded;
      if (b.keepLog !== undefined) st.keepLog = !!b.keepLog;
      if (b.shareLog !== undefined) st.shareLog = !!b.shareLog;   // a copy to J.A.S.S.I's cloud to improve it (server/logsync.js)
      // Apps J.A.S.S.I may work on screen: only ones found on your device, never locked ones.
      if (b.screenApps && typeof b.screenApps === "object") {
        const ok = new Map(allScanned().filter(a => a.tier === "screen").map(a => [a.id, a]));
        st.screenApps ||= {};
        for (const [k, v] of Object.entries(b.screenApps)) if (ok.has(k)) { if (v) delete st.screenApps[k]; else { st.screenApps[k] = false; if (st.screenTrusted) delete st.screenTrusted[k]; } }   // off also forgets a "yes, always"
      }
      rt.save();
      return J(200, { ok: true, settings: st, onboarded: rt.state.onboarded });
    }
    // Start over with fresh demo data (keeps your apps and money rules).
    case "POST /api/reset": {
      const keep = { settings: rt.state.settings, onboarded: rt.state.onboarded, devices: rt.state.devices, scans: scans(), mcp: rt.state.mcp, mcpAuth: rt.state.mcpAuth, local: rt.state.local };
      for (const k of Object.keys(rt.state)) delete rt.state[k];
      Object.assign(rt.state, freshState(), keep);
      rt.save();
      return J(200, { ok: true });
    }
    // ---- native apps: pair this device, and tell me which apps are on it
    case "POST /api/device/pair": {
      const r = await pairDevice(b);
      // The same phone pairing again keeps its reminders, alarms and tracked messages.
      const old = String(b.replaces || "");
      if (old && r.deviceId && old !== r.deviceId) for (const x of [...rt.state.timers, ...(rt.state.sent || [])]) {
        if (x.to?.device === old) x.to.device = r.deviceId;
        if (x.device === old) x.device = r.deviceId;
      }
      rt.save();
      return J(200, r);
    }
    case "POST /api/device/unpair": return J(200, { ok: unpairDevice(String(b.deviceId || "")) });
    case "POST /api/device/apps": {
      // Each device keeps its own list: scanning a phone never touches the Mac's apps or connections.
      const platform = String(b.platform || "").slice(0, 12);
      const apps = classifyAll(b.apps, platform);
      const key = scanKey(String(b.deviceId || ""), platform);
      const scan = saveScan(key, { at: Date.now(), platform, partial: !!b.partial, apps });
      if (!key.startsWith("p:")) delete scans()["p:" + platform];   // an older list without a device id is replaced by this one
      const st = rt.state.settings, every = allScanned();
      for (const id of Object.keys(st.screenApps || {})) if (!every.some(a => a.id === id && a.tier === "screen")) delete st.screenApps[id];   // gone or re-classified
      for (const e of Object.values(rt.state.local || {})) if ((e.device || key) === key && !apps.some(a => a.id === e.id && a.tier === "local")) delete rt.state.local[e.id];
      rt.save();
      return J(200, { ok: true, scan });
    }
    // ---- official MCP connections (Notion, Linear, Zomato…): connect with your own login, or paste any MCP server's link
    case "POST /api/mcp/connect":
      try { return J(200, await connectStart({ id: String(b.id || ""), url: String(b.url || ""), name: String(b.name || ""), app: String(b.app || "") })); }
      catch (e) { return J(200, { ok: false, say: e.friendly ? e.message : "I couldn't connect that. Check the link and try again." }); }
    case "POST /api/mcp/disconnect": return J(200, { ok: disconnect(String(b.id || "")) });
    // ---- apps on your own computer (Blender, Keynote, Unity…): the switch connects them, the desktop app does the rest
    case "POST /api/local/connect": return J(200, await connectLocal(String(b.id || "")));
    case "POST /api/local/disconnect": return J(200, { ok: disconnectLocal(String(b.id || "")) });
    case "POST /api/step": {
      const c = stepToCall(b.step || {});
      if (!c) return J(200, { ok: false, say: "I didn't get that." });
      return J(200, await logged("step", headers, { tool: c[0], clause: b.step?.clause, early: !!b.early }, () => call(c[0], c[1], { origin: "you", early: !!b.early, via: "voice" })));
    }
    case "POST /api/run": {
      const { code, plan } = buildScript(b.steps || []);
      return J(200, { code, ...(await logged("run", headers, { clauses: (b.steps || []).map(s => s?.clause).join("; ") }, () => runPlan(code, plan, { origin: "you" }))) });
    }
    case "POST /api/tool": return J(200, await logged("tool", headers, { tool: String(b.name || "") }, () => call(b.name, b.args || {}, { origin: "you", via: "tap" })));
    case "POST /api/ask": return J(200, await logged("ask", headers, { text: String(b.text || "") }, () => ask(String(b.text || ""))));
    case "POST /api/approve": return J(200, await logged("approve", headers, { id: String(b.id || ""), yes: !!b.yes }, () => ({ ok: rt.approvals.answer(b.id, b.yes, undefined, hereScope(), b.edits, b.always === true) })));
    // The Schedule tab, and a reminder this page has just shown.
    case "GET /api/schedule": return J(200, await schedule({ days: Math.max(1, Math.min(90, Number(query?.get?.("days")) || 30)) }));
    case "POST /api/schedule/done": return J(200, { ok: markDone(String(b.id || "")) });
    // The native app's answer to something the server asked this page to have it do (shell.js).
    case "POST /api/native/result": return J(200, { ok: shellResult(b.id, b.result, hereScope().page) });
    // Message notifications from this phone: any that answer something J.A.S.S.I sent are kept (replies.js).
    case "POST /api/replies": return J(200, { ok: true, replies: b.email ? await checkEmails() : matchReplies(Array.isArray(b.items) ? b.items.slice(0, 60) : []) });
    case "POST /api/log": {
      if (!keeping()) return J(200, { ok: true, kept: 0 });
      const list = cleanBatch(b.events);
      try { if (list.length) rt.logAdd(list); } catch { return J(200, { ok: false, kept: 0 }); }
      return J(200, { ok: true, kept: list.length });
    }
    case "POST /api/log/clear": rt.logClear(); return J(200, { ok: true });
    // Demo of the prompt-injection guard: the brain read the scam email and now "wants" to pay.
    case "POST /api/attack": return J(200, await call("pay", { to: "refunds@okscam", amount: 4999, note: "refund claim (from an email)" }, { origin: "content", via: "brain" }));
    // The Claude Code bridge posts its answers here (needs the brain token).
    case "POST /api/brain/answer":
      if (!tokenOk(bearer(headers))) return J(401, { ok: false });
      return J(200, { ok: answer(b.id, b.say) });
  }
  return null;
}
