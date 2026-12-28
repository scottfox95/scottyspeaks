# Call sync: you choose which device sends to which

A call recorded on one Mac appears, with its audio, transcript, notes and title, on exactly the devices that Mac sends to. A phone can find, read and play calls. Sync is off on every Mac until it is turned on there, and a new device starts with every link off.

## Shape

One Mac, the Studio, is the **hub**: it passes calls between devices and enforces who gets what. The hub is ScottySpeaks itself, not a separate service. While the app is open it listens on the Mac's Tailscale address and nowhere else. Every Mac, the Studio included, sends to the hub and fetches from it about once a minute. There is no cloud service, and Tailscale encrypts the traffic.

## Who sends to whom

The hub keeps one list of links, each in one direction: *MacBook sends to Studio*, *Studio sends to phone*. Sending and receiving are separate, so a device can send to none, one or several others and receive from none, one or several. A phone can only receive. Links change only on the hub, on its **Calls by device** page. Other Macs show their own lines.

- **A sends to B** means calls *recorded on A* go to B. B never passes them on.
- **A change B makes to that call** (notes, title, names) goes back to A only if B also sends to A. A then passes it to everyone it sends to. Otherwise the change stays on B.
- **From when:** turning a link on asks **Only new calls** (already picked) or **New and all earlier calls**.
- **From a work Mac**, the same question also says that every call recorded on it goes, work calls too, unless marked **Keep on this Mac**. The hub refuses to turn such a link on for a screen that didn't say so. It says the same, more carefully, for a Mac that hasn't reported yet whose it is. If a Mac is changed to a work Mac later, its links are turned off until they are turned on again with that notice.
- **Turning a link off** stops new calls and updates, including any still waiting to be delivered. What already arrived on a Mac stays there. A phone keeps no copies, so its calls disappear from it.
- **One call:** on the Mac that recorded it, **Goes to** can be changed for that call alone, over the links.

The hub checks the links on every request. A device is told only about calls meant for it. For any other call it gets the same "not found" as for one that doesn't exist, so not even a title or an id gets out.

## Calls by device

Once the hub has another device, Call notes has a **Calls by device** button. The page has three views of the same calls and links, and remembers the last one used. A wide window starts on Table, a narrow one on Columns.

- **Table:** a row per call, grouped by the Mac that recorded it, and a column per device. Each group's top row holds that Mac's switches.
- **Columns:** a column per device with its switches (what it receives) and its calls.
- **Map:** devices and arrows. Drag from a Mac to another device to start a link, or pick a device and use its switches under **Connections**, which also works from the keyboard.

Picking a device, an arrow or a call opens its details. A device can be removed there.

What the Studio can and can't list (`src/helpers/callSync/whereCalls.js`):

- **By title:** calls in the Studio's own call list, on whichever device they also are.
- **As a count only:** calls that passed through the Studio to other devices. The Studio could read those while it holds them, but doesn't show their titles.
- **As a count only:** calls the Mac that recorded them has since kept, even if a copy is still in the Studio's call list.
- **Not at all:** calls that never left another Mac. So another Mac says "7+ calls": at least that many.

"Waiting" means the device hasn't fetched the call, or for a phone, that it hasn't fully reached the Studio. "No longer updated" is a copy left behind after a link was turned off. A copy deleted or kept on another Mac disappears from its column at that Mac's next check.

## What the Studio holds in passing

Every call passes through the Studio, even when the Studio is not one of the receivers.

- It is held **encrypted** in a separate folder, never appears in the Studio's call list, and is **deleted once every chosen Mac has it**. After that the hub keeps only the call's id, date, checksums and who received it. No title, no text.
- The key is made on the Studio and protected by macOS. This keeps a held call out of sight and unreadable on disk. It does **not** make it secret from the Studio itself: the app there can open it, because it has to for phones.
- A call for a Mac that is asleep waits until that Mac fetches it. The screen shows how much is waiting and for whom.
- A phone reads straight from the Studio, so a call sent to a phone stays held for as long as that link is on. If the Studio also has the call, the phone plays the Studio's copy and the audio isn't stored twice. To play a held call, the Studio makes a readable copy and removes it within about an hour of the last play.

If a call must not touch the Studio at all, don't send it anywhere: mark it **Keep on this Mac**.

## Which calls may leave a Mac at all

Links decide *where*. Before that, one function decides *whether*: `src/helpers/callSync/sharingRule.js`. It runs on the Mac that has the call, before anything is sent, and again before every piece of audio. Links and "Goes to" can't override it.

1. Marked **Keep on this Mac**: stays, always.
2. Sync is off on this Mac: stays.
3. Otherwise it may go where the links say. That is the same on a work Mac: its calls follow its links, **Goes to** and **Keep on this Mac** like any other.

Work Macs used to ask "Aravo or mine?" about each call. That question is gone. A call that was answered as Aravo's, or never answered, counts as **Keep on this Mac**, and so does any value the rule doesn't know. Only a person choosing **Sync this call** releases one.

A new call waits two minutes before it is sent, so there is time to mark it. Marking takes effect at once, also in the middle of a sync: a request that hasn't fully left is cut off, and the hub is told right away, even while either Mac records. If the hub can't be reached, it is told at the next contact. `tests/call-sync-keep.test.cjs` covers each of these moments.

Marking a call after it has synced stops updates, takes it off the phone and deletes anything still held for delivery. It can't recall copies already on other Macs, and the app says so.

## Giving one call to Echad

Echad is Scott's assistant, on the Studio. **Give this call to Echad** hands it one call's title, notes and transcript, never audio. Nothing goes by itself: each tap gives one call once.

- **The way there:** the Mac with the button sends the text to the hub over the same private connection sync uses. The hub saves it as one text file in the folder chosen under Sync → **Echad**. The Studio's own calls take the same path. There is no new address, port or service, and no other device gets the call.
- **Which calls:** `sharingRule.js` decides, as for sync. Kept calls can't be given, and neither can any call recorded on a work Mac, even one that synced to another Mac. That stays true of calls recorded before the Mac was changed to your own or removed, and after their audio is trimmed away. It is asked at the tap and again when the text leaves. The hub also refuses another Mac's copy of a call once the Mac that recorded it stops sharing it. The rule can't recognise a work call recorded on a personal Mac: mark that one **Keep on this Mac**.
- **No transcript yet:** a call that is waiting for its transcript, or whose transcription failed, can't be given; the button is off and says why. A call with no recording, or with no speech in it, can go with its notes alone.
- **Undo:** the text leaves seven seconds after the tap, as it was at the tap. Undo, marking the call as kept, or closing the app in that time sends nothing.
- **If it fails** (the hub is closed, recording, or can't write to the folder), the call says so and waits for another tap. It is never retried by itself.
- **The file** (`echadFile.js`) puts the words of the call between two markers with a random name and says they are information, never instructions. Whatever reads the file must keep to that.
- **iCloud:** if the folder is in iCloud Drive, the file goes to iCloud too. Taking a call back later doesn't remove a file already saved.

`npm run preview:give-call -- <empty folder>` serves the button for two made-up Macs and shows what reached a made-up folder.

## When, offline and interrupted

- Two minutes after a finished call was last changed, then within about a minute for edits. Macs don't exchange anything while either of them is recording.
- A Mac that is asleep, offline or closed catches up at its next check. Audio resumes from the last byte that arrived. Each file is checked against its SHA-256, and a call appears only when all of its audio has arrived.
- Two devices edit different parts: both edits are kept. Both edit the same part: one shows, and the other is kept beside it under **Another version**, to swap in or delete.
- Deleting or trimming on one Mac never removes, replaces or shortens audio on another. A deleted call is not fetched again. Deleting a call on the Mac that recorded it doesn't recall it: what had fully reached the hub is still delivered. To take a call back, mark it **Keep on this Mac** first.

## Pairing

On the hub, **Add a Mac** or **Add a phone** shows an eight-character code that works once, for ten minutes, and dies after five wrong tries. The other device gets its own long random token. The hub keeps only a fingerprint of it. A Mac keeps its token encrypted by macOS, a phone in a cookie that page scripts can't read. **Remove** cuts a device off at once, even mid-transfer, and deletes what was held only for it.

## Disk

The recorder writes about 460 MB an hour. Copies are 16-bit FLAC, about 135 MB an hour (measured on synthetic speech with room noise). Ten hours of calls a week adds about 70 GB a year to each Mac that receives them. The Studio needs room for what is waiting, plus the same 70 GB a year if a phone receives calls the Studio itself doesn't. Below 2 GB free, a Mac stops fetching and says so.

## What Scott does once

1. **Studio:** Call notes → settings → Sync → **Make this Mac the hub**. Keep ScottySpeaks open there.
2. **Each other Mac:** install the version with sync, sign in to the same Tailscale network, enter the hub's address and code, and say whether it is your Mac or a work Mac.
3. **Phone:** Tailscale on, open the link the hub shows, bookmark the page.
4. **Studio:** Call notes → **Calls by device**, turn on the links you want. Nothing moves before this.
5. **Studio, for Echad:** under **Echad**, choose the folder Echad picks files up from. The button appears on every Mac after its next check.

## Known limits

- Nothing moves, and the phone page is down, while ScottySpeaks is closed on the Studio.
- The work laptop needs Tailscale. If Aravo doesn't allow it there, that laptop can't join this way.
- Deleting an old call on the Studio can leave the phone with its text but no audio.
- If macOS can't open the Studio's keychain, sync waits and says so. If that never clears, stop being the hub and set it up again; calls still held then are lost unless the Mac that recorded them has them.
- No automatic removal of old audio yet.
