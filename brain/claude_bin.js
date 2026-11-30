// Finding and starting Claude Code (the `claude` program) on a Mac, Linux or Windows computer.
// Plain functions of what they are handed (platform, environment, home folder, which files exist), so the tests can
// pretend to be any computer.
import path from "node:path";

/** Where Claude Code is, best first. CLAUDE_BIN wins; "claude" (left to the system's own search) if none is found. */
export function findClaude({ platform = process.platform, env = process.env, home, exists }) {
  if (env.CLAUDE_BIN) return env.CLAUDE_BIN;
  if (platform !== "win32") {
    return [path.posix.join(home, ".local/bin/claude"), "/opt/homebrew/bin/claude", "/usr/local/bin/claude"].find(exists) || "claude";
  }
  // Windows: Claude Code's own installer puts claude.exe in %USERPROFILE%\.local\bin; npm puts claude.cmd in %APPDATA%\npm.
  const w = path.win32;
  const pathVar = env[Object.keys(env).find(k => k.toUpperCase() === "PATH")] || "";
  const dirs = pathVar.split(";").map(d => d.trim().replace(/^"|"$/g, "")).filter(d => w.isAbsolute(d));
  const list = [w.join(home, ".local", "bin", "claude.exe"), env.APPDATA && w.join(env.APPDATA, "npm", "claude.cmd"),
    ...dirs.flatMap(d => [w.join(d, "claude.exe"), w.join(d, "claude.cmd")])];
  return list.filter(Boolean).find(exists) || "claude";
}

/** Windows starts a .cmd (or .bat) only through cmd.exe: Node refuses to start one directly. */
export const needsCmd = (bin, platform = process.platform) => platform === "win32" && /\.(cmd|bat)$/i.test(bin);

/**
 * How to start it: [command, args, extra spawn options]. A .cmd on Windows goes through `cmd.exe /d /s /c`, every
 * character cmd treats specially escaped with ^ (the way the cross-spawn package does it), so nothing in an argument
 * can run as a command. An argument with a double quote or a line break can't pass safely through cmd and a batch
 * file, so it is refused: send long text (the system prompt) in a file instead.
 */
export function claudeCommand(bin, args, { platform = process.platform, env = process.env } = {}) {
  if (!needsCmd(bin, platform)) return [bin, args, {}];
  const line = [cmdEscape(bin, false), ...args.map(a => cmdEscape(a, true))].join(" ");
  return [env.ComSpec || env.COMSPEC || "cmd.exe", ["/d", "/s", "/c", `"${line}"`], { windowsVerbatimArguments: true }];
}

function cmdEscape(text, quote) {
  let s = String(text);
  if (/["\r\n]/.test(s)) throw new Error("This can't be passed to Claude Code through cmd.exe: " + s.slice(0, 40));
  if (quote) s = `"${s.replace(/(\\*)$/, "$1$1")}"`; // backslashes before the closing quote would escape it
  return s.replace(/[()\][%!^"`<>&|;, *?]/g, "^$&");
}
