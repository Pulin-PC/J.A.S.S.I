// Ask Claude for JSON that matches a schema. Tries, in order:
//   1. ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN with the Anthropic SDK (what GitHub Actions uses)
//   2. the `claude` CLI (Claude Code) with your own login: no API key needed on a dev machine
// Returns null when neither works, so callers fall back to the offline rules.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const MODEL = process.env.WHACK_MODEL || "claude-opus-5-5";
const EFFORT = process.env.WHACK_EFFORT || "low";

export async function askJSON({ system, prompt, schema, maxTokens = 4000, timeoutMs = 30000, effort = EFFORT }) {
  const want = (process.env.WHACK_PROVIDER || "auto").toLowerCase();
  if (want === "off" || want === "rules") return null;
  const errors = [];
  if ((want === "auto" || want === "api") && (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN)) {
    try { return { data: await viaSDK({ system, prompt, schema, maxTokens, timeoutMs, effort }), source: `claude api (${MODEL})` }; }
    catch (e) { errors.push(`api: ${e.message}`); }
  }
  if (want === "auto" || want === "cli") {
    const bin = claudeBin();
    if (bin) {
      try { return { data: await viaCLI(bin, { system, prompt, schema, timeoutMs, effort }), source: `claude code (${MODEL})` }; }
      catch (e) { errors.push(`cli: ${e.message}`); }
    }
  }
  if (errors.length && process.env.WHACK_DEBUG) console.error("[whack] AI unavailable:", errors.join(" | "));
  return null;
}

async function viaSDK({ system, prompt, schema, maxTokens, timeoutMs, effort }) {
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  const client = new Anthropic({ timeout: timeoutMs, maxRetries: 1 });
  const response = await client.beta.messages.create({
    model: MODEL,
    max_tokens: maxTokens,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default", // if the main model declines, the API retries on a fallback model in the same call
    system,
    output_config: { effort, format: { type: "json_schema", schema } },
    messages: [{ role: "user", content: prompt }],
  });
  if (response.stop_reason === "refusal") throw new Error("model declined");
  if (response.stop_reason === "max_tokens") throw new Error("answer cut off (max_tokens)");
  const text = response.content.filter(b => b.type === "text").map(b => b.text).join("");
  return JSON.parse(text);
}

export function claudeBin() {
  if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN;
  const home = os.homedir();
  const candidates = process.platform === "win32"
    ? [path.join(home, ".local", "bin", "claude.exe"), path.join(process.env.APPDATA || "", "npm", "claude.cmd")]
    : [path.join(home, ".local/bin/claude"), "/opt/homebrew/bin/claude", "/usr/local/bin/claude"];
  const found = candidates.find(p => p && fs.existsSync(p));
  if (found) return found;
  const dirs = (process.env.PATH || "").split(path.delimiter);
  for (const d of dirs) for (const n of process.platform === "win32" ? ["claude.exe", "claude.cmd"] : ["claude"]) {
    const p = path.join(d, n);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function viaCLI(bin, { system, prompt, schema, timeoutMs, effort }) {
  return new Promise((resolve, reject) => {
    const args = ["-p", "--model", MODEL, "--effort", effort, "--output-format", "json",
      "--json-schema", JSON.stringify(schema), "--system-prompt", system,
      "--tools", "", "--strict-mcp-config", "--no-session-persistence", "--disable-slash-commands"];
    const child = spawn(bin, args, { stdio: ["pipe", "pipe", "pipe"], shell: process.platform === "win32" && bin.endsWith(".cmd"), env: { ...process.env, CLAUDE_CODE_ENTRYPOINT: "whack-tools" } });
    let out = "", err = "";
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`timed out after ${timeoutMs / 1000}s`)); }, timeoutMs);
    child.stdout.on("data", d => (out += d));
    child.stderr.on("data", d => (err += d));
    child.on("error", e => { clearTimeout(timer); reject(e); });
    child.on("close", code => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(`exit ${code}: ${(err || out).slice(0, 300)}`));
      try {
        const res = JSON.parse(out);
        if (res.is_error) return reject(new Error(String(res.result || "error").slice(0, 300)));
        if (res.structured_output) return resolve(res.structured_output);
        const text = String(res.result || "");
        const m = text.match(/\{[\s\S]*\}/);
        if (!m) return reject(new Error("no JSON in answer"));
        resolve(JSON.parse(m[0]));
      } catch (e) { reject(new Error(`bad output: ${e.message}`)); }
    });
    child.stdin.end(prompt);
  });
}
