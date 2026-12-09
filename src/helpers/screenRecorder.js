const fs = require("fs");
const path = require("path");
const { spawn, execFile } = require("child_process");
const { normalizeQuality, helperArgs } = require("./screenQuality");

// Starting needs room for a few hours; a running recording stops itself before
// the disk fills so the file can still be finalized.
const MIN_FREE_TO_START = 2 * 1024 ** 3;
const MIN_FREE_WHILE_RECORDING = 1024 ** 3;
const DISK_CHECK_MS = 30000;
// The .mov gains a fragment every 5 s while anything is captured. "Recording"
// is shown only once it grows, and a stall is raised as a failure.
const HEALTH_CHECK_MS = 2000;
const STALL_MS = 20000;
const SOURCES_TIMEOUT_MS = 15000;
const VIDEO_EXTENSIONS = new Set([".mp4", ".mov", ".webm"]);
// A recording with the camera bubble is saved as a folder of separate files so
// screen and face can be reframed later.
const SESSION_FILES = {
  screen: "Screen",
  clean: "Screen (no camera)",
  camera: "Camera",
  manifest: "session.json",
};

function ffmpegPath() {
  return require("ffmpeg-static").replace("app.asar/", "app.asar.unpacked/");
}

function freeBytes(directory) {
  const stats = fs.statfsSync(directory);
  return stats.bavail * stats.bsize;
}

function timestampName(date) {
  const pad = (n) => String(n).padStart(2, "0");
  return (
    `Screen Recording ${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    ` at ${pad(date.getHours())}.${pad(date.getMinutes())}.${pad(date.getSeconds())}`
  );
}

// ffmpeg arguments that turn the recorder's .mov (HEVC + one AAC track per
// audio source) into a single-audio-track .mp4. Video is copied, never re-encoded.
function finalizeArgs(input, output, audioTracks) {
  const args = [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-i",
    input,
    "-map",
    "0:v:0",
    "-c:v",
    "copy",
  ];
  if (audioTracks === 1) args.push("-map", "0:a:0", "-c:a", "copy");
  if (audioTracks === 2)
    args.push(
      "-filter_complex",
      "[0:a:0]aresample=async=1:first_pts=0[s];[0:a:1]aresample=async=1:first_pts=0[m];" +
        "[s][m]amix=inputs=2:duration=longest:normalize=0[a]",
      "-map",
      "[a]",
      "-c:a",
      "aac",
      "-b:a",
      "128k"
    );
  args.push("-tag:v", "hvc1", output);
  return args;
}

// Stream copy into a regular (non-fragmented) .mp4 that every editor opens:
// used for the clean screen copy (HEVC) and the camera file (H.264 + AAC).
function remuxArgs(input, output, { hevc = false } = {}) {
  const args = ["-hide_banner", "-loglevel", "error", "-y", "-i", input, "-map", "0", "-c", "copy"];
  if (hevc) args.push("-tag:v", "hvc1");
  args.push("-movflags", "+faststart", output);
  return args;
}

class ScreenRecorder {
  constructor(options) {
    this.directory = options.directory;
    this.binary = options.binary;
    this.spawn = options.spawn || spawn;
    this.freeBytes = options.freeBytes || freeBytes;
    this.convert =
      options.convert ||
      ((args) =>
        new Promise((resolve, reject) =>
          execFile(ffmpegPath(), args, { timeout: 30 * 60000 }, (error) =>
            error ? reject(error) : resolve()
          )
        ));
    this.keepAwake = options.keepAwake || (() => () => {});
    // Receives { source: "screen", reason, message } for every stop or failure
    // the person did not ask for, and when a window recording fell back.
    this.onAlert = options.onAlert || (() => {});
    // Optional camera recorder (the bubble window): start({ file, onError }) →
    // { file, mimeType, label, width, height }, stop() → { file, bytes, error },
    // bytes() → number. See cameraBubble.js.
    this.camera = options.camera || null;
    this.healthCheckMs = options.healthCheckMs || HEALTH_CHECK_MS;
    this.stallMs = options.stallMs || STALL_MS;
    this.now = options.now || Date.now;
    this.active = null;
    // Top-level entries (a file, or a session folder) still being saved.
    this.finalizing = new Set();
    this.lastResult = null;
  }
  available() {
    return process.platform === "darwin" && fs.existsSync(this.binary);
  }
  status() {
    const active = this.active;
    return active
      ? {
          recording: true,
          stopping: active.stopping,
          startedAt: active.startedAt,
          name: active.name,
          bytes: this.size(active.file) + this.size(active.cleanFile) + this.cameraBytes(active),
          // "verifying" until the file is seen growing, then "ok"; "stalled" when it stops.
          health: active.health,
          fellBack: active.fellBack,
          quality: active.quality,
          camera: active.camera
            ? { recording: !!active.camera.file, error: active.camera.error || null }
            : null,
          clean: active.cleanFile ? !active.cleanError : null,
          finalizing: this.finalizing.size > 0,
          last: this.lastResult,
        }
      : { recording: false, finalizing: this.finalizing.size > 0, last: this.lastResult };
  }
  size(file) {
    if (!file) return 0;
    try {
      return fs.statSync(file).size;
    } catch {
      return 0;
    }
  }
  cameraBytes(active) {
    if (!active?.camera?.file || !this.camera) return 0;
    try {
      return this.camera.bytes() || 0;
    } catch {
      return 0;
    }
  }
  sources({ timeoutMs = SOURCES_TIMEOUT_MS } = {}) {
    return new Promise((resolve, reject) => {
      const child = this.spawn(this.binary, ["--list"], { stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      let timedOut = false;
      // ScreenCaptureKit can hang (e.g. a stuck permission prompt); never let
      // the source picker wait forever or leave the helper behind.
      const timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill("SIGKILL");
        } catch {}
        reject(new Error("Listing screens timed out"));
      }, timeoutMs);
      child.stdout.on("data", (chunk) => (out += chunk));
      child.stderr.on("data", () => {});
      child.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on("close", () => {
        clearTimeout(timer);
        if (timedOut) return;
        const line = out.trim().split("\n").pop();
        try {
          const data = JSON.parse(line);
          if (data.event === "error")
            reject(Object.assign(new Error(data.message), { code: data.code }));
          else resolve({ displays: data.displays || [], windows: data.windows || [] });
        } catch {
          reject(new Error("Could not list screens"));
        }
      });
    });
  }
  async start({
    source = { type: "display" },
    systemAudio = true,
    microphone = true,
    quality = "long",
    camera = false,
    // CGWindowID of the camera bubble; with it, a second copy of the display is
    // recorded without the bubble. Display recordings only.
    excludeWindowId = null,
    fellBack = false,
  } = {}) {
    if (this.active) throw new Error("A screen recording is already running");
    if (camera && !this.camera) throw new Error("The camera isn't available");
    fs.mkdirSync(this.directory, { recursive: true });
    if (this.freeBytes(this.directory) < MIN_FREE_TO_START)
      throw Object.assign(new Error("Less than 2 GB of disk space is free"), { code: "disk" });
    const q = normalizeQuality(quality);
    const name = timestampName(new Date());
    // With the camera, everything for this take goes into one folder.
    const folder = camera ? path.join(this.directory, name) : null;
    if (folder) fs.mkdirSync(folder, { recursive: true });
    const file = folder
      ? path.join(folder, `${SESSION_FILES.screen}.mov`)
      : path.join(this.directory, `${name}.mov`);
    const cleanFile =
      folder && source.type !== "window" && Number.isInteger(excludeWindowId)
        ? path.join(folder, `${SESSION_FILES.clean}.mov`)
        : null;
    const args = [file];
    if (source.type === "window" && Number.isInteger(source.id))
      args.push("--window", String(source.id));
    else if (Number.isInteger(source.id)) args.push("--display", String(source.id));
    if (systemAudio) args.push("--system-audio");
    if (microphone) args.push("--microphone");
    args.push(...helperArgs(q));
    if (cleanFile) args.push("--clean-output", cleanFile, "--exclude-window", String(excludeWindowId));
    const audioTracks = (systemAudio ? 1 : 0) + (microphone ? 1 : 0);

    let resolveStart, rejectStart, resolveDone;
    const started = new Promise((resolve, reject) => {
      resolveStart = resolve;
      rejectStart = reject;
    });
    const done = new Promise((resolve) => (resolveDone = resolve));
    const active = {
      name,
      file,
      folder,
      entry: folder || file,
      cleanFile,
      cleanError: null,
      audioTracks,
      microphone,
      quality: { preset: q.preset, fps: q.fps },
      startedAt: Date.now(),
      stopping: false,
      done,
      error: null,
      code: null,
      reason: null,
      duration: 0,
      hasVideo: true,
      clean: false,
      video: null,
      camera: camera ? { file: null, error: null, startOffsetMs: null, info: null } : null,
      cameraStarting: null,
      health: "verifying",
      fellBack,
      fallbackDisplay: null,
      requestedBy: null,
    };
    this.active = active;
    const release = this.keepAwake();
    let settled = false,
      pending = "";
    const child = this.spawn(this.binary, args, { stdio: ["pipe", "pipe", "pipe"] });
    active.child = child;
    child.stdout.on("data", (chunk) => {
      pending += chunk.toString();
      let newline;
      while ((newline = pending.indexOf("\n")) >= 0) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        let event;
        try {
          event = JSON.parse(line);
        } catch {
          continue;
        }
        if (event.event === "started" && !settled) {
          settled = true;
          clearTimeout(active.startTimer);
          active.video = {
            width: event.width,
            height: event.height,
            fps: event.fps,
            bitrate: event.bitrate,
          };
          if (active.cleanFile && event.clean === false) active.cleanError ||= "not started";
          if (active.camera) active.cameraStarting = this.startCamera(active);
          this.watchGrowth(active);
          if (active.fellBack) this.onAlert({ source: "screen", reason: "fellBack" });
          resolveStart(this.status());
        }
        if (event.event === "warning" && String(event.code || "").startsWith("clean")) {
          active.cleanError = String(event.message || "The copy without the camera failed").slice(0, 300);
        }
        if (event.event === "error") {
          active.error = String(event.message || "Screen recording failed").slice(0, 500);
          active.code = ["permission", "window-unavailable"].includes(event.code)
            ? event.code
            : "capture";
          if (Number.isInteger(event.displayID)) active.fallbackDisplay = event.displayID;
        }
        if (event.event === "stopped") {
          if (Number.isFinite(event.duration)) active.duration = event.duration;
          active.hasVideo = event.hasVideo !== false;
          active.clean = event.clean === true;
        }
      }
    });
    // Drain stderr so a chatty framework can never block the recorder on a full pipe.
    child.stderr.on("data", () => {});
    child.stdin.on("error", () => {});
    child.on("error", (error) => {
      active.error = error.message;
    });
    child.on("close", () => {
      clearTimeout(active.startTimer);
      clearTimeout(active.stopTimer);
      clearInterval(active.diskTimer);
      clearInterval(active.healthTimer);
      if (!settled) {
        release();
        if (this.active === active) this.active = null;
        settled = true;
        if (active.folder) fs.rmSync(active.folder, { recursive: true, force: true });
        else fs.rmSync(file, { force: true });
        resolveDone(null);
        // The chosen window was off screen: record the display it was on instead.
        if (active.code === "window-unavailable" && source.type === "window" && !active.stopping) {
          const display = Number.isInteger(active.fallbackDisplay)
            ? { type: "display", id: active.fallbackDisplay }
            : { type: "display" };
          this.start({
            source: display,
            systemAudio,
            microphone,
            quality: q,
            camera,
            excludeWindowId,
            fellBack: true,
          }).then(resolveStart, rejectStart);
          return;
        }
        const error = active.error || "Screen recording stopped before it started";
        if (active.code !== "permission")
          this.onAlert({ source: "screen", reason: "startFailed", message: error });
        rejectStart(Object.assign(new Error(error), { code: active.code }));
        return;
      }
      // The screen helper has exited (asked to, or not): the camera stops with
      // it. From here until the files are saved this take counts as finalizing,
      // which also holds app quit.
      if (this.active === active) this.active = null;
      this.finalizing.add(active.entry);
      (active.camera ? this.stopCamera(active).then(() => this.finish(active)) : this.finish(active))
        .then((result) => {
          release();
          if (active.requestedBy !== "user")
            this.onAlert({
              source: "screen",
              reason: active.reason === "disk" ? "disk" : "failed",
              message: active.error || undefined,
            });
          resolveDone(result);
        });
    });
    active.startTimer = setTimeout(() => {
      active.error ||= "Screen recording did not start. Check the Screen Recording permission.";
      child.kill("SIGKILL");
    }, 30000);
    active.diskTimer = setInterval(() => {
      try {
        if (this.freeBytes(this.directory) < MIN_FREE_WHILE_RECORDING) {
          active.reason = "disk";
          this.stop({ requestedBy: "disk" }).catch(() => {});
        }
      } catch {}
    }, DISK_CHECK_MS);
    return started;
  }
  // Starts the camera file once the screen is recording. A camera failure is
  // raised as an alert but never stops the screen recording.
  async startCamera(active) {
    const base = path.join(active.folder, SESSION_FILES.camera);
    const startedAt = this.now();
    try {
      const info = await this.camera.start({
        file: base,
        // The microphone goes into the camera file too, so it can be lined up
        // with the screen recording by its audio.
        audio: active.microphone,
        onError: (message) => this.cameraFailed(active, message),
      });
      if (active.stopping || this.active !== active) {
        // Stopped while the camera was still starting.
        active.camera.file = info?.file || null;
        return;
      }
      active.camera.file = info?.file || null;
      active.camera.info = info || null;
      active.camera.startOffsetMs = Math.max(0, startedAt - active.startedAt);
    } catch (error) {
      this.cameraFailed(active, error?.message || String(error));
    }
  }
  cameraFailed(active, message) {
    if (!active.camera || active.camera.error) return;
    active.camera.error = String(message || "The camera stopped").slice(0, 300);
    if (active.requestedBy === "user") return;
    this.onAlert({ source: "screen", reason: "cameraFailed", message: active.camera.error });
  }
  async stopCamera(active) {
    if (!active.camera) return;
    try {
      await active.cameraStarting;
    } catch {}
    if (!active.camera.file) return;
    try {
      const stopped = await this.camera.stop();
      if (stopped?.file) active.camera.file = stopped.file;
      if (stopped?.error && !active.camera.error) active.camera.error = stopped.error;
    } catch (error) {
      active.camera.error ||= error?.message || String(error);
    }
  }
  // Polls the output files. Video-only recordings of a static screen write no
  // fragments (idle frames are skipped), so they are not stall-checked. The
  // camera writes a chunk every second, so it always is.
  watchGrowth(active) {
    let bytes = this.size(active.file);
    let grewAt = this.now();
    let cameraBytes = 0;
    let cameraGrewAt = this.now();
    let cameraStalled = false;
    active.healthTimer = setInterval(() => {
      if (this.active !== active || active.stopping) return;
      const next = this.size(active.file);
      if (next > bytes) {
        bytes = next;
        grewAt = this.now();
        active.health = "ok";
      } else if (
        active.audioTracks > 0 &&
        this.now() - grewAt >= this.stallMs &&
        active.health !== "stalled"
      ) {
        active.health = "stalled";
        this.onAlert({ source: "screen", reason: "stalled" });
      }
      if (active.camera?.file && !active.camera.error) {
        const camera = this.cameraBytes(active);
        if (camera > cameraBytes) {
          cameraBytes = camera;
          cameraGrewAt = this.now();
          cameraStalled = false;
        } else if (!cameraStalled && this.now() - cameraGrewAt >= this.stallMs) {
          cameraStalled = true;
          this.onAlert({ source: "screen", reason: "cameraStalled" });
        }
      }
    }, this.healthCheckMs);
    active.healthTimer.unref?.();
  }
  async stop({ requestedBy = "user" } = {}) {
    const active = this.active;
    if (!active) throw new Error("No screen recording is running");
    if (!active.stopping) {
      active.requestedBy ||= requestedBy;
      active.stopping = true;
      active.child.stdin.write("stop\n");
      active.stopTimer = setTimeout(() => active.child.kill("SIGKILL"), 60000);
    }
    return active.done;
  }
  // Mixes the recording down to a single-audio-track .mp4. Any failure keeps
  // the .mov, which is already a complete, playable recording.
  async finish(active) {
    const result = {
      name: active.name,
      file: active.file,
      folder: active.folder,
      duration: active.duration,
      error: active.error,
      reason: active.reason,
    };
    this.finalizing.add(active.entry);
    try {
      if (!active.hasVideo || !this.size(active.file)) {
        fs.rmSync(active.file, { force: true });
        result.file = null;
        result.error ||= "Nothing was captured";
      } else {
        result.file = await this.toMp4(active.file, (output) =>
          finalizeArgs(active.file, output, active.audioTracks)
        ).catch((error) => {
          result.convertError = error.message;
          return active.file;
        });
      }
      if (active.folder) await this.finishSession(active, result);
    } finally {
      this.finalizing.delete(active.entry);
    }
    this.lastResult = result;
    return result;
  }
  // Converts `input` (.mov/.webm) to an .mp4 beside it, then removes the input.
  // Throws, leaving the input in place, if anything goes wrong.
  async toMp4(input, argsFor) {
    const output = input.replace(/\.(mov|mp4|webm)$/, ".mp4");
    const target = output === input ? input.replace(/\.mp4$/, ".remux.mp4") : output;
    try {
      if (this.freeBytes(this.directory) < this.size(input) + 256 * 1024 ** 2)
        throw new Error("Not enough disk space to convert");
      await this.convert(argsFor(target));
      if (!this.size(target)) throw new Error("Conversion produced no file");
      if (target === output) fs.rmSync(input, { force: true });
      else fs.renameSync(target, output);
      return output;
    } catch (error) {
      fs.rmSync(target, { force: true });
      throw error;
    }
  }
  async finishSession(active, result) {
    const files = {};
    if (result.file) files.screen = path.basename(result.file);
    if (active.cleanFile) {
      if (active.clean && this.size(active.cleanFile)) {
        const clean = await this.toMp4(active.cleanFile, (output) =>
          remuxArgs(active.cleanFile, output, { hevc: true })
        ).catch(() => active.cleanFile);
        files.clean = path.basename(clean);
      } else {
        fs.rmSync(active.cleanFile, { force: true });
        result.cleanError = active.cleanError || "The copy without the camera wasn't saved";
      }
    }
    const camera = active.camera;
    if (camera?.file && this.size(camera.file)) {
      // MediaRecorder writes fragmented MP4 (or WebM); remux MP4 into a regular file.
      const final = camera.file.endsWith(".mp4")
        ? await this.toMp4(camera.file, (output) => remuxArgs(camera.file, output)).catch(
            () => camera.file
          )
        : camera.file;
      files.camera = path.basename(final);
    } else if (camera) {
      if (camera.file) fs.rmSync(camera.file, { force: true });
      result.cameraError = camera.error || "The camera recorded nothing";
    }
    if (camera?.error && !result.cameraError) result.cameraError = camera.error;
    result.files = files;
    if (!Object.keys(files).length) {
      fs.rmSync(active.folder, { recursive: true, force: true });
      result.folder = null;
      return;
    }
    const manifest = {
      name: active.name,
      startedAt: new Date(active.startedAt).toISOString(),
      duration: active.duration,
      quality: active.quality,
      screen: files.screen ? { file: files.screen, ...active.video } : null,
      screenWithoutCamera: files.clean ? { file: files.clean } : null,
      camera: files.camera
        ? {
            file: files.camera,
            // Roughly when the camera file starts relative to the screen file;
            // both carry the microphone, so align on the audio for exact sync.
            startOffsetMs: camera.startOffsetMs,
            label: camera.info?.label || null,
            width: camera.info?.width || null,
            height: camera.info?.height || null,
          }
        : null,
    };
    try {
      fs.writeFileSync(
        path.join(active.folder, SESSION_FILES.manifest),
        JSON.stringify(manifest, null, 2)
      );
    } catch {}
  }
  videosIn(folder) {
    try {
      return fs
        .readdirSync(folder)
        .filter(
          (name) => VIDEO_EXTENSIONS.has(path.extname(name).toLowerCase()) && !name.startsWith(".")
        )
        .flatMap((name) => {
          try {
            const stats = fs.statSync(path.join(folder, name));
            return stats.isFile() ? [{ name, bytes: stats.size, modifiedAt: stats.mtimeMs }] : [];
          } catch {
            return [];
          }
        })
        .sort((a, b) => sessionRank(a.name) - sessionRank(b.name) || a.name.localeCompare(b.name));
    } catch {
      return [];
    }
  }
  list() {
    let names = [];
    try {
      names = fs.readdirSync(this.directory);
    } catch {
      return [];
    }
    const busy = new Set([this.active?.entry, ...this.finalizing].filter(Boolean));
    return names
      .filter((name) => !name.startsWith("."))
      .map((name) => path.join(this.directory, name))
      .filter((entry) => !busy.has(entry))
      .flatMap((entry) => {
        try {
          const stats = fs.statSync(entry);
          const name = path.basename(entry);
          if (stats.isDirectory()) {
            const files = this.videosIn(entry);
            if (!files.length) return [];
            return [
              {
                name,
                bytes: files.reduce((sum, file) => sum + file.bytes, 0),
                modifiedAt: Math.max(...files.map((file) => file.modifiedAt)),
                files,
              },
            ];
          }
          if (!stats.isFile() || !VIDEO_EXTENSIONS.has(path.extname(name).toLowerCase())) return [];
          return [{ name, bytes: stats.size, modifiedAt: stats.mtimeMs }];
        } catch {
          return [];
        }
      })
      .sort((a, b) => b.modifiedAt - a.modifiedAt);
  }
  // Resolves a listed entry (a recording file or a session folder) to its path,
  // refusing anything outside the folder. With `file`, resolves a video inside
  // a session folder.
  resolve(name, file) {
    if (typeof name !== "string" || name !== path.basename(name) || name.startsWith("."))
      throw new Error("Invalid recording");
    const entry = path.join(this.directory, name);
    if (!fs.existsSync(entry)) throw new Error("Recording not found");
    if (entry === this.active?.entry || this.finalizing.has(entry))
      throw new Error("Recording is still being saved");
    const isFolder = fs.statSync(entry).isDirectory();
    if (!isFolder && !VIDEO_EXTENSIONS.has(path.extname(name).toLowerCase()))
      throw new Error("Invalid recording");
    if (file === undefined || file === null) return entry;
    if (!isFolder || typeof file !== "string" || file !== path.basename(file) || file.startsWith("."))
      throw new Error("Invalid recording");
    if (!VIDEO_EXTENSIONS.has(path.extname(file).toLowerCase())) throw new Error("Invalid recording");
    const inner = path.join(entry, file);
    if (!fs.existsSync(inner)) throw new Error("Recording not found");
    return inner;
  }
  // What "Play" opens: the file itself, or a session's screen recording.
  playable(name) {
    const entry = this.resolve(name);
    if (!fs.statSync(entry).isDirectory()) return entry;
    const first = this.videosIn(entry)[0];
    if (!first) throw new Error("Recording not found");
    return path.join(entry, first.name);
  }
}

// Screen first, then the clean copy, then the camera.
function sessionRank(name) {
  const base = path.parse(name).name;
  if (base === SESSION_FILES.screen) return 0;
  if (base === SESSION_FILES.clean) return 1;
  if (base === SESSION_FILES.camera) return 2;
  return 3;
}

module.exports = {
  ScreenRecorder,
  finalizeArgs,
  remuxArgs,
  timestampName,
  MIN_FREE_TO_START,
  SESSION_FILES,
};
