// J.A.S.S.I's own Code Mode isolate (server/isolate.js): it works, it stays inside its walls, and it stops.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execute, normalize } from "../server/isolate.js";
import { schemaToType, declare } from "../server/types.js";

const seen = [];
const P = {
  demo: {
    add: async a => (seen.push(a), a.x + a.y),
    boom: async () => { throw new Error("nope"); },
    big: async () => "x".repeat(200000),
    slow: async () => new Promise(r => setTimeout(() => r("late"), 300)),
  },
};
const run = (code, opts) => execute(code, P, opts);

test("runs a script: calls, return value, done(), console.log", async () => {
  const r = await run('const s = await demo.add({ x: 2, y: 3 }); console.log("sum", s, { s }); return done("sum is " + s);');
  assert.equal(r.say, "sum is 5");
  assert.deepEqual(r.logs, ['sum 5 {"s":5}']);
  assert.equal(r.calls, 1);
  assert.equal(r.error, undefined);
});

test("accepts an async arrow function, a plain body, and code fences", async () => {
  assert.deepEqual((await run("async () => { return { a: await demo.add({ x: 1, y: 1 }) }; }")).result, { a: 2 });
  assert.deepEqual((await run("async function () { return 7; }")).result, 7);
  assert.equal((await run("```js\nreturn 3;\n```")).result, 3);
  assert.equal(normalize("return 1"), "(async () => {\nreturn 1\n})");
});

test("parallel calls and tool errors behave like normal promises", async () => {
  assert.deepEqual((await run("return await Promise.all([1, 2, 3].map(i => demo.add({ x: i, y: i })));")).result, [2, 4, 6]);
  assert.equal((await run('try { await demo.boom(); } catch (e) { return "caught: " + e.message; }')).result, "caught: nope");
});

test("nothing from the outside world is inside", async () => {
  const r = await run('return [typeof fetch, typeof setTimeout, typeof require, typeof process, typeof WebAssembly, typeof __host, typeof __log, typeof globalThis.constructor.constructor("return this")().fetch];');
  assert.deepEqual(r.result, Array(8).fill("undefined"));
  assert.match((await run("return await secret.read({});")).error, /secret/);
  assert.match((await run("return await demo.nothere({});")).error, /has no nothere/);
  assert.match((await run('return await demo["__proto__"]({});')).error, /has no/);
});

test("stops endless loops, runaway memory and recursion, and keeps working afterwards", async () => {
  assert.match((await run("while (true) {}", { sliceMs: 60000 })).error, /too long without waiting/);   // stopped by the tick budget alone
  assert.match((await run("for (;;) { await demo.add({ x: 1, y: 1 }); for (let i = 0; i < 3e5; i++); }", { sliceMs: 60000, maxCalls: 1e6 })).error, /too long|Too many/);
  assert.equal((await run("let s = 0; for (let i = 0; i < 1e5; i++) s += i; return s;")).result, 4999950000);   // ordinary work is fine
  assert.match((await run('const a = []; while (true) a.push("x".repeat(1e6));', { memoryBytes: 8 * 1024 * 1024, sliceTicks: 1e9, totalTicks: 1e9 })).error, /memory/);
  assert.match((await run("const f = n => f(n + 1); return f(0);")).error, /stack|deep/i);
  assert.equal((await run("return await demo.add({ x: 1, y: 2 });")).result, 3);   // a fresh engine after a crash
});

test("total time limit, call limit, size limits", async () => {
  assert.match((await run("await demo.slow({}); return 1;", { totalMs: 100 })).error, /too long/);
  assert.match((await run("for (let i = 0; i < 70; i++) await demo.add({ x: i, y: 0 });")).error, /Too many calls/);
  const big = await run("const b = await demo.big({}); return b.truncated ? b.start.length : -1;");
  assert.ok(big.result > 0 && big.result < 60000);
  assert.match((await run('await demo.add({ x: "y".repeat(150000), y: 1 });')).error, /too big/);
  assert.match((await run("x".repeat(60000))).error, /too long/);
});

test("a call that comes in after the script finished is refused", async () => {
  const before = seen.length;
  const r = await run("demo.slow({}).then(() => demo.add({ x: 9, y: 9 })); return 1;");
  assert.equal(r.result, 1);
  await new Promise(res => setTimeout(res, 500));
  assert.equal(seen.length, before);   // the late add never reached the host
});

test("typed API from JSON schemas", () => {
  assert.equal(schemaToType({ type: "string", enum: ["a", "b"] }), '"a" | "b"');
  assert.match(schemaToType({ type: "object", properties: { code: { type: "string", description: "Python" }, n: { type: "number" } }, required: ["code"] }), /code: string;[\s\S]*n\?: number;/);
  const d = declare({ blender: [{ name: "run_python", description: "Run Python", inputSchema: { type: "object", properties: { code: { type: "string" } }, required: ["code"] } }] });
  assert.match(d, /declare const blender: \{[\s\S]*run_python\(args: \{[\s\S]*code: string;[\s\S]*\}\): Promise<Result>;/);
});
