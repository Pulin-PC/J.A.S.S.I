// Working the real apps on the user's phone (the J.A.S.S.I Android app), end to end:
// open a link inside the app that owns it, send a message and check it went, play a song or a video,
// add groceries to a cart, play / pause / skip, volume.
//
// Safety: every flow here runs only after its tool passed the guard (tools.js call()). Inside a flow the server
// checks the screen itself before each tap: the right app is in front, the box holds exactly the approved text,
// the button says exactly what the flow expects, and nothing it taps can spend money. Locked apps never take part.
import { rt } from "./runtime.js";
import { deviceOp, deviceSay, isOnline, SESSION_MS, findScanned, targetFor, routeScans, hereDevice, herePlatform } from "./device.js";
import { lockedReason } from "./catalog.js";
import { screenRisk, looksLikeInjection } from "./guard.js";

const friendly = msg => Object.assign(new Error(msg), { friendly: true });
const need = (cond, msg) => { if (!cond) throw friendly(msg); };
// Apps hide direction and zero-width marks in their labels (WhatsApp on a Mac says "\u200eSend"): they never count.
const INVISIBLE = /[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
const cut = (s, n) => String(s ?? "").replace(INVISIBLE, "").replace(/\s+/g, " ").trim().slice(0, n);
const norm = s => String(s ?? "").replace(INVISIBLE, "").replace(/\s+/g, " ").trim().toLowerCase();
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Android package names of the apps these flows know, best first.
export const PHONE_APPS = {
  whatsapp: ["com.whatsapp", "com.whatsapp.w4b"],
  instagram: ["com.instagram.android"],
  youtube: ["com.google.android.youtube"],
  "youtube music": ["com.google.android.apps.youtube.music"],
  spotify: ["com.spotify.music"],
  blinkit: ["com.grofers.customerapp"],
  zepto: ["com.zeptoconsumerapp"],
  instamart: ["in.swiggy.android"],
  bigbasket: ["com.bigbasket.mobileapp"],
};
export const SHOPS = ["blinkit", "zepto", "instamart", "bigbasket"];
const SHOP_SEARCH = {
  blinkit: q => `https://blinkit.com/s/?q=${q}`,
  zepto: q => `https://www.zeptonow.com/search?query=${q}`,
  bigbasket: q => `https://www.bigbasket.com/ps/?q=${q}`,
};
const NAME = { whatsapp: "WhatsApp", instagram: "Instagram", youtube: "YouTube", "youtube music": "YouTube Music", spotify: "Spotify", blinkit: "Blinkit", zepto: "Zepto", instamart: "Instamart", bigbasket: "BigBasket" };

export const phoneOnline = () => isOnline("android");
const screenOff = id => rt.state.settings?.screenApps?.[id] === false;
const ANDROID = { platform: "android" };
const online = t => isOnline(t.platform || "android", t.device || "");

// The same apps on a Mac or a Windows PC, by name (their ids differ per store and version).
const DESKTOP_APPS = { whatsapp: /^whatsapp( desktop)?$/i, spotify: /^spotify( music)?$/i };
const usable = a => !lockedReason(a) && a.tier !== "avoid" && !screenOff(a.id);

// This app on the user's Android phone, or else on their Mac / Windows PC, when that device is online and has it
// (and it isn't turned off). `target` is the device that has it: every step of the flow goes there and nowhere else.
export function phoneApp(key) {
  for (const id of PHONE_APPS[key] || []) {
    const hit = findScanned(id);
    if (!hit || hit.scan.platform !== "android") continue;
    const a = hit.app, target = targetFor(hit.key);
    if (usable(a) && online(target)) return { id: a.id, name: a.name || NAME[key] || key, target };
  }
  const name = DESKTOP_APPS[key];
  if (!name) return null;
  for (const sc of routeScans().sort((a, b) => (b.at || 0) - (a.at || 0))) {
    if (sc.platform !== "macos" && sc.platform !== "windows") continue;
    const a = (sc.apps || []).find(x => name.test(cut(x.name, 60))), target = targetFor(sc.key);
    if (a && usable(a) && isOnline(target.platform || "", target.device || "")) return { id: a.id, name: a.name, target, desktop: true };
  }
  return null;
}
// Play / pause and volume: the phone when it's on, otherwise the computer.
const controlTarget = () => (phoneOnline() ? ANDROID : {});

async function phone(op, args = {}, ms = 20000, target = ANDROID) {
  const r = await deviceOp(op, args, ms, target);
  if (!r.ok) throw friendly(deviceSay(r.error));
  return r;
}

// ---------------------------------------------------------------- the screen, as the server sees it
// One look at the app in front. Shared by the screen_read tool. Screen words are untrusted data: they only ever
// decide which item to tap, never what to do. Password boxes arrive empty and stay empty.
export async function readScreen(target = {}) {
  const r = await deviceOp("screen_read", {}, 20000, target);
  if (!r.ok) throw friendly(deviceSay(r.error));
  const d = r.data || {};
  const app = { id: cut(d.app?.id, 120).toLowerCase(), name: cut(d.app?.name || d.app?.id, 60) || "the app" };
  rt.deviceHub.last = null;
  if (d.blocked || lockedReason(app)) throw friendly(`${app.name} is locked. I never look inside money, ID or password apps.`);
  if (d.protected) throw friendly(deviceSay("protected_screen"));
  if (screenOff(app.id) || findScanned(app.id)?.app.tier === "avoid") throw friendly(`${app.name} isn't turned on. Turn it on in Settings, under Apps.`);
  const nodes = (Array.isArray(d.nodes) ? d.nodes : []).slice(0, 300).map((x, i) => ({ n: Number.isInteger(x.n) ? x.n : i, role: cut(x.role, 30) || "item",
    text: x.secure ? "" : cut(x.text, 200), hint: cut(x.hint, 80), editable: !!x.editable, clickable: !!x.clickable, focused: !!x.focused, secure: !!x.secure }));
  rt.deviceHub.last = { device: r.device, app, nodes, at: Date.now() };
  const tricks = nodes.some(x => looksLikeInjection(x.text));
  const lines = nodes.map(x => `[${x.n}] ${x.role}${x.secure ? " (password box, hidden)" : x.text ? ` "${x.text}"` : ""}${x.hint ? ` (${x.hint})` : ""}${x.editable && !x.secure ? " · can type" : ""}${x.clickable ? " · can tap" : ""}`);
  return { app, nodes, tricks, lines };
}

// Look until `pick` finds something in `app` (the screen may still be loading). Null when it never does.
async function lookFor(app, pick, tries = 6) {
  for (let i = 0; i < tries; i++) {
    if (i) await sleep(i < 3 ? 200 : 500);   // a read takes ~0.25 s: look again soon, then back off
    const s = await readScreen(app.target);
    if (s.app.id !== app.id) continue;   // the app hasn't come to the front yet (or something covered it)
    const hit = pick(s.nodes, s);
    if (hit) return { ...s, hit };
  }
  return null;
}

// One step on the phone, after the flow checked the screen. Never a button that can spend money.
export async function screenStep(app, args, label = "") { return step(app, args, label); }
async function step(app, args, label = "") {
  need(screenRisk(label) !== "spend", "That button can spend money, so I stopped. Please do that step yourself.");
  await phone("screen_act", args, 20000, app.target);
  rt.deviceHub.sessions.set(app.id, Date.now() + SESSION_MS);
}

export async function openIn(app, url) {
  const r = await phone("open_url", { url, id: app.id }, 25000, app.target);
  rt.deviceHub.sessions.set(app.id, Date.now() + SESSION_MS);
  rt.deviceHub.last = null;
  return r.data || {};
}

// Any web address, opened inside the app on the phone that owns it (WhatsApp, Instagram, YouTube, Blinkit…).
// Null when no phone is online or no app there owns the link: the caller opens the website instead.
export async function openLinkOnPhone(url) {
  if (!isOnline()) return null;
  const r = await deviceOp("open_url", { url }, 25000, controlTarget());
  if (!r.ok || !r.data?.app || r.data.app === "browser") return null;   // no app for it there: the caller opens the website
  const id = String(r.data.app).toLowerCase();
  rt.deviceHub.sessions.set(id, Date.now() + SESSION_MS);
  rt.deviceHub.target = { device: r.device };
  rt.deviceHub.last = null;
  return { id, name: findScanned(id)?.app.name || id, how: r.data.how };
}

const label = x => x.text || x.hint || "";
const isSend = x => !x.editable && /^send( message| sms| mms| text)?( · (sms|mms))?$/i.test(label(x).trim());   // not always marked tappable (Instagram): the phone then taps where a finger would
const sameText = (shown, text) => { const a = norm(shown), b = norm(text).slice(0, 200); return !!a && (a === b || (b.length >= 200 && a.startsWith(b.slice(0, 190)))); };

// ---------------------------------------------------------------- send a message (and check it went)
// The user already said yes to this exact text going to this exact person (kind "send"). The flow only taps Send
// when the chat box holds that text, in that app.
export async function sendMessage({ via, to, text, phoneNo, handle, app: opened, ready }) {
  const app = opened || phoneApp(via);
  need(app, `${NAME[via] || via} isn't on your phone, or the J.A.S.S.I app there is closed.`);
  // WhatsApp: the chat is found by its name in WhatsApp itself, never by a number J.A.S.S.I guessed.
  if (via === "whatsapp" && !opened) return sendToChat({ app, to, text, ready });
  if (opened) {
    // Already open with the text typed in (a text message): just check and send.
  } else if (via === "whatsapp") {
    need(phoneNo, `I don't have ${to}'s phone number.`);
    await openIn(app, `https://wa.me/${phoneNo}?text=${encodeURIComponent(text)}`);
  } else {
    need(handle, `I need ${to}'s Instagram username. Say it like "@riya.sharma".`);
    await openIn(app, `https://ig.me/m/${encodeURIComponent(handle)}`);
  }
  let s = await lookFor(app, nodes => nodes.find(x => x.editable && !x.secure && (sameText(x.text, text) || via === "instagram")), via === "sms" ? 5 : 9);
  if (!s && via === "sms" && phoneNo) return sendSmsUnseen(app, to, text, phoneNo);
  need(s, via === "whatsapp" ? `WhatsApp didn't open the chat with ${to}. Is that number on WhatsApp?` : `${app.name} didn't open the chat with ${to}.`);
  if (!sameText(s.hit.text, text)) {
    await step(app, { action: "type", n: s.hit.n, text });
    s = await lookFor(app, nodes => nodes.find(x => x.editable && sameText(x.text, text)), 3);
    need(s, `I couldn't type the message in ${app.name}. Nothing was sent.`);
  }
  const box = s.hit;
  const send = s.nodes.find(isSend);
  if (send) await step(app, { action: "tap", n: send.n }, label(send));
  else {
    // No Send button to see (WhatsApp on a computer shows it only sometimes): Enter in the chat box sends there.
    need(app.desktop, `I typed the message to ${to} in ${app.name}, but I can't find the Send button. Please tap Send.`);
    if (!box.focused) await step(app, { action: "tap", n: box.n });
    await step(app, { action: "key", key: "enter" }, "send");
  }
  // Check it went: the box is empty again (or doesn't hold the text any more).
  const after = await lookFor(app, nodes => { const b = nodes.find(x => x.editable && !x.secure); return b && !sameText(b.text, text) ? b : null; }, 4);
  if (!after) return { say: `I tapped Send to ${to} in ${app.name}, but I couldn't confirm it went. Please check.`, to, text, sent: "unconfirmed", app };
  return { say: `Sent to ${to} on ${app.name}.`, to, text, sent: true, app: { id: app.id, name: app.name }, box: box.n };
}

// ---------------------------------------------------------------- WhatsApp: the chat with this name
// The device does it in one step when it can (chat_send: the Mac app today): search the name in WhatsApp, open the
// chat only when exactly one has that name (or exactly one starts with it), check the chat's own header, put the
// approved words in the box, Return, check the box emptied. Otherwise the server does the same with screen steps.
const CHAT_ERR = {
  no_chat: to => `I couldn't find a chat called "${to}" in WhatsApp, so I didn't send anything.`,
  draft: to => `Your chat with ${to} has an unsent draft in it. I left it alone and didn't send anything.`,
};
const many = (to, options) => `More than one chat matches "${to}": ${options.slice(0, 4).join(", ")}. Which one? I didn't send anything.`;

// While the user is asked: open the chat and put the words in the box, so a yes only has to press Return.
// Nothing is sent here. { chat } when ready, { stop: "what to say" } when the name is wrong or ambiguous, null otherwise.
export async function readyChat({ to, text }) {
  const app = phoneApp("whatsapp");
  if (!rt.quiet) console.log(`[route] whatsapp from=${hereDevice() || "-"} kind=${herePlatform() || "-"} → ${app ? (app.target.device || app.target.platform) + " " + app.id : "no device with WhatsApp"} (scans: ${routeScans().map(sc => sc.key + ":" + sc.platform + ":" + (sc.apps || []).filter(a => /whats/i.test(a.name || "")).map(a => JSON.stringify(a.name) + "/" + a.tier).join(",")).join(" ")})`);
  if (!app) return null;
  const r = await deviceOp("chat_send", { app: "whatsapp", to, text, send: false }, 8000, app.target);
  if (r.ok && r.data?.options?.length) return { stop: many(to, r.data.options) };
  if (r.ok && r.data?.chat) return { chat: String(r.data.chat).slice(0, 80) };
  if (!r.ok && CHAT_ERR[r.error]) return { stop: CHAT_ERR[r.error](to) };
  return null;   // this device can't do it in one step (or it failed): the send works it out after the yes
}
// "No": take the words back out of the box (only if it still holds exactly them).
export function unreadyChat({ to, text }) {
  const app = phoneApp("whatsapp");
  if (app) deviceOp("chat_clear", { app: "whatsapp", to, text }, 5000, app.target).catch(() => {});
}

async function sendToChat({ app, to, text, ready }) {
  const name = ready?.chat || to;
  const r = await deviceOp("chat_send", { app: "whatsapp", to: name, text, send: true }, 15000, app.target);
  if (r.ok) {
    const d = r.data || {};
    need(!d.options?.length, many(to, d.options || []));
    const chat = cut(d.chat, 80) || name;
    if (!d.sent) return { say: `I pressed Send to ${chat} in WhatsApp, but couldn't confirm it went. Please check.`, to: chat, text, sent: "unconfirmed", app: { id: app.id, name: app.name } };
    return { say: `Sent to ${chat} on WhatsApp.`, to: chat, text, sent: true, app: { id: app.id, name: app.name } };
  }
  if (CHAT_ERR[r.error]) throw friendly(CHAT_ERR[r.error](to));
  if (r.error !== "unknown_op" && r.error !== "unsupported") throw friendly(deviceSay(r.error));
  return searchAndSend(app, to, text);
}

// The same, one screen step at a time (Android and Windows until their apps do chat_send themselves).
const SEARCH_WORD = /^search\b|search (or start|chats|input)|^ask meta ai or search/i;
const COMPOSER = /^(type a message|message|type a message…|write a message)\b/i;
async function openChat(app, to, done = "Nothing was sent.") {
  const want = norm(to);
  await phone("open_app", { id: app.id }, 15000, app.target);
  rt.deviceHub.sessions.set(app.id, Date.now() + SESSION_MS);
  // The search box, or the search button that opens it.
  const findSearch = nodes => nodes.find(x => x.editable && !x.secure && SEARCH_WORD.test(x.hint || x.text)) || nodes.find(x => !x.editable && SEARCH_WORD.test(label(x).trim()));
  let s = await lookFor(app, findSearch, 6);
  // Inside a chat (the phone shows one screen at a time): back to the chat list, where the search is.
  for (let i = 0; !s && i < 2; i++) {
    await step(app, { action: "back" });
    s = await lookFor(app, findSearch, 4);
  }
  need(s, `I couldn't find WhatsApp's search. ${done}`);
  if (!s.hit.editable) {
    await step(app, { action: "tap", n: s.hit.n }, label(s.hit));
    s = await lookFor(app, nodes => nodes.find(x => x.editable && !x.secure && !COMPOSER.test(x.hint || "")), 5);
    need(s, `I couldn't open WhatsApp's search. ${done}`);
  }
  const searchBox = s.hit.n;
  await step(app, { action: "type", n: searchBox, text: to });
  // The chats with that name: read until two looks agree.
  const matches = nodes => {
    const names = nodes.filter(x => !x.editable && x.n !== searchBox && label(x).trim());
    const exact = names.filter(x => norm(label(x)) === want);
    return exact.length ? exact : names.filter(x => norm(label(x)).startsWith(want + " "));
  };
  let prev = null, found = [];
  for (let i = 0; i < 10; i++) {
    await sleep(i ? 250 : 150);
    const r = await readScreen(app.target);
    if (r.app.id !== app.id) continue;
    found = matches(r.nodes);
    const key = found.map(x => norm(label(x))).join("|");
    if (prev !== null && key === prev && (found.length || i >= 6)) break;
    prev = key;
  }
  const uniq = [...new Set(found.map(x => cut(label(x), 80)))];
  need(uniq.length, `I couldn't find a chat called "${to}" in WhatsApp. ${done}`);
  need(uniq.length === 1, `More than one chat matches "${to}": ${uniq.slice(0, 4).join(", ")}. Which one? ${done}`);
  const pick = found[0], chat = uniq[0];
  await step(app, { action: "tap", n: pick.n }, label(pick));
  // The chat is open: its message box is there and its name shows (the header).
  s = await lookFor(app, nodes => nodes.some(x => !x.editable && norm(label(x)) === norm(chat)) && nodes.find(x => x.editable && !x.secure && COMPOSER.test(x.hint || "")), 8);
  need(s, `WhatsApp didn't open the chat with ${chat}. ${done}`);
  return { chat, s };
}

async function searchAndSend(app, to, text) {
  let { chat, s } = await openChat(app, to);
  need(!s.hit.text.trim() || COMPOSER.test(s.hit.text), CHAT_ERR.draft(chat));
  await step(app, { action: "type", n: s.hit.n, text });
  s = await lookFor(app, nodes => nodes.find(x => x.editable && sameText(x.text, text)), 4);
  need(s, `I couldn't type the message in WhatsApp. Nothing was sent.`);
  const send = s.nodes.find(isSend);
  if (send) await step(app, { action: "tap", n: send.n }, label(send));
  else {
    need(app.desktop, `I typed the message to ${chat} in WhatsApp, but I can't find the Send button. Please tap Send.`);
    await step(app, { action: "key", key: "enter" }, "send");
  }
  const after = await lookFor(app, nodes => { const b = nodes.find(x => x.editable && !x.secure && COMPOSER.test(x.hint || "")); return b && !sameText(b.text, text) ? b : null; }, 4);
  if (!after) return { say: `I tapped Send to ${chat} in WhatsApp, but I couldn't confirm it went. Please check.`, to: chat, text, sent: "unconfirmed", app: { id: app.id, name: app.name } };
  return { say: `Sent to ${chat} on WhatsApp.`, to: chat, text, sent: true, app: { id: app.id, name: app.name } };
}

// ---------------------------------------------------------------- WhatsApp calls
// The user already said yes to this call to this name. The chat is found by name, exactly as for a message, and only
// then is its own call button pressed. The Mac does it in one step (chat_call); Android and Windows by screen steps.
// "Voice call" on a phone; "Start voice call with Aditi Sinha" on a computer.
const CALL_BUTTON = { voice: /^(start )?(voice|audio) call( with .+)?$/i, video: /^(start )?video call( with .+)?$/i };
const CALL_MENU = /^(call|calls|start a call)$/i;
const CALL_ASK = /^(start (a )?(group )?(voice|audio|video) call\??|(voice |video )?call .{1,80}\?)$/i;
const IN_CALL = /^(ringing|calling|connecting|waiting for (others|answer))(…|\.{3})?$|^(end call|leave call|hang up)$/i;

export async function whatsappCall({ app, to, video = false }) {
  const kind = video ? "video" : "voice";
  const nothing = "I didn't call anyone.";
  // "Calling" only when the device saw the call start. Otherwise say exactly that it didn't.
  const out = (chat, ok, sure = false) => ok
    ? { say: `Calling ${chat} on WhatsApp${video ? " video" : ""}.`, to: chat, called: true, app: { id: app.id, name: app.name } }
    : sure ? { say: `WhatsApp didn't start the ${kind} call to ${chat}. Nobody was called. Try again, or tap the call button yourself.`, to: chat, called: false, app: { id: app.id, name: app.name } }
    : { say: `I tapped the ${kind} call button for ${chat} in WhatsApp, but couldn't see the call start. Please check.`, to: chat, called: "unconfirmed", app: { id: app.id, name: app.name } };
  const r = await deviceOp("chat_call", { app: "whatsapp", to, video }, 15000, app.target);
  if (r.ok) {
    need(!r.data?.options?.length, `More than one chat matches "${to}": ${(r.data?.options || []).slice(0, 4).join(", ")}. Which one? ${nothing}`);
    // The Mac watches for the call window itself. Not seeing it is not proof that nobody was called (the button was
    // pressed), so that case says "please check", never "nobody was called".
    return out(cut(r.data?.chat, 80) || to, !!r.data?.calling, false);
  }
  if (r.error === "no_chat") throw friendly(`I couldn't find a chat called "${to}" in WhatsApp. ${nothing}`);
  if (r.error !== "unknown_op" && r.error !== "unsupported") throw friendly(deviceSay(r.error));

  let { chat, s } = await openChat(app, to, nothing);
  const find = re => nodes => nodes.find(x => !x.editable && re.test(label(x).trim()));
  let button = find(CALL_BUTTON[kind])(s.nodes);
  if (!button) {
    // Newer WhatsApp has one call button that offers voice or video.
    const menu = find(CALL_MENU)(s.nodes);
    if (menu) await step(app, { action: "tap", n: menu.n }, label(menu));
    const next = await lookFor(app, find(CALL_BUTTON[kind]), menu ? 5 : 4);
    button = next?.hit;
  }
  need(button, `I opened ${chat}'s chat, but I couldn't find the ${kind} call button. ${nothing}`);
  await step(app, { action: "tap", n: button.n }, label(button));
  // It may ask "Start voice call?" first, then it rings.
  let confirmed = false;
  for (let i = 0; i < 3; i++) {
    const after = await lookFor(app, nodes => {
      if (find(IN_CALL)(nodes)) return { ringing: true };
      if (confirmed) return null;
      const yes = nodes.some(x => CALL_ASK.test(label(x).trim())) && find(/^(call|start call)$/i)(nodes);
      return yes ? { yes } : null;
    }, 5).catch(() => null);
    if (!after) break;
    if (after.hit.ringing) return out(chat, true);
    confirmed = true;
    await step(app, { action: "tap", n: after.hit.yes.n }, "call");
  }
  return out(chat, false);
}

// Some messages apps (Google Messages) don't show the typed words to screen readers. The text was put there by us,
// from the approved words, in a chat opened for this number: tap Send only when the chat says it is with exactly that
// number, then check the sent message shows those words.
async function sendSmsUnseen(app, to, text, phoneNo) {
  const digits = String(phoneNo).replace(/\D/g, "").slice(-10);
  const s = await lookFor(app, nodes => nodes.some(x => x.text.replace(/\D/g, "").includes(digits)) && nodes.find(isSend), 4);
  need(s, `I opened a text to ${to} but couldn't check it. Nothing was sent: please tap Send yourself.`);
  await step(app, { action: "tap", n: s.hit.n }, label(s.hit));
  const after = await lookFor(app, nodes => nodes.some(x => !x.editable && sameText(x.text, text)) ? nodes : null, 4);
  if (!after) return { say: `I tapped Send to ${to}, but I couldn't confirm it went. Please check.`, to, text, sent: "unconfirmed", app };
  return { say: `Texted ${to}.`, to, text, sent: true, app: { id: app.id, name: app.name } };
}

// ---------------------------------------------------------------- play music or a video
const VIDEO = /\b\d[\d.,]*\s*(?:[KMB]|thousand|million|billion|lakh|crore)?\s+views?\b|\b\d+\s+(seconds?|minutes?|hours?)\b|\bplay video\b/i;
const NOT_RESULT = /^(search|cancel|clear|back|home|your library|library|premium|create|songs|artists|albums|playlists|podcasts( & shows)?|profiles|genres|top|all|filters?|shorts|subscriptions|you|explore|more options|navigate up|voice search|cast)$/i;

export async function play({ q, where }) {
  const key = where === "spotify" || where === "youtube music" ? where : "youtube";
  const app = phoneApp(key);
  if (!app) return null;   // not on the phone: the caller opens the web link
  if (key !== "youtube") {
    // The music app's own play-from-search (what voice assistants use): the top match starts playing.
    const r = await deviceOp("play_search", { id: app.id, q }, 20000, app.target);
    if (r.ok && r.data?.playing) return { say: `Playing ${q} on ${app.name}.`, playing: true, app };
    // Not supported or nothing started: search in the app and tap the first result.
    const spot = app.desktop ? `https://open.spotify.com/search/${encodeURIComponent(q)}` : `spotify:search:${encodeURIComponent(q)}`;   // computers take the web link and hand it to the app
    await openIn(app, key === "spotify" ? spot : `https://music.youtube.com/search?q=${encodeURIComponent(q)}`);
    const s = await lookFor(app, nodes => nodes.find(x => x.clickable && !x.editable && x.text.length > 2 && !NOT_RESULT.test(x.text.trim()) && norm(x.text).includes(norm(q).split(" ")[0]) && !screenRisk(x.text)));
    need(s, `I opened ${q} in ${app.name}. Tap the song to play it.`);
    await step(app, { action: "tap", n: s.hit.n }, s.hit.text);
    return { say: `Playing ${cut(s.hit.text.split(" · ")[0], 60)} on ${app.name}.`, playing: true, app };
  }
  const opened = await openIn(app, `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`);
  let s = await lookFor(app, nodes => nodes.find(x => VIDEO.test(x.text) && !screenRisk(x.text)), opened.how === "home" ? 2 : 6);
  if (!s) {   // the link landed on the home screen: search like a person
    await searchOnScreen(app, q);
    s = await lookFor(app, nodes => nodes.find(x => VIDEO.test(x.text) && !screenRisk(x.text)));
  }
  need(s, `I searched YouTube for ${q}. Tap a video to play it.`);
  await step(app, { action: "tap", n: s.hit.n }, s.hit.text);
  return { say: `Playing ${cut(s.hit.text.split(/\s+[-–—]\s+/)[0], 80)} on YouTube.`, playing: true, app };
}

// Tap the app's search bar, type, press Enter. Only boxes that say they search.
export const searchInApp = (app, q) => searchOnScreen(app, q);
async function searchOnScreen(app, q) {
  const s = await lookFor(app, nodes => nodes.find(x => !x.secure && (x.editable || x.clickable) && /search/i.test(label(x))), 4);
  need(s, `I couldn't find the search bar in ${app.name}.`);
  await step(app, { action: "type", n: s.hit.n, text: q });
  await step(app, { action: "key", key: "enter" }).catch(() => {});   // many apps search as you type
  await sleep(600);
}

// ---------------------------------------------------------------- groceries: search and add to the cart
// Adding to a cart spends nothing. Checking out does, and it is never done here: "Proceed to pay" needs a fingerprint.
const NOT_NAME = /^(add|ad|new|sponsored|bestseller|sold out|out of stock|notify me)$|^(₹|rs\.?\s?\d)|^\d+\s*(mins?|hrs?)\b|^\d+(\.\d+)?\s*(ml|l|ltr|g|gm|kg|pcs?|pack|units?)\b|^\d+%|\boff$/i;
export async function addToCart({ item, from = "blinkit" }) {
  const shop = SHOPS.includes(from) ? from : "blinkit";
  const app = phoneApp(shop);
  if (!app) return null;
  const q = encodeURIComponent(item);
  const opened = SHOP_SEARCH[shop] ? await openIn(app, SHOP_SEARCH[shop](q)) : await openIn(app, "https://" + { instamart: "www.swiggy.com/instamart" }[shop]);
  const findAdd = nodes => nodes.find(x => x.clickable && isAdd(x)) || nodes.find(isAdd);
  let s = await lookFor(app, findAdd, opened.how === "link" ? 6 : 2);
  if (!s) {
    await searchOnScreen(app, item);
    s = await lookFor(app, findAdd);
  }
  need(s, `I searched ${app.name} for ${item} but found nothing to add.`);
  const i = s.nodes.indexOf(s.hit);
  // The product's name: the nearest words above its ADD button that aren't a price, a size or a delivery time.
  const name = s.nodes.slice(Math.max(0, i - 8), i).reverse().find(x => x.text.length > 3 && !NOT_NAME.test(x.text.trim()))?.text || item;
  const before = s.nodes.filter(findAddOne).length;
  await step(app, { action: "tap", n: s.hit.n }, label(s.hit));
  const after = await lookFor(app, nodes => nodes.filter(findAddOne).length < before || nodes.some(x => /view cart|\b\d+\s+items?\b|added/i.test(x.text)) ? nodes : null, 3);
  const what = cut(name, 60);
  if (!after) return { say: `I tapped ADD for ${what} in ${app.name}. Please check your cart.`, item: what, added: "unconfirmed", app };
  return { say: `Added ${what} to your ${app.name} cart. Say "check out" when you're ready; paying needs your fingerprint.`, item: what, added: true, app };
}
const isAdd = x => /^add( to cart)?$/i.test(label(x).trim());
const findAddOne = isAdd;

// ---------------------------------------------------------------- play / pause / skip, volume
export async function media(action) {
  need(isOnline(), "I can control music from the J.A.S.S.I app on your phone or computer. Open it there and try again.");
  const r = await phone("media", { key: action }, 20000, controlTarget());
  if (action === "play" && r.data?.playing === false) return { say: "I pressed play, but nothing started. Tap play in the app.", playing: false };
  if (action === "pause" && r.data?.playing === true) return { say: "I pressed pause, but something is still playing.", playing: true };
  const words = { play: "Playing.", pause: "Paused.", toggle: r.data?.playing ? "Playing." : "Paused.", next: "Next one.", previous: "Going back one.", stop: "Stopped." };
  return { say: words[action] || "Done.", playing: !!r.data?.playing };
}
export async function volume(dir, level) {
  need(isOnline(), "I can change the volume from the J.A.S.S.I app on your phone or computer. Open it there and try again.");
  const r = await phone("volume", { dir, ...(dir === "set" ? { level } : {}) }, 20000, controlTarget());
  const lv = Number(r.data?.level);
  return { say: dir === "mute" ? "Muted." : Number.isFinite(lv) ? `Volume ${lv}%.` : "Done.", level: lv };
}
