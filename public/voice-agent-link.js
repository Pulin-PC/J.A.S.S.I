// The "Live voice" button in the dashboard's top bar: opens the live voice agent (voice-agent.html).
// Its own file, so nothing in app.js changes. The page needs the microphone and WebRTC, which the app windows don't
// give a page, so inside the Mac and Windows apps it opens in the computer's own browser (on this computer's server).
// The phone apps don't have it yet: their J.A.S.S.I server is the computer, reached through the relay.
import { native } from "./native.js";

const btn = document.getElementById("btn-live");
if (btn) {
  if (native && !["macos", "windows"].includes(native.platform)) btn.hidden = true;
  btn.addEventListener("click", () => {
    const url = new URL("/voice-agent.html", location.href).href;
    if (native) native.openExternal(url);
    else window.open(url, "_blank", "noopener");
  });
}
