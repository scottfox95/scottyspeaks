// SS3 M1: the main-process services behind onboarding, permissions,
// the Advanced switch and the SS2 import.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const AppMode = require("../src/helpers/appMode");
const PermissionService = require("../src/helpers/permissionService");
const { shouldImport, importFromSS2, DB_FILE } = require("../src/helpers/ss2Import");
const { assessMac, macOSMajorFromDarwin } = require("../src/helpers/macCheck");
const { SpeechModelSetup, estimateSecondsLeft } = require("../src/helpers/speechModelSetup");

const GB = 1024 ** 3;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "ss3-m1-"));

// ---------------------------------------------------------------- appMode
test("appMode: a new install is not Advanced and starts onboarding at Welcome", () => {
  const mode = new AppMode(path.join(tmp(), "app-mode.json"));
  assert.equal(mode.isAdvanced(), false);
  assert.equal(mode.isOnboarded(), false);
  assert.equal(mode.get().onboarding.step, "welcome");
});

test("appMode: progress survives a restart, and garbage on disk falls back to defaults", () => {
  const file = path.join(tmp(), "app-mode.json");
  const mode = new AppMode(file);
  mode.setOnboardingStep("try", { accessibilitySkipped: true });
  const reopened = new AppMode(file);
  assert.equal(reopened.get().onboarding.step, "try");
  assert.equal(reopened.get().onboarding.accessibilitySkipped, true);

  fs.writeFileSync(file, "{not json");
  assert.equal(new AppMode(file).get().onboarding.step, "welcome");
  fs.writeFileSync(file, JSON.stringify({ advanced: "yes", onboarding: { step: "nope" } }));
  const odd = new AppMode(file).get();
  assert.equal(odd.advanced, false);
  assert.equal(odd.onboarding.step, "welcome");
});

test("appMode: completing onboarding, unknown steps refused, change events fire", () => {
  const mode = new AppMode(path.join(tmp(), "app-mode.json"));
  const seen = [];
  mode.on("change", (s) => seen.push(s.onboarding.step));
  assert.throws(() => mode.setOnboardingStep("bogus"));
  mode.completeOnboarding();
  assert.equal(mode.isOnboarded(), true);
  assert.deepEqual(seen, ["done"]);
});

test("appMode: the SS2 import marks the install as Scott's (Advanced on)", () => {
  const mode = new AppMode(path.join(tmp(), "app-mode.json"));
  mode.markImportedFromSS2("2026-12-06T00:00:00.000Z");
  assert.equal(mode.isAdvanced(), true);
  assert.equal(mode.get().importedFromSS2At, "2026-12-06T00:00:00.000Z");
  mode.setAdvanced(false);
  assert.equal(mode.isAdvanced(), false);
});

// ------------------------------------------------------- permissionService
function fakePrefs(initial = {}) {
  const s = { trusted: false, microphone: "not-determined", screen: "denied", ...initial };
  return {
    s,
    calls: [],
    isTrustedAccessibilityClient(prompt) {
      this.calls.push(["trusted", prompt]);
      return s.trusted;
    },
    getMediaAccessStatus(kind) {
      return s[kind];
    },
    async askForMediaAccess(kind) {
      this.calls.push(["ask", kind]);
      s[kind] = "granted";
      return true;
    },
  };
}

test("permissions: reading state never prompts, and states map to the five names", () => {
  const prefs = fakePrefs();
  const svc = new PermissionService({ systemPreferences: prefs, platform: "darwin" });
  assert.deepEqual(svc.getState(), { microphone: "not-asked", accessibility: "not-asked", screen: "not-asked" });
  svc.refresh();
  assert.ok(prefs.calls.every(([kind, arg]) => kind === "trusted" && arg === false), "no prompt while reading");
  assert.deepEqual(svc.missingForDictation(), ["microphone", "accessibility"]);
});

test("permissions: Accessibility is 'denied' only after we asked, and asking is remembered on disk", async () => {
  const statePath = path.join(tmp(), "permissions-asked.json");
  const prefs = fakePrefs();
  const opened = [];
  const svc = new PermissionService({
    systemPreferences: prefs,
    platform: "darwin",
    statePath,
    shell: { openExternal: async (url) => opened.push(url) },
  });
  await svc.requestAccessibility();
  assert.equal(svc.getState().accessibility, "denied");
  assert.deepEqual(prefs.calls.at(-2), ["trusted", true], "the request adds the app to the list");
  assert.match(opened[0], /Privacy_Accessibility/);
  const again = new PermissionService({ systemPreferences: fakePrefs(), platform: "darwin", statePath });
  assert.equal(again.getState().accessibility, "denied");
});

test("permissions: a grant made in System Settings is noticed by polling and fires accessibility-granted once", () => {
  const prefs = fakePrefs();
  let tick = null;
  const svc = new PermissionService({
    systemPreferences: prefs,
    platform: "darwin",
    setInterval: (fn, ms) => {
      assert.equal(ms, 500);
      tick = fn;
      return 1;
    },
    clearInterval: () => {
      tick = null;
    },
  });
  const granted = [];
  svc.on("accessibility-granted", () => granted.push(true));
  const release = svc.startPolling("onboarding");
  tick();
  prefs.s.trusted = true;
  tick();
  tick();
  assert.equal(granted.length, 1);
  assert.equal(svc.getState().accessibility, "granted");
  release();
  assert.equal(tick, null, "polling stops when the last holder lets go");
});

test("permissions: microphone request asks once and reports granted; screen granted mid-run needs a restart", async () => {
  const prefs = fakePrefs();
  const svc = new PermissionService({ systemPreferences: prefs, platform: "darwin" });
  const events = [];
  svc.on("microphone-granted", () => events.push("mic"));
  await svc.requestMicrophone();
  assert.equal(svc.getState().microphone, "granted");
  assert.deepEqual(events, ["mic"]);
  prefs.s.screen = "granted";
  svc.refresh();
  assert.equal(svc.getState().screen, "needs-restart");
});

test("permissions: off macOS everything reads as granted", () => {
  const svc = new PermissionService({ systemPreferences: fakePrefs(), platform: "linux" });
  assert.deepEqual(svc.missingForDictation(), []);
});

// --------------------------------------------------------------- ss2Import
// better-sqlite3 here is built for Electron, so the test uses a fake whose
// backup() copies the file, the same contract the real API meets.
class FakeDatabase {
  constructor(file, opts) {
    assert.equal(opts.readonly, true, "SS2's database is opened read-only");
    this.file = file;
  }
  async backup(dest) {
    fs.copyFileSync(this.file, dest);
  }
  close() {}
}

test("ss2Import: imports only when SS2 has data and SS3 has none", () => {
  const legacy = tmp();
  const target = tmp();
  assert.equal(shouldImport({ legacyDir: legacy, targetDir: target }).reason, "no-ss2-data");
  fs.writeFileSync(path.join(legacy, DB_FILE), "db");
  assert.equal(shouldImport({ legacyDir: legacy, targetDir: target }).import, true);
  assert.equal(shouldImport({ legacyDir: legacy, targetDir: legacy }).reason, "same-folder");
  assert.equal(shouldImport({ legacyDir: legacy, targetDir: target, alreadyImported: true }).reason, "already-imported");
  fs.writeFileSync(path.join(target, DB_FILE), "mine");
  assert.equal(shouldImport({ legacyDir: legacy, targetDir: target }).reason, "target-has-data");
});

test("ss2Import: copies history and settings, never changes SS2 and never overwrites SS3", async () => {
  const legacy = tmp();
  const target = path.join(tmp(), "ScottySpeaks");
  fs.writeFileSync(path.join(legacy, DB_FILE), "history");
  fs.mkdirSync(path.join(legacy, "Local Storage", "leveldb"), { recursive: true });
  fs.writeFileSync(path.join(legacy, "Local Storage", "leveldb", "000003.log"), "prefs");
  fs.writeFileSync(path.join(legacy, "pedal-config.json"), "{\"left\":\"tap\"}");
  fs.mkdirSync(path.join(legacy, "logs"));
  fs.writeFileSync(path.join(legacy, "logs", "ss2.log"), "not copied");
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, "pedal-config.json"), "{\"left\":\"mine\"}");

  const result = await importFromSS2({ legacyDir: legacy, targetDir: target, Database: FakeDatabase });
  assert.deepEqual(result.failed, []);
  assert.ok(result.copied.includes(DB_FILE));
  assert.ok(result.copied.includes("Local Storage"));
  assert.equal(fs.readFileSync(path.join(target, DB_FILE), "utf8"), "history");
  assert.equal(fs.readFileSync(path.join(target, "pedal-config.json"), "utf8"), "{\"left\":\"mine\"}");
  assert.equal(fs.existsSync(path.join(target, "logs")), false, "logs are not copied");
  assert.equal(fs.existsSync(path.join(target, `${DB_FILE}.importing`)), false);
  assert.equal(fs.readFileSync(path.join(legacy, DB_FILE), "utf8"), "history", "SS2 untouched");
});

test("ss2Import: a failed database backup leaves no half-written history and the rest still copies", async () => {
  const legacy = tmp();
  const target = tmp();
  fs.writeFileSync(path.join(legacy, DB_FILE), "history");
  fs.writeFileSync(path.join(legacy, ".env"), "LOCAL_TRANSCRIPTION_PROVIDER=nvidia");
  class Broken extends FakeDatabase {
    async backup(dest) {
      fs.writeFileSync(dest, "partial");
      throw new Error("disk full");
    }
  }
  const result = await importFromSS2({ legacyDir: legacy, targetDir: target, Database: Broken });
  assert.deepEqual(result.failed.map((f) => f.item), [DB_FILE]);
  assert.equal(fs.existsSync(path.join(target, DB_FILE)), false);
  assert.equal(fs.existsSync(path.join(target, `${DB_FILE}.importing`)), false);
  assert.ok(result.copied.includes(".env"));
});

test("ss2Import: an empty SS3 database (left after a failed import) is retried and replaced", async () => {
  const legacy = tmp();
  const target = tmp();
  fs.writeFileSync(path.join(legacy, DB_FILE), "history");
  fs.writeFileSync(path.join(target, DB_FILE), "empty");
  fs.writeFileSync(path.join(target, `${DB_FILE}-wal`), "stale");
  assert.equal(shouldImport({ legacyDir: legacy, targetDir: target, targetHistoryEmpty: () => false }).import, false);
  assert.equal(
    shouldImport({ legacyDir: legacy, targetDir: target, targetHistoryEmpty: () => { throw new Error("locked"); } }).import,
    false,
    "an unreadable target counts as having history"
  );
  const retry = shouldImport({ legacyDir: legacy, targetDir: target, targetHistoryEmpty: () => true });
  assert.deepEqual(retry, { import: true, reason: "retry-empty-target" });
  const result = await importFromSS2({ legacyDir: legacy, targetDir: target, Database: FakeDatabase });
  assert.ok(result.copied.includes(DB_FILE));
  assert.equal(fs.readFileSync(path.join(target, DB_FILE), "utf8"), "history");
  assert.equal(fs.existsSync(path.join(target, `${DB_FILE}-wal`)), false);
});

// ---------------------------------------------------------------- macCheck
const mac = (over = {}) =>
  assessMac({ platform: "darwin", arch: "arm64", darwinRelease: "25.6.0", totalMemBytes: 32 * GB, freeDiskBytes: 200 * GB, ...over });

test("macCheck: Darwin versions map to macOS, including the jump to 26", () => {
  assert.equal(macOSMajorFromDarwin("23.1.0"), 14);
  assert.equal(macOSMajorFromDarwin("24.0.0"), 15);
  assert.equal(macOSMajorFromDarwin("25.6.0"), 26);
  assert.equal(macOSMajorFromDarwin("garbage"), null);
});

test("macCheck: Apple Silicon on macOS 14+ with room is supported, with polish on 16 GB+", () => {
  const ok = mac();
  assert.equal(ok.supported, true);
  assert.deepEqual(ok.problems, []);
  assert.equal(ok.polish, "on");
  assert.equal(mac({ totalMemBytes: 15.8 * GB }).polish, "on", "16 GB Macs report a little under 16");
});

test("macCheck: Intel and old macOS are told up front", () => {
  assert.deepEqual(mac({ arch: "x64" }).problems, ["intel"]);
  assert.deepEqual(mac({ darwinRelease: "22.6.0" }).problems, ["old-macos"]);
  assert.equal(mac({ arch: "x64" }).supported, false);
});

test("macCheck: 8 GB turns polish off; low disk blocks setup or just polish", () => {
  assert.equal(mac({ totalMemBytes: 8 * GB }).polish, "off-memory");
  assert.equal(mac({ freeDiskBytes: 4 * GB }).polish, "off-disk");
  assert.equal(mac({ freeDiskBytes: 4 * GB }).supported, true);
  const tight = mac({ freeDiskBytes: 1 * GB });
  assert.deepEqual(tight.problems, ["low-disk"]);
  assert.equal(tight.freeDiskGB, 1);
  assert.equal(mac({ freeDiskBytes: NaN }).supported, true, "unknown disk doesn't block");
});

// ------------------------------------------------------- speechModelSetup
test("speechModelSetup: time estimate needs a rate and never goes negative", () => {
  assert.equal(estimateSecondsLeft([{ at: 0, bytes: 0 }], 100), null);
  assert.equal(estimateSecondsLeft([{ at: 0, bytes: 0 }, { at: 1000, bytes: 10 }], 100), 9);
  assert.equal(estimateSecondsLeft([{ at: 0, bytes: 5 }, { at: 1000, bytes: 5 }], 100), null);
  assert.equal(estimateSecondsLeft([{ at: 0, bytes: 0 }, { at: 1000, bytes: 200 }], 100), 0);
});

test("speechModelSetup: downloads CoreML, reports real progress, then prepares and is ready", async () => {
  const modelDir = tmp();
  let downloaded = false;
  let provisioned = 0;
  let finishPrep;
  const server = {
    coremlServer: { ready: false, getModelDir: () => modelDir },
    isCoreml: () => true,
    isModelDownloaded: () => downloaded,
    provisionCoreml() {
      provisioned++;
      this._coremlProvisioning = new Promise((r) => (finishPrep = r)).then(() => {
        this.coremlServer.ready = true;
      });
    },
  };
  let release;
  const gate = new Promise((r) => (release = r));
  const setup = new SpeechModelSetup({
    parakeetManager: {
      serverManager: server,
      downloadParakeetModel: async () => {
        await gate;
        downloaded = true;
      },
      getModelPath: () => modelDir,
    },
  });
  assert.equal(setup.status().state, "idle");
  setup.start();
  fs.writeFileSync(path.join(modelDir, "Encoder.bin"), Buffer.alloc(47 * 1024 * 1024));
  const mid = setup.status();
  assert.equal(mid.state, "downloading");
  assert.equal(mid.percent, 10);
  release();
  await new Promise((r) => setImmediate(r));
  assert.equal(provisioned, 1, "the Neural Engine compile starts right after the download");
  assert.equal(setup.status().state, "preparing");
  finishPrep();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(setup.status(), { state: "ready", percent: 100 });
  assert.equal(setup.done, true);
});

test("speechModelSetup: a failed Neural Engine preparation is an error that can be retried", async () => {
  const server = {
    coremlServer: { ready: false, getModelDir: () => tmp() },
    isCoreml: () => true,
    isModelDownloaded: () => true,
    provisionCoreml() {
      this._coremlLastError = "compile failed";
      this._coremlProvisioning = Promise.resolve();
    },
  };
  let attempts = 0;
  const setup = new SpeechModelSetup({
    parakeetManager: { serverManager: server, downloadParakeetModel: async () => attempts++ },
  });
  setup.start();
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(setup.status(), { state: "error", error: "compile failed", percent: 0 });
  setup.start();
  await new Promise((r) => setImmediate(r));
  assert.equal(attempts, 2, "Try again starts over");
});

test("speechModelSetup: a failed download says so and can be retried", async () => {
  let attempts = 0;
  const setup = new SpeechModelSetup({
    parakeetManager: {
      serverManager: { isCoreml: () => true, isModelDownloaded: () => false, coremlServer: { ready: false, getModelDir: () => tmp() } },
      downloadParakeetModel: async () => {
        attempts++;
        throw new Error("offline");
      },
    },
  });
  setup.start();
  await new Promise((r) => setImmediate(r));
  assert.equal(setup.status().state, "error");
  setup.start();
  await new Promise((r) => setImmediate(r));
  assert.equal(attempts, 2);
});
