// Code Mode's typed API: each namespace's tools as TypeScript, built from their JSON schemas, so the AI writes
// calls that fit (the same idea as Cloudflare Code Mode's generateTypes / jsonSchemaToType).
const IDENT = /^[A-Za-z_$][\w$]*$/;
const key = k => (IDENT.test(k) ? k : JSON.stringify(k));
const doc = (s, pad = "") => (s ? `${pad}/** ${String(s).replace(/\*\//g, "* /").replace(/\s+/g, " ").trim().slice(0, 300)} */\n` : "");

export function schemaToType(s, depth = 0) {
  if (!s || typeof s !== "object" || depth > 5) return "unknown";
  if (Array.isArray(s.enum) && s.enum.length) return s.enum.slice(0, 30).map(v => JSON.stringify(v)).join(" | ");
  if (s.const !== undefined) return JSON.stringify(s.const);
  const alt = s.anyOf || s.oneOf;
  if (Array.isArray(alt) && alt.length) return alt.slice(0, 8).map(x => schemaToType(x, depth + 1)).join(" | ");
  const t = Array.isArray(s.type) ? s.type : [s.type];
  const parts = t.map(type => {
    switch (type) {
      case "string": return "string";
      case "number": case "integer": return "number";
      case "boolean": return "boolean";
      case "null": return "null";
      case "array": return `Array<${schemaToType(s.items, depth + 1)}>`;
      case "object": case undefined: {
        const props = s.properties && typeof s.properties === "object" ? Object.entries(s.properties).slice(0, 40) : [];
        if (!props.length) return type === "object" || s.additionalProperties ? "Record<string, unknown>" : "unknown";
        const req = new Set(Array.isArray(s.required) ? s.required : []);
        const pad = "  ".repeat(depth + 2);
        return `{\n${props.map(([k, v]) => `${doc(v?.description, pad)}${pad}${key(k)}${req.has(k) ? "" : "?"}: ${schemaToType(v, depth + 1)};`).join("\n")}\n${"  ".repeat(depth + 1)}}`;
      }
      default: return "unknown";
    }
  });
  return parts.join(" | ");
}

/** `declare const blender: { run_python(args: {...}): Promise<Result>; ... }` for each namespace. */
export function declare(spaces) {
  const out = [`/** What every call returns. ok=false means it didn't happen; say tells why. */
type Result = { ok: boolean; say: string; result?: unknown; [key: string]: unknown };
/** End the script with what J.A.S.S.I should say. */
declare function done(say?: string): string;
/** End the script early, saying why. */
declare function stop(why: string): string;`];
  for (const [ns, tools] of Object.entries(spaces)) {
    const body = tools.map(t => `${doc(t.description, "  ")}  ${t.name}(args${t.inputSchema?.required?.length ? "" : "?"}: ${schemaToType(t.inputSchema || {}, 0)}): Promise<Result>;`).join("\n");
    out.push(`declare const ${ns}: {\n${body}\n};`);
  }
  return out.join("\n\n");
}
