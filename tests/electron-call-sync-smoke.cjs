// Two copies of the app, each its own Electron process with its own made-up
// data folder, paired through the real buttons over this Mac's Tailscale
// address. Real renderer, preload, IPC, store and disk; no hotkeys, no
// microphone, hidden windows, and a stand-in keychain.
//
//   npm run test:call-sync-ui      (needs Tailscale connected)
const path = require("path");
const fs = require("fs");
const root = path.resolve(__dirname, "..");
const entry = path.join(root, "src/.call-sync-smoke.tsx");
const html = path.join(root, "src/.call-sync-smoke.html");
const PAGE_PORT = 5196;
const HUB_PORT = 47841;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

if (process.versions.electron && process.env.CALL_SYNC_ROLE) void runCopy();
else
  runBoth().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });

// ---- one copy of the app ----------------------------------------------------
async function runCopy() {
  const { app, BrowserWindow, ipcMain, safeStorage, systemPreferences } = require("electron");
  app.setActivationPolicy?.("prohibited"); // never takes focus or a Dock icon
  await app.whenReady();
  const { registerMeetingHandlers } = require("../src/helpers/meetingHandlers");
  const { registerCallSyncHandlers } = require("../src/helpers/callSync/callSyncHandlers");
  const { AudioEvidence } = require("../src/helpers/audioEvidence");
  const { i18nMain } = require("../src/helpers/i18nMain");
  const window = new BrowserWindow({
    width: 1200,
    height: 900,
    show: false,
    webPreferences: {
      preload: path.join(root, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  const windowManager = { controlPanelWindow: window };
  const audioEvidence = new AudioEvidence();
  const meetings = registerMeetingHandlers({
    app,
    ipcMain,
    safeStorage,
    systemPreferences,
    dialog: {},
    shell: {},
    databaseManager: { getDictionary: () => [] },
    windowManager,
    whisperManager: {},
    parakeetManager: {},
    audioEvidence,
  });
  const sync = registerCallSyncHandlers({
    app,
    ipcMain,
    safeStorage,
    windowManager,
    audioEvidence,
    meetings,
    i18n: i18nMain,
    isAdvanced: () => true,
    // Stands in for the folder picker.
    dialog: {
      showOpenDialog: async () => ({ canceled: false, filePaths: [process.env.ECHAD_FOLDER] }),
    },
    options: {
      everyMs: 1000,
      timing: { settleMs: 0, settleEditMs: 0, chunkBytes: 128 * 1024 },
    },
  });
  sync.files.setConfig({ port: HUB_PORT, deviceName: process.env.CALL_SYNC_ROLE });
  window.webContents.on("console-message", (_event, level, message) => {
    if (level >= 3) console.error(`${process.env.CALL_SYNC_ROLE} renderer:`, message);
  });
  await window.loadURL(`http://127.0.0.1:${PAGE_PORT}/.call-sync-smoke.html`);
  const { execFileSync } = require("child_process");
  const actions = {
    js: (code) => window.webContents.executeJavaScript(code, true),
    shot: async (file) =>
      fs.writeFileSync(file, (await window.webContents.capturePage()).toPNG()),
    addCall({ title, notes = "", seconds, sharing }) {
      const call = meetings.store.create();
      const take = `take-${require("crypto").randomUUID()}`;
      const audio = seconds
        ? ["microphone", "system"].map((source) => ({
            file: `${take}/${source}.caf`,
            source,
            offset: 0,
          }))
        : [];
      for (const part of audio) {
        const file = path.join(meetings.store.directory(call.id), part.file);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        // Noise, so the compressed copy stays large enough to interrupt.
        execFileSync(require("ffmpeg-static"), [
          ...["-hide_banner", "-loglevel", "error", "-f", "lavfi"],
          ...["-i", `anoisesrc=r=16000:d=${seconds}:a=0.3`, "-c:a", "pcm_f32le", file],
        ]);
      }
      meetings.store.update(call.id, {
        title,
        notes,
        audio,
        recordedDuration: seconds || 0,
        status: seconds ? "recorded" : "draft",
        ...(sharing && { sharing }),
      });
      return call.id;
    },
    // How long a new call waits before it is sent.
    settle: (ms) => void (sync.member.settleMs = ms),
    // As if Transcribe audio had finished.
    transcribed({ id, transcript }) {
      meetings.store.update(id, { transcript, status: "ready", needsTranscription: false });
    },
    calls: () =>
      meetings.store.list().map(({ id }) => {
        const item = meetings.store.get(id);
        const files = (item.audio || []).map((part) =>
          path.join(meetings.store.directory(id), part.file)
        );
        return {
          id,
          title: item.title,
          notes: item.notes,
          recordedOn: item.recordedOn,
          versions: (item.otherVersions || []).map((version) => version.text),
          audio: files.filter((file) => fs.existsSync(file)),
        };
      }),
    status: () => ({ ...sync.status(), reasons: [...(sync.member?.problems.values() || [])] }),
  };
  process.on("message", async ({ n, name, arg }) => {
    try {
      process.send({ n, value: await actions[name](arg) });
    } catch (error) {
      process.send({ n, error: String(error.stack || error) });
    }
  });
  process.on("disconnect", () => app.exit(0));
  process.send({ ready: true });
}

// ---- the two of them ----------------------------------------------------------
async function runBoth() {
  const os = require("os");
  const assert = require("assert/strict");
  const { spawn, execFileSync } = require("child_process");
  const { tailnetAddress } = require("../src/helpers/callSync/tailnet");
  const address = tailnetAddress();
  if (!address) throw new Error("Tailscale isn't connected on this Mac");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "ss-call-sync-ui-"));
  const drop = path.join(temp, "Echad Drop");
  fs.mkdirSync(drop);
  const running = new Set();
  let server;

  async function open(name) {
    const env = { ...process.env, CALL_SYNC_ROLE: name, ECHAD_FOLDER: drop };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(
      require("electron"),
      [__filename, `--user-data-dir=${path.join(temp, name)}`, "--use-mock-keychain"],
      { env, stdio: ["ignore", "inherit", "inherit", "ipc"] }
    );
    running.add(child);
    const waiting = new Map();
    let count = 0;
    await new Promise((resolve, reject) => {
      child.once("exit", (code) => {
        running.delete(child);
        reject(new Error(`${name} closed early (${code})`));
        for (const { reject: fail } of waiting.values()) fail(new Error(`${name} closed`));
      });
      child.on("message", (message) => {
        if (message.ready) return resolve();
        const { resolve: done, reject: fail } = waiting.get(message.n);
        waiting.delete(message.n);
        if (message.error) fail(new Error(message.error));
        else done(message.value);
      });
    });
    const ask = (action, arg) =>
      new Promise((resolve, reject) => {
        waiting.set(++count, { resolve, reject });
        child.send({ n: count, name: action, arg });
      });
    const copy = { name, ask };
    copy.has = (text) => ask("js", `document.body.innerText.includes(${JSON.stringify(text)})`);
    copy.press = async (label) => {
      const find = `[...document.querySelectorAll('button')].find(b=>(b.getAttribute('aria-label')||b.innerText).trim()===${JSON.stringify(label)}&&!b.disabled)`;
      await until(() => ask("js", `!!${find}`), `${name}: button "${label}"`);
      await ask("js", `${find}.click()`);
    };
    copy.type = (placeholder, value) =>
      ask(
        "js",
        `(()=>{const e=document.querySelector('input[placeholder=${JSON.stringify(placeholder)}]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`
      );
    copy.select = (title) =>
      ask(
        "js",
        `[...document.querySelectorAll('[data-call-list-item]')].find(b=>b.innerText.includes(${JSON.stringify(title)})).click()`
      );
    copy.call = async (title) => (await ask("calls")).find((call) => call.title === title);
    copy.kill = () =>
      new Promise((resolve) => {
        child.once("exit", resolve);
        child.kill("SIGKILL");
      });
    return copy;
  }
  async function until(check, label, seconds = 60) {
    for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(50)) {
      const value = await check();
      if (value) return value;
    }
    throw new Error(`Timed out: ${label}`);
  }
  const step = (text) => console.log(`✓ ${text}`);
  const samples = (file) =>
    execFileSync(
      require("ffmpeg-static"),
      ["-hide_banner", "-loglevel", "error", "-i", file, "-f", "s16le", "-c:a", "pcm_s16le", "-"],
      { maxBuffer: 1 << 28 }
    );
  const sameAudio = (a, b) => {
    assert.equal(a.length, 2);
    assert.equal(b.length, 2);
    a.forEach((file, index) =>
      assert.ok(samples(file).equals(samples(b[index])), "audio matches the original")
    );
  };
  const arriving = () => {
    const folder = path.join(temp, "Studio/call-sync/held");
    return !fs.existsSync(folder)
      ? 0
      : fs
          .readdirSync(folder, { recursive: true, withFileTypes: true })
          .filter((file) => file.isFile())
          // A temporary file can be renamed between the listing and this.
          .map((file) =>
            fs.statSync(path.join(file.parentPath, file.name), { throwIfNoEntry: false })
          )
          .reduce((sum, found) => sum + (found?.size || 0), 0);
  };

  try {
    fs.writeFileSync(
      html,
      '<html><body><div id="root"></div><script type="module" src="/.call-sync-smoke.tsx"></script></body></html>'
    );
    fs.writeFileSync(
      entry,
      `import React from 'react';import {createRoot} from 'react-dom/client';import {I18nextProvider} from 'react-i18next';import i18n from './i18n';import MeetingsView from './components/meetings/MeetingsView';import './index.css';createRoot(document.getElementById('root')!).render(<I18nextProvider i18n={i18n}><div style={{height:'100vh'}}><MeetingsView/></div></I18nextProvider>);`
    );
    const { createServer } = await import("vite");
    server = await createServer({
      root: path.join(root, "src"),
      server: { host: "127.0.0.1", port: PAGE_PORT, strictPort: true },
    });
    await server.listen();

    const studio = await open("Studio");
    let laptop = await open("Laptop");
    await studio.press("Call note settings");
    await studio.press("Make this Mac the hub");
    await until(() => studio.has("The hub passes calls"), "hub explanation");
    await studio.press("Make this Mac the hub");
    await studio.press("Add a Mac");
    const code = await until(
      () => studio.ask("js", `document.querySelectorAll('[data-call-sync] dd')[1]?.innerText`),
      "pairing code"
    );
    await laptop.press("Call note settings");
    await laptop.press("Connect to a hub");
    await until(() => laptop.has("Whose Mac is this?"), "join form");
    await laptop.type("100.x.x.x", address);
    await laptop.type("XXXX-XXXX", code);
    await laptop.ask("js", `document.querySelectorAll('[name=call-sync-owner]')[1].click()`);
    await laptop.press("Connect");
    await until(() => laptop.has("Connected to Studio"), "laptop connected");
    step("Paired through the screens, over the Tailscale address");

    // Links start off, so nothing moves until they are turned on, one way each.
    await studio.ask("addCall", { title: "Before any link", notes: "Not sent" });
    await laptop.ask("addCall", { title: "Work call", notes: "Must not leave", seconds: 2 });
    await laptop.ask("addCall", { title: "Answered before", notes: "Old", sharing: "work" });
    await laptop.ask("addCall", { title: "Earlier call", notes: "Sent later" });
    await sleep(4000);
    assert.equal((await laptop.ask("calls")).length, 3);
    assert.equal((await studio.ask("calls")).length, 1);
    assert.equal(arriving(), 0);
    await laptop.select("Work call");
    await until(
      () => laptop.ask("js", `document.querySelector('#meeting-title')?.value==='Work call'`),
      "work call open"
    );
    await laptop.press("Keep on this Mac");
    await until(
      () =>
        laptop
          .ask("status")
          .then((s) => Object.values(s.calls).filter((state) => state === "keep").length === 2),
      "both kept"
    );
    assert.ok(!(await laptop.has("or mine?")), "the question is gone");

    await studio.press("Calls by device");
    await until(() => studio.ask("js", "!!document.querySelector('.cd-table')"), "Table first");
    for (const [label, work] of [
      ["Studio sends to Laptop", false],
      ["Laptop sends to Studio", true],
    ]) {
      await studio.press(label);
      await until(() => studio.ask("js", "!!document.querySelector('[role=dialog]')"), "question");
      const asked = await studio.ask(
        "js",
        `[!!document.querySelector('[data-work-notice]'),document.querySelectorAll('[name=call-sync-earlier]')[0].checked].join()`
      );
      assert.equal(asked, `${work},true`, "work notice, and only new calls preselected");
      // Even "earlier calls too" must leave the kept ones behind.
      if (work)
        await studio.ask("js", `document.querySelectorAll('[name=call-sync-earlier]')[1].click()`);
      await studio.press("Start sending");
      await until(
        () =>
          studio.ask(
            "js",
            `document.querySelector('[aria-label=${JSON.stringify(label)}][role=switch]')?.ariaChecked==='true'`
          ),
        label
      );
    }
    await until(() => laptop.has("Sends to Studio"), "the laptop shows its links");
    await until(() => studio.call("Earlier call"), "the earlier call on the hub");
    await sleep(3000);
    for (const title of ["Work call", "Answered before"]) {
      assert.equal(await studio.call(title), undefined);
      assert.ok(!(await studio.has(title)));
    }
    step("Nothing moved until each direction was turned on; kept and formerly work calls stayed");
    await studio.press("Columns");

    await studio.ask("addCall", { title: "From the hub", notes: "Bring the ladders", seconds: 4 });
    await studio.ask("addCall", { title: "Stays on the hub", notes: "Kept" });
    await until(() => laptop.call("From the hub"), "hub call on the laptop").catch(async (error) => {
      for (const copy of [studio, laptop])
        console.error(copy.name, JSON.stringify(await copy.ask("status")));
      throw error;
    });
    const [there, here] = [await studio.call("From the hub"), await laptop.call("From the hub")];
    assert.equal(here.notes, "Bring the ladders");
    assert.equal(here.recordedOn, "Studio");
    sameAudio(there.audio, here.audio);
    const column = (name) =>
      studio.ask("js", `document.querySelector('[data-device=${name}]')?.innerText||''`);
    await until(async () => {
      const text = await column("Laptop");
      return text.includes("From the hub") && !text.includes("Waiting");
    }, "the call in the laptop's column on the hub");
    step("A call from the hub reached the laptop with identical audio, and its column says so");

    await laptop.ask("addCall", { title: "Long call", notes: "Mine", seconds: 900 });
    // Well into the audio, not just the text that goes first.
    const partial = await until(() => arriving() > 1e6 && arriving(), "part of the audio");
    await laptop.kill();
    const reached = arriving();
    assert.equal(await studio.call("Long call"), undefined, "a half copy is never shown");
    laptop = await open("Laptop");
    await until(() => studio.call("Long call"), "the copy to finish after reopening", 120);
    const original = await laptop.call("Long call");
    sameAudio(original.audio, (await studio.call("Long call")).audio);
    step(
      `Laptop closed after ${Math.round(partial / 1024)}–${Math.round(reached / 1024)} KB arrived; the call finished when it was reopened, audio identical`
    );

    await studio.kill();
    await until(() => laptop.ask("status").then((s) => s.member.health === "offline"), "offline");
    await laptop.ask("addCall", { title: "Made while offline", notes: "Later" });
    const again = await open("Studio");
    await until(() => again.call("Made while offline"), "offline call on the hub");
    step("The hub was closed and reopened; the laptop caught up without pairing again");

    assert.ok(!(await laptop.has("Give this call to Echad")), "no button before a folder is chosen");
    await again.press("Call note settings");
    await again.press("Choose folder");
    await until(() => again.has("are saved in “Echad Drop”"), "Echad's folder on the hub");
    // The laptop is a work Mac: what it recorded can't be given from either Mac,
    // but the hub's own call can.
    const refused = "Calls recorded on a work Mac can't go to Echad.";
    for (const copy of [laptop, again]) {
      await copy.select("Made while offline");
      await until(() => copy.has(refused), `${copy.name}: a work Mac's call refused`);
    }
    await laptop.select("From the hub");
    await until(
      () => laptop.ask("js", `document.querySelector('#meeting-title')?.value==='From the hub'`),
      "hub call open"
    );
    // Its audio isn't transcribed: the button is off and says so until it is.
    const off = `[...document.querySelectorAll('[data-echad=untranscribed] button')].some((b)=>b.disabled&&b.innerText.trim()==='Give this call to Echad')`;
    await until(() => laptop.ask("js", off), "no giving without a transcript");
    assert.ok(await laptop.has("There's no transcript yet. Transcribe this call first."));
    if (process.env.CALL_SYNC_SHOTS)
      await laptop.ask("shot", path.join(process.env.CALL_SYNC_SHOTS, "d-no-transcript.png"));
    await laptop.ask("transcribed", {
      id: (await laptop.call("From the hub")).id,
      transcript: "Paint comes Tuesday.",
    });
    await until(() => laptop.has("Sends the transcript and notes"), "ready to give");
    await laptop.press("Give this call to Echad");
    await laptop.press("Undo");
    await until(() => laptop.has("Sends the transcript and notes"), "the call given back");
    await laptop.press("Give this call to Echad");
    await until(() => laptop.has("Given to Echad"), "the call given");
    const given = fs.readdirSync(drop);
    assert.equal(given.length, 1);
    assert.match(given[0], /^\d{4}-\d\d-\d\d Call - From the hub\.md$/);
    assert.match(
      fs.readFileSync(path.join(drop, given[0]), "utf8"),
      /## Notes\n\nBring the ladders\n\n## Transcript\n\nPaint comes Tuesday\.\n/
    );
    step("A tap saved that one call in Echad's folder; undo and a work Mac's calls didn't");

    await again.select("Stays on the hub");
    await until(
      () => again.ask("js", `document.querySelector('#meeting-title')?.value==='Stays on the hub'`),
      "kept call open"
    );
    await again.press("Stop syncing this call");
    await until(
      () => again.ask("status").then((s) => Object.values(s.calls).includes("keep")),
      "kept"
    );
    const before = (await laptop.call("Stays on the hub")).notes;
    await again.ask(
      "js",
      `(()=>{const e=document.querySelector('#meeting-title');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'Changed after keeping');e.dispatchEvent(new Event('input',{bubbles:true}));})()`
    );
    await until(() => again.call("Changed after keeping"), "local edit");
    await sleep(4000);
    assert.equal((await laptop.call("Stays on the hub")).notes, before);
    assert.equal(await laptop.call("Changed after keeping"), undefined);
    assert.equal(await again.call("Work call"), undefined);
    assert.equal(await again.call("Answered before"), undefined);
    // One that is kept before it was ever sent never leaves at all. The wait is
    // the app's own while it is marked; then it is over for every call.
    await laptop.ask("settle", 120000);
    await laptop.ask("addCall", { title: "Kept from the start", notes: "Private" });
    await until(() => laptop.has("Kept from the start"), "the last call listed");
    await laptop.ask(
      "js",
      `window.electronAPI.callSync.setSharing({id:${JSON.stringify((await laptop.call("Kept from the start")).id)},sharing:'keep'})`
    );
    await laptop.ask("settle", 0);
    // A pass sends calls newest first, so a second one after this call arrived
    // has been past the kept one as well.
    for (const title of ["Sent after it", "And after that"]) {
      await laptop.ask("addCall", { title, notes: "Not private" });
      await until(() => again.call(title), `${title} on the hub`);
    }
    assert.equal(await again.call("Kept from the start"), undefined);
    assert.equal(await laptop.call("Before any link"), undefined);
    step("“Keep on this Mac” stopped further changes leaving, and the work call never left");
    if (process.env.CALL_SYNC_SHOTS) {
      await again.ask("shot", path.join(process.env.CALL_SYNC_SHOTS, "e-hub.png"));
      await laptop.ask("shot", path.join(process.env.CALL_SYNC_SHOTS, "e-laptop.png"));
    }
  } finally {
    for (const child of running) child.kill("SIGKILL");
    await server?.close();
    for (const file of [html, entry]) fs.rmSync(file, { force: true });
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
