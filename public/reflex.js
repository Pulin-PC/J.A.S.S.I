// Reflex parser: turns a *partial* transcript into steps while you are still talking.
// Ported from the JARVIS macOS core (core/reflex.py) and adapted to J.A.S.S.I's plugs.
// Runs in the browser (live speech) and in Node (tests, typed commands). No dependencies.
//
// How a step fires (see app.js -> Utterance):
//   * closed clauses (you moved on: "... and <verb>") fire at once
//   * the last, still-open clause fires early only if it is not free text and its meaning held for STABLE_MS
//   * free text ("saying ...", "search ...") waits until the clause closes or you stop talking
//   * steps that depend on an earlier result ("the ETA") are bundled into one Code Mode script at the end

export const STABLE_MS = 140;

const VERBS = "email|draft|open|launch|start|close|search|type|google|look up|find|play|pause|resume|unpause|skip|next|previous|mute|unmute|volume|turn|message|massage|text|whatsapp|send|tell|" +
  "set|remind|note|order|get me|pay|transfer|navigate|take me|directions|add|put|schedule|create|make|book|read|check|" +
  "show|give|stop|call|save|write|brief|what|how";
const SPLIT = new RegExp(
  "\\s*(?:[,.;]\\s*)?(?:\\b(?:and then|and also|and after that|after that|and|nd|then)\\b|&)[,]?\\s+(?=(?:" + VERBS + ")\\b)" +
  "|(?:[.;!?]|,)\\s+(?=(?:" + VERBS + ")\\b)", "i");
const POLITE = /^(?:(?:hey|hi|ok|okay|so|now|also|and|then|um+|uh+|please|jassi|jessie|jassie|can you|could you|would you|will you|i want you to|i need you to|go ahead and|just|kindly)[\s,]+)+/i;
const QUESTION = /^(what|who|whom|whose|when|where|why|how|which|is|are|am|was|were|do|does|did|can i|should|would|will|tell me about|explain|define|calculate|translate|summari[sz]e|describe)\b/i;
const BRIEF = /\b(morning brief|daily brief|brief me|my brief|what'?s (on )?my day|how did we do|how('s| is| was) (the )?business|today'?s brief|business update)\b/i;
const DEP = /\b(the eta|eta|delivery time|when (it|the food|the order) (arrives|comes)|the order|it arrives)\b/i;

export const SITES = {
  youtube: "https://www.youtube.com", gmail: "https://mail.google.com", "google calendar": "https://calendar.google.com",
  calendar: "https://calendar.google.com", maps: "https://maps.google.com", "google maps": "https://maps.google.com",
  github: "https://github.com", spotify: "https://open.spotify.com", swiggy: "https://www.swiggy.com",
  zomato: "https://www.zomato.com", instamart: "https://www.swiggy.com/instamart", whatsapp: "https://web.whatsapp.com",
  linkedin: "https://www.linkedin.com", drive: "https://drive.google.com", "google drive": "https://drive.google.com",
  sheets: "https://sheets.google.com", netflix: "https://www.netflix.com", hotstar: "https://www.hotstar.com",
  "prime video": "https://www.primevideo.com", telegram: "https://web.telegram.org", chatgpt: "https://chatgpt.com",
  uber: "https://m.uber.com", ola: "https://book.olacabs.com", "youtube music": "https://music.youtube.com",
  google: "https://www.google.com", notion: "https://www.notion.so", razorpay: "https://dashboard.razorpay.com",
  instagram: "https://www.instagram.com", facebook: "https://www.facebook.com", twitter: "https://x.com", x: "https://x.com",
  threads: "https://www.threads.net", pinterest: "https://www.pinterest.com", snapchat: "https://web.snapchat.com",
  reddit: "https://www.reddit.com", quora: "https://www.quora.com", wikipedia: "https://en.wikipedia.org",
  amazon: "https://www.amazon.in", flipkart: "https://www.flipkart.com", myntra: "https://www.myntra.com",
  meesho: "https://www.meesho.com", blinkit: "https://blinkit.com", zepto: "https://www.zeptonow.com", bigbasket: "https://www.bigbasket.com",
  claude: "https://claude.ai", gemini: "https://gemini.google.com", perplexity: "https://www.perplexity.ai",
  outlook: "https://outlook.live.com", "google docs": "https://docs.google.com", docs: "https://docs.google.com",
  "google sheets": "https://sheets.google.com", slides: "https://slides.google.com", "google photos": "https://photos.google.com",
  photos: "https://photos.google.com", "google meet": "https://meet.google.com", meet: "https://meet.google.com",
  zoom: "https://zoom.us", slack: "https://app.slack.com", discord: "https://discord.com/app", teams: "https://teams.microsoft.com",
  figma: "https://www.figma.com", canva: "https://www.canva.com", trello: "https://trello.com", jira: "https://www.atlassian.com/software/jira",
  linear: "https://linear.app", vercel: "https://vercel.com", stackoverflow: "https://stackoverflow.com", "stack overflow": "https://stackoverflow.com",
  "jio cinema": "https://www.jiocinema.com", jiocinema: "https://www.jiocinema.com", sonyliv: "https://www.sonyliv.com",
  "apple music": "https://music.apple.com", "amazon music": "https://music.amazon.in", gaana: "https://gaana.com", jiosaavn: "https://www.jiosaavn.com",
  irctc: "https://www.irctc.co.in", makemytrip: "https://www.makemytrip.com", "book my show": "https://in.bookmyshow.com",
  bookmyshow: "https://in.bookmyshow.com", rapido: "https://www.rapido.bike", news: "https://news.google.com", "google news": "https://news.google.com",
  translate: "https://translate.google.com", "google translate": "https://translate.google.com", keep: "https://keep.google.com",
  ajio: "https://www.ajio.com", nykaa: "https://www.nykaa.com", "nykaa fashion": "https://www.nykaafashion.com", tatacliq: "https://www.tatacliq.com",
  "tata cliq": "https://www.tatacliq.com", jiomart: "https://www.jiomart.com", snapdeal: "https://www.snapdeal.com",
};

// Messages in any app but WhatsApp (the message tool is WhatsApp only).
const OTHER_CHAT = /\b(?:on|via|in|through|over|using)\s+(?:instagram|insta|ig|telegram|sms|imessage|messages|messenger|facebook|fb|snapchat|snap|linkedin|slack|discord|signal|teams|twitter|x|email|e-mail|mail|gmail)\b/i;
// One-word messages that are really messages, not surnames.
const ONE_WORD_MSG = new Set("hi hii hello hey ok okay k yes yeah yep no nope thanks thx ty bye sorry congrats congratulations done coming wait omw lol haha call home late soon".split(" "));

// Capitalised words that start a message, not a name ("Aditi Sinha Good night" → stops before "Good").
const CAP_NOT_NAME = /^(?:I|I'm|Im|I'll|I've|Hi|Hey|Hello|Ok|Okay|Good|Happy|Thanks|Thank|Sorry|Please|Can|Will|Are|Where|When|What|How|Did|Do|Call|Coming|On|See|Reached|Running|Wait|Yes|No|Saying|That|Tell|Send|Message|WhatsApp|Whatsapp)$/;

// Words that never appear in a chat's name said out loud.
const NOT_A_NAME_MSG = /\b(?:saying|that|tell|send|message|whatsapp|please|now|tonight|tomorrow|today)\b/i;

// Words that mean "something inside an app", not an app's name.
const NOT_A_NAME = /['’]s\b|\b(?:chat|chats|dm|dms|inbox|profile|page|account|story|stories|feed|post|posts|reel|reels|message|messages|conversation|group|channel|video|videos|song|playlist|setting|settings|tab|folder|file|document|photo|photos|of|with|for|from|on|in|at|to|and|her|his|their|our|last|latest|new)\b/i;

// Short names people say for an app.
export const APP_ALIAS = { vscode: "visual studio code", "vs code": "visual studio code", yt: "youtube", "you tube": "youtube", "yt music": "youtube music", gmaps: "google maps", insta: "instagram", wa: "whatsapp" };

// Shopping apps: a search for one of these opens inside that app.
export const SHOP_ENGINES = "amazon|flipkart|myntra|ajio|meesho|nykaa fashion|nykaa|tata cliq|tatacliq|jiomart|snapdeal|bigbasket";
export const ENGINES = "google|youtube|wikipedia|github|reddit|linkedin|spotify|maps|google maps|swiggy|zomato|blinkit|zepto|instagram|" + SHOP_ENGINES;

export class Step {
  constructor(kind, args = {}, opts = {}) {
    this.kind = kind;
    this.args = args;
    this.free = !!opts.free;        // free text: wait until the clause is closed
    this.early = opts.early ?? true; // may fire before the clause closes (when not free)
    this.dep = !!opts.dep;          // needs an earlier step's result (Code Mode)
    this.hold = !!opts.hold;        // wait for the end of the sentence
    this.clause = opts.clause || "";
  }
  get sig() {
    return this.kind + "|" + Object.keys(this.args).sort().map(k => k + "=" + this.args[k]).join("|");
  }
}

export function stripText(s) {
  return String(s || "").trim().replace(/^["“”']+|["“”']+$/g, "").replace(/[.]+$/, "").trim();
}

export function splitClauses(text) {
  return text.split(SPLIT).map(p => (p || "").replace(/^[\s,]+|[\s,]+$/g, "")).filter(p => p && p.replace(/[\s,.]/g, ""));
}

// "at 6 pm", "in 10 minutes", "tomorrow at 9", "for 5 minutes" -> {text, when(ms epoch)|null, seconds|null}
const WORDNUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11,
  twelve: 12, fifteen: 15, twenty: 20, thirty: 30, "forty five": 45, "half an": 30, an: 1, a: 1 };
const num = s => { s = String(s).trim().toLowerCase(); return /^\d+$/.test(s) ? +s : WORDNUM[s]; };

export function parseWhen(text, now = new Date()) {
  let t = ` ${text} `;
  let when = null, seconds = null, day = new Date(now);
  let m = t.match(/\b(day after tomorrow|tomorrow|tonight|today)\b/i);
  if (m) {
    const w = m[1].toLowerCase();
    day.setDate(day.getDate() + (w.startsWith("day after") ? 2 : w === "tomorrow" ? 1 : 0));
    t = t.replace(m[0], " ");
    if (w === "tonight") { when = new Date(day); when.setHours(20, 0, 0, 0); }
  }
  m = t.match(/\b(?:in|for|after)\s+(\d+|[a-z]+(?: an)?)\s+(seconds?|secs?|minutes?|mins?|hours?|hrs?)\b/i);
  if (m && num(m[1]) !== undefined) {
    const n = num(m[1]); const u = m[2].toLowerCase();
    seconds = u.startsWith("h") ? n * 3600 : u.startsWith("s") ? n : n * 60;
    when = new Date(now.getTime() + seconds * 1000);
    t = t.replace(m[0], " ");
  }
  m = t.match(/\b(?:at|by|around)\s+(\d{1,2}|[a-z]+)(?:[:.](\d{2}))?\s*(a\.?m\.?|p\.?m\.?|in the morning|in the evening|at night|o'?clock)?(?=\s|$)/i);
  if (m && num(m[1]) !== undefined && num(m[1]) <= 24) {
    let h = num(m[1]); const mi = +(m[2] || 0); const ap = (m[3] || "").toLowerCase().replace(/\./g, "");
    if (ap.startsWith("pm") || ap.includes("evening") || ap.includes("night")) h = (h % 12) + 12;
    else if (ap.startsWith("am") || ap.includes("morning")) h = h % 12;
    else if (h < 8) h += 12;
    const cand = new Date(day); cand.setHours(h % 24, mi, 0, 0);
    if (cand < now && day.toDateString() === now.toDateString()) cand.setTime(cand.getTime() + (h < 12 ? 12 : 24) * 3600e3);
    when = cand; seconds = null;
    t = t.replace(m[0], " ");
  } else if (!when && day.toDateString() !== now.toDateString()) {
    when = new Date(day); when.setHours(9, 0, 0, 0);
  }
  return { text: t.replace(/\s+/g, " ").trim().replace(/^[\s,.]+|[\s,.]+$/g, ""), when: when ? when.getTime() : null, seconds };
}

// A spoken or typed rupee amount -> number (0 if it isn't one).
const AMT = "\\d[\\d,]*(?:\\.\\d+)?\\s*(?:k|thousand|lakhs?|lacs?)?";
export function money(s) {
  const m = String(s || "").trim().toLowerCase().match(/^(\d[\d,]*(?:\.\d+)?)\s*(k|thousand|lakhs?|lacs?)?$/);
  if (!m) return 0;
  return Math.round(parseFloat(m[1].replace(/,/g, "")) * (!m[2] ? 1 : /^(k|thousand)$/.test(m[2]) ? 1000 : 100000));
}

export class Parser {
  constructor(contacts = [], blocked = []) {
    this.setContacts(contacts);
    this.blocked = blocked.map(b => b.toLowerCase());
  }
  setContacts(contacts) {
    this.contacts = [];
    for (const c of contacts) for (const n of [c.name, ...(c.aliases || [])]) this.contacts.push([n.toLowerCase(), c.name]);
    this.contacts.sort((a, b) => b[0].length - a[0].length);
  }

  parse(text) {
    text = String(text || "").trim().replace(POLITE, "");
    if (!text) return [];
    if (BRIEF.test(text)) return [new Step("brief", {}, { clause: text })];
    if (QUESTION.test(text) && !/^(can|could|would|will) you\b/i.test(text) && !/^do not disturb\b/i.test(text) && !/^what did i\b|^what'?s my usual/i.test(text))
      return [new Step("ask", { text }, { free: true, clause: text })];
    const steps = [];
    for (let c of splitClauses(text)) steps.push(...this.clause(c.replace(POLITE, "")));
    // Money never moves mid-sentence: it waits until you finish talking (a later clause may depend on it, or correct it).
    for (const s of steps) if (s.kind === "order" || s.kind === "pay") s.hold = true;
    // "open youtube and search for X" -> search YouTube, not Google
    for (let i = 1; i < steps.length; i++) {
      const prev = steps[i - 1], st = steps[i];
      if (st.kind !== "search" || prev.kind !== "open_app" || (st.typed && !ENGINES.split("|").includes(prev.args.app)) || /\b(?:on|in|using)\s+google\b/i.test(st.clause) || st.args.engine !== "google") continue;
      if (ENGINES.split("|").includes(prev.args.app)) { st.args.engine = prev.args.app; if (prev.args.web) st.args.web = true; }
      // "open <any other app> and search X" means search inside that app, never on Google: the brain works the app.
      else if (!/^(chrome|google chrome|browser|safari|firefox|edge)$/.test(prev.args.app))
        steps.splice(i - 1, 2, new Step("unknown", { text: prev.clause + " and " + st.clause }, { free: true, clause: text }));
    }
    // "type X" only means a search right after opening a site that has one ("open youtube and type X"); otherwise the brain decides.
    return steps.map((st, i) => st.typed && !(steps[i - 1]?.kind === "open_app" && ENGINES.split("|").includes(steps[i - 1].args.app))
      ? new Step("ask", { text: st.clause }, { free: true, clause: st.clause }) : st);
  }

  clause(c) {
    const lc = c.toLowerCase().replace(/^[\s.!?,]+|[\s.!?,]+$/g, "");
    if (!lc) return [];
    const S = (k, a = {}, o = {}) => [new Step(k, a, { clause: c, ...o })];
    let m;

    if (/^(stop|cancel|never ?mind|be quiet|shut up|quiet|that'?s all)$/.test(lc)) return S("stop");
    if (BRIEF.test(lc)) return S("brief");
    if (/^(read|check|open|show)\s+(me\s+)?(my\s+)?(latest\s+|last\s+|new\s+)?(e-?mails?|mail|inbox)$/.test(lc)) return S("read_email");
    if (/^(what'?s|show|check)\s+(on\s+)?my\s+(calendar|schedule)/.test(lc)) return S("calendar_list");
    if ((m = lc.match(/^(?:what did i|when did i|what'?s my usual|remember|recall)\s*(.*)$/))) return S("recall", { q: stripText(m[1] || lc) }, { free: true });

    // ---- money
    // amounts: 6000 · 6,000 · ₹6000 · 5k · 2.5k · 6 thousand · 1 lakh (speech often adds a trailing "." too)
    const cm = c.replace(/[\s.!?,]+$/, "");
    if ((m = cm.match(new RegExp(`^(?:pay|send|transfer)\\s+(?:rs\\.?|₹|inr|rupees)?\\s*(${AMT})\\s*(?:rs|rupees|₹|inr)?\\s+to\\s+(.+?)(?:\\s+for\\s+(.+))?$`, "i")))
      || (m = cm.match(new RegExp(`^pay\\s+(.+?)\\s+(?:rs\\.?|₹|inr|rupees)?\\s*(${AMT})(?:\\s*(?:rs|rupees))?(?:\\s+for\\s+(.+))?$`, "i")))) {
      const [amt, to] = new RegExp(`^${AMT}$`, "i").test(m[1].trim()) ? [m[1], m[2]] : [m[2], m[1]];
      return S("pay", { to: stripText(to), amount: money(amt), note: stripText(m[3] || "") }, { free: true });
    }
    // Groceries from Blinkit / Zepto / BigBasket go into the cart in the app; paying stays a separate, fingerprinted step.
    if ((m = c.match(/^(?:order|get me|buy)\s+(.+?)\s+(?:from|on)\s+(blinkit|zepto|bigbasket)$/i)))
      return S("add_to_cart", { item: stripText(m[1]).replace(/^(?:some|a|an|the)\s+/i, ""), from: m[2].toLowerCase() }, { free: true });
    if ((m = c.match(/^(?:order|get me|buy)\s+(.+?)(?:\s+(?:from|on)\s+(swiggy|zomato|instamart))?$/i)))
      return S("order", { item: stripText(m[1]).replace(/^(my|the|a|an|some)\s+/i, ""), from: (m[2] || "swiggy").toLowerCase() }, { free: true });

    // ---- calls (before messages: "WhatsApp call Mom" is a call, not a message to "call Mom")
    // "video call Riya", "WhatsApp call Mom", "call Aditi Sinha on WhatsApp": a WhatsApp call. Plain "call X" is a phone call.
    if ((m = c.match(/^(?:(?:make|start|place)\s+(?:an?\s+)?)?(whats ?app\s+)?(?:(video|voice|audio)[\s-]+)?(whats ?app\s+)?(?:video[\s-]?)?(?:call|phone|ring|dial)\s+(?:to\s+|with\s+)?(.+)$/i)) && !/\bmy phone\b/i.test(c)) {
      const on = m[4].match(/^(.+?)\s+(?:on|via|in|through|over|using)\s+whats ?app(?:\s+(video))?[.!]?$/i);
      const video = /video/i.test(c.slice(0, c.length - m[4].length)) || !!on?.[2];
      const wa = !!(m[1] || m[3] || on || video);
      const to = stripText(on ? on[1] : m[4]);
      return S("call", { to, ...(wa ? { via: "whatsapp" } : {}), ...(video ? { video: true } : {}) }, { free: true });
    }
    if ((m = c.match(/^whats ?app\s+(video\s+|voice\s+)?call\s+(.+)$/i))) return S("call", { to: stripText(m[2]), via: "whatsapp", ...(/video/i.test(m[1] || "") ? { video: true } : {}) }, { free: true });
    // ---- messages
    // Speech engines often hear "message" as "massage" / "messages" / "massege": the same command.
    if ((m = c.replace(/^(?:massage|massege|messege|messages)\b/i, "message").replace(/^(send\s+(?:a\s+)?)(?:massage|massege|messege)\b/i, "$1message").match(/^(?:send\s+(?:a\s+)?(?:whatsapp\s+)?(?:message|text|msg|whatsapp)\s+to|whatsapp|message|text|msg|tell|send|ping|drop|shoot)\s+(.+)$/i))
      && !/^(send|tell)\s+(an?\s+)?(e-?mail|mail|sms|text message)\b/i.test(lc) && !/^send\s+(payment\s+)?reminders?\b/i.test(lc))
      return this._message(m[1], c);
    // "draft ..." never sends: it leaves the email in Drafts for you to read over
    if ((m = c.match(/^(?:draft|prepare|write (?:up )?a draft of)\s+(?:an?\s+)?(?:e-?mail|mail|reply|note)\s+(?:to|for)\s+(\S+(?:\s\S+)?)\s+(?:saying|that|about|:)\s+(.+)$/i)))
      return S("draft_email", { to: stripText(m[1]), text: stripText(m[2]) }, { free: true });
    if ((m = c.match(/^(?:(?:send|write)\s+(?:an?\s+)?(?:e-?mail|mail)\s+to|e-?mail)\s+(\S+(?:\s\S+)?)\s+(?:saying|that|about|:)\s+(.+)$/i)))
      return S("email", { to: stripText(m[1]), text: stripText(m[2]) }, { free: true });
    if (/^send\s+(the\s+)?(payment\s+)?reminders?/.test(lc)) return S("chase_unpaid", {}, { free: true });

    // ---- calendar, reminders, timers, notes
    if ((m = c.match(/^(?:put|add|save)\s+(?:the\s+|my\s+)?(.+?)\s+(?:in|on|to|into)\s+(?:my\s+|the\s+)?calendar$/i))) {
      const dep = DEP.test(m[1]); const p = parseWhen(m[1]);
      return S("event", { title: dep ? "Food delivery" : stripText(p.text) || "Event", when: p.when || 0 }, { free: true, dep, early: false });
    }
    if ((m = c.match(/^(?:add|create|schedule|put|make|book)\s+(?:an?\s+)?(?:event|meeting|calendar event|appointment|call)\s+(.+)$/i))) {
      const p = parseWhen(m[1]);
      let title = stripText(p.text) || "Meeting";
      if (/^(with|for|about)\b/i.test(title)) title = "Meeting " + title;
      return S("event", { title, when: p.when || 0 }, { free: true });
    }
    if ((m = c.match(/^(?:set\s+(?:a\s+|an\s+)?)?timer\s+(?:for\s+)?(.+)$/i)) || (m = c.match(/^(\d+|[a-z]+)\s+(minute|second|hour)s?\s+timer$/i))) {
      const p = parseWhen("for " + (m[2] ? `${m[1]} ${m[2]}s` : m[1]));
      if (p.seconds) return S("timer", { seconds: p.seconds, label: "Timer" });
      return S("unknown", { text: c }, { free: true });
    }
    if ((m = c.match(/^(?:set\s+(?:an?\s+)?alarm|wake me up)\s*(?:for|at)?\s*(.+)$/i))) {
      const p = parseWhen("at " + m[1].replace(/^at\s+/i, ""));
      if (p.when && /\d|o'?clock|am|pm|morning|evening/i.test(m[1])) return S("timer", { at: p.when, label: "Alarm" }, { free: true });
      return S("unknown", { text: c }, { free: true });
    }
    if ((m = c.match(/^remind me(?:\s+to)?\s+(.+)$/i)) || (m = c.match(/^(?:add|create|set)\s+(?:a\s+)?reminder(?:\s+to)?\s+(.+)$/i))) {
      const dep = DEP.test(m[1]); const p = parseWhen(m[1]);
      return S("reminder", { text: stripText(p.text), when: p.when || 0 }, { free: true, dep, early: !dep });
    }
    if ((m = c.match(/^(?:take|make|create|add|write)\s+(?:a\s+)?(?:new\s+)?note(?:\s+(?:saying|that|to say|about|:))?\s*(.*)$/i)) || (m = c.match(/^note(?:\s+down)?\s+(.+)$/i)))
      return S("note", { text: stripText(m[1]) }, { free: true });

    // ---- music controls and volume (whatever is playing on the phone)
    const MEDIA = "(?:\\s+(?:the\\s+)?(?:music|song|track|video|playback|audio|podcast|it|this|spotify|youtube))?";
    if (new RegExp(`^(?:pause|hold)${MEDIA}$`, "i").test(lc) || /^stop\s+(?:the\s+)?(?:music|song|video|playback|audio|podcast)$/.test(lc)) return S("media", { action: "pause" });
    if (new RegExp(`^(?:resume|unpause|continue playing|keep playing|play)${MEDIA}$`, "i").test(lc) && !/^play\s+(?:this|it|spotify|youtube)$/.test(lc) || /^(resume|unpause)$/.test(lc)) return S("media", { action: "play" });
    if (/^(?:(?:play\s+(?:the\s+)?)?next(?:\s+(?:song|track|video|one))?|skip(?:\s+(?:this|the))?(?:\s+(?:song|track|video|one))?)$/.test(lc)) return S("media", { action: "next" });
    if (/^(?:(?:play\s+(?:the\s+)?)?(?:previous|last)\s+(?:song|track|video|one)|previous|go back (?:a|one) (?:song|track))$/.test(lc)) return S("media", { action: "previous" });
    if ((m = lc.match(/^(?:set\s+(?:the\s+)?)?volume\s+(?:to\s+)?(\d{1,3})\s*(?:%|percent)?$/))) return S("volume", { dir: "set", level: Math.min(100, +m[1]) });
    if (/^(?:turn\s+(?:it|the\s+(?:volume|music|sound))\s+up|volume\s+up|(?:increase|raise)\s+(?:the\s+)?volume|louder)$/.test(lc)) return S("volume", { dir: "up" });
    if (/^(?:turn\s+(?:it|the\s+(?:volume|music|sound))\s+down|volume\s+down|(?:decrease|lower|reduce)\s+(?:the\s+)?volume|quieter|softer)$/.test(lc)) return S("volume", { dir: "down" });
    if (/^mute(?:\s+(?:the\s+)?(?:music|sound|volume|phone|it))?$/.test(lc)) return S("volume", { dir: "mute" });
    if (/^unmute(?:\s+(?:the\s+)?(?:music|sound|volume|phone|it))?$/.test(lc)) return S("volume", { dir: "unmute" });

    // ---- the phone and the computer themselves
    const DEV = [
      [/^(?:turn\s+(?:on|off)\s+(?:the\s+)?(?:flash ?light|torch)|(?:flash ?light|torch)\s+(?:on|off))$/, () => /off/.test(lc) ? "flashlight_off" : "flashlight_on"],
      [/^(?:turn\s+(?:on|off)\s+)?(?:do not disturb|dnd|silent mode)(?:\s+(?:on|off))?$/, () => /off/.test(lc) ? "dnd_off" : "dnd_on"],
      [/^(?:find|ring|where'?s|where is)\s+my\s+phone$/, () => "find_phone"],
      [/^lock\s+(?:my\s+|the\s+)?(?:phone|screen|computer|laptop|mac|pc)$/, () => "lock"],
      [/^(?:turn\s+(?:on|off)\s+)?dark\s+mode(?:\s+(?:on|off))?$/, () => /off/.test(lc) ? "dark_off" : "dark_on"],
      [/^(?:(?:turn|make)\s+(?:the\s+)?(?:screen\s+)?brightness\s+(?:up|down)|brightness\s+(?:up|down)|(?:increase|decrease|lower|raise)\s+(?:the\s+)?brightness)$/, () => /down|decrease|lower/.test(lc) ? "brightness_down" : "brightness_up"],
    ];
    for (const [re, act] of DEV) if (re.test(lc)) return S("device", { action: act(), ...(/computer|laptop|mac|pc/.test(lc) ? { on: "computer" } : /phone/.test(lc) && /^lock/.test(lc) ? { on: "phone" } : {}) });
    if ((m = lc.match(/^(?:set\s+(?:the\s+)?)?brightness\s+(?:to\s+)?(\d{1,3})\s*(?:%|percent)?$/))) return S("device", { action: "brightness_set", value: Math.min(100, +m[1]) });

    // ---- calls, texts, notifications, protocols
    if ((m = c.match(/^(?:sms|send\s+(?:an?\s+)?(?:sms|text message)\s+to)\s+(.+?)(?:\s*[,:]\s*|\s+(?:saying|that says|that|to say)\s+)(.+)$/i))) return S("sms", { to: stripText(m[1]), text: stripText(m[2]) }, { free: true });
    if (/^(?:read|check|show|any)\s+(?:me\s+)?(?:my\s+)?(?:new\s+|latest\s+|unread\s+)?(?:messages|notifications|texts)$/.test(lc)) return S("notifications", {});
    if ((m = lc.match(/^(?:run|start|begin|activate|engage|initiate)\s+(?:the\s+|my\s+)?(.+?)\s+protocol$/)) || (m = lc.match(/^(good morning|good night|focus mode|focus|lockdown)$/)))
      return S("protocol", { name: m[1].replace(/ mode$/, "") });

    // ---- groceries: into the cart (paying is always a separate step)
    if ((m = c.match(/^(?:add|put)\s+(.+?)\s+(?:to|in|into)\s+(?:my\s+|the\s+)?(?:(blinkit|zepto|instamart|bigbasket)\s+)?(?:cart|basket)(?:\s+(?:on|in|from)\s+(blinkit|zepto|instamart|bigbasket))?$/i)))
      return S("add_to_cart", { item: stripText(m[1]).replace(/^(?:some|a|an|the)\s+/i, ""), from: (m[2] || m[3] || "blinkit").toLowerCase() }, { free: true });

    // ---- search, music, maps
    if ((m = c.match(new RegExp(`^(?:search\\s+(?:on\\s+)?)?(${ENGINES})\\s+for\\s+(.+)$`, "i"))))
      return S("search", { q: stripText(m[2]), engine: m[1].toLowerCase() }, { free: true });
    if ((m = c.match(new RegExp(`^(?:search|google|look up|lookup)(?:\\s+for)?\\s+(.+?)(?:\\s+(?:on|in|using)\\s+(${ENGINES}))?$`, "i"))))
      return S("search", { q: stripText(m[1]), engine: (m[2] || "google").toLowerCase() }, { free: true });
    if ((m = c.match(/^type\s+(?:in\s+)?(.+?)(?:\s+(?:in|into)\s+(?:the\s+)?search(?:\s+(?:bar|box))?)?$/i))) {
      const st = S("search", { q: stripText(m[1]), engine: "google" }, { free: true });
      st[0].typed = true;
      return st;
    }
    if ((m = c.match(new RegExp(`^(?:show(?: me)?|find(?: me)?|shop for|browse|look for)\\s+(.+?)\\s+(?:on|in)\\s+(${SHOP_ENGINES})(?:\\s+app)?$`, "i"))))
      return S("search", { q: stripText(m[1]), engine: m[2].toLowerCase() }, { free: true });
    if ((m = c.match(/^play\s+(.+?)(?:\s+(?:on|in|from)\s+(spotify|youtube|youtube music))?$/i)))
      return S("play", { q: stripText(m[1]), where: (m[2] || "youtube").toLowerCase() }, { free: true });
    if ((m = c.match(/^(?:navigate|take me|directions|get directions|drive|how do i get)\s+(?:to\s+)?(.+)$/i)))
      return S("directions", { to: stripText(m[1]) }, { free: true });

    // ---- open app / site
    if ((m = c.match(/^(?:open|launch|start|go to|bring up|show|pull up)\s+(?:up\s+)?(?:the\s+|my\s+)?(.+?)(?:\s+(?:shopping\s+)?(?:app|application))?$/i))) {
      // "open ajio website" / "open ajio web" asks for the site; "open ajio" and "open ajio app" mean the app.
      const w = stripText(m[1]).toLowerCase().match(/^(.+?)\s+(?:web ?site|web|online)$/);
      const t0 = w && SITES[APP_ALIAS[w[1]] || w[1]] ? w[1] : stripText(m[1]).toLowerCase(), t = APP_ALIAS[t0] || t0;
      if (w && t0 === w[1]) return S("open_app", { app: t, web: true }, { early: false });
      // "open google" may still become "open google pay" (locked) or "open google maps": don't fire early on a prefix.
      const longer = [...Object.keys(SITES), ...this.blocked].some(k => k.startsWith(t + " "));
      if (this.blocked.includes(t)) return S("open_app", { app: t });
      if (SITES[t]) return S("open_app", { app: t }, { early: !longer });
      if (/^[\w-]+\.(com|in|org|io|dev|ai|net|co)(\/\S*)?$/.test(t)) return S("open_app", { app: t });
      // More than an app's name ("aditi's instagram chat", "my reels on insta"): the brain works out what to open and how.
      if (t.split(/\s+/).length > 3 || NOT_A_NAME.test(t)) return S("unknown", { text: c }, { free: true });
      // A plain name I don't know: the server looks for that app on your device (found, or the brain takes over)
      return S("open_app", { app: t }, { early: false, free: true });
    }
    return S("unknown", { text: c }, { free: true });
  }

  _message(rest, c) {
    // A person's or group's name: 1-4 words, not the start of a sentence ("the report", "him that").
    const looksLikeName = n => { const w = String(n || "").trim().split(/\s+/); return w.length >= 1 && w.length <= 4 && !/^(?:the|a|an|my|our|your|his|her|their|it|this|that|him|them|me|us|everyone|all)$/i.test(w[0]) && !NOT_A_NAME_MSG.test(n); };
    // "<name> [on whatsapp] [saying|that|:] <text>"  or  "<name> <text>"
    // The message tool is WhatsApp only. Any other app named ("on Instagram", "via Telegram") goes to the brain,
    // which opens that app and works it on screen; it must never quietly become a WhatsApp message.
    if (OTHER_CHAT.test(c)) return [new Step("unknown", { text: c }, { clause: c, free: true })];
    let r = rest.replace(/^(?:it|this|that)\s+to\s+/i, "").replace(/^to\s+/i, "");
    const lr = r.toLowerCase();
    let name = null, text = "", known = false;
    // Speech engines write names with capitals: "Aditi Sinha good night (on WhatsApp)" → "Aditi Sinha" + "good night",
    // "Aditi Sinha" alone → that name, words still to come. Only for two or more capitalised words in a row.
    const caps = rest.replace(/^(?:it|this|that)\s+to\s+/i, "").replace(/^to\s+/i, "").match(/^((?:[A-Z][\w.'’-]*)(?:\s+[A-Z][\w.'’-]*){1,3})(?=\s|$)(.*)$/);
    if (caps) {
      const words = caps[1].split(/\s+/), keep = [];
      for (const w of words) { if (CAP_NOT_NAME.test(w)) break; keep.push(w); }
      const after = (words.slice(keep.length).join(" ") + caps[2]).replace(/\s+on\s+whatsapp[.!]?\s*$/i, "").trim();
      if (keep.length >= 2 && (!after || /^[a-z0-9'"“]|^(?:I|I'm|I'll|I've)\b/.test(after) || CAP_NOT_NAME.test(after.split(/\s+/)[0])) && !/^(?:saying|that|:)/i.test(after)) {
        name = keep.join(" "); text = after ? " saying " + after : ""; known = true;
      }
    }
    // "<name> saying|that|: <text>": the words before the separator are the whole name ("Aditi Sinha", not "Aditi").
    const sep = !name && r.match(/^(.+?)(?:\s+on\s+whatsapp)?(?:\s*[,:]\s*|\s+(?:saying|that says|that|to say|and say)\s+)(.+)$/i);
    if (sep && looksLikeName(sep[1]) && !/^(?:an?\s+)?(?:whatsapp\s+)?(?:message|text|msg)\b/i.test(sep[1])) {
      const said = stripText(sep[1]).replace(/\s+(?:an?\s+)?(?:quick\s+)?(?:whatsapp\s+)?(?:message|text|msg|whatsapp)$/i, "");
      const hit = this.contacts.find(([n]) => n === said.toLowerCase());
      name = hit ? hit[1] : said; known = !!hit; text = " saying " + sep[2];
    }
    if (!name) for (const [n, canon] of this.contacts) {
      if (lr === n || lr.startsWith(n + " ") || lr.startsWith(n + ",") || lr.startsWith(n + ":")) {
        // "Message Aditi Sinha good night": a capitalised word right after the name is likely its surname, so
        // where the name ends isn't clear. The brain works it out instead of sending "Sinha good night" to "Aditi".
        if (/^\s+[A-Z][a-z]+\b/.test(r.slice(n.length)) && !/^\s+(?:I|I'm|Im|I'll|Hi|Hey|Hello|Ok|Okay|Good|Happy|Thanks|Thank|Sorry|Please|Can|Will|Are|Where|When|What|How|Did|Do|Call|Coming|On|See|Reached|Running|Wait|Yes|No)\b/.test(r.slice(n.length)))
          return [new Step("unknown", { text: c }, { clause: c, free: true })];
        name = canon; known = true; text = r.slice(n.length); break;
      }
    }
    // "<text> to <contact>": send "hi" to mom, send a message saying hi to Riya on WhatsApp
    if (!name) for (const [n, canon] of this.contacts) {
      const m = r.match(new RegExp(`^(.+?)\\s+to\\s+${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\s+on\\s+whatsapp)?[.!]?$`, "i"));
      if (m) { name = canon; known = true; text = m[1].replace(/^(?:an?\s+)?(?:whatsapp\s+)?(?:message|text|msg)\b\s*/i, ""); break; }
    }
    // Anyone in WhatsApp, said clearly: "good night to Aditi Sinha on WhatsApp", "Aditi Sinha saying good night".
    let clear = !!name;
    if (!name) {
      const m = /\bon\s+whatsapp\b/i.test(c) && r.match(/^(.+?)\s+to\s+(.+?)\s+on\s+whatsapp[.!]?$/i);
      if (m && looksLikeName(m[2])) { name = stripText(m[2]); text = m[1].replace(/^(?:an?\s+)?(?:whatsapp\s+)?(?:message|text|msg)\s+(?:saying\s+)?/i, ""); clear = true; }
    }
    if (!name) {
      const m = r.match(/^(.+?)(?:\s+on\s+whatsapp)?(?:\s*[,:]\s*|\s+(?:saying|that says|that|to say|and say)\s+)(.+)$/i);
      if (m) { name = stripText(m[1]); text = m[2]; clear = looksLikeName(name); } else { name = r.split(/\s+/)[0]; text = r.slice(name.length); }
    }
    // Not someone J.A.S.S.I knows and not said clearly: the brain works out who you mean. Never a guessed split.
    const ln = name.toLowerCase();
    if (!known && !clear && this.contacts.length && !this.contacts.some(([n]) => n === ln || (ln.length >= 3 && n.startsWith(ln))))
      return [new Step("unknown", { text: c }, { clause: c, free: true })];
    // "msg aditi sinha": one leftover word with no "saying" is most likely a surname, not a message. A contact saved
    // as just "Aditi" may not be that person, so the brain checks instead of guessing.
    // "send Aditi a message saying hi", "drop Aditi a WhatsApp that…": the words "a message" are never the message.
    text = text.replace(/^\s*(?:an?\s+)?(?:quick\s+)?(?:whatsapp\s+)?(?:message|text|msg|whatsapp|note|line)\b(?=\s*(?:$|[,:]|saying\b|that\b|to say\b|and say\b|on\s+whatsapp\b))/i, "");
    const said = /^\s*(?:on\s+whatsapp)?\s*(?:[,:]|saying|that says|that|to say|and say)\s*/i.test(text);
    const one = stripText(text).toLowerCase();
    if (!said && /^[a-z]+$/.test(one) && !ONE_WORD_MSG.has(one)) return [new Step("unknown", { text: c }, { clause: c, free: true })];
    text = text.replace(/^\s*(?:on\s+whatsapp)?\s*(?:[,:]|saying|that says|that|to say|and say)?\s*/i, "");
    const dep = DEP.test(text);
    return [new Step("message", { to: name, text: stripText(text) }, { clause: c, free: true, dep, early: !dep })];
  }
}
