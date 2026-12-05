# SS3 review: Fable 5.2

Run December 5, 2026 with `claude -p --model claude-fable-5-2 --permission-mode plan` (Read, Grep and Glob only) on this worktree (main 893b5cf), using the shared prompt in [prompt.md](prompt.md). Below is the model's raw output, unedited. Its opening line about not saving a file refers to its own read-only session; the review was saved here by the job.

---

# SS3 review — Fable 5.2

Read-only review; nothing was run or built. I couldn't save the plan file (no write tool in this session), so this is the whole deliverable.

## Verdict
SS2's engine is ready to share, but its packaging is not. Local dictation at 74 ms, guarded polish and never-lose-text paste already work without any of Scott's keys. What blocks Alon is trust plumbing: a self-signed identity, no notarization, a Terminal command to install, and an onboarding that asks a non-technical person to pick models. SS3 should be the same engine behind a Developer ID, a 4-screen first run and a visible Update button. Don't rewrite; subtract.

## What SS2 gets right (keep)
- **Local-first pipeline:** Parakeet on the Neural Engine, sherpa fallback, and polish guards that fall back to the raw transcript.
- **Paste transaction and destination card:** failed pastes stay on the clipboard and say why.
- **Update safety:** copy-then-swap, a same-signer check and a refusal to install while recording (`src/updater.js:324-326`, `:429`).
- **Release discipline:** `publish-update.js` preflight, and `ensure-signing.js` refusing to mint a new identity.
- **Learning loop:** dictionary aliases and style examples are the features friends will come to love.

## Biggest problems for sharing (ranked)
1. **No Developer ID, no notarization.** `electron-builder.json:107` sets `notarize: false`; `scripts/sign-mac-app.js:128` signs with `--timestamp=none`, which notarization rejects; `ensure-signing.js:30` uses a self-signed cert. Hence the `xattr` step, and every grant hangs on one p12 file.
2. **Permissions are asked cold and never watched.**
   - The mic prompt fires at boot, before any explanation (`main.js:270-273`).
   - Accessibility is only ever checked with `isTrustedAccessibilityClient(false)` (`main.js:222`, `clipboard.js:280`), so macOS is never asked to prompt.
   - Status is read once on mount (`usePermissions.ts:246-253`); a failed "test" just shows an alert (`:261-272`).
   - The fallback is an emoji osascript dialog about "rebuilt" apps and "development" (`clipboard.js:304-337`).
3. **Onboarding is a settings page.** Step 2 is the full model picker with cloud keys and base URLs (`OnboardingFlow.tsx:618-658`). The 2.5 GB polish model is a manual button (`:171`, `:191-201`). The welcome screen advertises a pedal (`:545`). "Try it" passes on any keystroke (`:762`).
4. **Updates are invisible and fail silently.**
   - `tray.js` has no update item, so the Update button lives only in the control panel.
   - A failed swap (non-admin user, or an app run from Downloads) only writes to a temp log (`updater.js:367-389`).
   - Every release reaches everyone at once via `releases/latest` (`:36`).
   - The first Developer ID build will be rejected by SS2's own pin (`:324-326`).
5. **Scott's identity is baked in.** The Email profile is seeded with "Best,\nScott" (`database.js:298`), his email is the snippet example (`SnippetsView.tsx:101`, `:236`), and the product is called "SS2".
6. **Keys are plaintext.** They sit in a userData `.env` and localStorage (`environment.js:174-198`), and `scripts/export-settings.js:21` bundles that `.env`. The build itself doesn't ship one (`electron-builder.json:9-25`), but nothing enforces that.
7. **Apple Silicon only, undeclared.** `parakeetCoremlServer.js:59` and `package-share.js:119` assume arm64; an Intel friend gets a broken app with no message.

## Onboarding flow for SS3
Target: first successful dictation in under 3 minutes, with no choices.

1. **Welcome.** One sentence, one button. The 470 MB speech-model download starts silently here.
2. **Microphone.** Explain why, then trigger the system prompt. A live level meter proves it works and the screen advances by itself.
3. **Accessibility.** "Let ScottySpeaks type for you."
   - The button calls `isTrustedAccessibilityClient(true)` and opens the pane.
   - A small floating guide shows the exact toggle.
   - The app polls every 500 ms and advances the moment it's granted, with no "test" button and no restart.
4. **Try it.** "Hold Fn and say…" into a real field. It passes only when a dictation actually pastes, using the existing outcome kinds. Globe is the default; a "Change shortcut" link covers the rest.
5. **Done.** "It lives in your menu bar."
   - Polish downloads in the background and switches itself on with a notification.
   - Dictation works raw until then.
   - Pedal, calls and screen recording never appear here.

If a model isn't ready by screen 4, show real progress with a time estimate, never a dead Next button (`OnboardingFlow.tsx:796`).

## Permissions plan
- **Sign with a Developer ID Application cert,** hardened runtime, secure timestamp, notarize and staple.
  - Let electron-builder sign everything, listing the `extraResources` helpers under `mac.binaries`.
  - Retire `sign-mac-app.js` and `ensure-signing.js` for release builds.
- **Why this fixes the pain:** the app's signing requirement becomes bundle id plus Team ID. Grants then survive every update, cert renewal and build machine, and Gatekeeper opens the app with no `xattr`.
- **Ship a DMG** with a drag-to-Applications layout. On launch, if the app isn't in `/Applications`, offer "Move to Applications". This prevents translocation from breaking updates and grants.
- **Use a new bundle id** and the name "ScottySpeaks". SS2 can sit beside it on Scott's Macs with no stale grants, and SS3 imports SS2 data once.
- **Entitlements** (`resources/mac/entitlements.mac.plist`): keep JIT and audio-input. Try dropping `disable-library-validation` once everything shares a Team ID.
- **Input Monitoring is not needed.** The Globe listener is an active tap covered by Accessibility (`macos-globe-listener.swift:122-124`).
- **Screen Recording is asked only when someone first starts a call or screen recording,** never in onboarding.
- **Add a permanent Permissions row in Settings and a tray warning,** re-checked on every paste failure and after every update, each with a one-click fix.
- **Add a "Copy diagnostics" button** so a client can send Scott the state.

## Updates plan
Keep `src/updater.js`. It already does what Squirrel does, with better safety, and nothing needs replacing.
- **electron-updater / Squirrel.Mac:** adds a manifest and a dependency removed in 0.3.15, for no user-visible gain.
- **Sparkle:** a native framework that fits Electron poorly.

Changes:
- **Pin the Team ID as a constant** and run a Gatekeeper check (`spctl`) on the download, instead of deriving the pin from the running app.
- **Read a static `latest.json` release asset,** not the rate-limited API.
- **Channels:** Scott's Macs follow prereleases; friends get only releases Scott promotes.
- **Visible UI:** a tray item and an overlay chip, "Update ready — Restart". One click.
- **Surface swap failures** and fall back to opening the DMG. After relaunch, confirm the new version started; otherwise restore the old app.
- **Host on a public releases-only repo** if the source repo is or becomes private.
- **Retire `SS2-Update.command`** once SS3 is out.

## Transcription / polish for others
- **Default is fully on-device, with no account and no keys.** Declare Apple Silicon only, macOS 14+, and say so in the DMG and on first launch.
- **Speech:** Parakeet CoreML, 470 MB, plus the one-time ~12 s compile, shown as "Getting ready".
- **Polish, tiered by RAM** (the RAM cutoffs are my estimate and need measuring):
  - 16 GB and up: Qwen3 4B (2.5 GB).
  - 8 GB: a smaller model, measured on a real 8 GB Air, loaded on demand instead of prewarmed.
  - Below that, or low disk: polish off, using the deterministic cleanup.
- **Pin model revisions and checksums.** Friends' first run depends on HuggingFace URLs.
- **Bring-your-own-key stays under Advanced.** Move keys to `safeStorage`, as `meetingHandlers.js:525-528` already does.
- **Add a publish preflight** that scans the packed app for `.env` files and key patterns and refuses to release.

## Cut or hide
Use one build and one codebase, with an **Advanced mode** switch that is off by default and on for Scott. Build flavors would double the testing.
- **Hidden until Advanced:** call notes and diarization, screen recording, voice workflows and call agents, cloud providers, engine and compute pickers, the prompt editor.
- **Auto-revealed:** pedal settings, only when a pedal is plugged in.
- **Removed:** whisper.cpp as a selectable engine, the Scott-specific seeds, leftover "OpenWhispr" strings, and the developer wording in dialogs.
- **Kept for everyone:** dictionary and aliases, history, style (Balanced or Verbatim), snippets.

For Scott's own 10x, in order: one persistent capture helper at hotkey time, measured paste outcomes per app, a faster polish model, and settings sync.

## Milestones
**M1 — Alon (about 2 weeks):**
- Developer ID, notarized DMG, new bundle id and name.
- Permission flow with live detection; mic prompt moved out of boot.
- 4-screen onboarding with a background polish download.
- Seeds removed; Advanced mode hiding the rest.
- Updater pin, tray button and failure surfacing.
- Acceptance: a clean Mac user account, Wi-Fi only, no Terminal, dictating in under 3 minutes, then one update taken with a single click and no re-grants.

**M2 — client gift (about 3–4 more weeks):**
- RAM tiers measured on 8 GB.
- Channels and rollback.
- Diagnostics export, a permission-repair screen, the visual identity pass, the guided "teach it your name" moment.
- A landing page with the download, and keys in `safeStorage`.
- Test on three other people's Macs.

## Risks and open questions
- **Scott's own Macs re-grant once.** Moving them from SS2 to SS3 is a manual install; plan it.
- **Notarization may reject third-party binaries** (llama-server, sherpa, ffmpeg) until each is re-signed with the hardened runtime.
- **8 GB polish quality and memory are unmeasured.**
- **Licences are unchecked:** OpenWhispr attribution and the model licences for commercial gifting.
- **Support load:** clients on managed Macs may be blocked from granting Accessibility.

## What Scott must provide or decide
1. Apple Developer Program enrolment ($99 a year), individual or company name, and notarization credentials.
2. Final product name, bundle id and icon.
3. Public releases repo: yes or no.
4. Apple Silicon only: confirm.
5. Whether clients ever see call recording (consent law varies) or it stays Scott-only.
6. Any telemetry at all. I recommend none, only user-sent diagnostics.
7. An 8 GB Mac and two non-technical testers.
