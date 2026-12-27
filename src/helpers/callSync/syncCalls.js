// The call library as sync sees it. Used by both the hub and members.
const fs = require("fs");
const path = require("path");
const { sharingDecision } = require("./sharingRule");
const { toDocument, fingerprint, isBlank, hasSpeech, toItemPatch } = require("./callDocument");
const { entryKey } = require("./audioCopies");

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
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
        status: item.status,
        sharing: item.sharing,
        received: item.received === true,
        audio,
        keys: audio.map(entryKey).sort(),
        blank: isBlank(document) && !audio.length,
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
  // In use on this Mac right now: neither read for sending nor written to.
  busy(id) {
    const call = this.summary(id);
    return this.isBusy(id) || ACTIVE.includes(call?.status);
  }
  document(id) {
    return toDocument(this.store.get(id), this.files.config.deviceName);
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
