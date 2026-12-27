// Owns sync on this Mac: settings, the hub server or the member's schedule,
// and what the app shows about it. No Electron in here, so tests and the phone
// preview run it as is.
const { SyncFiles } = require("./syncFiles");
const { SyncCalls } = require("./syncCalls");
const { AudioCopies } = require("./audioCopies");
const { SyncHub } = require("./syncHub");
const { SyncMember } = require("./syncMember");
const { SHARING, unanswered } = require("./sharingRule");
const { tailnetAddress, isTailnetAddress } = require("./tailnet");
const { transcriptText, toDocument, hash } = require("./callDocument");

const EVERY_MS = 60000;
const SWEEP_MS = 6 * 3600 * 1000;
const EVERYTHING = "0000";

class CallSyncService {
  constructor({
    root,
    store,
    audioEvidence,
    vault, // { read(), write(token), clear() } for this Mac's own token
    isBusy,
    isRecording,
    isAdvanced = () => true,
    strings,
    onChange = () => {},
    onQuestion = () => {},
    address = tailnetAddress,
    allowAddress = isTailnetAddress,
    everyMs = EVERY_MS,
    timing = {},
  }) {
    this.files = new SyncFiles(root);
    this.store = store;
    this.vault = vault;
    this.isAdvanced = isAdvanced;
    this.onChange = onChange;
    this.onQuestion = onQuestion;
    this.address = address;
    this.allowAddress = allowAddress;
    this.everyMs = everyMs;
    this.copies = new AudioCopies({ store, files: this.files });
    this.calls = new SyncCalls({ store, files: this.files, copies: this.copies, isBusy });
    const shared = { files: this.files, calls: this.calls, copies: this.copies, store };
    this.makeHub = () =>
      new SyncHub({
        ...shared,
        audioEvidence,
        isRecording,
        strings,
        onChange,
        allowAddress,
        ...timing,
      });
    this.makeMember = () =>
      new SyncMember({
        ...shared,
        readToken: () => this.vault.read(),
        isRecording,
        onChange,
        allowAddress,
        localAddress: address,
        ...timing,
      });
    this.hub = null;
    this.member = null;
    this.hubState = "off"; // off | listening | noTailscale | portBusy
    this.listeningOn = null;
    this.asked = new Set();
    this.questionsFrom = new Date().toISOString();
    this.queue = Promise.resolve();
    store.deleteListeners.push((id) => this.files.markDeleted(id));
  }
  get config() {
    return this.files.config;
  }
  active() {
    return this.config.mode !== "off" && this.config.on && this.isAdvanced();
  }
  start() {
    this.files.sweep();
    this.timer = setInterval(() => void this.tick(), this.everyMs);
    this.timer.unref?.();
    this.sweeper = setInterval(() => this.files.sweep(), SWEEP_MS);
    this.sweeper.unref?.();
    return this.tick();
  }
  async stop() {
    clearInterval(this.timer);
    clearInterval(this.sweeper);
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
        const hub = this.makeHub();
        try {
          this.port = (await hub.start(host, this.config.port)).port;
          this.hub = hub;
          this.listeningOn = host;
          this.hubState = "listening";
        } catch {
          this.hubState = "portBusy";
        }
      } else if (!this.member) this.member = this.makeMember();
    });
    this.ask();
    this.onChange();
    await this.member?.sync();
  }
  // "Aravo or mine?" once per finished call: one nudge, then the call itself
  // keeps showing the question.
  ask() {
    if (!this.active()) return;
    for (const id of this.calls.ids()) {
      if (this.asked.has(id) || this.calls.decision(id).reason !== "ask") continue;
      const call = this.calls.summary(id);
      if (call.blank || this.calls.busy(id) || call.updatedAt < this.questionsFrom) continue;
      this.asked.add(id);
      this.onQuestion(id);
    }
  }

  // ---- settings ----------------------------------------------------------
  startPoint(includeEarlier) {
    return includeEarlier === true ? EVERYTHING : new Date().toISOString();
  }
  async becomeHub({ includeEarlier } = {}) {
    if (this.config.workMac === true) throw new Error("callSync.errors.workHub");
    await this.serial(() => this.halt());
    this.files.setConfig({
      mode: "hub",
      on: true,
      workMac: false,
      sendFrom: this.startPoint(includeEarlier),
    });
    await this.tick();
  }
  async join({ address, code, workMac, workName = "", includeEarlier } = {}) {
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
    this.files.setConfig({
      mode: "member",
      on: true,
      hubAddress: host,
      hubName: String(reply.hubName || "").slice(0, 60),
      workMac,
      workName: String(workName).trim().slice(0, 40),
      sendFrom: this.startPoint(includeEarlier && !workMac),
    });
    void this.tick();
  }
  async setOn(on) {
    if (this.config.mode === "off") return;
    this.files.setConfig({ on: on === true });
    void this.tick();
    if (!on) await this.serial(() => this.halt());
  }
  async leave() {
    await this.serial(() => this.halt());
    if (this.config.mode === "hub") {
      this.files.devices = [];
      this.files.saveDevices();
    }
    this.vault.clear();
    this.files.setConfig({ mode: "off", on: false, hubAddress: "", hubName: "", sendFrom: null });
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
      // Unanswered calls must not start leaving because the Mac was relabelled.
      ...(this.config.workMac !== false && !workMac ? { sendFrom: new Date().toISOString() } : {}),
    });
    this.onChange();
  }
  createCode(kind) {
    if (!this.hub) throw new Error("callSync.errors.hubOff");
    return this.hub.createCode(kind);
  }
  cancelCode() {
    this.hub?.cancelCode();
  }
  removeDevice(id) {
    if (this.hub) this.hub.removeDevice(id);
    this.onChange();
  }
  syncNow() {
    return this.tick();
  }

  // ---- one call ----------------------------------------------------------
  setSharing(id, sharing) {
    if (!SHARING.includes(sharing)) throw new Error("Invalid choice");
    const item = this.store.update(id, { sharing });
    this.onChange();
    return item;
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
  // What to say about each call: "synced", "waiting", "problem", or the reason
  // it is staying here.
  callState(id) {
    const decision = this.calls.decision(id);
    if (!decision.send) return decision.reason;
    if (this.config.mode === "hub") return "synced";
    if (this.member?.problems.has(id)) return "problem";
    if (this.files.state.calls[id]?.gone) return "gone";
    const known = this.files.state.calls[id];
    if (!known) return "waiting";
    const call = this.calls.summary(id);
    return JSON.stringify(known.base) === JSON.stringify(call.fingerprint) ? "synced" : "waiting";
  }
  status() {
    const { mode, on, workMac, workName, hubAddress, hubName, deviceName } = this.config;
    const calls = this.active()
      ? Object.fromEntries(this.calls.ids().map((id) => [id, this.callState(id)]))
      : {};
    const code = this.hub?.activeCode();
    const problems = [...(this.member?.problems.values() || [])];
    return {
      mode,
      on,
      workMac,
      workName,
      deviceName,
      calls,
      earlier: this.store.index.ids.length,
      hub:
        mode === "hub"
          ? {
              state: this.hubState,
              address: this.listeningOn,
              port: this.port || this.config.port,
              code: code ? { kind: code.kind, code: code.code, expiresAt: code.expiresAt } : null,
              devices: this.files.devices.map(({ id, kind, name, lastSeenAt }) => ({
                id,
                kind,
                name,
                lastSeenAt,
              })),
            }
          : null,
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
            }
          : null,
    };
  }
}

module.exports = { CallSyncService };
