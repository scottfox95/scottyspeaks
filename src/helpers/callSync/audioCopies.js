// Audio on the move: the compact copy that is sent, checksums, and putting a
// received file into a call without ever replacing one that is already there.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");
const { promisify } = require("util");
const { confinedFile } = require("../audioEvidence");
const { audioDuration } = require("../meetingTranscriber");
const run = promisify(execFile);

// A recording's identity on every Mac: its path without the extension, since
// the recorder's .caf becomes .flac on the others.
const KEY = /^(?:take-[a-f0-9-]{36}\/)?[a-zA-Z0-9_-]{1,120}$/;
const SHA = /^[a-f0-9]{64}$/;
const EXTENSIONS = [".caf", ".wav", ".mp3", ".m4a", ".mp4", ".webm", ".ogg", ".flac"];
const SOURCES = ["microphone", "system", "audio"];
const MAX_BYTES = 8 * 1024 ** 3;
// The recorder writes 16 kHz mono 32-bit float.
const CAPTURE_BYTES_PER_SECOND = 64000;

const audioKey = (file) => file.slice(0, file.length - path.extname(file).length);
const entryKey = (entry) => entry.syncKey || audioKey(entry.file);

async function sha256File(file) {
  const digest = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 1024 * 1024 }))
    digest.update(chunk);
  return digest.digest("hex");
}

function cleanManifest(value) {
  if (!Array.isArray(value) || value.length > 256) throw new Error("Invalid audio list");
  const seen = new Set();
  return value.map((entry) => {
    const clean = {
      key: entry?.key,
      ext: entry?.ext,
      source: entry?.source,
      offset: entry?.offset,
      size: entry?.size,
      sha256: entry?.sha256,
    };
    if (
      typeof clean.key !== "string" ||
      !KEY.test(clean.key) ||
      /(^|\/)(playback|trim|work)-/.test(clean.key) ||
      seen.has(clean.key) ||
      !EXTENSIONS.includes(clean.ext) ||
      !SOURCES.includes(clean.source) ||
      !Number.isFinite(clean.offset) ||
      clean.offset < 0 ||
      clean.offset > 21600 ||
      !Number.isSafeInteger(clean.size) ||
      clean.size <= 0 ||
      clean.size > MAX_BYTES ||
      typeof clean.sha256 !== "string" ||
      !SHA.test(clean.sha256)
    )
      throw new Error("Invalid audio entry");
    seen.add(clean.key);
    return clean;
  });
}

class AudioCopies {
  constructor({ store, files }) {
    this.store = store;
    this.files = files;
    this.preparing = new Map();
  }
  // Entries whose audio is on disk.
  present(item) {
    return (item.audio || []).filter((entry) => {
      try {
        return fs.statSync(confinedFile(this.store.directory(item.id), entry.file)).size > 0;
      } catch {
        return false;
      }
    });
  }
  // What is known about an entry's sent copy, while its file is unchanged.
  known(id, entry) {
    const record = this.files.state.audio[id]?.[entry.file];
    if (!record) return null;
    try {
      const stat = fs.statSync(confinedFile(this.store.directory(id), entry.file));
      return record.bytes === stat.size && record.mtime === stat.mtimeMs ? record : null;
    } catch {
      return null;
    }
  }
  // The library's entry holding exactly this audio, if there is one.
  find(id, { key, sha256 }) {
    if (!this.files.state.audio[id] || !this.store.index.ids.includes(id)) return undefined;
    try {
      return this.store
        .get(id)
        .audio.find(
          (entry) => entryKey(entry) === key && this.known(id, entry)?.sha256 === sha256
        );
    } catch {
      return undefined;
    }
  }
  // The file that is sent for an entry, if it exists right now.
  path(id, entry) {
    const known = this.known(id, entry);
    const source = path.join(this.store.directory(id), entry.file);
    return known && record(known, source, this.compactPath(id, entryKey(entry)));
  }
  compactPath(id, key) {
    return this.files.path("outgoing", id, `${key.replace("/", "_")}.flac`);
  }
  // An entry's line in the audio list, without making its copy again.
  async manifest(id, entry) {
    const record = this.known(id, entry);
    return record ? this.line(entry, record) : (await this.prepare(id, entry)).manifest;
  }
  line(entry, { ext, size, sha256 }) {
    const { source, offset } = entry;
    return { key: entryKey(entry), ext, source, offset: offset || 0, size, sha256 };
  }
  // Audio that just arrived is already checksummed.
  remember(id, entry, { ext, size, sha256 }) {
    const stat = fs.statSync(path.join(this.store.directory(id), entry.file));
    (this.files.state.audio[id] ||= {})[entry.file] = {
      bytes: stat.size,
      mtime: stat.mtimeMs,
      ext,
      size,
      sha256,
    };
  }
  // { path, manifest } for the copy of one entry that is sent to other devices.
  async prepare(id, entry) {
    const lock = `${id}/${entry.file}`;
    if (!this.preparing.has(lock))
      this.preparing.set(
        lock,
        this.prepareOnce(id, entry).finally(() => this.preparing.delete(lock))
      );
    return this.preparing.get(lock);
  }
  async prepareOnce(id, entry) {
    const source = confinedFile(this.store.directory(id), entry.file);
    const stat = fs.statSync(source);
    const key = entryKey(entry);
    const compact = this.compactPath(id, key);
    const known = this.files.state.audio[id]?.[entry.file];
    const current = known && known.bytes === stat.size && known.mtime === stat.mtimeMs;
    const result = (file, record) => ({
      path: file,
      manifest: this.line(entry, record),
    });
    if (current) {
      const file = record(known, source, compact);
      if (file) return result(file, known);
    }
    const extension = path.extname(entry.file).toLowerCase();
    let file = source;
    if ([".caf", ".wav"].includes(extension) && (await this.compress(source, compact, key, stat)))
      file = compact;
    const next = {
      bytes: stat.size,
      mtime: stat.mtimeMs,
      ext: file === compact ? ".flac" : extension,
      size: fs.statSync(file).size,
      sha256: await sha256File(file),
    };
    // A call deleted while its copy was being made must leave nothing behind.
    if (!this.store.index.ids.includes(id)) {
      fs.rmSync(this.files.path("outgoing", id), { recursive: true, force: true });
      throw new Error("Call no longer exists");
    }
    (this.files.state.audio[id] ||= {})[entry.file] = next;
    this.files.saveState();
    return result(file, next);
  }
  // True when a complete FLAC was written. Anything doubtful (a damaged or
  // unfinished file, a length that doesn't match) sends the original instead.
  async compress(source, output, key, stat) {
    fs.mkdirSync(path.dirname(output), { recursive: true, mode: 0o700 });
    const temporary = `${output}.${crypto.randomUUID()}.tmp.flac`;
    try {
      await run(
        require("ffmpeg-static").replace("app.asar/", "app.asar.unpacked/"),
        ["-hide_banner", "-loglevel", "error", "-nostdin", "-i", source, "-map", "0:a:0"].concat([
          "-c:a",
          "flac",
          "-sample_fmt",
          "s16",
          "-compression_level",
          "8",
          temporary,
        ]),
        { timeout: 900000, maxBuffer: 512 * 1024 }
      );
      const length = await audioDuration(temporary);
      const expected =
        path.extname(source) === ".caf" && key.startsWith("take-")
          ? stat.size / CAPTURE_BYTES_PER_SECOND
          : await audioDuration(source);
      if (Math.abs(length - expected) > Math.max(1, expected * 0.01)) return false;
      if (fs.statSync(temporary).size >= stat.size) return false;
      fs.chmodSync(temporary, 0o600);
      fs.renameSync(temporary, output);
      return true;
    } catch {
      return false;
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  }
  // Moves a verified download into a call's folder and returns its audio entry.
  // An existing file is never replaced: identical content is reused, different
  // content gets a new name. `shared`: another entry still needs this download
  // (two silent tracks are the same file), so it is copied, not moved.
  place(directory, manifest, verified, shared = false) {
    let relative = `${manifest.key}${manifest.ext}`;
    const parent = path.dirname(path.join(directory, relative));
    fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
    if (!fs.lstatSync(parent).isDirectory() || fs.realpathSync(parent) !== parent)
      throw new Error("Invalid call directory");
    // Only a crash between moving a file and saving the call leaves one here.
    const taken = () => {
      const file = path.join(directory, relative);
      return fs.existsSync(file) && sha256Sync(file) !== manifest.sha256;
    };
    if (taken()) relative = `${manifest.key}-${manifest.sha256.slice(0, 12)}${manifest.ext}`;
    if (taken()) throw new Error("Audio file already exists");
    const destination = path.join(directory, relative);
    if (!fs.existsSync(destination)) {
      fs.chmodSync(verified, 0o600);
      if (shared)
        fs.copyFileSync(
          verified,
          destination,
          fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE
        );
      else fs.renameSync(verified, destination);
    } else if (!shared) fs.rmSync(verified, { force: true });
    return {
      file: relative,
      source: manifest.source,
      offset: manifest.offset,
      synced: true,
      ...(audioKey(relative) !== manifest.key ? { syncKey: manifest.key } : {}),
    };
  }
}

function sha256Sync(file) {
  const digest = crypto.createHash("sha256");
  const buffer = Buffer.alloc(4 * 1024 * 1024);
  const fd = fs.openSync(file, "r");
  try {
    for (let read; (read = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0; )
      digest.update(buffer.subarray(0, read));
  } finally {
    fs.closeSync(fd);
  }
  return digest.digest("hex");
}

// Where the prepared copy for a remembered checksum is, or null if it's gone.
function record(known, source, compact) {
  const file = known.ext === path.extname(source).toLowerCase() ? source : compact;
  try {
    return fs.statSync(file).size === known.size ? file : null;
  } catch {
    return null;
  }
}

module.exports = { AudioCopies, entryKey, cleanManifest, sha256File, SHA, KEY };
