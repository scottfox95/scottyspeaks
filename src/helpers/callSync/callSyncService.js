// Owns sync on this Mac: settings, the hub server, the sync schedule, and what
// the app shows about it. No Electron in here, so tests and the phone preview
// run it as is.
const fs = require("fs");
const crypto = require("crypto");
const { SyncFiles } = require("./syncFiles");
const { SyncCalls } = require("./syncCalls");
const { AudioCopies } = require("./audioCopies");
const { SyncHub } = require("./syncHub");
const { SyncMember } = require("./syncMember");
const { SHARING, unanswered } = require("./sharingRule");
const { HUB, linked } = require("./links");
const { whereCalls } = require("./whereCalls");
const { tailnetAddress, isTailnetAddress } = require("./tailnet");
const { transcriptText, toDocument, hash } = require("./callDocument");
const { toGift, textPrint, giftText, giftName } = require("./echadFile");

const EVERY_MS = 60000;
const UNDO_MS = 7000;
const SWEEP_MS = 6 * 3600 * 1000;

class CallSyncService {
  constructor({
    root,
    store,
    audioEvidence,
    vault, // { read(), write(token), clear() } for this Mac's own token
    keyVault, // the same, for the key to what the hub holds in passing
    isBusy,
    isRecording,
    isAdvanced = () => true,
    strings,
    onChange = () => {},
    onQuestion = () => {},
    address = tailnetAddress,
    allowAddress = isTailnetAddress,
    everyMs = EVERY_MS,
    undoMs = UNDO_MS,
    timing = {},
  }) {
    this.undoMs = undoMs;
    this.giving = new Map(); // call id -> { timer } | { sending } | { failed }
    this.files = new SyncFiles(root);
    this.store = store;
    this.vault = vault;
    this.keyVault = keyVault;
    this.isAdvanced = isAdvanced;
    this.onChange = onChange;
    this.onQuestion = onQuestion;
    this.address = address;
    this.allowAddress = allowAddress;
    this.everyMs = everyMs;
    this.copies = new AudioCopies({ store, files: this.files });
    this.calls = new SyncCalls({ store, files: this.files, copies: this.copies, isBusy });
    const shared = { files: this.files, copies: this.copies, store, isRecording, allowAddress };
    this.makeHub = () =>
      new SyncHub({
        ...shared,
        audioEvidence,
        key: this.heldKey(),
        strings,
        onChange,
        // Something arrived that this Mac itself may be a receiver of.
        onArrived: (device) => {
          if (device.id !== HUB) void this.member?.sync();
        },
        ...timing,
      });
    // On the hub, its own library syncs with a token that is never written down.
    this.makeMember = (hub) =>
      new SyncMember({
        ...shared,
        calls: this.calls,
        readToken: hub ? () => hub.token : () => this.vault.read(),
        ...(hub ? { target: () => ({ host: this.listeningOn, port: this.port }) } : {}),
        onChange,
        localAddress: address,
        ...timing,
      });
    this.hub = null;
    this.member = null;
    this.hubState = "off"; // off | listening | noTailscale | portBusy | noKeychain
    this.listeningOn = null;
    this.asked = new Set();
    this.questionsFrom = new Date().toISOString();
    this.queue = Promise.resolve();
    store.deleteListeners.push((id) => {
      this.hub?.beforeDelete(id);
      const kept = ["keep", "work"].includes(this.calls.summary(id)?.sharing);
      this.files.markDeleted(id, kept ? "stop" : "leave");
    });
  }
  get config() {
    return this.files.config;
  }
  active() {
    return this.config.mode !== "off" && this.config.on && this.isAdvanced();
  }
  start() {
    const sweep = () =>
      this.files.sweep({
        needed: (id) => !!this.files.state.relay?.[id] && !!this.hub?.relay.pending(id).length,
      });
    this.timer = setInterval(() => void this.tick(), this.everyMs);
    this.timer.unref?.();
    this.sweeper = setInterval(sweep, SWEEP_MS);
    this.sweeper.unref?.();
    return this.tick().finally(sweep);
  }
  async stop() {
    clearInterval(this.timer);
    clearInterval(this.sweeper);
    for (const { timer } of this.giving.values()) clearTimeout(timer);
    this.giving.clear();
    await this.serial(() => this.halt());
  }
  serial(work) {
    const next = this.queue.then(work);
    this.queue = next.catch(() => {});
    return next;
  }
  async halt() {
    const { hub, member } = this;
    this.hub = this.member = this.listeningOn = null;
    this.hubState = "off";
    await member?.close();
    await hub?.stop();
  }
  // The key to held calls. A keychain that can't be read right now throws, and
  // nothing held is touched. Only when there is no key at all is a new one made;
  // what was held can't be read then, so the Macs are asked to send it again.
  heldKey() {
    const saved = Buffer.from(this.keyVault.read(), "base64");
    if (saved.length === 32) return saved;
    const key = crypto.randomBytes(32);
    this.keyVault.write(key.toString("base64"));
    this.files.clearHeld();
    return key;
  }
  // Brings what is running in line with the settings, then runs one pass.
  async tick() {
    await this.serial(async () => {
      if (!this.active()) return this.halt();
      if (this.config.mode === "hub") {
        const host = this.address();
        if (this.hub && host === this.listeningOn) return;
        await this.halt();
        if (!host) {
          this.hubState = "noTailscale";
          return;
        }
        let hub;
        try {
          hub = this.makeHub();
        } catch {
          this.hubState = "noKeychain";
          return;
        }
        try {
          this.port = (await hub.start(host, this.config.port)).port;
          this.hub = hub;
          this.listeningOn = host;
          this.hubState = "listening";
          this.member = this.makeMember(hub);
        } catch {
          this.hubState = "portBusy";
        }
      } else if (!this.member) this.member = this.makeMember();
    });
    this.ask();
    this.onChange();
    await this.member?.sync();
  }
  // "Aravo or mine?" once per finished call that has somewhere to go: one
  // nudge, then the call itself keeps showing the question.
  ask() {
    if (!this.active()) return;
    for (const id of this.calls.ids()) {
      if (this.asked.has(id) || this.callState(id) !== "ask") continue;
      const call = this.calls.summary(id);
      if (call.blank || this.calls.busy(id) || call.updatedAt < this.questionsFrom) continue;
      this.asked.add(id);
      this.onQuestion(id);
    }
  }

  // ---- settings ----------------------------------------------------------
  async becomeHub() {
    if (this.config.workMac === true) throw new Error("callSync.errors.workHub");
    await this.serial(() => this.halt());
    this.forgetAgreed();
    this.files.setConfig({ mode: "hub", on: true, workMac: false });
    await this.tick();
  }
  async join({ address, code, workMac, workName = "" } = {}) {
    if (typeof workMac !== "boolean") throw new Error("callSync.errors.chooseMac");
    const host = String(address || "").trim();
    if (!this.allowAddress(host)) throw new Error("callSync.errors.address");
    await this.serial(() => this.halt());
    let reply;
    try {
      reply = await this.makeMember().pair(host, code, this.config.deviceName);
    } catch (error) {
      throw new Error(
        error.status === 403 ? "callSync.errors.code" : "callSync.errors.unreachable"
      );
    }
    this.vault.write(reply.token);
    if (!workMac) this.holdUnanswered();
    this.forgetAgreed();
    this.files.setConfig({
      mode: "member",
      on: true,
      hubAddress: host,
      hubName: String(reply.hubName || "").slice(0, 60),
      workMac,
      workName: String(workName).trim().slice(0, 40),
    });
    void this.tick();
  }
  // Links belong to one pairing. Until the hub says otherwise, nothing goes
  // anywhere. Devices chosen for single calls belonged to it too: those calls
  // stay here until someone chooses again.
  forgetAgreed() {
    for (const id of this.calls.ids())
      if (this.calls.summary(id)?.sendTo?.length) this.store.update(id, { sendTo: [] });
    const { state } = this.files;
    delete state.policy;
    delete state.hubEpoch;
    delete state.deletedOwn;
    delete state.deletedCopies;
    state.calls = {};
    this.files.saveState();
  }
  async setOn(on) {
    if (this.config.mode === "off") return;
    this.files.setConfig({ on: on === true });
    void this.tick();
    if (!on) await this.serial(() => this.halt());
  }
  async leave() {
    const hub = this.config.mode === "hub";
    await this.serial(() => this.halt());
    if (hub) {
      this.files.devices = [];
      this.files.links = [];
      this.files.saveDevices();
      this.files.dropHeld();
      this.keyVault.clear();
    }
    this.vault.clear();
    this.forgetAgreed();
    this.files.setConfig({
      mode: "off",
      on: false,
      hubAddress: "",
      hubName: "",
      echadFolder: "",
    });
    this.onChange();
  }
  // Calls a work Mac never got an answer about stay unanswered when the Mac is
  // relabelled as a personal one, instead of starting to leave.
  holdUnanswered() {
    if (this.config.workMac !== true) return;
    for (const id of this.calls.ids()) {
      const call = this.calls.summary(id);
      if (call && !call.sharing && unanswered(call)) this.store.update(id, { sharing: "ask" });
    }
  }
  setWorkMac({ workMac, workName }) {
    if (typeof workMac !== "boolean") throw new Error("callSync.errors.chooseMac");
    if (workMac && this.config.mode === "hub") throw new Error("callSync.errors.workHub");
    if (!workMac) this.holdUnanswered();
    this.files.setConfig({
      workMac,
      ...(workName === undefined ? {} : { workName: String(workName).trim().slice(0, 40) }),
    });
    this.onChange();
  }
  runningHub() {
    if (!this.hub) throw new Error("callSync.errors.hubOff");
    return this.hub;
  }
  createCode(kind) {
    return this.runningHub().createCode(kind);
  }
  cancelCode() {
    this.hub?.cancelCode();
  }
  removeDevice(id) {
    this.runningHub().removeDevice(id);
    this.onChange();
    void this.member.sync();
  }
  // Who sends to whom: one direction between two devices, on or off.
  setLink({ from, to, on, earlier } = {}) {
    this.runningHub().setLink({ from, to, on, earlier });
    this.onChange();
    void this.member.sync();
  }
  syncNow() {
    return this.tick();
  }

  // ---- one call ----------------------------------------------------------
  setSharing(id, sharing) {
    if (!SHARING.includes(sharing)) throw new Error("Invalid choice");
    if (sharing !== "mine") this.undoGive(id);
    const item = this.store.update(id, { sharing });
    this.onChange();
    return item;
  }
  // Devices for this one call, over the links; null goes back to the links.
  setDestinations(id, to) {
    if (this.store.get(id).received) throw new Error("Only for calls recorded on this Mac");
    const known = (this.files.state.policy?.devices || []).map((device) => device.id);
    const sendTo = Array.isArray(to) ? known.filter((device) => to.includes(device)) : null;
    const item = this.store.update(id, { sendTo });
    this.onChange();
    return item;
  }
  // ---- Echad --------------------------------------------------------------
  // The folder Echad picks files up from, on the hub. Null turns giving off.
  setEchadFolder(folder) {
    this.runningHub();
    if (folder) {
      try {
        if (!fs.statSync(folder).isDirectory()) throw new Error();
        fs.accessSync(folder, fs.constants.W_OK);
      } catch {
        throw new Error("callSync.errors.echadFolder");
      }
    }
    this.files.setConfig({ echadFolder: folder || "" });
    // Turned off or moved: taps still waiting are undone, old failures forgotten.
    for (const id of [...this.giving.keys()]) this.undoGive(id);
    // The other Macs hear of it at their next check.
    const { policy } = this.files.state;
    if (policy) policy.echad = !!folder;
    this.files.saveState();
    this.onChange();
  }
  // A tap on one call. It waits a few seconds so it can be undone, then goes
  // once; the sharing rule is asked now and again as it leaves. Closing the app
  // in between sends nothing.
  giveToEchad(id, again = false) {
    if (!this.active() || !this.files.state.policy?.echad) throw new Error("callSync.errors.echadOff");
    if (this.calls.whyNotEchad(id)) throw new Error("callSync.errors.echadRefused");
    if (!this.member) throw new Error("callSync.errors.echadRefused");
    const before = this.giving.get(id);
    if (before && !before.failed) return;
    // Trying again after a failure is still the same request, so the hub can
    // tell a lost answer from a wish for a second file. The text is the call as
    // it was at the tap: an edit in the next few seconds doesn't go.
    const tap = {
      ...(before?.tap || { again, request: crypto.randomUUID() }),
      ...this.member.gift(id),
    };
    const timer = setTimeout(() => void this.sendToEchad(id, tap), this.undoMs);
    this.giving.set(id, { timer });
    this.onChange();
  }
  undoGive(id) {
    const giving = this.giving.get(id);
    if (!giving || giving.sending) return;
    clearTimeout(giving.timer);
    this.giving.delete(id);
    this.onChange();
  }
  async sendToEchad(id, tap) {
    this.giving.set(id, { sending: true });
    this.onChange();
    try {
      if (!this.member) throw Object.assign(new Error(), { code: "offline" });
      await this.member.give(id, tap);
      this.giving.delete(id);
    } catch (error) {
      // Marked, deleted or recorded into since the tap: the call says why itself.
      if (error.code === "refused" || !this.calls.has(id)) this.giving.delete(id);
      else {
        const known = { paused: "recording", recording: "recording" };
        const failed = ["takenBack", "echadFolder", "echadOff"].includes(error.code)
          ? error.code
          : known[error.code] || (error.status ? "other" : "offline");
        this.giving.set(id, { failed, tap: { again: tap.again, request: tap.request } });
      }
    }
    this.onChange();
  }
  // What to show about one call and Echad.
  echadState(id) {
    const given = this.files.state.given?.[id];
    const call = this.calls.summary(id);
    const { sending, failed } = this.giving.get(id) || {};
    return {
      blocked: this.calls.whyNotEchad(id),
      going: !this.giving.has(id) || failed ? null : sending ? "sending" : "soon",
      failed: failed || null,
      givenAt: given?.at || null,
      changed: !!given && !!call && textPrint(call.fingerprint) !== given.print,
    };
  }
  // Exactly the file Echad would get, to look at first.
  echadFile(id) {
    const gift = toGift(this.store.get(id), this.config.deviceName);
    return { name: `${giftName(gift)}.md`, text: giftText(gift) };
  }
  // Swaps in or dismisses the other side of a conflicting edit.
  resolveVersion(id, versionId, use) {
    const item = this.store.get(id);
    const versions = toDocument(item, this.config.deviceName).versions;
    const chosen = versions.find((entry) => entry.id === versionId);
    if (!chosen) return item;
    const rest = versions.filter((entry) => entry !== chosen);
    if (!use) return this.store.update(id, { otherVersions: rest });
    const current = chosen.kind === "transcript" ? transcriptText(item) : item[chosen.kind];
    return this.store.update(id, {
      [chosen.kind]: chosen.text,
      ...(chosen.kind === "transcript" ? { transcriptEdited: true } : {}),
      otherVersions: current?.trim()
        ? [
            ...rest,
            {
              id: hash(`${chosen.kind}\0${current}`).slice(0, 32),
              kind: chosen.kind,
              text: current,
              from: this.config.deviceName,
              at: new Date().toISOString(),
            },
          ]
        : rest,
    });
  }
  // What to say about each call: "synced", "waiting", "problem", or why it, or
  // a change to it, is staying here.
  callState(id) {
    const call = this.calls.summary(id);
    const { reason, send } = this.calls.decision(id);
    if (!send && reason !== "ask") return reason;
    const { policy, calls } = this.files.state;
    const known = calls[id];
    if (call.received) {
      if (!known?.origin || !linked(policy?.links || [], policy?.me, known.origin)) return "received";
    } else {
      const { reason: nowhere } = this.calls.destinations(id);
      if (nowhere) return nowhere;
    }
    if (!send) return reason;
    if (this.member?.problems.has(id)) return "problem";
    const same = (print) => JSON.stringify(print) === JSON.stringify(call.fingerprint);
    if (call.received)
      return same(known.base) || (known.sent?.complete && same(known.sent.print))
        ? "synced"
        : "waiting";
    return known?.complete && same(known.base) ? "synced" : "waiting";
  }
  status() {
    const { mode, on, workMac, workName, hubAddress, hubName, deviceName } = this.config;
    const active = this.active();
    const ids = active ? this.calls.ids() : [];
    const { policy } = this.files.state;
    const code = this.hub?.activeCode();
    const problems = [...(this.member?.problems.values() || [])];
    const names = (list) =>
      list.map((id) => policy.devices.find((device) => device.id === id)?.name).filter(Boolean);
    return {
      mode,
      on,
      workMac,
      workName,
      deviceName,
      calls: Object.fromEntries(ids.map((id) => [id, this.callState(id)])),
      // Where each call recorded here goes.
      goesTo: Object.fromEntries(ids.map((id) => [id, this.calls.destinations(id).to])),
      devices: policy?.devices || [],
      // Null until a folder for Echad is chosen on the hub.
      echad:
        active && policy?.echad
          ? Object.fromEntries(ids.map((id) => [id, this.echadState(id)]))
          : null,
      hub: mode === "hub" ? this.hubStatus(code) : null,
      member:
        mode === "member"
          ? {
              hubAddress,
              hubName,
              health: this.member?.health || "idle",
              busy: !!this.member?.running,
              progress: this.member?.progress || null,
              lastSyncAt: this.member?.lastSyncAt || null,
              problems: problems.length,
              diskFull: problems.includes("diskFull"),
              sendsTo: policy
                ? names(policy.links.filter((l) => l.from === policy.me).map((l) => l.to))
                : [],
              receivesFrom: policy
                ? names(policy.links.filter((l) => l.to === policy.me).map((l) => l.from))
                : [],
            }
          : null,
    };
  }
  // The hub's screen: which calls are on which device. Null anywhere else.
  whereCalls() {
    if (!this.hub) return null;
    return whereCalls({ relay: this.hub.relay, calls: this.calls, state: this.files.state });
  }
  hubStatus(code) {
    const { counts, bytes } = this.hub?.relay.waiting() || { counts: {}, bytes: 0 };
    return {
      state: this.hubState,
      address: this.listeningOn,
      port: this.port || this.config.port,
      code: code ? { kind: code.kind, code: code.code, expiresAt: code.expiresAt } : null,
      heldBytes: bytes,
      echadFolder: this.config.echadFolder,
      links: this.files.links.map(({ from, to, earlier }) => ({ from, to, earlier })),
      devices: [
        { id: HUB, kind: "mac", name: this.config.deviceName, lastSeenAt: null },
        ...this.files.devices,
      ].map(({ id, kind, name, lastSeenAt }) => ({
        id,
        kind,
        name,
        lastSeenAt,
        waiting: counts[id] || 0,
      })),
    };
  }
}

module.exports = { CallSyncService };
