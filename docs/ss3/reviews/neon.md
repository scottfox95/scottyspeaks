# SS3 review: Gemini 4 Neon (High)

Run December 5, 2026 through Antigravity: `agy -p "<prompt>" --model gemini-4-neon-high --add-dir <worktree> --mode plan --sandbox` on this worktree (main 893b5cf), using the shared prompt in [prompt.md](prompt.md).

The first attempt produced no output: `jetski: no output produced — a tool required the "command" permission that headless mode cannot prompt for, so it was auto-denied.` The second run worked after one line was added to the front of the prompt: "run no terminal commands at all; use only your built-in file view, list and search tools".

Below is the model's raw output. The only edit: its absolute `file:///…/worktrees/ss3-review-plan/` links were rewritten as repo-relative links so they work on GitHub.

---

## Verdict

SS2 already has a genuinely strong core—74 ms Neural Engine transcription, a thoughtful destination-card overlay, deterministic polish guards, and "sounds like" dictionary learning—but it is currently engineered as Scott's personal power tool, not shareable macOS software. Sending it to a non-technical friend or client today breaks at step zero: Gatekeeper quarantine requires Terminal `xattr`, first launch ambushes users with premature macOS permission prompts and a developer-worded `osascript` alert, and onboarding downloads the wrong 680 MB speech model before silently triggering a second 470 MB download. SS3 does **not** need a rewrite; it needs an Apple Developer ID + notarized DMG, a 5-screen "magic first dictation" onboarding with live TCC status, a unified local model pipeline that adapts to Mac RAM, and a quiet "Essentials vs. Power User" split so clients get Wispr Flow simplicity while Scott keeps every pro feature.

---

## What SS2 gets right (keep)

- **Local-first Neural Engine ASR**: CoreML Parakeet TDT 0.6B v3 (`~74 ms` inference, `~150 ms` warm start, 470 MB) in [parakeetCoremlServer.js](../../../src/helpers/parakeetCoremlServer.js) and [parakeet-coreml](../../../resources/parakeet-coreml/Package.swift).
- **Safe, non-destructive paste transaction**: App-level target gating, `AXManualAccessibility` for Electron apps, `IsSecureEventInputEnabled()` blocking, `org.nspasteboard.TransientType`/`ConcealedType` tagging, guarded clipboard restore, and automatic clipboard fallback on refusal ([macos-recording-target.swift:69-108](../../../resources/macos-recording-target.swift#L69-L108), [clipboard.js:91-108](../../../src/helpers/clipboard.js#L91-L108)).
- **Overlay v2 Destination Card**: Live waveform, target-app pill, stage progress, global `Esc` cancel / "Paste raw now", and `⌃⌥V` paste-last recovery ([DestinationCard.jsx:65-154](../../../src/components/overlay/DestinationCard.jsx#L65-L154), [App.jsx:258-276](../../../src/App.jsx#L258-L276)).
- **Deterministic polish safety guards**: Word-growth cap, number/negation/name/pronoun/LCS checks, and 20 s abortable timeout ([audioManager.js:1288-1404](../../../src/helpers/audioManager.js#L1288-L1404)).
- **"Sounds like" alias learning + auto-learn**: Deterministic post-ASR name correction taught via 3-take voice dialog or edits ([ipcHandlers.js:142-181](../../../src/helpers/ipcHandlers.js#L142-L181)).
- **Resilient call & screen capture** (for Power mode): Fragmented HEVC `.mov`, `powerSaveBlocker`, `guardQuit`, and local Nemotron 3 diarization ([screen-recorder.swift:55-113](../../../resources/screen-recorder.swift#L55-L113), [meetingHandlers.js:179-231](../../../src/helpers/meetingHandlers.js#L179-L231)).

---

## Biggest problems for sharing (ranked)

1. **Self-signed, unnotarized builds fail Gatekeeper**: [electron-builder.json:103-107](../../../electron-builder.json#L103-L107) sets `notarize: false`; [ensure-signing.js:30-35](../../../scripts/ensure-signing.js#L30-L35) and [sign-mac-app.js:128](../../../scripts/sign-mac-app.js#L128) sign with an untrusted local cert and `--timestamp=none`. Every other Mac hits "damaged / unidentified developer" and must run Terminal `xattr -dr com.apple.quarantine` ([package-share.js:30-37](../../../scripts/package-share.js#L30-L37)).
2. **Hostile first-run permission ambush + dead Globe listener until restart**:
   - [main.js:270-277](../../../main.js#L270-L277) fires the macOS Microphone prompt before the Welcome screen appears.
   - [main.js:209](../../../main.js#L209) → [clipboard.js:286-343](../../../src/helpers/clipboard.js#L286-L343) pops an emoji-laden `osascript` modal blaming "OLD PERMISSIONS… during development" on a brand-new Mac.
   - [usePermissions.ts:103-119,246-275](../../../src/hooks/usePermissions.ts#L103-L119) caches grants in `localStorage`, never polls live status while the user toggles System Settings, and passes `false` to `isTrustedAccessibilityClient` so macOS never adds SS3 to the Accessibility list automatically.
   - [macos-globe-listener.swift:122-129](../../../resources/macos-globe-listener.swift#L122-L129) exits on missing Accessibility; [globeKeyManager.js:175-177](../../../src/helpers/globeKeyManager.js#L175-L177) permanently stops restarting it—so Globe/Fn, Right Option, and mouse triggers stay dead after permission is granted until relaunch.
3. **Onboarding speech download fetches the wrong engine and breaks status checks**: [parakeet.js:505-526](../../../src/helpers/parakeet.js#L505-L526) checks `coremlServer.isModelDownloaded()` then `statSync`s `encoder.int8.onnx`, falsely returning `downloaded: false` when only CoreML is installed. Clicking Download in [TranscriptionModelPicker.tsx:792](../../../src/components/TranscriptionModelPicker.tsx#L792) downloads the **680 MB CPU ONNX tarball** ([parakeet.js:278-387](../../../src/helpers/parakeet.js#L278-L387)) and then silently starts a **second 470 MB CoreML download** with no progress UI. Also [OnboardingFlow.tsx:401-422](../../../src/components/OnboardingFlow.tsx#L401-L422) never re-checks `isModelDownloaded` when a download finishes for the already-selected default model.
4. **Onboarding Polish bug, 8 GB Mac OOM risk, and fake "Try it"**: [OnboardingFlow.tsx:93](../../../src/components/OnboardingFlow.tsx#L93) writes `reasoningProvider: "local"` instead of `"qwen"` (the exact bug [settingsStore.ts:474-477](../../../src/stores/settingsStore.ts#L474-L477) warns against). It offers only 2.5 GB Qwen3 4B with `--n-gpu-layers 99` ([llamaServer.js:146](../../../src/helpers/llamaServer.js#L146)), risking swap/SIGKILL on 8 GB Macs. Step 5 ([OnboardingFlow.tsx:758-763](../../../src/components/OnboardingFlow.tsx#L758-L763)) accepts manual typing as a passing dictation test.
5. **Default hotkey mismatch & macOS conflict**: [hotkeyManager.js:69,345](../../../src/helpers/hotkeyManager.js#L69) defaults to `GLOBE`, while [hotkeys.ts:157](../../../src/utils/hotkeys.ts#L157) and [OnboardingFlow.tsx:361](../../../src/components/OnboardingFlow.tsx#L361) default to `Control+Space` (which collides with macOS Input Source switching).
6. **Updater is hidden from tray/menu, unsafe on managed Macs, and arm64-only**: [tray.js:241-287](../../../src/helpers/tray.js#L241-L287) and [menuManager.js:7-22](../../../src/helpers/menuManager.js#L7-L22) expose no update action; [updater.js:37,359-400](../../../src/updater.js#L37) picks any `SS2-*.zip` regardless of arch and swaps `/Applications` via an unprivileged `/tmp` bash script (fails for non-admin client accounts); [SettingsPage.tsx:1785](../../../src/components/SettingsPage.tsx#L1785) renders remote release notes via `dangerouslySetInnerHTML`.
7. **Brand/UI clutter & plaintext secrets**: `SS2` vs `ScottySpeaks` vs `OpenWhispr` leaks across UI/env ([ControlPanelSidebar.tsx:94](../../../src/components/ControlPanelSidebar.tsx#L94), [ipcHandlers.js:42,1914](../../../src/helpers/ipcHandlers.js#L42)); onboarding pitches a Stream Deck Pedal to every user ([OnboardingFlow.tsx:236-316,544](../../../src/components/OnboardingFlow.tsx#L236-L316)); BYOK keys are stored plaintext in `userData/.env` and `localStorage` ([environment.js:185-200](../../../src/helpers/environment.js#L185-L200), [settingsStore.ts:311](../../../src/stores/settingsStore.ts#L311)) instead of `safeStorage`.

---

## Onboarding flow for SS3 (screen by screen)

Target: **5 screens, under 2 minutes, zero jargon, zero cloud/provider walls, zero premature OS dialogs.** Suppress `askForMediaAccess` and `preWarmAccessibility` in `main.js` until the user clicks buttons on Screen 2, and keep the floating overlay hidden until Screen 5.

1. **Welcome**: Clean ScottySpeaks identity ("Speak naturally. It types cleanly in any app."), 3-word trust bar (*Private on your Mac · Free · Works everywhere*), optional gift subtitle ("A gift from Scott" or neutral), and one CTA: **Get Started**. Start checking hardware (Apple Silicon vs Intel, RAM, free disk) silently in the background.
2. **Permissions (Guided, Live-Polled)**: Two cards only—**Microphone** and **Accessibility** (never ask for Screen Recording here).
   - *Microphone*: Clicking **Allow** invokes `askForMediaAccess("microphone")`; immediately shows a live mic level bar so the user *sees* their voice working (and can switch mic right there if muted/AirPods).
   - *Accessibility*: Clicking **Enable Auto-Paste** calls `isTrustedAccessibilityClient(true)` (so macOS pre-populates ScottySpeaks in the list) + opens `Privacy_Accessibility` with a tiny animated visual showing the single toggle to flip. Poll `isTrustedAccessibilityClient(false)` every 500 ms (and on window focus); the moment it flips `true`, auto-start `globeKeyManager`, show a green checkmark, and auto-advance or highlight **Continue**.
3. **Download Your Private Voice Engine (One-Click, Hardware-Matched)**: No "Whisper vs Parakeet vs Cloud" tabs. Show one unified progress card: *"Preparing your Mac for private dictation (~2.5 GB one-time download)"* (or `~1.3 GB` on 8 GB Macs). Downloads CoreML Parakeet (`470 MB`) + the recommended local polish model in parallel, warms the ANE compile while showing clear status (*Downloading → Optimizing for Apple Silicon → Ready*), with a subtle *"Skip AI formatting (faster download)"* link and a tiny *"Advanced / Use API key"* link for power users.
4. **Pick Your Trigger**: Clean visual of the default key (**Globe / Fn** on Apple Silicon laptops, or **Right Option**—easy to hold, never conflicts with Spotlight/Input Sources), Tap vs. Hold toggle (default **Hold to talk**, double-tap hands-free explained in one line), and a **Launch at login** checkbox (default ON). Show the Stream Deck Pedal card **only** if a pedal is actually plugged in (`status.connected || status.devicePresent`).
5. **First Magic Dictation (Real End-to-End Test)**: Focused sandbox text box + suggested spoken prompt (the 3-item list). Listen for an actual IPC `paste-text` success into the onboarding window (not `onChange` typing). When the formatted list lands in the box, celebrate with a brief confirmation, show *"Try it in Mail, Slack, or Notes anytime with `[key]`"*, and finish into a clean Dictation Home screen.

---

## Permissions plan

### Why permissions hurt today
macOS TCC binds grants to an app's **Code Signing Designated Requirement** (`identifier + certificate chain`), not just its path. Self-signed certs ([ensure-signing.js](../../../scripts/ensure-signing.js)) cause Gatekeeper quarantine blocks on other Macs, break if the `.p12` is ever regenerated, and confuse users with stale TCC rows. Meanwhile, SS2 triggers prompts before context ([main.js:270](../../../main.js#L270), [clipboard.js:296](../../../src/helpers/clipboard.js#L296)), caches stale booleans in `localStorage`, and doesn't restart `macos-globe-listener` after Accessibility is granted.

### What SS3 needs
- **Apple Developer ID Application certificate + Apple Notarization + Stapled DMG**: Enable `hardenedRuntime: true` and `notarize: true` in [electron-builder.json](../../../electron-builder.json), sign with secure timestamp (`--timestamp`), and verify `spctl -a -vv` in CI/release. Eliminate `xattr` and `SS2-Update.command` forever.
- **Stable Bundle ID**: Pick one permanent ID before shipping to Alon (e.g., `com.scottyspeaks.app` or keep `com.scottfox.scottyspeaks` if preserving Scott's existing TCC grants—note changing it resets TCC once). Keep `CFBundleIdentifier` + Team ID invariant forever so **Microphone, Accessibility, and Screen Recording survive every update**.
- **Hardened runtime entitlements**: Keep [entitlements.mac.plist](../../../resources/mac/entitlements.mac.plist) (`audio-input`, `allow-jit`, `allow-unsigned-executable-memory`, `disable-library-validation`), add `com.apple.security.automation.apple-events` only if `osascript` fallback remains (better: drop `osascript` in favor of `CGEvent` + `NSWorkspace`), and ensure every bundled helper binary (`resources/bin/*`) is signed with the same Developer ID + hardened runtime.
- **Permission-by-permission strategy**:
  - **Microphone**: Request via `askForMediaAccess("microphone")` only on Onboarding Screen 2 (or first record); check live via `getMediaAccessStatus("microphone")`, never `localStorage`.
  - **Accessibility**: Request via `isTrustedAccessibilityClient(true)` + deep-link to `Privacy_Accessibility`; poll every 500 ms while onboarding/settings is open; on `false → true`, automatically call `globeKeyManager.start()`. Delete the blocking `osascript` dialog in [clipboard.js:296-352](../../../src/helpers/clipboard.js#L296-L352).
  - **Input Monitoring**: Not separately required today because `macos-globe-listener.swift` uses `.defaultTap`, which is covered by Accessibility. Avoid adding a separate Input Monitoring prompt.
  - **Screen Recording / System Audio**: Strictly **just-in-time** when a user first clicks Record in Call Notes or Screen Recordings (macOS 15+ also triggers monthly ScreenCaptureKit re-consent—surface a clean inline banner when `SCStreamError.userDeclined` occurs).

---

## Updates plan

### Comparison
| Option | Pros | Cons |
|---|---|---|
| **Sparkle 2** (via native Swift helper/bridge) | Gold-standard macOS UX, EdDSA + Developer ID validation, handles non-admin `/Applications` auth prompts cleanly, delta updates | Extra native packaging complexity in Electron |
| **electron-updater + Squirrel.Mac** | Standard in Electron; `electron-builder` generates `latest-mac.yml`, handles code-signature verification & notarized `.zip` swaps natively | Requires Developer ID + notarization (which SS3 needs anyway); Squirrel.Mac can fail on read-only/translocated volumes if not moved to `/Applications` first |
| **Keep `src/updater.js`** | Zero new deps, already checks designated requirement ([updater.js:324-326](../../../src/updater.js#L324-L326)) and guards active recordings | Must maintain custom arch selection, `/Applications` privilege elevation (fails on non-admin client Macs), App Translocation handling, and HTML sanitization |

### Recommendation
- **M1 (Alon)**: Keep `src/updater.js` briefly **only** if shipping before Developer ID is ready, fixing arch-tagged asset matching (`ScottySpeaks-<ver>-arm64.zip`), plain-text release notes (remove `dangerouslySetInnerHTML`), and adding a **"Check for Updates / Restart to Update"** item to the menu bar tray ([tray.js](../../../src/helpers/tray.js)).
- **M2 (Clients — target architecture)**: Switch to **`electron-updater` (Squirrel.Mac) backed by GitHub Releases** (or a static R2/Cloudflare URL + `latest-mac.yml` so GitHub API rate limits of 60 req/hr per shared office IP can never break client update checks!). Add an app-launch check offering *"Move to Applications folder?"* (prevents App Translocation), check on launch + every 6 h + `powerMonitor` resume, auto-download in background, and present a **single one-click "Update to v3.x & Restart" button** in the menu bar dropdown, Control Panel sidebar, and Settings (still guarded by `recordingActive()`).

---

## Transcription / polish for others

- **Zero-key local default**: Every user gets **100% local, free, private** dictation out of the box—no accounts, no keys, no billing. Never bundle any `.env` file: remove repo/resources `.env` fallback loading in [environment.js:46-59](../../../src/helpers/environment.js#L46-L59) in packaged builds and add a release gate asserting zero `.env` or secret files exist inside the `.app`.
- **Fix the double-Parakeet download**: On Apple Silicon, onboarding should download **only** CoreML Parakeet (`~470 MB` with real progress streamed from `parakeet-coreml`), never the 680 MB sherpa-onnx tarball. Keep sherpa-onnx only for Intel builds (or drop Intel—see below).
- **Hardware-tiered local polish defaults**: Inspect `process.arch` and `os.totalmem()` on first run:
  - **Apple Silicon, 16 GB+ RAM (default)**: Parakeet CoreML (`470 MB`) + **Granite 4.0 Micro Q4** (`2.0 GB`, `~0.9 s` latency—already measured as Scott's fastest local model in [CLAUDE.md:595](../../../CLAUDE.md#L595) and [modelRegistryData.json:453-463](../../../src/models/modelRegistryData.json#L453-L463)) or Qwen3 4B Instruct (`2.5 GB`), with `ctx-size` capped at `4096` for dictation.
  - **Apple Silicon, 8 GB RAM**: Parakeet CoreML (`470 MB`) + **Gemma 3 1B Q4** (`0.81 GB`) or deterministic-only cleanup by default (toggleable), with an idle unload timer on `llama-server` (e.g., 10 min) so it doesn't hold 2–3 GB RAM forever.
  - **Intel Macs (x64)**: Recommend **Apple Silicon only (macOS 14+)** for M1/M2. Intel lacks ANE (CoreML Parakeet & Nemotron diarization don't run, [build-parakeet-coreml.js:31](../../../scripts/build-parakeet-coreml.js#L31)), local LLM polish is painfully slow on CPU, and universal/x64 builds double packaging/test overhead. If a client truly has an Intel Mac, offer Whisper `base` (`142 MB`) + deterministic cleanup or BYOK cloud as a separate explicit build later.
- **Bring-Your-Own-Key (BYOK)**: Keep supported under *Settings → Advanced*, store keys exclusively via Electron `safeStorage` (never `localStorage` or plaintext `.env`), and let users pick OpenAI / Anthropic / Gemini / Groq if they want zero local RAM footprint.

---

## Cut or hide

### Use a single build with an **Essentials** default + **Power User** toggle (Settings → General)
One codebase and one signed binary to maintain, while clients get a calm, focused app and Scott flips one switch (or restores his profile) to get everything back.

- **Visible by default (Essentials)**: Dictation Home (History + Search + Copy), Dictionary (with "Sounds like" Teach mic), Snippets, Style, and slimmed Settings (General, Shortcut, Voice & Formatting, Permissions, Updates).
- **Hidden behind Power User mode**: Call Notes + Nemotron diarization, Screen Recordings, Personal Notes, Call-Agent MCP bridge (don't even start the Unix socket in [callAgentHandlers.js:76](../../../src/helpers/callAgentHandlers.js#L76) unless enabled), Replay & Repair raw audio retention, Local Read-Aloud, Stream Deck Pedal (auto-shows if plugged in), Mouse Button trigger, Prompt Studio, and Cloud/BYOK/Custom endpoints.
- **Remove outright**: All remaining `OpenWhispr` strings/env prefixes (with migration), the `osascript` accessibility modal ([clipboard.js:296-352](../../../src/helpers/clipboard.js#L296-L352)), `SS2-Update.command` once notarized updates ship, duplicate `llama-server` dylibs, and—unless Scott wants multi-language clients—the 9 non-English locales (huge velocity tax per `i18n:check`).

### Where SS3 can also be 10x better for Scott
1. **Cut polish latency in half**: Make Granite 4.0 Micro (`~0.9 s`) the real code default, stream polish tokens into the destination card so it *feels* instant, and keep `Esc` = "Paste raw now".
2. **One persistent Swift helper**: Merge `macos-recording-target` (currently spawned per press, [recordingTarget.js:23](../../../src/helpers/recordingTarget.js#L23)), `macos-globe-listener`, and `osascript` frontmost-app lookup ([ipcHandlers.js:864](../../../src/helpers/ipcHandlers.js#L864)) into one resident native daemon.
3. **Zero-friction multi-Mac sync**: Main-owned `settings.json` + per-device JSON sync files in iCloud/Dropbox/OneDrive for Dictionary, Aliases, Snippets, and Style profiles.

---

## Milestones

### M1 — Shareable to one friend (Alon) · **~1–1.5 weeks**
- Enroll Apple Developer Program, wire Developer ID signing + notarization + stapled `.dmg` in `electron-builder` (zero `xattr`).
- Fix onboarding blockers: remove startup mic/`osascript` ambushes, live-poll Accessibility + auto-restart `globeKeyManager`, fix Parakeet CoreML-only download/status, fix `reasoningProvider: "qwen"`, hardware-tiered polish model, real paste check on "Try it", unify default hotkey (`GLOBE` or `RightOption`).
- Add Essentials/Power mode toggle (default Essentials on fresh install; Scott's existing install stays Power).
- Harden `src/updater.js` (remove `dangerouslySetInnerHTML`, arch-match zip, add tray/menu-bar "Update Ready" button) and verify zero `.env`/keys in packaged bundle.
- **Exit gate**: Clean macOS user account (or Alon's Mac) installs `.dmg`, completes onboarding in <2 min with zero Terminal commands, dictates into Mail/Slack/Notes, and applies a test update with one click.

### M2 — Polished client gift · **~2–3 weeks after M1**
- Switch updater to `electron-updater` / Squirrel.Mac (or static Cloudflare R2 feed + `latest-mac.yml`) with Move-to-Applications prompt and non-admin Mac testing.
- Complete SS3 rebrand (name, icon, DMG background with arrow to Applications, zero `SS2`/`OpenWhispr` leaks, subtle "Gift from Scott" welcome option).
- Migrate BYOK API keys from `.env`/`localStorage` into Electron `safeStorage` + single main-owned `settings.json`.
- Bundle-size diet (drop unused sherpa-onnx/whisper binaries on arm64-only build or make them on-demand; deduplicate `llama-server` dylibs → target `<200 MB` DMG vs `471 MB` installed today).
- Consolidate native Swift helpers into one persistent daemon + add one-click "Copy Support Info" (privacy-safe diagnostics) for troubleshooting client questions.

---

## Risks and open questions

- **Apple Developer Program & notarization lead time**: Enrollment (especially LLC/org vs individual) can take 2–14 days and blocks M1's "no Terminal" goal.
- **Corporate/MDM client Macs**: Managed machines may block Accessibility grants, non-App-Store downloads, HuggingFace model downloads (`huggingface.co`), or `/Applications` writes without admin approval. Mirroring the 2 default models on your own CDN/R2 avoids corporate HuggingFace blocks.
- **8 GB Apple Silicon Macs**: Running Parakeet + a 2.5 GB GGUF concurrently under heavy browser load will pressure unified memory; must hardware-test the 1B fallback + idle unload timer.
- **macOS 15+ monthly Screen Recording prompts**: Even with notarization, Apple forces periodic re-consent for ScreenCaptureKit; keeping Call Notes / Screen Recordings behind Power User mode shields regular dictation clients from this annoyance.
- **Bundle ID transition**: Keeping `com.scottfox.scottyspeaks` preserves Scott's existing TCC grants and data folder; renaming to `com.scottyspeaks.app` is cleaner for clients but requires a one-time migration on Scott's Macs.

---

## What Scott must provide or decide

1. **Apple Developer Account ($99/yr)**: Individual (shows Scott's legal name in Gatekeeper/System Settings) vs. LLC/company name (cleaner for client gifts).
2. **Product name & branding**: Ship as **ScottySpeaks** (keeping `SS3` internal) or a client-facing brand name? Provide final app icon and whether you want a light "Compliments of Scott" touch in onboarding/About.
3. **Apple Silicon-only vs. Intel**: Confirm macOS 14+ Apple Silicon only for SS3 (strongly recommended).
4. **Update & model hosting**: Public GitHub Releases (simplest, 60 req/hr unauthenticated API limit per shared office IP) vs. a small Cloudflare R2/custom domain (`updates.scottyspeaks.com`) for update feeds + model mirrors (more reliable behind corporate firewalls).
5. **Languages**: English-only (faster iteration, cleaner copy) vs. keeping all 10 UI locales.
6. **Essentials feature boundary**: Confirm whether Call Notes / Screen Recordings should be hidden behind "Power User Mode" by default for clients, or offered as a first-class feature.
