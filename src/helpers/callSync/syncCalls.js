// This Mac's call library as sync sees it.
const fs = require("fs");
const path = require("path");
const { sharingDecision, echadDecision, recordedAtWork, isWorkMac } = require("./sharingRule");
const { toDocument, fingerprint, isBlank, hasSpeech, toItemPatch } = require("./callDocument");
const { entryKey } = require("./audioCopies");
const { audience } = require("./links");
const { exportBlock } = require("../../utils/callTranscript.mjs");

const ACTIVE = ["recording", "queued", "transcribing"];

class SyncCalls {
  constructor({ store, files, copies, isBusy = () => false, now = Date.now }) {
    this.store = store;
    this.files = files;
    this.copies = copies;
    this.isBusy = isBusy;
    this.now = now;
    this.cache = new Map();
  }
  has(id) {
    return this.store.index.ids.includes(id);
  }
  ids() {
    return [...this.store.index.ids];
  }
  // Small facts about a call, re-read only when its file changes. Null when it
  // can't be read, and a call that can't be read is never sent.
  summary(id) {
    if (!this.has(id)) return null;
    try {
      const stat = fs.statSync(path.join(this.store.directory(id), "session.json"));
      const stamp = `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
      const cached = this.cache.get(id);
      if (cached?.stamp === stamp) return cached.value;
      const item = this.store.get(id);
      const document = toDocument(item, this.files.config.deviceName);
      const audio = this.copies.present(item);
      const value = {
        id,
        title: item.title,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
        status: item.status,
        sharing: item.sharing,
        sendTo: item.sendTo,
        received: item.received === true,
        fromWork: item.fromWork === true,
        recordedHere: item.recordedHere === true,
        audio,
        keys: audio.map(entryKey).sort(),
        blank: isBlank(document) && !audio.length,
        exportBlock: exportBlock(item),
        fingerprint: fingerprint(document),
      };
      this.cache.set(id, { stamp, value });
      return value;
    } catch {
      return null;
    }
  }
  decision(id) {
    const call = this.summary(id);
    if (!call) return { send: false, reason: "unreadable" };
    return sharingDecision(call, this.files.config);
  }
  // Why this call can't be given to Echad right now, or null. The first reason
  // is always sharingRule's.
  whyNotEchad(id) {
    const call = this.summary(id);
    if (!call) return "unreadable";
    const { send, reason } = echadDecision(call, this.files.config);
    if (!send) return reason;
    if (this.busy(id)) return "busy";
    return call.exportBlock;
  }
  // This Mac's links, as last told by the hub. Out of a work Mac, only those
  // turned on by someone who was told that every call goes.
  links() {
    const { policy } = this.files.state;
    const told = (link) => !isWorkMac(this.files.config) || link.from !== policy.me || link.work;
    return (policy?.links || []).filter(told);
  }
  // Where the links (or a choice for this one call) send a call recorded here,
  // as last told by the hub: { to: [device ids], reason }.
  destinations(id) {
    const call = this.summary(id);
    const { policy } = this.files.state;
    if (!call || !policy) return { to: [], reason: "nowhere" };
    return audience(
      { from: policy.me, createdAt: call.createdAt, sendTo: call.sendTo },
      this.links(),
      policy.devices
    );
  }
  // In use on this Mac right now: neither read for sending nor written to.
  busy(id) {
    const call = this.summary(id);
    return this.isBusy(id) || ACTIVE.includes(call?.status);
  }
  document(id) {
    const { config } = this.files;
    const fromWork = recordedAtWork(this.summary(id) || {}, config);
    return toDocument({ ...this.store.get(id), fromWork }, config.deviceName);
  }
  // Writes a merged document plus newly arrived audio (already checksummed).
  // Synchronous on purpose: no edit, delete or recording can interleave.
  write(document, arrived = []) {
    const id = document.id;
    const existing = this.has(id) ? this.store.get(id) : null;
    const directory = this.store.syncedDirectory(id);
    const added = arrived.map(({ manifest, file }, index) =>
      this.copies.place(
        directory,
        manifest,
        file,
        arrived.slice(index + 1).some((later) => later.file === file)
      )
    );
    added.forEach((entry, index) => this.copies.remember(id, entry, arrived[index].manifest));
    const audio = [...(existing?.audio || []), ...added];
    const patch = {
      ...toItemPatch(document),
      ...(added.length || !existing
        ? {
            audio,
            recordedDuration: Math.max(existing?.recordedDuration || 0, document.recordedDuration),
          }
        : {}),
      syncedAt: new Date(this.now()).toISOString(),
    };
    const speechChanged =
      existing &&
      fingerprint(document).speech !== fingerprint(toDocument(existing, "")).speech;
    if (!existing || added.length || speechChanged) {
      const ready = hasSpeech(document.speech);
      Object.assign(patch, {
        status: ready ? "ready" : audio.length ? "recorded" : "draft",
        needsTranscription: !ready && audio.length > 0,
        lastError: null,
        lastErrorCode: null,
        lastErrorStatus: null,
        lastErrorDetail: null,
      });
    }
    return existing
      ? this.store.update(id, patch)
      : this.store.addSynced(id, { ...patch, createdAt: document.createdAt });
  }
}

module.exports = { SyncCalls, ACTIVE };
