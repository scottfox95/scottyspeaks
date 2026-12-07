# SS3 M1 release checklist

M1 ("shareable to Alon") is code-complete in the M1 PR. It cannot ship until the Apple Developer ID exists. This page is the order of operations after enrollment, then the plan's exit test.

## 1. After Apple enrollment (Scott)

- [ ] Developer ID Application certificate is in the login keychain of the build Mac. Check with `security find-identity -v -p codesigning`; it reads `Developer ID Application: <Name> (<TEAMID>)`.
- [ ] Put the 10-character Team ID in `src/config/releaseIdentity.json` → `teamId`. Commit it in its own PR; it is the identity the updater pins forever, so it never changes afterwards.
- [ ] Store notarization access once, in the keychain (not in the repo, not in `.env`):
      `xcrun notarytool store-credentials ScottySpeaks-notary --apple-id <apple id> --team-id <TEAMID>`
      then export `APPLE_KEYCHAIN_PROFILE=ScottySpeaks-notary` in the shell that runs the release.
- [ ] `npm run publish -- --dry-run` passes. Until the steps above are done, it stops with "Needs Developer ID: …" naming what's missing.

## 2. First signed build

- [ ] `npm run publish -- none --dry-run`, then a real `npm run publish` once the dry run is clean.
- [ ] The script checks each of these and stops on the first failure. Re-check them by hand the first time:
  - [ ] `codesign --verify --deep --strict -R='<pinned requirement>' /Applications/ScottySpeaks.app`
  - [ ] `spctl --assess --type execute -vv /Applications/ScottySpeaks.app` → `source=Notarized Developer ID`
  - [ ] `spctl --assess --type open --context context:primary-signature -vv ScottySpeaks-x.y.z.dmg`
  - [ ] `xcrun stapler validate` passes on the app and the DMG.
  - [ ] The release scan finds no `.env`, `.p12`, `.pem` or key-shaped strings in the packed app.
  - [ ] The release has `ScottySpeaks-x.y.z.zip`, `ScottySpeaks-x.y.z.dmg` and `latest.json`.
- [ ] Try removing `com.apple.security.cs.disable-library-validation` from `resources/mac/entitlements.mac.plist` now that every Mach-O carries the same Team ID. Keep it out only if llama-server, sherpa-onnx, ffmpeg, better-sqlite3 and the Swift helpers all still launch.
- [ ] Publish one last SS2 release (old identity) that says "ScottySpeaks 3 is here" with the DMG link, then retire `SS2-Update.command`. SS2's updater rejects SS3's signature by design.

## 3. Prove the identity survives an update

Two consecutive signed releases on a clean Mac, before Alon gets anything:

- [ ] Install release N from the DMG, grant Microphone and Accessibility, dictate.
- [ ] Publish N+1. Take it from the menu bar ("Update ready: restart to update"). One click.
- [ ] After relaunch, dictation still pastes, and no permission was asked again.
- [ ] Settings → Permissions shows everything On. "Copy diagnostics" shows the new version.

## 4. M1 exit test (from `SS3-plan.md`)

- [ ] **Clean macOS user account on Apple Silicon, Wi-Fi only, no Terminal and no help from Scott:** download the DMG, install, then dictate into Mail. Time it from opening the DMG: **under 3 minutes**.
  - [ ] No dialog appeared before a click asked for it (no microphone prompt at boot, no "old permissions" dialog).
  - [ ] Welcome said the Mac is supported. The speech model was downloading by the time Microphone appeared.
  - [ ] Microphone moved on by itself after speaking.
  - [ ] Accessibility moved on by itself within a second of flipping the switch.
  - [ ] "Try it" passed only when the words actually landed.
  - [ ] Fn worked immediately after the Accessibility grant, without relaunching (bug 2).
  - [ ] The first Mail dictation pasted.
- [ ] **Then take one update with one click** and confirm no re-grant is needed.
- [ ] **Then Alon does the same on his Mac.**

### Also check on that clean account

- [ ] An Intel Mac or macOS 13 gets the "can't run" message on Welcome, before anything downloads.
- [ ] Opening the app from Downloads offers "Move to Applications".
- [ ] Turning Accessibility off in System Settings shows the ⚠ in the menu bar, and "Fix permissions" opens Settings on Permissions. A failed paste shows "Turn on typing" on the destination card.
- [ ] Call notes, screen recording and personal notes are not visible until Settings → System → Advanced is on.
- [ ] On a 16 GB Mac polish switches itself on after the background download, with a notification. On 8 GB it stays off, and the Done screen says why.
- [ ] Unplugging the network mid-update shows "Update didn't install" in the menu bar, and the app still runs.
- [ ] On a standard (non-admin) account, an update asks for an administrator password once and installs. With a build that never confirms its launch, the previous app is put back, which takes the admin prompt again.

## 5. Scott's own Macs

- [ ] First launch of ScottySpeaks imports SS2's history, dictionary, snippets, styles, pedal setup and settings, and turns Advanced on. SS2's folder is untouched.
- [ ] One re-grant of Microphone, Accessibility and Screen Recording (new identity, expected once).
