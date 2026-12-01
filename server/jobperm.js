// When does a background job (server/jobs.js) have to ask the user? The same idea as Claude Code's permissions:
// ask only where it is really needed, and never ask twice for something the user already said yes to.
//   - Payments always ask. Nothing below can switch that off.
//   - "Do everything without asking" (a setting) covers everything else.
//   - "Always allow" covers one tool for good (the user said "yes, always").
//   - A grant covers one tool, to one person when it names one. Grants come from the user's own order
//     ("…and email it to my boss") or from a yes they gave while the job was waiting.
// Rules live here, in code. The job's own AI can never add a grant.

const MONEY = new Set(["pay", "spend"]);
// A fingerprint is only ever asked for money (guard.js), so that level counts as money too.
export const isMoney = ({ kind = "", level = "" } = {}) => MONEY.has(kind) || level === "fingerprint";

const norm = s => String(s ?? "").toLowerCase().replace(/[^a-z0-9@.]+/g, " ").trim();
const sameWho = (a, b) => { const x = norm(a), y = norm(b); return !!x && !!y && (x === y || x.includes(y) || y.includes(x)); };

// Does this grant cover this action? A grant with no person covers the tool for anyone.
export const covers = (grant, { tool, args = {} }) => !!grant && grant.tool === tool && (!grant.to || sameWho(grant.to, args.to));

// -> { ok, why, grant? }. `grant` is the one that matched (a one-time grant is used up by the caller).
export function allowed(action, { grants = [], always = [], allowAll = false } = {}) {
  if (isMoney(action)) return { ok: false, why: "payments always ask" };
  if (allowAll) return { ok: true, why: "you let jobs do everything except payments" };
  if (always.includes(action.tool)) return { ok: true, why: "you said always allow this" };
  const grant = grants.find(g => covers(g, action));
  return grant ? { ok: true, why: grant.why || "you already said yes", grant } : { ok: false, why: "not approved yet" };
}

// What the quick brain passes with start_job: only real tools, never money, a short list.
export function cleanGrants(list, kindOf) {
  const out = [];
  for (const g of Array.isArray(list) ? list : []) {
    const tool = String(g?.tool || "").trim().slice(0, 60);
    const kind = kindOf(tool);
    if (!tool || !kind || MONEY.has(kind)) continue;
    const to = String(g?.to || "").replace(/\s+/g, " ").trim().slice(0, 120);
    if (!out.some(x => x.tool === tool && x.to === to)) out.push({ tool, ...(to ? { to } : {}), why: "it is part of what you asked for" });
    if (out.length >= 8) break;
  }
  return out;
}
