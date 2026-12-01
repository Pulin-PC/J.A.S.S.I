#!/usr/bin/env node
// whack-tools: wHACKiest commit messages + a README that fits the project.
//
//   whack install [repo]        set up hooks + README Action in a repo (default: current repo)
//   whack uninstall [repo]      remove the hooks (keeps .whack/ and the workflow)
//   whack suggest               show the message the hook would suggest for what's staged
//   whack check "<message>"     does a message follow the convention?
//   whack readme [--write] [--force] [--offline] [--problem <file>]
//   whack hook <name> <args…>   called by git
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [cmd, ...args] = process.argv.slice(2);
const flag = f => args.includes(f);
const opt = f => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };

// .whack/config.json -> defaults for env (env always wins)
try {
  const cfg = JSON.parse(fs.readFileSync(path.join(HERE, "config.json"), "utf8"));
  const map = { strict: "WHACK_STRICT", model: "WHACK_MODEL", provider: "WHACK_PROVIDER", effort: "WHACK_EFFORT" };
  for (const [k, env] of Object.entries(map)) if (cfg[k] !== undefined && process.env[env] === undefined) process.env[env] = cfg[k] === true ? "1" : cfg[k] === false ? "0" : String(cfg[k]);
} catch {}

const main = {
  async hook() {
    const [name, ...rest] = args;
    const { prepareCommitMsg, commitMsg } = await import("../lib/hooks.js");
    try {
      if (name === "prepare-commit-msg") return await prepareCommitMsg(...rest);
      if (name === "commit-msg") return commitMsg(...rest);
    } catch (e) {
      // A broken helper must never stop someone from committing
      console.error(`[whack] skipped (${e.message})`);
    }
    return 0;
  },

  async suggest() {
    const { suggestCommit } = await import("../lib/commit.js");
    const s = await suggestCommit({ draft: opt("--draft") || "" });
    if (!s) { console.log("Nothing staged. Stage changes with git add first."); return 1; }
    if (flag("--json")) { console.log(JSON.stringify(s, null, 2)); return 0; }
    console.log(s.message);
    console.error(`\n(source: ${s.source}; confidence ${s.confidence}; scores ${s.ranked.map(r => `${r.type}=${r.score}`).join(" ")})`);
    if (s.split) console.error(`split suggestion: ${s.split.map(p => `${p.type}: ${p.paths.join(", ")}`).join(" | ")}`);
    return 0;
  },

  async check() {
    const { isValidHeader, TYPES } = await import("../lib/categories.js");
    const msg = args.join(" ");
    const ok = isValidHeader(msg.split("\n")[0]);
    console.log(ok ? `ok: ${msg}` : `not wHACKiest format. Use "<prefix>: <description>" with: ${TYPES.join(", ")}`);
    return ok ? 0 : 1;
  },

  async readme() {
    const { generateReadme, writeReadme } = await import("../lib/readme/readme.js");
    const root = gitRoot(opt("--repo") || process.cwd());
    const problemFile = opt("--problem");
    const r = await generateReadme(root, { force: flag("--force"), offline: flag("--offline"), problemStatement: problemFile ? fs.readFileSync(problemFile, "utf8") : undefined });
    if (!r.changed) { console.log(`README unchanged: ${r.reason || "same content"}`); return 0; }
    console.error(`profile: ${r.profile} (offline guess ${r.guess.profile}); written by ${r.source}; sections: ${r.sections.join(", ")}`);
    if (flag("--write")) { writeReadme(r); console.error(`updated ${path.relative(process.cwd(), r.path) || r.path}`); }
    else if (opt("--out")) { fs.writeFileSync(opt("--out"), r.readme); console.error(`preview written to ${opt("--out")}`); }
    else process.stdout.write(r.readme);
    return 0;
  },

  async install() {
    const target = gitRoot(args.find(a => !a.startsWith("--")) || process.cwd());
    const self = path.resolve(target) === HERE || path.resolve(target, ".whack") === HERE;
    const whackDir = path.resolve(target) === HERE ? HERE : path.join(target, ".whack");

    // 1. the tool itself, inside the repo, so teammates and GitHub Actions get the same version
    if (!self) {
      fs.mkdirSync(whackDir, { recursive: true });
      for (const item of ["bin", "lib", "templates", "package.json", "package-lock.json", "LICENSE"]) {
        const src = path.join(HERE, item);
        if (fs.existsSync(src)) fs.cpSync(src, path.join(whackDir, item), { recursive: true });
      }
    }
    if (flag("--strict") || !fs.existsSync(path.join(whackDir, "config.json"))) {
      fs.writeFileSync(path.join(whackDir, "config.json"), JSON.stringify({ strict: flag("--strict"), model: "claude-opus-5-5", effort: "low" }, null, 2) + "\n");
    }

    // 2. git hooks (per clone; teammates run this command once after pulling)
    if (!flag("--no-hooks")) {
      const hooksDir = path.resolve(target, execFileSync("git", ["rev-parse", "--git-path", "hooks"], { cwd: target, encoding: "utf8" }).trim());
      fs.mkdirSync(hooksDir, { recursive: true });
      const rel = path.relative(target, path.join(whackDir, "bin", "whack.js")).split(path.sep).join("/");
      for (const name of ["prepare-commit-msg", "commit-msg"]) {
        const file = path.join(hooksDir, name);
        if (fs.existsSync(file) && !fs.readFileSync(file, "utf8").includes("whack-tools hook")) fs.renameSync(file, `${file}.pre-whack`); // keep and chain an existing hook
        fs.writeFileSync(file, `#!/bin/sh
# whack-tools hook (remove with: node ${rel} uninstall)
[ -x "$0.pre-whack" ] && { "$0.pre-whack" "$@" || exit $?; }
ROOT="$(git rev-parse --show-toplevel)"
[ -f "$ROOT/${rel}" ] || exit 0
command -v node >/dev/null 2>&1 || { echo "[whack] node not found, skipping" >&2; exit 0; }
exec node "$ROOT/${rel}" hook ${name} "$@"
`, { mode: 0o755 });
      }
      console.log(`✓ git hooks installed in ${path.relative(target, hooksDir) || hooksDir}`);
    }

    // 3. the README GitHub Action
    if (!flag("--no-action") && !self) {
      const wf = path.join(target, ".github", "workflows", "whack-readme.yml");
      fs.mkdirSync(path.dirname(wf), { recursive: true });
      fs.copyFileSync(path.join(HERE, "templates", "whack-readme.yml"), wf);
      console.log("✓ GitHub Action added: .github/workflows/whack-readme.yml");
    }

    // 4. keep installed packages out of git
    if (!self) {
      const gi = path.join(target, ".gitignore");
      const cur = fs.existsSync(gi) ? fs.readFileSync(gi, "utf8") : "";
      if (!cur.includes(".whack/node_modules")) fs.appendFileSync(gi, `${cur && !cur.endsWith("\n") ? "\n" : ""}.whack/node_modules/\n`);
    }

    // 5. Claude SDK for API-key mode (optional; the hook also works through the claude CLI or offline)
    if (!flag("--no-npm")) {
      try { execFileSync("npm", ["install", "--omit=dev", "--no-audit", "--no-fund", "--prefix", whackDir], { stdio: "ignore", shell: process.platform === "win32" }); console.log("✓ dependencies installed"); }
      catch { console.log("! npm install failed: AI via API key unavailable until you run: npm install --prefix .whack"); }
    }
    console.log(`\nDone. Try it:  git add -A && git commit\nFor the README Action, add the repo secret ANTHROPIC_API_KEY. Optional: put the hackathon brief in .whack/problem.md`);
    return 0;
  },

  async uninstall() {
    const target = gitRoot(args[0] || process.cwd());
    const hooksDir = path.resolve(target, execFileSync("git", ["rev-parse", "--git-path", "hooks"], { cwd: target, encoding: "utf8" }).trim());
    for (const name of ["prepare-commit-msg", "commit-msg"]) {
      const file = path.join(hooksDir, name);
      if (fs.existsSync(file) && fs.readFileSync(file, "utf8").includes("whack-tools hook")) {
        fs.rmSync(file);
        if (fs.existsSync(`${file}.pre-whack`)) fs.renameSync(`${file}.pre-whack`, file);
      }
    }
    console.log("✓ hooks removed (.whack/ and the workflow file are left for you to delete if you want)");
    return 0;
  },
};

function gitRoot(dir) {
  try { return execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: dir, encoding: "utf8" }).trim(); }
  catch { console.error(`${dir} is not a git repository`); process.exit(2); }
}

const run = main[cmd];
if (!run) {
  console.log(fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 9).map(l => l.replace(/^\/\/ ?/, "")).join("\n"));
  process.exit(cmd ? 2 : 0);
}
process.exitCode = await run();
