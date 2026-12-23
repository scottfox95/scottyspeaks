# Building a notarized ScottySpeaks

ScottySpeaks ships signed with Scott's **Developer ID Application** certificate, with the hardened runtime, notarized by Apple and stapled. Gatekeeper then opens it without warnings. macOS also keeps the Microphone, Accessibility and Screen Recording grants across updates, because every build carries the same Team ID.

## One command

From a clean checkout on the Studio (Apple Silicon, Node 22):

```sh
with-secrets . -- npm run release
```

That builds, signs, notarizes and staples the app and the DMG, verifies them, and publishes nothing. It prints:

```
App : dist/mac-arm64/ScottySpeaks.app
DMG : dist/ScottySpeaks-<version>-arm64.dmg
dist/mac-arm64/ScottySpeaks.app: accepted
source=Notarized Developer ID
```

Use `npm run release -- --dry-run` to run only the preflight and the tests.

To publish a GitHub release for the in-app updater instead, run `with-secrets . -- npm run publish` (patch bump; `-- minor`, `-- none`, `--dry-run` and `--replace` also work). It does everything `release` does, then commits the bump, pushes only the tag and uploads `ScottySpeaks-<version>.zip`, `ScottySpeaks.dmg` and `latest.json` to a **draft** release. Release notes come from the `RELEASE_NOTES` environment variable (plain text).

A draft is invisible to installs, because the updater reads `releases/latest/download/latest.json` and a draft is never "latest". Check the draft on GitHub, then make it live:

```sh
gh release edit v<version> --repo scottfox95/scottyspeaks --draft=false --latest
```

From then on every installed copy finds it within six hours (15 seconds after its next launch), downloads it, checks it and installs it when it quits. The link friends use is in [sharing.md](sharing.md).

## What it needs

| Thing | Where |
|---|---|
| `Developer ID Application: <Name> (<TEAMID>)` certificate | login keychain. Check with `security find-identity -v -p codesigning`. |
| Team ID | `src/config/releaseIdentity.json` → `teamId`. The updater pins it, so it never changes. |
| App Store Connect API key (.p8) | Studio key store, item `apple-asc-api-key`. `.env.refs` maps it to `APPLE_API_KEY`, and `with-secrets` injects it. |
| Key ID and Issuer ID | `scripts/notary.json`. They aren't sensitive without the .p8. |

The .p8 never touches the repo or `.env`. `with-secrets` passes its contents in `APPLE_API_KEY`. `scripts/publish-update.js` writes them to a mode-600 file in a private temp folder, because notarytool needs a path. It deletes that folder as soon as the DMG is notarized, and on exit or Ctrl-C. The key is never printed.

Without the API key, `APPLE_KEYCHAIN_PROFILE` (a profile saved with `xcrun notarytool store-credentials`) also works.

## What the build does

1. **Preflight.** It checks the certificate, the Team ID and notarization access, then runs `npm test` and `npm run typecheck`. `publish` also needs a clean tree, `gh` logged in and an unpublished tag. Anything missing stops with "Needs Developer ID: …".
2. **Build.** It compiles the native helpers, rebuilds better-sqlite3, fetches the llama, sherpa and whisper binaries, and runs `vite build`. Then `electron-builder --mac --arm64 -c.mac.notarize=true` signs every Mach-O with hardened runtime and a secure timestamp:
   - `resources/mac/entitlements.mac.plist` for the main app (JIT, microphone, Apple Events, library validation off for now);
   - `entitlements.inherit.plist` for the helpers.

   electron-builder then submits the app to notarytool and staples it (its built-in notarize step, which runs after signing).
3. **DMG.** It submits the DMG to notarytool and staples that too.
4. **Verify.** These must all pass:
   - `codesign --verify --deep --strict` against the pinned Team ID requirement;
   - `spctl --assess` (app: execute; DMG: open);
   - `xcrun stapler validate` on both;
   - a scan of the bundle and the asar for `.env` files and key-shaped strings.

Usage strings live in `electron-builder.json` → `mac.extendInfo`: `NSMicrophoneUsageDescription`, `NSAccessibilityUsageDescription`, `NSAppleEventsUsageDescription`, `NSScreenCaptureUsageDescription` and `NSAudioCaptureUsageDescription`.

## Local test builds

`npm run pack` still makes an unsigned build and re-signs it with the self-signed "ScottySpeaks Local Signing" identity (`scripts/sign-mac-app.js`). That's for quick local runs only. It isn't notarized, and its permissions don't carry over to the Developer ID build.

To let someone try a branch next to the installed app, build it under its own name and app ID, so it can't replace the installed copy or disturb its permissions:

```sh
npm run build:renderer
CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --dir --mac --arm64 -c.appId=ai.tenenbaum.scottyspeaks.tryout "-c.productName=ScottySpeaks Try-out" -c.mac.hardenedRuntime=false
```

It's ad-hoc signed, and the hardened runtime has to be off: without a Team ID the helpers refuse to load the app's framework and crash at launch.

## When notarization fails

- `xcrun notarytool log <submission-id> --key <p8> --key-id <id> --issuer <issuer>` shows Apple's reasons. Run it under `with-secrets` with the key written to a temp file, the same way the script does.
- "The binary is not signed with a valid Developer ID certificate": some Mach-O escaped signing. Find it in the log and make sure it's under `Contents/` where electron-builder walks.
- "The executable does not have the hardened runtime enabled": same cause.
- To fix the build, change it and rerun `npm run release`. It doesn't bump the version.
