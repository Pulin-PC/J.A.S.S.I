# Rules for any AI coding agent working on J.A.S.S.I

These rules apply to everyone's Claude (Pulin, Gatik, Aditi, …) in every branch of this repo.

## 1. Working code is frozen

**Gatik, Aditi: tell your Claude to read this file before every change.** If your change needs to touch anything in
section 2, ask Pulin first.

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
- **The thinking brain** (Claude Code via `brain/bridge.js`): it answers in a few seconds.
- **WhatsApp send from the Mac, end to end** (approved 1 Dec 2026, 0.5.4): the approval card shows within a second,
  then J.A.S.S.I opens WhatsApp, types the message and sends it on its own.
- **Device IDs are permanent** (approved 1 Dec 2026): pairing again only renews the token; the ID, app list,
  reminders and tracked messages stay. Code paths: `pairDevice` in `server/device.js`, and `deviceKey`,
  `ensurePaired` and `keepScan` in `public/app.js` (the page keeps the ID under the one key
  `jassi.device.local`, never per email). `setHereUser("")` in `refresh()` must stay as it is.

## 3. Other standing rules

- Every change must work on Android, Mac and Windows (iOS where possible).
- Actions stay on the device that asked. Nothing runs on a locked phone.
- Updates must never ask again for permissions, passwords or Keychain access (Mac releases keep the same signing
  certificate).
- Commits are made as the person, with no AI co-author lines.
