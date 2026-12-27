// The hub: a small HTTP server on this Mac's Tailscale address. Paired Macs
// send and fetch calls; paired phones read them. Every request except the
// phone page itself and pairing needs a paired device's token.
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { ID, cleanDocument, fingerprint, hash, transcriptText } = require("./callDocument");
const { cleanManifest, sha256File, entryKey, SHA } = require("./audioCopies");
const { playbackInputs, confinedFile } = require("../audioEvidence");
const { speakerLabels } = require("../../utils/meetingSpeakers.mjs");
const { isTailnetAddress } = require("./tailnet");
const { renderPhonePage } = require("./phonePage");

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_MINUTES = 10;
const CODE_TRIES = 5;
const MAX_JSON = 64 * 1024 * 1024;
const MAX_CHUNK = 16 * 1024 * 1024;
const MIN_FREE = 2 * 1024 ** 3;
const COOKIE = "ss_calls";

class HttpError extends Error {
  constructor(status, code, extra = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}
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
    calls,
    copies,
    store,
    audioEvidence,
    isRecording = () => false,
    strings =() => ({}),
    onChange = () => {},
    allowAddress = isTailnetAddress,
    freeBytes = (directory) => {
      const stats = fs.statfsSync(directory);
      return stats.bavail * stats.bsize;
    },
    settleMs = 120000,
    now = Date.now,
  }) {
    Object.assign(this, { files, calls, copies, store, audioEvidence, strings, onChange });
    Object.assign(this, { allowAddress, freeBytes, settleMs, now });
    this.server = null;
    this.pairing = null;
    this.isRecording = isRecording;
    this.uploading = new Set();
    this.connected = new Map(); // socket -> device id
  }
  async start(host, port) {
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
    return server.address();
  }
  async stop() {
    const server = this.server;
    this.server = null;
    this.pairing = null;
    if (!server) return;
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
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
  pair(kind, code, name) {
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
      pairedAt: new Date(this.now()).toISOString(),
      lastSeenAt: new Date(this.now()).toISOString(),
    };
    this.files.devices.push(device);
    this.files.saveDevices();
    this.onChange();
    return { device, token };
  }
  removeDevice(id) {
    this.files.devices = this.files.devices.filter((device) => device.id !== id);
    this.files.saveDevices();
    // Whatever the device is sending or fetching right now ends here.
    for (const [socket, owner] of this.connected) if (owner === id) socket.destroy();
    for (const name of fs.readdirSync(this.files.path("incoming")))
      if (name.startsWith(`${id}-`)) fs.rmSync(this.files.incoming(name), { force: true });
  }
  authenticate(request, kind) {
    const bearer = /^Bearer ([\w-]{20,100})$/.exec(request.headers.authorization || "")?.[1];
    const cookie = new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]{20,100})(?:;|$)`).exec(
      request.headers.cookie || ""
    )?.[1];
    const token = kind === "phone" ? cookie : bearer;
    const digest = token ? hash(token) : "";
    const device = this.files.devices.find(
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
    if (!this.files.devices.includes(device)) throw new HttpError(401, "notPaired");
  }

  // ---- calls -------------------------------------------------------------
  // Version of a call this hub may hand out, or null. The number moves when
  // the call's content differs from what was last handed out.
  version(id) {
    if (this.files.state.deleted[id] || !this.calls.decision(id).send) return null;
    const call = this.calls.summary(id);
    const known = this.files.state.calls[id];
    if (!call || (call.blank && !known) || this.calls.busy(id)) return null;
    // A call finished moments ago waits, so there is time to mark it.
    if (!known && !call.received && this.now() - Date.parse(call.updatedAt) < this.settleMs)
      return null;
    const content = hash([call.fingerprint, call.keys]);
    if (known?.content !== content) {
      this.files.state.calls[id] = { n: (known?.n || 0) + 1, content };
      this.files.saveState();
    }
    return `${this.files.state.epoch}:${this.files.state.calls[id].n}`;
  }
  async manifest(id) {
    const manifests = [];
    for (const entry of this.calls.summary(id)?.audio || [])
      manifests.push((await this.copies.prepare(id, entry)).manifest);
    return manifests;
  }
  part(device, sha) {
    if (!SHA.test(sha)) throw new HttpError(400, "badRequest");
    return this.files.incoming(`${device.id}-${sha}.part`);
  }
  done(device, sha) {
    return this.part(device, sha).replace(/\.part$/, ".done");
  }
  received(device, sha) {
    if (fs.existsSync(this.done(device, sha))) return { received: null, complete: true };
    const part = this.part(device, sha);
    return { received: fs.existsSync(part) ? fs.statSync(part).size : 0, complete: false };
  }
  async upload(device, sha, url, request) {
    const size = Number(url.searchParams.get("size"));
    const offset = Number(url.searchParams.get("offset"));
    const part = this.part(device, sha);
    if (!Number.isSafeInteger(size) || size <= 0 || !Number.isSafeInteger(offset) || offset < 0)
      throw new HttpError(400, "badRequest");
    if (this.uploading.has(part)) throw new HttpError(423, "busy");
    this.uploading.add(part);
    try {
      const state = this.received(device, sha);
      if (state.complete) return state;
      if (state.received !== offset) throw new HttpError(409, "offset", state);
      if (this.freeBytes(this.files.root) < size - offset + MIN_FREE)
        throw new HttpError(507, "diskFull");
      let written = offset;
      const output = await fs.promises.open(part, "a", 0o600);
      try {
        for await (const chunk of request) {
          if (written + chunk.length > size || written + chunk.length - offset > MAX_CHUNK)
            throw new HttpError(413, "tooLarge");
          await output.appendFile(chunk);
          written += chunk.length;
        }
      } finally {
        // Bytes that arrived before a broken connection are kept for resuming.
        await output.sync().catch(() => {});
        await output.close();
      }
      if (written < size) return { received: written, complete: false };
      if ((await sha256File(part)) !== sha) {
        fs.rmSync(part, { force: true });
        throw new HttpError(422, "checksum");
      }
      this.stillPaired(device);
      fs.renameSync(part, this.done(device, sha));
      return { received: size, complete: true };
    } finally {
      this.uploading.delete(part);
    }
  }
  // Synchronous from the version check to the write, so a local edit can't
  // slip in between and be overwritten.
  accept(device, id, body) {
    const document = cleanDocument(body.document);
    const manifest = cleanManifest(body.audio);
    if (document.id !== id) throw new HttpError(400, "badRequest");
    if (this.files.state.deleted[id]) throw new HttpError(410, "gone");
    const exists = this.calls.has(id);
    if (exists) {
      if (!this.calls.decision(id).send) throw new HttpError(410, "gone");
      if (this.calls.busy(id)) throw new HttpError(423, "busy");
      if (this.version(id) !== body.baseVersion) throw new HttpError(409, "changed");
    }
    const held = new Set(exists ? this.store.get(id).audio.map(entryKey) : []);
    const arrived = manifest
      .filter((entry) => !held.has(entry.key))
      .map((entry) => ({ manifest: entry, file: this.done(device, entry.sha256) }));
    const missing = arrived.filter(({ file }) => !fs.existsSync(file));
    if (missing.length)
      throw new HttpError(422, "missingAudio", { missing: missing.map((m) => m.manifest.sha256) });
    this.calls.write(document, arrived);
    this.onChange();
    return { version: this.version(id) };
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
      const { device, token } = this.pair("mac", body.code, body.name);
      return json(response, 200, {
        token,
        deviceId: device.id,
        hubName: this.files.config.deviceName,
      });
    }
    const device = this.authenticate(request, "mac");
    // Recording comes first: Macs wait until it ends.
    if (this.isRecording()) throw new HttpError(423, "recording");
    if (method === "GET" && parts[0] === "changes" && parts.length === 1) {
      const calls = [];
      for (const id of this.calls.ids()) {
        const version = this.version(id);
        if (version) calls.push({ id, version });
      }
      return json(response, 200, { epoch: this.files.state.epoch, calls });
    }
    if (parts[0] === "uploads" && parts.length === 2) {
      const sha = parts[1];
      if (method === "GET") return json(response, 200, this.received(device, sha));
      if (method === "PUT") return json(response, 200, await this.upload(device, sha, url, request));
      if (method === "DELETE") {
        fs.rmSync(this.part(device, sha), { force: true });
        fs.rmSync(this.done(device, sha), { force: true });
        return json(response, 200, {});
      }
    }
    if (parts[0] === "calls" && ID.test(parts[1] || "")) {
      const id = parts[1];
      if (method === "PUT" && parts.length === 2) {
        const body = await readJson(request, MAX_JSON);
        this.stillPaired(device);
        return json(response, 200, this.accept(device, id, body));
      }
      if (method === "GET") {
        if (!this.version(id)) throw new HttpError(404, "notFound");
        if (parts.length === 2) {
          // Preparing audio takes time. The list must belong to the version it
          // is sent with, so a call that changed meanwhile is asked for again.
          const version = this.version(id);
          const audio = await this.manifest(id);
          this.stillPaired(device);
          const now = this.version(id);
          if (!now) throw new HttpError(404, "notFound");
          if (now !== version) throw new HttpError(423, "busy");
          return json(response, 200, { version, document: this.calls.document(id), audio });
        }
        if (parts.length === 4 && parts[2] === "audio" && SHA.test(parts[3])) {
          for (const entry of this.calls.summary(id)?.audio || []) {
            const copy = await this.copies.prepare(id, entry);
            this.stillPaired(device);
            if (copy.manifest.sha256 !== parts[3]) continue;
            if (!this.version(id)) throw new HttpError(404, "notFound");
            return sendFile(request, response, copy.path, "application/octet-stream");
          }
        }
      }
    }
    throw new HttpError(404, "notFound");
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
    if (parts[0] !== "phone") throw new HttpError(404, "notFound");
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
    if (!["GET", "HEAD"].includes(method) || parts[1] !== "calls")
      throw new HttpError(404, "notFound");
    if (parts.length === 2) {
      const query = (url.searchParams.get("q") || "").slice(0, 200);
      return json(response, 200, {
        calls: this.store.list({ query, excerpt: true }).flatMap((call) =>
          this.version(call.id)
            ? [
                {
                  id: call.id,
                  title: call.title,
                  createdAt: call.createdAt,
                  duration: call.recordedDuration || 0,
                  preview: call.preview,
                  from: call.recordedOn || this.files.config.deviceName,
                },
              ]
            : []
        ),
      });
    }
    const id = parts[2];
    if (!ID.test(id) || !this.version(id)) throw new HttpError(404, "notFound");
    const item = this.store.get(id);
    if (parts.length === 3) {
      const labels = speakerLabels(item, this.strings().translate);
      const timed = !item.transcriptEdited && item.segments?.length;
      return json(response, 200, {
        id,
        title: item.title,
        createdAt: item.createdAt,
        duration: item.recordedDuration || 0,
        from: (item.received && item.recordedOn) || this.files.config.deviceName,
        notes: item.notes,
        hasAudio: this.calls.summary(id).audio.length > 0,
        transcript: timed
          ? item.segments.map((s) => ({
              start: s.start,
              speaker: labels.get(s.speaker),
              text: s.text,
            }))
          : transcriptText({ ...item, segments: [] })
              .split(/\n\s*\n/)
              .filter((text) => text.trim())
              .map((text) => ({ start: null, speaker: "", text })),
      });
    }
    if (parts.length === 4 && parts[3] === "audio") {
      const directory = this.store.directory(id);
      const present = new Set(this.calls.summary(id).audio.map((entry) => entry.file));
      const inputs = playbackInputs(item).filter((input) => present.has(input.file));
      const file = await this.audioEvidence.prepare(directory, inputs);
      this.stillPaired(device);
      if (!this.version(id)) throw new HttpError(404, "notFound");
      return sendFile(
        request,
        response,
        confinedFile(directory, path.basename(file)),
        "audio/mpeg"
      );
    }
    throw new HttpError(404, "notFound");
  }
}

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
// One file, whole or a single byte range (resumed copies, and seeking on iOS).
function sendFile(request, response, file, type) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  const { size } = fs.fstatSync(fd);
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
      fs.closeSync(fd);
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
    fs.closeSync(fd);
    return response.end();
  }
  const stream = fs.createReadStream(file, { fd, start, end });
  stream.on("error", () => response.destroy());
  response.on("close", () => stream.destroy());
  stream.pipe(response);
}

module.exports = { SyncHub, normalizeCode };
