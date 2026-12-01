// Generate or update a README that fits what the project is. Human-written text is never rewritten:
// everything this tool writes lives between the whack:readme markers, and only that block is replaced.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { askJSON } from "../llm.js";
import { scanRepo } from "./scan.js";
import { PROFILES, PROFILE_KEYS, detectProfile } from "./profiles.js";

export const START = "<!-- whack:readme:start";
export const END = "<!-- whack:readme:end -->";
const BLOCK_RE = /<!-- whack:readme:start[^>]*-->[\s\S]*?<!-- whack:readme:end -->\n?/;
const VERSION = 1;

export function splitReadme(readme) {
  if (!readme) return { human: "", block: null, hash: null };
  const m = readme.match(BLOCK_RE);
  const hash = m?.[0].match(/hash=([a-f0-9]+)/)?.[1] || null;
  return { human: m ? readme.replace(BLOCK_RE, "").replace(/\n*---\n*$/, "\n").trimEnd() : readme.trimEnd(), block: m?.[0] || null, hash };
}

export function headingsOf(md) {
  return [...(md || "").matchAll(/^#{1,4}\s+(.+?)\s*#*$/gm)].map(m => m[1].replace(/[*_`]/g, "").replace(/^[^\p{L}\p{N}]+/u, "").trim());
}

const norm = s => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const SYNONYMS = [["installation", "install", "setup", "getting started", "quick start", "run it", "build run", "build & run"], ["usage", "usage examples", "how to use", "examples"], ["tech stack", "built with", "stack", "technologies"], ["architecture", "how it works", "design"], ["features", "what it can do", "highlights"]];
export function covered(title, humanHeadings) {
  const t = norm(title);
  const group = SYNONYMS.find(g => g.some(x => norm(x) === t)) || [title];
  return humanHeadings.some(h => group.some(g => { const a = norm(h), b = norm(g); return a === b || a.includes(b) || (b.length > 5 && b.includes(a) && a.length > 5); }));
}

function fingerprint(facts, human) {
  const h = crypto.createHash("sha256");
  h.update(JSON.stringify([VERSION, facts.files, facts.manifests, facts.problem, facts.tech, human]));
  return h.digest("hex").slice(0, 16);
}

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["profile", "tagline", "sections"],
  properties: {
    profile: { type: "string", enum: PROFILE_KEYS },
    tagline: { type: "string", description: "one sentence saying what this project does and for whom" },
    sections: {
      type: "array",
      items: { type: "object", additionalProperties: false, required: ["title", "markdown"], properties: { title: { type: "string" }, markdown: { type: "string", description: "section body in GitHub markdown, no heading line" } } },
    },
  },
};

const SYSTEM = `You write the README for a software project, from facts gathered from its repository.
- First decide what kind of project it is (profile). The sections must fit that kind of project: an AI/ML project explains its models, datasets and evaluation; a fintech project its financial use case, transaction flow and security; a web app its features, architecture, installation and usage; a developer tool its installation, commands and integrations.
- Use the recommended sections for the profile as a guide: rename, drop or add sections when the facts call for it.
- Be specific to THIS project: name its real files, commands, endpoints, integrations and design choices. No generic filler, no placeholder text, no badges.
- Never invent numbers, metrics, URLs, commands, datasets or features that are not in the facts. When the facts don't support a section, leave it out.
- The project's existing README is human-written and stays as it is. Do not repeat what it already explains; write only the sections it is missing, and keep them concise.
- Commands go in fenced code blocks. Use tables or short lists where they help scanning. Mermaid diagrams are welcome for architecture or workflows.`;

function factsPrompt(facts, profileGuess, human) {
  const langs = Object.entries(facts.languages).sort((a, b) => b[1] - a[1]).map(([l, n]) => `${l} (${n})`).join(", ");
  return [
    `Repository: ${facts.name}${facts.description ? ` - ${facts.description}` : ""}`,
    facts.problem ? `Hackathon problem statement / project brief:\n${facts.problem}` : "No problem statement file found.",
    `Offline guess of project type: ${profileGuess.profile} (scores: ${JSON.stringify(profileGuess.scores)})`,
    `Recommended sections per profile:\n${PROFILE_KEYS.map(k => `- ${k}: ${PROFILES[k].sections.join(", ")}`).join("\n")}`,
    `Languages: ${langs}\nTechnologies detected: ${facts.tech.join(", ") || "none"}\nDependencies: ${facts.deps.join(", ")}`,
    `Top-level layout (files per folder): ${JSON.stringify(facts.topLevel)}`,
    `Scripts: ${JSON.stringify(facts.scripts)}`,
    `Manifests:\n${Object.entries(facts.manifests).map(([f, v]) => `--- ${f}\n${typeof v === "string" ? v : JSON.stringify(v, null, 1)}`).join("\n")}`,
    `Docs folder: ${facts.docs.join(", ") || "none"}; tests: ${facts.has.tests}; CI: ${facts.has.ci}; Docker: ${facts.has.docker}; license: ${facts.license || "none"}`,
    `Key source files (first lines):\n${facts.samples.map(s => `--- ${s.path}\n${s.head}`).join("\n")}`,
    human ? `Existing human-written README (keep; don't repeat it):\n${human}` : "There is no README yet.",
  ].join("\n\n");
}

// Offline README: built only from facts we found, so nothing is invented
function offlineSections(facts, profile, humanHeadings) {
  const out = [];
  const add = (title, md) => { if (md && !covered(title, humanHeadings)) out.push({ title, markdown: md }); };
  const langs = Object.entries(facts.languages).sort((a, b) => b[1] - a[1]).slice(0, 6);
  const want = PROFILES[profile].sections;
  const pick = (...names) => names.find(n => want.includes(n)) || names[0];
  if (facts.problem) add(pick("Problem", "Question / Problem", "Financial Use Case"), facts.problem.trim().split("\n").filter(l => !/^#/.test(l)).slice(0, 12).join("\n").trim());
  add("Tech Stack", (facts.tech.length || langs.length) ? `| | |\n|---|---|\n${langs.length ? `| Languages | ${langs.map(([l]) => l).join(", ")} |\n` : ""}${facts.tech.length ? `| Technologies | ${facts.tech.join(", ")} |\n` : ""}` : null);
  const install = [];
  if (facts.manifests["package.json"]) install.push("npm install");
  if (facts.manifests["requirements.txt"]) install.push("pip install -r requirements.txt");
  else if (facts.manifests["pyproject.toml"]) install.push("pip install -e .");
  if (facts.manifests["go.mod"]) install.push("go build ./...");
  if (facts.manifests["Cargo.toml"]) install.push("cargo build");
  if (facts.manifests["pubspec.yaml"]) install.push("flutter pub get");
  if (facts.has.env) install.push("cp .env.example .env   # then fill in your keys");
  add(pick("Setup", "Installation", "Build & Run", "Reproduce", "Setup & Deployment"), install.length ? "```bash\n" + install.join("\n") + "\n```" : null);
  const scripts = Object.entries(facts.scripts || {});
  add(pick("Usage", "Commands", "Inference / Usage", "Usage Examples", "Quick Start"), scripts.length ? `| Command | Runs |\n|---|---|\n${scripts.map(([k, v]) => `| \`npm run ${k}\` | \`${String(v).replace(/\|/g, "\\|")}\` |`).join("\n")}` : null);
  const tree = Object.entries(facts.topLevel).filter(([d]) => d.endsWith("/")).sort((a, b) => b[1] - a[1]).slice(0, 12);
  add(pick("Architecture", "How It Works", "Pipeline"), tree.length > 1 ? "```text\n" + tree.map(([d, n]) => `${d.padEnd(18)} ${n} file${n > 1 ? "s" : ""}`).join("\n") + "\n```" : null);
  if (facts.docs.length) add("Documentation", facts.docs.map(d => `- [${d.replace(/^docs\//, "")}](${d})`).join("\n"));
  return out;
}

export async function generateReadme(root, { force = false, offline = false, problemStatement } = {}) {
  const facts = scanRepo(root, { problemStatement });
  const { human, hash: oldHash } = splitReadme(facts.readme);
  const hash = fingerprint(facts, human);
  if (!force && oldHash === hash) return { changed: false, reason: "nothing relevant changed since the last update", path: path.join(root, facts.readmeName || "README.md") };

  const guess = detectProfile(facts);
  const humanHeadings = headingsOf(human);
  let profile = guess.profile, tagline = facts.description || (facts.problem || "").split("\n").find(l => l.trim() && !l.startsWith("#"))?.trim() || "", sections, source = "offline rules";

  const ai = offline ? null : await askJSON({ system: SYSTEM, prompt: factsPrompt(facts, guess, human), schema: SCHEMA, maxTokens: 16000, timeoutMs: +(process.env.WHACK_README_TIMEOUT_MS || 240000), effort: process.env.WHACK_README_EFFORT || "medium" });
  if (ai?.data?.sections?.length) {
    profile = PROFILE_KEYS.includes(ai.data.profile) ? ai.data.profile : profile;
    tagline = ai.data.tagline || tagline;
    sections = ai.data.sections.filter(s => s.title && s.markdown && !covered(s.title, humanHeadings));
    source = ai.source;
  } else {
    sections = offlineSections(facts, profile, humanHeadings);
  }

  const block = [
    `${START} hash=${hash} profile=${profile} -->`,
    `<!-- Written by whack-tools (${source}). Edit anything outside this block freely; this block is regenerated when the project changes. -->`,
    human ? `## Project Guide\n\n*${PROFILES[profile].label}. ${tagline}*` : "",
    ...sections.map(s => `${human ? "###" : "##"} ${s.title}\n\n${s.markdown.trim()}`),
    END,
  ].filter(Boolean).join("\n\n");

  const title = facts.name.replace(/[-_]/g, " ").replace(/\b\w/g, c => c.toUpperCase());
  const readme = human
    ? `${human}\n\n---\n\n${block}\n`
    : `# ${title}\n\n> ${tagline || PROFILES[profile].label}\n\n${block}\n`;
  return { changed: readme !== facts.readme, readme, profile, guess, source, sections: sections.map(s => s.title), path: path.join(root, facts.readmeName || "README.md") };
}

export function writeReadme(result) {
  fs.writeFileSync(result.path, result.readme);
}
