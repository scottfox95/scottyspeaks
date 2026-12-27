// A member Mac: fetches what changed on the hub, then sends its own finished
// calls. One pass at a time; anything interrupted resumes on the next pass.
const http = require("http");
const fs = require("fs");
const { ID, cleanDocument, fingerprint, mergeDocuments } = require("./callDocument");
const { cleanManifest, sha256File, entryKey } = require("./audioCopies");
const { isTailnetAddress, tailnetAddress } = require("./tailnet");

const CHUNK = 4 * 1024 * 1024;
const MIN_FREE = 2 * 1024 ** 3;
const SETTLE_NEW_MS = 120000;
const SETTLE_EDIT_MS = 15000;

const failure = (code, status = 0) => Object.assign(new Error(code), { code, status });
const sameFingerprint = (a, b) => JSON.stringify(a) === JSON.stringify(b);

class SyncMember {
  constructor({
    files,
    calls,
    copies,
    store,
    readToken,
    isRecording = () => false,
    onChange = () => {},
    allowAddress = isTailnetAddress,
    localAddress = tailnetAddress,
    freeBytes = (directory) => {
      const stats = fs.statfsSync(directory);
      return stats.bavail * stats.bsize;
    },
    settleMs = SETTLE_NEW_MS,
    settleEditMs = SETTLE_EDIT_MS,
    chunkBytes = CHUNK,
    now = Date.now,
  }) {
    Object.assign(this, { files, calls, copies, store, readToken, isRecording, onChange });
    this.localAddress = localAddress;
    Object.assign(this, { allowAddress, freeBytes, settleMs, settleEditMs, chunkBytes, now });
    this.closed = false;
    this.running = null;
    this.requests = new Set();
    this.progress = null;
    // idle | ok | offline | notPaired | paused
    this.health = "idle";
    this.lastSyncAt = null;
    this.problems = new Map();
  }
  close() {
    this.closed = true;
    for (const request of this.requests) request.destroy(failure("closed"));
    return this.running || Promise.resolve();
  }

  // ---- transport ---------------------------------------------------------
  // Node's http, not Electron's: a work Mac's web proxy must never see this.
  open(method, route, { body, headers = {}, token, address, timeout = 60000 } = {}) {
    const host = address || this.files.config.hubAddress;
    if (!this.allowAddress(host)) return Promise.reject(failure("badAddress"));
    // Without Tailscale the same address range could belong to someone else's
    // network. Nothing is sent, and every connection starts from the tunnel.
    const localAddress = this.localAddress();
    if (!localAddress) return Promise.reject(failure("offline"));
    return new Promise((resolve, reject) => {
      const request = http.request(
        {
          host,
          localAddress,
          port: this.files.config.port,
          method,
          path: `/sync/v1/${route}`,
          agent: false,
          headers: {
            ...headers,
            ...(body ? { "Content-Length": body.length } : {}),
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
        },
        resolve
      );
      this.requests.add(request);
      request.on("close", () => this.requests.delete(request));
      request.setTimeout(timeout, () => request.destroy(failure("timeout")));
      request.on("error", (error) => reject(failure(error.code || "offline")));
      request.end(body);
    });
  }
  async json(method, route, options = {}) {
    const { value, ...rest } = options;
    const response = await this.open(method, route, {
      token: this.readToken(),
      ...rest,
      ...(value ? { body: Buffer.from(JSON.stringify(value)) } : {}),
      ...(value ? { headers: { "Content-Type": "application/json" } } : {}),
    });
    const chunks = [];
    try {
      for await (const chunk of response) chunks.push(chunk);
    } catch {
      throw failure("offline");
    }
    let data = null;
    try {
      data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {}
    if (response.statusCode !== 200)
      throw Object.assign(failure(data?.error || "hubError", response.statusCode), { data });
    if (!data) throw failure("hubError", 502);
    return data;
  }
  pair(address, code, name) {
    return this.json("POST", "pair", { address, token: null, value: { code, name } });
  }

  // ---- one pass ----------------------------------------------------------
  // Runs a pass, or joins the one in progress. Never rejects.
  sync() {
    this.running ||= this.pass()
      .catch(() => {})
      .finally(() => {
        this.running = null;
        this.progress = null;
        this.onChange();
      });
    return this.running;
  }
  checkpoint() {
    if (this.closed || !this.files.config.on) throw failure("closed");
    if (this.isRecording()) throw failure("paused");
  }
  async pass() {
    try {
      // A few rounds, so an edit that collided is merged and sent right away.
      for (let round = 0, again = true; again && round < 3; round++) again = await this.round();
      this.health = "ok";
      this.lastSyncAt = new Date(this.now()).toISOString();
    } catch (error) {
      if (error.code === "closed") return;
      this.health =
        error.code === "paused" || error.code === "recording" ? "paused" : error.status === 401 ? "notPaired" : "offline";
    }
  }
  async round() {
    this.checkpoint();
    const changes = await this.json("GET", "changes");
    if (this.files.state.hubEpoch !== changes.epoch) {
      // Another hub, or this one started over: what was agreed no longer
      // holds, so every call is compared again. Deletions are remembered.
      this.files.state.hubEpoch = changes.epoch;
      this.files.state.calls = {};
      this.files.saveState();
    }
    await this.withdraw();
    let again = false;
    const failed = new Set();
    const each = async (id, work) => {
      // What went wrong while fetching a call stands until fetching works.
      if (failed.has(id)) return;
      this.checkpoint();
      try {
        if (await work()) again = true;
        this.problems.delete(id);
      } catch (error) {
        // Lost connection, unpaired, paused: stop the pass. Anything else is
        // this one call's problem and must not hold up the others.
        if (!error.status && !error.local) throw error;
        if (error.status === 401 || error.code === "recording") throw error;
        failed.add(id);
        this.problems.set(id, error.code);
      }
    };
    const listed = (Array.isArray(changes.calls) ? changes.calls : []).filter((entry) =>
      ID.test(entry?.id)
    );
    // Listed again after being held back on the hub: shared once more.
    for (const { id } of listed) delete this.files.state.calls[id]?.gone;
    for (const entry of listed) await each(entry.id, () => this.pull(entry.id, entry.version));
    for (const id of this.calls.ids()) await each(id, () => this.push(id));
    const alive = new Set([...this.calls.ids(), ...listed.map((entry) => entry.id)]);
    for (const id of [...this.problems.keys()]) if (!alive.has(id)) this.problems.delete(id);
    return again;
  }
  local(code) {
    return Object.assign(failure(code), { local: true });
  }

  // ---- fetching ----------------------------------------------------------
  // Whether this Mac takes updates for a call. Calls deleted here, or marked
  // to stay on this Mac, are left exactly as they are.
  takes(id) {
    if (this.files.state.deleted[id]) return false;
    if (!this.calls.has(id)) return true;
    const call = this.calls.summary(id);
    return !!call && !["keep", "work"].includes(call.sharing) && !this.calls.busy(id);
  }
  async pull(id, version) {
    if (!this.takes(id)) return false;
    const known = this.calls.has(id) ? this.files.state.calls[id] : undefined;
    if (known?.version === version) return false;
    // The hub may need minutes to prepare a long recording.
    const reply = await this.json("GET", `calls/${id}`, { timeout: 15 * 60000 });
    const document = this.parse(() => cleanDocument(reply.document));
    const manifest = this.parse(() => cleanManifest(reply.audio));
    if (document.id !== id || typeof reply.version !== "string") throw this.local("badReply");
    const held = () => (this.calls.has(id) ? this.store.get(id).audio.map(entryKey) : []);
    // A take trimmed away here was fetched or sent before; it stays gone.
    const skip = new Set([...held(), ...(known?.keys || [])]);
    const wanted = manifest.filter((entry) => !skip.has(entry.key));
    const arrived = [];
    for (const entry of wanted)
      arrived.push({ manifest: entry, file: await this.download(id, entry) });
    // From here to the end is synchronous: nothing can change underneath.
    if (!this.takes(id)) return false;
    if (this.calls.has(id)) {
      const local = this.calls.document(id);
      const merged = mergeDocuments(local, document, known?.base, {
        from: this.files.config.deviceName,
        at: new Date(this.now()).toISOString(),
      }).document;
      if (arrived.length || !sameFingerprint(fingerprint(merged), fingerprint(local)))
        this.calls.write(merged, arrived);
    } else this.calls.write(document, arrived);
    this.files.state.calls[id] = {
      version: reply.version,
      base: fingerprint(document),
      keys: [...new Set([...(known?.keys || []), ...manifest.map((entry) => entry.key)])],
    };
    this.files.saveState();
    this.onChange();
    return false;
  }
  parse(work) {
    try {
      return work();
    } catch {
      throw this.local("badReply");
    }
  }
  async download(id, entry) {
    const part = this.files.incoming(`${entry.sha256}.part`);
    let have = fs.existsSync(part) ? fs.statSync(part).size : 0;
    if (have > entry.size) {
      fs.rmSync(part, { force: true });
      have = 0;
    }
    if (this.freeBytes(this.files.root) < entry.size - have + MIN_FREE) throw this.local("diskFull");
    if (have < entry.size) {
      const response = await this.open("GET", `calls/${id}/audio/${entry.sha256}`, {
        token: this.readToken(),
        headers: have ? { Range: `bytes=${have}-` } : {},
        timeout: 15 * 60000,
      });
      if (![200, 206].includes(response.statusCode)) {
        response.resume();
        throw failure("hubError", response.statusCode);
      }
      if (response.statusCode === 200) have = 0;
      const output = await fs.promises.open(part, have ? "a" : "w", 0o600);
      try {
        for await (const chunk of response) {
          this.checkpoint();
          have += chunk.length;
          if (have > entry.size) throw this.local("badReply");
          await output.appendFile(chunk);
          this.report("receiving", have, entry.size);
        }
      } catch (error) {
        throw error.local || error.code === "paused" || error.code === "closed"
          ? error
          : failure("offline");
      } finally {
        await output.sync().catch(() => {});
        await output.close();
      }
      if (have < entry.size) throw failure("offline");
    }
    if ((await sha256File(part)) !== entry.sha256) {
      fs.rmSync(part, { force: true });
      throw this.local("checksum");
    }
    return part;
  }
  report(direction, done, total) {
    this.progress = { direction, done, total };
    if (this.now() - (this.reportedAt || 0) < 500) return;
    this.reportedAt = this.now();
    this.onChange();
  }

  // ---- sending -----------------------------------------------------------
  // The sharing rule, asked again before every request that carries content.
  mustSend(id) {
    this.checkpoint();
    if (this.files.state.deleted[id] || !this.calls.decision(id).send)
      throw this.local("withdrawn");
  }
  pending(id) {
    if (this.files.state.deleted[id] || !this.calls.decision(id).send) return null;
    const call = this.calls.summary(id);
    const known = this.files.state.calls[id];
    // An empty call is not worth sending, but emptying a shared one is an edit.
    if (!call || (call.blank && !known) || this.calls.busy(id)) return null;
    if (known?.gone) return null;
    const audio = call.audio.filter((entry) => !known?.keys?.includes(entryKey(entry)));
    if (known && !audio.length && sameFingerprint(known.base, call.fingerprint)) return null;
    return { call, known, audio };
  }
  async push(id) {
    const work = this.pending(id);
    if (!work) return false;
    const { call, known, audio } = work;
    const settle = known ? this.settleEditMs : this.settleMs;
    if (this.now() - Date.parse(call.updatedAt) < settle) return false;
    try {
      const manifest = [];
      for (const entry of audio) {
        this.mustSend(id);
        let copy;
        try {
          copy = await this.copies.prepare(id, entry);
        } catch {
          throw this.local("audioUnreadable");
        }
        await this.upload(id, copy);
        manifest.push(copy.manifest);
      }
      this.mustSend(id);
      if (this.calls.busy(id)) return false;
      const document = this.calls.document(id);
      const reply = await this.json("PUT", `calls/${id}`, {
        value: { baseVersion: known?.version, document, audio: manifest },
        timeout: 5 * 60000,
      });
      this.files.state.calls[id] = {
        version: String(reply.version),
        base: fingerprint(document),
        keys: [...new Set([...(known?.keys || []), ...manifest.map((entry) => entry.key)])],
      };
      delete this.files.state.sending?.[id];
      this.files.saveState();
      return false;
    } catch (error) {
      if (error.code === "withdrawn") {
        await this.withdraw();
        return false;
      }
      // Changed on the hub meanwhile: merge it on the next round, then send.
      if (error.status === 409 && error.code === "changed") return true;
      if (error.status === 423 && error.code !== "recording") return false;
      if (error.status === 410) {
        // Deleted or kept back on the hub. This Mac's copy is untouched.
        this.files.state.calls[id] = { ...(known || {}), gone: true };
        this.files.saveState();
        return false;
      }
      throw error;
    }
  }
  async upload(id, { path: file, manifest }) {
    const route = `uploads/${manifest.sha256}`;
    const sending = ((this.files.state.sending ||= {})[id] ||= []);
    if (!sending.includes(manifest.sha256)) {
      sending.push(manifest.sha256);
      this.files.saveState();
    }
    let state = await this.json("GET", route);
    const input = await fs.promises.open(file, "r");
    try {
      while (!state.complete) {
        this.mustSend(id);
        const offset = state.received;
        const buffer = Buffer.alloc(
          Math.max(0, Math.min(this.chunkBytes, manifest.size - offset))
        );
        const { bytesRead } = await input.read(buffer, 0, buffer.length, offset);
        // Everything may have arrived before the hub could check it; an empty
        // piece asks it to finish.
        if (offset > manifest.size || bytesRead !== buffer.length)
          throw this.local("audioUnreadable");
        this.mustSend(id);
        state = await this.json("PUT", `${route}?size=${manifest.size}&offset=${offset}`, {
          body: buffer,
          timeout: 5 * 60000,
        });
        this.report("sending", state.complete ? manifest.size : state.received, manifest.size);
      }
    } finally {
      await input.close();
    }
  }
  // Takes back partial copies of calls that may no longer leave this Mac.
  async withdraw() {
    const sending = this.files.state.sending || {};
    for (const [id, checksums] of Object.entries(sending)) {
      if (!this.files.state.deleted[id] && this.calls.decision(id).send) continue;
      for (const sha of checksums) await this.json("DELETE", `uploads/${sha}`);
      delete sending[id];
      this.files.saveState();
    }
  }
}

module.exports = { SyncMember };
