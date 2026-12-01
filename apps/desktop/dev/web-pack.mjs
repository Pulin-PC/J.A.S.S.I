// Stages a web pack (src/web.rs): the same files build.rs puts inside the app as resources/app, plus manifest.json.
//   node dev/web-pack.mjs <repository root> <out folder> <seq> <version> <shell_min>
// The out folder gets manifest.json and app/{server,public,brain,data/demo.json,package.json,node_modules/...}.
import fs from "node:fs";
import path from "node:path";

const [root, out, seq, version, shellMin] = process.argv.slice(2);
if (!root || !out || !/^\d+$/.test(seq || "") || !version || !/^\d+\.\d+\.\d+$/.test(shellMin || "")) {
  console.error("usage: node dev/web-pack.mjs <root> <out> <seq> <version> <shell_min>");
  process.exit(2);
}
const app = path.join(out, "app");
fs.rmSync(out, { recursive: true, force: true });

const skip = new Set([".DS_Store", "node_modules"]);
function copyDir(from, to) {
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    if (skip.has(e.name)) continue;
    const a = path.join(from, e.name), b = path.join(to, e.name);
    if (e.isDirectory()) copyDir(a, b);
    else if (e.isFile()) { fs.mkdirSync(to, { recursive: true }); fs.copyFileSync(a, b); }
  }
}
for (const dir of ["server", "public", "brain"]) copyDir(path.join(root, dir), path.join(app, dir));
for (const file of ["package.json", "data/demo.json"]) {
  fs.mkdirSync(path.dirname(path.join(app, file)), { recursive: true });
  fs.copyFileSync(path.join(root, file), path.join(app, file));
}

// The packages package.json names, and whatever those need in turn (as build.rs does).
const deps = f => Object.keys(JSON.parse(fs.readFileSync(f, "utf8")).dependencies || {});
const todo = deps(path.join(root, "package.json")), done = new Set();
while (todo.length) {
  const name = todo.pop();
  if (done.has(name)) continue;
  done.add(name);
  const from = path.join(root, "node_modules", name);
  if (!fs.existsSync(path.join(from, "package.json"))) { console.error(`node_modules/${name} is missing: run npm ci`); process.exit(1); }
  copyDir(from, path.join(app, "node_modules", name));
  todo.push(...deps(path.join(from, "package.json")));
}

fs.writeFileSync(path.join(out, "manifest.json"), JSON.stringify({ kind: "jassi-web", seq: +seq, version, shell_min: shellMin }, null, 2) + "\n");
console.log(`staged ${done.size} packages`);
