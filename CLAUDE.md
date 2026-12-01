# Rules for any AI coding agent working on J.A.S.S.I

These rules apply to everyone's Claude (Pulin, Gatik, Aditi, …) in every branch of this repo.

## 1. Working code is frozen

**Gatik, Aditi: tell your Claude to read this file before every change.** If your change needs to touch anything in
section 2, ask Pulin first. **New features go out only after Pulin has tested them on his Mac (section 4).**

When Pulin says a feature **works**, that code is frozen.

- When you make a change or add a feature, **do not touch the code of a working feature**: no edits, refactors,
  renames, "small improvements" or re-routing, even if it looks related or sits in a shared file.
- Put new work in new code paths. If shared code really has to change, **stop and ask Pulin first**. Name the
  working feature that could break.
- Before you commit or release, diff against the last approved build. Check that every working flow below still
  behaves exactly the same. If one doesn't, undo your change; don't patch around it.

Why: on 1 Dec 2026 a profile change ("each person sees their own profile") changed which device ID the page used.
Approval cards then stopped reaching the screen, and every WhatsApp send timed out after 60 s as "declined". The
feature worked at 12am and was broken by an unrelated change.

## 2. Working, do not touch (approved by Pulin)

Add a line here every time Pulin confirms something works.

- **WhatsApp messages and calls from the Mac app** (approved 30 Nov 2026, ~12am build): the approval card shows,
  the message is sent, and the call starts. Code paths: `public/here.js` (device and page IDs), the live event
  stream in `public/app.js` (`connect`/`reconnect`/`eventsUrl`), `server/device.js`, `server/phone.js`,
  `server/jarvis.js` (`call_person`).
- **Approval cards** ("needs your OK"): they reach the device and page that asked, within a second.
- **Opening apps** (`open_app`) and **screen control** (`screen_open`/`screen_read`/`screen_act`).
  Changed on Pulin's request, 2 Dec 2026 (being tested by him): the "may I work in this app?" question can be
  answered **"yes, always"** by voice; that app is then not asked again (`screenTrusted` in settings; its Settings
  switch forgets it). A Send or Delete button still asks every time, money still needs the fingerprint, locked apps
  stay locked. The brain may now attach a file in WhatsApp by working the screen (words still go through `send_message`).
- **The thinking brain** (Claude Code via `brain/bridge.js`): it answers in a few seconds.
- **WhatsApp send from the Mac, end to end** (approved 1 Dec 2026, 0.5.4): the approval card shows within a second,
  then J.A.S.S.I opens WhatsApp, types the message and sends it on its own.
- **Device IDs are permanent** (approved 1 Dec 2026): pairing again only renews the token; the ID, app list,
  reminders and tracked messages stay. Code paths: `pairDevice` in `server/device.js`, and `deviceKey`,
  `ensurePaired` and `keepScan` in `public/app.js` (the page keeps the ID under the one key
  `jassi.device.local`, never per email). `setHereUser("")` in `refresh()` must stay as it is.
- **Obsidian vault and the Memory screen** (approved 1 Dec 2026; Mac 0.5.5+422d7f6, Android 0.5.6): every diary entry
  also updates linked People/App notes, and the Memory button shows them as a live map with search, filters and
  "Open in Obsidian". Code paths: `server/vault.js`, `server/memory.js`, `public/memory.js`, `public/memory.css`,
  the `rt.memoryRoute` line in `server/api.js`, and the vault lines in `server/index.js`.
- **J.A.S.S.I Pay on Razorpay test mode** (approved 1 Dec 2026): with test keys in the data folder's `.env`
  (`RAZORPAY_KEY_ID`/`RAZORPAY_KEY_SECRET`, `rzp_test_…` only; live keys are refused), a payment under the
  "pay on its own" limit becomes a Razorpay test order, and one at or over it asks for the fingerprint, opens a Razorpay
  test payment link and writes "Paid" in the diary once Razorpay says it's paid. Code paths: `server/razorpay.js`,
  `payRazorpay` and the `pay` tool's `run` in `server/tools.js`, the Razorpay lines in `server/index.js`, the
  `razorpay:` line in `snapshot()` in `server/api.js`, and the J.A.S.S.I Pay tile note in `public/setup.js`.
- **The particle-figure look** (approved 2 Dec 2026, web pack 0.5.5+9cbc5b3): the main screen is a purple contour-line bust
  with an orange-gold face and veins, made of particles; it forms from a spark, rests as a ball, greets you, follows
  listening/working/talking, and loosens a little under the mouse. Apps, schedule, diary and money slide in from the
  left, the activity feed from the right. Code paths: `public/holo.js`, `public/holo.css`, and the layout in
  `public/index.html`. Don't redesign the body without asking Pulin: he went through several before approving this one.
- **Live voice turn-taking and the bubble's mute and stop** (approved 2 Dec 2026, Mac/Windows 0.5.10, Android 0.5.10):
  J.A.S.S.I never hears itself (the mic is shut while it works and talks, plus a short tail), stops listening the
  moment you finish a sentence, and closes the call after 5 s of silence. The bubble shows mute and stop while awake,
  an amber muted look, and the reply word by word in its caption. Code paths: `public/live.js`, the voice part of
  `public/app.js` (`createLive` hooks, `onNative("bubble")`), `apps/desktop/src/bubble.rs`, `apps/desktop/ui/bubble.*`,
  and on Android `Bubble.kt`, `BubbleViews.kt` (`ControlsView`), `BubbleGeometry.kt`, `Presence.kt`.
  Changed on Pulin's request, 2 Dec 2026 (being tested by him, not yet approved): **you can talk over J.A.S.S.I to
  stop it.** While it talks the mic now stays open (while it works in silence it is shut as before), and
  `overheard()` in `public/live.js` decides what counts as you. The rule above all: it must never stop because of its
  own voice, so a call starts strict (only "Jassi stop", "stop it", "hold on"… cut in) and plain speech cuts in only
  after the mic has heard nothing for 4 s of J.A.S.S.I talking. Don't loosen those rules without asking Pulin.
  Switch: `localStorage["jassi.cutin"] = "off"` gives the old behaviour.

## 3. Other standing rules

- Every change must work on Android, Mac and Windows (iOS where possible).
- Actions stay on the device that asked. Nothing runs on a locked phone.
- Updates must never ask again for permissions, passwords or Keychain access (Mac releases keep the same signing
  certificate).
- Commits are made as the person, with no AI co-author lines.

## 4. Pulin tests new features on his Mac before they go out

Added 1 Dec 2026. Nothing new reaches everyone until Pulin has tried it on his Mac and said it's approved.

- Build and test the feature on your own computer first.
- Until Pulin approves, **do not push it to the shared branches** (`main`, `own-computer`, `own-computer-desktop`,
  `own-computer-android`, `native-*`), and **do not ship it** (no `release-web.sh`, no `release.sh`). To hand it
  to Pulin, push it to your own branch (for example `feat/aditi-…` or `feat/gatik-…`) and tell him what to test.
- Pulin tests a test copy run from that branch, on its own port and with its own data folder (for example
  `PORT=7788 JASSI_DATA=<a new folder> npm start`), so his installed app is never touched.
- Only after he says it's approved: merge or push to the shared branch, then ship. When he approves something,
  add it to section 2.
