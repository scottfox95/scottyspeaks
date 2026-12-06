# ScottySpeaks 3 (SS3): the plan

December 5, 2026. Plan only: nothing in the app has changed yet. Built from three independent reviews of `main` at 893b5cf (v0.3.15), each given the same prompt ([reviews/prompt.md](reviews/prompt.md)):

- [Gemini 4 Neon](reviews/neon.md), through Antigravity
- [Fable 5.2](reviews/fable.md), through Claude Code
- [Codex gpt-6-astra](reviews/codex.md)

Where a review cites a bug, I checked it in the code before using it here.

## The one-paragraph version

SS3 is the same engine as SS2, which is already excellent: Parakeet on the Neural Engine in 74 ms, guarded local polish, a paste that never loses text, and "sounds like" learning. The engine doesn't need replacing. What changes is everything between "Alon gets a link" and "Alon's first sentence appears in Mail". SS3 needs:

- a real Apple Developer ID with notarization, so the app opens with no Terminal step;
- a five-screen first run that asks for each permission only when it's needed, then watches System Settings and moves on by itself the moment access is granted;
- one recommended setup, with no choosing between models, providers or keys;
- an Update button in the menu bar;
- an Advanced switch that hides everything a client doesn't need. On Scott's Macs it stays on.

**Don't rewrite; subtract and harden.** All three reviewers reached that independently.

**For Scott, SS3 also becomes a better Granola** (added December 5). Meetings are detected and recorded on the Mac. His own jottings are turned into full notes with a summary and action items, each checked against the transcript, then filed in Obsidian automatically. A brief appears before each call, built from the calendar and past notes. See "Meetings: a better Granola". That's milestone M1.5, after dictation-first M1.

"10x better" here means:

| | SS2 today | SS3 target |
|---|---|---|
| Install | Unzip, then a Terminal `xattr` command | Open the DMG and drag the app to Applications |
| Time to first dictation for a new person | Unknown; needs Scott on the phone | Under 3 minutes, no help |
| Permission prompts | Microphone pops up at boot; a developer-worded alert talks about "OLD PERMISSIONS" | Each one asked when it's needed, explained, and detected live |
| Choices during setup | Engine, model, provider and API-key fields | None: one recommended setup |
| Updates | A button buried in Settings | "Update ready, restart" in the menu bar; one click; permissions kept |

## Where the three agree

- **Keep Electron and the SS2 pipeline.** This is product hardening, not a rewrite.
- **Developer ID, hardened runtime, notarization and stapling are the root fix.** Today the build is self-signed with `--timestamp=none` (`scripts/sign-mac-app.js:128`) and has `notarize: false` (`electron-builder.json`). That combination is why other Macs need `xattr`. Notarization would reject it as it stands.
- **The permission flow is the biggest UX problem.** Every reviewer found the same three faults:
  - The microphone prompt fires at boot (`main.js:270`).
  - The `osascript` "OLD PERMISSIONS" dialog appears even on a brand-new Mac (`clipboard.js:304`).
  - Accessibility is cached in localStorage and checked only on mount (`usePermissions.ts:112`, `:246`). It is never asked with `isTrustedAccessibilityClient(true)`, and nothing polls for the grant.
- **Onboarding today is a settings page.** It shows the full model picker with cloud keys and base URLs (`OnboardingFlow.tsx:618`). The 2.5 GB polish model is a manual button, and the pedal is pitched to everyone. "Try it" passes as soon as you type anything (`:762`).
- **Fully on-device by default: no account, no keys, and never Scott's keys.** Bring-your-own-key moves to Advanced, and keys move to `safeStorage`.
- **Ask for Screen Recording only when someone first records a call or the screen.** Never during onboarding.
- **Input Monitoring is not needed.** The Globe listener is an active event tap (`macos-globe-listener.swift:122`), which Accessibility already covers.
- **One build with an Advanced (Power) switch,** not separate builds for friends and for Scott.
- **Apple Silicon only.** Intel has no Neural Engine path.
- **Add a menu-bar Update item.** `tray.js` has none today.

## Bugs the reviews found that M1 must fix (checked in code)

1. **Onboarding polish sets the wrong provider.** `OnboardingFlow.tsx:93` sets `reasoningProvider` to `"local"`, but `settingsStore.ts:474` explains it must be `"qwen"`. With `"local"`, the Settings picker silently falls back to Cloud. (Neon)
2. **The Globe key stays dead after Accessibility is granted.** The listener exits when permission is missing, and `globeKeyManager.js:175` then never restarts it. A new user who grants access mid-onboarding has a dead Fn key until they relaunch. (Neon)
3. **The default hotkey disagrees with itself.** The main process defaults to `GLOBE` (`hotkeyManager.js:69`). The renderer and onboarding default to `Control+Space` (`hotkeys.ts:157`), which macOS uses to switch input sources. (Neon)
4. **Model status is wrong when only CoreML is installed.** `parakeet.js:505` asks whether the model is downloaded; that answer comes from CoreML (`parakeetServer.js:121`). It then reads the ONNX encoder file, which doesn't exist, and reports "not downloaded". That can lead to an extra 680 MB ONNX download. (Neon. I confirmed the status check; the double download is plausible but not reproduced.)
5. **The updater skips its identity check if it can't read the requirement.** If `codesign -d -r-` fails, `designatedRequirement()` returns null, and `updater.js:324` then installs without comparing identities. (Codex)
6. **Release notes are rendered as raw HTML** (`SettingsPage.tsx:1785`, `dangerouslySetInnerHTML`). (Neon)
7. **Scott's own details are baked in.** The Email profile signs off "Best,\nScott" (`database.js:298`), and the snippet examples use his email address. (Fable)

## Where they disagree, and my call

| Question | Neon | Fable | Codex | Call |
|---|---|---|---|---|
| **Updater** | Keep `updater.js` for M1, move to electron-updater for M2 | Keep `updater.js` | electron-updater | **Keep `src/updater.js`, harden it.** It has shipped since 0.3.13 and works on Scott's Macs. electron-updater was removed in 0.3.15 for cause. Squirrel.Mac has the same problems with non-admin users and translocated apps. Reconsider only if real installs fail. |
| **Bundle id** | Either | New id | Keep `com.scottfox.scottyspeaks` | **New id.** A new Developer ID certificate resets permissions either way, because the signing requirement changes. Keeping the old id under a new signature leaves stale "on" switches in System Settings that don't work, which is the exact confusion we're trying to end. A new id lets SS2 and SS3 sit side by side while Scott switches over. SS3 imports SS2's data once. |
| **Polish model** | Granite 4.0 Micro (faster) | Qwen3 4B for 16 GB and up; smaller for 8 GB | Qwen3 4B for 16 GB and up; 8 GB unproven | **16 GB and up:** whichever of Granite or Qwen wins the existing replay harness on Scott's captures (Granite is what he runs). **8 GB:** polish off, deterministic cleanup only, until a small model is measured on a real 8 GB Mac (M2). |
| **Onboarding length** | 5 screens, with a separate download screen | 4–5 screens; downloads start silently | 6 screens | **5 screens.** The download starts on Welcome and shows progress inside the later screens, never as a screen of its own. |
| **UI languages** | Cut to English | Not raised | Not raised | **Keep all 10.** They already pass `i18n:check`, and Scott didn't ask for this. Not worth the churn. |
| **Effort** | M1 1–1.5 weeks; M2 2–3 | M1 about 2 weeks; M2 3–4 | M1 2–3 weeks; M2 4–6 | **M1 about 2 weeks of agent work** plus Apple enrollment time. **M2 about 3–4 weeks.** Fable's estimate is the most realistic. |

## Onboarding, screen by screen

Goal: a non-technical client reaches their first real dictation in under 3 minutes with no decisions to make. Nothing pops up before the person has clicked something. The floating overlay stays hidden until screen 4.

1. **Welcome.**
   - Content: "Speak naturally. It types for you, in any app. Private, on your Mac." Optional "A gift from Scott" line. One button: **Get started**.
   - Behind the scenes: check the Mac (Apple Silicon, RAM, free disk). Start downloading the 470 MB speech model.
   - If the Mac isn't supported (Intel, or too little disk), say so plainly here rather than failing later.
2. **Microphone: "So it can hear you."**
   - The button triggers the macOS prompt.
   - A live level meter appears the moment access is granted, with a microphone picker beside it.
   - The screen moves on by itself once it hears sound.
   - The screen tells three situations apart:
     - **Denied:** a one-click "Open Settings".
     - **No device:** says no microphone was found.
     - **Muted or silent:** says the microphone isn't picking anything up.
3. **Accessibility: "So it can type for you."**
   - The button calls `isTrustedAccessibilityClient(true)`, which adds ScottySpeaks to the list, then opens the Accessibility pane.
   - A small guide window floats beside System Settings and shows the one switch to turn on.
   - The app polls every 500 ms and on window focus. The moment access is granted, it restarts the key listener, shows a check mark and continues. No "Test" button, no restart.
   - "Skip: copy to the clipboard instead" is the fallback.
4. **Try it.**
   - "Hold **fn** and say: *Remind me to call Alon tomorrow.*" Globe/fn is the default; Right Option is used on keyboards without one.
   - Dictation goes into a real field on the screen. The screen passes only when a dictation actually pastes, using the existing outcome kinds. Typing doesn't count.
   - The screen shows what was heard and what polish changed.
   - A "Change shortcut" link covers the rest. Pedal settings appear only if a pedal is plugged in.
   - If the speech model isn't ready yet, show real progress and a time estimate. Never show a dead button.
5. **You're set.**
   - "It lives in your menu bar. Hold fn anywhere."
   - "Open at login" is on by default.
   - Polish keeps downloading in the background and switches itself on, with a notification. Dictation works unpolished until then.
   - Calls, screen recording, voice commands and API keys never appear in onboarding.

Progress is saved after every screen. A failed download or a denied permission keeps everything already done.

## Permissions plan

**Why permissions hurt today.** macOS keys each permission to the app's *designated requirement*: its bundle id plus its signing certificate. SS2 signs with a self-signed certificate that exists only on Scott's Mac, so:

- every other Mac quarantines it;
- every grant depends on one `.p12` file;
- any re-sign or certificate change leaves "stale" entries that look switched on but don't work.

The app's own error dialog makes this worse by blaming "old permissions" on a fresh Mac.

**What SS3 does:**

- **Developer ID Application certificate.**
  - Sign with a secure timestamp and the hardened runtime.
  - Notarize with `notarytool`, then staple both the app and the DMG.
  - Let electron-builder sign every Mach-O, with helpers listed under `mac.binaries`. That covers the Swift helpers, llama-server and its dylibs, sherpa-onnx, ffmpeg-static and better-sqlite3's `.node`.
  - Retire `sign-mac-app.js` and `ensure-signing.js` for release builds.
- **Entitlements, per executable.**
  - The Electron app keeps JIT, unsigned executable memory and audio input.
  - Try dropping `disable-library-validation` once everything is signed with the same Team ID.
  - Helpers get only what they use; for example, the recorders get audio input.
- **One stable identity, forever:** new bundle id + Team ID. With those fixed, Microphone, Accessibility and Screen Recording survive every update, every certificate renewal and every build machine. Prove it with two consecutive signed releases on a clean Mac before M1 ships.
- **One permission service in the main process.**
  - States: not asked / denied / granted / restricted / needs restart.
  - Refresh it whenever the app becomes active, and poll it during guided setup.
  - Checking status never opens a dialog.
  - Delete the localStorage cache and the `osascript` dialog.
- **Microphone:** asked on onboarding screen 2 or at the first recording, never at boot.
- **Accessibility:** as on onboarding screen 3. After any failed paste, re-check it and show a one-click fix in the destination card.
- **Screen Recording / system audio:** asked just in time, when someone first starts a call or screen recording, and only in Advanced. Recent macOS asks again from time to time for screen capture; handle the existing `userDeclined` error with an inline banner. The ScreenCaptureKit helpers need macOS 15, so dictation supports macOS 14+ and calls need 15+.
- **Input Monitoring:** never asked.
- **A permanent Permissions section in Settings**, plus a menu-bar warning icon when something is missing. Each has a one-click fix. **"Copy diagnostics"** produces versions, permission states and helper status, and never includes text or audio, so a client can send Scott a report.
- **DMG with a drag-to-Applications layout.** If the app is launched from anywhere else, offer "Move to Applications". This prevents App Translocation from breaking updates and grants.

**What survives an update:** with the same bundle id and Team ID, every grant does. **What doesn't:** the one-time move from SS2 to SS3, on Scott's own Macs and the laptops. Plan for one re-grant there.

## Updates plan

Keep `src/updater.js`, which already does copy-then-swap, refuses to update during a recording, and checks the signer. Harden it:

- **Pin the Team ID as a constant, and fail closed.**
  - Require `anchor apple generic` plus the Team ID and the bundle id.
  - Add `spctl --assess` on the download, so notarization is checked too.
  - Refuse to install if any check can't run (fixes bug 5).
- **Feed:** a static `latest.json` asset on each GitHub Release, fetched from `releases/latest/download/latest.json`. That URL is a plain download, not the API, so a shared office IP can't hit the API's 60-requests-an-hour limit. The feed holds the version, an arm64 zip URL, a SHA-256 hash and plain-text release notes. Drop the HTML rendering (fixes bug 6).
- **Hosting:** GitHub Releases on `scottfox95/scottyspeaks`, which is already public. Nothing new to buy. If the source ever goes private, move releases to a public releases-only repo.
- **Channels:** Scott's Macs follow prereleases. Everyone else gets only releases Scott promotes to "latest", so a bad build reaches him first.
- **UI:**
  - The menu bar shows **"Update ready: restart to update"**, which takes one click. A small chip appears in the control panel too.
  - After restarting, show "Updated to x.y.z" with the notes.
  - Never interrupt a recording.
- **Failure handling:**
  - Show swap failures to the person instead of only writing them to a log; today they go to a temp log (`updater.js:367`).
  - On a non-admin account or an unwritable `/Applications`, ask for an admin password through the standard macOS prompt, or fall back to opening the DMG.
  - After relaunch, confirm the new version is running; otherwise restore the old app.
- **Publishing:** `scripts/publish-update.js` keeps its preflight and adds:
  - Notarize and staple, then confirm `spctl` passes on the result.
  - Build `latest.json`.
  - Scan the packed app for any `.env` file or key-shaped string, and refuse to release if one turns up.
- **Moving SS2 users over:** publish one last SS2 release, signed with the old identity. It shows "ScottySpeaks 3 is here" with a download link. Retire `SS2-Update.command` after that. SS2's updater will reject SS3's new signature, and that's correct: don't weaken the check to make the move automatic.

## Transcription and polish for other people

- **Default: everything on the Mac.** No account, no keys, no cloud fallback. Nothing of Scott's is in the build: the release scan enforces it, and `export-settings` is never part of a release.
- **Speech:** Parakeet on CoreML, a 470 MB download, plus the one-time ~12 s Neural Engine compile, which is shown as "Getting ready". On Apple Silicon, onboarding never downloads the 680 MB ONNX model (fixes bug 4). sherpa-onnx stays only as the background fallback it already is.
- **Polish, by memory size:**

  | Mac | Polish |
  |---|---|
  | 16 GB or more | The 2–2.5 GB model that wins the replay harness. Downloaded in the background after onboarding. |
  | 8 GB | Off by default; deterministic cleanup only. A small model is offered after it's measured on a real 8 GB Mac (M2). Unload llama-server after 10 minutes idle. |
  | Low disk | Polish off. Say why. |

- **Model downloads:** pin each model's revision and SHA-256. Resume interrupted downloads. Show real progress and how much free space is needed. Consider mirroring the two default models onto the release host (M2), since some company networks block HuggingFace.
- **Bring your own key:** stays, under Advanced, with a clear note that audio or text leaves the Mac. Keys move from the userData `.env` and localStorage to `safeStorage`, which `meetingHandlers.js:525` already uses.

## What to cut or hide

One build. On a new install, **Advanced** is off. On Scott's Macs it's turned on, by the SS2 import or by hand.

- **Everyone sees:** Dictation history and search, Dictionary with "sounds like", Snippets, Style (Balanced / Verbatim), and Settings. Settings covers the shortcut, microphone, permissions, updates and Advanced.
- **Advanced only:**
  - Call notes and diarization; screen recording; personal notes;
  - voice commands, call agents (the call-agent socket isn't even started), replay and repair, read-aloud;
  - engine and compute pickers, the prompt editor, cloud providers and keys.
- **Shown automatically when detected:** pedal settings, only when a pedal is plugged in.
- **Removed:**
  - the `osascript` permission dialog;
  - Scott's seeded sign-off and his email in the examples;
  - the leftover "SS2" and "OpenWhispr" strings, with a settings migration;
  - whisper.cpp as a choice in onboarding;
  - `SS2-Update.command`, after the move to SS3.

## Making it 10x better for Scott too

In order of payoff:

1. **Faster polish.** Make the code default match what wins on his own captures, which today is probably Granite. Show the polish stage live in the destination card, and keep Esc for "paste raw now". Polish is about 80% of the latency, so this is where speed comes from.
2. **One resident native helper.** Merge the per-press `macos-recording-target`, the Globe listener and the frontmost-app lookup into one process that stays running. That means less start-up delay and no lost first syllable.
3. **Paste outcomes measured per app,** so failures in one specific app show up in the data instead of in a demo.
4. **Sync** of dictionary, aliases, snippets and style between his Macs (M2 or later).

## Meetings: a better Granola

Added December 5 at Scott's request: "I'm hoping the ss3 you're improving kind of turned into a better granola for me?"

**Yes, and SS2 is closer than it looks.** Granola's trick is simple: you jot a few lines during the call, and afterwards it turns those jottings into full notes using the transcript. SS2 already has the hard, private half of that:

- **Recording:** microphone and system audio from any Mac call (`meeting-recorder.swift`, ScreenCaptureKit).
- **Transcription:** local Parakeet on the Neural Engine, about 2.7 s for a 22-minute call.
- **Speaker labels:** local Nemotron diarization, 98.75% word agreement with the cloud transcript.
- **Notes during the call:** a notes editor with Mark moment, Action item and outline buttons.
- **Call detection:** Zoom, Teams, Webex, FaceTime, Slack huddles and browser calls, read from macOS power assertions (`meetingActivity.js`).
- **Recordings never fail silently:** alerts on any stop the person didn't ask for.
- **Filing:** Markdown saved into pinned folders that refuses to overwrite.
- **Agent access:** an MCP bridge that lets Scott's agents read calls he shares and submit drafts with citations.

What's missing is the half people actually feel. `docs/CALL_NOTES.md` says so itself: "Automatic summaries, decisions and action extraction are potential follow-ups, not enabled features." Also missing: starting without thinking about it, context before the call, and memory across calls.

**Where SS3 beats Granola:**
- **Everything stays on the Mac by default:** audio, transcript and notes.
- **Real speaker names.** Granola labels "Me" and "Them"; SS3 has per-speaker diarization.
- **Scott's own vocabulary:** custom dictionary plus "sounds like" aliases, so "Aravo" and "Echad" come out right.
- **Notes land in Obsidian** next to everything else he knows, not in another app's silo.
- **His agents can work with the notes:** Echad and Claude Code through the existing bridge, and the brain/advisor skills over the vault.

### The experience, start to finish

1. **5 minutes before: the brief.**
   - A small card appears for each calendar event that has a call link or other attendees.
   - It shows who's coming and the last 1–3 meeting notes with those people from the vault.
   - It shows **open action items** from those notes: unchecked `- [ ]` tasks, both his and theirs.
   - It shows the invite's agenda, plus one line: "Last time you said you'd send the proposal."
   - Built locally from his own notes only. One click opens the full brief as a note.
2. **Call starts: one click, or none.**
   - `meetingActivity.js` already sees the call. SS3 adds a notification: "Zoom call with Dana: take notes?"
   - Per person or calendar rule: always, ask, or never (for example, auto-start for recurring internal calls).
   - The note is pre-filled from the calendar event: title, attendees, agenda.
3. **During: a floating notepad and a live transcript.**
   - A compact always-on-top notepad. Scott types the few things that matter.
   - **Every line he types is stamped with the audio time.** That timestamp is what makes the after-call merge accurate.
   - A collapsible live transcript runs beside it. Parakeet does 10 s of audio in 74 ms, so near-real-time is cheap if audio is fed in 5–10 s chunks during the recording.
   - Hotkeys:
     - **Mark moment** (already exists);
     - **"That's an action item"**, which tags the last 30 s;
     - dictation into the notepad with the normal hotkey.
4. **Call ends: notes ready in about a minute.**
   - Recording stops when the call's power assertion goes away. The existing auto-stop and alerts stay as the safety net.
   - Then: final transcription, speaker labels, and naming each speaker from the attendee list. The person on the mic is Scott. The others start numbered; one click names a speaker, and the name sticks to that voice for future calls once a voice-print is saved (M2+).
   - Then **Enhance**:
     - Scott's jottings are the skeleton. Each one is expanded from the transcript around its timestamp, in his voice.
     - A short summary: 3–5 bullets.
     - **Decisions.**
     - **Action items** with an owner and a date where one was spoken.
5. **Filed to Obsidian automatically** into a chosen vault folder, one note per meeting:
   - **Frontmatter:** date, start and end, duration, attendees as `[[Person]]` links, calendar event id, app (Zoom/Meet/Teams), tags.
   - **Body:** summary, decisions, action items as Obsidian tasks (`- [ ] Send Dana the proposal (due 12/9) [[Dana]]`), then his enhanced notes.
   - **Transcript** in a linked `…-transcript.md`, so the main note stays readable.
   - **Audio:** an optional link.
   - The existing refuse-to-overwrite and "Save a copy" rules apply. Edits he makes in Obsidian are never clobbered by a re-run.
6. **Afterwards: ask across meetings.**
   - "What did I promise Alon?" or "When did we last talk pricing with Aidify?"
   - Answered from the vault, and every answer cites the meeting note and transcript time.
   - First via his agents. The MCP bridge gains `search_calls`, and the vault is already readable by Echad and the brain skill.
   - Later (M2+) by voice, with a hotkey: hold it and ask.

### The guard that matters: nothing invented

The polish work already proved that local models invent: cut-off dictations got "completed" into plans nobody said. Meeting summaries are riskier because nobody re-reads the transcript. So:

- **Every summary bullet, decision and action item must cite transcript segment ids.** The call-agent bridge already has this evidence model with `submit_draft` citations; reuse it.
- **Deterministic checks reject:**
  - any item without a citation;
  - any owner name not spoken or not in the attendees;
  - any date or number that doesn't appear in the cited span.
- Rejected items are dropped, not "fixed". The note says "2 items need review", and those items link to the transcript.
- **Build a small eval set first:** 5–10 of Scott's real calls where he marks the true action items once. Then track precision and recall for every prompt and model change. This is the same measure-first habit the CLAUDE.md polish notes ask for.

### Which model writes the notes

An hour of call is about 10k words, roughly 13k tokens.

- **Local by default.** Today llama-server's context is clamped to 16k because larger contexts crash Metal on 16 GB Macs.
  - Option one: map-reduce. Summarise 10-minute chunks around Scott's jottings, then merge.
  - Option two: on a Mac with enough memory, such as the Studio, raise the context and run one pass. Measure it.
  - Either way it runs after the call, so a minute is fine.
- **Cloud is optional, per meeting or per folder rule,** never automatic. Use Claude Sonnet 5.5 through Scott's own key, kept in `safeStorage` as OpenRouter's already is. It produces better long-context notes for calls where privacy allows.
- **The card says plainly which one ran.** Local first, because "private on your Mac" is the reason this beats Granola.

### Consent and recording indicators

- **Visible while recording:**
  - macOS shows its own screen/audio capture indicator, which we don't hide.
  - SS3 adds a red menu-bar dot and the notepad's timer.
  - The existing banner appears if recording stops unexpectedly.
- **A consent nudge on every recording with outside attendees:**
  - one-click **"Paste consent line"** into the meeting chat, for example "Heads up: I take private notes with a recorder on my Mac. OK?" The text is editable;
  - a per-contact "already agreed" memory;
  - a setting for **all-party-consent mode** (California and other states), which requires a click before recording starts.
- **Transcript-only mode:**
  - Audio is deleted once the transcript and speaker labels are done. That's how Granola works, and it lowers the stakes.
  - Or keep audio for N days (default 30) for re-transcription.
- **Never records** when the meeting app is in a call nobody asked about and the rule is "never". "Ask" is the default for any new contact.

### Calendar

- **Read calendars through macOS Calendar (EventKit)** from a small native helper. It's local, needs no OAuth, and works with any account (Google, iCloud, Exchange) that's added in System Settings → Internet Accounts.
- **Calendar access is asked just in time,** the first time Scott turns on briefs. It sits in the permission service like every other grant.
- **Google Calendar API only as a fallback** if his calendars aren't in macOS Calendar. That needs OAuth and should be avoided.

### Permissions this adds

| Permission | When it's asked | Where it fits |
|---|---|---|
| Screen & System Audio Recording | First meeting recording | Already used; macOS 15+ |
| Calendar | When briefs are turned on | New |
| Notifications | For the "take notes?" and brief cards | New |

None of these is in onboarding. Earlier SS2 test sessions found the Studio had no Screen & System Audio grant, so Scott must grant it once before any real test there.

### Where it fits

**M1 stays dictation-first.** Alon asked for dictation; meetings add permissions, macOS 15 and consent questions that don't belong on a friend's first run.

**New milestone: M1.5, Meetings for Scott (about 3–4 weeks).** It starts as soon as M1's code is done, which can be while Apple enrollment is still pending. It runs ahead of M2, because Scott uses it daily and his use is the best test.

- **Phase A (about 1.5 weeks):**
  - auto-detect and "take notes?";
  - the floating notepad with timestamped jottings;
  - Enhance, local with map-reduce, plus the citation guard;
  - automatic Obsidian filing with frontmatter and tasks;
  - consent line and transcript-only mode;
  - the 5–10 call eval set.
- **Phase B (about 1.5 weeks):**
  - EventKit calendar, attendee pre-fill and speaker naming;
  - the pre-meeting brief, with open action items from past notes;
  - the live transcript;
  - optional per-meeting cloud model;
  - `search_calls` on the MCP bridge.
- **Phase C (during or after M2):**
  - ask-across-meetings by voice;
  - voice-prints that remember speakers;
  - offering Meetings to clients as an Advanced feature that's off by default, with consent on.
- **Exit test:** a week of Scott's real calls, measured on three things:
  1. Every call he wanted captured was captured, with no silent misses.
  2. Action-item precision of at least 90% on the eval set.
  3. A note is in the vault within 2 minutes of hanging up.

### Effect on the open questions

- **Q4 (Apple Silicon, macOS 14+):** dictation stays 14+. **Meetings needs macOS 15+.** Scott's Macs are fine; clients on 14 just don't see Meetings.
- **Q6 (clients and call recording):** changes. Meetings becomes a **first-class feature for Scott** and stays off by default for clients until Phase C. The Advanced switch still hides it on a gift install.
- **Q7 (telemetry):** unchanged: none. Meeting content never leaves the Mac unless Scott picks the cloud model for that meeting.
- **New questions, listed below:** 8–11.

## Milestones

### M0: needs Scott (can start today)

- Enroll in the Apple Developer Program and create a Developer ID Application certificate and a notarization login. Enrollment can take days, and M1 can't ship until it's done.
- Decide the name, bundle id and icon (see below).

### M1: shareable to Alon (about 2 weeks of agent work after M0)

1. **Signing:** Developer ID, hardened runtime, notarized and stapled DMG with Move to Applications. Release scan for keys.
2. **Permissions:**
   - the permission service;
   - no prompts at boot;
   - live Accessibility polling, with the key listener restarting on grant;
   - the `osascript` dialog deleted.
3. **Onboarding:** the 5-screen flow, the real "Try it", and polish downloading in the background.
4. **Bugs 1–7** fixed.
5. **Updater:** Team ID pin, failing closed, `latest.json` feed, menu-bar Update item, visible failures.
6. **Advanced switch** and seeds removed. New name, bundle id and SS2 data import.
7. **Exit test:**
   - A clean macOS user account on Apple Silicon, Wi-Fi only, no Terminal and no help from Scott: install, then dictate into Mail in under 3 minutes.
   - Then take one update with one click and confirm no re-grant is needed.
   - Then Alon does the same on his Mac.

### M1.5: Meetings for Scott (about 3–4 weeks)

The "better Granola" work, described in its own section above: Phase A (notes and Obsidian filing), then Phase B (calendar, briefs, live transcript). It starts when M1's code is done and runs ahead of M2.

### M2: client gift (about 3–4 more weeks)

- **Memory tiers:** measured on a real 8 GB Mac; small polish model; idle unload.
- **Release safety:** prerelease and stable channels, plus rollback after a failed launch.
- **Support:** Copy diagnostics and a permission-repair screen.
- **Delight:** full visual identity pass (icon, DMG background, gift line) and a guided "teach it your name" moment after onboarding.
- **Security:** keys in `safeStorage`.
- **Model mirror** on the release host. Optional: a one-page download site.
- **Testing:** non-technical people try it on three other Macs before any client gets it.
- **For Scott:** the resident helper and the faster polish default.

## Risks

- **Apple enrollment lead time.** Days to two weeks, and longer for a company account. It blocks M1's "no Terminal" goal.
- **Notarization of third-party binaries.** llama-server, sherpa-onnx, ffmpeg and the dylibs must each be re-signed with the hardened runtime. Expect a few rounds of rejections first. Separately, `download:llama-server` is already broken upstream: the build currently copies the binary out of the installed SS2.app. Fix that for a clean, reproducible release build.
- **Managed (company) Macs.** IT policy can block Accessibility, non-App-Store apps or HuggingFace, and notarization doesn't override it. For clients on locked-down Macs, the honest answer is "ask IT", plus the clipboard fallback.
- **8 GB Macs.** Polish memory use and quality are unmeasured. That's why 8 GB ships with polish off.
- **Scott's own move.** His Macs re-grant once and import SS2 data. Do it on the Studio first, with SS2 still installed beside SS3.
- **Licences.** Check OpenWhispr attribution (MIT) and each model's licence (Parakeet, Qwen, Granite, Nemotron) before giving the app to clients.
- **Call recording for clients.** Recording-consent law varies by state. It stays behind Advanced and out of onboarding. For Scott, Meetings ships with the consent line and an all-party-consent mode.
- **Invented meeting content.** A wrong action item in a client note is worse than none. Ship Meetings only with the citation guard and the eval set (see Meetings).
- **Scott's main checkout** (`~/Projects/Personal/ScottySpeaks`) is on an old 0.3.8 working copy. Everything from `feat/local-call-diarization` is already merged into `main` (`git log main..feat/local-call-diarization` is empty), so this plan builds on `main`. Park that checkout before SS3 work starts. This job didn't touch it.

## Needs from Scott

1. **Apple Developer Program, $99 a year.** Individual or company? Gatekeeper and System Settings show the name you enroll under, so a company name reads better on a client gift.
2. **Name, bundle id and icon.** My suggestion: "ScottySpeaks" as the product name (SS3 stays internal), a bundle id under your domain such as `ai.tenenbaum.scottyspeaks`, and a new icon. Do you want a "gift from Scott" line on Welcome?
3. **Update hosting:** OK to keep using public GitHub Releases on `scottfox95/scottyspeaks`? It's free and already works.
4. **Apple Silicon only, macOS 14+:** confirm. Intel friends would be told up front that their Mac isn't supported.
5. **Alon's Mac:** which model, how much RAM and which macOS. It decides whether polish is on for him.
6. **Clients and call recording** (updated for Meetings): first-class for you, and off by default on client installs until Meetings Phase C. That's my recommendation; or offer it to clients from the start?
7. **Telemetry:** I recommend none, only a "Copy diagnostics" button the person chooses to use.
8. **Meeting notes folder:** which vault folder do meeting notes go to, and do person pages already exist to link as `[[Person]]`?
9. **Which model writes meeting notes:** local only (my default), or allow Claude through your own key, chosen per meeting or per folder rule?
10. **Audio retention:** transcript-only, where audio is deleted after transcription (my recommendation for client calls), or keep audio for 30 days?
11. **Calendar:** are your Google calendars added to macOS Calendar? If so, the brief needs no Google sign-in.
