// Offline classifier: works with no AI and no network. Scores each wHACKiest type from
// file paths, git status and the added/removed lines, then writes a short description.
import path from "node:path";
import { byType, TYPES } from "./categories.js";

const RX = {
  docs: /(^|\/)(docs?|documentation)\/|\.(md|mdx|rst|adoc|txt)$|(^|\/)(LICENSE|CHANGELOG|CONTRIBUTING|AUTHORS)[^/]*$/i,
  test: /(^|\/)(tests?|__tests__|spec|e2e|cypress|playwright)\/|\.(test|spec)\.[a-z]+$|_test\.(go|py)$|(^|\/)test_[^/]+\.py$|(^|\/)conftest\.py$/i,
  ui: /\.(css|scss|sass|less|styl|html?|svg|vue|svelte|jsx|tsx|xib|storyboard)$|(^|\/)(components?|ui|views?|pages|screens|styles?|themes?|layouts?|public|assets|static|res\/(layout|drawable|values))\//i,
  ml: /\.(ipynb|pt|pth|onnx|h5|pkl|safetensors|gguf)$|(^|\/)(models?|ml|ai|llm|agents?|brain|prompts?|training|inference|embeddings?|datasets?|notebooks?)\/|(train|predict|inference|model|prompt|embedding|classifier|agent)[^/]*\.[a-z]+$/i,
  exp: /(^|\/)(experiments?|prototypes?|playground|sandbox|scratch|poc|spikes?|labs?)\//i,
  config: /(^|\/)(\.whack\/|\.gitignore$|\.github|\.circleci|\.gitlab-ci\.yml|Dockerfile|docker-compose[^/]*|Makefile|tsconfig[^/]*\.json|\.eslintrc[^/]*|\.prettierrc[^/]*|wrangler\.(toml|jsonc?)|vite\.config\.[a-z]+|webpack\.config\.[a-z]+)/i,
  lock: /(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|poetry\.lock|Cargo\.lock|go\.sum|Gemfile\.lock|composer\.lock)$/,
};

const CODE = {
  ml: /\b(torch|tensorflow|keras|sklearn|scikit|transformers|huggingface|xgboost|lightgbm|onnx|embedding|fine[- ]?tun|anthropic|openai|claude|gpt-|llm|langchain|llamaindex|ollama|vector ?store|cosine|softmax|epoch|prompt|inference|model\.(fit|predict|generate))\b/i,
  perf: /\b(cache|cached|memo(ize|ized)?|useMemo|useCallback|debounce|throttle|lazy|prefetch|batch(ed|ing)?|pool(ing)?|index(ed)? on|O\(n|benchmark|perf(ormance)?|optimi[sz]e|faster|latency|warm(up)?|parallel|concurren|Promise\.all|worker_threads|WebWorker)\b/i,
  fix: /\b(fix(es|ed)?|bug|crash|broken|regression|workaround|typo|wrong|incorrect|null|undefined|NaN|edge case|race|timeout|timed out|retry|off[- ]by[- ]one|hotfix|patch|guard)\b|\?\.|\?\?|catch\s*\(|except\s+\w|rescue\b/i,
  feat: /^\+\s*(export\s+)?(async\s+)?(function\s+\w+|class\s+\w+|const\s+\w+\s*=\s*(async\s*)?\(|def\s+\w+|func\s+\w+|fn\s+\w+|public\s+\w+.*\(|(app|router)\.(get|post|put|delete|patch)\(|@(app|router)\.(get|post|route))/m,
  ui: /\b(className|style=|css|color|margin|padding|font|layout|responsive|animation|transition|hover|tooltip|modal|button|dark mode|theme|aria-|a11y|accessib)/i,
  exp: /\b(experiment(al)?|prototype|poc|proof of concept|try(ing)? out|spike|feature[_ ]?flag|TODO: remove)\b/i,
};

function addedLines(diff, file, sign = "+") {
  // added (or removed) lines of one file from a unified diff
  const start = diff.indexOf(` b/${file}\n`);
  if (start < 0) return "";
  const next = diff.indexOf("\ndiff --git ", start);
  return diff.slice(start, next < 0 ? undefined : next).split("\n").filter(l => l.startsWith(sign) && !l.startsWith(sign.repeat(3))).join("\n");
}

export function classifyRules(files, diff = "") {
  const score = Object.fromEntries(TYPES.map(t => [t, 0]));
  const groups = Object.fromEntries(TYPES.map(t => [t, []]));
  const relevant = files.filter(f => !RX.lock.test(f.path));
  const list = relevant.length ? relevant : files;

  for (const f of list) {
    const p = f.path;
    const weight = Math.max(1, Math.log2(2 + f.added + f.removed)); // big files count more, but not linearly
    const add = addedLines(diff, p);
    const s = {};
    const bump = (t, v) => { s[t] = (s[t] || 0) + v; };

    if (RX.docs.test(p)) bump("scribble", 4);
    else if (RX.test.test(p)) bump("checkpoint", 4);
    else if (RX.exp.test(p)) bump("experiment", 4);
    else if (RX.config.test(p)) bump("blueprint", 3);
    else {
      if (RX.ml.test(p)) bump("brainwave", 3);
      if (RX.ui.test(p)) bump("polish", 2.5);
      if (f.status === "R") bump("blueprint", 4);
      if (f.status === "D") bump("blueprint", 1.5);
      if (f.status === "A") bump("whack", 3);
      // a new function/class/route counts as a feature only if it did not exist before (not just edited)
      const defs = t => new Set([...t.matchAll(/(?:function|class|def|func|fn)\s+([A-Za-z_]\w*)|const\s+([A-Za-z_]\w*)\s*=\s*(?:async\s*)?\(|\.(?:get|post|put|delete|patch)\(\s*["'`]([^"'`]+)/g)].map(m => m[1] || m[2] || m[3]));
      const before = defs(addedLines(diff, p, "-"));
      const newDefs = [...defs(add)].filter(d => !before.has(d));
      if (newDefs.length && f.status !== "A") bump("whack", 3);
      if (f.status === "M" && !newDefs.length) {
        const balance = Math.min(f.added, f.removed) / Math.max(1, Math.max(f.added, f.removed));
        if (balance > 0.6 && f.added + f.removed > 40) bump("blueprint", 2); // big rewrite of similar size
        if (f.added + f.removed <= 12) bump("unbreak", 1.5); // tiny edits are usually fixes
        if (f.added > f.removed * 3 && f.added > 15) bump("whack", 1.5);
      }
      if (CODE.ml.test(add)) bump("brainwave", 2.5);
      if (CODE.perf.test(add)) bump("tune", 2);
      if (CODE.fix.test(add)) bump("unbreak", 1.5);
      if (newDefs.length && f.status === "A") bump("whack", 1.5);
      if (CODE.ui.test(add) && RX.ui.test(p)) bump("polish", 1);
      if (CODE.exp.test(add)) bump("experiment", 2);
    }
    let best = null;
    for (const [t, v] of Object.entries(s)) {
      score[t] += v * weight;
      if (!best || v > s[best]) best = t;
    }
    if (best) groups[best].push(f.path);
  }

  const ranked = TYPES.map(t => ({ type: t, score: +score[t].toFixed(2) })).filter(r => r.score > 0).sort((a, b) => b.score - a.score);
  if (!ranked.length) ranked.push({ type: "blueprint", score: 0.1 });
  const top = ranked[0];
  const total = ranked.reduce((a, r) => a + r.score, 0);
  const secondary = ranked.slice(1).filter(r => r.score >= top.score * 0.45).map(r => r.type);
  const confidence = +(top.score / total).toFixed(2);
  const separate = Object.entries(groups).filter(([, g]) => g.length).map(([type, paths]) => ({ type, paths, description: describe(type, paths, list, diff) }));

  return {
    type: top.type,
    description: describe(top.type, groups[top.type].length ? groups[top.type] : list.map(f => f.path), list, diff),
    secondary,
    confidence,
    ranked,
    // Different kinds of change in different files: offer to split the commit
    split: separate.length > 1 && secondary.length ? separate : null,
    source: "rules",
  };
}

// Pick the most telling name in the change: a new function/class/route, else the main file
function describe(type, paths, files, diff) {
  const verb = byType[type].verb;
  const main = files.filter(f => paths.includes(f.path)).sort((a, b) => b.added + b.removed - (a.added + a.removed))[0] || files[0];
  if (!main) return `${verb} project files`;
  const add = addedLines(diff, main.path);
  const sym = add.match(/^\+\s*(?:export\s+)?(?:async\s+)?(?:function|class|def|func|fn)\s+([A-Za-z_]\w*)/m)
    || add.match(/^\+\s*(?:export\s+)?const\s+([A-Za-z_]\w*)\s*=\s*(?:async\s*)?\(/m);
  const route = add.match(/(?:app|router)\.(get|post|put|delete|patch)\(\s*["'`]([^"'`]+)/);
  const where = main.path.split("/").slice(-2).join("/");
  const name = path.basename(main.path).replace(/\.[^.]+$/, "");
  let what;
  const group = files.filter(f => paths.includes(f.path));
  const top = [...new Set(group.map(f => f.path.includes("/") ? f.path.split("/")[0] + "/" : f.path))];
  if (group.length >= 4 && top.length <= 3) { // many files: name the folders, not one random file
    const mostlyNew = group.filter(f => f.status === "A").length > group.length / 2;
    return `${mostlyNew ? "add" : verb} ${top.join(", ")} (${group.length} files)`.slice(0, 72);
  }
  if (type === "scribble") what = `${verb} ${name === "README" ? "README" : where}`;
  else if (type === "checkpoint") what = `add tests for ${name.replace(/[._-]?(test|spec)$/i, "").replace(/^test_/, "")}`;
  else if (main.status === "R") what = `move ${main.oldPath} to ${main.path}`;
  else if (main.status === "D" && type === "blueprint") what = `remove ${where}`;
  else if (route) what = `${verb} ${route[1].toUpperCase()} ${route[2]} route`;
  else if (sym) what = `${verb} ${sym[1]} in ${where}`;
  else what = `${verb} ${where}`;
  const more = paths.length > 1 ? ` (+${paths.length - 1} file${paths.length > 2 ? "s" : ""})` : "";
  return (what + more).slice(0, 72);
}
