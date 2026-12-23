# Upgrading Electron: what it would take

Written December 22, 2026. Nothing here has been done or tried. It comes from
Electron's release list and breaking-change notes, checked against this code.

## Where we are

| | Now | Latest |
|---|---|---|
| Electron | 36.9.5 (October 14, 2025) | 45.8.2 (December 18, 2026) |
| Chromium | 136 | 156 |
| Node inside the app | 22.19 | 24.24 |
| Native module version (ABI) | 135 | 150 |

Electron fixes security problems only in its three newest major versions, today
43, 44 and 45. Version 36 no longer gets them. The app loads its own pages
rather than websites, which limits the exposure, but it does handle cloud
replies and downloaded files.

## Recommendation

Go straight to 45, in its own pull request and release, with no other changes in
it. Stopping at an older version saves little: the one real code change arrives
in 44, and 43 loses support in about eight weeks.

## What has to change

1. **Clipboard (44).** `clipboard.readText()` and `writeText()` now return
   promises. This is the riskiest part, because pasting depends on the order of
   clipboard steps.
   - `src/helpers/clipboard.js`: `leaveOnClipboard` (140) reports success before
     the write has finished, and its `try/catch` no longer catches a failure. The
     two restore steps (177, 241) and `writeClipboard` (321) need awaiting.
     `readClipboard` (317) is already async.
   - `src/helpers/onboardingHandlers.js:134`: same, one line.
   - The tests use a synchronous stand-in clipboard, so it must become async too
     or they will pass without proving anything.
2. **Database module.** `better-sqlite3` 11.10 has to be rebuilt for the new
   native version and probably needs a newer major version (13.2 is current).
   Copy a real database and open it with the new version before shipping.
3. **Stream Deck pedal.** `node-hid` uses a prebuilt binary that should carry
   over. Check it with the pedal plugged in.
4. **Open at login (44).** The `openAsHidden` option is gone
   (`src/helpers/ipcHandlers.js`, `set-auto-start-enabled`). It has had no effect
   since macOS 13, so delete the line.
5. **Build tools.** Update `electron-builder` and `@electron/rebuild` along with
   it. Since 42, Electron downloads itself on first use instead of at install, so
   a build machine needs `npx install-electron` first.

## What to check, though the code may not change

- **Notifications (42)** use a newer macOS system that needs a signed app. macOS
  may ask for permission again. Recording alerts depend on these.
- **File dialogs (43)** open in Downloads instead of the last folder used, unless
  we pass a folder. It affects the meeting import and the export dialogs.
- **Overlay and camera bubble.** Twenty Chromium versions can change transparent,
  always-on-top windows. Check focus, dragging and full-screen spaces.
- **Microphone and camera recording**, for the same reason.

## What is already fine

- The app needs macOS 14; Electron 45 needs macOS 13.
- The preload script only uses `contextBridge` and `ipcRenderer`, so the tighter
  preload rules in 45 don't affect it.
- Nothing in the interface code uses Electron's clipboard directly.
- `NSAudioCaptureUsageDescription` (39) is already set.
- Screen recording uses our own Swift helper, not Electron's.

## Before shipping

Run the full test suite and every `test:*-ui` script, then a signed build under
the same signing identity, so macOS keeps the Accessibility, Microphone and
Screen Recording permissions. By hand: dictate into three apps, cancel with
Escape, copy something and check it is still on the clipboard after a dictation,
use the pedal, record a call, record the screen with the camera, and update from
the current version.

The clipboard change and the hands-on checks are most of the work. If
`better-sqlite3` doesn't build, that becomes the main risk.
