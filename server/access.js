// Node host: who may use J.A.S.S.I's shared services (the phone link, the hosted voice), seen from this computer.
// Everyone sees their own state (approved / waiting / refused). The owner also gets every new sign-in as a request
// in their J.A.S.S.I app, and says yes or no here. The decision itself is the database's (public.decide_access):
// it only works for the owner, whatever this computer sends.
import { rt } from "./runtime.js";

const POLL_MS = 20e3;

export function makeAccess({ account, log = () => {} }) {
  let me = { access: "none", owner: false }, pending = [], timer = null, lastKey = "";
  const rpc = async (fn, body = {}) => {
    const r = await account.db("rpc/" + fn, { method: "POST", body: JSON.stringify(body) });
    if (!r.ok) throw Object.assign(new Error(fn + " " + r.status), { status: r.status });
    return r.json();
  };
  async function check() {
    if (!account.signedIn) { me = { access: "none", owner: false }; pending = []; return; }
    try {
      const [access, owner] = await Promise.all([rpc("my_access"), rpc("is_owner")]);
      me = { access: String(access), owner: owner === true };
      if (!me.owner) { pending = []; return; }
      const r = await account.db("access_requests?status=eq.pending&select=user_id,email,name,picture,requested_at&order=requested_at.asc");
      pending = r.ok ? await r.json() : pending;
      const key = pending.map(p => p.user_id).join(",");
      if (key !== lastKey) {
        const fresh = pending.filter(p => !lastKey.split(",").includes(p.user_id));
        lastKey = key;
        rt.bus?.emit("access", { pending: pending.length, fresh: fresh.map(p => ({ name: p.name, email: p.email })) });
      }
    } catch (e) { log("access: " + e.message); }
  }
  function start() { if (timer) return; check(); timer = setInterval(check, POLL_MS); }
  function stop() { clearInterval(timer); timer = null; me = { access: "none", owner: false }; pending = []; lastKey = ""; }

  async function list() {
    await check();
    if (!me.owner) return { ...me, pending: [], decided: [] };
    const r = await account.db("access_requests?status=neq.pending&select=user_id,email,name,status,decided_at&order=decided_at.desc&limit=20");
    const mine = account.user?.id;
    return { ...me, pending, decided: (r.ok ? await r.json() : []).filter(p => p.user_id !== mine) };   // never yourself
  }
  async function decide(userId, approve) {
    if (!/^[0-9a-f-]{36}$/.test(String(userId || ""))) return { ok: false, say: "That request isn't valid." };
    const ok = await rpc("decide_access", { p_user: userId, p_approve: !!approve }).catch(() => false);
    await check();
    return ok === true ? { ok: true, say: approve ? "Approved. They can use J.A.S.S.I's phone link and voice now." : "Refused." } : { ok: false, say: "Only the owner can decide, and only on someone else's request." };
  }
  return { start, stop, check, list, decide, get me() { return me; }, get pending() { return pending.length; } };
}
