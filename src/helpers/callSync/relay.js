// The hub's record of calls passing through: who sent each one, who may have
// it, who already does, and what still has to be held for them. Every question
// about access is answered here from the current links, so turning one off
// takes effect on the next request.
//
// entry: {
//   origin, createdAt, sendTo,   who recorded it, and any choice for this call
//   version, content, audio,     the newest text and audio list from there
//   includes,                    device -> its last change that is part of it
//   got,                         device -> { version, keys } or { declined }
//   replies,                     device -> { version, audio } changes going back
//   stopped, left                kept, or deleted, where it was recorded
//   shown                        phones may see it: all of it has arrived
// }
// No title or text is in here; those are in HeldFiles, encrypted.
const { HUB, audience, linked } = require("./links");
const { hash } = require("./callDocument");

class Relay {
  // inLibrary(id, audio): this Mac's own library has that exact audio, so it
  // needn't be held a second time.
  constructor({ files, held, inLibrary }) {
    this.files = files;
    this.held = held;
    this.inLibrary = inLibrary;
    this.entries = files.state.relay ||= {};
  }
  devices() {
    return [{ id: HUB, kind: "mac", name: this.files.config.deviceName }, ...this.files.devices];
  }
  device(id) {
    return this.devices().find((device) => device.id === id);
  }
  nextVersion() {
    this.files.state.relayCount = (this.files.state.relayCount || 0) + 1;
    return `${this.files.state.epoch}:${this.files.state.relayCount}`;
  }

  // ---- who may have it ---------------------------------------------------
  audience(id) {
    const entry = this.entries[id];
    if (!entry || entry.stopped || !this.device(entry.origin)) return [];
    return audience(
      { from: entry.origin, createdAt: entry.createdAt, sendTo: entry.sendTo },
      this.files.links,
      this.devices()
    ).to;
  }
  // Macs in the audience that don't have the newest version yet.
  pending(id) {
    const { got, version, left } = this.entries[id];
    return this.audience(id).filter(
      (to) =>
        this.device(to).kind === "mac" &&
        !got[to]?.declined &&
        got[to]?.version !== version &&
        // Deleted where it was recorded: what isn't here will never come.
        (!left || this.ready(id, to))
    );
  }
  phones(id) {
    return this.audience(id).filter((to) => this.device(to).kind === "phone");
  }
  complete(id) {
    return (
      this.held.hasText(id, "call") && this.entries[id].audio.every((audio) => this.here(id, audio))
    );
  }
  shows(id, phone) {
    return !!this.entries[id]?.shown && this.phones(id).includes(phone);
  }
  here(id, audio) {
    return this.held.hasAudio(id, audio.sha256) || this.inLibrary(id, audio);
  }
  needs(id, to) {
    const keys = this.entries[id].got[to]?.keys || [];
    return this.entries[id].audio.filter((audio) => !keys.includes(audio.key));
  }
  // Whether everything a Mac needs from this call is on the hub.
  ready(id, to) {
    return this.held.hasText(id, "call") && this.needs(id, to).every((audio) => this.here(id, audio));
  }
  // Audio someone is still to get, or to play.
  needed(id) {
    if (this.phones(id).length) return this.entries[id].audio;
    return [...new Set(this.pending(id).flatMap((to) => this.needs(id, to)))];
  }
  // Audio the recording Mac still has to send.
  missing(id) {
    return this.needed(id)
      .filter((audio) => !this.here(id, audio))
      .map((audio) => audio.sha256);
  }
  wants(id) {
    return (
      this.pending(id).length + this.phones(id).length > 0 &&
      (!this.held.hasText(id, "call") || this.missing(id).length > 0)
    );
  }
  // A change made on `from` may go back to where the call was recorded.
  mayReply(id, from) {
    const entry = this.entries[id];
    return (
      !!entry?.got[from]?.version &&
      !entry.stopped &&
      !entry.left &&
      from !== entry.origin &&
      !!this.device(entry.origin) &&
      linked(this.files.links, from, entry.origin)
    );
  }
  replyMissing(id, from) {
    return this.entries[id].replies[from].audio
      .filter((audio) => !this.here(id, audio))
      .map((audio) => audio.sha256);
  }
  replyReady(id, from) {
    return (
      this.mayReply(id, from) &&
      this.held.hasText(id, `from-${from}`) &&
      !this.replyMissing(id, from).length
    );
  }

  // ---- changes -----------------------------------------------------------
  // The newest version from the Mac that recorded the call.
  put(origin, document, audio, { sendTo, includes }) {
    const { id, createdAt } = document;
    const previous = this.entries[id];
    const next = {
      ...(previous || { got: {}, replies: {} }),
      origin,
      createdAt,
      sendTo,
      includes,
      stopped: false,
    };
    // Sent again on purpose.
    delete this.files.state.takenBack?.[id];
    // Judged with the new facts before anything is stored.
    this.entries[id] = next;
    if (!this.audience(id).length) {
      if (previous) this.entries[id] = { ...previous, sendTo, stopped: false };
      else delete this.entries[id];
      this.tidy(id);
      this.files.saveState();
      return null;
    }
    const content = hash([document, audio]);
    if (previous?.content !== content) next.version = this.nextVersion();
    Object.assign(next, { content, audio });
    if (this.pending(id).length || this.phones(id).length)
      this.held.writeText(id, "call", document);
    this.tidy(id);
    this.files.saveState();
    return { version: next.version, missing: this.missing(id) };
  }
  // A change from a Mac that received the call, held for the one that recorded it.
  reply(from, document, base, audio) {
    const { id } = document;
    const entry = this.entries[id];
    this.held.writeText(id, `from-${from}`, { document, base });
    entry.replies[from] = { version: this.nextVersion(), audio };
    // It has this audio already; it must not be sent back.
    entry.got[from].keys = [
      ...new Set([...entry.got[from].keys, ...audio.map((item) => item.key)]),
    ];
    this.tidy(id);
    this.files.saveState();
    return { version: entry.replies[from].version, missing: this.replyMissing(id, from) };
  }
  received(id, to, version) {
    const entry = this.entries[id];
    if (entry.version === version)
      entry.got[to] = {
        version,
        keys: [
          ...new Set([...(entry.got[to]?.keys || []), ...entry.audio.map((audio) => audio.key)]),
        ],
      };
    this.tidy(id);
    this.files.saveState();
  }
  // Deleted or kept on a Mac that receives it: don't wait for that Mac.
  decline(id, to, declined) {
    const { declined: _old, ...got } = this.entries[id].got[to] || {};
    this.entries[id].got[to] = declined ? { ...got, declined: true } : got;
    this.tidy(id);
    this.files.saveState();
  }
  replyTaken(id, from, version) {
    if (this.entries[id].replies[from]?.version === version) this.dropReply(id, from);
  }
  dropReply(id, from) {
    delete this.entries[id].replies[from];
    this.tidy(id);
    this.files.saveState();
  }
  // The Mac that recorded this call took it back (kept it, or sends it nowhere
  // now), so a copy on another Mac isn't that Mac's to give to Echad.
  takenBack(id, from, received) {
    const entry = Object.hasOwn(this.entries, id) ? this.entries[id] : undefined;
    if (entry) return entry.origin !== from && entry.stopped === true;
    return received && !!this.files.state.takenBack?.[id];
  }
  // Kept on the Mac that recorded it, or sent nowhere by choice.
  stop(id) {
    this.entries[id].stopped = true;
    this.tidy(id);
    this.files.saveState();
  }
  // Deleted on the Mac that recorded it.
  leave(id) {
    this.entries[id].left = true;
    this.tidy(id);
    this.files.saveState();
  }
  forgetDevice(id) {
    for (const [call, entry] of Object.entries(this.entries)) {
      delete entry.got[id];
      delete entry.replies[id];
      if (entry.origin !== id) continue;
      if (entry.stopped) this.files.rememberTakenBack(call);
      delete this.entries[call];
    }
    this.tidyAll();
  }

  // ---- letting go --------------------------------------------------------
  // Deletes whatever is held for this call that nobody is waiting for.
  tidy(id) {
    const entry = this.entries[id];
    if (!entry) return this.held.drop(id);
    const pending = this.pending(id);
    const phones = this.phones(id);
    // A phone sees a call once all of it is here, and keeps seeing it while a
    // later take arrives.
    entry.shown = phones.length > 0 && (!!entry.shown || this.complete(id));
    const keep = new Set(pending.flatMap((to) => this.needs(id, to)).map((audio) => audio.sha256));
    if (phones.length)
      for (const audio of entry.audio)
        if (!this.inLibrary(id, audio)) keep.add(audio.sha256);
    for (const from of Object.keys(entry.replies)) {
      if (!this.mayReply(id, from)) delete entry.replies[from];
      else for (const audio of entry.replies[from].audio) keep.add(audio.sha256);
    }
    if (!pending.length && !phones.length) this.held.removeText(id, "call");
    for (const name of this.held.names(id)) {
      const from = /^from-(.+)\.text$/.exec(name)?.[1];
      if (from && !entry.replies[from]) this.held.removeText(id, `from-${from}`);
    }
    this.held.keepAudio(id, (sha) => keep.has(sha));
  }
  tidyAll() {
    for (const id of new Set([...Object.keys(this.entries), ...this.held.ids()])) this.tidy(id);
    this.files.saveState();
  }

  // ---- what a Mac is told ------------------------------------------------
  changesFor(me) {
    const calls = [];
    const replies = [];
    const wants = [];
    for (const [id, entry] of Object.entries(this.entries)) {
      if (entry.origin === me) {
        if (this.wants(id)) wants.push(id);
        for (const from of Object.keys(entry.replies))
          if (this.replyReady(id, from))
            replies.push({ id, from, version: entry.replies[from].version });
      } else {
        if (this.pending(id).includes(me) && this.ready(id, me))
          calls.push({ id, version: entry.version });
        if (entry.replies[me] && this.mayReply(id, me) && !this.replyReady(id, me)) wants.push(id);
      }
    }
    return {
      epoch: this.files.state.epoch,
      me,
      devices: this.devices()
        .filter((device) => device.id !== me)
        .map(({ id, kind, name }) => ({ id, kind, name })),
      links: this.files.links.filter((link) => link.from === me || link.to === me),
      echad: !!this.files.config.echadFolder,
      calls,
      replies,
      wants,
    };
  }
  // What is waiting for each Mac, and how much room all of it takes.
  waiting() {
    const counts = {};
    let bytes = 0;
    for (const [id, entry] of Object.entries(this.entries)) {
      for (const to of this.pending(id)) counts[to] = (counts[to] || 0) + 1;
      for (const from of Object.keys(entry.replies))
        if (this.mayReply(id, from)) counts[entry.origin] = (counts[entry.origin] || 0) + 1;
      bytes += this.held.bytes(id);
    }
    return { counts, bytes };
  }
}

module.exports = { Relay };
