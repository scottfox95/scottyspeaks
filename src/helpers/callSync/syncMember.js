// A Mac's side of sync: takes changes sent back to it, fetches calls meant for
// it, then sends its own. One pass at a time; anything interrupted resumes on
// the next pass. The hub's own library syncs through this too.
//
// state.calls[id], for a call recorded here:
//   offered, version, base, keys, sendTo, complete   what was last sent
//   merged   device -> { version, print }            changes already merged in
// and for a call from another device:
//   origin, version, base, keys                      what was last fetched
//   sent     { version, print, keys, complete }      a change sent back since
//   sentBefore                                       earlier ones
//   declined                                         the hub was told not to wait
const http = require("http");
const fs = require("fs");
const {
  ID,
  cleanDocument,
  cleanPrint,
  fingerprint,
  laterBase,
  mergeDocuments,
} = require("./callDocument");
const { cleanManifest, sha256File, entryKey } = require("./audioCopies");
const { linked } = require("./links");
const { isWorkMac, staysHere } = require("./sharingRule");
const { toGift, textPrint } = require("./echadFile");
const { isTailnetAddress, tailnetAddress } = require("./tailnet");

const CHUNK = 4 * 1024 * 1024;
const MIN_FREE = 2 * 1024 ** 3;
const SETTLE_NEW_MS = 120000;
const SETTLE_EDIT_MS = 15000;

const failure = (code, status = 0) => Object.assign(new Error(code), { code, status });
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// The last changes sent back from here, to recognise the one a version includes.
const sentSoFar = (known) =>
  [...(known?.sentBefore || []), known?.sent]
    .filter((sent) => sent?.version)
    .map(({ version, print }) => ({ version, print }))
    .slice(-10);
const union = (a, b) => [...new Set([...(a || []), ...(b || [])])];

class SyncMember {
  constructor({
    files,
    calls,
    copies,
    store,
    readToken,
    target = () => ({ host: files.config.hubAddress, port: files.config.port }),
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
    Object.assign(this, { files, calls, copies, store, readToken, target, isRecording, onChange });
    Object.assign(this, { allowAddress, localAddress, freeBytes });
    Object.assign(this, { settleMs, settleEditMs, chunkBytes, now });
    this.closed = false;
    this.running = null;
    this.requests = new Set();
    this.sending = new Map(); // request with a call's content -> { id, ended }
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
  // `content` is the id of the call whose words or audio the body carries.
  open(method, route, { body, headers = {}, token, address, timeout = 60000, content } = {}) {
    const { host: hub, port } = this.target();
    const host = address || hub;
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
          port,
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
      const ended = new Promise((done) => request.once("close", done));
      if (content) this.sending.set(request, { id: content, ended });
      request.on("close", () => {
        this.requests.delete(request);
        this.sending.delete(request);
      });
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
  // A short note to the hub about a call it may already have let go of.
  async tell(method, route, value) {
    try {
      await this.json(method, route, { value });
    } catch (error) {
      if (error.status !== 404) throw error;
    }
  }
  pair(address, code, name, work) {
    return this.json("POST", "pair", { address, token: null, value: { code, name, work } });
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
      for (let round = 0, again = true; again && round < 3; round++) again = await this.round();
      this.health = "ok";
      this.lastSyncAt = new Date(this.now()).toISOString();
    } catch (error) {
      if (error.code === "closed") return;
      if (["paused", "recording"].includes(error.code)) this.health = "paused";
      else this.health = error.status === 401 ? "notPaired" : "offline";
    }
  }
  // The links and devices, as the hub has them now.
  learn({ epoch, me, devices, links, echad }) {
    const { state } = this.files;
    if (typeof me !== "string" || !Array.isArray(devices) || !Array.isArray(links))
      throw failure("offline");
    const policy = { me, devices, links, echad: echad === true };
    const hubEpoch = `${epoch}/${me}`;
    if (state.hubEpoch === hubEpoch && equal(state.policy, policy)) return;
    // Another hub, one that started over, or a new pairing: what was agreed no
    // longer holds, so every call is compared again. Deletions are remembered.
    if (state.hubEpoch !== hubEpoch) state.calls = {};
    Object.assign(state, { hubEpoch, policy });
    this.files.saveState();
    this.onChange();
  }
  async round() {
    // Recording, here or on the hub, pauses copying but not taking back.
    if (this.closed || !this.files.config.on) throw failure("closed");
    await this.withdraw();
    this.checkpoint();
    // The hub says so before anyone turns on a link from a work Mac.
    const work = isWorkMac(this.files.config) ? 1 : 0;
    const changes = await this.json("GET", `changes?work=${work}`);
    this.learn(changes);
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
        // Taken back, or a link was turned off, between two requests.
        if (error.status === 404 || error.code === "nowhere") return;
        failed.add(id);
        this.problems.set(id, error.code);
      }
    };
    const listed = (value) =>
      (Array.isArray(value) ? value : []).filter((entry) => ID.test(entry?.id));
    const replies = listed(changes.replies);
    const incoming = listed(changes.calls);
    const wanted = new Set(Array.isArray(changes.wants) ? changes.wants : []);
    for (const reply of replies) await each(reply.id, () => this.takeReply(reply));
    for (const { id, version } of incoming) await each(id, () => this.pull(id, version));
    for (const id of this.calls.ids()) await each(id, () => this.push(id, wanted.has(id)));
    const alive = new Set([...this.calls.ids(), ...incoming.map((entry) => entry.id)]);
    for (const id of [...this.problems.keys()]) if (!alive.has(id)) this.problems.delete(id);
    return again;
  }
  local(code) {
    return Object.assign(failure(code), { local: true });
  }

  // ---- fetching ----------------------------------------------------------
  // Whether this Mac takes updates for a call. Calls deleted here, or marked
  // to stay on this Mac, are left exactly as they are.
  refuses(id) {
    const call = this.calls.summary(id);
    return !!this.files.state.deleted[id] || (!!call && staysHere(call, this.files.config));
  }
  takes(id) {
    if (this.refuses(id)) return false;
    return !this.calls.has(id) || (!!this.calls.summary(id) && !this.calls.busy(id));
  }
  // Audio a call needs that isn't here. A take trimmed away on this Mac was
  // fetched or sent before; it stays gone.
  async fetchAudio(id, manifest, keys) {
    const here = this.calls.has(id) ? this.store.get(id).audio.map(entryKey) : [];
    const skip = new Set([...here, ...(keys || [])]);
    const arrived = [];
    for (const entry of manifest)
      if (!skip.has(entry.key))
        arrived.push({ manifest: entry, file: await this.download(id, entry) });
    return arrived;
  }
  // Merges a fetched version into this Mac's. Synchronous, so nothing can
  // change underneath.
  merge(id, document, base, arrived) {
    if (!this.calls.has(id)) return this.calls.write(document, arrived);
    const local = this.calls.document(id);
    const merged = mergeDocuments(local, document, base, {
      from: this.files.config.deviceName,
      at: new Date(this.now()).toISOString(),
    }).document;
    const changed = !equal(fingerprint(merged), fingerprint(local));
    if (arrived.length || changed || merged.fromWork !== local.fromWork)
      this.calls.write(merged, arrived);
  }
  async pull(id, version) {
    const { calls } = this.files.state;
    if (this.refuses(id)) {
      await this.tell("POST", `calls/${id}/received`, { declined: true });
      if (this.calls.has(id)) {
        calls[id] = { ...calls[id], declined: true };
        this.files.saveState();
      }
      return false;
    }
    if (!this.takes(id)) return false;
    const known = this.calls.has(id) ? calls[id] : undefined;
    if (known?.version !== version) {
      const reply = await this.json("GET", `calls/${id}`);
      const document = this.parse(() => cleanDocument(reply.document));
      const manifest = this.parse(() => cleanManifest(reply.audio));
      if (document.id !== id || typeof reply.version !== "string") throw this.local("badReply");
      const arrived = await this.fetchAudio(id, manifest, known?.keys);
      if (!this.takes(id)) return false;
      // When it already contains the change sent back from here, that change is
      // what the two versions have in common.
      const sentBefore = sentSoFar(known);
      const included = sentBefore.find((sent) => sent.version === reply.includes);
      this.merge(id, document, included ? included.print : known?.base, arrived);
      // A change this version doesn't contain may still be on its way back, so
      // what stands here now is sent again.
      const waiting = known?.sent && known.sent.version !== reply.includes;
      calls[id] = {
        sentBefore,
        ...(waiting ? { sent: { ...known.sent, complete: false } } : {}),
        origin: String(reply.origin),
        version: reply.version,
        base: fingerprint(document),
        keys: union(
          known?.keys,
          manifest.map((entry) => entry.key)
        ),
      };
      this.files.saveState();
      this.onChange();
      version = reply.version;
    }
    await this.tell("POST", `calls/${id}/received`, { version });
    return false;
  }
  // A change made on another device to a call recorded here.
  async takeReply({ id, from, version }) {
    const route = `calls/${id}/replies/${from}`;
    if (!this.calls.has(id) || this.refuses(id) || !this.takes(id)) return false;
    const known = (this.files.state.calls[id] ||= {});
    const last = known.merged?.[from];
    if (last?.version !== version) {
      const reply = await this.json("GET", route);
      const document = this.parse(() => cleanDocument(reply.document));
      const manifest = this.parse(() => cleanManifest(reply.audio));
      if (document.id !== id || typeof reply.version !== "string") throw this.local("badReply");
      const arrived = await this.fetchAudio(id, manifest, known.keys);
      if (!this.takes(id)) return false;
      const base = laterBase(cleanPrint(reply.base), last?.print, this.calls.document(id));
      this.merge(id, document, base, arrived);
      known.merged = {
        ...known.merged,
        [from]: { version: reply.version, print: fingerprint(document) },
      };
      this.files.saveState();
      this.onChange();
      version = reply.version;
    }
    await this.tell("POST", route, { version });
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
  // Whether a call may leave (sharingRule.js) and has somewhere to go
  // (links.js). A change to a call from elsewhere can only go back there.
  maySend(id) {
    if (this.files.state.deleted[id] || !this.calls.decision(id).send) return false;
    if (!this.calls.summary(id).received) return this.calls.destinations(id).to.length > 0;
    const { policy, calls } = this.files.state;
    const origin = calls[id]?.origin;
    return !!origin && linked(this.calls.links(), policy.me, origin);
  }
  // Asked again before every request that carries content.
  mustSend(id) {
    this.checkpoint();
    if (!this.maySend(id)) throw this.local("withdrawn");
  }
  // What this Mac still has to send of a call, or null.
  pending(id, wanted) {
    if (!this.maySend(id) || this.calls.busy(id)) return null;
    const call = this.calls.summary(id);
    const known = this.files.state.calls[id];
    if (call.received) {
      const audio = call.audio.filter((entry) => !known.keys.includes(entryKey(entry)));
      const { sent } = known;
      // Undoing a change that was already sent back is a change too.
      if (!sent && !audio.length && equal(known.base, call.fingerprint)) return null;
      const keys = audio.map(entryKey).sort();
      const done = sent?.complete && equal(sent.print, call.fingerprint) && equal(sent.keys, keys);
      return done && !wanted ? null : { call, audio, settle: this.settleEditMs };
    }
    // An empty call is not worth sending, but emptying a shared one is an edit.
    if (call.blank && !known?.version) return null;
    const done =
      known?.complete &&
      equal(known.base, call.fingerprint) &&
      equal(known.keys, call.keys) &&
      equal(known.sendTo, call.sendTo || null);
    if (done && !wanted) return null;
    return { call, audio: call.audio, settle: known?.version ? this.settleEditMs : this.settleMs };
  }
  async push(id, wanted) {
    const { state } = this.files;
    if (state.calls[id]?.declined && !this.refuses(id)) {
      // Updates are welcome here again.
      await this.tell("POST", `calls/${id}/received`, { declined: false });
      delete state.calls[id].declined;
      this.files.saveState();
      return true;
    }
    const work = this.pending(id, wanted);
    if (!work) return false;
    const { call, audio, settle } = work;
    if (this.now() - Date.parse(call.updatedAt) < settle) return false;
    try {
      const manifest = [];
      for (const entry of audio) {
        this.mustSend(id);
        manifest.push(await this.readable(() => this.copies.manifest(id, entry)));
      }
      this.mustSend(id);
      if (this.calls.busy(id)) return false;
      const document = this.calls.document(id);
      const known = (state.calls[id] ||= {});
      const { sendTo = null } = this.calls.summary(id);
      let record;
      if (call.received) {
        known.sentBefore = sentSoFar(known);
        record = known.sent = { print: fingerprint(document), complete: false };
        record.keys = manifest.map((entry) => entry.key).sort();
      } else {
        // Remembered before anything is sent, so it can always be taken back.
        record = Object.assign(known, { offered: true, stopped: false, complete: false, sendTo });
      }
      this.files.saveState();
      const includes = Object.entries(known.merged || {}).map(([from, last]) => [
        from,
        last.version,
      ]);
      const reply = await this.json("PUT", `calls/${id}`, {
        value: {
          document,
          audio: manifest,
          ...(call.received
            ? { base: known.base }
            : { sendTo, includes: Object.fromEntries(includes) }),
        },
        content: id,
        timeout: 5 * 60000,
      });
      record.version = String(reply.version);
      if (!call.received) {
        known.base = fingerprint(document);
        known.keys = manifest.map((entry) => entry.key).sort();
      }
      this.files.saveState();
      for (const sha of Array.isArray(reply.missing) ? reply.missing : []) {
        const index = manifest.findIndex((entry) => entry.sha256 === sha);
        if (index < 0) throw this.local("badReply");
        this.mustSend(id);
        const copy = await this.readable(() => this.copies.prepare(id, audio[index]));
        // The copy was made again and differs: announce the new one first.
        if (copy.manifest.sha256 !== sha) return true;
        await this.upload(id, copy);
      }
      record.complete = true;
      this.files.saveState();
      return false;
    } catch (error) {
      if (error.code === "withdrawn") {
        await this.withdraw();
        return false;
      }
      if (error.status === 423 && error.code !== "recording") return false;
      throw error;
    }
  }
  // One call's transcript and notes to Echad, by way of the hub. Only ever
  // called for a tap on that call; no pass, retry or link leads here.
  // `gift` and `print` are from the tap (gift(), below); `request` names that tap.
  async give(id, { gift, print, again = false, request }) {
    this.checkpoint();
    if (this.calls.whyNotEchad(id)) throw this.local("refused");
    const { received } = this.calls.summary(id);
    const value = { gift, received, again, request };
    const { at } = await this.json("POST", `calls/${id}/echad`, { value, content: id });
    // Deleted here while it was on its way.
    if (!this.calls.has(id)) return;
    (this.files.state.given ||= {})[id] = { at: String(at), print };
    this.files.saveState();
  }
  // What Echad would get of this call as it is now.
  gift(id) {
    return {
      gift: toGift(this.store.get(id), this.files.config.deviceName),
      print: textPrint(this.calls.summary(id).fingerprint),
    };
  }
  async readable(work) {
    try {
      return await work();
    } catch {
      throw this.local("audioUnreadable");
    }
  }
  async upload(id, { path: file, manifest }) {
    const route = `calls/${id}/uploads/${manifest.sha256}`;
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
        state = await this.json("PUT", `${route}?offset=${offset}`, {
          body: buffer,
          content: id,
          timeout: 5 * 60000,
        });
        this.report("sending", state.complete ? manifest.size : state.received, manifest.size);
      }
    } finally {
      await input.close();
    }
  }
  // Takes back calls, and changes to calls from elsewhere, that may no longer
  // leave or have nowhere to go, and tells the hub about calls deleted here.
  async withdraw() {
    const { state } = this.files;
    // First, and only with requests a recording hub accepts.
    for (const id of Object.keys(state.calls)) await this.takeBack(id);
    for (const [id, how] of Object.entries(state.deletedOwn || {})) {
      await this.tell("DELETE", `calls/${id}${how === "leave" ? "?leave" : ""}`);
      delete state.deletedOwn[id];
      this.files.saveState();
    }
    for (const id of Object.keys(state.deletedCopies || {})) {
      await this.tell("POST", `calls/${id}/received`, { declined: true });
      delete state.deletedCopies[id];
      this.files.saveState();
    }
  }
  async takeBack(id) {
    const known = this.files.state.calls[id];
    const call = this.calls.summary(id);
    if (!known || !call) return;
    const { send } = this.calls.decision(id);
    if (call.received) {
      // A change on its way back that nobody has fetched yet.
      if (!known.sent || send) return;
      await this.tell("DELETE", `calls/${id}`);
      known.sentBefore = sentSoFar(known);
      delete known.sent;
    } else {
      if (!known.offered || known.stopped) return;
      if (send && this.calls.destinations(id).to.length) return;
      await this.tell("DELETE", `calls/${id}`);
      Object.assign(known, { stopped: true, complete: false });
    }
    this.files.saveState();
  }
  // A call was just marked to stay. What hasn't left this Mac yet doesn't, and
  // the hub is told now, whatever a pass is doing. If it can't be reached, the
  // next pass tells it.
  async stopSending(id) {
    const inFlight = [...this.sending].filter(([, sending]) => sending.id === id);
    for (const [request] of inFlight)
      // Cut short, a request is worthless to the hub. One that has left whole is
      // waited for instead: overtaking it would let it share the call again.
      if (!request.writableFinished || request.socket?.connecting)
        request.destroy(failure("withdrawn"));
    await Promise.all(inFlight.map(([, { ended }]) => ended));
    if (!this.closed) await this.takeBack(id).catch(() => {});
  }
}

module.exports = { SyncMember };
