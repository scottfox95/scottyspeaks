/**
 * Gets the speech model ready during onboarding: started on the Welcome
 * screen, its progress shown inside the later screens (never as a screen of
 * its own), and "Try it" waits on it with a real percentage and estimate.
 *
 * On Apple Silicon this is the 470 MB CoreML model plus the one-time ~12 s
 * Neural Engine compile ("Getting ready"). The ONNX model is never fetched
 * here (SS3 bug 4).
 *
 * Progress is real: the size of the model folder against the expected size,
 * sampled every second, with a rate-based time estimate.
 */
const fs = require("fs");
const path = require("path");
const { SPEECH_MODEL_BYTES } = require("./macCheck");

function directorySize(dir) {
  let total = 0;
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) total += directorySize(p);
      else if (entry.isFile()) total += fs.statSync(p).size;
    }
  } catch {}
  return total;
}

/** Seconds left from two samples; null until there's a rate. */
function estimateSecondsLeft(samples, totalBytes) {
  if (samples.length < 2) return null;
  const first = samples[0];
  const last = samples[samples.length - 1];
  const rate = (last.bytes - first.bytes) / ((last.at - first.at) / 1000);
  if (!(rate > 0)) return null;
  return Math.max(0, Math.round((totalBytes - last.bytes) / rate));
}

class SpeechModelSetup {
  constructor({ parakeetManager, modelName = "parakeet-tdt-0.6b-v3", now = () => Date.now() }) {
    this.parakeetManager = parakeetManager;
    this.modelName = modelName;
    this.now = now;
    this.started = false;
    this.error = null;
    this.samples = [];
    this.done = false;
  }

  get server() {
    return this.parakeetManager.serverManager;
  }

  start() {
    if (this.started && !this.error) return this.status();
    this.started = true;
    this.error = null;
    this.done = false;
    this.samples = [];
    Promise.resolve()
      .then(() => this.parakeetManager.downloadParakeetModel(this.modelName))
      .then(async () => {
        // Download done; warm the engine so the first dictation is instant
        // (this is also the one-time Neural Engine compile). Wait for it, so
        // a failed preparation shows as an error with "Try again", not as
        // "Getting ready" forever.
        const server = this.server;
        if (server.isCoreml?.()) {
          server.provisionCoreml(this.modelName);
          await server._coremlProvisioning;
          if (!server.coremlServer?.ready) {
            throw new Error(server._coremlLastError || "The speech model couldn't be prepared");
          }
        }
        this.done = true;
      })
      .catch((err) => {
        this.error = err?.message || String(err);
      });
    return this.status();
  }

  status() {
    const server = this.server;
    const coreml = server.isCoreml?.();
    const downloaded = server.isModelDownloaded(this.modelName);
    if (coreml && server.coremlServer?.ready) return { state: "ready", percent: 100 };
    if (!coreml && downloaded) return { state: "ready", percent: 100 };
    if (this.error) return { state: "error", error: this.error, percent: 0 };
    if (downloaded) return { state: "preparing", percent: 100 };
    if (!this.started) return { state: "idle", percent: 0 };

    const dir = coreml ? server.coremlServer.getModelDir() : this.parakeetManager.getModelPath(this.modelName);
    const bytes = Math.min(directorySize(dir), SPEECH_MODEL_BYTES);
    this.samples.push({ at: this.now(), bytes });
    if (this.samples.length > 10) this.samples.shift();
    return {
      state: "downloading",
      bytes,
      totalBytes: SPEECH_MODEL_BYTES,
      percent: Math.min(99, Math.round((bytes / SPEECH_MODEL_BYTES) * 100)),
      secondsLeft: estimateSecondsLeft(this.samples, SPEECH_MODEL_BYTES),
    };
  }
}

module.exports = { SpeechModelSetup, estimateSecondsLeft, directorySize };
