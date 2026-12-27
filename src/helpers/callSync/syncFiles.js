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
  // Dates sharingRule.js compares calls with. Null: doesn't apply.
  askedUntil: null, // a work Mac kept every call it had no answer about until then
  workUntil: null, // this was a work Mac until then
  hubAddress: "",
  port: DEFAULT_PORT,
  // Hub only: the folder Echad picks files up from. Empty: nothing can be given.
  echadFolder: "",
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
    const known = fs.existsSync(this.path("config.json"));
    const saved = readJson(this.path("config.json"), () => ({}));
    this.config = {
      ...DEFAULT_CONFIG,
      deviceName: os.hostname().replace(/\.local$/i, "").slice(0, 60) || "Mac",
      ...saved,
    };
    // Settings from before the "work or mine?" question was removed, or that
    // can't be read: what was never answered stays here.
    if (known && saved.askedUntil === undefined && saved.workMac !== false)
      this.setConfig({ askedUntil: new Date().toISOString() });
    // calls:   id -> what was last sent or fetched, to merge against
    // policy:  this Mac's links and the other devices, as last told by the hub
    // deleted: id -> when it was deleted here, so it is never fetched again
    // audio:   id -> file -> checksum of the copy that is sent
    // relay:   the hub's record of calls passing through (relay.js)
    // given:   id -> when it was last given to Echad from here, and a checksum
    // echadSaved: the same on the hub, for the files it saved
    this.state = {
      epoch: crypto.randomUUID(),
      calls: {},
      deleted: {},
      audio: {},
      ...readJson(this.path("state.json"), () => ({})),
    };
    // Hub only: paired devices, and who sends to whom (links.js).
    const { list, links } = readJson(this.path("devices.json"), () => ({}));
    this.devices = list || [];
    this.links = links || [];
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
    atomicJson(this.path("devices.json"), { list: this.devices, links: this.links });
  }
  // The hub's record of this call goes, but its owner had taken it back, so the
  // hub's overview goes on not naming it. The caller saves.
  rememberTakenBack(id) {
    (this.state.takenBack ||= {})[id] = true;
  }
  // This Mac stops being the hub: nothing is passed on from here any more.
  dropHeld() {
    for (const [id, entry] of Object.entries(this.state.relay || {}))
      if (entry.stopped) this.rememberTakenBack(id);
    delete this.state.relay;
    this.state.epoch = crypto.randomUUID();
    this.saveState();
    this.clearHeld();
  }
  clearHeld() {
    for (const name of ["held", "playing"])
      fs.rmSync(this.path(name), { recursive: true, force: true });
  }
  // how: "leave" lets the hub finish delivering it, "stop" takes it back.
  markDeleted(id, how) {
    this.state.deleted[id] = new Date().toISOString();
    const { offered, sent, origin } = this.state.calls[id] || {};
    if (offered || (sent && how === "stop")) (this.state.deletedOwn ||= {})[id] = how;
    // A copy from elsewhere: the hub is told it's gone, and stops listing it here.
    if (origin) (this.state.deletedCopies ||= {})[id] = true;
    delete this.state.calls[id];
    delete this.state.audio[id];
    delete this.state.given?.[id];
    this.saveState();
    fs.rmSync(this.path("outgoing", id), { recursive: true, force: true });
  }
  // Partial transfers nobody resumed, and prepared copies nobody fetched lately.
  // Both can be made again; the recordings themselves live in call-notes.
  // needed(id): copies a Mac is still to fetch from this hub, which stay.
  sweep({
    now = Date.now(),
    incomingMs = 30 * 86400e3,
    outgoingMs = 7 * 86400e3,
    needed = () => false,
  } = {}) {
    const remove = (file, age) => {
      try {
        if (now - fs.statSync(file).mtimeMs > age) fs.rmSync(file, { force: true });
      } catch {}
    };
    for (const name of fs.readdirSync(this.path("incoming")))
      remove(this.incoming(name), incomingMs);
    for (const id of fs.readdirSync(this.path("outgoing"))) {
      if (needed(id)) continue;
      const directory = this.path("outgoing", id);
      try {
        for (const name of fs.readdirSync(directory)) remove(path.join(directory, name), outgoingMs);
        if (!fs.readdirSync(directory).length) fs.rmdirSync(directory);
      } catch {}
    }
  }
}

module.exports = { SyncFiles, DEFAULT_PORT };
