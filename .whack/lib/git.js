import { execFileSync } from "node:child_process";

export function git(args, opts = {}) {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"], ...opts });
}

export function repoRoot(cwd = process.cwd()) {
  return git(["rev-parse", "--show-toplevel"], { cwd }).trim();
}

// Staged files: [{ path, status: A|M|D|R|C|T, oldPath?, added, removed, binary }]
export function stagedFiles(cwd) {
  const files = new Map();
  const ns = git(["diff", "--cached", "--name-status", "-M", "-z"], { cwd }).split("\0").filter(Boolean);
  for (let i = 0; i < ns.length; ) {
    const status = ns[i++][0];
    if (status === "R" || status === "C") {
      const oldPath = ns[i++], path = ns[i++];
      files.set(path, { path, oldPath, status, added: 0, removed: 0, binary: false });
    } else {
      const path = ns[i++];
      files.set(path, { path, status, added: 0, removed: 0, binary: false });
    }
  }
  const num = git(["diff", "--cached", "--numstat", "-M", "-z"], { cwd }).split("\0");
  for (let i = 0; i < num.length; i++) {
    const m = num[i].match(/^(-|\d+)\t(-|\d+)\t(.*)$/);
    if (!m) continue;
    let path = m[3];
    if (path === "") { i++; path = num[++i]; } // rename: "a\tb\t" then old\0new
    const f = files.get(path);
    if (!f) continue;
    f.binary = m[1] === "-";
    f.added = f.binary ? 0 : +m[1];
    f.removed = f.binary ? 0 : +m[2];
  }
  return [...files.values()];
}

export function stagedDiff(cwd) {
  return git(["diff", "--cached", "-M", "--no-color", "--unified=2"], { cwd });
}

export function recentSubjects(cwd, n = 8) {
  try { return git(["log", `-${n}`, "--format=%s"], { cwd }).split("\n").filter(Boolean); } catch { return []; }
}
