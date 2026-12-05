You are one of three independent reviewers (Gemini Neon, Fable 5.2, Codex) asked to review a macOS desktop app and propose a plan for its next major version. Work READ-ONLY: do not edit, create or delete any file, do not run builds, installs, network calls, signing or publishing. Reading files, grep, git log/diff are fine. Do not open or quote any `.env` file, keys, recordings or dictation history.

## The app

The repository in your working directory is ScottySpeaks 2 (SS2, v0.3.15): Scott's customized, macOS-only, local-first fork of OpenWhispr. Electron + React. Hotkey/Globe-key/Stream Deck pedal dictation, local Parakeet transcription on the Neural Engine (CoreML helper in resources/parakeet-coreml), local LLM "polish" pass (llama-server + Qwen3 4B / Granite), auto-paste via Accessibility, call recording with local diarization, screen recording, voice commands, custom dictionary with "sounds like" aliases. Today it is signed with a local self-signed identity (scripts/ensure-signing.js, scripts/sign-mac-app.js), shipped as a zip via GitHub Releases (scripts/publish-update.js, scripts/SS2-Update.command), and updated in-app by src/updater.js. Other Macs must run `xattr -dr com.apple.quarantine` after install.

Start with: CLAUDE.md, AGENTS.md, README.md, docs/DEVELOPMENT.md, docs/ss2-update-assessment.md, docs/model-reviews/, electron-builder.json, package.json, main.js, src/updater.js, scripts/sign-mac-app.js, scripts/ensure-signing.js, scripts/publish-update.js, scripts/SS2-Update.command, and the onboarding and permission code (src/components/OnboardingFlow.tsx, src/hooks/usePermissions.ts, MicPermissionWarning, src/helpers/clipboard.js, ipcHandlers.js, resources/*.swift entitlements under resources/ or build/). Look for yourself; don't trust these notes over the code.

## What Scott asked for (his words, Dec 5 2026)

"My friend Alon just asked me if I could send him my Scotty Speaks app so he could use it. ... Let's build a full Scotty Speaks version three. I want this one designed to be optimal for myself, but also optimal for me sending it to friends and family, and to clients of mine. So it needs to have a delightful onboarding experience. And also work as well as SS2 does, and of course better if possible. ... packaged in a way that I can update it and push the updates to people so they can just click one button and it says, you know, get the newest update. And then I think the biggest roadblock is making the permissions part as smooth as possible. That's what I think Wispr Flow does really well ... the issues usually end up being something with permissions. If you could nail that experience, I think we'd have a great little app that would also be a great complimentary gift I give all my clients when they start working with me."

"Make SS3 10 times better than SS2." Be unreasonably ambitious about the result, AND keep it "as simple as possible, but not simpler".

## Focus areas

1. Onboarding: a delightful first run for a non-technical friend or client, screen by screen.
2. macOS permissions: Microphone, Accessibility, Screen Recording / system audio, Input Monitoring if needed. What exactly causes permission pain today (self-signed identity, TCC resets on re-sign, quarantine, bundle id), and what SS3 needs: Developer ID signing, notarization, hardened runtime entitlements, stable bundle id, guided grants with live status detection, what survives updates.
3. One-click updates: feed, hosting, signed releases, an in-app "Update" button. Compare keeping src/updater.js vs electron-updater / Squirrel.Mac / Sparkle.
4. Transcription and polish for other people without Scott's API keys: on-device default vs bring-your-own-key, model downloads on first run (sizes, Intel vs Apple Silicon, 8GB vs 16GB Macs), never ship Scott's keys in the build.

Also: what to CUT from SS2 for simplicity for non-Scott users (and whether that's a build flavor, a settings mode, or removal), and where SS2's own quality can still be 10x'd for Scott.

## Output

A markdown review, at most ~1500 words, with these sections:
- Verdict (3-5 sentences)
- What SS2 gets right (keep)
- Biggest problems for sharing (ranked, each pointing at file:line evidence)
- Onboarding flow for SS3 (screen by screen)
- Permissions plan
- Updates plan
- Transcription / polish for others
- Cut or hide
- Milestones (M1: shareable to one friend, Alon; M2: polished client gift) with rough effort
- Risks and open questions
- What Scott must provide or decide

Be concrete and opinionated; cite files. Print the review as your final answer.
