// Product research: the brain searches the web and reads real reviews, then hands over one structured report.
// The report is only shown when its sources are real web pages that open: no unsupported opinions.
import { rt } from "./runtime.js";

const friendly = msg => Object.assign(new Error(msg), { friendly: true });
const need = (cond, msg) => { if (!cond) throw friendly(msg); };
const cut = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const S = (props, required = []) => ({ type: "object", properties: props, required });
const str = d => ({ type: "string", description: d });
const list = (v, n, len) => (Array.isArray(v) ? v : []).map(x => cut(x, len)).filter(Boolean).slice(0, n);
const VERDICT = { buy: "Worth buying", consider: "Worth it for some", skip: "Not worth it", unclear: "Not enough evidence" };

// A public web address, nothing on this computer or a home network.
export function publicUrl(u) {
  try {
    const x = new URL(String(u || "").trim());
    const h = x.hostname.toLowerCase();
    if (!/^https?:$/.test(x.protocol) || x.username || x.password) return null;
    if (!h.includes(".") || /^[\d.]+$/.test(h) || h.startsWith("[") || /(^|\.)(localhost|local|internal|lan|home|test|invalid|example)$/.test(h) || /(^|\.)example\.(com|org|net)$/.test(h)) return null;
    return x;
  } catch { return null; }
}
// Does the page exist? Shops often refuse robots (403, 429, 503): that still means the page is there.
async function opens(url) {
  const get = rt.fetchPage || fetch;
  try {
    const res = await get(url, { redirect: "follow", signal: AbortSignal.timeout(7000), headers: { "user-agent": "Mozilla/5.0 (compatible; JASSI-link-check)", accept: "text/html" } });
    res.body?.cancel?.().catch?.(() => {});
    return res.ok || [401, 403, 405, 406, 429, 503, 999].includes(res.status);
  } catch (e) { return e?.name === "TimeoutError"; }
}

export const researchTools = () => [{
  name: "show_report", kind: "read", app: "browser",
  description: "Show the user a product research report. Call it ONCE, after searching the web for real reviews. Every fact must come from pages you actually found: give each source's exact URL. At least 2 different websites. Ratings only when a source states them, each with that source's URL. If evidence is thin, use verdict 'unclear'.",
  inputSchema: S({
    product: str("the product"), verdict: str("buy | consider | skip | unclear"), summary: str("two or three sentences: the unbiased verdict and who it suits"),
    ratings: { type: "array", description: "[{ source, rating, outOf, count, url }]", items: { type: "object" } },
    positives: { type: "array", items: { type: "string" }, description: "what real customers praise" },
    complaints: { type: "array", items: { type: "string" }, description: "common complaints" },
    experiences: { type: "array", items: { type: "string" }, description: "specific customer experiences reported" },
    price: str("price seen, with where"), sources: { type: "array", description: "[{ title, url }]", items: { type: "object" } },
  }, ["product", "verdict", "summary", "sources"]),
  title: a => `Research: ${cut(a.product, 60)}`,
  check(a) {
    need(cut(a.product, 80), "Which product?");
    need(VERDICT[a.verdict], "The verdict must be buy, consider, skip or unclear.");
    need(cut(a.summary, 800), "Give the verdict in two or three sentences.");
    need(list(a.positives, 8, 200).length || list(a.complaints, 8, 200).length || a.verdict === "unclear", "List what customers praise and complain about.");
    const hosts = new Set((Array.isArray(a.sources) ? a.sources : []).map(s => publicUrl(s?.url)?.hostname.replace(/^www\./, "")).filter(Boolean));
    need(hosts.size >= 2, "A report needs sources from at least 2 different websites, with their full web addresses. Search more.");
  },
  async run(a) {
    const given = a.sources.map(s => ({ title: cut(s?.title, 140), url: publicUrl(s?.url)?.href })).filter(s => s.url);
    const unique = [...new Map(given.map(s => [s.url, s])).values()].slice(0, 10);
    const ok = await Promise.all(unique.map(s => opens(s.url)));
    const sources = unique.filter((_, i) => ok[i]).map(s => ({ ...s, title: s.title || new URL(s.url).hostname }));
    const hosts = new Set(sources.map(s => new URL(s.url).hostname.replace(/^www\./, "")));
    need(hosts.size >= 2, `Only ${sources.length} of those sources opened (${unique.filter((_, i) => !ok[i]).map(s => s.url).join(", ")} didn't). Use real pages you found by searching, then call show_report again.`);
    const real = new Set(sources.map(s => s.url));
    const ratings = (Array.isArray(a.ratings) ? a.ratings : []).map(r => ({ source: cut(r?.source, 60), rating: Number(r?.rating), outOf: Number(r?.outOf) || 5, count: Number(r?.count) || 0, url: publicUrl(r?.url)?.href }))
      .filter(r => r.source && r.url && real.has(r.url) && r.rating > 0 && r.rating <= r.outOf).slice(0, 8);
    const report = { id: "rp_" + Date.now().toString(36), product: cut(a.product, 120), verdict: a.verdict, verdictSay: VERDICT[a.verdict], summary: cut(a.summary, 800),
      ratings, positives: list(a.positives, 8, 240), complaints: list(a.complaints, 8, 240), experiences: list(a.experiences, 6, 300), price: cut(a.price, 120), sources, at: Date.now() };
    if (rt.brainCtx) rt.brainCtx.report = report;
    rt.state.report = report; rt.save();
    rt.bus.emit("report", report);
    return { say: `${report.verdictSay}: ${report.summary} The report with ${sources.length} sources is on screen.`, report };
  },
}];
