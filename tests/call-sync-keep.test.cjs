// "Keep on this Mac", marked at every awkward moment. Each test waits for what
// it checks, never for an amount of time.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { makeMac, makeHub, join, link, settle } = require("./fixtures/callSync.cjs");

const has = (mac, call) => mac.store.index.ids.includes(call.id);
const entry = (hub, call) => hub.service.files.state.relay?.[call.id];
const heldNames = (hub) =>
  fs.existsSync(hub.service.files.path("held"))
    ? fs.readdirSync(hub.service.files.path("held"), { recursive: true }).join("\n")
    : "";
async function until(check, label) {
  for (const end = Date.now() + 5000; Date.now() < end; ) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`Never happened: ${label}`);
}
const gate = () => {
  let open;
  const opened = new Promise((resolve) => (open = resolve));
  return { opened, open };
};
// Connections made for matching requests stay "opening" until released, as over
// a tunnel that has just woken up.
function slowConnections(t, matches) {
  const { opened, open } = gate();
  const original = http.Agent.prototype.createConnection;
  const waiting = [];
  http.Agent.prototype.createConnection = function (options, done) {
    if (!matches(options)) return original.call(this, options, done);
    const socket = new net.Socket();
    socket.connecting = true;
    waiting.push(socket);
    void opened.then(() => !socket.destroyed && socket.connect(options));
    return socket;
  };
  t.after(() => (http.Agent.prototype.createConnection = original));
  return { waiting, open };
}

test("marked during the wait, a call never leaves: not later, after a restart, or with the clock changed", async (t) => {
  let shift = 0;
  const now = () => Date.now() + shift;
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook", { timing: { settleMs: 120000, now } });
  await join(laptop, hub);
  const kept = laptop.addCall({ title: "Kept" });
  const open = laptop.addCall({ title: "Open" });
  await settle(laptop, hub);
  assert.ok(!entry(hub, kept) && !entry(hub, open), "both still wait");
  laptop.service.setSharing(kept.id, "keep");
  for (const hours of [-48, -1, 0]) {
    shift = hours * 3600000;
    await settle(laptop, hub);
    assert.ok(!entry(hub, open), "a clock set back makes the wait longer, not shorter");
  }
  for (const hours of [1, 48]) {
    shift = hours * 3600000;
    await laptop.restart();
    await settle(laptop, hub);
    // The other call left, so this one had its chance too.
    assert.ok(has(hub, open));
    assert.ok(!entry(hub, kept) && !has(hub, kept) && !heldNames(hub).includes(kept.id));
  }
});

test("marked while the connection is still opening, nothing of the call is sent", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook");
  await join(laptop, hub);
  const call = laptop.addCall({ title: "Kept", notes: "Private words" });
  const slow = slowConnections(t, (options) => options.method === "PUT");
  const pass = laptop.sync();
  await until(() => slow.waiting.length, "the call on its way out");
  laptop.service.setSharing(call.id, "keep");
  let seen = false;
  const { relay } = hub.service.hub;
  const put = relay.put.bind(relay);
  relay.put = (...args) => {
    seen = true;
    return put(...args);
  };
  slow.open();
  await pass;
  await settle(laptop, hub);
  assert.equal(seen, false);
  assert.ok(!entry(hub, call) && !has(hub, call));
  // Sharing it again still works.
  laptop.service.setSharing(call.id, "mine");
  await settle(laptop, hub);
  assert.ok(has(hub, call));
});

test("marked while its text is arriving, a call is taken back before anyone gets it", async (t) => {
  const hub = await makeHub(t);
  const [laptop, other] = [makeMac(t, "MacBook"), makeMac(t, "Mini")];
  await join(laptop, hub, { links: "none" });
  await join(other, hub, { links: "none" });
  link(hub, laptop, other);
  await settle(laptop);
  const call = laptop.addCall({ title: "Kept" }, []);
  const { relay } = hub.service.hub;
  const put = relay.put.bind(relay);
  relay.put = (...args) => {
    const reply = put(...args);
    if (args[1].id === call.id) laptop.service.setSharing(call.id, "keep");
    return reply;
  };
  await laptop.sync();
  relay.put = put;
  await until(() => entry(hub, call)?.stopped, "the call taken back");
  await settle(other);
  assert.ok(!has(other, call));
  assert.ok(!heldNames(hub).includes(call.id));
  laptop.service.setSharing(call.id, "mine");
  await settle(laptop, other);
  assert.ok(has(other, call));
});

test("marked while the hub holds it for another Mac, it is taken back at once, whatever sync is doing", async (t) => {
  const hub = await makeHub(t);
  const [laptop, other] = [makeMac(t, "MacBook"), makeMac(t, "Mini")];
  await join(laptop, hub, { links: "none" });
  await join(other, hub, { links: "none" });
  link(hub, laptop, other);
  await settle(laptop);
  const [idle, copying, recording, hubRecords] = ["Idle", "Copying", "Recording", "Hub"].map(
    (title) => laptop.addCall({ title }, [])
  );
  await settle(laptop);
  const isHeld = (call) => heldNames(hub).includes(call.id);
  for (const call of [idle, copying, recording, hubRecords]) assert.ok(isHeld(call));

  // Between two passes.
  laptop.service.setSharing(idle.id, "keep");
  await until(() => !isHeld(idle), "taken back without waiting for a pass");

  // While a pass is busy sending another call.
  const long = laptop.addCall({ title: "Long" }, [4]);
  const { opened, open } = gate();
  const { member } = laptop.service;
  const json = member.json.bind(member);
  let uploading = false;
  member.json = async (method, route, options) => {
    if (method === "PUT" && route.includes("/uploads/")) {
      uploading = true;
      await opened;
    }
    return json(method, route, options);
  };
  const pass = laptop.sync();
  await until(() => uploading, "another call being sent");
  laptop.service.setSharing(copying.id, "keep");
  await until(() => !isHeld(copying), "taken back during a pass");
  open();
  await pass;
  member.json = json;

  // While this Mac, or the hub, records.
  laptop.recording = true;
  laptop.service.setSharing(recording.id, "keep");
  await until(() => !isHeld(recording), "taken back while this Mac records");
  laptop.recording = false;
  hub.recording = true;
  laptop.service.setSharing(hubRecords.id, "keep");
  await until(() => !isHeld(hubRecords), "taken back while the hub records");
  hub.recording = false;

  await settle(other);
  assert.deepEqual(other.store.list().map((call) => call.title), [long.title]);
});

test("marked while the hub can't be reached, it is taken back at the next contact, even mid-recording", async (t) => {
  const hub = await makeHub(t);
  const [laptop, other] = [makeMac(t, "MacBook"), makeMac(t, "Mini")];
  await join(laptop, hub, { links: "none" });
  await join(other, hub, { links: "none" });
  link(hub, laptop, other);
  await settle(laptop);
  const [one, two] = ["One", "Two"].map((title) => laptop.addCall({ title }, []));
  await settle(laptop);
  const reach = laptop.service.member.localAddress;
  laptop.service.member.localAddress = () => null;
  laptop.service.setSharing(one.id, "keep");
  await laptop.sync();
  assert.ok(!entry(hub, one).stopped);
  laptop.service.member.localAddress = reach;
  laptop.recording = true;
  await laptop.sync();
  assert.ok(entry(hub, one).stopped);
  assert.equal(laptop.service.member.health, "paused");
  laptop.recording = false;
  // Marked just before the app closed.
  laptop.service.member.localAddress = () => null;
  laptop.service.setSharing(two.id, "keep");
  await laptop.restart();
  assert.ok(entry(hub, two).stopped);
  await settle(other);
  assert.deepEqual(other.store.index.ids, []);
});

test("a call marked out of reach is taken back even when the hub records, before other news", async (t) => {
  const hub = await makeHub(t);
  const [laptop, other] = [makeMac(t, "MacBook"), makeMac(t, "Mini")];
  await join(laptop, hub, { links: "none" });
  await join(other, hub, { links: "none" });
  link(hub, laptop, other);
  link(hub, hub, laptop);
  const arrived = hub.addCall({ title: "From the hub" }, []);
  await settle(hub, laptop);
  assert.ok(has(laptop, arrived));
  const [one, two] = ["One", "Two"].map((title) => laptop.addCall({ title }, []));
  await settle(laptop);
  const reach = laptop.service.member.localAddress;
  for (const [call, bothRecord] of [[one, false], [two, true]]) {
    laptop.service.member.localAddress = () => null;
    laptop.service.setSharing(call.id, "keep");
    // Also waiting to be told: a copy deleted here, which a recording hub refuses.
    if (bothRecord) laptop.store.delete(arrived.id);
    await laptop.sync();
    laptop.service.member.localAddress = reach;
    hub.recording = true;
    laptop.recording = bothRecord;
    await laptop.sync();
    assert.ok(entry(hub, call).stopped, call.title);
    hub.recording = laptop.recording = false;
  }
  await settle(other);
  assert.deepEqual(other.store.index.ids, []);
});

test("marked while its own audio is halfway out, the request is cut off and nothing stays on the hub", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook", { timing: { chunkBytes: 4 * 1024 * 1024 } });
  await join(laptop, hub);
  const call = laptop.addCall({ title: "Kept" });
  // Noise doesn't compress, so one piece is more than a connection takes at once.
  for (const audio of laptop.store.get(call.id).audio)
    execFileSync(require("ffmpeg-static"), [
      ...["-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi"],
      ...["-i", "anoisesrc=r=16000:d=400:a=0.3", "-c:a", "pcm_f32le"],
      path.join(laptop.store.directory(call.id), audio.file),
    ]);
  const heldFiles = hub.service.hub.held;
  const append = heldFiles.append.bind(heldFiles);
  const { opened, open } = gate();
  let reading = false;
  heldFiles.append = async (...args) => {
    reading = true;
    await opened;
    return append(...args);
  };
  const pass = laptop.sync();
  await until(() => reading, "the upload started");
  const { member } = laptop.service;
  const stopSending = member.stopSending.bind(member);
  let told;
  member.stopSending = (id) => (told = stopSending(id));
  const [request] = [...member.sending.keys()];
  assert.ok(request.socket && !request.socket.connecting && !request.writableFinished);
  laptop.service.setSharing(call.id, "keep");
  assert.ok(request.destroyed);
  await until(() => entry(hub, call).stopped, "taken back while the hub still reads");
  await Promise.all([pass, told]);
  // Only now does the hub get to what had arrived, after it was told to stop.
  open();
  await until(() => !hub.service.hub.uploading.size, "the hub let go of the upload");
  assert.ok(!heldNames(hub).includes(call.id), "nothing of it stays held");
  await settle(laptop, hub);
  assert.ok(!heldNames(hub).includes(call.id) && !has(hub, call));
});

test("marked while it is on its way to Echad, but not sent yet, nothing is saved there", async (t) => {
  const undo = { service: { undoMs: 1 } };
  const hub = await makeHub(t, "Studio", undo);
  const laptop = makeMac(t, "MacBook", undo);
  await join(laptop, hub, { links: "none" });
  const folder = path.join(hub.root, "echad");
  fs.mkdirSync(folder);
  hub.service.setEchadFolder(folder);
  await laptop.sync();
  const call = laptop.addCall({ title: "Kept", transcript: "Private words", status: "ready" }, []);
  const slow = slowConnections(t, (options) => options.method === "POST");
  laptop.service.giveToEchad(call.id);
  await until(() => slow.waiting.length, "the call on its way to Echad");
  laptop.service.setSharing(call.id, "keep");
  slow.open();
  await until(() => !laptop.service.giving.size, "the tap finished");
  assert.deepEqual(fs.readdirSync(folder), []);
  assert.equal(laptop.service.echadState(call.id).blocked, "keep");
});
