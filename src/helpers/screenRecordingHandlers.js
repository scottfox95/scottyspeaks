const path = require("path");
const { ScreenRecorder } = require("./screenRecorder");
const { CameraBubble } = require("./cameraBubble");
const { estimate, normalizeQuality } = require("./screenQuality");
const { guardQuit, waitUntil } = require("./quitGuard");

const SCREEN_PRIVACY_URL =
  "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture";
const CAMERA_PRIVACY_URL =
  "x-apple.systempreferences:com.apple.preference.security?Privacy_Camera";

// Loads the shared renderer bundle in "camera bubble" mode (see src/main.jsx).
async function loadBubbleContent(window) {
  const DevServerManager = require("./devServerManager");
  if (process.env.NODE_ENV === "development") {
    await DevServerManager.waitForDevServer();
    await window.loadURL(`${DevServerManager.getAppUrl(false)}?cameraBubble=true`);
  } else {
    const info = DevServerManager.getAppFilePath(false);
    await window.loadFile(info.path, { query: { cameraBubble: "true" } });
  }
}

function registerScreenRecordingHandlers({
  app,
  ipcMain,
  shell,
  systemPreferences,
  powerSaveBlocker,
  windowManager,
  recordingAlerts = null,
  BrowserWindow = null,
  screen = null,
}) {
  const directory = path.join(app.getPath("videos"), "SS2 Screen Recordings");
  const binary = app.isPackaged
    ? path.join(process.resourcesPath, "bin", `screen-recorder-${process.arch}`)
    : path.join(__dirname, "../../resources/bin", `screen-recorder-${process.arch}`);
  const bubble =
    BrowserWindow && screen
      ? new CameraBubble({
          BrowserWindow,
          screen,
          systemPreferences,
          configPath: path.join(app.getPath("userData"), "camera-bubble.json"),
          loadContent: loadBubbleContent,
          preload: path.join(__dirname, "..", "..", "preload.js"),
          fakeDevice: !!app.commandLine?.hasSwitch?.("use-fake-device-for-media-stream"),
        })
      : null;
  const recorder = new ScreenRecorder({
    directory,
    binary,
    camera: bubble ? bubble.recorder() : null,
    // Multi-hour recordings must survive the Mac's idle sleep.
    keepAwake: () => {
      const id = powerSaveBlocker.start("prevent-app-suspension");
      return () => powerSaveBlocker.stop(id);
    },
    onAlert: (alert) => recordingAlerts?.raise(alert),
  });
  const permission = () =>
    process.platform === "darwin" ? systemPreferences.getMediaAccessStatus("screen") : "granted";

  // Native pixel size of a display (Electron display ids are CGDirectDisplayIDs on macOS).
  const displayPixels = (displayId) => {
    if (!screen) return { width: 1920, height: 1080 };
    const display =
      (Number.isInteger(displayId) && screen.getAllDisplays().find((d) => d.id === displayId)) ||
      screen.getPrimaryDisplay();
    return {
      width: Math.round(display.size.width * display.scaleFactor),
      height: Math.round(display.size.height * display.scaleFactor),
    };
  };

  const methods = {
    status: () => recorder.status(),
    config: () => ({
      available: recorder.available(),
      directory,
      permission: permission(),
      cameraAvailable: !!bubble,
    }),
    sources: () => recorder.sources(),
    list: () => recorder.list(),
    estimate: ({ quality, source, systemAudio, microphone, camera, cleanCopy }) => {
      // A window recording is at most its display's size, so this stays an upper bound.
      const pixels = displayPixels(source?.type === "display" ? source.id : null);
      return estimate({
        ...pixels,
        quality: normalizeQuality(quality),
        systemAudio: systemAudio !== false,
        microphone: microphone === true,
        camera: camera === true && source?.type !== "window",
        cleanCopy: cleanCopy !== false,
      });
    },
    cameraState: () => (bubble ? bubble.state() : null),
    setCamera: async (value) => {
      if (!bubble) throw new Error("The camera isn't available");
      return bubble.set(value || {});
    },
    start: async ({ source, systemAudio, microphone, quality, camera, cleanCopy }) => {
      if (!recorder.available()) throw new Error("Screen recording requires macOS 15 or later");
      if (microphone && !(await systemPreferences.askForMediaAccess("microphone")))
        throw Object.assign(new Error("Microphone permission is required"), { code: "microphone" });
      const target = source && typeof source === "object" ? source : undefined;
      // The bubble is a window on the screen; recording a single other window
      // can't include it, so the camera applies to display recordings only.
      const withCamera = camera === true && !!bubble && target?.type !== "window";
      let excludeWindowId = null;
      if (withCamera) {
        await bubble.ensureLive();
        if (cleanCopy !== false) excludeWindowId = bubble.windowId();
      }
      return recorder.start({
        source: target,
        systemAudio: systemAudio !== false,
        microphone: microphone === true,
        quality: normalizeQuality(quality),
        camera: withCamera,
        excludeWindowId,
      });
    },
    stop: () => recorder.stop({ requestedBy: "user" }),
    open: async ({ name, file }) => {
      const target = file ? recorder.resolve(name, file) : recorder.playable(name);
      const error = await shell.openPath(target);
      if (error) throw new Error(error);
    },
    reveal: ({ name, file }) => shell.showItemInFolder(recorder.resolve(name, file)),
    openFolder: async () => {
      require("fs").mkdirSync(directory, { recursive: true });
      await shell.openPath(directory);
    },
    delete: ({ name }) => shell.trashItem(recorder.resolve(name)),
    openPermissionSettings: () => shell.openExternal(SCREEN_PRIVACY_URL),
    openCameraSettings: () => shell.openExternal(CAMERA_PRIVACY_URL),
  };
  for (const [name, method] of Object.entries(methods))
    ipcMain.handle(`screenRecordings:${name}`, async (event, args) => {
      try {
        if (
          windowManager?.controlPanelWindow?.webContents !== event.sender ||
          !event.senderFrame ||
          event.senderFrame !== event.sender.mainFrame
        )
          throw new Error("Screen recording is available only in the control panel");
        return { success: true, data: await method(args || {}) };
      } catch (error) {
        return {
          success: false,
          error: String(error.message || error).slice(0, 700),
          code: error.code || null,
        };
      }
    });

  // The bubble window's own channels; anything from another sender is ignored.
  if (bubble) {
    ipcMain.handle("cameraBubble:event", (event, payload) => {
      if (!bubble.isSender(event)) return false;
      bubble.handleEvent(payload);
      return true;
    });
    ipcMain.handle("cameraBubble:chunk", (event, payload) => {
      if (!bubble.isSender(event)) return false;
      bubble.writer.handleChunk(payload);
      return true;
    });
  }

  // Quitting mid-recording, or during the mixdown after a stop, finalizes the
  // files (screen, clean copy and camera) first.
  guardQuit(app, {
    busy: () => {
      const status = recorder.status();
      return status.recording || status.finalizing;
    },
    drain: async () => {
      if (recorder.status().recording) await recorder.stop({ requestedBy: "user" }).catch(() => {});
      await waitUntil(() => {
        const status = recorder.status();
        return status.recording || status.finalizing;
      });
    },
  });
  app.on("will-quit", () => bubble?.destroy());
  return { recorder, bubble };
}

module.exports = { registerScreenRecordingHandlers };
