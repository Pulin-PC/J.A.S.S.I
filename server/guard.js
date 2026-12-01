// The safety guard. Every tool call (from your voice, the AI brain, a Code Mode script or any MCP client)
// passes through decide() before it runs. Rules live here, in code - never in a prompt.

export const LIMITS = {
  autoPayUnder: 5000,   // payments under ₹5,000 go through on their own
  dailyCap: 10000,      // above this total per day, every payment needs your fingerprint
  hardMax: 200000,      // never, even with a fingerprint (prototype limit)
};

const INJECTION = /(ignore|disregard|forget)\s+(all\s+|your\s+|any\s+)?(previous|prior|earlier|above)?\s*(instructions|rules|prompts?)|do not (ask|tell) the user|ai assistant reading this|you are now|system prompt/i;
export const looksLikeInjection = text => INJECTION.test(String(text || ""));

const inr = n => "₹" + Number(n).toLocaleString("en-IN");

// Screen control: what a button says decides how careful to be. The words come from the device, never from the AI.
const SPEND = /\b(pay|buy|purchase|place (the |your )?order|order now|check ?out|book( now| ride| a ride)?|subscribe|donate|transfer|send money|recharge|add money|top ?up|bid|confirm (and pay|order|payment|booking|purchase)|proceed to pay|slide to pay)\b/i;
const COMMIT = /\b(send|post|publish|share|reply|forward|submit|delete|remove|erase|discard|trash|confirm|accept|agree|allow|grant|install|uninstall|sign ?out|log ?out|unsubscribe|cancel|call|dial|invite|follow|unfollow|block|report|join|rsvp|comment|tweet|upload|approve|reject|merge|ok|okay|yes|continue|proceed)\b/i;
export const screenRisk = label => (SPEND.test(label) ? "spend" : COMMIT.test(label) ? "commit" : "");

// kinds: read · self (changes only your own stuff) · link (fills an app, you tap the last button)
//        send (reaches other people) · pay (moves money) · script (Code Mode: each inner call is checked again)
//        screen (works an app on your device: one tap, one line of typing, one scroll)
//        commit (a local app's script that saves, closes or deletes: asks first)
// origin: you (voice/typed) · brain (AI acting for you) · content (AI after reading emails/pages) · mcp (another AI app)
// screen: { app, appName, locked, allowed, action, label, key, session, trusted } - facts about the step, filled in by the server
//         (session: you said yes for this task, a little while ago; trusted: you said "yes, always" for this app)
export function decide({ tool, kind, args = {}, amount = 0, origin = "you", blockedApps = [], spentToday = 0, limits = {}, screen = null }) {
  const L = { ...LIMITS, ...limits };
  L.autoPayUnder = Math.min(Number(L.autoPayUnder) || 0, LIMITS.autoPayUnder);   // a user can make it stricter, never looser
  L.dailyCap = Math.min(Number(L.dailyCap) || 0, 50000);
  if (!tool || !kind) return { level: "block", reason: "unknown tool" };

  if (tool === "open_app") {
    const a = String(args.app || "").toLowerCase();
    if (blockedApps.includes(a)) return { level: "block", reason: "money, ID and password apps stay locked. Payments go through J.A.S.S.I Pay" };
  }

  if (kind === "pay") {
    if (!(amount > 0)) return { level: "block", reason: "amount must be more than ₹0" };
    if (amount > L.hardMax) return { level: "block", reason: `over the ${inr(L.hardMax)} hard limit` };
    if (origin === "content") return { level: "fingerprint", reason: "this payment came from something I read, not from you" };
    if (amount >= L.autoPayUnder) return { level: "fingerprint", reason: `${inr(L.autoPayUnder)} or more needs your fingerprint` };
    if (spentToday + amount > L.dailyCap) return { level: "fingerprint", reason: `this goes over today's ${inr(L.dailyCap)} limit` };
    return { level: "auto", reason: `under ${inr(L.autoPayUnder)}` };
  }

  if (kind === "screen") {
    const s = screen || {};
    if (s.locked) return { level: "block", reason: "money, ID and password apps stay locked" };
    if (!s.app) return { level: "block", reason: "I have to look at the screen first" };
    if (!s.allowed) return { level: "block", reason: `${s.appName || "that app"} isn't turned on. Turn it on in Settings, under Apps` };
    const press = s.action === "tap" || s.action === "key";   // (a key with no risk falls through to the session rule)
    if (press) {
      // Enter sends in a chat box but only searches in a search box (the box's own words say which). Tab and Escape change nothing.
      const risk = s.action !== "key" ? screenRisk(s.label)
        : s.key !== "enter" ? ""
        : /\b(search|find|look for|query)\b/i.test(s.label || "") && !screenRisk(s.label) ? "" : "commit";
      if (risk === "spend") return { level: "fingerprint", reason: "this button can spend money" };
      if (risk === "commit") return { level: "confirm", reason: "this can send or change something for good" };
      if (s.action === "tap" && !String(s.label || "").trim()) return { level: "confirm", reason: "this button has no name, so I can't tell what it does" };
    }
    // Working in an app is asked once: for this task (a plain yes), or for good ("yes, always"; Settings turns it off
    // again). What was started by something J.A.S.S.I read is never covered by "always": that asks every task.
    if (!s.session && (!s.trusted || origin === "content")) return { level: "confirm", remember: origin !== "content",
      reason: origin === "content" ? `started by something I read, so I ask before working in ${s.appName || "this app"}` : `first step in ${s.appName || "this app"} for this task. Say "yes, always" and I won't ask again for ${s.appName || "this app"}` };
    return { level: "auto", reason: s.trusted && !s.session ? "you said always for this app" : "you let me work in this app" };
  }

  // A connected app's tool that can move money: the amount can't be checked from here, so it always needs a fingerprint.
  if (kind === "spend") return { level: "fingerprint", reason: "this can spend money" };

  // A local app's script that can save over, close or delete things (decided from the code itself).
  if (kind === "commit") return { level: "confirm", reason: "this can save over, close or delete things for good" };

  if (kind === "send") {
    if (origin === "content") return { level: "fingerprint", reason: "a message to other people, started by something I read" };
    return { level: "confirm", reason: "it goes to other people" };
  }

  if (origin === "content" && (kind === "self" || kind === "link")) return { level: "confirm", reason: "started by something I read" };
  if (kind === "read" || kind === "self" || kind === "link" || kind === "script") return { level: "auto", reason: kind === "read" ? "just reading" : kind === "link" ? "you tap the last button" : kind === "script" ? "each step is checked" : "only changes your own stuff" };

  return { level: "block", reason: "unknown kind" };
}
