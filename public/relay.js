// The phone app (Android) carries these screens inside itself and has no J.A.S.S.I server next to it: J.A.S.S.I runs
// on the person's own computer. Every /api call from the page goes to that computer through the app
// (jassiNative.relayCall, which uses the Supabase relay), and live events arrive by asking again and again
// (/api/events/poll) instead of an open line. Everywhere else (the computer's own window, a browser) this file
// does nothing and the page talks to its server directly, exactly as before.
// Load this first: it has to be in place before any other module calls fetch().
const n = typeof window === "undefined" ? null : window.jassiNative;
export const RELAY = !!(n && n.contract === 1 && n.relay === true && typeof n.relayCall === "function");

if (RELAY) {
  const realFetch = window.fetch.bind(window);
  const ours = url => {
    try { const u = new URL(url, location.href); return u.origin === location.origin && u.pathname.startsWith("/api/") ? u : null; } catch { return null; }
  };

  // fetch("/api/…") -> the computer, through the app. Everything else (the page's own files) as normal.
  window.fetch = async (input, init = {}) => {
    const req = input instanceof Request ? input : null;
    const u = ours(req ? req.url : input);
    if (!u) return realFetch(input, init);
    const method = String(init.method || req?.method || "GET").toUpperCase();
    const headers = {};
    new Headers(req?.headers || {}).forEach((v, k) => { headers[k] = v; });
    new Headers(init.headers || {}).forEach((v, k) => { headers[k] = v; });
    let body = "";
    if (method !== "GET" && method !== "HEAD") {
      const b = init.body ?? (req ? await req.text() : "");
      if (b instanceof Blob || b instanceof ArrayBuffer || ArrayBuffer.isView(b))
        return new Response('{"ok":false,"error":"unsupported"}', { status: 501, headers: { "content-type": "application/json" } });   // audio never goes over the relay
      body = typeof b === "string" ? b : b == null ? "" : String(b);
    }
    let r;
    try { r = await n.relayCall({ method, path: u.pathname + u.search, headers, body }); }
    catch { r = { status: 503, type: "application/json", body: '{"error":"offline","say":"No internet connection."}' }; }
    const status = Number(r?.status) || 502;
    return new Response(status === 204 ? null : String(r?.body ?? ""), { status, headers: { "content-type": String(r?.type || "application/json") } });
  };

  // new EventSource("/api/events?…") -> the same events, fetched in turns from the computer.
  const RealES = window.EventSource;
  class RelayEvents extends EventTarget {
    constructor(url) {
      super();
      const u = ours(url);
      if (!u) return new RealES(url);
      this.url = url; this.readyState = 0; this.onerror = null; this.onopen = null;
      this._q = new URLSearchParams(u.search); this._cursor = 0; this._closed = false; this._fails = 0;
      this._loop();
    }
      close() { this._closed = true; this.readyState = 2; }
    _fire(type, data) {
      const e = new MessageEvent(type, { data: typeof data === "string" ? data : JSON.stringify(data) });
      this.dispatchEvent(e);
      if (type === "message") this.onmessage?.(e);
    }
    async _loop() {
      let first = true;
      while (!this._closed) {
        const q = new URLSearchParams(this._q); q.set("cursor", String(this._cursor)); q.set("wait", first ? "0" : "25");
        let ok = false;
        try {
          const r = await n.relayCall({ method: "GET", path: "/api/events/poll?" + q, headers: {}, body: "" });
          if (this._closed) return;
          if (Number(r?.status) === 200) {
            const j = JSON.parse(r.body || "{}");
            ok = true;
            if (this.readyState !== 1) { this.readyState = 1; this.onopen?.(new Event("open")); this._fire("hello", { at: Date.now() }); }
            this._cursor = Number(j.cursor) || this._cursor;
            for (const ev of j.events || []) this._fire(ev.type, ev.data);
          }
        } catch {}
        if (this._closed) return;
        first = false;
        if (ok) { this._fails = 0; continue; }
        this.readyState = 0; this.onerror?.(new Event("error"));
        await new Promise(res => setTimeout(res, Math.min(30000, 1000 * 2 ** Math.min(5, this._fails++))));
      }
    }
  }
  window.EventSource = RelayEvents;
}
