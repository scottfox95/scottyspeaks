// The hub: a small HTTP server on this Mac's Tailscale address. It passes calls
// between devices along the "who sends to whom" links. Every request except the
// phone page itself and pairing needs a paired device's token, and every answer
// about a call is checked against the links again (relay.js). A call that isn't
// meant for a device looks exactly like one that doesn't exist.
//
// This Mac's own library is just another sender and receiver (links.js: HUB),
// and goes through the same requests with a token that lives in memory.
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { ID, cleanDocument, cleanPrint, hash, transcriptText } = require("./callDocument");
const { cleanManifest, SHA } = require("./audioCopies");
const { Relay } = require("./relay");
const { HeldFiles } = require("./heldFiles");
const { HUB } = require("./links");
const { speakerLabels } = require("../../utils/meetingSpeakers.mjs");
const { isTailnetAddress } = require("./tailnet");
const { renderPhonePage } = require("./phonePage");
const { cleanGift, saveGift } = require("./echadFile");

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_MINUTES = 10;
const CODE_TRIES = 5;
const MAX_JSON = 64 * 1024 * 1024;
const MAX_CHUNK = 16 * 1024 * 1024;
const MAX_GIFT = 16 * 1024 * 1024;
const MIN_FREE = 2 * 1024 ** 3;
const PLAYABLE_MS = 3600 * 1000;
const COOKIE = "ss_calls";

class HttpError extends Error {
  constructor(status, code, extra = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}
const notFound = () => new HttpError(404, "notFound");
const newCode = () =>
  Array.from({ length: 8 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join("");
const normalizeCode = (value) =>
  String(value || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 32);
const same = (a, b) => {
  const left = Buffer.from(hash(a));
  const right = Buffer.from(hash(b));
  return crypto.timingSafeEqual(left, right);
};

class SyncHub {
  constructor({
    files,
    copies,
    store,
    audioEvidence,
    key,
    isRecording = () => false,
    strings = () => ({}),
    onChange = () => {},
    onArrived = () => {},
    allowAddress = isTailnetAddress,
    freeBytes = (directory) => {
      const stats = fs.statfsSync(directory);
      return stats.bavail * stats.bsize;
    },
    now = Date.now,
  }) {
    Object.assign(this, { files, copies, store, audioEvidence, isRecording, strings });
    Object.assign(this, { onChange, onArrived, allowAddress, freeBytes, now });
    this.held = new HeldFiles({ root: files.path("held"), key });
    this.relay = new Relay({
      files,
      held: this.held,
      inLibrary: (id, audio) => !!copies.find(id, audio),
    });
    this.server = null;
    this.pairing = null;
    this.uploading = new Set();
    this.connected = new Map(); // socket -> device id
    this.texts = new Map(); // call id -> what the phone list and search need
    this.playable = new Map();
    this.token = crypto.randomBytes(32).toString("base64url");
    this.self = { id: HUB, kind: "mac", tokenHash: hash(this.token) };
  }
  async start(host, port) {
    this.clearPlayable();
    this.relay.tidyAll();
    const server = http.createServer((request, response) => {
      this.handle(request, response).catch(() => response.destroy());
    });
    server.requestTimeout = 15 * 60 * 1000;
    server.maxHeadersCount = 50;
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, resolve);
    });
    server.on("error", () => {});
    this.server = server;
    this.sweeper = setInterval(() => this.clearPlayable(PLAYABLE_MS), 5 * 60000);
    this.sweeper.unref?.();
    return server.address();
  }
  async stop() {
    const server = this.server;
    this.server = null;
    this.pairing = null;
    clearInterval(this.sweeper);
    if (!server) return;
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
    this.clearPlayable();
  }

  // ---- pairing -----------------------------------------------------------
  createCode(kind, { minutes = CODE_MINUTES } = {}) {
    if (!["mac", "phone"].includes(kind)) throw new Error("Invalid device type");
    this.pairing = { kind, code: newCode(), tries: 0, expiresAt: this.now() + minutes * 60000 };
    return { kind, code: this.pairing.code, expiresAt: this.pairing.expiresAt };
  }
  cancelCode() {
    this.pairing = null;
  }
  activeCode() {
    if (this.pairing && this.now() >= this.pairing.expiresAt) this.pairing = null;
    return this.pairing;
  }
  // A new device starts with no links: it can't send or see anything yet.
  pair(kind, code, name, work) {
    const active = this.activeCode();
    if (!active || active.kind !== kind) throw new HttpError(403, "codeInvalid");
    if (!same(normalizeCode(code), active.code)) {
      if (++active.tries >= CODE_TRIES) this.pairing = null;
      throw new HttpError(403, "codeInvalid");
    }
    this.pairing = null;
    const token = crypto.randomBytes(32).toString("base64url");
    const device = {
      id: crypto.randomUUID(),
      kind,
      name: String(name || "").slice(0, 60) || (kind === "phone" ? "Phone" : "Mac"),
      tokenHash: hash(token),
      // Whether that Mac says it is a work Mac; undefined until it does.
      ...(typeof work === "boolean" ? { work } : {}),
      pairedAt: new Date(this.now()).toISOString(),
      lastSeenAt: new Date(this.now()).toISOString(),
    };
    this.files.devices.push(device);
    this.files.saveDevices();
    this.onChange();
    return { device, token };
  }
  removeDevice(id) {
    if (!this.files.devices.some((device) => device.id === id)) return;
    this.files.devices = this.files.devices.filter((device) => device.id !== id);
    this.files.links = this.files.links.filter((link) => link.from !== id && link.to !== id);
    this.files.saveDevices();
    this.cut([id]);
    this.relay.forgetDevice(id);
    this.clearPlayable(PLAYABLE_MS);
  }
  // Ends whatever these devices are sending or fetching right now.
  cut(ids) {
    for (const [socket, owner] of this.connected) if (ids.includes(owner)) socket.destroy();
  }
  // Copies made before their Mac was marked as a work Mac don't say so. The hub
  // remembers it for them, also once that Mac is relabelled or removed.
  rememberAtWork(from) {
    const known = (this.files.state.atWork ||= {});
    const more = Object.entries(this.relay.entries).filter(
      ([id, entry]) => entry.origin === from && known[id] !== true
    );
    if (!more.length) return;
    for (const [id] of more) known[id] = true;
    this.files.saveState();
  }
  // A Mac says whose it is with every check. What a work Mac was sending without
  // anyone having been told that every call goes, stops until someone is.
  setWork(device, work) {
    if (device === this.self) return;
    if (work) this.rememberAtWork(device.id);
    const untold = work
      ? this.files.links.filter((link) => link.from === device.id && !link.work)
      : [];
    if (device.work === work && !untold.length) return;
    device.work = work;
    this.files.links = this.files.links.filter((link) => !untold.includes(link));
    this.files.saveDevices();
    if (untold.length) {
      this.cut(untold.map((link) => link.to));
      this.relay.tidyAll();
      this.clearPlayable(PLAYABLE_MS);
    }
    this.onChange();
  }
  // Turns one direction between two devices on or off. told: the person was
  // told that every call recorded on that work Mac goes.
  setLink({ from, to, on, earlier, told }) {
    const sender = this.relay.device(from);
    if (sender?.kind !== "mac" || !this.relay.device(to) || from === to)
      throw new Error("Invalid devices");
    // A Mac that hasn't said yet counts as a work Mac.
    if (on === true && from !== HUB && sender.work !== false && told !== true)
      throw new Error("callSync.errors.workLink");
    this.files.links = this.files.links.filter((link) => link.from !== from || link.to !== to);
    if (on === true)
      this.files.links.push({
        from,
        to,
        since: new Date(this.now()).toISOString(),
        earlier: earlier === true,
        ...(told === true ? { work: true } : {}),
      });
    this.files.saveDevices();
    if (on !== true) this.cut([to]);
    this.relay.tidyAll();
    this.clearPlayable(PLAYABLE_MS);
  }
  authenticate(request, kind) {
    const bearer = /^Bearer ([\w-]{20,100})$/.exec(request.headers.authorization || "")?.[1];
    const cookie = new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]{20,100})(?:;|$)`).exec(
      request.headers.cookie || ""
    )?.[1];
    const token = kind === "phone" ? cookie : bearer;
    const digest = token ? hash(token) : "";
    const device = [this.self, ...this.files.devices].find(
      (entry) => entry.kind === kind && digest && same(entry.tokenHash, digest)
    );
    if (!device) throw new HttpError(401, "notPaired");
    const { socket } = request;
    if (!this.connected.has(socket)) socket.once("close", () => this.connected.delete(socket));
    this.connected.set(socket, device.id);
    device.lastSeenAt = new Date(this.now()).toISOString();
    return device;
  }
  // Asked again after any wait: the device may have been removed meanwhile.
  stillPaired(device) {
    if (device !== this.self && !this.files.devices.includes(device))
      throw new HttpError(401, "notPaired");
  }

  // ---- requests ----------------------------------------------------------
  async handle(request, response) {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "no-referrer");
    try {
      if (!this.allowAddress(request.socket.remoteAddress)) return response.destroy();
      const url = new URL(request.url, "http://hub");
      const parts = url.pathname.split("/").filter(Boolean);
      if (parts[0] === "sync" && parts[1] === "v1")
        return await this.macRequest(request, response, url, parts.slice(2));
      return await this.phoneRequest(request, response, url, parts);
    } catch (error) {
      if (response.headersSent) return response.destroy();
      const known = error instanceof HttpError;
      // Unread upload bytes would otherwise be parsed as the next request.
      response.setHeader("Connection", "close");
      json(response, known ? error.status : 400, {
        error: known ? error.code : "badRequest",
        ...(known ? error.extra : {}),
      });
    }
  }
  async macRequest(request, response, url, parts) {
    const { method } = request;
    if (method === "POST" && parts[0] === "pair" && parts.length === 1) {
      const body = await readJson(request, 4096);
      const { device, token } = this.pair("mac", body.code, body.name, body.work);
      return json(response, 200, {
        token,
        deviceId: device.id,
        hubName: this.files.config.deviceName,
      });
    }
    const device = this.authenticate(request, "mac");
    const work = url.searchParams.get("work");
    if (parts[0] === "changes" && work) this.setWork(device, work !== "0");
    // Recording comes first: Macs wait until it ends. Taking a call back is one
    // small file change and doesn't wait.
    if (this.isRecording() && method !== "DELETE") throw new HttpError(423, "recording");
    if (method === "GET" && parts[0] === "changes" && parts.length === 1)
      return json(response, 200, this.relay.changesFor(device.id));
    const [collection, id, part, item] = parts;
    if (collection !== "calls" || !ID.test(id || "") || parts.length > 4) throw notFound();
    const body = async (limit) => {
      const value = await readJson(request, limit);
      this.stillPaired(device);
      return value;
    };
    const { relay } = this;
    const entry = () => (Object.hasOwn(relay.entries, id) ? relay.entries[id] : undefined);
    const receives = () => relay.audience(id).includes(device.id);

    if (parts.length === 2) {
      if (method === "PUT")
        return json(response, 200, this.accept(device, id, await body(MAX_JSON)));
      if (method === "GET") {
        const document = receives() && this.held.readText(id, "call");
        if (!document) throw notFound();
        const { version, audio, includes } = entry();
        return json(response, 200, {
          version,
          document,
          audio,
          origin: entry().origin,
          includes: includes?.[device.id] || null,
        });
      }
      if (method === "DELETE") {
        if (entry()?.origin !== device.id) {
          // A change this device sent back and no longer wants to share.
          if (!entry()?.replies[device.id]) throw notFound();
          relay.dropReply(id, device.id);
          this.cut([entry().origin]);
          this.onChange();
          return json(response, 200, {});
        }
        // ?leave: deleted there, not taken back. What is complete here still
        // goes to the devices it was meant for.
        if (url.searchParams.has("leave")) relay.leave(id);
        else this.stopCall(id);
        return json(response, 200, {});
      }
    }
    if (parts.length === 3 && part === "received" && method === "POST") {
      const { version, declined } = await body(4096);
      if (typeof declined === "boolean" && (receives() || entry()?.got[device.id]))
        relay.decline(id, device.id, declined);
      else if (receives()) relay.received(id, device.id, version);
      else throw notFound();
      this.onChange();
      return json(response, 200, {});
    }
    if (parts.length === 3 && part === "echad" && method === "POST")
      return json(response, 200, this.toEchad(device, id, await body(MAX_GIFT)));
    if (parts.length === 4 && part === "replies" && entry()?.origin === device.id) {
      if (!Object.hasOwn(entry().replies, item) || !relay.replyReady(id, item)) throw notFound();
      if (method === "GET") {
        const text = this.held.readText(id, `from-${item}`);
        if (!text) throw notFound();
        return json(response, 200, { ...text, ...entry().replies[item] });
      }
      if (method === "POST") {
        const { version } = await body(4096);
        relay.replyTaken(id, item, version);
        return json(response, 200, {});
      }
    }
    if (parts.length === 4 && SHA.test(item)) {
      if (part === "uploads" && method === "GET")
        return json(response, 200, this.uploaded(device, id, item));
      if (part === "uploads" && method === "PUT")
        return json(response, 200, await this.upload(device, id, item, url, request));
      if (part === "audio" && method === "GET") {
        const allowed = () =>
          (receives() ? entry().audio : [])
            .concat(
              entry()?.origin === device.id
                ? Object.entries(entry().replies).flatMap(([from, reply]) =>
                    relay.replyReady(id, from) ? reply.audio : []
                  )
                : []
            )
            .find((audio) => audio.sha256 === item);
        const audio = allowed();
        if (!audio) throw notFound();
        const source = await this.source(id, audio);
        this.stillPaired(device);
        if (!source || !allowed()) throw notFound();
        return sendFile(request, response, source, "application/octet-stream");
      }
    }
    throw notFound();
  }

  // ---- taking calls in ---------------------------------------------------
  // The Mac that recorded a call sends its newest version; a Mac that received
  // it may send a change back when its own link allows that.
  accept(device, id, body) {
    const document = cleanDocument(body.document);
    const audio = cleanManifest(body.audio);
    if (document.id !== id) throw new HttpError(400, "badRequest");
    const entry = Object.hasOwn(this.relay.entries, id) ? this.relay.entries[id] : undefined;
    let reply;
    if (!entry || entry.origin === device.id) {
      const before = this.relay.audience(id);
      reply = this.relay.put(device.id, document, audio, {
        sendTo: cleanIds(body.sendTo),
        includes: cleanIncludes(body.includes),
      });
      const after = this.relay.audience(id);
      this.cut(before.filter((to) => !after.includes(to)));
      if (!reply) throw new HttpError(403, "nowhere");
    } else {
      if (!this.relay.mayReply(id, device.id)) throw notFound();
      reply = this.relay.reply(device.id, document, cleanPrint(body.base), audio);
    }
    this.onChange();
    if (!reply.missing.length) this.onArrived(device);
    return reply;
  }
  // One call, given to Echad by a tap on one of the Macs: saved as a text file
  // in the folder chosen here. The hub keeps only the date and a checksum, so a
  // lost answer followed by a second try doesn't make a second file.
  toEchad(device, id, body) {
    const gift = cleanGift(body.gift);
    if (gift.id !== id) throw new HttpError(400, "badRequest");
    const folder = this.files.config.echadFolder;
    if (!folder) throw new HttpError(409, "echadOff");
    // sharingRule.js refuses work Macs' calls; a copy made before its Mac was
    // marked as one may not know yet.
    const entry = Object.hasOwn(this.relay.entries, id) ? this.relay.entries[id] : undefined;
    const atWork =
      this.files.state.atWork?.[id] === true ||
      this.relay.device(entry?.origin)?.work ||
      (device.work && body.received !== true);
    if (atWork || this.relay.takenBack(id, device.id, body.received === true))
      throw new HttpError(403, "takenBack");
    const saved = (this.files.state.echadSaved ||= {});
    const print = hash(gift);
    const request = typeof body.request === "string" ? body.request.slice(0, 64) : "";
    const before = saved[id];
    if (before?.print === print && (body.again !== true || (request && before.request === request)))
      return { at: before.at };
    const at = new Date(this.now());
    try {
      saveGift(folder, gift, { at });
    } catch {
      throw new HttpError(507, "echadFolder");
    }
    saved[id] = { at: at.toISOString(), print, request };
    this.files.saveState();
    return { at: saved[id].at };
  }
  stopCall(id) {
    const audience = this.relay.audience(id);
    this.relay.stop(id);
    this.cut(audience);
    this.clearPlayable(PLAYABLE_MS);
    this.onChange();
  }
  // This Mac's copy is about to be deleted: hold on to audio others still need
  // from it. Synchronous, because the files go right after.
  beforeDelete(id) {
    if (!Object.hasOwn(this.relay.entries, id)) return;
    for (const audio of this.relay.needed(id)) {
      const entry = this.copies.find(id, audio);
      const file = entry && !this.held.hasAudio(id, audio.sha256) && this.copies.path(id, entry);
      if (file) this.held.keep(id, audio.sha256, file);
    }
  }
  // The audio this device has announced and still has to send, or nothing.
  expected(device, id, sha) {
    const entry = Object.hasOwn(this.relay.entries, id) ? this.relay.entries[id] : undefined;
    const find = (audio, missing) =>
      missing.includes(sha) ? audio.find((item) => item.sha256 === sha) : undefined;
    if (entry?.origin === device.id) return find(entry.audio, this.relay.missing(id));
    if (entry?.replies[device.id] && this.relay.mayReply(id, device.id))
      return find(entry.replies[device.id].audio, this.relay.replyMissing(id, device.id));
  }
  uploaded(device, id, sha) {
    if (!this.expected(device, id, sha)) return { received: null, complete: true };
    return { received: this.held.arrived(id, sha), complete: false };
  }
  async upload(device, id, sha, url, request) {
    const offset = Number(url.searchParams.get("offset"));
    if (!Number.isSafeInteger(offset) || offset < 0) throw new HttpError(400, "badRequest");
    const audio = this.expected(device, id, sha);
    if (!audio) throw notFound();
    const { size } = audio;
    const lock = `${id}/${sha}`;
    if (this.uploading.has(lock)) throw new HttpError(423, "busy");
    this.uploading.add(lock);
    try {
      const state = this.uploaded(device, id, sha);
      if (state.received !== offset) throw new HttpError(409, "offset", state);
      if (this.freeBytes(this.files.root) < size - offset + MIN_FREE)
        throw new HttpError(507, "diskFull");
      const written = await this.held.append(id, sha, offset, request, (total) => {
        if (total > size || total - offset > MAX_CHUNK) throw new HttpError(413, "tooLarge");
      });
      if (written < size) return { received: written, complete: false };
      const intact = await this.held.finish(id, sha);
      this.relay.tidy(id);
      this.stillPaired(device);
      if (!intact) throw new HttpError(422, "checksum");
      this.onChange();
      this.onArrived(device);
      return { received: size, complete: true };
    } finally {
      this.uploading.delete(lock);
      // Taken back meanwhile: what this wrote goes too.
      this.relay.tidy(id);
    }
  }
  // The bytes of one track: what is held, or the copy from this Mac's library.
  async source(id, audio) {
    if (this.held.hasAudio(id, audio.sha256)) return this.held.source(id, audio.sha256);
    const entry = this.copies.find(id, audio);
    if (!entry) return null;
    const copy = await this.copies.prepare(id, entry);
    return copy.manifest.sha256 === audio.sha256 ? fileSource(copy.path) : null;
  }

  // ---- phones ------------------------------------------------------------
  // The calls this phone may see, newest first.
  phoneCalls(device) {
    const calls = [];
    const texts = new Map();
    for (const [id, { version }] of Object.entries(this.relay.entries)) {
      if (!this.relay.phones(id).length) continue;
      let known = this.texts.get(id);
      if (known?.version !== version) {
        const document = this.held.readText(id, "call");
        if (!document) continue;
        const { title, notes, createdAt, recordedOn, recordedDuration, speech } = document;
        known = { id, version, title, notes, createdAt, recordedOn, recordedDuration };
        known.transcript = speech.transcript;
      }
      texts.set(id, known);
      if (this.relay.shows(id, device.id)) calls.push(known);
    }
    this.texts = texts;
    return calls.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  // One mixed file for the phone's player. From this Mac's library when it has
  // the call; otherwise a readable copy of what is held, deleted within the hour.
  async playback(id) {
    const { audio } = this.relay.entries[id];
    const local = audio.map((track) => this.copies.find(id, track));
    if (local.every(Boolean)) {
      const inputs = audio.map(({ offset }, index) => ({ file: local[index].file, offset }));
      return this.audioEvidence.prepare(this.store.directory(id), inputs);
    }
    const folder = this.files.path("playing", id);
    const file = path.join(folder, `${hash(audio).slice(0, 32)}.mp3`);
    if (!fs.existsSync(file)) {
      if (!this.playable.has(file))
        this.playable.set(
          file,
          this.makePlayable(id, audio, local, folder, file).finally(() =>
            this.playable.delete(file)
          )
        );
      await this.playable.get(file);
    }
    fs.utimesSync(file, new Date(), new Date());
    return file;
  }
  async makePlayable(id, audio, local, folder, file) {
    const work = path.join(folder, crypto.randomUUID());
    fs.mkdirSync(work, { recursive: true, mode: 0o700 });
    try {
      const inputs = [];
      for (const [index, track] of audio.entries()) {
        const name = `track-${index}${track.ext}`;
        if (this.held.hasAudio(id, track.sha256))
          await this.held.extract(id, track.sha256, path.join(work, name));
        else if (local[index])
          await fs.promises.copyFile(
            path.join(this.store.directory(id), local[index].file),
            path.join(work, name)
          );
        else throw notFound();
        inputs.push({ file: name, offset: track.offset });
      }
      fs.renameSync(await this.audioEvidence.prepare(work, inputs), file);
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }
  // Removes readable copies older than `age`, and any for a call that no phone
  // may play any more.
  clearPlayable(age = 0) {
    const root = this.files.path("playing");
    if (!fs.existsSync(root)) return;
    for (const id of fs.readdirSync(root)) {
      const folder = path.join(root, id);
      const all = !age || !this.relay.phones(id).length;
      for (const name of all ? [] : fs.readdirSync(folder))
        if (name.endsWith(".mp3") && Date.now() - fs.statSync(path.join(folder, name)).mtimeMs > age)
          fs.rmSync(path.join(folder, name), { force: true });
      if (all || !fs.readdirSync(folder).length)
        fs.rmSync(folder, { recursive: true, force: true });
    }
  }
  async phoneRequest(request, response, url, parts) {
    const { method } = request;
    if (method === "GET" && !parts.length) {
      const nonce = crypto.randomBytes(16).toString("base64");
      response.setHeader(
        "Content-Security-Policy",
        `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; media-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`
      );
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return response.end(renderPhonePage({ nonce, ...this.strings() }));
    }
    if (parts[0] !== "phone") throw notFound();
    if (method === "POST" && parts[1] === "pair" && parts.length === 2) {
      // Simple cross-site posts can't carry this type without permission.
      if (!/^application\/json\b/.test(request.headers["content-type"] || ""))
        throw new HttpError(400, "badRequest");
      const body = await readJson(request, 4096);
      const { token } = this.pair("phone", body.code, body.name);
      response.setHeader(
        "Set-Cookie",
        `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/phone; Max-Age=31536000`
      );
      return json(response, 200, {});
    }
    const device = this.authenticate(request, "phone");
    if (!["GET", "HEAD"].includes(method) || parts[1] !== "calls") throw notFound();
    if (parts.length === 2) {
      const query = (url.searchParams.get("q") || "").slice(0, 200);
      return json(response, 200, {
        calls: search(this.phoneCalls(device), query),
        linked: this.files.links.some((link) => link.to === device.id),
      });
    }
    const id = parts[2];
    const allowed = () => ID.test(id) && this.relay.shows(id, device.id);
    if (!allowed()) throw notFound();
    if (parts.length === 3) {
      const document = this.held.readText(id, "call");
      if (!document) throw notFound();
      const { speech } = document;
      const labels = speakerLabels(speech, this.strings().translate);
      const timed = !speech.transcriptEdited && speech.segments.length;
      const { audio } = this.relay.entries[id];
      return json(response, 200, {
        id,
        title: document.title,
        createdAt: document.createdAt,
        duration: document.recordedDuration,
        from: document.recordedOn,
        notes: document.notes,
        hasAudio: audio.length > 0 && audio.every((track) => this.relay.here(id, track)),
        transcript: timed
          ? speech.segments.map((s) => ({
              start: s.start,
              speaker: labels.get(s.speaker),
              text: s.text,
            }))
          : transcriptText({ ...speech, segments: [] })
              .split(/\n\s*\n/)
              .filter((text) => text.trim())
              .map((text) => ({ start: null, speaker: "", text })),
      });
    }
    if (parts.length === 4 && parts[3] === "audio") {
      const file = await this.playback(id);
      this.stillPaired(device);
      if (!allowed()) throw notFound();
      return sendFile(request, response, fileSource(file), "audio/mpeg");
    }
    throw notFound();
  }
}

// Every word must appear somewhere in the call; the preview shows the first.
function search(calls, query) {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return calls.flatMap((call) => {
    const { id, title, notes, transcript, createdAt, recordedOn, recordedDuration } = call;
    const text = `${title}\n${notes}\n${transcript}`.toLocaleLowerCase();
    if (!terms.every((term) => text.includes(term))) return [];
    const preview =
      (terms.length && excerptAround([notes, transcript], terms[0])) ||
      (notes.trim() || transcript.trim()).slice(0, 160);
    return [{ id, title, createdAt, duration: recordedDuration, preview, from: recordedOn }];
  });
}
function excerptAround(texts, term) {
  for (const text of texts) {
    const at = text.toLocaleLowerCase().indexOf(term);
    if (at < 0) continue;
    const from = at < 40 ? 0 : text.lastIndexOf(" ", at - 30) + 1;
    return `${from ? "…" : ""}${text.slice(from, from + 160).trim()}`;
  }
  return "";
}

const cleanIds = (value) =>
  Array.isArray(value)
    ? value.filter((id) => typeof id === "string" && id.length <= 40).slice(0, 100)
    : null;
const cleanIncludes = (value) =>
  Object.fromEntries(
    Object.entries(value && typeof value === "object" ? value : {})
      .filter(([id, version]) => id.length <= 40 && typeof version === "string")
      .map(([id, version]) => [id, version.slice(0, 100)])
      .slice(0, 100)
  );

function json(response, status, value) {
  const body = Buffer.from(JSON.stringify(value));
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
  });
  response.end(body);
}
async function readJson(request, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, "tooLarge");
    chunks.push(chunk);
  }
  const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!value || typeof value !== "object") throw new HttpError(400, "badRequest");
  return value;
}
// A file opened without following links; its bytes stay readable if it is
// removed while it is being sent.
function fileSource(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  return {
    size: fs.fstatSync(fd).size,
    open: (start, end) => fs.createReadStream(file, { fd, start, end }),
    close: () => fs.closeSync(fd),
  };
}
// One file, whole or a single byte range (resumed copies, and seeking on iOS).
function sendFile(request, response, source, type) {
  const { size } = source;
  let start = 0;
  let end = size - 1;
  let status = 200;
  const range = request.headers.range;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (match && (match[1] || match[2])) {
      if (!match[1]) start = Math.max(0, size - Number(match[2]));
      else {
        start = Number(match[1]);
        if (match[2]) end = Math.min(end, Number(match[2]));
      }
    }
    if (!match || (!match[1] && !match[2]) || start > end || start >= size) {
      source.close?.();
      response.writeHead(416, { "Content-Range": `bytes */${size}` });
      return response.end();
    }
    status = 206;
    response.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
  }
  response.writeHead(status, {
    "Content-Type": type,
    "Accept-Ranges": "bytes",
    "Content-Length": end - start + 1,
  });
  if (request.method === "HEAD") {
    source.close?.();
    return response.end();
  }
  const stream = source.open(start, end);
  stream.on("error", () => response.destroy());
  response.on("close", () => stream.destroy());
  stream.pipe(response);
}

module.exports = { SyncHub, normalizeCode };
