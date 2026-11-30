// The brain finds and starts Claude Code on a Mac and on Windows (brain/claude_bin.js), tested on pretend computers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { findClaude, claudeCommand, needsCmd } from "../brain/claude_bin.js";

const only = (...files) => f => files.includes(f);

test("Mac: Claude Code's own install first, then Homebrew, then the system's search", () => {
  const home = "/Users/a b";
  assert.equal(findClaude({ platform: "darwin", env: {}, home, exists: only("/Users/a b/.local/bin/claude", "/opt/homebrew/bin/claude") }), "/Users/a b/.local/bin/claude");
  assert.equal(findClaude({ platform: "darwin", env: {}, home, exists: only("/usr/local/bin/claude") }), "/usr/local/bin/claude");
  assert.equal(findClaude({ platform: "darwin", env: {}, home, exists: only() }), "claude");
  assert.equal(findClaude({ platform: "darwin", env: { CLAUDE_BIN: "/x/claude" }, home, exists: only() }), "/x/claude");
});

test("Windows: claude.exe in the user folder, then npm's claude.cmd, then PATH", () => {
  const home = String.raw`C:\Users\A B`;
  const env = { APPDATA: String.raw`C:\Users\A B\AppData\Roaming`, Path: String.raw`relative;"C:\Program Files\Claude";C:\tools` };
  const exe = String.raw`C:\Users\A B\.local\bin\claude.exe`, cmd = String.raw`C:\Users\A B\AppData\Roaming\npm\claude.cmd`;
  assert.equal(findClaude({ platform: "win32", env, home, exists: only(exe, cmd) }), exe);
  assert.equal(findClaude({ platform: "win32", env, home, exists: only(cmd) }), cmd);
  assert.equal(findClaude({ platform: "win32", env, home, exists: only(String.raw`C:\Program Files\Claude\claude.exe`) }), String.raw`C:\Program Files\Claude\claude.exe`);
  assert.equal(findClaude({ platform: "win32", env, home, exists: only(String.raw`C:\tools\claude.cmd`) }), String.raw`C:\tools\claude.cmd`);
  assert.equal(findClaude({ platform: "win32", env, home, exists: only(String.raw`relative\claude.exe`) }), "claude"); // never a relative folder
  assert.equal(findClaude({ platform: "win32", env: {}, home, exists: only() }), "claude");
});

test("a program is started as it is; only a Windows .cmd goes through cmd.exe", () => {
  assert.deepEqual(claudeCommand("/Users/a/.local/bin/claude", ["-p", "x y"], { platform: "darwin" }), ["/Users/a/.local/bin/claude", ["-p", "x y"], {}]);
  assert.deepEqual(claudeCommand(String.raw`C:\a\claude.exe`, ["-p"], { platform: "win32" }), [String.raw`C:\a\claude.exe`, ["-p"], {}]);
  assert.equal(needsCmd("claude.CMD", "win32"), true);
  assert.equal(needsCmd("claude.cmd", "darwin"), false);
});

test("Windows .cmd: every argument quoted and cmd's special characters escaped", () => {
  const [cmd, args, opts] = claudeCommand(String.raw`C:\Users\A B\AppData\Roaming\npm\claude.cmd`,
    ["-p", "Reply with exactly: ok", "--setting-sources", "", "--allowedTools", "mcp__jassi WebSearch", "50% & more | <x> ^", "C:\\dir\\"],
    { platform: "win32", env: { ComSpec: String.raw`C:\Windows\system32\cmd.exe` } });
  assert.equal(cmd, String.raw`C:\Windows\system32\cmd.exe`);
  assert.deepEqual(opts, { windowsVerbatimArguments: true });
  assert.deepEqual(args.slice(0, 3), ["/d", "/s", "/c"]);
  assert.equal(args[3], '"' + [
    String.raw`C:\Users\A^ B\AppData\Roaming\npm\claude.cmd`,
    '^"-p^"', '^"Reply^ with^ exactly:^ ok^"', '^"--setting-sources^"', '^"^"', '^"--allowedTools^"', '^"mcp__jassi^ WebSearch^"',
    '^"50^%^ ^&^ more^ ^|^ ^<x^>^ ^^^"',
    String.raw`^"C:\dir\\^"`, // a trailing backslash is doubled so it doesn't swallow the closing quote
  ].join(" ") + '"');
  // What cmd sees once it removes the ^ escapes: plain quoted arguments, nothing it would run.
  const seen = args[3].slice(1, -1).replace(/\^(.)/g, "$1");
  assert.equal(seen, String.raw`C:\Users\A B\AppData\Roaming\npm\claude.cmd "-p" "Reply with exactly: ok" "--setting-sources" "" "--allowedTools" "mcp__jassi WebSearch" "50% & more | <x> ^" "C:\dir\\"`);
});

test("Windows .cmd: a quote or line break is refused, never passed through cmd", () => {
  for (const bad of ['say "hi"', "two\nlines"]) {
    assert.throws(() => claudeCommand("C:\\npm\\claude.cmd", ["--system-prompt", bad], { platform: "win32", env: {} }), /cmd\.exe/);
  }
});
