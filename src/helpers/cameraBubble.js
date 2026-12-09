const fs = require("fs");
const path = require("path");
const { CAMERA_VIDEO_BITRATE, CAMERA_AUDIO_BITRATE } = require("./screenQuality");

// The camera bubble: a small, always-on-top, round (or rounded-square) camera
// preview that floats over everything, so it appears in screen recordings the
// way Loom's does. Its renderer (src/components/camera/CameraBubble.tsx) also
// records the camera with MediaRecorder and streams the chunks here, where they
// are written to their own file so the face can be reframed later.
//
// Protocol (main → bubble on "cameraBubble:command"):
//   { type: "config", active, deviceId, size, shape }
//   { type: "record", id, audio, videoBitsPerSecond, audioBitsPerSecond }
//   { type: "stop", id }
// Bubble → main ("cameraBubble:event"): live / error / devices / recording /
//   recordError / stopped / setSize / setShape / hide
// Bubble → main ("cameraBubble:chunk"): { id, data: Uint8Array }

const SIZES = { small: 160, medium: 240, large: 340 };
const SHAPES = ["circle", "rounded"];
// Room around the bubble for its shadow and hover controls.
const MARGIN = 12;
const RECORD_START_TIMEOUT_MS = 10000;
const RECORD_STOP_TIMEOUT_MS = 10000;
const LIVE_TIMEOUT_MS = 10000;

function normalizeConfig(value = {}, previous = {}) {
  const next = { ...previous };
  if (typeof value.enabled === "boolean") next.enabled = value.enabled;
  if (typeof value.deviceId === "string" && value.deviceId.length <= 512)
    next.deviceId = value.deviceId;
  if (value.deviceId === null) next.deviceId = "";
  if (Object.hasOwn(SIZES, value.size)) next.size = value.size;
  if (SHAPES.includes(value.shape)) next.shape = value.shape;
  for (const key of ["x", "y"])
    if (Number.isFinite(value[key])) next[key] = Math.round(value[key]);
  return {
    enabled: next.enabled === true,
    deviceId: next.deviceId || "",
    size: Object.hasOwn(SIZES, next.size) ? next.size : "medium",
    shape: SHAPES.includes(next.shape) ? next.shape : "circle",
    ...(Number.isFinite(next.x) && Number.isFinite(next.y) ? { x: next.x, y: next.y } : {}),
  };
}

// "window:12345:0" → 12345 (the CGWindowID ScreenCaptureKit knows the window by).
function windowIdFromMediaSourceId(id) {
  const match = /^window:(\d+):/.exec(String(id || ""));
  return match ? Number(match[1]) : null;
}

function extensionFor(mimeType) {
  return /webm/i.test(String(mimeType)) ? ".webm" : ".mp4";
}

// Writes one camera recording from the bubble's chunks. Independent of
// Electron so it can be tested: `send(command)` delivers a command to the bubble.
class CameraFileWriter {
  constructor({ send, startTimeoutMs = RECORD_START_TIMEOUT_MS, stopTimeoutMs = RECORD_STOP_TIMEOUT_MS }) {
    this.send = send;
    this.startTimeoutMs = startTimeoutMs;
    this.stopTimeoutMs = stopTimeoutMs;
    this.current = null;
    this.nextId = 1;
  }
  recording() {
    return !!this.current;
  }
  bytes() {
    return this.current?.bytes || 0;
  }
  start({ file, audio = false, onError = () => {} }) {
    if (this.current) return Promise.reject(new Error("The camera is already recording"));
    const id = this.nextId++;
    const current = { id, base: file, file: null, fd: null, bytes: 0, error: null, onError };
    this.current = current;
    return new Promise((resolve, reject) => {
      current.resolveStart = resolve;
      current.rejectStart = reject;
      current.startTimer = setTimeout(
        () => this.abort(current, "The camera didn't start recording"),
        this.startTimeoutMs
      );
      try {
        this.send({
          type: "record",
          id,
          audio: !!audio,
          videoBitsPerSecond: CAMERA_VIDEO_BITRATE,
          audioBitsPerSecond: CAMERA_AUDIO_BITRATE,
        });
      } catch (error) {
        this.abort(current, error.message);
      }
    });
  }
  // Fails the current recording: rejects a pending start, or reports through
  // onError once it was running. The file so far is kept.
  abort(current, message) {
    if (this.current !== current) return;
    clearTimeout(current.startTimer);
    const first = !current.error;
    current.error ||= message;
    if (current.rejectStart) {
      const reject = current.rejectStart;
      current.rejectStart = current.resolveStart = null;
      // The bubble may still be starting (waiting for the camera or mic);
      // tell it to give up so it never records into a writer that's gone.
      try {
        this.send({ type: "stop", id: current.id });
      } catch {}
      this.close(current);
      if (current.file && !current.bytes) fs.rmSync(current.file, { force: true });
      this.current = null;
      reject(new Error(message));
      return;
    }
    // One report per recording; later failures are consequences of the first.
    if (first) current.onError(message);
  }
  close(current) {
    if (current.fd !== null) {
      try {
        fs.closeSync(current.fd);
      } catch {}
      current.fd = null;
    }
  }
  handleEvent(event) {
    const current = this.current;
    if (!current || event?.id !== current.id) return;
    if (event.type === "recording" && current.resolveStart) {
      clearTimeout(current.startTimer);
      try {
        current.file = current.base + extensionFor(event.mimeType);
        current.fd = fs.openSync(current.file, "w");
      } catch (error) {
        this.abort(current, `Could not create the camera file: ${error.message}`);
        return;
      }
      const resolve = current.resolveStart;
      current.resolveStart = current.rejectStart = null;
      resolve({
        file: current.file,
        mimeType: String(event.mimeType || ""),
        label: typeof event.label === "string" ? event.label.slice(0, 200) : null,
        width: Number.isFinite(event.width) ? event.width : null,
        height: Number.isFinite(event.height) ? event.height : null,
      });
    } else if (event.type === "recordError") {
      this.abort(current, String(event.message || "The camera stopped recording").slice(0, 300));
    } else if (event.type === "stopped" && current.resolveStop) {
      this.finishStop(current);
    }
  }
  handleChunk({ id, data } = {}) {
    const current = this.current;
    if (!current || id !== current.id || current.fd === null) return;
    const bytes = Buffer.isBuffer(data) ? data : ArrayBuffer.isView(data) ? Buffer.from(data.buffer, data.byteOffset, data.byteLength) : null;
    if (!bytes || !bytes.length) return;
    try {
      fs.writeSync(current.fd, bytes);
      current.bytes += bytes.length;
    } catch (error) {
      this.send({ type: "stop", id: current.id });
      this.abort(current, `Could not save the camera file: ${error.message}`);
    }
  }
  // The bubble window went away (closed or crashed) mid-recording.
  gone(message = "The camera window closed") {
    const current = this.current;
    if (!current) return;
    if (current.resolveStop) this.finishStop(current, message);
    else this.abort(current, message);
  }
  stop() {
    const current = this.current;
    if (!current) return Promise.resolve(null);
    if (current.resolveStart) {
      this.abort(current, "Stopped before the camera started");
      return Promise.resolve(null);
    }
    if (!current.stopping)
      current.stopping = new Promise((resolve) => {
        current.resolveStop = resolve;
        current.stopTimer = setTimeout(
          () => this.finishStop(current, "The camera didn't confirm it stopped"),
          this.stopTimeoutMs
        );
        try {
          this.send({ type: "stop", id: current.id });
        } catch (error) {
          this.finishStop(current, error.message);
        }
      });
    return current.stopping;
  }
  finishStop(current, error = null) {
    if (this.current !== current || !current.resolveStop) return;
    clearTimeout(current.stopTimer);
    this.close(current);
    this.current = null;
    const resolve = current.resolveStop;
    current.resolveStop = null;
    resolve({ file: current.file, bytes: current.bytes, error: error || current.error || null });
  }
}

class CameraBubble {
  constructor({ BrowserWindow, screen, systemPreferences, configPath, loadContent, preload, fakeDevice = false }) {
    this.fakeDevice = fakeDevice;
    this.BrowserWindow = BrowserWindow;
    this.screen = screen;
    this.systemPreferences = systemPreferences;
    this.configPath = configPath;
    this.loadContent = loadContent;
    this.preload = preload;
    this.window = null;
    this.config = normalizeConfig(this.readConfig());
    // Turned off on every launch: the camera never comes on by itself.
    this.config.enabled = false;
    this.live = null;
    this.error = null;
    this.devices = [];
    this.writer = new CameraFileWriter({ send: (command) => this.command(command) });
    this.liveWaiters = [];
  }
  readConfig() {
    try {
      return JSON.parse(fs.readFileSync(this.configPath, "utf8"));
    } catch {
      return {};
    }
  }
  saveConfig() {
    try {
      fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
      const { enabled, ...rest } = this.config;
      fs.writeFileSync(this.configPath, JSON.stringify(rest));
    } catch {}
  }
  permission() {
    // Chromium's synthetic test camera (--use-fake-device-for-media-stream)
    // never touches the real camera, so there is nothing for macOS to ask.
    if (this.fakeDevice) return "granted";
    return process.platform === "darwin"
      ? this.systemPreferences.getMediaAccessStatus("camera")
      : "granted";
  }
  state() {
    return {
      ...this.config,
      visible: !!this.window && !this.window.isDestroyed() && this.window.isVisible(),
      live: this.live,
      error: this.error,
      devices: this.devices,
      permission: this.permission(),
      recording: this.writer.recording(),
    };
  }
  // CGWindowID of the bubble, for leaving it out of the clean screen copy.
  windowId() {
    if (!this.window || this.window.isDestroyed()) return null;
    try {
      return windowIdFromMediaSourceId(this.window.getMediaSourceId());
    } catch {
      return null;
    }
  }
  async set(value) {
    const wasEnabled = this.config.enabled;
    const next = normalizeConfig(value, this.config);
    if (this.writer.recording() && next.deviceId !== this.config.deviceId)
      throw new Error("Stop recording before switching cameras");
    if (next.enabled && !wasEnabled) {
      let permission = this.permission();
      if (permission === "not-determined")
        permission = (await this.systemPreferences.askForMediaAccess("camera"))
          ? "granted"
          : "denied";
      if (permission === "denied" || permission === "restricted") {
        this.error = { code: "permission", message: "Camera access is off" };
        this.config = { ...next, enabled: false };
        return this.state();
      }
    }
    if (next.deviceId !== this.config.deviceId) this.live = null;
    this.config = next;
    this.saveConfig();
    if (next.enabled) {
      this.error = null;
      await this.show();
    } else {
      // Mid-recording this only hides the bubble; the camera file keeps recording.
      // Otherwise the bubble releases the camera, so it is no longer live.
      if (!this.writer.recording()) this.live = null;
      this.hide();
    }
    return this.state();
  }
  bounds() {
    const side = SIZES[this.config.size] + MARGIN * 2;
    const area = this.screen.getPrimaryDisplay().workArea;
    let x = this.config.x;
    let y = this.config.y;
    // Default: bottom-left corner. Off-screen positions (a display was
    // unplugged) are pulled back onto the nearest display.
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      x = area.x + 24;
      y = area.y + area.height - side - 24;
    }
    const display = this.screen.getDisplayMatching({ x, y, width: side, height: side }).workArea;
    x = Math.min(Math.max(x, display.x), display.x + display.width - side);
    y = Math.min(Math.max(y, display.y), display.y + display.height - side);
    return { x, y, width: side, height: side };
  }
  async ensureWindow() {
    if (this.window && !this.window.isDestroyed()) return this.window;
    const window = new this.BrowserWindow({
      ...this.bounds(),
      frame: false,
      transparent: true,
      resizable: false,
      movable: true,
      hasShadow: false,
      show: false,
      skipTaskbar: true,
      fullscreenable: false,
      alwaysOnTop: true,
      acceptsFirstMouse: true,
      type: process.platform === "darwin" ? "panel" : undefined,
      title: "Camera",
      webPreferences: {
        preload: this.preload,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        // Keeps the camera recording at full rate while the bubble is hidden.
        backgroundThrottling: false,
      },
    });
    window.setAlwaysOnTop(true, "screen-saver");
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    window.on("moved", () => {
      const [x, y] = window.getPosition();
      this.config = { ...this.config, x: x, y: y };
      this.saveConfig();
    });
    window.on("closed", () => {
      if (this.window === window) this.window = null;
      this.live = null;
      this.writer.gone();
    });
    window.webContents.on("render-process-gone", () => {
      this.live = null;
      this.writer.gone("The camera window crashed");
    });
    this.window = window;
    const ready = new Promise((resolve) => window.webContents.once("did-finish-load", resolve));
    await this.loadContent(window);
    await ready;
    return window;
  }
  async show() {
    const window = await this.ensureWindow();
    window.setBounds(this.bounds());
    this.sendConfig();
    if (!window.isVisible()) window.showInactive();
  }
  hide() {
    if (this.window && !this.window.isDestroyed()) {
      this.window.hide();
      this.sendConfig();
    }
  }
  sendConfig() {
    this.command({
      type: "config",
      active: this.config.enabled || this.writer.recording(),
      deviceId: this.config.deviceId,
      size: this.config.size,
      shape: this.config.shape,
    });
  }
  command(command) {
    if (!this.window || this.window.isDestroyed()) throw new Error("The camera bubble isn't open");
    this.window.webContents.send("cameraBubble:command", command);
  }
  isSender(event) {
    return (
      !!this.window &&
      !this.window.isDestroyed() &&
      event.sender === this.window.webContents &&
      event.senderFrame === event.sender.mainFrame
    );
  }
  handleEvent(event) {
    switch (event?.type) {
      case "ready":
        // The bubble subscribed after main's first config (it loads lazily).
        this.sendConfig();
        break;
      case "live":
        this.live = {
          label: typeof event.label === "string" ? event.label.slice(0, 200) : "",
          width: Number(event.width) || null,
          height: Number(event.height) || null,
          deviceId: typeof event.deviceId === "string" ? event.deviceId.slice(0, 512) : "",
        };
        this.error = null;
        for (const waiter of this.liveWaiters.splice(0)) waiter.resolve();
        break;
      case "error": {
        this.live = null;
        this.error = {
          code: event.code === "permission" ? "permission" : event.code === "missing" ? "missing" : "camera",
          message: String(event.message || "The camera couldn't start").slice(0, 300),
        };
        for (const waiter of this.liveWaiters.splice(0)) waiter.reject(this.error);
        if (this.writer.recording()) this.writer.gone(this.error.message);
        break;
      }
      case "devices":
        this.devices = (Array.isArray(event.devices) ? event.devices : [])
          .slice(0, 20)
          .filter((device) => typeof device?.deviceId === "string")
          .map((device) => ({
            deviceId: device.deviceId.slice(0, 512),
            label: String(device.label || "").slice(0, 200),
          }));
        break;
      case "setSize":
      case "setShape":
        void this.set(event.type === "setSize" ? { size: event.size } : { shape: event.shape }).catch(() => {});
        break;
      case "hide":
        void this.set({ enabled: false }).catch(() => {});
        break;
      default:
        this.writer.handleEvent(event);
    }
  }
  // Resolves once the camera is showing a picture (turning the bubble on if needed).
  async ensureLive() {
    if (!this.config.enabled) await this.set({ enabled: true });
    if (!this.config.enabled) {
      throw Object.assign(new Error("Camera access is off"), { code: "camera-permission" });
    }
    if (this.live) return this.live;
    await new Promise((resolve, reject) => {
      const waiter = { resolve, reject };
      this.liveWaiters.push(waiter);
      setTimeout(() => {
        this.liveWaiters = this.liveWaiters.filter((w) => w !== waiter);
        reject(this.error || { message: "The camera didn't start" });
      }, LIVE_TIMEOUT_MS);
    }).catch((error) => {
      throw Object.assign(new Error(error?.message || "The camera didn't start"), {
        code: error?.code === "permission" ? "camera-permission" : "camera",
      });
    });
    return this.live;
  }
  // The camera interface ScreenRecorder uses.
  recorder() {
    return {
      start: async ({ file, audio, onError }) => {
        await this.ensureLive();
        const info = await this.writer.start({ file, audio, onError });
        return { ...info, label: info.label || this.live?.label || null };
      },
      stop: async () => {
        const result = await this.writer.stop();
        if (!this.config.enabled) this.hide();
        else this.sendConfig();
        return result;
      },
      bytes: () => this.writer.bytes(),
    };
  }
  destroy() {
    if (this.window && !this.window.isDestroyed()) this.window.destroy();
  }
}

module.exports = {
  CameraBubble,
  CameraFileWriter,
  normalizeConfig,
  windowIdFromMediaSourceId,
  extensionFor,
  SIZES,
};
