// Turn the staged changes into a suggested wHACKiest commit message.
import { CATEGORIES, TYPES } from "./categories.js";
import { classifyRules } from "./classify-rules.js";
import { stagedFiles, stagedDiff, recentSubjects } from "./git.js";
import { askJSON } from "./llm.js";

const MAX_DIFF = 60000;

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["type", "description", "body", "secondary", "confidence", "split"],
  properties: {
    type: { type: "string", enum: TYPES },
    description: { type: "string", description: "imperative, lower-case start, no trailing period, at most 60 characters" },
    body: { type: "string", description: "optional 1-3 short lines explaining why; empty string if the subject says it all" },
    secondary: { type: "array", items: { type: "string", enum: TYPES }, description: "other types this change also clearly belongs to" },
    confidence: { type: "number", description: "0 to 1" },
    split: {
      type: "array",
      description: "only when the commit mixes unrelated changes: suggested separate commits; else empty",
      items: {
        type: "object", additionalProperties: false, required: ["type", "description", "paths"],
        properties: { type: { type: "string", enum: TYPES }, description: { type: "string" }, paths: { type: "array", items: { type: "string" } } },
      },
    },
  },
};

const SYSTEM = `You write git commit messages in the wHACKiest convention: "<prefix>: <description>".
Prefixes:
${CATEGORIES.map(c => `- ${c.type}: ${c.purpose}`).join("\n")}
Rules:
- Judge by what the code change DOES, not by file names alone. A bug fix inside a UI file is "unbreak"; new AI prompt logic is "brainwave"; adding tests only is "checkpoint"; a rename/move with no behaviour change is "blueprint".
- If several types apply, pick the one that best describes the main purpose and list the others in "secondary".
- Suggest "split" only when the staged files hold clearly unrelated changes that would be better as separate commits.
- The description names the concrete thing changed (function, screen, endpoint, behaviour), imperative mood, max 60 characters, no period.`;

export async function suggestCommit({ cwd, draft = "" } = {}) {
  const files = stagedFiles(cwd);
  if (!files.length) return null;
  const diff = stagedDiff(cwd);
  const rules = classifyRules(files, diff);
  if (process.env.WHACK_PROVIDER === "rules" || process.env.WHACK_PROVIDER === "off") return finish(rules, files);

  const stat = files.map(f => `${f.status} ${f.oldPath ? f.oldPath + " -> " : ""}${f.path} (+${f.added} -${f.removed}${f.binary ? ", binary" : ""})`).join("\n");
  const cut = diff.length > MAX_DIFF;
  const prompt = [
    `Staged files (${files.length}):\n${stat}`,
    `Offline heuristic guess (may be wrong): ${rules.type} (${rules.ranked.map(r => `${r.type} ${r.score}`).join(", ")})`,
    draft ? `The developer's own draft message: "${draft}" (keep its meaning if it is accurate)` : "",
    `Recent commit subjects for tone:\n${recentSubjects(cwd).join("\n")}`,
    `Diff${cut ? ` (first ${MAX_DIFF} of ${diff.length} characters; the file list above is complete)` : ""}:\n${cut ? diff.slice(0, MAX_DIFF) : diff}`,
  ].filter(Boolean).join("\n\n");

  const ai = await askJSON({ system: SYSTEM, prompt, schema: SCHEMA, maxTokens: 2000, timeoutMs: +(process.env.WHACK_TIMEOUT_MS || 45000) });
  if (!ai || !TYPES.includes(ai.data.type) || !ai.data.description) return finish(rules, files);
  const d = ai.data;
  return finish({
    type: d.type,
    description: clean(d.description),
    body: (d.body || "").trim(),
    secondary: [...new Set((d.secondary || []).filter(t => TYPES.includes(t) && t !== d.type))],
    confidence: Math.max(0, Math.min(1, +d.confidence || 0)),
    split: d.split?.length > 1 ? d.split : null,
    ranked: rules.ranked,
    source: ai.source,
  }, files);
}

function clean(s) {
  return String(s).trim().replace(/^[a-z]+(\([^)]+\))?:\s*/i, "").replace(/\.$/, "").replace(/^./, c => c.toLowerCase()).slice(0, 72);
}

function finish(s, files) {
  s.header = `${s.type}: ${s.description}`;
  const notes = [];
  if (s.secondary?.length) notes.push(`Also-touches: ${s.secondary.join(", ")}`); // git trailer: mixed changes stay visible in the log
  s.message = [s.header, s.body, notes.join("\n")].filter(Boolean).join("\n\n");
  s.ambiguous = (s.secondary?.length || 0) > 0 || (s.confidence ?? 1) < 0.5;
  s.fileCount = files.length;
  return s;
}
