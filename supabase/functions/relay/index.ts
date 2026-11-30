// The relay: a phone asks, its owner's computer answers. This function runs none of J.A.S.S.I's own code.
// It writes the phone's request as one row (locked to that person by the database), waits for the computer to
// write the answer into the same row, and hands it back. Every database call here is made AS THE CALLER
// (their own sign-in token), so the database's row rules decide what they may touch; this function has no
// special powers of its own.
//   POST /relay            { method, path, headers?, body?, wait? }  -> the computer's answer, or 202 { ticket }
//   GET  /relay?ticket=…   keep waiting for an answer that wasn't ready
const SB = Deno.env.get("SUPABASE_URL")!;
const MAX_REQUEST = 256 * 1024, MAX_WAIT = 110, ONLINE_MS = 90_000, STALE_MS = 10 * 60_000;
const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, apikey, content-type, x-client-info",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-max-age": "86400",
};
const json = (status: number, obj: unknown) => new Response(JSON.stringify(obj), { status, headers: { ...cors, "content-type": "application/json" } });
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function db(req: Request, path: string, init: RequestInit = {}) {
  return fetch(`${SB}/rest/v1/${path}`, { ...init, headers: {
    authorization: req.headers.get("authorization") ?? "", apikey: req.headers.get("apikey") ?? "",
    "content-type": "application/json", ...(init.headers as Record<string, string> ?? {}) } });
}

// Wait for the computer's answer; when it's there, remove the row and return it.
async function waitFor(req: Request, id: string, waitSec: number) {
  const until = Date.now() + Math.max(1, Math.min(MAX_WAIT, waitSec || 100)) * 1000;
  for (let n = 0; Date.now() < until; n++) {
    const r = await db(req, `relay_calls?id=eq.${id}&select=response`);
    if (!r.ok) return json(r.status === 401 || r.status === 403 ? 401 : 502, { error: "relay_failed" });
    const rows = await r.json();
    if (!rows.length) return json(404, { error: "unknown_ticket" });
    const ans = rows[0].response;
    if (ans) {
      await db(req, `relay_calls?id=eq.${id}`, { method: "DELETE" });
      const type = typeof ans.type === "string" && !/html/i.test(ans.type) ? ans.type : "application/json";
      const status = Number.isInteger(ans.status) && ans.status >= 200 && ans.status < 600 ? ans.status : 200;
      const empty = status === 204 || status === 205 || status === 304;   // these may not carry a body at all
      return new Response(empty ? null : typeof ans.body === "string" ? ans.body : JSON.stringify(ans.body ?? null),
        { status, headers: { ...cors, "content-type": type } });
    }
    await sleep(n < 20 ? 100 : n < 60 ? 250 : 500);   // quick at first, then gentler
  }
  return json(202, { ticket: id });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  const url = new URL(req.url);
  try {
    if (req.method === "GET") {
      const id = url.searchParams.get("ticket") ?? "";
      if (!UUID.test(id)) return json(400, { error: "bad_ticket" });
      return await waitFor(req, id, Number(url.searchParams.get("wait")));
    }
    if (req.method !== "POST") return json(405, { error: "method" });
    const text = await req.text();
    if (text.length > MAX_REQUEST) return json(413, { error: "too_large" });
    let call: Record<string, unknown>;
    try { call = JSON.parse(text); } catch { return json(400, { error: "bad_json" }); }
    const path = String(call.path ?? ""), method = String(call.method ?? "GET").toUpperCase();
    if (!path.startsWith("/api/") || !["GET", "POST"].includes(method)) return json(400, { error: "bad_call" });

    // Invite only: the phone link is for people on the invite list or approved by the owner.
    const acc = await db(req, "rpc/my_access", { method: "POST", body: "{}" });
    if (acc.status === 401 || acc.status === 403) return json(401, { error: "sign_in" });
    const access = acc.ok ? await acc.json() : "none";
    if (access !== "approved") return json(403, { error: "not_approved", status: access,
      say: access === "denied" ? "The owner of J.A.S.S.I said no to this account." : "Your account is waiting for the owner's approval. You'll get in as soon as they say yes." });

    // Is this person's computer on? (It checks in every half minute.) If not, say so at once instead of hanging.
    const since = new Date(Date.now() - ONLINE_MS).toISOString();
    const on = await db(req, `devices?kind=eq.computer&last_seen=gt.${encodeURIComponent(since)}&select=id&limit=1`);
    if (on.status === 401 || on.status === 403) return json(401, { error: "sign_in" });
    if (!on.ok) return json(502, { error: "relay_failed" });
    if (!(await on.json()).length) return json(503, { error: "computer_offline", say: "Your computer is off or asleep. J.A.S.S.I runs there, so wake it and try again." });

    // Tidy this person's abandoned rows, then ask.
    db(req, `relay_calls?created_at=lt.${encodeURIComponent(new Date(Date.now() - STALE_MS).toISOString())}`, { method: "DELETE" }).catch(() => {});
    const headers = call.headers && typeof call.headers === "object" ? call.headers : {};
    const made = await db(req, "relay_calls?select=id", { method: "POST", headers: { prefer: "return=representation" },
      body: JSON.stringify({ request: { method, path, headers, body: typeof call.body === "string" ? call.body : "" } }) });
    if (made.status === 401 || made.status === 403) return json(401, { error: "sign_in" });
    if (!made.ok) return json(502, { error: "relay_failed" });
    const [{ id }] = await made.json();
    return await waitFor(req, id, Number(call.wait));
  } catch (_e) {
    return json(500, { error: "relay_failed" });
  }
});
