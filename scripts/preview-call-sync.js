#!/usr/bin/env node
// Serves the phone page from a disposable hub full of made-up calls, on this
// Mac's Tailscale address. Never reads the real call library.
//
//   node scripts/preview-call-sync.js <empty data folder> [port]
//
// The printed link carries a code that keeps working while this runs, so it can
// be opened on a phone more than once. Real codes work once, for ten minutes.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");
const { MeetingStore } = require("../src/helpers/meetingStore");
const { AudioEvidence } = require("../src/helpers/audioEvidence");
const { audioDuration } = require("../src/helpers/meetingTranscriber");
const { CallSyncService } = require("../src/helpers/callSync/callSyncService");
const { phoneStrings } = require("../src/helpers/callSync/callSyncHandlers");
const { i18nMain } = require("../src/helpers/i18nMain");

const HOUR = 3600e3;
const VOICES = { microphone: "Samantha", "part-0:0": "Daniel" };
const CALLS = [
  {
    ago: 2 * HOUR,
    title: "Paint order for the community hall",
    speakers: { microphone: "Robin", "part-0:0": "Aleksandra Wiśniewska-Kowalczyk" },
    notes: "- [ ] Confirm the green with the committee\n- [ ] Book the van for Tuesday afternoon\n\nLadders come from the school.",
    from: "MacBook",
    lines: [
      ["microphone", "Hi, thanks for calling back. I wanted to go over the paint order for the community hall."],
      ["part-0:0", "Of course. The first delivery arrives on Tuesday, and the second one a week later."],
      ["microphone", "Good. Can you check the colour codes before anyone opens a tin? Last time the green was wrong."],
      ["part-0:0", "I will check them myself. We also need two more ladders and a van for the afternoon."],
      ["microphone", "The school can lend us the ladders. I'll book the van today and send you the time."],
      ["part-0:0", "Perfect. Then we are ready to start on Wednesday morning."],
    ],
  },
  {
    ago: 26 * HOUR,
    title: "Garden club planning",
    speakers: { microphone: "", "part-0:0": "" },
    notes: "",
    lines: [
      ["part-0:0", "Shall we plant the beans in March or wait for April?"],
      ["microphone", "April is safer. The beds by the fence stay cold for a long time."],
      ["part-0:0", "Then I'll order the seeds this week."],
    ],
  },
  { ago: 3 * 24 * HOUR, title: "", notes: "Left a message. Try again on Thursday." },
  {
    ago: 5 * 24 * HOUR,
    title:
      "Quarterly catch-up with the neighbourhood orchestra about instruments, storage, rehearsal rooms and the summer programme",
    transcript:
      "We went through the whole list. The cellos need a dry room.\n\nThe summer programme is agreed apart from the last evening.",
    recordedDuration: 6130,
    from: "MacBook",
  },
  { ago: 20 * 24 * HOUR, title: "Bicycle repair quote", notes: "New chain and both tyres." },
  { ago: 24 * 24 * HOUR, title: "Kept on this Mac (must not appear)", notes: "x", sharing: "keep" },
  { ago: 400 * 24 * HOUR, title: "Last year's fair", notes: "Same layout, one more tent." },
];

async function speak(store, id, lines) {
  const take = `take-${crypto.randomUUID()}`;
  const directory = path.join(store.directory(id), take);
  fs.mkdirSync(directory);
  const ffmpeg = require("ffmpeg-static");
  const segments = [];
  const tracks = { microphone: [], system: [] };
  let at = 0.6;
  for (const [index, [speaker, text]] of lines.entries()) {
    const file = path.join(directory, `line-${index}.aiff`);
    execFileSync("say", ["-v", VOICES[speaker], "-o", file, text]);
    const length = await audioDuration(file);
    segments.push({ start: at, end: at + length, text, speaker });
    tracks[speaker === "microphone" ? "microphone" : "system"].push({ file, at });
    at += length + 0.5;
  }
  for (const [name, parts] of Object.entries(tracks)) {
    const filter = parts
      .map((part, i) => `[${i}:a]aresample=16000,adelay=${Math.round(part.at * 1000)}:all=1[a${i}]`)
      .concat(
        `${parts.map((_, i) => `[a${i}]`).join("")}amix=inputs=${parts.length}:normalize=0,apad,atrim=0:${at}[out]`
      )
      .join(";");
    execFileSync(ffmpeg, [
      ...["-hide_banner", "-loglevel", "error"],
      ...parts.flatMap((part) => ["-i", part.file]),
      ...["-filter_complex", filter, "-map", "[out]", "-ac", "1", "-c:a", "pcm_f32le"],
      path.join(directory, `${name}.caf`),
    ]);
  }
  for (const part of Object.values(tracks).flat()) fs.rmSync(part.file);
  return {
    segments,
    transcript: segments.map((segment) => segment.text).join("\n\n"),
    recordedDuration: at,
    audio: ["microphone", "system"].map((source) => ({
      file: `${take}/${source}.caf`,
      source,
      offset: 0,
    })),
  };
}

async function main() {
  const [folder, port = "47840"] = process.argv.slice(2);
  if (!folder) throw new Error("Usage: node scripts/preview-call-sync.js <empty data folder> [port]");
  const root = path.resolve(folder);
  if (/Application Support/i.test(root)) throw new Error("Use a disposable folder, not app data");
  // Only a folder this script made is ever opened, so it can't serve real calls.
  const marker = path.join(root, "made-up-calls-only");
  if (fs.existsSync(root) && fs.readdirSync(root).length && !fs.existsSync(marker))
    throw new Error("That folder isn't empty and wasn't made by this script");
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(marker, "");
  // Two made-up Macs: the hub, and one whose calls only pass through it.
  const makeMac = async (name, calls) => {
    const folder = path.join(root, name);
    const store = new MeetingStore(path.join(folder, "call-notes"));
    if (!store.index.ids.length)
      for (const { ago, lines, ...fields } of calls) {
        const call = store.create();
        store.update(call.id, {
          ...fields,
          createdAt: new Date(Date.now() - ago).toISOString(),
          status: "ready",
          ...(lines ? await speak(store, call.id, lines) : {}),
        });
      }
    const vault = (value = "") => ({
      read: () => value,
      write: (next) => (value = next),
      clear: () => (value = ""),
    });
    const service = new CallSyncService({
      root: path.join(folder, "call-sync"),
      store,
      audioEvidence: new AudioEvidence(),
      vault: vault(),
      keyVault: vault(),
      isBusy: () => false,
      isRecording: () => false,
      strings: () => phoneStrings(i18nMain),
      timing: { settleMs: 0 },
    });
    service.files.setConfig({ port: Number(port), deviceName: name });
    return service;
  };
  const studio = await makeMac(
    "Studio",
    CALLS.filter((call) => !call.from)
  );
  const macbook = await makeMac(
    "MacBook",
    CALLS.filter((call) => call.from).map(({ from, ...call }) => call)
  );
  await studio.becomeHub();
  const { hub } = studio;
  if (!hub) throw new Error(`Not serving: ${studio.hubState}`);
  for (const { id } of [...studio.files.devices]) studio.removeDevice(id);
  const { code: macCode } = studio.createCode("mac");
  await macbook.join({ address: studio.listeningOn, code: macCode, workMac: false });
  const from = ["hub", studio.files.devices.at(-1).id];
  void studio.start();
  void macbook.start();
  const { code } = studio.createCode("phone");
  const pair = hub.pair.bind(hub);
  hub.pair = (...args) => {
    hub.pairing = { kind: "phone", code, tries: 0, expiresAt: Date.now() + HOUR };
    const paired = pair(...args);
    for (const id of from)
      studio.setLink({ from: id, to: paired.device.id, on: true, earlier: true });
    void macbook.syncNow();
    return paired;
  };
  console.log(`http://${studio.listeningOn}:${studio.port}/#code=${code}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
