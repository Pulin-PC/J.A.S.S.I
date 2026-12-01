// Send a file (a document, a photo, a PDF) to a WhatsApp chat from this computer: the send_file tool.
// The file is found here, on this computer, by its name (the folders below only), shown on the "needs your OK" card
// with its folder and size, and sent only after the user's yes. The Mac app does the sending itself (chat_send_file:
// it opens the chat by name, puts the file in, checks it is that chat, and presses Send).
//
// Any file can be sent (Pulin, 2 Dec 2026: "literally any file"): a full path anywhere on this computer, or a name
// found anywhere in the home folder (Spotlight on a Mac, then the usual folders). Two limits only: WhatsApp's own
// 2 GB, and secret stores (SSH and cloud keys, keychains, password vaults, browser logins) are never sent. The card
// shows the full path and size, and it always asks, like any message.
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { rt } from "./runtime.js";
import { deviceOp, deviceSay } from "./device.js";
import { phoneApp } from "./phone.js";
import { DATA } from "./store.js";

const MAX_BYTES = 2 * 1024 * 1024 * 1024, MAX_DEPTH = 3, MAX_SEEN = 6000;   // WhatsApp's own limit for a document
const friendly = msg => Object.assign(new Error(msg), { friendly: true });
const need = (cond, msg) => { if (!cond) throw friendly(msg); };
const cut = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const flat = s => String(s ?? "").toLowerCase().replace(/\.[a-z0-9]{1,5}$/, "").replace(/[^a-z0-9]+/g, "");
const HOME = os.homedir();

// Where files J.A.S.S.I or the user made are found, newest first wins. Word, Pages, Numbers and Keynote keep
// what they save in their own folder on a Mac; background jobs keep theirs in the data folder.
export function roots(home = HOME, data = DATA) {
  const c = app => path.join(home, "Library", "Containers", app, "Data", "Documents");
  return [path.join(home, "Desktop"), path.join(home, "Documents"), path.join(home, "Downloads"), path.join(data, "jobs"),
    c("com.microsoft.Word"), c("com.microsoft.Excel"), c("com.microsoft.Powerpoint"), c("com.apple.iWork.Pages"), c("com.apple.iWork.Numbers"), c("com.apple.iWork.Keynote"),
    path.join(home, "Library", "Mobile Documents", "com~apple~CloudDocs")];
}

// Secret stores: never sent, whoever asks. Everything else on this computer can be.
const SECRET = /(^|[\\/])(\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker|\.config[\\/](gcloud|gh)|\.netrc|\.npmrc|\.pypirc|\.git-credentials|\.jassi[\\/]keys|Keychains|1Password|Bitwarden|KeePass[^\\/]*|Dashlane|LastPass)([\\/]|$)|(^|[\\/])Library[\\/](Cookies|Application Support[\\/](Google[\\/]Chrome|BraveSoftware|Firefox|Microsoft Edge)[\\/].*(Login Data|Cookies|key4\.db|logins\.json))|\.(pem|key|p12|pfx|kdbx|keychain-db)$|(^|[\\/])(id_rsa|id_ed25519|id_ecdsa)[^\\/]*$|(^|[\\/])\.env(\.[\w.-]+)?$/i;
export function sendable(full) {
  let real;
  try { real = fs.realpathSync(full); } catch { return "missing"; }
  if (SECRET.test(real) || SECRET.test(full)) return "secret";
  let st; try { st = fs.statSync(real); } catch { return "missing"; }
  if (!st.isFile()) return "missing";
  if (st.size > MAX_BYTES) return "too_big";
  return "";
}

// The file the user means: a full path, or a name (with or without its extension, any spacing) found in roots().
export function findFile(name, { home = HOME, data = DATA } = {}) {
  const q = String(name || "").trim();
  if (!q) return { files: [] };
  const want = flat(path.basename(q)), ext = (path.extname(q) || "").toLowerCase();
  if (path.isAbsolute(q) || q.startsWith("~/")) {
    const full = q.startsWith("~/") ? path.join(home, q.slice(2)) : q;
    const why = sendable(full);
    return why ? { files: [], why } : { files: [info(full)] };
  }
  if (want.length < 3) return { files: [] };
  const hits = [];
  let seen = 0;
  const walk = (dir, depth) => {
    let items = [];
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const it of items) {
      if (seen++ > MAX_SEEN || it.name.startsWith(".") || it.isSymbolicLink()) continue;
      const full = path.join(dir, it.name);
      if (it.isDirectory()) { if (depth < MAX_DEPTH && it.name !== "node_modules") walk(full, depth + 1); continue; }
      if (!it.isFile()) continue;
      const f = flat(it.name);
      if (!(f === want || f.includes(want) || (want.length >= 6 && want.includes(f) && f.length >= 6))) continue;
      if (ext && path.extname(it.name).toLowerCase() !== ext) continue;
      if (!sendable(full)) hits.push(info(full));
    }
  };
  // Anywhere in the home folder: Spotlight knows every file by name on a Mac, in a blink.
  if (process.platform === "darwin" && home === HOME) {
    try {
      const out = execFileSync("/usr/bin/mdfind", ["-onlyin", home, "-name", path.basename(q).replace(/\.[a-z0-9]{1,5}$/i, "")], { encoding: "utf8", timeout: 4000, maxBuffer: 4e6, stdio: ["ignore", "pipe", "ignore"] });
      for (const full of out.split("\n").filter(Boolean).slice(0, 400)) {
        const f = flat(path.basename(full));
        if (!(f === want || f.includes(want))) continue;
        if (ext && path.extname(full).toLowerCase() !== ext) continue;
        if (path.relative(home, full).split(path.sep).some(p => p.startsWith(".")) || /[\\/]Library[\\/](Caches|Logs|Containers[\\/][^\\/]+[\\/]Data[\\/]Library)[\\/]/.test(full)) continue;   // app innards, not the user's files
        if (!sendable(full)) hits.push(info(full));
      }
    } catch {}
  }
  if (!hits.length) for (const r of roots(home, data)) walk(r, 0);
  const uniq = new Map(hits.map(h => [h.path, h]));
  hits.length = 0; hits.push(...uniq.values());
  for (let i = hits.length - 1; i >= 0; i--) if (hits[i].name.startsWith("~$") || hits[i].size === 0) hits.splice(i, 1);   // Office lock files, empty files
  hits.sort((a, b) => (b.exact - a.exact) || (b.at - a.at));
  for (const h of hits) h.exact = undefined;
  return { files: hits.slice(0, 5) };
  function info(full) { const st = fs.statSync(full); return { path: full, name: path.basename(full), folder: path.dirname(full).replace(home, "~"), size: st.size, at: st.mtimeMs, exact: flat(path.basename(full)) === want ? 1 : 0 }; }
}

const human = n => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const ERR = {
  no_chat: to => `I couldn't find a chat called "${to}" in WhatsApp, so I didn't send anything.`,
  draft: to => `Your chat with ${to} has an unsent draft in it. I left it alone and didn't send anything.`,
  no_preview: () => "WhatsApp didn't show the file after I put it in the chat, so I didn't send anything.",
  missing: () => "That file isn't there any more, so I didn't send anything.",
  unknown_op: () => "Sending a file needs the newest J.A.S.S.I app on this computer. It's coming as an update; nothing was sent.",
  unsupported: () => "This computer's J.A.S.S.I app can't send files on WhatsApp yet. Nothing was sent.",
};

export function sendFileTool({ chatName = s => s } = {}) {
  return {
    name: "send_file", kind: "send", app: "phone",
    description: "Send a file (Word document, PDF, photo, spreadsheet, any document) to a person or group on WhatsApp from this computer. Pass the chat name exactly as the user said it, and the file's name as it was saved (\"Perfumes-in-India.docx\"; job_status and recall tell you the names of files J.A.S.S.I made) or its full path. Any file on this computer: it is found anywhere in the user's home folder by name (Spotlight), or by full path, and the user is asked before it goes. Use it for any 'send the essay / the doc / the file / the report I made to X'. Never send the file's words as a text message instead.",
    inputSchema: { type: "object", properties: { to: { type: "string", description: "the WhatsApp chat's name as the user said it" }, file: { type: "string", description: "the file's name as saved, or its full path" }, caption: { type: "string", description: "optional words to go with it" } }, required: ["to", "file"] },
    title: a => `Send ${a._name || cut(a.file, 60) || "a file"} to ${a.to} on WhatsApp`,
    prep(a) {
      for (const k of Object.keys(a)) if (k.startsWith("_")) delete a[k];   // what the file is, is found here, never taken from the AI
      a.to = cut(a.to, 80);
      const found = findFile(a.file);
      const f = found.files[0];
      if (f) { a._path = f.path; a._name = f.name; a._folder = f.folder; a._size = f.size; a._more = found.files.slice(1, 3).map(x => `${x.name} (${x.folder})`); }
      else a._why = found.why || "none";
    },
    check(a) {
      need(a.to, "Who should I send it to?");
      need(a.file, "Which file should I send?");
      need(a._path, a._why === "secret" ? "That's a password, key or login file. I never send those."
        : a._why === "too_big" ? "That file is over 2 GB, WhatsApp's limit." : `I couldn't find a file called "${cut(a.file, 80)}" on this computer. Tell me its exact name or where it is.`);
    },
    detail: a => `File: ${a._name} (${human(a._size)})\nFrom: ${a._folder}\nTo: ${a.to} on WhatsApp${a.caption ? `\nWith: "${cut(a.caption, 200)}"` : ""}${a._more?.length ? `\nOther files with that name: ${a._more.join("; ")}` : ""}`,
    track: (a, r) => (r.sent ? { via: "whatsapp", to: r.to, text: `[file] ${a._name}`, confirmed: r.sent === true } : null),
    async run(a) {
      const app = phoneApp("whatsapp");
      need(app?.desktop, "Files can only be sent from the computer they are on, and WhatsApp isn't open on a J.A.S.S.I computer right now. Nothing was sent.");
      need(!sendable(a._path), ERR.missing());
      const to = chatName(a.to);
      const r = await deviceOp("chat_send_file", { app: "whatsapp", to, path: a._path, caption: cut(a.caption, 500), send: true }, 30000, app.target);
      if (!r.ok) {
        if (ERR[r.error]) throw friendly(ERR[r.error](to));
        throw friendly(deviceSay(r.error));
      }
      const d = r.data || {};
      need(!d.options?.length, `More than one chat matches "${to}": ${(d.options || []).slice(0, 4).join(", ")}. Which one? I didn't send anything.`);
      const chat = cut(d.chat, 80) || to;
      if (!d.sent) return { say: `I put ${a._name} in your chat with ${chat} and pressed Send, but couldn't confirm it went. Please check WhatsApp.`, to: chat, sent: "unconfirmed" };
      return { say: `Sent ${a._name} to ${chat} on WhatsApp.`, to: chat, sent: true };
    },
  };
}

export function attach({ TOOLS, byName, chatName }) {
  const t = sendFileTool({ chatName });
  const i = TOOLS.findIndex(x => x.name === t.name);
  if (i >= 0) TOOLS[i] = t; else TOOLS.push(t);
  byName[t.name] = t;
  if (!rt.quiet) console.log("  [send_file] files on WhatsApp from this computer: on");
}
