# J.A.S.S.I — Just Another Smart System Interface

**One assistant for all your apps. You talk, it acts, and a safety guard in code decides what needs your OK.**

wHACKiest 2026 · Track 1: *Make MCP Matter* · Team J.A.S.S.I (MSRIT) · Final round · **v0.5.12**

<p align="center">
  <a href="docs/intro.mp4"><img src="docs/intro.webp" alt="J.A.S.S.I starting up: a spark becomes a ball of particles, the ball becomes J.A.S.S.I's figure, and it says Good morning" width="100%"></a>
  <br>
  <sub>J.A.S.S.I starting up: a spark, a ball of particles, then the figure. <a href="docs/intro.mp4">▶ Full-quality video (MP4)</a></sub>
</p>

> "Order my usual and put the delivery time in my calendar and WhatsApp Riya the ETA."
> → 3 apps, 1 Code Mode script. Safe steps start **while you are still talking**. Anything that reaches another person waits for your yes.

### Where it has been tested

| Platform | How much |
|---|---|
| **macOS** | Tested the most. Daily use on a MacBook Air (Apple silicon). |
| **Windows** | Tested second, on real Windows PCs. |
| **Android** | Tested third, on a real phone and the Android emulator. |
| **iOS** | **Tested only in the iOS Simulator.** No real iPhone yet. |

---

## Download

| Device | Get it | Version | Needs |
|---|---|---|---|
| **Mac** (Apple silicon and Intel) | [**JASSI-macos.dmg**](https://github.com/Pulin-PC/J.A.S.S.I/releases/latest/download/JASSI-macos.dmg) | 0.5.10, updates itself to the newest | macOS 11 or newer |
| **Windows** | [**JASSI-windows-setup.exe**](https://github.com/Pulin-PC/J.A.S.S.I/releases/latest/download/JASSI-windows-setup.exe) | 0.5.10, updates itself to the newest | Windows 10 or 11, 64-bit |
| **Android** | [**JASSI-android.apk**](https://github.com/Pulin-PC/J.A.S.S.I/releases/latest/download/JASSI-android.apk) | 0.5.12 | Android 8.0 or newer, plus your Mac or Windows PC |
| **iPhone** | No download: [build it with Xcode](#iphone-simulator-only) | Simulator only | Xcode 16 or newer |

All versions are on the [Releases page](https://github.com/Pulin-PC/J.A.S.S.I/releases). Windows builds: [Code signing policy](CODE_SIGNING_POLICY.md).

These are **test builds**, not signed with a store or Apple developer identity, so your computer or phone warns you once. Install them only from this page. Sign-in is with Google and is **invite only**.

---

## How it runs now: on your own computer

J.A.S.S.I no longer needs a hosted site. **The Mac or Windows app carries its own J.A.S.S.I server** and starts it in the background. Your phone talks to that computer through your J.A.S.S.I account.

- **Your computer does the work.** The server, the safety guard, your diary and your memory all live on it. Without the internet, everything that doesn't need the internet still works.
- **The thinking brain is your own Claude Code login.** No API key. Questions and big tasks the quick parser doesn't know go to Claude Code on your computer, and it can only act through J.A.S.S.I's tools, so the same guard checks everything it does.
- **Your phone is a remote and a second pair of hands.** The Android app signs in with the same Google account and sends your requests to your computer (through a Supabase relay). Things done *on the phone* (opening an app, sending a WhatsApp from the phone) happen on the phone.
- **Actions stay on the device that asked.** Ask on the phone and it acts on the phone; ask on the Mac and it acts on the Mac. Nothing runs on a locked phone.
- **Updates arrive by themselves.** Server and screen changes reach the Mac and Windows apps as signed update packs within minutes, without asking for permissions again.

---

## Installation guides

### Mac

1. Download [JASSI-macos.dmg](https://github.com/Pulin-PC/J.A.S.S.I/releases/latest/download/JASSI-macos.dmg), open it and drag **J.A.S.S.I** into **Applications**.
2. Open it once. macOS says it can't check the app: press **Done**, then go to **System Settings → Privacy & Security**, scroll down and press **Open Anyway**. (On macOS 14 or older: right-click the app → **Open**.)
3. If macOS says the app is **damaged**, run this in Terminal, then open it again:
   ```bash
   xattr -dr com.apple.quarantine "/Applications/J.A.S.S.I.app"
   ```
4. Allow **Microphone** and **Notifications** when asked. For screen control, turn J.A.S.S.I on under **System Settings → Privacy & Security → Accessibility**.
5. For the thinking brain: install [Claude Code](https://claude.com/claude-code) and log in once (`claude`, then `/login`). Without it, quick commands still work.
6. Sign in with Google when it asks (or later in **Settings → Account → Phone link**). This switches on the phone link and the live voice once the owner approves you.

Payments are approved with Touch ID. While J.A.S.S.I works another app, stop it with the **Stop** banner or **Control + Option + Esc**.

### Windows

1. Install with one command (this avoids SmartScreen blocking the download). Press the Windows key, type **PowerShell**, open it, paste this and press Enter:
   ```powershell
   $f="$env:TEMP\JASSI-setup.exe"; iwr https://github.com/Pulin-PC/J.A.S.S.I/releases/latest/download/JASSI-windows-setup.exe -OutFile $f -UseBasicParsing; Start-Process $f
   ```
   Or download [JASSI-windows-setup.exe](https://github.com/Pulin-PC/J.A.S.S.I/releases/latest/download/JASSI-windows-setup.exe) in the browser and choose **Keep anyway**, then on **Windows protected your PC** press **More info → Run anyway**.
2. Open **J.A.S.S.I** from the Start menu. It starts its own server; nothing else to install.
3. For the thinking brain: install Claude Code and log in once, as on the Mac.
4. Allow the microphone (**Settings → Privacy & security → Microphone**). Set up **Windows Hello** to approve payments with it.
5. Sign in with Google when it asks (or later in **Settings → Account → Phone link**), as on the Mac.

Stop screen control with the **Stop** banner or **Ctrl + Alt + Esc**. J.A.S.S.I cannot click inside programs running as administrator.

### Android

1. Your Mac or Windows PC must be on, with J.A.S.S.I open and signed in (above).
2. On the phone, download [JASSI-android.apk](https://github.com/Pulin-PC/J.A.S.S.I/releases/latest/download/JASSI-android.apk) and open it. If asked, allow your browser to **install unknown apps**, then **Install**. If Play Protect warns you: **More details → Install anyway**.
3. Open **J.A.S.S.I**, tap **Sign in with Google** and use the **same Google account** as on the computer.
4. **For screen control:** turn J.A.S.S.I on under **Settings → Accessibility**. On Android 13 or newer you may first see **Restricted setting**: open **Settings → Apps → J.A.S.S.I → ⋮ → Allow restricted settings**, confirm, and go back to Accessibility.
5. Set up a fingerprint or face on the phone to approve payments with it.

With the computer off, the phone says so instead of hanging. Some phones' battery savers may stop screen control.

### iPhone (Simulator only)

The iOS app has **only been run in the iOS Simulator**. Apple doesn't let any iPhone app control other apps, so screen control isn't there.

1. Get the code:
   ```bash
   git clone -b native-ios https://github.com/Pulin-PC/J.A.S.S.I.git jassi-ios
   ```
2. Open `jassi-ios/apps/ios/JASSI.xcodeproj` in Xcode 16 or newer, pick an iPhone simulator and press **Run**.

---

## What it does

| Feature | What you see |
|---|---|
| **A face made of particles** | J.A.S.S.I is a purple contour-line figure with an orange-gold core, made of particles. It forms from a spark, rests as a ball, greets you, and moves when it listens, works and talks. Apps, schedule, diary and money slide in from the left; the activity feed from the right. |
| **Live voice** | Say **"Jassi"** and talk like on a call. ElevenLabs live speech-to-text is the ears and streaming text-to-speech is the voice. It never hears itself, stops listening when you finish a sentence, and hangs up after 5 s of silence. Saying **"Jassi"** while it talks stops it. The floating bubble has mute and stop buttons and shows the reply as it speaks. |
| **Acts mid-sentence** | A fast grammar parser reads your words *as you speak* and starts safe steps (open an app, search, set a timer) before you finish. It never acts on half a sentence ("play Sahiba by…" waits for the song name), and words that point at something still to find ("send *that link*") go to the brain instead. Money never moves mid-sentence. |
| **Code Mode** | Several steps in one sentence become **one small script** that makes every tool call in a sandbox, with no AI round trip per step. You watch it run line by line. |
| **Safety guard (in code, not in a prompt)** | Reading → automatic. Anything that reaches other people → **Yes/No**. Payments under your limit (₹5,000 by default) → automatic. At or over it, over the daily limit, or started by something it *read* → **fingerprint**. Bank, UPI, ID and password apps → **locked**. |
| **Prompt-injection guard** | "Read my emails" flags the scam email that tries to give the AI orders. Once the brain has read an email or a web page, its payments need your fingerprint. |
| **Screen control** | On Mac, Windows and Android, J.A.S.S.I works apps that have no connection of their own: it reads the screen as text and taps for you, with a Stop banner. It asks once before working an app ("yes, always" remembers it). Send and Delete buttons ask every time; pay buttons need your fingerprint. |
| **WhatsApp, end to end** | "WhatsApp Riya that I'm on my way": an approval card shows within a second on the device you asked from; say yes and it opens WhatsApp, types and sends. It can also call people and send files (documents, photos, PDFs). |
| **Its own browser** | For web tasks ("find the best-reviewed perfume under ₹2,000"), J.A.S.S.I drives its own Chrome window. Account sign-in, password, security and payment consoles are off limits to it. |
| **Background jobs** | Give it a big, many-step task ("research X, write a report and email it to my boss"). It plans, works in the background, asks only where it really must (payments always ask), and notifies you when it's done or needs you. The **Jobs** screen shows each plan and step. |
| **Memory you own (Obsidian)** | Every action (done, declined or blocked) and everything you said is written as markdown in an Obsidian vault on your computer, with a note per person and per app linked to the day. The **Memory** screen shows it as a live map with search, filters and *Open in Obsidian*. |
| **Official MCP connections** | In Settings → Apps → *More apps*, connect a company's own MCP server (Notion, Linear, Jira & Confluence, Zomato, Swiggy, Canva…) with your own login, or paste any MCP link. Every tool passes the same guard. |
| **J.A.S.S.I as an MCP server** | Every J.A.S.S.I tool is also served over MCP at `/mcp`. Claude Code or any other MCP client gets **the same guard, approvals and diary**. |
| **J.A.S.S.I Pay (Razorpay test mode)** | Payments become real Razorpay **test** orders; big ones ask for your fingerprint and open a Razorpay test payment link, then write "Paid" in the diary. Live keys are refused. |
| **Gmail and Calendar** | "Draft an email to Rahul saying…" leaves a real draft in your Gmail. Sending always asks first. Events go into your real Google Calendar once you press *Connect*. |
| **Business brief** | Sales vs target, orders, margin, complaints, cash, overdue payments, low stock, meetings, and **3 next steps, one tap each**. |
| **Live observability** | Requests per minute, errors, average and P95 latency and active devices, from real event logs: <https://jassi-observability.pages.dev> |
| **Quest 3 room (experiment)** | A mixed-reality view for Meta Quest 3: the memory map floating in your room, a talking J.A.S.S.I hologram, and a bin to drop memories into. Code in `public/quest/` on `main`. |

### Honest notes

- **No real money moves.** Payments are Razorpay test mode or a local test ledger.
- **Swiggy/Zomato and business numbers use demo data** (`data/demo.json`) unless you connect the companies' own MCP servers.
- **Windows and Android are tested less than the Mac**, and **iOS only in the Simulator** (see [Where it has been tested](#where-it-has-been-tested)).
- The brain needs Claude Code logged in on your computer. If it's missing, everything except open questions still works.
- In a plain browser, or on a device with no fingerprint sensor, payments use a hold-to-approve button.

---

## Run it from source

Needs **Node 20+** and **Chrome** (for voice in the browser). The newest code is on the **`own-computer-desktop`** branch (see [Branches](#branches)).

```bash
git clone -b own-computer-desktop https://github.com/Pulin-PC/J.A.S.S.I.git
cd J.A.S.S.I
npm ci
npm start
```

Open the address it prints. Tap the figure (or press **Space**) and talk, or type a command.

`npm start` also starts the brain: Claude Code with **your own login** (no API key). If it says you're logged out, run `claude` and type `/login`. Model and effort: `JASSI_CLAUDE_MODEL` / `JASSI_CLAUDE_EFFORT` in `.env` (see `.env.example`). Turn the brain off with `JASSI_BRAIN=off`.

To build the Mac/Windows app yourself, see [`apps/desktop/README.md`](https://github.com/Pulin-PC/J.A.S.S.I/blob/own-computer-desktop/apps/desktop/README.md). The Android app is in `apps/android` on the `own-computer-android` branch.

**Try:**
- `Order my usual and put the delivery time in my calendar and WhatsApp Riya the ETA`
- `Open YouTube and search for lofi beats and set a timer for 10 minutes`
- `Pay 250 to Rahul for chai` (automatic) · `Order lunch for the team` (₹6,840 → fingerprint)
- `Read my emails` (scam check) · `Open Google Pay` (locked) · `Brief me`
- `Research the three best budget earbuds and email me a report` (background job)

### Use J.A.S.S.I from Claude Code (MCP)

Open **⚙ Settings → AI apps (MCP)** and copy the command. On your own computer it looks like this:

```bash
claude mcp add --transport http jassi http://localhost:7777/mcp
```

Then ask Claude Code to *"pay Aditi ₹6,000 for the hackathon parts using jassi"*. The fingerprint prompt pops up in J.A.S.S.I, and Claude only gets the result after you approve.

### Tests

```bash
npm test
```

---

## How it works

```mermaid
flowchart LR
  V["You: voice or text<br/>Mac, Windows, Android"] --> P["Quick parser<br/>acts mid-sentence"]
  V --> B["Thinking brain<br/>your Claude Code"]
  PH["Android phone"] -->|relay via Supabase| P
  X["Any MCP client"] --> M["MCP endpoint"]
  P --> CM["Code Mode<br/>one script, many calls"]
  B -->|MCP| M
  J["Background jobs"] --> G
  M --> G
  CM --> G{"Safety guard<br/>auto, yes/no, fingerprint, locked"}
  G -->|needs OK| A["Approval card<br/>on the device that asked"]
  A --> T
  G -->|auto| T["Tools<br/>WhatsApp, Gmail, Calendar, browser<br/>screen control, MCP apps, J.A.S.S.I Pay"]
  T --> D["Memory<br/>Obsidian vault on your computer"]
  T --> R["Reply: voice + screen"]
```
Everything in the middle (parser, Code Mode, guard, jobs, tools, memory) runs in the J.A.S.S.I server on your own computer.

| Folder | What's inside |
|---|---|
| `public/holo.js`, `holo.css` | The particle figure. |
| `public/live.js` | Live voice: ElevenLabs speech-to-text and text-to-speech, turn-taking, "Jassi" to stop it. |
| `public/reflex.js` | The mid-sentence parser (runs in the browser and in Node). |
| `public/app.js`, `index.html` | The main screen: live speech, action feed, Code Mode view, approvals, brief. |
| `public/jobs.js`, `memory.js` | The Jobs and Memory screens. |
| `server/guard.js` | The safety guard. All the rules live here. |
| `server/tools.js` | Every tool, and `call()`, the single door every action goes through (guard → your OK → run → diary). |
| `server/codemode.js`, `isolate.js`, `sandbox.js` | Code Mode: one script, many tool calls, in a sandbox. |
| `server/jobs.js`, `jobperm.js` | Background jobs and when they must ask you. |
| `server/browser.js` | J.A.S.S.I's own Chrome window. |
| `server/device.js`, `phone.js`, `shell.js` | Screen control and phone actions through the native apps. |
| `server/vault.js`, `memory.js` | Memory as an Obsidian vault. |
| `server/mcp.js`, `mcpclient.js` | MCP server and MCP client. |
| `server/razorpay.js` | J.A.S.S.I Pay on Razorpay test mode. |
| `server/relay.js`, `account.js` | The phone link and your account (Supabase). |
| `brain/bridge.js` | The brain: one warm Claude Code process, acting only through J.A.S.S.I's MCP tools. |
| `apps/desktop` | The Mac and Windows app (Tauri 2, Rust). |
| `supabase/` | Accounts, devices, logs and the relay. |
| `worker/` | The old Cloudflare host from Round 1 (kept, no longer used). |

**How "mid-sentence" works:** every time the speech engine sends new words, the sentence is parsed again into clauses (`open youtube` | `search for lofi beats` | `set a timer…`). A clause starts as soon as it is safe:
- **finished clauses** (you have moved on: "… and \<verb\>") start right away;
- **the last clause** waits for the end of your sentence, so it never acts on half of it;
- **free text** ("saying …", "search …") waits until the clause ends;
- **money and dependent steps** ("the ETA") wait for the end of the sentence and run together as one Code Mode script.

## Branches

| Branch | What's on it |
|---|---|
| `own-computer-desktop` | **Newest code:** the server, screens and the Mac/Windows app (v0.5.12). |
| `own-computer-android` | The Android app (v0.5.12). |
| `native-ios` | The iOS app (Simulator only). |
| `main` | This page, the Quest 3 room, and the Round 1 code. |

---
MIT licence · Built for wHACKiest 2026 (CodeRIT, Ramaiah Institute of Technology).
