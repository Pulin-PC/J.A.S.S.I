// The live voice page's routing, kept apart from the page so it can be tested in Node (test/voiceagent.test.js).
// Given the words you said, which of J.A.S.S.I's existing routes takes them: one reflex step (/api/step), several
// (/api/run, Code Mode), or the thinking brain (/api/ask). The same choices the dashboard makes at the end of a sentence.

export const STILL_WORKING_MS = 6000;   // a task slower than this tells the voice "still on it" and reports when done
export const QUIET_MS = 30000;          // nobody speaking and nothing running for this long: the call is closed

const CANCEL = /^(?:no|nope|cancel|never ?mind|forget it|stop|leave it)[\s.!]*$/i;
const COMMAND = /^(?:(?:hey |ok |okay )?jassi[\s,]+)?(?:send|message|whatsapp|open|launch|play)\b/i;
const THINK = new Set(["unknown", "ask"]);

// -> { kind: "say", say } | { kind: "ask_text", to } | { kind: "brain", text } | { kind: "run", steps } | { kind: "step", step }
export function pickCommand(parser, said, { askText = null, now = Date.now() } = {}) {
  const text = String(said || "").trim();
  if (!text) return { kind: "say", say: "I didn't catch that." };
  let steps = parser.parse(text);
  // Right after "What should I say to Aditi?" (within 20 s), what you say is the message, unless it is plainly a new command.
  if (askText && now - askText.at < 20000 && !(COMMAND.test(text) && steps.some(s => s.kind !== "unknown"))) {
    if (CANCEL.test(text)) return { kind: "say", say: "Okay, I didn't send anything." };
    return { kind: "step", step: { kind: "message", args: { to: askText.to, text }, clause: `message ${askText.to}: ${text}` } };
  }
  // "open youtube and search X": the search opens YouTube itself, so there is one tab, not two
  steps = steps.filter((s, i) => !(s.kind === "open_app" && steps[i + 1]?.kind === "search" && steps[i + 1].args.engine === s.args.app));
  if (!steps.length || steps.some(s => THINK.has(s.kind))) return { kind: "brain", text };
  if (steps.some(s => s.kind === "stop")) return { kind: "say", say: "Okay." };
  const research = steps.find(s => s.kind === "research");
  if (research) return { kind: "brain", text: `[Product research] ${text}\nProduct: ${research.args.product}` };
  const bare = steps.find(s => s.kind === "message" && !String(s.args?.text || "").trim() && s.args?.to);
  if (bare && steps.length === 1) return { kind: "ask_text", to: bare.args.to };
  return steps.length >= 2 ? { kind: "run", steps } : { kind: "step", step: steps[0] };
}
