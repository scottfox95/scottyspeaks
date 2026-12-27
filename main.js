const {
  app,
  globalShortcut,
  BrowserWindow,
  dialog,
  ipcMain,
  net,
  session,
  systemPreferences,
  protocol,
} = require("electron");
const path = require("path");
protocol.registerSchemesAsPrivileged([{ scheme: "ss2-audio", privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } }]);
require("dotenv").config({ path: path.join(__dirname, ".env") });

// SS3 keeps its own data folder so it can run beside SS2 (which uses
// "scotty-speaks") and import SS2's data once instead of sharing it. Must run
// before anything reads userData, including the single-instance lock.
// An explicit --user-data-dir (tests, smoke runs, screenshots) wins, and
// such a run never imports SS2 data.
const releaseIdentity = require("./src/config/releaseIdentity.json");
const customUserDataDir = app.commandLine.hasSwitch("user-data-dir");
if (!customUserDataDir) {
  app.setPath("userData", path.join(app.getPath("appData"), releaseIdentity.userDataDir));
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.exit(0);
}

const isLiveWindow = (window) => window && !window.isDestroyed();

// Ensure macOS menus use the proper casing for the app name
if (process.platform === "darwin" && app.getName() !== "ScottySpeaks") {
  app.setName("ScottySpeaks");
}

// Add global error handling for uncaught exceptions
// Both also land in logs/ss2.log (warnings and errors are always written there).
const logProcessFault = (label, error) => {
  try {
    require("./src/helpers/debugLogger").error(label, {
      error: error?.message || String(error),
      stack: typeof error?.stack === "string" ? error.stack.slice(0, 2000) : undefined,
    });
  } catch {}
};
process.on("uncaughtException", (error) => {
  console.error("Uncaught Exception:", error);
  if (error.code === "EPIPE") {
    return;
  }
  console.error("Error stack:", error.stack);
  logProcessFault("Uncaught exception", error);
});

process.on("unhandledRejection", (reason, promise) => {
  console.error("Unhandled Rejection at:", promise, "reason:", reason);
  logProcessFault("Unhandled rejection", reason);
});

// Import helper module classes (but don't instantiate yet - wait for app.whenReady())
const EnvironmentManager = require("./src/helpers/environment");
const WindowManager = require("./src/helpers/windowManager");
const DatabaseManager = require("./src/helpers/database");
const ClipboardManager = require("./src/helpers/clipboard");
const WhisperManager = require("./src/helpers/whisper");
const ParakeetManager = require("./src/helpers/parakeet");
const TrayManager = require("./src/helpers/tray");
const IPCHandlers = require("./src/helpers/ipcHandlers");
const UpdateManager = require("./src/updater");
const GlobeKeyManager = require("./src/helpers/globeKeyManager");
const PermissionService = require("./src/helpers/permissionService");
const AppMode = require("./src/helpers/appMode");
const PedalManager = require("./src/helpers/pedalManager");
const DevServerManager = require("./src/helpers/devServerManager");
const TextEditMonitor = require("./src/helpers/textEditMonitor");
const { i18nMain, changeLanguage } = require("./src/helpers/i18nMain");

// Manager instances - initialized after app.whenReady()
let debugLogger = null;
let environmentManager = null;
let windowManager = null;
let hotkeyManager = null;
let databaseManager = null;
let clipboardManager = null;
let whisperManager = null;
let parakeetManager = null;
let trayManager = null;
let updateManager = null;
// True while a call or screen recording is running (set once handlers exist).
let recordingActive = () => false;
let globeKeyManager = null;
let permissionService = null;
let appMode = null;
let permissionHandlers = null;
let textEditMonitor = null;
let pedalManager = null;
let pasteLastManager = null;
let ipcHandlers = null;
let globeKeyAlertShown = false;

// Set up PATH for production builds to find system tools (whisper.cpp, ffmpeg)
function setupProductionPath() {
  if (process.env.NODE_ENV !== "development") {
    const commonPaths = [
      "/usr/local/bin",
      "/opt/homebrew/bin",
      "/usr/bin",
      "/bin",
      "/usr/sbin",
      "/sbin",
    ];

    const currentPath = process.env.PATH || "";
    const pathsToAdd = commonPaths.filter((p) => !currentPath.includes(p));

    if (pathsToAdd.length > 0) {
      process.env.PATH = `${currentPath}:${pathsToAdd.join(":")}`;
    }
  }
}

// Phase 1: Initialize managers + IPC handlers before window content loads
function initializeCoreManagers() {
  setupProductionPath();

  debugLogger = require("./src/helpers/debugLogger");
  debugLogger.ensureFileLogging();

  environmentManager = new EnvironmentManager();
  const uiLanguage = environmentManager.getUiLanguage();
  process.env.UI_LANGUAGE = uiLanguage;
  changeLanguage(uiLanguage);
  debugLogger.refreshLogLevel();

  windowManager = new WindowManager();
  hotkeyManager = windowManager.hotkeyManager;
  databaseManager = new DatabaseManager();
  clipboardManager = new ClipboardManager();
  permissionService = new PermissionService({
    systemPreferences,
    shell: require("electron").shell,
    statePath: require("path").join(app.getPath("userData"), "permissions-asked.json"),
  });
  permissionHandlers = require("./src/helpers/permissionHandlers").registerPermissionHandlers({
    ipcMain,
    service: permissionService,
    windowManager,
    clipboardManager,
    getGlobeKeyManager: () => globeKeyManager,
    getTrayManager: () => trayManager,
    isOnboarded: () => appMode.isOnboarded(),
  });
  require("./src/helpers/appModeHandlers").registerAppModeHandlers({
    ipcMain,
    appMode,
    windowManager,
    onOnboardingComplete: () => permissionHandlers?.updateTray(),
  });
  const recordingTargets = new (require("./src/helpers/recordingTarget").RecordingTargetManager)({
    binary: process.platform === "darwin" ? clipboardManager._resolveNativeBinary(
      "macos-recording-target", "darwin", "recordingTargetChecked", "recordingTargetPath"
    ) : null,
  });
  clipboardManager.recordingTargets = recordingTargets;
  const { PasteOutcomeLog } = require("./src/helpers/pasteOutcomes");
  clipboardManager.pasteOutcomes = new PasteOutcomeLog(
    require("path").join(app.getPath("userData"), "paste-outcomes.jsonl")
  );
  ipcMain.handle("paste-outcomes:list", () => clipboardManager.pasteOutcomes.list(50));
  require("./src/helpers/recordingTargetHandlers").registerRecordingTargetHandlers({
    ipcMain, app, windowManager, manager: recordingTargets,
  });
  whisperManager = new WhisperManager();
  parakeetManager = new ParakeetManager();
  updateManager = new UpdateManager();
  textEditMonitor = new TextEditMonitor();
  require("./src/helpers/onboardingHandlers").registerOnboardingHandlers({
    ipcMain,
    windowManager,
    parakeetManager,
    permissionService,
    appMode,
    updateManager,
    getHotkey: () => hotkeyManager?.getCurrentHotkey?.(),
    i18n: i18nMain,
  });
  windowManager.textEditMonitor = textEditMonitor;

  const speechHandlers = require("./src/helpers/speechHandlers");
  const localSpeech = speechHandlers.createLocalSpeech(app);
  speechHandlers.registerSpeechHandlers({ app, ipcMain, windowManager, manager: localSpeech });

  const recordingAlerts = require("./src/helpers/recordingAlertHandlers").registerRecordingAlertHandlers({
    ipcMain,
    Notification: require("electron").Notification,
    windowManager,
    getTrayManager: () => trayManager,
  });
  const audioEvidence = new (require("./src/helpers/audioEvidence").AudioEvidence)();
  protocol.handle("ss2-audio", (request) => audioEvidence.handle(request));
  const { meetings, captures } = require("./src/helpers/transcriptionHandlers")
    .registerTranscriptionHandlers({
      net,
      app,
      ipcMain,
      dialog,
      shell: require("electron").shell,
      safeStorage: require("electron").safeStorage,
      systemPreferences,
      whisperManager,
      parakeetManager,
      databaseManager,
      windowManager,
      audioEvidence,
      localSpeech,
      callDiarizer: new (require("./src/helpers/callDiarizer").CallDiarizer)(),
      recordingAlerts,
    });
  const screen = require("./src/helpers/screenRecordingHandlers").registerScreenRecordingHandlers({
    app,
    ipcMain,
    shell: require("electron").shell,
    systemPreferences,
    powerSaveBlocker: require("electron").powerSaveBlocker,
    windowManager,
    recordingAlerts,
    BrowserWindow,
    screen: require("electron").screen,
  });
  const callSync = require("./src/helpers/callSync/callSyncHandlers").registerCallSyncHandlers({
    app,
    ipcMain,
    dialog,
    safeStorage: require("electron").safeStorage,
    powerMonitor: require("electron").powerMonitor,
    Notification: require("electron").Notification,
    windowManager,
    audioEvidence,
    meetings,
    i18n: i18nMain,
    isAdvanced: () => appMode.isAdvanced(),
    openControlPanel: () => void trayManager?.showControlPanelFromTray?.(),
  });
  appMode.on("change", () => void callSync.tick());
  recordingActive = () => !!meetings.recorder.status().id || screen.recorder.status().recording;
  const callAgents = require("./src/helpers/callAgentHandlers").registerCallAgentHandlers({
    app, ipcMain, windowManager, meetingStore: meetings.store, localSpeech,
    isAdvanced: () => appMode.isAdvanced(),
  });
  appMode.on("change", (state) => {
    if (state.advanced) callAgents.startBridge();
  });
  databaseManager.captureStore = captures.store;

  // IPC handlers must be registered before window content loads
  ipcHandlers = new IPCHandlers({
    environmentManager,
    databaseManager,
    clipboardManager,
    whisperManager,
    parakeetManager,
    windowManager,
    updateManager,
    textEditMonitor,
    getTrayManager: () => trayManager,
    getPedalManager: () => pedalManager,
  });
}

// Phase 2: Non-critical setup after windows are visible
function initializeDeferredManagers() {
  clipboardManager.preWarmAccessibility();
  trayManager = new TrayManager();
  globeKeyManager = new GlobeKeyManager();

  globeKeyManager.on("error", (error) => {
    if (globeKeyAlertShown) {
      return;
    }

    // "Failed to create event tap" without Accessibility permission is
    // expected, not an error worth a scary dialog — the permissions UX
    // (onboarding / paste toast) already guides the user there.
    const missingAccessibility =
      process.platform === "darwin" && !systemPreferences.isTrustedAccessibilityClient(false);
    if (missingAccessibility) {
      debugLogger?.debug("[Globe] listener unavailable until Accessibility is granted", {
        error: error?.message,
      });
      return;
    }

    globeKeyAlertShown = true;

    const detailLines = [
      error?.message || i18nMain.t("startup.globeHotkey.details.unknown"),
      i18nMain.t("startup.globeHotkey.details.fallback"),
    ];

    if (process.env.NODE_ENV === "development") {
      detailLines.push(i18nMain.t("startup.globeHotkey.details.devHint"));
    } else {
      detailLines.push(i18nMain.t("startup.globeHotkey.details.reinstallHint"));
    }

    dialog.showMessageBox({
      type: "warning",
      title: i18nMain.t("startup.globeHotkey.title"),
      message: i18nMain.t("startup.globeHotkey.message"),
      detail: detailLines.join("\n\n"),
    });
  });
}

// First launch of SS3 on a Mac with SS2: copy SS2's data once (ss2Import.js).
async function importSS2DataOnce() {
  if (customUserDataDir) return;
  const { shouldImport, importFromSS2, historyIsEmpty, DB_FILE } = require("./src/helpers/ss2Import");
  const Database = require("better-sqlite3");
  const targetDir = app.getPath("userData");
  const legacyDir = path.join(app.getPath("appData"), releaseIdentity.legacyUserDataDir);
  const decision = shouldImport({
    legacyDir,
    targetDir,
    alreadyImported: !!appMode.get().importedFromSS2At,
    targetHistoryEmpty: (dbPath) => historyIsEmpty(dbPath, Database),
  });
  if (!decision.import) return;
  try {
    const result = await importFromSS2({
      legacyDir,
      targetDir,
      Database,
      log: (msg, data) => console.log(`[SS2 import] ${msg}`, data),
    });
    // Done only once history is across; otherwise the next launch retries.
    if (result.copied.includes(DB_FILE)) appMode.markImportedFromSS2();
    if (result.failed.length) {
      require("./src/helpers/debugLogger").warn("SS2 data import was incomplete", {
        failed: result.failed,
      });
    }
  } catch (error) {
    logProcessFault("SS2 data import failed", error);
  }
}

// Launched from the DMG or Downloads: App Translocation would break updates
// and permission grants, so offer to move into /Applications first.
async function offerMoveToApplications() {
  // Test and smoke runs (explicit --user-data-dir) run from dist/ on purpose.
  if (process.platform !== "darwin" || !app.isPackaged || customUserDataDir) return;
  try {
    if (app.isInApplicationsFolder()) return;
    const { response } = await dialog.showMessageBox({
      type: "question",
      buttons: [i18nMain.t("ss3.moveToApplications.move"), i18nMain.t("ss3.moveToApplications.notNow")],
      defaultId: 0,
      cancelId: 1,
      message: i18nMain.t("ss3.moveToApplications.message"),
      detail: i18nMain.t("ss3.moveToApplications.detail"),
    });
    if (response === 0) app.moveToApplicationsFolder(); // relaunches from /Applications
  } catch (error) {
    logProcessFault("Move to Applications failed", error);
  }
}

// Main application startup
async function startApp() {
  // A crashed run can leave llama/whisper/sherpa servers holding their models
  // in RAM; stop the ones we recorded before anything starts new copies.
  try {
    const reaped = require("./src/helpers/ownedProcesses").reapStale();
    if (reaped.length) {
      require("./src/helpers/debugLogger").warn("Stopped servers left by a previous run", {
        servers: reaped.map((entry) => `${entry.name}:${entry.pid}`),
      });
    }
  } catch (error) {
    logProcessFault("Stale server cleanup failed", error);
  }

  appMode = new AppMode(path.join(app.getPath("userData"), "app-mode.json"));
  await importSS2DataOnce();
  await offerMoveToApplications();

  // No permission prompts at boot. The microphone is asked for on onboarding's
  // microphone screen or at the first recording (permissionService).

  // Phase 1: Core managers + IPC handlers before windows
  initializeCoreManagers();

  windowManager.setActivationModeCache(environmentManager.getActivationMode());
  windowManager.setFloatingIconAutoHide(environmentManager.getFloatingIconAutoHide());

  ipcMain.on("activation-mode-changed", (_event, mode) => {
    windowManager.setActivationModeCache(mode);
    environmentManager.saveActivationMode(mode);
  });

  ipcMain.on("floating-icon-auto-hide-changed", (_event, enabled) => {
    windowManager.setFloatingIconAutoHide(enabled);
    environmentManager.saveFloatingIconAutoHide(enabled);
    if (windowManager.mainWindow && !windowManager.mainWindow.isDestroyed()) {
      windowManager.mainWindow.webContents.send("floating-icon-auto-hide-changed", enabled);
    }
  });

  app.setActivationPolicy("regular");

  // In development, wait for Vite dev server to be ready
  if (process.env.NODE_ENV === "development") {
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  // Create windows FIRST so the user sees UI as soon as possible
  await windowManager.createMainWindow();
  await windowManager.createControlPanelWindow();

  // Phase 2: Initialize remaining managers after windows are visible
  initializeDeferredManagers();

  if (process.platform === "darwin") {
    const { PasteLastManager } = require("./src/helpers/pasteLast");
    pasteLastManager = new PasteLastManager({
      globalShortcut,
      recordingTargets: clipboardManager.recordingTargets,
      clipboardManager,
      getLastText: () => databaseManager.getTranscriptions(1)?.[0]?.text || "",
      getOwner: () => {
        const win = windowManager.mainWindow;
        return win && !win.isDestroyed() ? win.webContents.id : null;
      },
      notify: ({ reason, onClipboard }) => {
        const { Notification } = require("electron");
        if (!Notification.isSupported()) return;
        const body =
          reason === "nothing-to-paste"
            ? i18nMain.t("pasteLast.nothing")
            : onClipboard
              ? i18nMain.t("pasteLast.onClipboard")
              : i18nMain.t("pasteLast.failed");
        new Notification({ title: "ScottySpeaks", body, silent: true }).show();
      },
    });
    const registered = pasteLastManager.register();
    if (!registered.success)
      debugLogger.warn("Paste-last hotkey unavailable", { hotkey: registered.hotkey });
    ipcMain.handle("paste-last:get", () => ({
      hotkey: pasteLastManager.getHotkey(),
      registered: pasteLastManager.registered,
    }));
    // While Settings captures a new shortcut, the current one must not fire.
    ipcMain.handle("paste-last:suspend", (_event, suspended) => {
      pasteLastManager.register(suspended ? "" : pasteLastManager.getHotkey());
      return { success: true };
    });
    ipcMain.handle("paste-last:set", async (_event, hotkey) => {
      if (typeof hotkey !== "string" || hotkey.length > 60) return { success: false, error: "invalid" };
      const result = pasteLastManager.set(hotkey);
      if (result.success) await environmentManager.saveAllKeysToEnvFile().catch(() => {});
      return result;
    });
  }

  // Non-blocking server pre-warming
  const whisperSettings = {
    localTranscriptionProvider: process.env.LOCAL_TRANSCRIPTION_PROVIDER || "",
    whisperModel: process.env.LOCAL_WHISPER_MODEL,
    useCuda: false,
  };
  whisperManager.initializeAtStartup(whisperSettings).catch((err) => {
    debugLogger.debug("Whisper startup init error (non-fatal)", { error: err.message });
  });

  const parakeetSettings = {
    localTranscriptionProvider: process.env.LOCAL_TRANSCRIPTION_PROVIDER || "",
    parakeetModel: process.env.PARAKEET_MODEL,
  };
  parakeetManager.initializeAtStartup(parakeetSettings).catch((err) => {
    debugLogger.debug("Parakeet startup init error (non-fatal)", { error: err.message });
  });

  {
    // Pre-warm the local polish model so the first dictation doesn't pay the
    // model-load cost. Explicit env config wins; otherwise warm the default
    // polish model if its file is on disk.
    const modelManager = require("./src/helpers/modelManagerBridge").default;
    const CLOUD_REASONING_PROVIDERS = [
      "openai",
      "anthropic",
      "gemini",
      "groq",
      "custom",
      "openwhispr",
    ];
    const usingCloudReasoning = CLOUD_REASONING_PROVIDERS.includes(
      process.env.REASONING_PROVIDER || ""
    );
    let prewarmModel = null;
    if (!usingCloudReasoning && process.env.LOCAL_REASONING_MODEL) {
      prewarmModel = process.env.LOCAL_REASONING_MODEL;
    } else if (!usingCloudReasoning) {
      const path = require("path");
      const fs = require("fs");
      const os = require("os");
      const defaultModelFile = path.join(
        os.homedir(),
        ".cache",
        "scottyspeaks",
        "models",
        "Qwen3-4B-Instruct-2507-Q4_K_M.gguf"
      );
      if (fs.existsSync(defaultModelFile)) {
        prewarmModel = "qwen3-4b-instruct-2507-q4_k_m";
      }
    }
    if (prewarmModel) {
      // Delay so the 2.5GB model load doesn't compete with first paint;
      // dictations before the prewarm finishes just wait on the same start.
      setTimeout(() => {
        modelManager.prewarmServer(prewarmModel).catch((err) => {
          debugLogger.debug("llama-server pre-warm error (non-fatal)", { error: err.message });
        });
      }, 8000);
    }
  }

  // Stream Deck Pedal — works alongside the keyboard hotkey
  pedalManager = new PedalManager();
  pedalManager.init(app.getPath("userData"));

  let pedalHoldRecording = false;
  let pedalCommandRecording = false;

  const broadcastPedalStatus = () => {
    const status = pedalManager.getStatus();
    for (const win of [windowManager.mainWindow, windowManager.controlPanelWindow]) {
      if (isLiveWindow(win)) {
        win.webContents.send("pedal-status-changed", status);
      }
    }
  };
  pedalManager.on("connected", broadcastPedalStatus);
  pedalManager.on("disconnected", broadcastPedalStatus);

  pedalManager.on("pedal-action", ({ action, phase }) => {
    if (!isLiveWindow(windowManager.mainWindow)) return;
    if (phase === "down" && textEditMonitor) textEditMonitor.captureTargetPid();

    if (action === "toggle") {
      if (phase !== "down") return;
      windowManager.showDictationPanel();
      windowManager.mainWindow.webContents.send("toggle-dictation");
    } else if (action === "hold") {
      if (phase === "down") {
        pedalHoldRecording = true;
        windowManager.showDictationPanel();
        windowManager.sendStartDictation();
      } else if (pedalHoldRecording) {
        pedalHoldRecording = false;
        windowManager.sendStopDictation();
      }
    } else if (action === "command") {
      if (phase === "down") {
        pedalCommandRecording = true;
        windowManager.showDictationPanel();
        windowManager.mainWindow.webContents.send("start-command-dictation");
      } else if (pedalCommandRecording) {
        pedalCommandRecording = false;
        windowManager.sendStopDictation();
      }
    }
  });

  trayManager.setWindows(windowManager.mainWindow, windowManager.controlPanelWindow);
  trayManager.setWindowManager(windowManager);
  trayManager.setCreateControlPanelCallback(() => windowManager.createControlPanelWindow());
  await trayManager.createTray();
  permissionHandlers.updateTray();

  updateManager.setWindows(windowManager.mainWindow, windowManager.controlPanelWindow);
  updateManager.isRecording = () => recordingActive();
  // Menu-bar "Update ready: restart to update" (and visible failures).
  updateManager.onStateChange = (state) =>
    trayManager.setUpdateState(state, () => {
      updateManager.installUpdate().catch(() => {});
    });
  updateManager.checkForUpdatesOnStartup();

  // macOS Globe/Fn key handling
  const { isGlobeLikeHotkey } = require("./src/helpers/hotkeyManager");
  let globeKeyDownTime = 0;
  let globeKeyIsRecording = false;
  let globeLastStopTime = 0;
  let globeLastTapTime = 0; // For double-tap detection
  let globeHandsFree = false; // Hands-free mode active
  const MIN_HOLD_DURATION_MS = 150;
  const POST_STOP_COOLDOWN_MS = 300;
  const DOUBLE_TAP_THRESHOLD_MS = 400;

  const setHandsFree = (active) => {
    globeHandsFree = active;
    if (isLiveWindow(windowManager.mainWindow)) {
      windowManager.mainWindow.webContents.send("hands-free-changed", active);
    }
  };

  globeKeyManager.on("globe-down", async () => {
    const currentHotkey = hotkeyManager.getCurrentHotkey && hotkeyManager.getCurrentHotkey();
    const mainWindowLive = isLiveWindow(windowManager.mainWindow);
    debugLogger?.debug("[Globe] globe-down received", {
      currentHotkey,
      mainWindowLive,
      activationMode: mainWindowLive ? windowManager.getActivationMode() : "n/a",
      handsFree: globeHandsFree,
    });

    // Forward to control panel for hotkey capture
    if (isLiveWindow(windowManager.controlPanelWindow)) {
      windowManager.controlPanelWindow.webContents.send("globe-key-pressed");
    }

    // Handle dictation if Globe/Fn is the current hotkey
    if (isGlobeLikeHotkey(currentHotkey)) {
      if (mainWindowLive) {
        if (textEditMonitor) textEditMonitor.captureTargetPid();
        const activationMode = windowManager.getActivationMode();
        if (activationMode === "push") {
          const now = Date.now();

          // If hands-free is active, this tap stops it
          if (globeHandsFree) {
            debugLogger?.debug("[Globe] Stopping hands-free dictation");
            setHandsFree(false);
            windowManager.mainWindow.webContents.send("toggle-dictation");
            globeLastStopTime = now;
            globeLastTapTime = 0;
            return;
          }

          if (now - globeLastStopTime < POST_STOP_COOLDOWN_MS) {
            debugLogger?.debug("[Globe] Ignored — cooldown active");
            return;
          }

          // Double-tap detection: if two taps within threshold, enter hands-free
          if (now - globeLastTapTime < DOUBLE_TAP_THRESHOLD_MS) {
            debugLogger?.debug("[Globe] Double-tap detected — entering hands-free mode");
            globeLastTapTime = 0;
            setHandsFree(true);
            windowManager.showDictationPanel();
            windowManager.mainWindow.webContents.send("toggle-dictation");
            return;
          }

          globeLastTapTime = now;
          windowManager.showDictationPanel();
          const pressTime = now;
          globeKeyDownTime = pressTime;
          globeKeyIsRecording = false;
          setTimeout(async () => {
            if (globeKeyDownTime === pressTime && !globeKeyIsRecording) {
              globeKeyIsRecording = true;
              debugLogger?.debug("[Globe] Starting dictation (push hold)");
              windowManager.sendStartDictation();
            }
          }, MIN_HOLD_DURATION_MS);
        } else {
          windowManager.showDictationPanel();
          windowManager.mainWindow.webContents.send("toggle-dictation");
        }
      } else {
        debugLogger?.debug("[Globe] Ignored — mainWindow not live");
      }
    } else {
      debugLogger?.debug("[Globe] Ignored — hotkey is not GLOBE", { currentHotkey });
    }
  });

  globeKeyManager.on("globe-up", async () => {
    debugLogger?.debug("[Globe] globe-up received", { wasRecording: globeKeyIsRecording, handsFree: globeHandsFree });

    // Forward to control panel for hotkey capture (Fn key released)
    if (isLiveWindow(windowManager.controlPanelWindow)) {
      windowManager.controlPanelWindow.webContents.send("globe-key-released");
    }

    if (hotkeyManager.getCurrentHotkey && isGlobeLikeHotkey(hotkeyManager.getCurrentHotkey())) {
      const activationMode = windowManager.getActivationMode();
      if (activationMode === "push") {
        // In hands-free mode, ignore key release (recording continues)
        if (globeHandsFree) {
          globeKeyDownTime = 0;
          return;
        }
        globeKeyDownTime = 0;
        globeLastStopTime = Date.now();
        if (globeKeyIsRecording) {
          globeKeyIsRecording = false;
          debugLogger?.debug("[Globe] Stopping dictation (push release)");
          windowManager.sendStopDictation();
        }
      }
    }

    // Fn release also stops compound push-to-talk for Fn+F-key hotkeys
    windowManager.handleMacPushModifierUp("fn");
  });

  globeKeyManager.on("modifier-up", (modifier) => {
    if (windowManager?.handleMacPushModifierUp) {
      windowManager.handleMacPushModifierUp(modifier);
    }
  });

  // Right-side single modifier handling (e.g., RightOption as hotkey)
  let rightModDownTime = 0;
  let rightModIsRecording = false;
  let rightModLastStopTime = 0;
  let rightModLastTapTime = 0;
  let rightModHandsFree = false;

  const setRightModHandsFree = (active) => {
    rightModHandsFree = active;
    if (isLiveWindow(windowManager.mainWindow)) {
      windowManager.mainWindow.webContents.send("hands-free-changed", active);
    }
  };

  globeKeyManager.on("right-modifier-down", async (modifier) => {
    const currentHotkey = hotkeyManager.getCurrentHotkey && hotkeyManager.getCurrentHotkey();
    if (currentHotkey !== modifier) return;
    if (!isLiveWindow(windowManager.mainWindow)) return;

    const activationMode = windowManager.getActivationMode();
    if (textEditMonitor) textEditMonitor.captureTargetPid();
    if (activationMode === "push") {
      const now = Date.now();

      // If hands-free is active, this tap stops it
      if (rightModHandsFree) {
        setRightModHandsFree(false);
        windowManager.mainWindow.webContents.send("toggle-dictation");
        rightModLastStopTime = now;
        rightModLastTapTime = 0;
        return;
      }

      if (now - rightModLastStopTime < POST_STOP_COOLDOWN_MS) return;

      // Double-tap detection
      if (now - rightModLastTapTime < DOUBLE_TAP_THRESHOLD_MS) {
        rightModLastTapTime = 0;
        setRightModHandsFree(true);
        windowManager.showDictationPanel();
        windowManager.mainWindow.webContents.send("toggle-dictation");
        return;
      }

      rightModLastTapTime = now;
      windowManager.showDictationPanel();
      const pressTime = now;
      rightModDownTime = pressTime;
      rightModIsRecording = false;
      setTimeout(() => {
        if (rightModDownTime === pressTime && !rightModIsRecording) {
          rightModIsRecording = true;
          windowManager.sendStartDictation();
        }
      }, MIN_HOLD_DURATION_MS);
    } else {
      windowManager.showDictationPanel();
      windowManager.mainWindow.webContents.send("toggle-dictation");
    }
  });

  globeKeyManager.on("right-modifier-up", async (modifier) => {
    const currentHotkey = hotkeyManager.getCurrentHotkey && hotkeyManager.getCurrentHotkey();

    if (currentHotkey === modifier) {
      if (!isLiveWindow(windowManager.mainWindow)) return;

      const activationMode = windowManager.getActivationMode();
      if (activationMode === "push") {
        // In hands-free mode, ignore key release
        if (rightModHandsFree) {
          rightModDownTime = 0;
          return;
        }
        rightModDownTime = 0;
        rightModLastStopTime = Date.now();
        if (rightModIsRecording) {
          rightModIsRecording = false;
          windowManager.sendStopDictation();
        } else {
          windowManager.hideDictationPanel();
        }
      }
    }

    const rightModToBase = {
      RightCommand: "command",
      RightOption: "option",
      RightControl: "control",
      RightShift: "shift",
    };
    const baseMod = rightModToBase[modifier];
    if (baseMod && windowManager?.handleMacPushModifierUp) {
      windowManager.handleMacPushModifierUp(baseMod);
    }
  });

  // Mouse button as secondary trigger (works alongside keyboard hotkey)
  // Stored separately as MOUSE_BUTTON env var (button number, or empty to disable)
  let mouseButtonNumber = parseInt(process.env.MOUSE_BUTTON, 10);
  if (isNaN(mouseButtonNumber)) mouseButtonNumber = -1;

  let mouseDownTime = 0;
  let mouseIsRecording = false;
  let mouseLastStopTime = 0;
  let mouseLastTapTime = 0;
  let mouseHandsFree = false;

  const setMouseHandsFree = (active) => {
    mouseHandsFree = active;
    if (isLiveWindow(windowManager.mainWindow)) {
      windowManager.mainWindow.webContents.send("hands-free-changed", active);
    }
  };

  // IPC to save/load mouse button setting
  ipcMain.handle("get-mouse-button", () => mouseButtonNumber);
  ipcMain.handle("set-mouse-button", async (_event, button) => {
    mouseButtonNumber = typeof button === "number" && button >= 0 ? button : -1;
    process.env.MOUSE_BUTTON = mouseButtonNumber >= 0 ? String(mouseButtonNumber) : "";
    // Tell native listener to suppress this button's OS events
    globeKeyManager.setMouseButtonSuppress(mouseButtonNumber);
    // Reset state when changing
    mouseDownTime = 0;
    mouseIsRecording = false;
    mouseLastStopTime = 0;
    mouseLastTapTime = 0;
    mouseHandsFree = false;
    // Persist to .env
    try {
      const EnvironmentManager = require("./src/helpers/environment");
      const envManager = new EnvironmentManager();
      await envManager.saveAllKeysToEnvFile();
    } catch (err) {
      debugLogger?.warn("[MouseButton] Failed to persist to .env:", err.message);
    }
    return { success: true, button: mouseButtonNumber };
  });

  globeKeyManager.on("mouse-button-down", async (button) => {
    // Forward to control panel for mouse button capture UI (always, regardless of setting)
    if (isLiveWindow(windowManager.controlPanelWindow)) {
      windowManager.controlPanelWindow.webContents.send("mouse-button-pressed", button);
    }

    // Check if this button matches the configured secondary trigger
    if (mouseButtonNumber < 0 || button !== mouseButtonNumber) return;
    if (!isLiveWindow(windowManager.mainWindow)) return;

    const activationMode = windowManager.getActivationMode();
    if (textEditMonitor) textEditMonitor.captureTargetPid();
    if (activationMode === "push") {
      const now = Date.now();

      if (mouseHandsFree) {
        setMouseHandsFree(false);
        windowManager.mainWindow.webContents.send("toggle-dictation");
        mouseLastStopTime = now;
        mouseLastTapTime = 0;
        return;
      }

      if (now - mouseLastStopTime < POST_STOP_COOLDOWN_MS) return;

      if (now - mouseLastTapTime < DOUBLE_TAP_THRESHOLD_MS) {
        mouseLastTapTime = 0;
        setMouseHandsFree(true);
        windowManager.showDictationPanel();
        windowManager.mainWindow.webContents.send("toggle-dictation");
        return;
      }

      mouseLastTapTime = now;
      windowManager.showDictationPanel();
      const pressTime = now;
      mouseDownTime = pressTime;
      mouseIsRecording = false;
      setTimeout(() => {
        if (mouseDownTime === pressTime && !mouseIsRecording) {
          mouseIsRecording = true;
          windowManager.sendStartDictation();
        }
      }, MIN_HOLD_DURATION_MS);
    } else {
      windowManager.showDictationPanel();
      windowManager.mainWindow.webContents.send("toggle-dictation");
    }
  });

  globeKeyManager.on("mouse-button-up", async (button) => {
    if (mouseButtonNumber < 0 || button !== mouseButtonNumber) return;
    if (!isLiveWindow(windowManager.mainWindow)) return;

    const activationMode = windowManager.getActivationMode();
    if (activationMode === "push") {
      if (mouseHandsFree) {
        mouseDownTime = 0;
        return;
      }
      mouseDownTime = 0;
      mouseLastStopTime = Date.now();
      if (mouseIsRecording) {
        mouseIsRecording = false;
        windowManager.sendStopDictation();
      } else {
        windowManager.hideDictationPanel();
      }
    }
  });

  globeKeyManager.start();

  // Tell native listener which mouse button to suppress on startup
  if (mouseButtonNumber >= 0) {
    // Small delay to ensure process is spawned and stdin is ready
    setTimeout(() => {
      globeKeyManager.setMouseButtonSuppress(mouseButtonNumber);
    }, 500);
  }

  // Reset native key state when hotkey changes
  ipcMain.on("hotkey-changed", (_event, _newHotkey) => {
    globeKeyDownTime = 0;
    globeKeyIsRecording = false;
    globeLastStopTime = 0;
    globeLastTapTime = 0;
    globeHandsFree = false;
    rightModDownTime = 0;
    rightModIsRecording = false;
    rightModLastStopTime = 0;
    rightModLastTapTime = 0;
    rightModHandsFree = false;
    mouseDownTime = 0;
    mouseIsRecording = false;
    mouseLastStopTime = 0;
    mouseLastTapTime = 0;
    mouseHandsFree = false;
  });
}

// App event handlers
if (gotSingleInstanceLock) {
  app.on("second-instance", async (_event, _commandLine) => {
    await app.whenReady();
    if (!windowManager) {
      return;
    }

    if (isLiveWindow(windowManager.controlPanelWindow)) {
      if (windowManager.controlPanelWindow.isMinimized()) {
        windowManager.controlPanelWindow.restore();
      }
      windowManager.controlPanelWindow.show();
      windowManager.controlPanelWindow.focus();
      if (windowManager.controlPanelWindow.webContents.isCrashed()) {
        windowManager.loadControlPanel();
      }
    } else {
      windowManager.createControlPanelWindow();
    }

    if (isLiveWindow(windowManager.mainWindow)) {
      windowManager.enforceMainWindowOnTop();
    } else {
      windowManager.createMainWindow();
    }
  });

  app
    .whenReady()
    .then(() => {
      startApp().catch((error) => {
        console.error("Failed to start app:", error);
        dialog.showErrorBox(
          i18nMain.t("startup.error.title"),
          i18nMain.t("startup.error.message", { error: error.message })
        );
        app.exit(1);
      });
    });

  app.on("window-all-closed", () => {
    // Don't quit on macOS when all windows are closed
    // The app should stay in the dock/menu bar
  });

  app.on("browser-window-focus", (event, window) => {
    if (windowManager && isLiveWindow(windowManager.mainWindow)) {
      if (window === windowManager.mainWindow) {
        windowManager.enforceMainWindowOnTop();
      }
    }
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      if (windowManager) {
        windowManager.createMainWindow();
        windowManager.createControlPanelWindow();
      }
    } else {
      if (windowManager && isLiveWindow(windowManager.controlPanelWindow)) {
        if (process.platform === "darwin" && app.dock) {
          app.dock.show();
        }
        if (windowManager.controlPanelWindow.isMinimized()) {
          windowManager.controlPanelWindow.restore();
        }
        windowManager.controlPanelWindow.show();
        windowManager.controlPanelWindow.focus();
      } else if (windowManager) {
        windowManager.createControlPanelWindow();
      }

      if (windowManager && isLiveWindow(windowManager.mainWindow)) {
        windowManager.enforceMainWindowOnTop();
      }
    }
  });

  app.on("will-quit", () => {
    pasteLastManager?.dispose();
    if (hotkeyManager) {
      hotkeyManager.unregisterAll();
    } else {
      globalShortcut.unregisterAll();
    }
    if (globeKeyManager) {
      globeKeyManager.stop();
    }
    if (pedalManager) {
      pedalManager.destroy();
    }
    if (ipcHandlers) {
      ipcHandlers._cleanupTextEditMonitor();
    }
    if (textEditMonitor) {
      textEditMonitor.stopMonitoring();
    }
    if (updateManager) {
      updateManager.cleanup();
    }
    if (whisperManager) {
      whisperManager.stopServer().catch(() => {});
    }
    if (parakeetManager) {
      parakeetManager.stopServer().catch(() => {});
    }
    const modelManager = require("./src/helpers/modelManagerBridge").default;
    modelManager.stopServer().catch(() => {});
  });
}
