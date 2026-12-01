// J.A.S.S.I Pay on Razorpay TEST mode: real Razorpay orders and payment links, never real money.
// Keys come from .env (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET). Only test keys (rzp_test_…) are used: a live key is refused,
// so nothing here can ever move real money. Without keys J.A.S.S.I Pay keeps working exactly as before (demo only).
const API = "https://api.razorpay.com/v1";
const cut = (s, n = 200) => String(s || "").slice(0, n);
const paise = rupees => Math.round(Number(rupees) * 100);

export function makeRazorpay({ keyId = "", keySecret = "", fetchImpl = globalThis.fetch, api = API } = {}) {
  keyId = String(keyId).trim(); keySecret = String(keySecret).trim();
  const live = /^rzp_live_/.test(keyId);
  const ready = /^rzp_test_/.test(keyId) && !!keySecret;
  const auth = "Basic " + Buffer.from(`${keyId}:${keySecret}`).toString("base64");

  async function rz(method, path, body) {
    if (!ready) throw Object.assign(new Error("Razorpay test keys aren't set."), { friendly: true });
    let res;
    try {
      res = await fetchImpl(api + path, { method, headers: { authorization: auth, "content-type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15000) });
    } catch { throw Object.assign(new Error("I couldn't reach Razorpay. Check the internet and try again."), { friendly: true }); }
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error("Razorpay said: " + cut(j.error?.description || `error ${res.status}`)), { friendly: true });
    return j;
  }
  const notes = (to, note) => ({ to: cut(to, 250), note: cut(note, 250), by: "J.A.S.S.I" });

  return {
    ready, live,
    // A payment under your limit: written down on Razorpay as a test order. The money comes from your J.A.S.S.I
    // allowance (our stand-in for UPI Reserve Pay, which Razorpay only opens through early access).
    order: ({ amount, to, note = "", ref }) =>
      rz("POST", "/orders", { amount: paise(amount), currency: "INR", receipt: cut(ref, 40), notes: notes(to, note) }),
    // A payment at or over your limit: a real Razorpay test payment link that you pay yourself on Razorpay's page.
    link: ({ amount, to, note = "", ref, minutes = 30 }) =>
      rz("POST", "/payment_links", { amount: paise(amount), currency: "INR", accept_partial: false,
        description: cut(`Pay ${to}${note ? " for " + note : ""}`, 2048), reference_id: cut(ref, 40),
        expire_by: Math.floor(Date.now() / 1000) + Math.max(16, minutes) * 60,   // Razorpay wants at least 15 minutes
        notify: { sms: false, email: false }, reminder_enable: false, notes: notes(to, note) }),
    linkStatus: id => rz("GET", `/payment_links/${encodeURIComponent(id)}`),
  };
}

// Watches a payment link until it is paid, cancelled or expired (checked every few seconds; Razorpay can't reach a
// server on your own computer, so J.A.S.S.I asks instead of waiting for a webhook). onDone gets the final status.
export function watchLink(rp, id, onDone, { every = 5000, until = Date.now() + 35 * 60e3 } = {}) {
  let stop = false;
  const tick = async () => {
    if (stop) return;
    let st = "";
    try { st = (await rp.linkStatus(id)).status || ""; } catch {}
    if (st === "paid" || st === "cancelled" || st === "expired") return void onDone(st);
    if (Date.now() > until) return void onDone("unknown");
    setTimeout(tick, every).unref?.();
  };
  setTimeout(tick, every).unref?.();
  return () => { stop = true; };
}
