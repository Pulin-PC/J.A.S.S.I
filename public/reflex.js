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
  "show|give|stop|call|save|write|brief|what|how|cancel|delete|remove|move|reschedule|snooze|wake|direct";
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

// A request for the brief is a short command ("brief me", "how's the business today"). The same words inside a long
// sentence ("…it'll give you a daily morning brief of what you're doing") are talk, not a command.
const isBrief = t => BRIEF.test(t) && String(t).trim().split(/\s+/).length <= 8;
// Messages in any app but WhatsApp (the message tool is WhatsApp only).
const OTHER_CHAT = /\b(?:on|via|in|through|over|using)\s+(?:instagram|insta|ig|telegram|sms|imessage|messages|messenger|facebook|fb|snapchat|snap|linkedin|slack|discord|signal|teams|twitter|x|email|e-mail|mail|gmail)\b/i;
// Not words to send, but a pointer to something that has to be found or made first: "it", "that link", "the report",
// "the YouTube link of that song", "those results". "the report is ready" is a sentence, so it is a message.
const POINTS_AT = /^(?:(?:it|this|that|these|those|them|the same)|(?:(?:the|that|this|those|these|its|his|her|their|my|your|a|an|some)\s+)?(?:[\w'’.-]+\s+){0,3}(?:links?|urls?|reports?|results?|summary|summaries|lists?|details|info|information|files?|documents?|docs?|pdfs?|photos?|pictures?|pics?|images?|screenshots?|videos?|songs?|locations?|address|notes|articles?|pages?|products?|options|findings|research|answers?|recipes?|prices?|quotes?|drafts?|essays?|letters?|stor(?:y|ies)|poems?|presentations?|decks?|slides|spreadsheets?|sheets?|invoices?|receipts?|resumes?|cvs?|attachments?|papers?|assignments?|word (?:file|doc|document)|docx|txt|scripts?)(?:,?\s+(?:of|for|about|from|on|i|you|we|which|that|whatever|what)\b.*)?)[.!]?$/i;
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

// "at 6 pm", "in 10 minutes", "tomorrow at 9", "next Friday evening", "on 5th December", "every day at 8"
//   -> { text (what's left), when (ms)|null, seconds|null, hasDate, hasTime, repeat }
const WORDNUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11,
  twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, "forty five": 45, fifty: 50, "half an": 30, an: 1, a: 1 };
const num = s => { s = String(s).trim().toLowerCase(); return /^\d+$/.test(s) ? +s : WORDNUM[s]; };
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const WDAY = "(sunday|monday|tuesday|wednesday|thursday|friday|saturday)";
const AP = "(a\\.?m\\.?|p\\.?m\\.?|in the morning|in the afternoon|in the evening|at night|o'?clock)";

export function parseWhen(text, now = new Date()) {
  let t = ` ${text} `;
  let when = null, seconds = null, hasDate = false, hasTime = false, repeat = "", part = "";
  const day = new Date(now);
  const take = m => { t = t.replace(m[0], " "); };
  const toDay = n => { day.setDate(day.getDate() + n); hasDate = true; };
  const weekday = (name, prefix) => { let d = (WEEKDAYS.indexOf(name) - now.getDay() + 7) % 7; if (!d && prefix !== "this") d = 7; toDay(d); };
  let m = t.match(new RegExp(`\\b(?:every|each)\\s+(?:single\\s+)?(day|morning|evening|night|week|month|weekday|${WDAY.slice(1, -1)})s?\\b|\\b(daily|everyday|weekly|monthly|(?:on )?weekdays)\\b`, "i"));
  if (m) {
    const w = (m[1] || m[2]).toLowerCase();
    repeat = /weekday/.test(w) ? "weekdays" : /^week/.test(w) ? "weekly" : /^month/.test(w) ? "monthly" : WEEKDAYS.includes(w) ? "weekly" : "daily";
    if (WEEKDAYS.includes(w)) weekday(w, "this");
    if (/^(morning|evening|night)$/.test(w)) part = w;
    take(m);
  }
  if ((m = t.match(/\b(day after tomorrow|tomorrow|tonight|today)(?:'s|’s)?(?=\W)/i))) {
    const w = m[1].toLowerCase();
    toDay(w.startsWith("day after") ? 2 : w === "tomorrow" ? 1 : 0);
    if (w === "tonight") part = "tonight";
    take(m);
  } else if ((m = t.match(new RegExp(`\\b(?:(next|this|coming)\\s+|on\\s+)?${WDAY}(?:'s|’s)?(?=\\W)`, "i"))) && !hasDate) {
    weekday(m[2].toLowerCase(), (m[1] || "").toLowerCase()); take(m);
  } else if ((m = t.match(new RegExp(`\\b(?:on\\s+)?(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}\\b(?:,?\\s+(\\d{4}))?`, "i")))
    || (m = t.match(new RegExp(`\\b(?:on\\s+)?${MONTH}\\s+(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\b(?!\\s*(?::|am|pm))(?:,?\\s+(\\d{4}))?`, "i")))) {
    const dFirst = /^\d/.test(m[1]), date = +(dFirst ? m[1] : m[2]), month = MONTHS.indexOf((dFirst ? m[2] : m[1]).slice(0, 3).toLowerCase());
    day.setFullYear(m[3] ? +m[3] : now.getFullYear(), month, date); hasDate = true;
    if (!m[3] && day < now && day.toDateString() !== now.toDateString()) day.setFullYear(now.getFullYear() + 1);
    take(m);
  } else if ((m = t.match(/\bon\s+(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)\b/i))) {
    day.setDate(+m[1]); if (+m[1] < now.getDate()) day.setMonth(day.getMonth() + 1); hasDate = true; take(m);
  } else if ((m = t.match(/\b(?:in|after)\s+(\d+|[a-z]+)\s+(days?|weeks?)\b/i)) && num(m[1]) !== undefined) {
    toDay(num(m[1]) * (m[2][0].toLowerCase() === "w" ? 7 : 1)); take(m);
  } else if ((m = t.match(/\bnext\s+week\b/i))) { toDay(7); take(m); }
  m = t.match(/\b(?:in|for|after)\s+(\d+|[a-z]+(?: an)?)\s+(seconds?|secs?|minutes?|mins?|hours?|hrs?)\b/i);
  if (m && num(m[1]) !== undefined) {
    const n = num(m[1]); const u = m[2].toLowerCase();
    seconds = u.startsWith("h") ? n * 3600 : u.startsWith("s") ? n : n * 60;
    when = new Date(now.getTime() + seconds * 1000); hasTime = hasDate = true;
    take(m);
  }
  const at = (h, mi, ap) => {
    if (ap.startsWith("pm") || /afternoon|evening|night/.test(ap)) h = (h % 12) + 12;
    else if (ap.startsWith("am") || ap.includes("morning")) h = h % 12;
    else if (part === "tonight" || part === "evening" || part === "night") h = (h % 12) + 12;
    else if (part !== "morning" && h < 8) h += 12;
    const c = new Date(day); c.setHours(h % 24, mi, 0, 0);
    if (c < now && !hasDate) c.setTime(c.getTime() + (h < 12 && !ap ? 12 : 24) * 3600e3);
    when = c; seconds = null; hasTime = true;
  };
  // "evening at 7", "this morning": the part of the day also says which half of the clock
  if ((m = t.match(/\b(?:(?:in the|this|early)\s+)?(morning|afternoon|evening|night)\b/i)) && !/\b(?:in the|at)\s+(?:morning|afternoon|evening|night)\b/i.test(t.replace(m[0], m[0].trim())) ) { part = part || m[1].toLowerCase(); }
  const partMatch = m;
  const clockRe = new RegExp(`\\b(?:at|by|around|@)\\s+(\\d{1,2}|[a-z]+)(?:[:.](\\d{2}))?\\s*${AP}?(?=\\W)`, "gi");
  let c = null;
  for (const x of t.matchAll(clockRe)) if (num(x[1]) !== undefined && num(x[1]) <= 24 && !/^(a|an)$/i.test(x[1])) { c = x; break; }
  c ||= t.match(/\b(\d{1,2})(?:[:.](\d{2}))?\s*(a\.?m\.?|p\.?m\.?|o'?clock)(?=\W)/i) || t.match(/\b([01]?\d|2[0-3]):([0-5]\d)()(?=\W)/);
  if (c) { at(num(c[1]), +(c[2] || 0), (c[3] || "").toLowerCase().replace(/\./g, "")); take(c); }
  else if ((m = t.match(/\b(?:at\s+)?(noon|midday|midnight)\b/i))) { at(/midnight/i.test(m[1]) ? 0 : 12, 0, /midnight/i.test(m[1]) ? "am" : "pm"); take(m); }
  else if (!when && part) { at({ morning: 9, afternoon: 15, evening: 18, night: 20, tonight: 20 }[part], 0, part === "morning" ? "am" : "pm"); }
  if (part && partMatch) t = t.replace(partMatch[0], " ");
  if (!when && (hasDate && day.toDateString() !== now.toDateString() || repeat)) { when = new Date(day); when.setHours(9, 0, 0, 0); if (when < now) when.setDate(when.getDate() + 1); }
  const left = t.replace(/\s+/g, " ").trim().replace(/^[\s,.]+|[\s,.]+$/g, "").replace(/(?:^|\s+)(?:on|at|by|from|for|around)$/i, "").trim();
  return { text: left, when: when ? when.getTime() : null, seconds, hasDate, hasTime, repeat };
}

// An alarm's clock time: "7", "6:30 am", "six thirty", "half past five". Alarms mean the morning unless you say otherwise.
export function parseClock(text) {
  const t = String(text || "").toLowerCase().replace(/\./g, m => (m)).replace(/a\.m\.?/g, "am").replace(/p\.m\.?/g, "pm");
  const HOUR = "(\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)";
  let h, mi = 0, m;
  if ((m = t.match(new RegExp(`\\bhalf past ${HOUR}\\b`)))) { h = num(m[1]); mi = 30; }
  else if ((m = t.match(new RegExp(`\\bquarter past ${HOUR}\\b`)))) { h = num(m[1]); mi = 15; }
  else if ((m = t.match(new RegExp(`\\bquarter to ${HOUR}\\b`)))) { h = (num(m[1]) + 23) % 24; mi = 45; }
  else if ((m = t.match(new RegExp(`\\b${HOUR}(?:(?:[:.]|\\s)([0-5]\\d)\\b|\\s+(fifteen|thirty|forty five)\\b)?`)))) { h = num(m[1]); mi = m[2] ? +m[2] : m[3] ? num(m[3]) : 0; }
  else if (/\bnoon\b/.test(t)) h = 12;
  else if (/\bmidnight\b/.test(t)) h = 0;
  else return null;
  if (/\d\s*pm\b|\bpm\b|evening|afternoon|tonight|at night/.test(t)) h = (h % 12) + 12;
  else if (/\d\s*am\b|\bam\b|morning/.test(t)) h = h % 12;
  if (h > 23 || mi > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}`;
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
    if (isBrief(text)) return [new Step("brief", {}, { clause: text })];
    const asked = this.question(text);
    if (asked) return [asked];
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
    // "open Google Maps and navigate to X" is one thing: the directions open Maps themselves.
    for (let i = steps.length - 1; i > 0; i--) if (steps[i].kind === "directions" && steps[i - 1].kind === "open_app" && /maps?$/.test(steps[i - 1].args.app)) steps.splice(i - 1, 1);
    // "type X" only means a search right after opening a site that has one ("open youtube and type X"); otherwise the brain decides.
    return steps.map((st, i) => st.typed && !(steps[i - 1]?.kind === "open_app" && ENGINES.split("|").includes(steps[i - 1].args.app))
      ? new Step("ask", { text: st.clause }, { free: true, clause: st.clause }) : st);
  }

  // "Did Riya reply?", "What's on my calendar tomorrow?", "Is this worth buying?", "How do I get to MG Road?"
  question(text) {
    const q = text.replace(/[\s.!?]+$/, "");
    let m;
    const S = (k, a = {}) => new Step(k, a, { clause: text, free: true });
    if ((m = q.match(/^(?:did|has|have)\s+(.+?)\s+(?:reply|replied|respond|responded|answer|answered|text(?:ed)? back|message(?:d)? back|write back|written back)(?:\s+(?:to me|yet|back|on whats ?app|to my (?:message|text|email|mail)))*$/i)))
      return S("replies", { to: /^(anyone|anybody|someone|they|he|she)$/i.test(m[1]) ? "" : stripText(m[1]) });
    if ((m = q.match(/^(?:check(?: for)?|any|are there(?: any)?|show(?: me)?)\s+(?:new\s+|my\s+)?(?:repl(?:y|ies)|responses?)(?:\s+from\s+(.+?))?(?:\s+yet)?$/i))) return S("replies", { to: stripText(m[1] || "") });
    if ((m = q.match(/^(?:what(?:'s|’s| is| do i have)|do i have anything|show(?: me)?|check|read(?: me)?|list)\s*(?:are\s+)?(?:on\s+|in\s+|for\s+)?(?:my\s+)?(?:calendar|schedule|agenda|events|reminders|meetings|appointments|day|plans?)?\s*(today|tomorrow|this week|next week|this month)?$/i))
      && /calendar|schedule|agenda|events|reminders|meetings|appointments|plans?|have/i.test(q)) {
      const span = (m[1] || "").toLowerCase();
      return S("calendar_list", span ? { days: span === "today" ? 1 : span === "tomorrow" ? 2 : span === "this month" ? 30 : span === "next week" ? 14 : 7 } : {});
    }
    if (/^(?:what are|show(?: me)?|list|check)\s+(?:all\s+)?(?:my\s+)?alarms$/i.test(q)) return S("alarm_show");
    const nav = this.navigation(q);
    if (nav) return nav;
    if ((m = q.match(/^(?:research|do (?:some )?research on|look into)\s+(?:the\s+)?(.+)$/i))
      || (m = q.match(/^(?:is|are)\s+(?:the\s+|a\s+|an\s+)?(.+?)\s+(?:really\s+)?(?:worth\s+(?:it|buying|the money|the price|getting)|any good|a good buy)$/i))
      || (m = q.match(/^should i (?:buy|get|order)\s+(?:the\s+|a\s+|an\s+)?(.+)$/i))
      || (m = q.match(/^(?:find|get|check|show(?: me)?|read|search(?: for)?|what are)?\s*(?:the\s+)?(?:product\s+|customer\s+|user\s+)?reviews?\s+(?:of|for|on|about)\s+(?:the\s+)?(.+)$/i))
      || (m = q.match(/^(?:what do (?:people|customers|users|reviewers) (?:say|think) (?:about|of))\s+(?:the\s+)?(.+)$/i)))
      return S("research", { product: stripText(m[1]) });
    return null;
  }

  // "Navigate to …", "start navigation to …", "show me the way to …", "take me home", "walking directions to …"
  navigation(c) {
    let s = c.replace(/[\s.!?,]+$/, "").replace(/\s+(?:using|on|in|with|via)\s+(?:google\s+)?maps?$/i, "");
    const mode = /\b(?:walk(?:ing)?|on foot)\b/i.test(s) ? "walking" : /\b(?:two[\s-]?wheeler|motor ?bike|scooter|by bike|on (?:my )?bike)\b/i.test(s) ? "two-wheeler" : /\b(?:public transport|by (?:metro|bus|train)|transit)\b/i.test(s) ? "transit" : "";
    if (mode) s = s.replace(/\s*\b(?:by (?:walking|walk|two[\s-]?wheeler|motor ?bike|scooter|bike|public transport|metro|bus|train|car)|on (?:foot|(?:my )?(?:bike|scooter))|walking(?=\s+(?:directions|route|navigation))|transit(?=\s+directions))\b/ig, "").replace(/^walk(?:ing)?\s+me\s+to/i, "take me to").trim();
    const m = s.match(/^(?:(?:start|begin|open|get|show(?: me)?|give me|i need|find)\s+)?(?:the\s+)?(?:navigation|navigating|directions?|route|way)\s+(?:to|towards|for)\s+(.+)$/i)
      || s.match(/^(?:navigate|take|direct|guide|drive|walk)(?:\s+me)?(?:\s+the\s+way)?\s+(?:to|towards)\s+(.+)$/i)
      || s.match(/^(?:navigate|take me|drive)\s+(home|to home|back home)$/i)
      || s.match(/^(?:how do i (?:get|go|reach)(?:\s+to)?|how to (?:get|go|reach)(?:\s+to)?)\s+(.+)$/i)
      || s.match(/^(?:navigate|directions)\s+(.+)$/i);
    if (!m) return null;
    const to = stripText(m[1]).replace(/^(?:to|the way to)\s+/i, "").replace(/^(?:back\s+)?home$/i, "home");
    return to ? new Step("directions", { to, ...(mode ? { mode } : {}) }, { clause: c, free: true }) : null;
  }

  // Alarms, reminders and calendar changes: which of the three it is comes from your words.
  planning(c, lc) {
    const S = (k, a = {}, o = {}) => [new Step(k, a, { clause: c, free: true, ...o })];
    const t = c.replace(/[\s.!?,]+$/, "").replace(/\b(a|p)\.m\.?/gi, "$1m");
    let m;
    // "to 6 pm" keeps its day; "to Friday" keeps its time.
    const keep = p => ({ ...(p.hasTime && !p.hasDate ? { keepDate: true } : {}), ...(p.hasDate && !p.hasTime ? { keepTime: true } : {}) });
    const q = s => stripText(String(s).replace(/^(?:my|the|that|this|a|an)\s+/i, "").replace(/\s+(?:on|at|from|in)\s*$/i, ""));
    // ---- alarms (the phone's Clock app)
    if ((m = t.match(/^snooze(?:\s+(?:the\s+|my\s+)?alarm)?(?:\s+(?:for\s+)?(\d+|[a-z]+)\s*(?:minutes?|mins?))?$/i))) return S("alarm_snooze", { minutes: m[1] ? num(m[1]) || 10 : 10 });
    if ((m = t.match(/^(?:change|move|reschedule|edit|update|shift|reset)\s+(?:my\s+|the\s+)?(.*?)\s*\balarm\b\s*(.*?)\s+to\s+(.+)$/i))) {
      const from = parseClock(`${m[1]} ${m[2]}`), to = parseClock(m[3]);
      return to ? S("alarm_edit", { time: from || "", to }) : S("unknown", { text: c });
    }
    if ((m = t.match(/^(?:cancel|delete|remove|turn off|switch off|disable|stop|dismiss|clear)\s+(?:my\s+|the\s+)?(.*?)\s*\balarms?\b\s*(.*)$/i))) {
      if (/\ball\b/i.test(m[1])) return S("unknown", { text: c });
      const time = parseClock(`${m[1]} ${m[2].replace(/^(?:at|for)\s+/i, "")}`);
      return S("alarm_cancel", { time: time || "", ...(!time && /^(?:stop|dismiss|turn off|switch off)/i.test(t) ? { ringing: true } : {}) });
    }
    if ((m = t.match(/^(?:(?:set|create|put|add|make|start)\s+(?:an?\s+|another\s+|my\s+)?(?:(daily|weekday|weekend|morning)\s+)?alarm|alarm|wake me(?:\s+up)?)\b\s*(.*)$/i))) {
      let rest = `${m[2]}`, label = "", days = "";
      const l = rest.match(/\s+(?:called|named|labell?ed|to|saying|for(?=\s+(?!\d)(?!(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|half|quarter|noon|midnight)\b)[a-z]))\s+(?!morning|tomorrow|today|every)(.+)$/i);
      if (l && !/\b(?:quarter to)\b/i.test(rest)) { label = stripText(l[1]); rest = rest.slice(0, l.index); }
      const d = rest.match(/\b(?:every\s*day|daily|(?:on\s+)?(?:every\s+)?week(?:day|end)s?|(?:every|on)\s+(?:(?:sun|mon|tues|wednes|thurs|fri|satur)days?(?:\s*(?:,|and)\s*)?)+)\b/i);
      if (d || /^(daily|weekday|weekend)$/i.test(m[1] || "")) {
        const w = (d ? d[0] : m[1]).toLowerCase();
        days = /every\s*day|daily/.test(w) ? "daily" : /weekday/.test(w) ? "weekdays" : /weekend/.test(w) ? "weekends" : (w.match(/(?:sun|mon|tues|wednes|thurs|fri|satur)day/g) || []).join(",");
        if (d) rest = rest.replace(d[0], " ");
      }
      const rel = rest.match(/\b(?:in|after)\s+(\d+|[a-z]+(?: an)?)\s+(minutes?|mins?|hours?|hrs?)\b/i);
      let time = null, at = 0;
      if (rel && num(rel[1]) !== undefined) {
        at = Date.now() + num(rel[1]) * (rel[2][0].toLowerCase() === "h" ? 3600e3 : 60e3);
        const x = new Date(at); time = `${String(x.getHours()).padStart(2, "0")}:${String(x.getMinutes()).padStart(2, "0")}`;
      } else {
        time = parseClock(rest);
        // a date further off than the next 24 hours can't be a Clock alarm: the server says so
        const p = parseWhen(rest.replace(/^\s*(?:for|at)\s+/i, "at "));
        if (time && p.hasDate && p.when) { const x = new Date(p.when); const [h, mi] = time.split(":").map(Number); x.setHours(h, mi, 0, 0); if (x - Date.now() > 86400e3) at = x.getTime(); }
      }
      return time ? S("alarm", { time, ...(days ? { days } : {}), ...(label ? { label } : {}), ...(at ? { at } : {}) }) : S("unknown", { text: c });
    }
    // ---- reminders
    if ((m = t.match(/^(?:change|move|reschedule|shift|postpone|update)\s+(?:my\s+|the\s+)?(?:(.*?)\s+)?reminder(?:\s+(?:to|about|for)\s+(.*?))??\s+(?:to|until)\s+((?:\d|today|tomorrow|tonight|next|noon|midnight|(?:sun|mon|tues|wednes|thurs|fri|satur)day).*)$/i))) {
      const p = parseWhen(/^\d/.test(m[3]) ? "at " + m[3] : m[3]);
      if (p.when) return S("reminder_move", { reminder: q(`${m[1] || ""} ${m[2] || ""}`), when: p.when, ...keep(p) });
      return S("unknown", { text: c });
    }
    if ((m = t.match(/^(?:cancel|delete|remove|clear|drop)\s+(?:my\s+|the\s+)?(?:(.*?)\s+)?(?:reminder|timer)(?:\s+(?:to|about|for|of)\s+(.+))?$/i)))
      return S("reminder_delete", { reminder: q(`${m[1] || ""} ${m[2] || ""}`) });
    if ((m = t.match(/^(?:please\s+)?(?:remind me|don'?t let me forget|do not let me forget|(?:add|create|set|make)\s+(?:a\s+|an\s+)?(?:daily\s+|weekly\s+)?reminder)\b\s*(.*)$/i))) {
      const body = m[1] || "", dep = DEP.test(body), p = parseWhen(body);
      const text = stripText(p.text.replace(/^(?:(?:to|about|that|for|of)\s+)+/i, "").replace(/\s+(?:to|about)$/i, ""));
      const repeat = p.repeat || (/\b(daily|weekly)\s+reminder/i.exec(t)?.[1] || "").toLowerCase();
      return S("reminder", { text, when: p.when || 0, ...(repeat ? { repeat } : {}) }, { dep, early: !dep && !!p.when });
    }
    // ---- calendar
    const EVENT = "(?:meeting|event|appointment|call|class|session|interview|lunch|dinner|breakfast|party|flight|train|demo|review|stand-?up|reservation|booking|exam)";
    if ((m = t.match(/^(?:move|reschedule|shift|postpone|prepone|push|change)\s+(?:my\s+|the\s+)?(.+?)\s+(?:to|until|till)\s+((?:\d|today|tomorrow|tonight|day after|next|noon|midnight|(?:sun|mon|tues|wednes|thurs|fri|satur)day).*)$/i))
      && (new RegExp(EVENT, "i").test(m[1]) || /^(?:reschedule|postpone|prepone)/i.test(t))) {
      const was = parseWhen(m[1]), p = parseWhen(/^\d/.test(m[2]) ? "at " + m[2] : m[2]);
      if (!p.when) return S("unknown", { text: c });
      return S("event_move", { event: q(was.text), on: was.hasDate ? was.when : 0, when: p.when, ...keep(p) });
    }
    if ((m = t.match(new RegExp(`^(?:cancel|delete|remove|drop)\\s+(?:my\\s+|the\\s+)?(.*?\\b${EVENT}s?\\b.*?)(?:\\s+from\\s+(?:my\\s+|the\\s+)?calendar)?$`, "i")))
      || (m = t.match(/^(?:cancel|delete|remove|drop)\s+(?:my\s+|the\s+)?(.+?)\s+from\s+(?:my\s+|the\s+)?calendar$/i))) {
      const p = parseWhen(m[1]);
      return S("event_delete", { event: q(p.text), on: p.hasDate || p.hasTime ? p.when : 0 });
    }
    const event = (body, title0) => {
      const dep = DEP.test(body);
      let rest = body, duration = 0;
      const d = rest.match(/\s+for\s+(\d+|an?|half an|[a-z]+)\s+(minutes?|mins?|hours?|hrs?)\b/i);
      if (d && num(d[1]) !== undefined) { duration = num(d[1]) * (d[2][0].toLowerCase() === "h" ? 60 : 1); if (/half an/i.test(d[1])) duration = 30; rest = rest.replace(d[0], " "); }
      const range = rest.match(/\bfrom\s+(\d{1,2}(?::\d\d)?)\s*(am|pm)?\s*(?:to|till|until|-)\s*(\d{1,2}(?::\d\d)?)\s*(am|pm)?\b/i);
      if (range) {
        const mins = (v, ap) => { const [h, mm] = v.split(":").map(Number); return ((h % 12) + (/pm/i.test(ap || "") ? 12 : 0)) * 60 + (mm || 0); };
        duration = (mins(range[3], range[4] || range[2]) - mins(range[1], range[2] || range[4]) + 1440) % 720 || 60;
        rest = rest.replace(range[0], ` at ${range[1]} ${range[2] || range[4] || ""} `);
      }
      const p = parseWhen(rest);
      let title = dep ? "Food delivery" : stripText(p.text.replace(/^(?:called|titled|named)\s+/i, "")) || title0;
      if (/^(with|for|about)\b/i.test(title)) title = `${title0} ${title}`;
      title = title.replace(/^./, x => x.toUpperCase());
      return S("event", { title, when: p.when || 0, ...(duration ? { duration } : {}), ...(p.repeat ? { repeat: p.repeat } : {}) }, { dep, early: false });
    };
    if ((m = t.match(/^(?:put|add|save|create|schedule)\s+(?:the\s+|my\s+|an?\s+)?(.+?)\s+(?:in|on|to|into)\s+(?:my\s+|the\s+)?(?:google\s+)?calendar\b(.*)$/i))) return event(`${m[1]} ${m[2]}`, "Event");
    if ((m = t.match(new RegExp(`^(?:add|create|schedule|put|make|book|set up|set)\\s+(?:an?\\s+|the\\s+|my\\s+)?(?:new\\s+)?(?:calendar\\s+)?(${EVENT}|calendar entry)\\b\\s*(.*)$`, "i")))) {
      const kind = /^(event|calendar entry)$/i.test(m[1]) ? "Meeting" : m[1].replace(/^./, x => x.toUpperCase());
      return event(m[2], kind);
    }
    if ((m = t.match(/^schedule\s+(.+)$/i)) && parseWhen(m[1]).when) return event(m[1], "Event");
    if ((m = t.match(/^(?:add|create|put|book)\s+(?:an?\s+|my\s+)?(.+?\s+(?:meeting|appointment|class|session|interview))\b\s*(.*)$/i)) && parseWhen(m[2]).when) {
      return event(`${m[1]} ${m[2]}`, "Meeting");
    }
    return null;
  }

  clause(c) {
    const lc = c.toLowerCase().replace(/^[\s.!?,]+|[\s.!?,]+$/g, "");
    if (!lc) return [];
    const S = (k, a = {}, o = {}) => [new Step(k, a, { clause: c, ...o })];
    let m;

    if (/^(stop|cancel|never ?mind|be quiet|shut up|quiet|that'?s all)$/.test(lc)) return S("stop");
    if (isBrief(lc)) return S("brief");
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
    // "draft ..." never sends: it leaves the email in Drafts for you to read over. Only the words you dictate go in
    // directly; "email Rahul about the deck" is written properly by the brain.
    const mail = c.match(/^(?:(draft|prepare|write (?:up )?a draft of)\s+(?:an?\s+)?(?:e-?mail|mail|reply|note)\s+(?:to|for)|(?:send|write|compose)\s+(?:an?\s+)?(?:e-?mail|mail)\s+to|e-?mail)\s+(.+?)(?:\s+(?:with\s+(?:the\s+)?)?subject\s+(.+?))?\s*(?:\bsaying\b|\bthat says\b|\bwith (?:the )?(?:message|body)\b|\bbody\b|(?<=\S)\s+that\b|:)\s+(.+)$/i);
    if (mail && mail[2].trim().split(/\s+/).length <= 9) return S(mail[1] ? "draft_email" : "email", { to: stripText(mail[2]), ...(mail[3] ? { subject: stripText(mail[3].replace(/\s+and$/i, "")) } : {}), text: stripText(mail[4]) }, { free: true });
    if (/^(?:(?:draft|prepare|send|write|compose)\s+(?:an?\s+)?(?:e-?mail|mail|reply)\b|e-?mail\s)/i.test(c)) return S("unknown", { text: c }, { free: true });
    if (/^send\s+(the\s+)?(payment\s+)?reminders?/.test(lc)) return S("chase_unpaid", {}, { free: true });

    // ---- alarms, reminders, calendar
    const nav = this.navigation(c);
    if (nav) return [nav];
    const plan = this.planning(c, lc);
    if (plan) return plan;
    if ((m = c.match(/^(?:set\s+(?:a\s+|an\s+)?)?timer\s+(?:for\s+)?(.+)$/i)) || (m = c.match(/^(\d+|[a-z]+)\s+(minute|second|hour)s?\s+timer$/i))) {
      const p = parseWhen("for " + (m[2] ? `${m[1]} ${m[2]}s` : m[1]));
      if (p.seconds) return S("timer", { seconds: p.seconds, label: "Timer" });
      return S("unknown", { text: c }, { free: true });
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
    // "send that link to Aditi", "send the report to Riya", "send it to Mom", "the YouTube link of that song": words
    // that point at something still to be found or made are never the message. The brain finds the thing, then sends
    // it. (It used to send the bare word "link".) Said with "saying …" or a colon, the words go exactly as spoken.
    if (!/^\s*(?:on\s+whatsapp)?\s*(?:[,:]|saying|that says|to say|and say)\s*/i.test(text) && POINTS_AT.test(stripText(text)))
      return [new Step("unknown", { text: c }, { clause: c, free: true })];
    const said = /^\s*(?:on\s+whatsapp)?\s*(?:[,:]|saying|that says|that|to say|and say)\s*/i.test(text);
    const one = stripText(text).toLowerCase();
    if (!said && /^[a-z]+$/.test(one) && !ONE_WORD_MSG.has(one)) return [new Step("unknown", { text: c }, { clause: c, free: true })];
    text = text.replace(/^\s*(?:on\s+whatsapp)?\s*(?:[,:]|saying|that says|that|to say|and say)?\s*/i, "");
    const dep = DEP.test(text);
    return [new Step("message", { to: name, text: stripText(text) }, { clause: c, free: true, dep, early: !dep })];
  }
}
