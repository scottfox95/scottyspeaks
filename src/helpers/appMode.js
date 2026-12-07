/**
 * App-wide mode the main process needs before any window exists:
 *
 * - advanced: the Advanced switch. Off on a new install; on for Scott's Macs
 *   (set by the SS2 import, or by hand in Settings). It hides call notes,
 *   screen recording, voice commands, call agents, engine pickers, the prompt
 *   editor and cloud keys, and keeps the call-agent socket from starting.
 * - onboarding: progress through the five first-run screens, saved after
 *   every screen so a quit, a failed download or a denied permission never
 *   loses what was already done.
 *
 * Stored as JSON in userData (not localStorage) so the main process can read
 * it at boot, e.g. to keep the overlay hidden until onboarding's "Try it".
 */
const EventEmitter = require("events");
const fs = require("fs");
const path = require("path");

const ONBOARDING_STEPS = ["welcome", "microphone", "accessibility", "try", "done"];

const DEFAULTS = Object.freeze({
  advanced: false,
  onboarding: { completed: false, step: "welcome", accessibilitySkipped: false },
  importedFromSS2At: null,
});

function normalize(raw) {
  const value = raw && typeof raw === "object" ? raw : {};
  const onboarding = value.onboarding && typeof value.onboarding === "object" ? value.onboarding : {};
  return {
    advanced: value.advanced === true,
    onboarding: {
      completed: onboarding.completed === true,
      step: ONBOARDING_STEPS.includes(onboarding.step) ? onboarding.step : "welcome",
      accessibilitySkipped: onboarding.accessibilitySkipped === true,
    },
    importedFromSS2At: typeof value.importedFromSS2At === "string" ? value.importedFromSS2At : null,
  };
}

class AppMode extends EventEmitter {
  constructor(filePath) {
    super();
    this.filePath = filePath;
    this.state = this._load();
  }

  _load() {
    if (!this.filePath) return normalize(DEFAULTS);
    try {
      return normalize(JSON.parse(fs.readFileSync(this.filePath, "utf8")));
    } catch {
      return normalize(DEFAULTS);
    }
  }

  _save() {
    if (!this.filePath) return;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2));
    fs.renameSync(tmp, this.filePath);
  }

  _update(patch) {
    this.state = normalize({
      ...this.state,
      ...patch,
      onboarding: { ...this.state.onboarding, ...(patch.onboarding || {}) },
    });
    this._save();
    this.emit("change", this.get());
    return this.get();
  }

  get() {
    return JSON.parse(JSON.stringify(this.state));
  }

  isAdvanced() {
    return this.state.advanced;
  }

  isOnboarded() {
    return this.state.onboarding.completed;
  }

  setAdvanced(enabled) {
    return this._update({ advanced: enabled === true });
  }

  /** Saves the screen the person reached; never moves backwards past completion. */
  setOnboardingStep(step, extra = {}) {
    if (!ONBOARDING_STEPS.includes(step)) throw new Error(`Unknown onboarding step: ${step}`);
    const onboarding = { step };
    if (typeof extra.accessibilitySkipped === "boolean")
      onboarding.accessibilitySkipped = extra.accessibilitySkipped;
    return this._update({ onboarding });
  }

  completeOnboarding() {
    return this._update({ onboarding: { completed: true, step: "done" } });
  }

  markImportedFromSS2(at = new Date().toISOString()) {
    return this._update({ importedFromSS2At: at, advanced: true });
  }
}

AppMode.ONBOARDING_STEPS = ONBOARDING_STEPS;
AppMode.normalize = normalize;

module.exports = AppMode;
