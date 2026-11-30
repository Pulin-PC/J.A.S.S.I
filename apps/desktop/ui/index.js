// The start screen: wait for J.A.S.S.I on this computer to start, then go there. If it can't, say why in plain words.
const wait = document.getElementById("wait");
const off = document.getElementById("off");
const WORDS = {
  no_node: ["J.A.S.S.I needs Node.js.", "Install Node.js 20 or newer from nodejs.org. J.A.S.S.I opens by itself once it is there."],
  failed: ["J.A.S.S.I couldn't start.", "Try again in a moment. If this keeps happening, restart your computer."],
  offline: ["Can't reach J.A.S.S.I.", "Check your internet."],
};
let timer = 0;
let run = 0;

function show(why) {
  clearTimeout(timer);
  wait.hidden = !!why;
  off.hidden = !why;
  if (!why) return;
  const [what, how] = WORDS[why] || WORDS.failed;
  document.getElementById("what").textContent = what;
  document.getElementById("how").textContent = how;
}

async function ask() {
  try { return (await window.__TAURI_INTERNALS__.invoke("shell_connect")) || {}; } catch (e) { return {}; }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Keeps asking while the server is starting. Once a problem shows it still asks, quietly, so the page opens
// by itself when the problem goes away (Node.js got installed, the server came back).
async function connect() {
  const mine = ++run;
  show("");
  for (let asked = 0; mine === run; asked++) {
    const r = await ask();
    if (mine !== run) return;
    if (r.ok === true) { timer = setTimeout(() => show("failed"), 15000); return; } // still on this screen: the page never arrived
    if (r.error !== "starting" || asked > 150) show(r.error === "starting" ? "failed" : r.error);
    await sleep(off.hidden ? 200 : 2000);
  }
}

document.getElementById("retry").addEventListener("click", connect);
const said = location.hash.slice(1);
if (WORDS[said]) show(said); else connect(); // sent back here because the page never arrived: wait for "Try again"
