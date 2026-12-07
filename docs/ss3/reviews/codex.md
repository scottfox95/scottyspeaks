# SS3 review: Codex (gpt-6-astra)

Run December 5, 2026 with `codex exec -m gpt-6-astra -s read-only` on this worktree (main 893b5cf), using the shared prompt in [prompt.md](prompt.md). Below is the model's raw output, unedited.

---

## Verdict

SS3 should make one promise: **press a key, speak, and get faithful text where you intended—without becoming your own IT department.** Keep Electron and SS2’s working speech pipeline; concentrate the major-version investment on installation, permissions, recovery, and measured reliability. SS2 already has local-first defaults and an identity-pinned updater, so this is product hardening rather than a rewrite. This was a read-only source review; no builds, network calls, or device acceptance tests were performed.

## What SS2 gets right (keep)

- **Local-first architecture:** Parakeet defaults, CoreML transcription, and optional local polish offer a useful product without accounts or subscription infrastructure (`src/stores/settingsStore.ts:195`, `src/components/OnboardingFlow.tsx:89`).
- **Recovery foundations:** raw and polished text are retained together; paste-last and manual-copy paths exist (`src/helpers/audioManager.js:2135`, `:2146`).
- **Release discipline:** clean-tree checks, tests, version verification, and signing-identity checks precede publication (`scripts/publish-update.js:110`, `:141`).
- **Honest acceptance requirements:** the development guide distinguishes synthetic tests from real microphone, destination-app, and call-capture verification (`docs/DEVELOPMENT.md:47`).

## Biggest problems for sharing

1. **Installation asks recipients to bypass macOS trust.** Notarization is explicitly disabled; signing uses a local identity without a secure timestamp; installation removes quarantine (`electron-builder.json:107`, `scripts/sign-mac-app.js:128`, `scripts/SS2-Update.command:145`). This is unsuitable for a polished client gift.

2. **Permission guidance can misdiagnose a fresh installation.** Every denied Accessibility check passes the same error string into the “OLD PERMISSIONS” branch, which recommends deleting entries—including ambiguous Electron entries (`src/helpers/clipboard.js:286–314`). Meanwhile, microphone permission is requested before windows initialize (`main.js:267–280`). Users encounter prompts before understanding the benefit.

3. **Permission state and onboarding success are weak evidence.** Grants are persisted as booleans; Accessibility mount validation only clears a stale grant, with no live return-from-Settings synchronization (`src/hooks/usePermissions.ts:103`, `:244`). Typing anything into the practice textarea triggers success, and completion requires no successful dictation (`src/components/OnboardingFlow.tsx:762`, `:808`).

4. **The update contract cannot directly accommodate SS3’s signing transition.** The updater rejects a different designated requirement, correctly protecting SS2 but blocking a straightforward Developer ID replacement (`src/updater.js:324`). Asset selection takes the first matching ZIP without architecture selection (`:131`), while publishing packages the host architecture (`scripts/publish-update.js:50`).

5. **“Ready” does not yet mean the selected engine is warmed and usable.** Onboarding checks downloaded-model status; CoreML separately downloads and loads models at startup, with a 15-minute timeout (`src/components/OnboardingFlow.tsx:408`, `src/helpers/parakeetCoremlServer.js:22`, `resources/parakeet-coreml/Sources/parakeet-coreml/main.swift:150`). First dictation must not discover this work.

## Onboarding flow for SS3

1. **Welcome:** “Your voice, typed privately on your Mac.” No login. Show detected compatibility, download size, and free-space requirement. One recommended setup; start its download after consent.
2. **Hear me:** explain Microphone access, then request it. Show selected device and a live meter. Distinguish denied permission, missing device, and silence.
3. **Type for me:** explain Accessibility as permission to insert text. Open the correct Settings pane beside a short illustrated guide. Detect the grant automatically; offer clipboard-only operation if declined.
4. **Choose my trigger:** recommend one shortcut, then have the user press and release it. Offer Globe where supported; show pedal setup only when connected.
5. **My first sentence:** run actual capture → transcription → optional polish → insertion. Show what was heard and what changed. Offer “Try in Notes” for an external-app paste check.
6. **Ready:** show the shortcut, “Paste last dictation,” and a help entry. Offer optional polish if still downloading. Ask about launch at login; defer calls, screen recording, and advanced configuration.

Persist progress. A failed download or denied permission should preserve everything already completed.

## Permissions plan

**Separate Gatekeeper trust from TCC grants.** Stable self-signing already mitigates identity churn; re-signing does not inherently reset every permission. Changing the signing requirement, bundle identity, or helper attribution is the danger. Notarization removes distribution friction; it does not grant Microphone or Accessibility.

Use Developer ID Application signing, secure timestamps, hardened runtime, notarization, and stapling. Sign nested helpers consistently before sealing the app. Preserve `com.scottfox.scottyspeaks` for the production successor; give development builds a distinct identity. Explicitly preserve/migrate user-data paths when changing the displayed product name.

Audit entitlements per executable. The current shared plist enables JIT, unsigned executable memory, disabled library validation, and audio input (`resources/mac/entitlements.mac.plist:5–19`). Retain demonstrated Electron requirements; do not give every Swift helper blanket exceptions.

Create one main-process permission service with **unknown / not requested / denied / granted / restricted / restart needed** states. Refresh on activation and briefly poll during guided setup. Status checks must not launch dialogs.

Request screen/system-audio access only when enabling capture. Helpers use ScreenCaptureKit and require macOS 15 (`resources/meeting-recorder.swift:95`, `:175`). Test attribution and restart behavior on supported OS versions.

Do not request Input Monitoring universally. The Globe helper uses an active event tap (`resources/macos-globe-listener.swift:122`); verify its actual requirements on clean machines and provide a conventional-shortcut fallback.

Expect ordinary updates under stable production identity to preserve grants, but verify that with consecutive signed releases. Treat SS2 → SS3 as a potentially one-time regrant.

## Updates plan

**Choose electron-updater with electron-builder’s macOS release artifacts.**

- **Keep custom updater:** least immediate change, but retains ownership of replacement scripts, recovery, architecture routing, and signature edge cases. Its requirement-read failure currently permits skipping identity comparison (`src/updater.js:324`, `:345`).
- **Electron autoUpdater/Squirrel.Mac directly:** viable, but leaves more feed and release integration work. It is also part of the macOS machinery used by electron-updater, not a wholly independent alternative.
- **Sparkle:** attractive native macOS update framework, but requires an Electron bridge and another integration surface.

Publish immutable, architecture-specific signed/notarized artifacts and manifests to GitHub Releases initially. Separate beta and stable channels. Keep the existing renderer progress interface.

Show **“Update and restart”** with version and release notes; defer during recording, transcription, or unsaved work. Test interrupted downloads, insufficient disk space, unwritable installation directories, invalid signatures, and failed relaunch.

For existing SS2 users, prefer a clearly explained one-time notarized installer. Do not weaken identity verification just to make migration automatic.

## Transcription / polish for others

No Scott credentials, account, or cloud fallback should be necessary.

- **Apple Silicon, 16GB+:** CoreML Parakeet; offer Qwen3 4B polish.
- **Apple Silicon, 8GB:** transcription first; enable polish after measuring latency and memory pressure. Serialize heavy jobs and unload idle models.
- **Intel:** no Neural Engine path. Qualify CPU Parakeet/Whisper separately; do not promise Scott’s performance. Defer Intel release unless a recipient needs it.

Repository estimates are approximately **470MB CoreML**, **680MB ONNX Parakeet**, and **2.5GB Qwen** (`src/helpers/parakeetCoremlServer.js:22`, `src/models/modelRegistryData.json:6`, `:357`). These are downloads, not RAM budgets. Show actual manifest sizes, extraction headroom, resumable progress, integrity verification, and a warm-up test.

BYOK belongs in Advanced, with explicit transmission disclosure and Keychain storage. Release from a clean build environment using an artifact allowlist and secret-content checks. Existing packaging lists are a foundation, not proof that a built artifact contains no secrets (`electron-builder.json:9`). Never distribute Scott’s exported settings.

## Cut or hide

Use **one app with progressive disclosure**, not separate friend and Scott builds.

Default navigation: Dictation, Dictionary, Settings. Hide calls, screen recording, agents, prompt editors, provider catalogs, and debug tools until enabled. Remove stale upstream account/platform claims from README.

For Scott’s 10× improvement: truthful listening/transcribing/polishing/paste states, immediate raw-text recovery, no lost first syllables, predictable paste-last, and a regression suite measuring names, numbers, negation, and latency. Improve those outcomes before adding features.

## Milestones

- **M1: Alon-ready — 2–3 engineer-weeks**, excluding enrollment delays. Signed/notarized installer, supported-hardware check, guided permissions, verified model readiness, real dictation/paste onboarding, and two consecutive update releases. Acceptance: Alon installs and updates without Terminal or Scott screen-sharing.
- **M2: client gift — another 4–6 engineer-weeks.** Broader hardware/OS validation, recovery polish, optional-feature onboarding, privacy/retention controls, sanitized support diagnostics, release rollback procedures, and several nontechnical usability trials.

## Risks and open questions

Managed Macs may still require IT approval; notarization does not override policy. Helper permission attribution, certificate migration, minimum OS, model licensing, and 8GB performance require qualification. Updater/framework details should be checked against current official documentation during implementation; this review respected the no-network constraint.

## What Scott must provide or decide

Apple Developer membership and release ownership; Alon’s Mac/OS/RAM; whether Intel is launch scope; permission to replace SS2 with a guided migration; default audio/history retention; and the support commitment accompanying the client gift.
