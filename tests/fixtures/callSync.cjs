// Made-up Macs and calls for the sync tests. Nothing here touches real data.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { MeetingStore } = require("../../src/helpers/meetingStore");
const { AudioEvidence } = require("../../src/helpers/audioEvidence");
const { CallSyncService } = require("../../src/helpers/callSync/callSyncService");

const loopback = (address) => /^(::ffff:)?127\.0\.0\.1$/.test(String(address));
let tone = 300;

// A recorder-style take: 16 kHz mono 32-bit float CAF.
function writeTake(file, seconds) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  execFileSync(require("ffmpeg-static"), [
    ...["-hide_banner", "-loglevel", "error", "-f", "lavfi"],
    ...["-i", `sine=frequency=${(tone += 40)}:sample_rate=16000:duration=${seconds}`],
    ...["-ac", "1", "-c:a", "pcm_f32le", file],
  ]);
}

function makeMac(t, name, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ss-call-sync-"));
  const store = new MeetingStore(path.join(root, "call-notes"));
  const mac = { name, root, store, busy: new Set(), recording: false };
  const vault = (value = "") => ({
    read: () => value,
    write: (next) => (value = next),
    clear: () => (value = ""),
  });
  mac.vault = vault();
  mac.keyVault = vault();
  mac.boot = () => {
    mac.service = new CallSyncService({
      root: path.join(root, "call-sync"),
      store: mac.store,
      audioEvidence: new AudioEvidence(),
      vault: mac.vault,
      keyVault: mac.keyVault,
      isBusy: (id) => mac.busy.has(id),
      isRecording: () => mac.recording,
      strings: () => ({ lang: "en", text: { title: "Calls" } }),
      address: () => "127.0.0.1",
      allowAddress: loopback,
      everyMs: 1e9,
      timing: { settleMs: 0, settleEditMs: 0, chunkBytes: 64 * 1024, ...options.timing },
      ...options.service,
    });
    mac.service.files.setConfig({ deviceName: name });
    return mac.service;
  };
  // As if the app was closed and opened again.
  mac.restart = async () => {
    await mac.service.stop();
    mac.store = new MeetingStore(path.join(root, "call-notes"));
    mac.boot();
    return mac.service.start();
  };
  mac.addCall = (fields = {}, takes = [2]) => {
    const call = mac.store.create();
    const audio = takes.flatMap((seconds) => {
      const take = `take-${crypto.randomUUID()}`;
      return ["microphone", "system"].map((source) => {
        writeTake(path.join(mac.store.directory(call.id), take, `${source}.caf`), seconds);
        return { file: `${take}/${source}.caf`, source, offset: 0 };
      });
    });
    return mac.store.update(call.id, {
      title: "Made-up call",
      status: audio.length ? "recorded" : "draft",
      audio,
      recordedDuration: takes.reduce((a, b) => a + b, 0),
      ...fields,
    });
  };
  mac.sync = () => mac.service.tick();
  mac.boot();
  t.after(async () => {
    await mac.service.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return mac;
}

async function makeHub(t, name = "Studio", options = {}) {
  const hub = makeMac(t, name, options);
  hub.service.files.setConfig({ port: 0 });
  await hub.service.becomeHub();
  // Keep the same port when the hub is restarted, as a real one would.
  hub.service.files.setConfig({ port: hub.service.port });
  hub.id = "hub";
  return hub;
}

// Pairs a Mac. Its links start off; `links` turns some on: "both" ways with the
// hub (the default), or none.
async function join(mac, hub, { links = "both", ...args } = {}) {
  mac.service.files.setConfig({ port: hub.service.port });
  const { code } = hub.service.createCode("mac");
  await mac.service.join({ address: "127.0.0.1", code, workMac: false, ...args });
  mac.id = hub.service.files.devices.at(-1).id;
  if (links === "both") {
    link(hub, mac, hub);
    link(hub, hub, mac);
  }
  await settle(hub, mac);
}
// Made-up calls carry the current time, so `since` is moved back a little.
// told: the person saw that a work Mac sends every call.
function link(hub, from, to, { on = true, earlier = false, told = true } = {}) {
  hub.service.setLink({ from: from.id, to: to.id, on, earlier, told });
  const made = hub.service.files.links.find((l) => l.from === from.id && l.to === to.id);
  if (made) made.since = new Date(Date.now() - 1000).toISOString();
}
// Every Mac checks in until everything had a chance to arrive.
async function settle(...macs) {
  for (let round = 0; round < 3; round++) for (const mac of macs) await mac.sync();
}

// Audio as 16-bit samples, to compare a copy with its original.
const samples = (file) =>
  execFileSync(
    require("ffmpeg-static"),
    ["-hide_banner", "-loglevel", "error", "-i", file, "-f", "s16le", "-c:a", "pcm_s16le", "-"],
    { maxBuffer: 1 << 28 }
  );

module.exports = { makeMac, makeHub, join, link, settle, writeTake, samples, loopback };
