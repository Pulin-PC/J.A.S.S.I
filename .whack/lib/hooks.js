// Git hook handlers.
//  prepare-commit-msg: classify the staged changes and suggest "<prefix>: <description>"
//  commit-msg:         check the final message follows the convention (warn, or block in strict mode)
import fs from "node:fs";
import tty from "node:tty";
import readline from "node:readline";
import { CATEGORIES, TYPES, isValidHeader, stripPrefix } from "./categories.js";
import { suggestCommit } from "./commit.js";

const paint = code => s => (process.stderr.isTTY || process.env.WHACK_FORCE_TTY ? `\x1b[${code}m${s}\x1b[0m` : s); // no escape codes in IDE/agent logs
const C = { dim: paint(2), bold: paint(1), yellow: paint(33), green: paint(32), cyan: paint(36) };

function readMsg(file) {
  const raw = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const lines = raw.split("\n");
  const firstComment = lines.findIndex(l => l.startsWith("#"));
  const text = (firstComment < 0 ? lines : lines.slice(0, firstComment)).join("\n").trim();
  const comments = firstComment < 0 ? "" : lines.slice(firstComment).join("\n");
  return { text, comments };
}

// A terminal we can talk to even though git gave the hook no stdin. Null in IDEs, CI and AI agents.
function openTerminal() {
  if (process.env.CI || process.env.WHACK_NONINTERACTIVE) return null;
  if (!process.stderr.isTTY && !process.env.WHACK_FORCE_TTY) return null;
  try {
    const [inName, outName] = process.platform === "win32" ? ["CONIN$", "CONOUT$"] : ["/dev/tty", "/dev/tty"];
    const input = new tty.ReadStream(fs.openSync(inName, "r"));
    const output = new tty.WriteStream(fs.openSync(outName, "w"));
    return { input, output };
  } catch { return null; }
}

export async function prepareCommitMsg(msgFile, source = "", _sha = "") {
  if (process.env.WHACK_SKIP) return 0;
  if (["merge", "squash", "commit"].includes(source)) return 0; // git wrote it, or --amend/-c: leave alone
  const { text: draft, comments } = readMsg(msgFile);
  if (draft && isValidHeader(draft.split("\n")[0]) && source === "message") return 0; // already in the convention

  const term = source === "message" ? openTerminal() : null; // with an editor, the editor is the review step
  let spin;
  if (term) spin = spinner(term.output, "reading your staged changes");
  let s;
  try { s = await suggestCommit({ draft }); } finally { spin?.(); }
  if (!s) { term?.input.destroy(); return 0; }

  if (source === "message") {
    if (!term) { // non-interactive -m: keep the author's words, add the right prefix
      write(msgFile, `${s.type}: ${stripPrefix(draft)}`, "");
      console.error(C.dim(`[whack] ${s.type} (${s.source}) → ${s.type}: ${stripPrefix(draft).split("\n")[0]}`));
      return 0;
    }
    const result = await review(term, s, draft);
    term.input.destroy();
    if (result === null) { console.error(C.yellow("[whack] commit cancelled")); return 1; }
    write(msgFile, result, "");
    return 0;
  }

  // Editor flow (git commit with no -m): pre-fill the suggestion; alternatives as comments
  const alt = [
    `# whack: suggested by ${s.source}. Edit freely; lines starting with # are ignored.`,
    s.ambiguous ? `# whack: this change looks mixed (${[s.type, ...(s.secondary || [])].join(" + ")}). Pick the prefix that fits best.` : null,
    ...(s.split ? ["# whack: consider splitting into separate commits:", ...s.split.map(p => `#   ${p.type}: ${p.description || ""} -> ${p.paths.join(", ")}`)] : []),
    `# whack prefixes: ${CATEGORIES.map(c => `${c.type} (${c.purpose})`).join(", ")}`,
  ].filter(Boolean).join("\n");
  write(msgFile, draft ? `${s.type}: ${stripPrefix(draft)}` : s.message, `${alt}\n${comments}`);
  return 0;
}

function write(file, message, comments) {
  fs.writeFileSync(file, `${message.trim()}\n${comments ? `\n${comments}` : ""}`);
}

function spinner(out, label) {
  const frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
  let i = 0;
  const t = setInterval(() => out.write(`\r${C.cyan(frames[i++ % frames.length])} whack: ${label}…`), 90);
  return () => { clearInterval(t); out.write("\r\x1b[2K"); };
}

function render(out, s, header, draft) {
  out.write(`\n🍫 ${C.bold("whack")} ${C.dim(`suggestion from ${s.source}, ${s.fileCount} file${s.fileCount > 1 ? "s" : ""}`)}\n`);
  if (draft) out.write(`   ${C.dim("yours:")} ${draft.split("\n")[0]}\n`);
  out.write(`   ${C.green(header)}\n`);
  if (s.body) out.write(`   ${C.dim(s.body.split("\n").join("\n   "))}\n`);
  if (s.ambiguous) out.write(`   ${C.yellow(`mixed change: ${[s.type, ...(s.secondary || [])].join(" + ")}`)}\n`);
  if (s.split) {
    out.write(`   ${C.yellow("looks like separate changes; to split, unstage some and commit them next:")}\n`);
    for (const p of s.split) out.write(`     ${p.type.padEnd(10)} ${p.paths.slice(0, 4).join(", ")}${p.paths.length > 4 ? ` +${p.paths.length - 4}` : ""}\n`);
  }
  out.write(`\n   ${C.bold("Enter")} accept · ${C.bold("e")} edit · ${C.bold("1-9")} change prefix · ${draft ? `${C.bold("k")} keep yours · ` : ""}${C.bold("q")} cancel\n`);
  out.write(`   ${C.dim(CATEGORIES.map((c, i) => `${i + 1} ${c.type}`).join("  "))}\n`);
}

function review(term, s, draft) {
  const rl = readline.createInterface({ input: term.input, output: term.output, terminal: true });
  const ask = q => new Promise(res => rl.question(q, res));
  const body = () => [s.body, s.secondary?.length ? `Also-touches: ${s.secondary.join(", ")}` : ""].filter(Boolean).join("\n");
  let header = s.header;
  return (async () => {
    try {
      for (;;) {
        render(term.output, s, header, draft);
        const a = (await ask("   > ")).trim().toLowerCase();
        if (a === "" || a === "y") return body() ? `${header}\n\n${body()}` : header;
        if (a === "q") return null;
        if (a === "k" && draft) return isValidHeader(draft.split("\n")[0]) ? draft : `${s.type}: ${stripPrefix(draft)}`;
        if (/^[1-9]$/.test(a)) { s.secondary = (s.secondary || []).filter(t => t !== TYPES[+a - 1]); s.type = TYPES[+a - 1]; header = `${s.type}: ${header.replace(/^[^:]+:\s*/, "")}`; continue; }
        if (a === "e") {
          const p = ask("   edit: ");
          rl.write(header);
          const edited = (await p).trim();
          if (!edited) continue;
          if (!isValidHeader(edited)) { term.output.write(C.yellow(`   needs "<prefix>: <description>" with one of: ${TYPES.join(", ")}\n`)); continue; }
          header = edited;
          s.type = edited.split(/[(:!]/)[0];
          continue;
        }
      }
    } finally { rl.close(); }
  })();
}

export function commitMsg(msgFile) {
  if (process.env.WHACK_SKIP) return 0;
  const { text } = readMsg(msgFile);
  const first = text.split("\n")[0] || "";
  if (!first || isValidHeader(first)) return 0;
  const strict = process.env.WHACK_STRICT === "1";
  console.error(C.yellow(`[whack] "${first}" is not in the wHACKiest format "<prefix>: <description>".`));
  console.error(C.dim(`        prefixes: ${TYPES.join(", ")}`));
  if (strict) { console.error(C.dim("        (strict mode: commit blocked. Bypass once with git commit --no-verify)")); return 1; }
  return 0;
}
