// SS3 M1: the seven bugs the reviews found (docs/ss3/SS3-plan.md). Bugs 5
// and 6 (updater identity check, HTML release notes) are in updater.test.cjs.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const Module = require("node:module");
const EventEmitter = require("node:events");
const esbuild = require("esbuild");

const root = path.join(__dirname, "..");

function bundleTs(entry, extra = {}) {
  const out = esbuild.buildSync({
    entryPoints: [path.join(root, entry)],
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    ...extra,
  });
  const mod = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(mod, mod.exports, require);
  return mod.exports;
}

// Bug 1: onboarding wrote reasoningProvider "local"; the Settings picker only
// knows family ids, fell back to Cloud and turned polish off.
test("bug 1: turning polish on sets the model's family as the provider", () => {
  const { enableLocalPolish, localFamilyFor } = bundleTs("src/stores/polishSetup.ts");
  const calls = {};
  const store = {
    setUseReasoningModel: (v) => (calls.use = v),
    setReasoningModel: (v) => (calls.model = v),
    setReasoningProvider: (v) => (calls.provider = v),
  };
  enableLocalPolish(store, "qwen3-4b-instruct-2507-q4_k_m");
  assert.deepEqual(calls, { use: true, model: "qwen3-4b-instruct-2507-q4_k_m", provider: "qwen" });
  enableLocalPolish(store, "granite-4.0-micro-q4_k_m");
  assert.equal(calls.provider, "granite");
  assert.equal(localFamilyFor("not-a-model"), null);

  // No renderer code writes the broken value any more.
  for (const file of ["src/components/OnboardingFlow.tsx", "src/hooks/useBackgroundPolish.ts"]) {
    const p = path.join(root, file);
    if (fs.existsSync(p)) assert.doesNotMatch(fs.readFileSync(p, "utf8"), /setReasoningProvider\("local"\)/);
  }
});

// Bug 3: the main process defaulted to GLOBE, the renderer to Control+Space
// (macOS's input-source switch).
test("bug 3: main process and renderer share one default hotkey: Globe/fn on macOS", () => {
  const defaults = require("../src/config/hotkeyDefaults.json");
  assert.equal(defaults.darwin, "GLOBE");
  const hotkeys = fs.readFileSync(path.join(root, "src/utils/hotkeys.ts"), "utf8");
  assert.match(hotkeys, /hotkeyDefaults\.darwin/);
  assert.doesNotMatch(hotkeys, /"Control\+Space"/);
  const manager = fs.readFileSync(path.join(root, "src/helpers/hotkeyManager.js"), "utf8");
  assert.match(manager, /require\("\.\.\/config\/hotkeyDefaults\.json"\)/);
  assert.doesNotMatch(manager, /process\.platform === "darwin" \? "GLOBE"/);
});

function loadWithStubs(file, stubs) {
  const original = Module._load;
  Module._load = function (request, parent, isMain) {
    if (Object.prototype.hasOwnProperty.call(stubs, request)) return stubs[request];
    return original.call(this, request, parent, isMain);
  };
  try {
    delete require.cache[require.resolve(file)];
    return require(file);
  } finally {
    Module._load = original;
  }
}

const quietLogger = { debug() {}, info() {}, warn() {}, error() {}, log() {} };

// Bug 2: without Accessibility the Globe listener exits, and nothing ever
// restarted it, so fn stayed dead after the grant until relaunch.
test("bug 2: the Globe listener restarts when Accessibility is granted", () => {
  const spawned = [];
  const fakeSpawn = () => {
    const child = new EventEmitter();
    child.pid = 1000 + spawned.length;
    child.stdout = new EventEmitter();
    child.stdout.setEncoding = () => {};
    child.stderr = new EventEmitter();
    child.stderr.setEncoding = () => {};
    child.stdin = { write() {}, destroyed: false };
    child.kill = () => child.emit("close", null, "SIGTERM");
    spawned.push(child);
    return child;
  };
  const GlobeKeyManager = loadWithStubs(path.join(root, "src/helpers/globeKeyManager.js"), {
    child_process: { spawn: fakeSpawn },
    "./debugLogger": quietLogger,
  });
  const manager = new GlobeKeyManager();
  manager.isSupported = true;
  manager.resolveListenerBinary = () => process.execPath; // any executable file
  manager._checkArchMismatch = () => null;
  const errors = [];
  manager.on("error", (e) => errors.push(e.message));

  manager.start();
  assert.equal(spawned.length, 1);
  // No Accessibility: the tap fails, the listener reports it and exits.
  spawned[0].stderr.emit("data", "Failed to create event tap");
  spawned[0].emit("close", 1, null);
  assert.equal(errors.length, 1);
  assert.equal(manager.process, null);

  // Grant arrives: one fresh listener.
  assert.equal(manager.restartAfterPermissionGrant(), true);
  assert.equal(spawned.length, 2);
  assert.equal(manager.hasReportedError, false);
  // A healthy listener isn't restarted again.
  assert.equal(manager.restartAfterPermissionGrant(), false);
  assert.equal(spawned.length, 2);
  manager.stop();
});

test("bug 2: the permission service wiring restarts the listener on grant", () => {
  const PermissionService = require("../src/helpers/permissionService");
  let trusted = false;
  const service = new PermissionService({
    platform: "darwin",
    systemPreferences: {
      isTrustedAccessibilityClient: () => trusted,
      getMediaAccessStatus: () => "granted",
      askForMediaAccess: async () => true,
    },
  });
  let restarts = 0;
  const { registerPermissionHandlers } = loadWithStubs(path.join(root, "src/helpers/permissionHandlers.js"), {
    electron: { app: new EventEmitter() },
    "./debugLogger": quietLogger,
  });
  const ipcMain = { handle() {} };
  let invalidated = 0;
  registerPermissionHandlers({
    ipcMain,
    service,
    windowManager: {},
    clipboardManager: { invalidateAccessibilityCache: () => invalidated++ },
    getGlobeKeyManager: () => ({ restartAfterPermissionGrant: () => ++restarts }),
    getTrayManager: () => null,
    isOnboarded: () => true,
    debugLogger: quietLogger,
  });
  service.refresh();
  assert.equal(restarts, 0);
  trusted = true;
  service.refresh();
  assert.equal(restarts, 1);
  assert.equal(invalidated, 1);
  service.refresh();
  assert.equal(restarts, 1, "only on the transition to granted");
});

// Bug 4: with only the CoreML model installed, status read the ONNX encoder
// and said "not downloaded", inviting a 680 MB ONNX download.
test("bug 4: model status and download follow CoreML when it is the engine", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "coreml-"));
  fs.writeFileSync(path.join(dir, "Encoder.mlmodelc"), Buffer.alloc(2048));
  class FakeServerManager {
    constructor() {
      this.coremlServer = { isModelDownloaded: () => true, getModelDir: () => dir };
      this.onnxDownloadAttempted = false;
    }
    isCoreml() {
      return true;
    }
    isModelDownloaded() {
      return true;
    }
    isOnnxModelDownloaded() {
      return false;
    }
  }
  const ParakeetManager = loadWithStubs(path.join(root, "src/helpers/parakeet.js"), {
    "./debugLogger": quietLogger,
    "./parakeetServer": FakeServerManager,
    "./modelDirUtils": { getModelsDirForService: () => path.join(dir, "onnx") },
    "./downloadUtils": {
      downloadFile: async () => {
        throw new Error("must not download ONNX");
      },
      createDownloadSignal: () => ({ signal: null, abort() {} }),
      cleanupStaleDownloads: async () => {},
      checkDiskSpace: async () => ({ ok: true }),
    },
  });
  const manager = new ParakeetManager();
  const status = await manager.checkModelStatus("parakeet-tdt-0.6b-v3");
  assert.equal(status.downloaded, true);
  assert.equal(status.engine, "coreml");
  assert.equal(status.size_bytes, 2048);

  // Not downloaded yet: the download provisions CoreML, never the ONNX archive.
  let downloaded = false;
  manager.serverManager.isModelDownloaded = () => downloaded;
  manager.serverManager.coremlServer.isModelDownloaded = () => downloaded;
  manager.serverManager.provisionCoreml = () => {
    manager.serverManager._coremlProvisioning = Promise.resolve().then(() => (downloaded = true));
  };
  const result = await manager.downloadParakeetModel("parakeet-tdt-0.6b-v3");
  assert.equal(result.engine, "coreml");
  assert.equal(result.downloaded, true);
});

// Bug 7: Scott's sign-off and email were seeded into every install.
test("bug 7: no personal details are seeded or shown as examples", () => {
  const files = [
    "src/helpers/database.js",
    "src/components/SnippetsView.tsx",
    "src/config/promptData.json",
    ...fs.readdirSync(path.join(root, "src/locales"))
      .filter((d) => fs.existsSync(path.join(root, "src/locales", d, "prompts.json")))
      .map((d) => `src/locales/${d}/prompts.json`),
  ];
  for (const file of files) {
    const text = fs.readFileSync(path.join(root, file), "utf8");
    assert.doesNotMatch(text, /Best,\\nScott/, file);
    assert.doesNotMatch(text, /tenenbaum@|scott\.f@|scott dot f/i, file);
  }
});
