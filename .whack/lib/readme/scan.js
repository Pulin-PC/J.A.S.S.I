// Collect the facts about a repository that the README is written from.
import fs from "node:fs";
import path from "node:path";
import { git } from "../git.js";

const SKIP_DIR = /(^|\/)(node_modules|\.git|dist|build|out|target|vendor|\.venv|venv|__pycache__|\.next|\.wrangler|\.whack|coverage|Pods|\.gradle|DerivedData)(\/|$)/;
const LANG = {
  js: "JavaScript", mjs: "JavaScript", cjs: "JavaScript", jsx: "JavaScript", ts: "TypeScript", tsx: "TypeScript", py: "Python", ipynb: "Jupyter Notebook",
  go: "Go", rs: "Rust", java: "Java", kt: "Kotlin", swift: "Swift", m: "Objective-C", c: "C", h: "C", cpp: "C++", cc: "C++", cs: "C#", rb: "Ruby", php: "PHP",
  dart: "Dart", vue: "Vue", svelte: "Svelte", html: "HTML", css: "CSS", scss: "SCSS", sql: "SQL", sh: "Shell", lua: "Lua", r: "R", jl: "Julia", sol: "Solidity",
  ino: "Arduino", gd: "GDScript", unity: "Unity", tf: "Terraform", zig: "Zig", ex: "Elixir", scala: "Scala",
};

// dependency / file signal -> technology label
const TECH = [
  [/^(react|react-dom)$/, "React"], [/^next$/, "Next.js"], [/^vue$/, "Vue"], [/^svelte|@sveltejs\/kit$/, "Svelte"], [/^@angular\/core$/, "Angular"],
  [/^express$/, "Express"], [/^fastify$/, "Fastify"], [/^hono$/, "Hono"], [/^koa$/, "Koa"], [/^@nestjs\/core$/, "NestJS"],
  [/^wrangler$|^@cloudflare\//, "Cloudflare Workers"], [/^electron$/, "Electron"], [/^@tauri-apps\//, "Tauri"], [/^react-native$/, "React Native"], [/^expo$/, "Expo"],
  [/^vite$/, "Vite"], [/^tailwindcss$/, "Tailwind CSS"], [/^three$/, "Three.js"], [/^socket\.io/, "Socket.IO"], [/^ws$/, "WebSockets"],
  [/^@supabase\//, "Supabase"], [/^firebase(-admin)?$/, "Firebase"], [/^prisma$|^@prisma\//, "Prisma"], [/^mongoose$|^mongodb$/, "MongoDB"], [/^pg$|^postgres$/, "PostgreSQL"], [/^redis$|^ioredis$/, "Redis"],
  [/^@anthropic-ai\/sdk$|^anthropic$/, "Claude API"], [/^openai$/, "OpenAI API"], [/^@modelcontextprotocol\//, "MCP"], [/^langchain|^@langchain\//, "LangChain"], [/^llama[-_]?index/, "LlamaIndex"],
  [/^torch$|^pytorch/, "PyTorch"], [/^tensorflow/, "TensorFlow"], [/^keras$/, "Keras"], [/^scikit-learn$|^sklearn$/, "scikit-learn"], [/^transformers$/, "Hugging Face Transformers"],
  [/^xgboost$/, "XGBoost"], [/^lightgbm$/, "LightGBM"], [/^pandas$/, "pandas"], [/^numpy$/, "NumPy"], [/^opencv|^cv2$/, "OpenCV"], [/^ultralytics$/, "YOLO (Ultralytics)"],
  [/^flask$/, "Flask"], [/^django$/, "Django"], [/^fastapi$/, "FastAPI"], [/^streamlit$/, "Streamlit"], [/^gradio$/, "Gradio"],
  [/^stripe$/, "Stripe"], [/^razorpay$/, "Razorpay"], [/^plaid/, "Plaid"], [/^ethers$|^web3$|^viem$|^wagmi$/, "Web3"], [/^hardhat$|^@openzeppelin\//, "Smart contracts"],
  [/^commander$|^yargs$|^click$|^typer$|^clap$|^cobra$/, "CLI framework"], [/^jest$|^vitest$|^mocha$|^pytest$/, "Automated tests"],
  [/^quickjs/, "QuickJS sandbox"], [/^phaser$/, "Phaser"], [/^pygame$/, "Pygame"],
];

function readText(p, max = 20000) {
  try { const t = fs.readFileSync(p, "utf8"); return t.length > max ? t.slice(0, max) + "\n…(truncated)" : t; } catch { return null; }
}

function listFiles(root) {
  try { return git(["ls-files", "-co", "--exclude-standard"], { cwd: root }).split("\n").filter(f => f && !SKIP_DIR.test(f)); }
  catch {
    const out = [];
    const walk = d => { for (const e of fs.readdirSync(path.join(root, d), { withFileTypes: true })) {
      const rel = d ? `${d}/${e.name}` : e.name;
      if (SKIP_DIR.test(rel) || e.name.startsWith(".") && e.name !== ".github") continue;
      e.isDirectory() ? walk(rel) : out.push(rel);
      if (out.length > 5000) return;
    } };
    walk("");
    return out;
  }
}

export function scanRepo(root, { problemStatement } = {}) {
  const files = listFiles(root);
  const has = re => files.some(f => re.test(f));
  const languages = {};
  for (const f of files) { const l = LANG[f.split(".").pop().toLowerCase()]; if (l) languages[l] = (languages[l] || 0) + 1; }

  const deps = new Set();
  const manifests = {};
  let pkg = null;
  const pkgText = readText(path.join(root, "package.json"));
  if (pkgText) try {
    pkg = JSON.parse(pkgText);
    manifests["package.json"] = { name: pkg.name, description: pkg.description, version: pkg.version, bin: pkg.bin, main: pkg.main, scripts: pkg.scripts, engines: pkg.engines };
    for (const k of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies })) deps.add(k);
  } catch {}
  for (const [file, re] of [["requirements.txt", /^\s*([A-Za-z0-9_.\-\[\]]+)/gm], ["pyproject.toml", /^\s*"?([A-Za-z0-9_.\-]+)\s*[<>=~"]/gm], ["Pipfile", /^\s*([A-Za-z0-9_.\-]+)\s*=/gm],
    ["go.mod", /^\s*([\w.\-]+\/[\w.\-/]+)\s+v/gm], ["Cargo.toml", /^\s*([A-Za-z0-9_\-]+)\s*=/gm], ["pubspec.yaml", /^\s{2}([a-z0-9_]+):/gm], ["Gemfile", /gem\s+["']([^"']+)/g], ["composer.json", /"([a-z0-9\-]+\/[a-z0-9\-]+)"\s*:/g]]) {
    const t = readText(path.join(root, file));
    if (!t) continue;
    manifests[file] = t.slice(0, 3000);
    for (const m of t.matchAll(re)) deps.add(m[1].toLowerCase().replace(/\[.*\]$/, ""));
  }
  for (const f of ["build.gradle", "build.gradle.kts", "pom.xml", "CMakeLists.txt", "platformio.ini", "Dockerfile", "docker-compose.yml", "wrangler.jsonc", "wrangler.toml", "vercel.json", "netlify.toml", "app.json", "tauri.conf.json", "ProjectSettings/ProjectVersion.txt", "project.godot"]) {
    if (files.includes(f)) manifests[f] = (readText(path.join(root, f), 2000) || "");
  }

  const tech = new Set();
  for (const d of deps) for (const [re, label] of TECH) if (re.test(d)) tech.add(label);
  if (has(/\.ipynb$/)) tech.add("Jupyter");
  if (has(/(^|\/)Dockerfile$/)) tech.add("Docker");
  if (has(/^\.github\/workflows\//)) tech.add("GitHub Actions");
  if (has(/(^|\/)wrangler\.(jsonc?|toml)$/)) tech.add("Cloudflare Workers");
  if (has(/(^|\/)tauri\.conf\.json$/)) tech.add("Tauri");
  if (has(/(^|\/)AndroidManifest\.xml$/)) tech.add("Android");
  if (has(/\.xcodeproj\//)) tech.add("iOS / Xcode");
  if (has(/(^|\/)ProjectSettings\//)) tech.add("Unity");
  if (has(/(^|\/)supabase\/(migrations|functions)\//)) tech.add("Supabase");

  const readmeName = files.find(f => /^readme(\.md|\.markdown|\.rst|\.txt)?$/i.test(f)) || null;
  const readme = readmeName ? readText(path.join(root, readmeName), 60000) : null;

  const problem = problemStatement || ["PROBLEM_STATEMENT.md", ".whack/problem.md", "problem.md", "docs/problem.md", "docs/PROBLEM_STATEMENT.md"]
    .map(f => readText(path.join(root, f), 8000)).find(Boolean) || null;

  // A few files that show what the code does: entry points first, then the biggest source files
  const entryNames = [pkg?.main, ...(typeof pkg?.bin === "string" ? [pkg.bin] : Object.values(pkg?.bin || {})),
    "main.py", "app.py", "train.py", "src/main.ts", "src/index.ts", "src/main.js", "src/index.js", "index.js", "server/index.js", "worker/index.js", "src/App.tsx", "src/App.jsx", "main.go", "src/main.rs", "lib/main.dart"]
    .filter(Boolean).map(f => f.replace(/^\.\//, ""));
  const sourceRe = /\.(js|mjs|ts|tsx|jsx|py|go|rs|java|kt|swift|dart|rb|php|cs|cpp|c|sol)$/;
  const bySize = files.filter(f => sourceRe.test(f) && !/(test|spec|\.min\.|\.d\.ts$)/i.test(f))
    .map(f => { try { return [f, fs.statSync(path.join(root, f)).size]; } catch { return [f, 0]; } })
    .sort((a, b) => b[1] - a[1]).map(([f]) => f);
  const picks = [...new Set([...entryNames.filter(f => files.includes(f)), ...bySize])].slice(0, 6);
  const samples = picks.map(f => ({ path: f, head: (readText(path.join(root, f), 6000) || "").split("\n").slice(0, 80).join("\n") }));

  const docs = files.filter(f => /^docs\/.*\.md$/i.test(f)).slice(0, 15);
  const dirs = {};
  for (const f of files) { const top = f.includes("/") ? f.split("/")[0] + "/" : f; dirs[top] = (dirs[top] || 0) + 1; }

  return {
    root, name: pkg?.name || path.basename(root), description: pkg?.description || null,
    files, fileCount: files.length, languages, deps: [...deps].slice(0, 200), tech: [...tech], manifests, scripts: pkg?.scripts || {},
    readmeName, readme, problem, samples, docs, topLevel: dirs,
    has: { tests: has(/(^|\/)(tests?|__tests__)\/|\.(test|spec)\.[a-z]+$|_test\.(go|py)$/), docker: has(/(^|\/)Dockerfile$/), ci: has(/^\.github\/workflows\//), license: has(/^LICEN[CS]E/i), notebooks: has(/\.ipynb$/), env: has(/(^|\/)\.env\.example$/) },
    license: (readText(path.join(root, files.find(f => /^LICEN[CS]E/i.test(f)) || "LICENSE"), 400) || "").split("\n")[0].trim() || null,
  };
}
