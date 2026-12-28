// No call leaves as a file with a blank transcript. Echad's button is covered in
// call-echad.test.cjs, and the plain words shown in meeting-integration.test.cjs.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { MeetingStore } = require("../src/helpers/meetingStore");
const { registerCallAgentHandlers } = require("../src/helpers/callAgentHandlers");
const { exportBlock } = require("../src/utils/callTranscript.mjs");

const audio = [{ file: "take/microphone.caf", source: "microphone", offset: 0 }];
const said = [{ start: 0, end: 1, text: "Hello.", speaker: "system" }];
const CASES = [
  ["recording", { status: "recording", audio }],
  ["pending", { status: "queued", audio }],
  ["pending", { status: "transcribing", audio }],
  ["untranscribed", { status: "recorded", audio, needsTranscription: true }],
  // Trimmed after a transcription that found no speech.
  ["untranscribed", { status: "ready", audio, needsTranscription: true }],
  ["failed", { status: "interrupted", audio, lastError: "Out of credit" }],
  ["silent", { status: "ready", audio }],
  ["silent", { status: "ready", audio, segments: [{ ...said[0], text: " " }] }],
  ["nothing", { status: "draft" }],
  // Every word deleted by hand.
  ["nothing", { status: "ready", audio, segments: said, transcriptEdited: true }],
];

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ss-export-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new MeetingStore(path.join(root, "calls"));
  const folder = path.join(root, "folder");
  fs.mkdirSync(folder);
  const handlers = {};
  const sender = { mainFrame: {} };
  const agents = registerCallAgentHandlers({
    app: { getPath: () => root, getAppPath: () => root, on() {} },
    ipcMain: { handle: (name, run) => (handlers[name] = run) },
    windowManager: { controlPanelWindow: { webContents: sender } },
    meetingStore: store,
    bridgeFactory: () => ({ start: async () => {}, close: async () => {}, status: () => ({}) }),
  });
  return {
    store,
    agents,
    pin: store.pinFolder(folder),
    files: () => fs.readdirSync(folder),
    add: (fields) => store.update(store.create().id, { title: "Made up", ...fields }),
    handoff: (callId) =>
      handlers["callAgent:handoff"]({ sender, senderFrame: sender.mainFrame }, { callId }),
  };
}

test("a call without a transcript says why and writes nothing", async (t) => {
  const { store, pin, files, add, handoff } = fixture(t);
  for (const [reason, fields] of CASES) {
    const call = add(fields);
    const refused = new RegExp(`^Error: meetings\\.notReady\\.${reason}$`);
    assert.throws(() => store.file(call.id, pin.id), refused);
    assert.throws(() => store.file(call.id, pin.id, { asCopy: true }), refused);
    assert.deepEqual(await handoff(call.id), {
      success: false,
      error: `meetings.notReady.${reason}`,
    });
    assert.equal(store.get(call.id).exportPath, undefined);
  }
  assert.deepEqual(files(), []);
});

test("notes go alone only when no transcript is still to come, and the file says so", async (t) => {
  const { store, pin, add, handoff } = fixture(t);
  for (const [reason, fields] of CASES) {
    const call = add({ ...fields, notes: "Two ladders" });
    const settled = reason === "silent" || reason === "nothing";
    assert.equal(exportBlock(call), settled ? null : reason);
    assert.equal((await handoff(call.id)).success, settled);
    if (!settled) {
      assert.throws(() => store.file(call.id, pin.id), /notReady/);
      continue;
    }
    const text = fs.readFileSync(store.file(call.id, pin.id).path, "utf8");
    assert.match(text, /Two ladders/);
    assert.match(
      text,
      reason === "silent"
        ? /## Transcript\n\n\(No transcript: no speech was found in this recording\.\)\n$/
        : /## Transcript\n\n\(No transcript\.\)\n$/
    );
  }
});

test("a recording lost before any audio was saved keeps its notes, and says it failed", (t) => {
  const { store, pin, add } = fixture(t);
  const lost = add({ status: "interrupted" });
  assert.throws(() => store.file(lost.id, pin.id), /notReady\.failed/);
  store.update(lost.id, { notes: "Two ladders" });
  const text = fs.readFileSync(store.file(lost.id, pin.id).path, "utf8");
  assert.match(text, /Two ladders[^]*\(No transcript: the recording didn't finish\.\)/);
});

test("a transcript that is there always exports, and an existing file is never blanked", (t) => {
  const { store, pin, add } = fixture(t);
  // Transcribing again keeps the old words until the new ones arrive.
  for (const status of ["ready", "transcribing", "interrupted"]) {
    const call = add({ status, audio, segments: said, transcript: "Hello.", needsTranscription: true });
    assert.match(fs.readFileSync(store.file(call.id, pin.id).path, "utf8"), /Hello\./);
  }
  const typed = add({ status: "recorded", audio, transcript: "Typed by hand", transcriptEdited: true });
  const { path: file } = store.file(typed.id, pin.id);
  assert.match(fs.readFileSync(file, "utf8"), /Typed by hand/);
  store.update(typed.id, { transcript: "" });
  assert.throws(() => store.file(typed.id, pin.id), /notReady\.untranscribed/);
  assert.match(fs.readFileSync(file, "utf8"), /Typed by hand/);
});

test("an agent reading a shared call is told why its transcript is blank", (t) => {
  const { agents, add } = fixture(t);
  const status = (fields) => {
    const call = add({ notes: "x", ...fields });
    agents.store.grant(call.id);
    return agents.store.read(call.id).transcriptStatus;
  };
  assert.equal(status({ status: "recorded", audio }), "untranscribed");
  assert.equal(status({ status: "interrupted", audio }), "failed");
  assert.equal(status({ status: "ready", audio, segments: said }), "ready");
});
