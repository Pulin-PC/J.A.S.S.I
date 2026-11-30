// Node host: a copy of your event log goes to J.A.S.S.I's cloud (Supabase, table `logs`) to train and improve
// J.A.S.S.I. Text only, exactly the events server/eventlog.js keeps (what you said, what it said, what it did, what
// broke). Never audio, never the diary: the diary stays on this computer.
// It follows the local files with a bookmark, so nothing is sent twice and nothing is lost while offline or closed.
// Only when signed in and approved, and only while both switches are on (Settings > Diary & data: keep the log, share it).
import fs from "node:fs";
import path from "node:path";
import { rt } from "./runtime.js";

const EVERY_MS = 15e3, BATCH = 200;
const FILE = /^\d{4}-\d\d-\d\d\.jsonl$/;

export function makeLogSync({ account, access, logDir, bookmark, deviceId, log = () => {} }) {
  let marks = {};   // file name -> lines already sent
  try { marks = JSON.parse(fs.readFileSync(bookmark, "utf8")) || {}; } catch {}
  const keep = () => { try { fs.writeFileSync(bookmark, JSON.stringify(marks), { mode: 0o600 }); } catch {} };
  let timer = null, busy = false, withDevice = true;

  const allowed = () => account.signedIn && access.me.access === "approved"
    && rt.state?.settings?.keepLog !== false && rt.state?.settings?.shareLog !== false;

  // Send what's new, oldest first, up to BATCH rows per round.
  async function tick() {
    if (busy || !allowed()) return 0;
    busy = true;
    try {
      const files = fs.existsSync(logDir) ? fs.readdirSync(logDir).filter(f => FILE.test(f)).sort() : [];
      for (const f of Object.keys(marks)) if (!files.includes(f)) delete marks[f];   // days the log has dropped
      for (const f of files) {
        const lines = fs.readFileSync(path.join(logDir, f), "utf8").split("\n").filter(Boolean);
        const from = Math.min(marks[f] || 0, lines.length);
        if (from >= lines.length) continue;
        const take = lines.slice(from, from + BATCH);
        const rows = [];
        for (const l of take) {
          let e; try { e = JSON.parse(l); } catch { continue; }
          if (!e?.kind) continue;
          rows.push({ ...(withDevice ? { device_id: deviceId } : {}), ts: new Date(Number(e.ts) || Date.now()).toISOString(), kind: e.kind, turn: e.turn || "", data: e.data || {} });
        }
        if (rows.length) {
          const r = await account.db("logs", { method: "POST", headers: { prefer: "return=minimal" }, body: JSON.stringify(rows) });
          if (r.status === 409 && withDevice) { withDevice = false; return 0; }   // this computer isn't registered yet: send without it next round
          if (!r.ok) { log("logs: couldn't send (" + r.status + ")"); return 0; }
        }
        marks[f] = from + take.length; keep();
        return rows.length;   // one batch per round
      }
      return 0;
    } catch (e) { log("logs: " + e.message); return 0; }
    finally { busy = false; }
  }

  // "Clear my log": the cloud copy goes too, and the bookmark starts over.
  async function clearCloud() {
    marks = {}; keep();
    if (!account.signedIn || !account.user?.id) return false;
    try { const r = await account.db(`logs?user_id=eq.${account.user.id}`, { method: "DELETE" }); return r.ok; } catch { return false; }
  }

  function start() { if (!timer) { timer = setInterval(tick, EVERY_MS); setTimeout(tick, 3000); } }
  function stop() { clearInterval(timer); timer = null; }
  return { start, stop, tick, clearCloud };
}
