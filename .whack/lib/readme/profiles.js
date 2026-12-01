// Project types and the README sections each one needs. The README's structure follows the project's identity.
export const PROFILES = {
  "ai-ml": {
    label: "AI / ML project",
    sections: ["Overview", "Problem", "Model & Approach", "Datasets", "Training", "Evaluation & Metrics", "Inference / Usage", "Results", "Tech Stack", "Setup", "Limitations & Next Steps"],
  },
  "ai-agent": {
    label: "AI assistant / agent",
    sections: ["Overview", "Problem", "What It Can Do", "How It Works", "Tools & Integrations", "Safety & Guardrails", "Architecture", "Tech Stack", "Setup", "Usage Examples", "Limitations & Next Steps"],
  },
  fintech: {
    label: "Fintech project",
    sections: ["Overview", "Financial Use Case", "Transaction Workflow", "Security & Compliance", "Payment & Banking Integrations", "Architecture", "Tech Stack", "Setup", "API Reference", "Risks & Limitations"],
  },
  "web-app": {
    label: "Web application",
    sections: ["Overview", "Problem", "Features", "Architecture", "Tech Stack", "Installation", "Usage", "Configuration", "Deployment", "API Endpoints"],
  },
  "mobile-app": {
    label: "Mobile / desktop app",
    sections: ["Overview", "Problem", "Features", "Supported Platforms", "Architecture", "Tech Stack", "Build & Run", "Permissions & Privacy", "Releases"],
  },
  "dev-tool": {
    label: "Developer tool",
    sections: ["Overview", "Installation", "Quick Start", "Commands", "Configuration", "Integrations", "How It Works", "Contributing"],
  },
  library: {
    label: "Library / SDK",
    sections: ["Overview", "Installation", "Quick Start", "API", "Examples", "Compatibility", "Contributing"],
  },
  game: {
    label: "Game",
    sections: ["Overview", "Gameplay", "Controls", "Features", "Tech Stack", "Build & Run", "Assets & Credits"],
  },
  "iot-hardware": {
    label: "IoT / hardware project",
    sections: ["Overview", "Problem", "Hardware", "Wiring / Circuit", "Firmware", "Software & Dashboard", "Setup", "Usage", "Limitations"],
  },
  "data-analytics": {
    label: "Data / analytics project",
    sections: ["Overview", "Question / Problem", "Data Sources", "Pipeline", "Analysis & Findings", "Dashboards", "Tech Stack", "Reproduce"],
  },
  web3: {
    label: "Blockchain / Web3 project",
    sections: ["Overview", "Problem", "Smart Contracts", "On-chain / Off-chain Flow", "Security", "Tech Stack", "Setup & Deployment", "Usage"],
  },
};
export const PROFILE_KEYS = Object.keys(PROFILES);

const has = (facts, ...labels) => labels.some(l => facts.tech.includes(l));
const text = facts => [facts.description, facts.problem, facts.readme?.slice(0, 6000), facts.deps.join(" "), facts.files.slice(0, 800).join(" ")].filter(Boolean).join(" ").toLowerCase();

// Offline guess: score each profile from technologies, files and words
export function detectProfile(facts) {
  const t = text(facts);
  const count = re => (t.match(re) || []).length;
  const s = Object.fromEntries(PROFILE_KEYS.map(k => [k, 0]));
  if (has(facts, "PyTorch", "TensorFlow", "Keras", "scikit-learn", "Hugging Face Transformers", "XGBoost", "LightGBM", "YOLO (Ultralytics)")) s["ai-ml"] += 6;
  if (facts.has.notebooks) s["ai-ml"] += 3;
  s["ai-ml"] += Math.min(6, count(/\b(dataset|training|accuracy|f1|precision|recall|epoch|model weights|classification|regression|neural)\b/g));
  if (has(facts, "Claude API", "OpenAI API", "MCP", "LangChain", "LlamaIndex")) s["ai-agent"] += 5;
  s["ai-agent"] += Math.min(8, count(/\b(agent|assistant|mcp|tool call|tools?|llm|prompt|voice|copilot|jarvis)\b/g) / 2);
  if (has(facts, "Stripe", "Razorpay", "Plaid")) s.fintech += 6;
  s.fintech += Math.min(8, count(/\b(payment|upi|transaction|ledger|wallet|bank|loan|credit|kyc|invoice|fraud|budget|expense|finance|fintech)\b/g) / 2);
  if (has(facts, "React", "Next.js", "Vue", "Svelte", "Angular", "Express", "Fastify", "Hono", "Django", "Flask", "FastAPI", "Cloudflare Workers")) s["web-app"] += 4;
  if (facts.files.some(f => /\.html$/.test(f))) s["web-app"] += 1;
  if (has(facts, "React Native", "Expo", "Android", "iOS / Xcode", "Tauri", "Electron") || facts.manifests["pubspec.yaml"]) s["mobile-app"] += 4;
  if (facts.manifests["package.json"]?.bin || has(facts, "CLI framework")) s["dev-tool"] += 5;
  s["dev-tool"] += Math.min(5, count(/\b(cli|command[- ]line|git hook|pre-commit|github action|developer tool|plugin|linter|workflow)\b/g) / 2);
  if (facts.files.some(f => /(^|\/)(src\/)?index\.(d\.ts|ts|js)$/.test(f)) && !s["web-app"] && !facts.files.some(f => /\.html$/.test(f))) s.library += 2;
  if (has(facts, "Unity", "Phaser", "Pygame") || facts.manifests["project.godot"]) s.game += 7;
  if (facts.manifests["platformio.ini"] || facts.files.some(f => /\.ino$/.test(f))) s["iot-hardware"] += 7;
  s["iot-hardware"] += Math.min(4, count(/\b(esp32|arduino|raspberry|sensor|mqtt|firmware|iot)\b/g));
  if (has(facts, "pandas", "Streamlit") && !s["ai-ml"]) s["data-analytics"] += 3;
  if (has(facts, "Web3", "Smart contracts") || facts.files.some(f => /\.sol$/.test(f))) s.web3 += 7;
  const ranked = Object.entries(s).sort((a, b) => b[1] - a[1]);
  return { profile: ranked[0][1] > 0 ? ranked[0][0] : "web-app", scores: Object.fromEntries(ranked.filter(([, v]) => v > 0)) };
}
