// The thinking brain is Claude Code, running on the owner's Mac (brain/bridge.js), the same way the JARVIS dashboard does it.
// The server hands it a question, Claude Code acts through J.A.S.S.I's MCP tools (so every action passes the same
// safety guard), and its answer comes back here. No API key anywhere.
//   Local (Node):  rt.brainLink  -> the bridge connected to this server
//   Cloudflare:    rt.brainAsk   -> the shared brain router (one bridge serves every signed-in user, each in their own Claude process)
import { hereDevice, herePlatform, hereScope, hereCan } from "./device.js";
import { rt, TZ } from "./runtime.js";

const waiting = new Map();
let seq = 0;

export const tokenOk = t => !!rt.brainToken && t === rt.brainToken;
export const bearer = h => String(h?.authorization || "").replace(/^Bearer\s+/i, "");

export async function brainInfo() {
  let on = false;
  try { on = rt.brainOnline ? await rt.brainOnline() : (rt.brainLink?.count() || 0) > 0; } catch {}
  return { on, model: "Claude Code" };
}

// Tiny things answered here, instantly, brain or not.
function quick(text) {
  const t = text.toLowerCase();
  if (/^(what('s| is) the )?time( is it| now)?\??$/.test(t)) return `It's ${new Date().toLocaleTimeString("en-IN", { timeZone: TZ, hour: "numeric", minute: "2-digit" })}.`;
  if (/^(what('s| is) )?(today'?s date|the date|what day is it)( today)?\??$/.test(t)) return `Today is ${new Date().toLocaleDateString("en-IN", { timeZone: TZ, weekday: "long", day: "numeric", month: "long" })}.`;
  if (/what can you do|^help$/.test(t)) return "I can set alarms and reminders, run your calendar, send WhatsApp messages and emails and tell you who replied, open and search your apps, navigate, research a product before you buy, and play your music. Try: remind me to call Mom at 7 pm.";
  return null;
}

export async function ask(text) {
  const q = quick(text);
  if (q) return { say: q, brain: "quick" };
  if (!(await brainInfo()).on) return { say: "My thinking brain is offline right now. Direct commands still work.", brain: "off" };
  const id = "q" + (++seq) + "_" + Date.now().toString(36);
  // One question at a time per person: the brain's tool calls carry no question id, so while a question is open its
  // device and page are the only ones they can reach. A second question waits for the first (the brain works them
  // one by one anyway), so one device's question never runs as another's.
  const ctx = { id, tainted: false, from: hereDevice(), platform: herePlatform(), page: hereScope().page, can: hereCan().join(",") };   // tainted once the brain reads outside content
  const before = rt.brainTurn || Promise.resolve();
  let done;
  rt.brainTurn = new Promise(r => { done = r; });
  await before;
  rt.brainCtx = ctx;
  try { const r = await askNow(id, text); return ctx.report ? { ...r, report: ctx.report } : r; } finally { if (rt.brainCtx === ctx) rt.brainCtx = null; done(); }
}
const ON = { macos: "Mac computer", windows: "Windows computer", android: "Android phone", ios: "iPhone" };
async function askNow(id, text) {
  rt.bus.emit("thinking", { id });
  text = `[asked on: ${ON[rt.brainCtx?.platform] || "computer (browser)"}]\n${text}`;   // which tools can work right now
  if (rt.brainAsk) {
    const r = await rt.brainAsk({ id, text, now: Date.now() });
    return { say: r.say || "Done.", brain: "claude-code" };
  }
  return new Promise(resolve => {
    const timer = setTimeout(() => { waiting.delete(id); resolve({ say: "That took too long, so I stopped.", brain: "claude-code" }); }, 180000);
    waiting.set(id, say => { clearTimeout(timer); resolve({ say: say || "Done.", brain: "claude-code" }); });
    rt.brainLink.send({ id, text, now: Date.now() });
  });
}

export function answer(id, say) {
  const f = waiting.get(id);
  if (!f) return false;
  waiting.delete(id);
  f(String(say || ""));
  return true;
}
