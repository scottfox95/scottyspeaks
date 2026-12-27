// Electron side of call sync: the control panel's actions, this Mac's encrypted
// token, wake-ups and the "Aravo or mine?" notification.
const fs = require("fs");
const path = require("path");
const { CallSyncService } = require("./callSyncService");

function createVault(file, safeStorage) {
  let cached = null;
  return {
    read() {
      if (cached === null)
        cached = fs.existsSync(file) ? safeStorage.decryptString(fs.readFileSync(file)) : "";
      return cached;
    },
    write(value) {
      if (!safeStorage.isEncryptionAvailable()) throw new Error("callSync.errors.encryption");
      fs.writeFileSync(file, safeStorage.encryptString(value), { mode: 0o600 });
      cached = value;
    },
    clear() {
      fs.rmSync(file, { force: true });
      cached = "";
    },
  };
}

const PHONE_KEYS = [
  "title",
  "search",
  "loading",
  "untitled",
  "emptyTitle",
  "emptyBody",
  "unlinkedTitle",
  "unlinkedBody",
  "noMatch",
  "pastWeek",
  "allCalls",
  "transcript",
  "notes",
  "noTranscript",
  "noNotes",
  "noAudio",
  "player",
  "play",
  "pause",
  "playFrom",
  "position",
  "speed",
  "back15",
  "forward15",
  "preparing",
  "audioFailed",
  "offlineTitle",
  "offlineBody",
  "tryAgain",
  "goneTitle",
  "goneBody",
  "pairTitle",
  "pairBody",
  "code",
  "connect",
  "codeWrong",
];
function phoneStrings(i18n) {
  return {
    lang: i18n.language || "en",
    // The page fills {{time}} and {{speed}} in itself.
    text: Object.fromEntries(
      PHONE_KEYS.map((key) => [
        key,
        i18n.t(`callSync.phone.${key}`, { interpolation: { skipOnVariables: true }, time: "{{time}}", speed: "{{speed}}" }),
      ])
    ),
    translate: (key, values) => i18n.t(key, values),
  };
}

function registerCallSyncHandlers({
  app,
  ipcMain,
  dialog,
  safeStorage,
  powerMonitor,
  Notification,
  windowManager,
  audioEvidence,
  meetings,
  i18n,
  isAdvanced,
  openControlPanel = () => {},
  options = {},
}) {
  const root = path.join(app.getPath("userData"), "call-sync");
  const { store, recorder, isBusy } = meetings;
  let scheduled = null;
  const service = new CallSyncService({
    root,
    store,
    audioEvidence,
    vault: createVault(path.join(root, "token.enc"), safeStorage),
    keyVault: createVault(path.join(root, "held-key.enc"), safeStorage),
    isBusy,
    isRecording: () => !!recorder.status().id,
    isAdvanced,
    strings: () => phoneStrings(i18n),
    onChange: () => {
      scheduled ||= setTimeout(() => {
        scheduled = null;
        const contents = windowManager?.controlPanelWindow?.webContents;
        if (contents && !contents.isDestroyed()) contents.send("callSync:changed");
      }, 200);
    },
    // No title: a notification can show on a locked or shared screen.
    onQuestion: () => {
      if (!Notification?.isSupported?.()) return;
      const work = service.config.workName || i18n.t("callSync.work");
      const notification = new Notification({
        title: i18n.t("callSync.question", { work }),
        body: i18n.t("callSync.questionBody"),
        silent: true,
      });
      notification.on("click", openControlPanel);
      notification.show();
    },
    ...options,
  });
  const methods = {
    status: () => service.status(),
    whereCalls: () => service.whereCalls(),
    becomeHub: () => service.becomeHub(),
    setLink: (args) => service.setLink(args),
    setDestinations: ({ id, to }) => service.setDestinations(id, to),
    join: (args) => service.join(args),
    setOn: ({ on }) => service.setOn(on),
    leave: () => service.leave(),
    setWorkMac: (args) => service.setWorkMac(args),
    createCode: ({ kind }) => service.createCode(kind),
    cancelCode: () => service.cancelCode(),
    removeDevice: ({ id }) => service.removeDevice(id),
    // Choosing the folder here is also what lets macOS open it to this app.
    chooseEchadFolder: async () => {
      const drop = path.join(
        app.getPath("home"),
        "Library/Mobile Documents/com~apple~CloudDocs/Echad Drop"
      );
      const result = await dialog.showOpenDialog(windowManager.controlPanelWindow, {
        properties: ["openDirectory"],
        defaultPath: service.config.echadFolder || drop,
      });
      if (!result.canceled) service.setEchadFolder(result.filePaths[0]);
    },
    clearEchadFolder: () => service.setEchadFolder(null),
    giveToEchad: ({ id, again }) => service.giveToEchad(id, again === true),
    undoGive: ({ id }) => service.undoGive(id),
    echadFile: ({ id }) => service.echadFile(id),
    syncNow: () => void service.syncNow(),
    setSharing: ({ id, sharing }) => service.setSharing(id, sharing),
    resolveVersion: ({ id, versionId, use }) => service.resolveVersion(id, versionId, use === true),
  };
  for (const [name, method] of Object.entries(methods))
    ipcMain.handle(`callSync:${name}`, async (event, args) => {
      try {
        if (
          windowManager?.controlPanelWindow?.webContents !== event.sender ||
          !event.senderFrame ||
          event.senderFrame !== event.sender.mainFrame
        )
          throw new Error("Call sync is available only in the control panel");
        const data = await method(args && typeof args === "object" ? args : {});
        const own = [
          "status",
          "whereCalls",
          "setSharing",
          "setDestinations",
          "resolveVersion",
          "echadFile",
        ].includes(name);
        return { success: true, data: own ? data : service.status() };
      } catch (error) {
        const message = String(error.message || error);
        return {
          success: false,
          error: message.startsWith("callSync.errors.") ? i18n.t(message) : message.slice(0, 300),
        };
      }
    });
  powerMonitor?.on?.("resume", () => void service.tick());
  app.on("before-quit", () => void service.stop().catch(() => {}));
  void service.start().catch(() => {});
  return service;
}

module.exports = { registerCallSyncHandlers, phoneStrings, createVault };
