# Call sync: every call on every device

A call recorded on one Mac appears on the others with its audio, transcript, notes and title. A phone can find, read and play it. Sync is off on every Mac until it is turned on there.

## Shape

One Mac, the Studio, is the **hub**. The hub is ScottySpeaks itself, not a separate service: while the app is open, it listens on the Mac's Tailscale address and nowhere else. Every other Mac is a **member** that checks the hub once a minute, fetches what is new and sends what it has. Members never talk to each other. There is no cloud service, and Tailscale encrypts the traffic.

```text
MacBook  ──┐
           ├──►  Studio (hub, ScottySpeaks open)  ◄── phone (read and play only)
Work Mac ──┘
```

## What moves, and when

| | |
|---|---|
| **Moves** | Title, notes, transcript with speakers and timings, audio, date, length, and the name of the Mac that recorded it |
| **Never moves** | Pinned folders, exported file paths, API keys, agent grants and drafts, errors, half-finished work |
| **When** | Two minutes after a finished call was last changed, then about once a minute for edits. Nothing moves while that Mac is recording |
| **Deletes** | Stay where they were made. The deleted call is not fetched again, and other Macs keep theirs |
| **Trims** | A trim changes only that Mac's audio. Audio already on another Mac is never replaced or shortened |

## Which calls may leave a Mac

One function decides, `src/helpers/callSync/sharingRule.js`. The member, the hub and the phone page all ask it, and anything it does not recognise stays put.

1. Marked **Keep on this Mac** (**Stop syncing this call** once it has synced), or answered as a work call: stays, always.
2. Sync is off on this Mac: stays.
3. Arrived from another device: already shared, so edits sync back. On a work Mac, recording more audio into it asks the question first.
4. Answered **Mine**: syncs.
5. On a **work Mac**: asks "Aravo or mine?" once per call. Until it is answered the call stays, and says so.
6. Older than the day sync was turned on, unless "include earlier calls" was chosen: stays, and can be sent one at a time.
7. Otherwise: syncs.

The rule is checked again before every piece of audio and before the final step, so changing the answer midway stops the copy and the hub throws the partial copy away. Marking a call after it has synced stops further updates, but can't recall copies already made. The app says this.

## Pairing

On the hub, **Add a Mac** or **Add a phone** shows an eight-character code that works once, for ten minutes, and dies after five wrong tries. The other device enters it and gets its own long random token. The hub keeps only a fingerprint of the token. A Mac keeps its token encrypted by macOS, and a phone keeps it in a cookie that page scripts can't read. **Remove** on the hub cuts a device off at once. A phone token can only read.

## Offline and interrupted

- A Mac that is asleep, offline or closed catches up at its next check, or as soon as it wakes.
- Audio resumes from the last byte that arrived. Each file is checked against its SHA-256 before use, and a call appears only when all of its audio has arrived.
- Two Macs edit different parts of a call: both edits are kept. Both edit the same part: the hub's version shows, and the other is kept beside it under **Another version**, to swap in or delete.
- The hub is off: members keep working and wait.

## Disk

The recorder writes about 460 MB per hour. Copies are sent as 16-bit FLAC, about 135 MB per hour (measured on synthetic speech with room noise), so 10 hours of calls a week adds about 70 GB a year to each Mac. The original stays on the Mac that recorded it. A Mac with less than 2 GB to spare after a file stops fetching and says so.

## What Scott does once

1. **Studio:** Call notes → settings → Sync → **Make this Mac the hub**. Keep ScottySpeaks open there.
2. **Each other Mac:** install the version with sync and be signed in to the same Tailscale network. Enter the hub's address and code, and say whether it is your Mac or a work Mac (type "Aravo" as the work name).
3. **Phone:** Tailscale on, open the link the hub shows, bookmark the page.

## Known limits

- The phone page works only while ScottySpeaks is open on the Studio.
- The work laptop needs Tailscale. If Aravo doesn't allow it there, that laptop can't join this way.
- No automatic removal of old audio yet.
