const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { ScreenRecorder, remuxArgs, SESSION_FILES } = require("../src/helpers/screenRecorder");
const {
  normalizeQuality,
  outputSize,
  videoBitrate,
  helperArgs,
  estimate,
} = require("../src/helpers/screenQuality");
const {
  CameraBubble,
  CameraFileWriter,
  normalizeConfig,
  windowIdFromMediaSourceId,
  extensionFor,
} = require("../src/helpers/cameraBubble");
const { RecordingAlerts } = require("../src/helpers/recordingAlerts");

// ---------- quality presets ----------

test("unknown or missing quality falls back to the long-session preset", () => {
  for (const value of [undefined, null, "huge", { preset: "4k" }, 7])
    assert.deepEqual(normalizeQuality(value), { preset: "long", fps: 15, maxLongSide: 1920 });
  assert.deepEqual(normalizeQuality({ preset: "demo", fps: 60 }), {
    preset: "demo",
    fps: 60,
    maxLongSide: 0,
  });
  assert.equal(normalizeQuality({ preset: "demo", fps: 120 }).fps, 30, "only 30 or 60");
  assert.equal(normalizeQuality("demo").fps, 30);
});

test("long caps the long side at 1920; demo keeps native Retina pixels", () => {
  assert.deepEqual(outputSize(5120, 2880, "long"), { width: 1920, height: 1080 });
  assert.deepEqual(outputSize(5120, 2880, { preset: "demo", fps: 60 }), {
    width: 5120,
    height: 2880,
  });
  // HEVC's 8192 limit still applies, and sizes stay even.
  assert.deepEqual(outputSize(12001, 3001, "demo"), { width: 8192, height: 2048 });
  assert.deepEqual(outputSize(1365, 767, "demo"), { width: 1364, height: 766 });
});

test("demo bitrate scales with pixels and fps within its floor and ceiling", () => {
  assert.equal(videoBitrate(5120, 2880, "long"), 1_200_000);
  assert.equal(videoBitrate(1280, 720, { preset: "demo", fps: 30 }), 6_000_000, "floor");
  assert.equal(videoBitrate(3840, 2160, { preset: "demo", fps: 30 }), 12_441_600);
  assert.equal(videoBitrate(3840, 2160, { preset: "demo", fps: 60 }), 24_883_200);
  assert.equal(videoBitrate(5120, 2880, { preset: "demo", fps: 60 }), 40_000_000, "ceiling");
});

test("helper arguments pass every preset value explicitly", () => {
  assert.deepEqual(helperArgs("long"), ["--fps", "15", "--max-long-side", "1920", "--bitrate", "1200000"]);
  assert.deepEqual(helperArgs({ preset: "demo", fps: 60 }), [
    "--fps",
    "60",
    "--max-long-side",
    "0",
    "--bits-per-pixel",
    "0.05",
    "--min-bitrate",
    "6000000",
    "--max-bitrate",
    "40000000",
  ]);
});

test("the MB-per-minute estimate adds screen, clean copy and camera", () => {
  const long = estimate({ width: 3024, height: 1964, quality: "long", systemAudio: true, microphone: true });
  assert.equal(long.width, 1920);
  assert.equal(long.screenMbPerMinute, 10); // (1.2 Mbps + 160 kbps) × 60 / 8
  assert.equal(long.totalMbPerMinute, 10);
  const demo = estimate({
    width: 3840,
    height: 2160,
    quality: { preset: "demo", fps: 60 },
    systemAudio: true,
    microphone: true,
    camera: true,
    cleanCopy: true,
  });
  assert.equal(demo.fps, 60);
  assert.equal(demo.screenMbPerMinute, 188);
  assert.equal(demo.cleanMbPerMinute, 187);
  assert.equal(demo.cameraMbPerMinute, 46);
  assert.equal(demo.totalMbPerMinute, 421);
  const noClean = estimate({ width: 3840, height: 2160, quality: "demo", camera: true, cleanCopy: false });
  assert.equal(noClean.cleanMbPerMinute, 0);
});

// ---------- camera bubble config ----------

test("bubble config keeps only known sizes and shapes and never starts enabled by default", () => {
  assert.deepEqual(normalizeConfig({}), {
    enabled: false,
    deviceId: "",
    size: "medium",
    shape: "circle",
  });
  const next = normalizeConfig(
    { size: "large", shape: "rounded", deviceId: "abc", x: 10.4, y: 20 },
    { enabled: true }
  );
  assert.deepEqual(next, { enabled: true, deviceId: "abc", size: "large", shape: "rounded", x: 10, y: 20 });
  assert.equal(normalizeConfig({ size: "giant", shape: "star" }, next).size, "large");
  assert.equal(normalizeConfig({ deviceId: null }, next).deviceId, "");
  assert.equal(windowIdFromMediaSourceId("window:4321:0"), 4321);
  assert.equal(windowIdFromMediaSourceId("screen:1:0"), null);
  assert.equal(extensionFor("video/webm;codecs=vp9"), ".webm");
  assert.equal(extensionFor("video/mp4;codecs=avc1"), ".mp4");
});

test("camera MIME choice prefers MP4/H.264 and falls back to WebM", async () => {
  const { pickCameraMimeType, cameraErrorCode, cameraConstraints } = await import(
    "../src/utils/cameraRecording.mjs"
  );
  assert.equal(pickCameraMimeType(() => true, true), "video/mp4;codecs=avc1.640028,mp4a.40.2");
  assert.equal(pickCameraMimeType((type) => type.startsWith("video/webm"), false), "video/webm;codecs=vp9");
  assert.equal(pickCameraMimeType(() => false, true), "");
  assert.equal(cameraErrorCode({ name: "NotAllowedError" }), "permission");
  assert.equal(cameraErrorCode({ name: "NotFoundError" }), "missing");
  assert.equal(cameraErrorCode(new Error("x")), "camera");
  assert.deepEqual(cameraConstraints("cam1").video.deviceId, { exact: "cam1" });
  assert.equal(cameraConstraints("").video.deviceId, undefined);
});

// ---------- camera file writer ----------

function writerSetup(t, options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ss-camera-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const sent = [];
  const writer = new CameraFileWriter({ send: (command) => sent.push(command), ...options });
  return { directory, sent, writer };
}

test("turning the camera off clears its live state; turning it on waits for a new one", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ss-bubble-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sent = [];
  class FakeWindow extends EventEmitter {
    constructor() {
      super();
      this.visible = false;
      this.webContents = Object.assign(new EventEmitter(), { send: (_c, cmd) => sent.push(cmd) });
    }
    isDestroyed() { return false; }
    isVisible() { return this.visible; }
    showInactive() { this.visible = true; }
    hide() { this.visible = false; }
    setBounds() {}
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    getPosition() { return [0, 0]; }
  }
  const area = { x: 0, y: 0, width: 1920, height: 1080 };
  const bubble = new CameraBubble({
    BrowserWindow: FakeWindow,
    screen: { getPrimaryDisplay: () => ({ workArea: area }), getDisplayMatching: () => ({ workArea: area }) },
    systemPreferences: {},
    configPath: path.join(dir, "camera-bubble.json"),
    loadContent: async (window) => setImmediate(() => window.webContents.emit("did-finish-load")),
    preload: "",
    fakeDevice: true,
  });
  await bubble.set({ enabled: true });
  bubble.handleEvent({ type: "live", label: "Cam", width: 1920, height: 1080, deviceId: "a" });
  assert.equal(bubble.state().live.label, "Cam");
  await bubble.set({ enabled: false });
  assert.equal(bubble.state().live, null);
  assert.equal(sent.at(-1).active, false);
  await bubble.set({ enabled: true });
  assert.equal(bubble.state().live, null, "no stale live until the bubble reports again");
});

test("camera writer: start handshake, ordered chunks, stop handshake", async (t) => {
  const { directory, sent, writer } = writerSetup(t);
  const starting = writer.start({ file: path.join(directory, "Camera"), audio: true });
  assert.equal(sent[0].type, "record");
  assert.equal(sent[0].audio, true);
  assert.equal(sent[0].videoBitsPerSecond, 6_000_000);
  writer.handleChunk({ id: sent[0].id, data: new Uint8Array([9]) }); // before the file exists: ignored
  writer.handleEvent({ type: "recording", id: sent[0].id, mimeType: "video/mp4;codecs=avc1", label: "FaceTime HD", width: 1920, height: 1080 });
  const info = await starting;
  assert.equal(info.file, path.join(directory, "Camera.mp4"));
  assert.equal(info.label, "FaceTime HD");
  writer.handleChunk({ id: sent[0].id, data: new Uint8Array([1, 2, 3]) });
  writer.handleChunk({ id: 999, data: new Uint8Array([7]) }); // another recording: ignored
  writer.handleChunk({ id: sent[0].id, data: new Uint8Array([4]) });
  assert.equal(writer.bytes(), 4);
  const stopping = writer.stop();
  assert.equal(sent[1].type, "stop");
  writer.handleEvent({ type: "stopped", id: sent[0].id });
  const result = await stopping;
  assert.deepEqual(result, { file: info.file, bytes: 4, error: null });
  assert.deepEqual([...fs.readFileSync(info.file)], [1, 2, 3, 4]);
  assert.equal(writer.recording(), false);
});

test("camera writer: a start the bubble never confirms fails cleanly", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { directory, writer } = writerSetup(t);
  const starting = writer.start({ file: path.join(directory, "Camera") });
  t.mock.timers.tick(10000);
  await assert.rejects(starting, /didn't start/);
  assert.equal(writer.recording(), false);
  assert.deepEqual(fs.readdirSync(directory), []);
});

test("camera writer: a timed-out start cancels the bubble and ignores its late reply", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { directory, sent, writer } = writerSetup(t);
  const starting = writer.start({ file: path.join(directory, "Camera") });
  const id = sent[0].id;
  t.mock.timers.tick(10000);
  await assert.rejects(starting);
  assert.deepEqual(sent[1], { type: "stop", id }, "the bubble is told to give up");
  // The bubble finally answers (it was waiting on the mic): nothing is written.
  writer.handleEvent({ type: "recording", id, mimeType: "video/mp4" });
  writer.handleChunk({ id, data: new Uint8Array([1, 2]) });
  assert.deepEqual(fs.readdirSync(directory), []);
  assert.equal(writer.recording(), false);
  // A stop before the camera started also cancels it.
  const again = writer.start({ file: path.join(directory, "Camera") });
  await writer.stop();
  await assert.rejects(again, /before the camera started/);
  assert.deepEqual(sent.at(-1), { type: "stop", id: sent.at(-2).id });
});

test("camera writer: a recorder error reports once and keeps the file", async (t) => {
  const { directory, sent, writer } = writerSetup(t);
  const errors = [];
  const starting = writer.start({ file: path.join(directory, "Camera"), onError: (m) => errors.push(m) });
  writer.handleEvent({ type: "recording", id: sent[0].id, mimeType: "video/webm" });
  const info = await starting;
  writer.handleChunk({ id: sent[0].id, data: new Uint8Array([1]) });
  writer.handleEvent({ type: "recordError", id: sent[0].id, message: "device lost" });
  assert.deepEqual(errors, ["device lost"]);
  writer.gone("The camera window crashed");
  assert.deepEqual(errors, ["device lost"], "one alert per recording");
  const stopping = writer.stop();
  writer.handleEvent({ type: "stopped", id: sent[0].id });
  const result = await stopping;
  assert.equal(result.file, info.file);
  assert.equal(result.error, "device lost");
  assert.equal(fs.readFileSync(info.file).length, 1, "what was recorded is kept");
});

test("camera writer: stop without the bubble's answer times out and still closes the file", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { directory, sent, writer } = writerSetup(t);
  const starting = writer.start({ file: path.join(directory, "Camera") });
  writer.handleEvent({ type: "recording", id: sent[0].id, mimeType: "video/mp4" });
  await starting;
  writer.handleChunk({ id: sent[0].id, data: new Uint8Array([5, 6]) });
  const stopping = writer.stop();
  t.mock.timers.tick(10000);
  const result = await stopping;
  assert.equal(result.bytes, 2);
  assert.match(result.error, /didn't confirm/);
  assert.equal(writer.recording(), false);
});

// ---------- screen recorder with the camera ----------

function fakeCamera({ failStart = null } = {}) {
  const calls = [];
  let bytes = 0;
  let onError = null;
  return {
    calls,
    grow: (n) => (bytes += n),
    fail: (message) => onError(message),
    start: async ({ file, audio, onError: report }) => {
      calls.push({ start: file, audio });
      onError = report;
      if (failStart) throw new Error(failStart);
      fs.writeFileSync(`${file}.mp4`, "camera");
      return { file: `${file}.mp4`, mimeType: "video/mp4", label: "FaceTime HD", width: 1920, height: 1080 };
    },
    stop: async () => {
      calls.push({ stop: true });
      return { file: null, bytes, error: null };
    },
    bytes: () => bytes,
  };
}

function setup(t, overrides = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ss-screen-cam-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const spawned = [];
  const conversions = [];
  const alerts = [];
  const recorder = new ScreenRecorder({
    directory,
    binary: "/fake",
    freeBytes: () => 50 * 1024 ** 3,
    spawn: (binary, args) => {
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.stdin = new PassThrough();
      child.args = args;
      child.kill = () => queueMicrotask(() => child.emit("close", null, "SIGKILL"));
      spawned.push(child);
      return child;
    },
    convert: async (args) => {
      conversions.push(args);
      fs.writeFileSync(args[args.length - 1], "converted");
    },
    onAlert: (alert) => alerts.push(alert),
    ...overrides,
  });
  return { directory, recorder, spawned, conversions, alerts };
}

const tick = () => new Promise(setImmediate);

test("a camera take records into one folder: screen, screen without bubble, camera, manifest", async (t) => {
  const camera = fakeCamera();
  const ctx = setup(t, { camera });
  const starting = ctx.recorder.start({
    quality: { preset: "demo", fps: 60 },
    camera: true,
    excludeWindowId: 4321,
    systemAudio: true,
    microphone: true,
  });
  const child = ctx.spawned[0];
  const [screenFile] = child.args;
  const folder = path.dirname(screenFile);
  assert.equal(path.basename(screenFile), "Screen.mov");
  assert.equal(path.dirname(folder), ctx.directory);
  const clean = child.args[child.args.indexOf("--clean-output") + 1];
  assert.equal(clean, path.join(folder, "Screen (no camera).mov"));
  assert.equal(child.args[child.args.indexOf("--exclude-window") + 1], "4321");
  assert.equal(child.args[child.args.indexOf("--fps") + 1], "60");
  assert.equal(camera.calls.length, 0, "camera waits for the screen to start");
  fs.writeFileSync(screenFile, "mov");
  fs.writeFileSync(clean, "clean");
  child.stdout.write('{"event":"started","width":5120,"height":2880,"fps":60,"bitrate":40000000,"clean":true}\n');
  const status = await starting;
  assert.deepEqual(status.quality, { preset: "demo", fps: 60 });
  await tick();
  assert.deepEqual(camera.calls[0], { start: path.join(folder, "Camera"), audio: true });
  assert.deepEqual(ctx.recorder.list(), [], "the take is hidden while it records");

  const stopping = ctx.recorder.stop();
  child.stdout.write('{"event":"stopped","duration":30,"hasVideo":true,"clean":true}\n');
  child.emit("close", 0);
  assert.equal(ctx.recorder.status().finalizing, true, "saving holds quit");
  const result = await stopping;
  assert.equal(camera.calls.at(-1).stop, true);
  assert.deepEqual(result.files, {
    screen: "Screen.mp4",
    clean: "Screen (no camera).mp4",
    camera: "Camera.mp4",
  });
  assert.deepEqual(fs.readdirSync(folder).sort(), [
    "Camera.mp4",
    "Screen (no camera).mp4",
    "Screen.mp4",
    "session.json",
  ]);
  const manifest = JSON.parse(fs.readFileSync(path.join(folder, SESSION_FILES.manifest), "utf8"));
  assert.equal(manifest.screen.fps, 60);
  assert.equal(manifest.screen.width, 5120);
  assert.equal(manifest.camera.label, "FaceTime HD");
  assert.equal(typeof manifest.camera.startOffsetMs, "number");
  // Screen mixed (2 audio tracks); clean copy and camera remuxed with stream copy.
  const joined = ctx.conversions.map((args) => args.join(" "));
  assert.ok(joined[0].includes("amix=inputs=2"));
  assert.ok(joined.some((line) => line.includes("Screen (no camera).mov") && line.includes("-c copy") && line.includes("hvc1")));
  assert.ok(joined.some((line) => line.includes("Camera.remux.mp4") && line.includes("+faststart")));
  assert.deepEqual(ctx.alerts, []);

  const [entry] = ctx.recorder.list();
  assert.equal(entry.name, path.basename(folder));
  assert.deepEqual(entry.files.map((file) => file.name), ["Screen.mp4", "Screen (no camera).mp4", "Camera.mp4"]);
  assert.equal(ctx.recorder.playable(entry.name), path.join(folder, "Screen.mp4"));
  assert.equal(ctx.recorder.resolve(entry.name, "Camera.mp4"), path.join(folder, "Camera.mp4"));
  for (const bad of ["../x.mp4", "session.json", ".hidden.mp4", "missing.mp4"])
    assert.throws(() => ctx.recorder.resolve(entry.name, bad));
  assert.equal(ctx.recorder.resolve(entry.name), folder, "delete trashes the whole folder");
});

test("a camera that fails to start is an alert, never a stopped screen recording", async (t) => {
  const camera = fakeCamera({ failStart: "No camera found" });
  const ctx = setup(t, { camera });
  const starting = ctx.recorder.start({ camera: true, microphone: false, systemAudio: true });
  const child = ctx.spawned[0];
  fs.writeFileSync(child.args[0], "mov");
  child.stdout.write('{"event":"started"}\n');
  await starting;
  await tick();
  assert.deepEqual(ctx.alerts, [{ source: "screen", reason: "cameraFailed", message: "No camera found" }]);
  assert.equal(ctx.recorder.status().recording, true);
  assert.equal(ctx.recorder.status().camera.error, "No camera found");
  const stopping = ctx.recorder.stop();
  child.stdout.write('{"event":"stopped","duration":3,"hasVideo":true}\n');
  child.emit("close", 0);
  const result = await stopping;
  assert.equal(result.cameraError, "No camera found");
  assert.deepEqual(result.files, { screen: "Screen.mp4" });
  assert.equal(camera.calls.some((call) => call.stop), false, "nothing to stop");
});

test("the camera file is watched: a stall raises one alert", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  let now = 0;
  const camera = fakeCamera();
  const ctx = setup(t, { camera, now: () => now, healthCheckMs: 1000, stallMs: 5000 });
  const starting = ctx.recorder.start({ camera: true, microphone: false, systemAudio: false });
  const child = ctx.spawned[0];
  fs.writeFileSync(child.args[0], "mov");
  child.stdout.write('{"event":"started"}\n');
  await starting;
  await tick();
  camera.grow(100);
  now = 1000;
  t.mock.timers.tick(1000);
  assert.deepEqual(ctx.alerts, []);
  for (let i = 0; i < 8; i++) {
    now += 1000;
    t.mock.timers.tick(1000);
  }
  assert.deepEqual(ctx.alerts, [{ source: "screen", reason: "cameraStalled" }]);
  camera.fail("device lost");
  assert.equal(ctx.alerts.at(-1).reason, "cameraFailed");
});

test("a failed clean copy keeps the screen and camera and says so", async (t) => {
  const camera = fakeCamera();
  const ctx = setup(t, { camera });
  const starting = ctx.recorder.start({ camera: true, excludeWindowId: 9, systemAudio: true, microphone: false });
  const child = ctx.spawned[0];
  fs.writeFileSync(child.args[0], "mov");
  child.stdout.write('{"event":"started","clean":true}\n');
  child.stdout.write('{"event":"warning","code":"clean-failed","message":"encoder busy"}\n');
  await starting;
  await tick();
  assert.equal(ctx.recorder.status().clean, false);
  const stopping = ctx.recorder.stop();
  child.stdout.write('{"event":"stopped","duration":3,"hasVideo":true,"clean":false}\n');
  child.emit("close", 0);
  const result = await stopping;
  assert.equal(result.cleanError, "encoder busy");
  assert.deepEqual(Object.keys(result.files).sort(), ["camera", "screen"]);
});

test("window recordings never get a clean copy; a camera without a bubble refuses to start", async (t) => {
  const ctx = setup(t, { camera: fakeCamera() });
  const starting = ctx.recorder.start({ source: { type: "window", id: 5 }, camera: true, excludeWindowId: 9 });
  assert.equal(ctx.spawned[0].args.includes("--clean-output"), false);
  ctx.spawned[0].stdout.write('{"event":"error","code":"permission","message":"declined"}\n');
  ctx.spawned[0].emit("close", 1);
  await assert.rejects(starting, (error) => error.code === "permission");
  const bare = setup(t);
  await assert.rejects(bare.recorder.start({ camera: true }), /camera/);
  assert.equal(bare.spawned.length, 0);
});

test("remux copies streams into a regular MP4", () => {
  assert.deepEqual(remuxArgs("in.mp4", "out.mp4"), [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-i",
    "in.mp4",
    "-map",
    "0",
    "-c",
    "copy",
    "-movflags",
    "+faststart",
    "out.mp4",
  ]);
  assert.ok(remuxArgs("in.mov", "out.mp4", { hevc: true }).includes("hvc1"));
});

test("camera alerts have their own wording", () => {
  const shown = [];
  const alerts = new RecordingAlerts({ notify: (n) => shown.push(n) });
  alerts.raise({ source: "screen", reason: "cameraFailed", message: "device lost" });
  alerts.raise({ source: "screen", reason: "cameraStalled" });
  assert.equal(shown[0].title, "Camera stopped recording");
  assert.match(shown[0].body, /screen recording continues.*device lost/);
  assert.equal(shown[1].title, "Camera file isn't saving");
});
