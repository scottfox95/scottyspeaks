// Sync settings and bookkeeping on disk, under userData/call-sync.
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { atomicJson } = require("../meetingStore");

const DEFAULT_PORT = 47832;
const DEFAULT_CONFIG = {
  mode: "off", // "off" | "hub" | "member"
  on: false,
  // null until the person says whose Mac this is; treated as a work Mac.
  workMac: null,
  workName: "",
  // Calls recorded before this moment stay put unless sent one at a time.
  sendFrom: null,
  hubAddress: "",
  port: DEFAULT_PORT,
};

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback();
  try {
    const value = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Not an object");
    return value;
  } catch {
    // Never run on guessed settings: set the file aside and start switched off.
    try {
      fs.renameSync(file, `${file}.corrupt-${Date.now()}`);
    } catch {}
    return fallback();
  }
}

class SyncFiles {
  constructor(root) {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    this.root = fs.realpathSync(root);
    for (const name of ["incoming", "outgoing"])
      fs.mkdirSync(path.join(this.root, name), { recursive: true, mode: 0o700 });
    this.config = {
      ...DEFAULT_CONFIG,
      deviceName: os.hostname().replace(/\.local$/i, "").slice(0, 60) || "Mac",
      ...readJson(this.path("config.json"), () => ({})),
    };
    // calls:   id -> what was last agreed with the hub (member) or its version (hub)
    // deleted: id -> when it was deleted here, so it is never fetched again
    // audio:   id -> file -> checksum of the copy that is sent
    this.state = {
      epoch: crypto.randomUUID(),
      calls: {},
      deleted: {},
      audio: {},
      ...readJson(this.path("state.json"), () => ({})),
    };
    this.devices = readJson(this.path("devices.json"), () => ({ list: [] })).list || [];
  }
  path(...parts) {
    return path.join(this.root, ...parts);
  }
  incoming(name) {
    return this.path("incoming", name);
  }
  setConfig(patch) {
    this.config = { ...this.config, ...patch };
    atomicJson(this.path("config.json"), this.config);
    return this.config;
  }
  saveState() {
    atomicJson(this.path("state.json"), this.state);
  }
  saveDevices() {
    atomicJson(this.path("devices.json"), { list: this.devices });
  }
  markDeleted(id) {
    this.state.deleted[id] = new Date().toISOString();
    delete this.state.calls[id];
    delete this.state.audio[id];
    this.saveState();
    fs.rmSync(this.path("outgoing", id), { recursive: true, force: true });
  }
  // Partial transfers nobody resumed, and prepared copies nobody fetched lately.
  // Both can be made again; the recordings themselves live in call-notes.
  sweep({ now = Date.now(), incomingMs = 30 * 86400e3, outgoingMs = 7 * 86400e3 } = {}) {
    const remove = (file, age) => {
      try {
        if (now - fs.statSync(file).mtimeMs > age) fs.rmSync(file, { force: true });
      } catch {}
    };
    for (const name of fs.readdirSync(this.path("incoming")))
      remove(this.incoming(name), incomingMs);
    for (const id of fs.readdirSync(this.path("outgoing"))) {
      const directory = this.path("outgoing", id);
      try {
        for (const name of fs.readdirSync(directory)) remove(path.join(directory, name), outgoingMs);
        if (!fs.readdirSync(directory).length) fs.rmdirSync(directory);
      } catch {}
    }
  }
}

module.exports = { SyncFiles, DEFAULT_PORT };
