# Sharing ScottySpeaks with friends

Copy the note below into a text or email. The link always points at the newest published release, so it never needs changing.

---

**ScottySpeaks: dictation for your Mac**

Download: https://github.com/scottfox95/scottyspeaks/releases/latest/download/ScottySpeaks.dmg

- **Apple Silicon Macs only** (M1 or newer), macOS 14 Sonoma or later. It won't open on an Intel Mac.
- Open the DMG and drag ScottySpeaks into Applications. Open it from Applications, not from the DMG.
- When macOS asks, allow **Microphone** (so it can hear you) and **Accessibility** (so it can type into the app you're using). If you miss a prompt: System Settings → Privacy & Security → Microphone / Accessibility, and switch ScottySpeaks on.
- The first launch downloads the speech and writing models, about 3 GB. Leave it open on Wi-Fi for a few minutes. After that everything runs on your Mac, offline.
- Updates install themselves: it checks a few times a day, downloads in the background and swaps in the new version when you quit it (or click "restart to update" in the menu bar).

---

## Notes for Scott

- The release page, with the notes for each version, is https://github.com/scottfox95/scottyspeaks/releases/latest.
- `npm run publish` only makes a **draft**. Friends and installed copies see nothing until the draft is published (the command is printed at the end of the publish run and in [release.md](release.md)).
- Screen Recording permission is only needed for call notes and screen recordings, and macOS asks the first time either is used.
- Macs still running the old **SS2** app (self-signed, before Developer ID) can't update across to ScottySpeaks on their own. Install ScottySpeaks once from the link above; from then on it updates itself.
