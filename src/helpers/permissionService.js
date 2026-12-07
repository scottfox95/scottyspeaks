/**
 * One place in the main process that knows the state of every macOS
 * permission ScottySpeaks uses, and tells everyone else when it changes.
 *
 * - Reading state never opens a system dialog. Only the request* methods do,
 *   and only when the person clicked something that asked for it.
 * - States: "not-asked" | "denied" | "granted" | "restricted" | "needs-restart".
 * - refresh() runs whenever the app becomes active; during guided setup the
 *   onboarding screen asks for polling (500 ms), so a grant made in System
 *   Settings is noticed within half a second and the screen moves on.
 * - When Accessibility flips to granted, "accessibility-granted" fires so the
 *   Globe key listener can be restarted (SS3 bug 2) and the paste path can
 *   drop its cached "no".
 *
 * Accessibility has no "not determined" state in the API, so whether we
 * have asked before is remembered in a small file in userData.
 */
const EventEmitter = require("events");
const fs = require("fs");
const path = require("path");

const POLL_INTERVAL_MS = 500;
const KINDS = ["microphone", "accessibility", "screen"];

const SETTINGS_URLS = {
  microphone: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
  accessibility: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
  screen: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
  sound: "x-apple.systempreferences:com.apple.preference.sound?input",
};

function mediaState(status) {
  switch (status) {
    case "granted":
      return "granted";
    case "denied":
      return "denied";
    case "restricted":
      return "restricted";
    default:
      // "not-determined" and "unknown"
      return "not-asked";
  }
}

class PermissionService extends EventEmitter {
  /**
   * @param {object} deps
   * @param {object} deps.systemPreferences Electron systemPreferences (or a fake)
   * @param {object} [deps.shell] Electron shell, for opening System Settings
   * @param {string} [deps.statePath] file remembering which permissions were asked
   * @param {string} [deps.platform]
   * @param {Function} [deps.setInterval]
   * @param {Function} [deps.clearInterval]
   */
  constructor({
    systemPreferences,
    shell = null,
    statePath = null,
    platform = process.platform,
    setInterval: setIntervalFn = setInterval,
    clearInterval: clearIntervalFn = clearInterval,
  }) {
    super();
    this.systemPreferences = systemPreferences;
    this.shell = shell;
    this.statePath = statePath;
    this.platform = platform;
    this._setInterval = setIntervalFn;
    this._clearInterval = clearIntervalFn;
    this.asked = this._loadAsked();
    this.pollers = new Set();
    this.timer = null;
    // Screen capture grants made while running only take effect after a
    // relaunch; remember that we saw it start out not granted.
    this.screenGrantedAtLaunch = null;
    this.current = null;
    this.current = this._read();
    this.screenGrantedAtLaunch = this.current.screen === "granted";
  }

  get isMac() {
    return this.platform === "darwin";
  }

  _loadAsked() {
    if (!this.statePath) return {};
    try {
      const parsed = JSON.parse(fs.readFileSync(this.statePath, "utf8"));
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  _markAsked(kind) {
    if (this.asked[kind]) return;
    this.asked[kind] = new Date().toISOString();
    if (!this.statePath) return;
    try {
      fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
      fs.writeFileSync(this.statePath, JSON.stringify(this.asked, null, 2));
    } catch {
      // Losing this only changes "denied" back to "not-asked" in the UI.
    }
  }

  _read() {
    if (!this.isMac) {
      return { microphone: "granted", accessibility: "granted", screen: "granted" };
    }
    const sp = this.systemPreferences;
    let accessibility;
    try {
      accessibility = sp.isTrustedAccessibilityClient(false)
        ? "granted"
        : this.asked.accessibility
          ? "denied"
          : "not-asked";
    } catch {
      accessibility = "not-asked";
    }
    const media = (kind) => {
      try {
        return mediaState(sp.getMediaAccessStatus(kind));
      } catch {
        return "not-asked";
      }
    };
    let screen = media("screen");
    // macOS reports "denied" for screen capture before anyone has asked.
    if (screen === "denied" && !this.asked.screen) screen = "not-asked";
    if (screen === "granted" && this.screenGrantedAtLaunch === false) screen = "needs-restart";
    return { microphone: media("microphone"), accessibility, screen };
  }

  /** Current states, without prompting. */
  getState() {
    return { ...this.current };
  }

  /** Re-reads every permission; emits "change" (and grant events) on differences. */
  refresh() {
    const previous = this.current;
    const next = this._read();
    this.current = next;
    const changed = KINDS.filter((kind) => previous[kind] !== next[kind]);
    if (changed.length === 0) return next;
    this.emit("change", { ...next }, changed);
    if (previous.accessibility !== "granted" && next.accessibility === "granted") {
      this.emit("accessibility-granted");
    }
    if (previous.microphone !== "granted" && next.microphone === "granted") {
      this.emit("microphone-granted");
    }
    return next;
  }

  /** Whether dictation is missing something it needs (for the tray warning). */
  missingForDictation(state = this.current) {
    return ["microphone", "accessibility"].filter((kind) => state[kind] !== "granted");
  }

  /**
   * Polls every 500 ms while at least one holder wants it (the onboarding
   * permission screens, the Settings permissions section). Returns a release
   * function.
   */
  startPolling(holder = Symbol("poller")) {
    this.pollers.add(holder);
    if (!this.timer) {
      this.timer = this._setInterval(() => this.refresh(), POLL_INTERVAL_MS);
      this.timer?.unref?.();
    }
    return () => this.stopPolling(holder);
  }

  stopPolling(holder) {
    this.pollers.delete(holder);
    if (this.pollers.size === 0 && this.timer) {
      this._clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Shows the macOS microphone prompt (first time) and resolves to the new state. */
  async requestMicrophone() {
    if (!this.isMac) return this.getState();
    this._markAsked("microphone");
    try {
      await this.systemPreferences.askForMediaAccess("microphone");
    } catch {
      // The state read below says what happened.
    }
    return this.refresh();
  }

  /**
   * Adds ScottySpeaks to the Accessibility list (the one call that does) and
   * opens the pane so the person only has to flip the switch.
   */
  async requestAccessibility({ openSettings = true } = {}) {
    if (!this.isMac) return this.getState();
    this._markAsked("accessibility");
    let trusted = false;
    try {
      trusted = this.systemPreferences.isTrustedAccessibilityClient(true);
    } catch {}
    if (!trusted && openSettings) await this.openSettings("accessibility");
    return this.refresh();
  }

  /** Marks screen capture as asked; the helper's first capture shows the prompt. */
  noteScreenRequested() {
    this._markAsked("screen");
    return this.refresh();
  }

  async openSettings(kind) {
    const url = SETTINGS_URLS[kind];
    if (!url || !this.shell) return false;
    try {
      await this.shell.openExternal(url);
      return true;
    } catch {
      return false;
    }
  }

  dispose() {
    if (this.timer) this._clearInterval(this.timer);
    this.timer = null;
    this.pollers.clear();
    this.removeAllListeners();
  }
}

PermissionService.SETTINGS_URLS = SETTINGS_URLS;
PermissionService.POLL_INTERVAL_MS = POLL_INTERVAL_MS;
PermissionService.mediaState = mediaState;

module.exports = PermissionService;
