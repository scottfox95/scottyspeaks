const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { makeMac, makeHub, join, link, settle, samples } = require("./fixtures/callSync.cjs");

const only = (mac) => mac.store.get(mac.store.index.ids[0]);
const has = (mac, call) => mac.store.index.ids.includes(call.id);
const files = (directory) =>
  !fs.existsSync(directory)
    ? []
    : fs
        .readdirSync(directory, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => path.join(entry.parentPath, entry.name));
const held = (hub) => files(hub.service.files.path("held"));
const audioFiles = (mac, call) =>
  mac.store.get(call.id).audio.map((entry) => path.join(mac.store.directory(call.id), entry.file));
const sameAudio = (a, b, call) => {
  const [left, right] = [audioFiles(a, call), audioFiles(b, call)];
  assert.equal(left.length, right.length);
  left.forEach((file, index) => assert.ok(samples(file).equals(samples(right[index]))));
};
const speech = (text) => ({
  transcript: text,
  segments: [{ start: 0, end: 2, text, speaker: "microphone" }],
  words: [],
  speakers: { microphone: "" },
  status: "ready",
});
function request(port, method, route, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const sent = http.request(
      { host: "127.0.0.1", port, method, path: route, headers, agent: false },
      async (response) => {
        const chunks = [];
        for await (const chunk of response) chunks.push(chunk);
        const buffer = Buffer.concat(chunks);
        resolve({
          status: response.statusCode,
          headers: response.headers,
          buffer,
          json: () => JSON.parse(buffer.toString()),
        });
      }
    );
    sent.on("error", reject);
    sent.end(body);
  });
}
// A request as a paired Mac could make it by hand, past its own app's checks.
const as = (mac, hub) => (method, route, value) =>
  request(hub.service.port, method, `/sync/v1/${route}`, {
    headers: { Authorization: `Bearer ${mac.vault.read()}` },
    body: value && JSON.stringify(value),
  });
async function addPhone(hub) {
  const { code } = hub.service.createCode("phone");
  const paired = await request(hub.service.port, "POST", "/phone/pair", {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  });
  const headers = { cookie: paired.headers["set-cookie"][0].split(";")[0] };
  const get = (route, extra) =>
    request(hub.service.port, "GET", route, { headers: { ...headers, ...extra } });
  return {
    id: hub.service.files.devices.at(-1).id,
    headers,
    get,
    titles: async () => (await get("/phone/calls")).json().calls.map((call) => call.title),
  };
}

test("a call travels both ways with audio, transcript, notes and title", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook");
  await join(laptop, hub);
  const sent = laptop.addCall({ title: "Paint order", notes: "Two ladders", ...speech("Tuesday") });
  await settle(laptop, hub);
  const onHub = hub.store.get(sent.id);
  assert.equal(onHub.title, "Paint order");
  assert.equal(onHub.notes, "Two ladders");
  assert.equal(onHub.transcript, "Tuesday");
  assert.equal(onHub.status, "ready");
  assert.equal(onHub.recordedOn, "MacBook");
  assert.equal(onHub.createdAt, sent.createdAt);
  // The copy is compact and holds the same sound; the original is untouched.
  assert.deepEqual(onHub.audio.map((entry) => path.extname(entry.file)), [".flac", ".flac"]);
  sameAudio(hub, laptop, sent);
  const [copy, original] = [audioFiles(hub, sent)[0], audioFiles(laptop, sent)[0]];
  assert.ok(fs.statSync(copy).size < fs.statSync(original).size);
  const back = hub.addCall({ title: "From the Studio" });
  await settle(hub, laptop);
  assert.equal(laptop.store.get(back.id).title, "From the Studio");
  assert.equal(laptop.store.get(back.id).status, "recorded");
  sameAudio(hub, laptop, back);
  assert.equal(laptop.service.status().calls[sent.id], "synced");
  // Settled: more rounds change nothing, and nothing is left behind.
  const revisions = () => [hub, laptop].map((mac) => mac.store.list().map((c) => c.revision));
  const before = revisions();
  await settle(hub, laptop);
  assert.deepEqual(revisions(), before);
  assert.deepEqual(held(hub), []);
  assert.deepEqual(files(hub.service.files.path("incoming")), []);
});

test("a new device sends nothing and is told nothing until a link is turned on", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook");
  await join(laptop, hub, { links: "none" });
  const mine = laptop.addCall({ title: "On the laptop" });
  const studio = hub.addCall({ title: "On the Studio" });
  const phone = await addPhone(hub);
  await settle(laptop, hub);
  assert.deepEqual(hub.store.index.ids, [studio.id]);
  assert.deepEqual(laptop.store.index.ids, [mine.id]);
  assert.deepEqual(await phone.titles(), []);
  assert.deepEqual(held(hub), []);
  assert.equal(laptop.service.status().calls[mine.id], "nowhere");
});

test("each direction is its own choice, and calls are never passed on", async (t) => {
  const hub = await makeHub(t);
  const [work, home, mini] = ["Work laptop", "Home laptop", "Mini"].map((name) => makeMac(t, name));
  for (const mac of [work, home, mini]) await join(mac, hub, { links: "none" });
  link(hub, work, hub); // sends to the Studio, receives nothing
  link(hub, home, work); // one laptop to the other, past the Studio
  link(hub, home, mini);
  link(hub, hub, mini);
  const fromWork = work.addCall({ title: "From work" });
  const fromHome = home.addCall({ title: "From home" });
  const fromHub = hub.addCall({ title: "From the Studio" });
  await settle(work, home, hub, mini);
  const titles = (mac) => mac.store.list().map((call) => call.title).sort();
  assert.deepEqual(titles(hub), ["From the Studio", "From work"]);
  assert.deepEqual(titles(work), ["From home", "From work"]);
  assert.deepEqual(titles(home), ["From home"]);
  assert.deepEqual(titles(mini), ["From home", "From the Studio"]);
  sameAudio(home, mini, fromHome);
  assert.ok(has(mini, fromHub) && !has(mini, fromWork));
});

test("the hub refuses a Mac that asks for a call it isn't meant to get", async (t) => {
  const hub = await makeHub(t);
  const [laptop, other, outsider] = ["MacBook", "Mini", "Outsider"].map((n) => makeMac(t, n));
  for (const mac of [laptop, other, outsider]) await join(mac, hub, { links: "none" });
  link(hub, laptop, other);
  const call = laptop.addCall({ title: "Only for the Mini" });
  await laptop.sync();
  await laptop.sync();
  const ask = as(outsider, hub);
  const missing = "11111111-1111-4111-8111-111111111111";
  const real = Object.values(hub.service.files.state.relay)[0].audio[0].sha256;
  const listed = await ask("GET", "changes");
  assert.deepEqual(listed.json().calls, []);
  assert.doesNotMatch(listed.buffer.toString(), new RegExp(`Only for|${call.id}`));
  const document = { id: call.id, createdAt: call.createdAt, title: "Planted" };
  const same = (id) => [
    ["GET", `calls/${id}`],
    ["DELETE", `calls/${id}`],
    ["GET", `calls/${id}/audio/${real}`],
    ["PUT", `calls/${id}/uploads/${real}?offset=0`, {}],
    ["POST", `calls/${id}/received`, { version: "x" }],
    ["POST", `calls/${id}/received`, { declined: false }],
    ["GET", `calls/${id}/replies/${laptop.id}`],
  ];
  // Exactly the answer a call that doesn't exist gets.
  for (const [index, [method, route, body]] of same(call.id).entries()) {
    const answer = await ask(method, route, body);
    assert.equal(answer.status, 404, route);
    const [, elsewhere] = same(missing)[index];
    assert.ok(answer.buffer.equals((await ask(method, elsewhere, body)).buffer), route);
  }
  assert.equal((await ask("PUT", `calls/${call.id}`, { document, audio: [] })).status, 404);
  // Its own call has nowhere to go, so the hub won't take it either.
  const own = { document: { ...document, id: missing }, audio: [] };
  assert.equal((await ask("PUT", `calls/${missing}`, own)).status, 403);
  // Not even when it names its own destinations by a device that isn't paired.
  const forged = { ...own, sendTo: ["someone"] };
  assert.equal((await ask("PUT", `calls/${missing}`, forged)).status, 403);
  assert.equal(held(hub).some((file) => file.includes(missing)), false);
  await other.sync();
  assert.equal(only(other).title, "Only for the Mini");
});

test("the Studio holds a passing call encrypted, unlisted, and only until it is delivered", async (t) => {
  const hub = await makeHub(t);
  const [laptop, other] = [makeMac(t, "MacBook"), makeMac(t, "Mini")];
  for (const mac of [laptop, other]) await join(mac, hub, { links: "none" });
  link(hub, laptop, other);
  const call = laptop.addCall({ title: "Passing secret title", ...speech("Passing secret words") });
  await settle(laptop, hub);
  assert.deepEqual(hub.store.index.ids, []);
  assert.equal(held(hub).length, 3);
  assert.deepEqual(hub.service.status().hub.devices.map((d) => d.waiting), [0, 0, 1]);
  assert.ok(hub.service.status().hub.heldBytes > 0);
  // Nothing readable anywhere in the sync folder: not the text, not the audio.
  for (const file of files(hub.service.files.root)) {
    const data = fs.readFileSync(file);
    assert.equal(data.includes("Passing secret"), false, file);
    assert.equal(data.includes("fLaC"), false, file);
  }
  // It survives the Studio being closed.
  await hub.restart();
  await settle(other);
  sameAudio(laptop, other, call);
  assert.deepEqual(held(hub), []);
  assert.equal(hub.service.status().hub.heldBytes, 0);
  // Later edits pass through the same way, without sending the audio again.
  laptop.store.update(call.id, { notes: "Later" });
  await laptop.sync();
  assert.equal(held(hub).length, 1);
  await other.sync();
  assert.equal(other.store.get(call.id).notes, "Later");
  assert.deepEqual(held(hub), []);
});

test("held calls are asked for again when they can't be opened any more", async (t) => {
  const hub = await makeHub(t);
  const [laptop, other] = [makeMac(t, "MacBook"), makeMac(t, "Mini")];
  for (const mac of [laptop, other]) await join(mac, hub, { links: "none" });
  link(hub, laptop, other);
  const call = laptop.addCall();
  await settle(laptop);
  hub.keyVault.clear();
  await hub.restart();
  await other.sync();
  assert.equal(has(other, call), false);
  await settle(laptop, other);
  sameAudio(laptop, other, call);
});

test("a keychain that can't be read for a moment costs no held call", async (t) => {
  const hub = await makeHub(t);
  const [laptop, other] = [makeMac(t, "MacBook"), makeMac(t, "Mini")];
  for (const mac of [laptop, other]) await join(mac, hub, { links: "none" });
  link(hub, laptop, other);
  const call = laptop.addCall();
  await settle(laptop);
  laptop.store.delete(call.id); // the held copy is now the only one
  await settle(laptop);
  const before = held(hub);
  const { read } = hub.keyVault;
  hub.keyVault.read = () => {
    throw new Error("keychain locked");
  };
  await hub.restart();
  assert.equal(hub.service.status().hub.state, "noKeychain");
  assert.deepEqual(held(hub), before);
  hub.keyVault.read = read;
  await hub.service.tick();
  await settle(other);
  assert.equal(audioFiles(other, call).length, 2);
});

test("going back to the links takes a call away from devices only it was sent to", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook");
  await join(laptop, hub, { links: "none" });
  const phone = await addPhone(hub);
  await settle(laptop);
  const call = laptop.addCall({ title: "Just this once" });
  laptop.service.setDestinations(call.id, [phone.id]);
  await settle(laptop);
  assert.deepEqual(await phone.titles(), ["Just this once"]);
  laptop.service.setDestinations(call.id, null);
  await settle(laptop);
  assert.deepEqual(await phone.titles(), []);
  assert.deepEqual(held(hub), []);
});

test("devices chosen for one call don't carry over to another hub", async (t) => {
  const [first, second] = [await makeHub(t), await makeHub(t, "Another hub")];
  const laptop = makeMac(t, "MacBook");
  await join(laptop, first, { links: "none" });
  const call = laptop.addCall();
  laptop.service.setDestinations(call.id, ["hub"]);
  await settle(laptop, first);
  assert.ok(has(first, call));
  await laptop.service.leave();
  await join(laptop, second, { links: "none" });
  await settle(laptop, second);
  assert.equal(has(second, call), false);
  assert.equal(laptop.service.status().calls[call.id], "nowhere");
});

test("a change on its way back can be taken back or undone", async (t) => {
  const hub = await makeHub(t);
  const [laptop, other] = [makeMac(t, "MacBook"), makeMac(t, "Mini")];
  for (const mac of [laptop, other]) await join(mac, hub, { links: "none" });
  link(hub, laptop, other);
  link(hub, other, laptop);
  const call = laptop.addCall({ notes: "start" }, []);
  await settle(laptop, other);
  // The laptop is asleep while the Mini changes its mind.
  other.store.update(call.id, { notes: "Private after all" });
  await other.sync();
  assert.notDeepEqual(held(hub), []);
  other.service.setSharing(call.id, "keep");
  await other.sync();
  assert.deepEqual(held(hub), []);
  await settle(laptop);
  assert.equal(laptop.store.get(call.id).notes, "start");
  // Shared again, it goes back after all, and then is undone before arriving.
  other.service.setSharing(call.id, "mine");
  await settle(other);
  assert.notDeepEqual(held(hub), []);
  other.store.update(call.id, { notes: "start" });
  await other.sync();
  await settle(laptop, other);
  assert.equal(laptop.store.get(call.id).notes, "start");
  // Undone after the laptop took it, and while the laptop changed the title.
  other.store.update(call.id, { notes: "again" });
  await other.sync();
  laptop.store.update(call.id, { title: "New title" });
  await laptop.sync();
  other.store.update(call.id, { notes: "start" });
  await settle(other, laptop);
  for (const mac of [laptop, other]) {
    assert.equal(mac.store.get(call.id).notes, "start");
    assert.equal(mac.store.get(call.id).title, "New title");
    assert.deepEqual(mac.store.get(call.id).otherVersions || [], []);
  }
  assert.deepEqual(held(hub), []);
});

test("a phone sees a call only once all of it has arrived", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook");
  await join(laptop, hub, { links: "none" });
  const phone = await addPhone(hub);
  link(hub, laptop, phone);
  const call = laptop.addCall({ title: "Half here" }, [60]);
  const { member } = laptop.service;
  const json = member.json.bind(member);
  member.json = async (method, route, options) => {
    const reply = await json(method, route, options);
    if (route.includes("offset=0")) void member.close();
    return reply;
  };
  await laptop.sync();
  assert.ok(held(hub).some((file) => file.endsWith(".part")));
  assert.deepEqual(await phone.titles(), []);
  assert.equal((await phone.get(`/phone/calls/${call.id}`)).status, 404);
  await laptop.restart();
  assert.deepEqual(await phone.titles(), ["Half here"]);
});

test("turning a link off stops calls that are waiting, and leaves what arrived", async (t) => {
  const hub = await makeHub(t);
  const [laptop, other] = [makeMac(t, "MacBook"), makeMac(t, "Mini")];
  for (const mac of [laptop, other]) await join(mac, hub, { links: "none" });
  link(hub, laptop, other);
  const arrived = laptop.addCall({ title: "Arrived" });
  await settle(laptop, other);
  const waiting = laptop.addCall({ title: "Waiting" });
  laptop.store.update(arrived.id, { notes: "Edited" });
  await laptop.sync();
  assert.notDeepEqual(held(hub), []);
  link(hub, laptop, other, { on: false });
  assert.deepEqual(held(hub), []);
  await settle(other, laptop, other);
  assert.equal(other.store.get(arrived.id).notes, "");
  assert.equal(has(other, waiting), false);
  assert.equal(laptop.service.status().calls[waiting.id], "nowhere");
  // Turned on again, only calls from then on go, unless earlier ones are included.
  hub.service.setLink({ from: laptop.id, to: other.id, on: true });
  await settle(laptop, other);
  assert.equal(has(other, waiting), false);
  assert.equal(laptop.service.status().calls[waiting.id], "older");
  hub.service.setLink({ from: laptop.id, to: other.id, on: true, earlier: true });
  await settle(laptop, other);
  assert.equal(other.store.get(waiting.id).title, "Waiting");
  assert.equal(other.store.get(arrived.id).notes, "Edited");
});

test("a change goes back only when that direction is on, then reaches everyone", async (t) => {
  const hub = await makeHub(t);
  const [laptop, other] = [makeMac(t, "MacBook"), makeMac(t, "Mini")];
  for (const mac of [laptop, other]) await join(mac, hub, { links: "none" });
  link(hub, laptop, hub);
  link(hub, laptop, other);
  const call = laptop.addCall({ notes: "start" });
  await settle(laptop, hub, other);
  other.store.update(call.id, { notes: "From the Mini" });
  await settle(other, laptop, hub);
  assert.equal(laptop.store.get(call.id).notes, "start");
  assert.equal(other.service.status().calls[call.id], "received");
  // Past its own app's check, the hub still refuses.
  const document = { id: call.id, createdAt: call.createdAt, notes: "Forced" };
  assert.equal((await as(other, hub)("PUT", `calls/${call.id}`, { document, audio: [] })).status, 404);
  link(hub, other, laptop);
  await settle(other, laptop, hub);
  for (const mac of [laptop, hub, other])
    assert.equal(mac.store.get(call.id).notes, "From the Mini");
  assert.equal(other.service.status().calls[call.id], "synced");
  assert.deepEqual(held(hub), []);
});

test("one call can go somewhere else than the links say", async (t) => {
  const hub = await makeHub(t);
  const [laptop, other] = [makeMac(t, "MacBook"), makeMac(t, "Mini")];
  for (const mac of [laptop, other]) await join(mac, hub, { links: "none" });
  link(hub, laptop, hub);
  await settle(laptop);
  const elsewhere = laptop.addCall({ title: "Only the Mini" });
  const nowhere = laptop.addCall({ title: "Nowhere" });
  laptop.service.setDestinations(elsewhere.id, [other.id]);
  laptop.service.setDestinations(nowhere.id, []);
  await settle(laptop, hub, other);
  assert.deepEqual(hub.store.index.ids, []);
  assert.deepEqual(other.store.index.ids, [elsewhere.id]);
  assert.equal(laptop.service.status().calls[nowhere.id], "nowhere");
  // Changed after it was sent: no more updates that way.
  laptop.service.setDestinations(elsewhere.id, []);
  laptop.store.update(elsewhere.id, { notes: "Later" });
  await settle(laptop, other);
  assert.equal(other.store.get(elsewhere.id).notes, "");
  // Back to the links.
  laptop.service.setDestinations(elsewhere.id, null);
  await settle(laptop, hub, other);
  assert.equal(hub.store.get(elsewhere.id).notes, "Later");
  assert.equal(other.store.get(elsewhere.id).notes, "");
  assert.throws(() => hub.service.setDestinations(elsewhere.id, []));
});

test("local-only details never leave", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook");
  await join(laptop, hub);
  const call = laptop.addCall({
    exportPath: "/Users/someone/Private/file.md",
    exportFolderId: "x",
    lastError: "local trouble",
    transcriptionCache: { version: 3, results: { a: 1 } },
  });
  await settle(laptop, hub);
  const text = fs.readFileSync(path.join(hub.store.directory(call.id), "session.json"), "utf8");
  assert.doesNotMatch(text, /Private|exportFolderId|local trouble|transcriptionCache/);
});

test("Keep on this Mac is respected everywhere, before and after a call was sent", async (t) => {
  const hub = await makeHub(t);
  const [laptop, other] = [makeMac(t, "MacBook"), makeMac(t, "Mini")];
  await join(laptop, hub);
  await join(other, hub, { links: "none" });
  const phone = await addPhone(hub);
  link(hub, laptop, other);
  link(hub, laptop, phone);
  link(hub, hub, phone);
  await settle(laptop);
  const kept = laptop.addCall({ sharing: "keep" });
  const hubKept = hub.addCall({ sharing: "keep", title: "Hub only" });
  // Even with destinations chosen for the call itself.
  laptop.service.setDestinations(kept.id, ["hub", phone.id]);
  await settle(laptop, hub);
  assert.ok(!has(hub, kept) && !has(laptop, hubKept));
  assert.deepEqual(await phone.titles(), []);
  assert.equal((await phone.get(`/phone/calls/${hubKept.id}`)).status, 404);
  assert.deepEqual(held(hub), []);
  // Marked later: what is held is deleted, the phone loses it, copies stay.
  const late = laptop.addCall({ title: "Marked later" });
  await settle(laptop, hub);
  assert.deepEqual(await phone.titles(), ["Marked later"]);
  laptop.service.setSharing(late.id, "keep");
  laptop.store.update(late.id, { notes: "Private now" });
  await settle(laptop, hub, other);
  assert.deepEqual(await phone.titles(), []);
  assert.deepEqual(held(hub), []);
  assert.equal(has(other, late), false);
  assert.equal(hub.store.get(late.id).notes, "");
});

test("calls on a work Mac follow links, a choice for one call, and Keep on this Mac", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "Work laptop");
  await join(laptop, hub, { links: "none", workMac: true });
  assert.equal(hub.service.status().hub.devices.at(-1).work, true);
  const own = laptop.addCall({ title: "Kept", sharing: "keep" });
  const first = laptop.addCall({ title: "First" });
  const chosen = laptop.addCall({ title: "Chosen" });
  // Every link starts off.
  await settle(laptop, hub);
  assert.deepEqual(hub.store.index.ids, []);
  assert.equal(laptop.service.status().calls[first.id], "nowhere");
  laptop.service.setDestinations(chosen.id, ["hub"]);
  await settle(laptop, hub);
  assert.deepEqual(hub.store.index.ids, [chosen.id]);
  link(hub, laptop, hub);
  link(hub, hub, laptop);
  await settle(laptop, hub);
  assert.ok(has(hub, first) && !has(hub, own));
  // Calls from elsewhere arrive, and edits to them go back.
  const shared = hub.addCall({ title: "Studio call" });
  await settle(hub, laptop);
  laptop.store.update(shared.id, { notes: "Added at work" });
  await settle(laptop, hub);
  assert.equal(hub.store.get(shared.id).notes, "Added at work");
  assert.equal(hub.store.get(shared.id).fromWork, undefined);
  // What is recorded into it there goes back too, and is known to be from work.
  const extra = laptop.addCall({ sharing: "keep" }, [1]);
  const [take] = laptop.store.get(extra.id).audio;
  fs.cpSync(
    path.join(laptop.store.directory(extra.id), path.dirname(take.file)),
    path.join(laptop.store.directory(shared.id), path.dirname(take.file)),
    { recursive: true }
  );
  laptop.store.update(shared.id, { audio: [...laptop.store.get(shared.id).audio, take] });
  await settle(laptop, hub);
  assert.equal(hub.store.get(shared.id).audio.length, 3);
  assert.equal(hub.store.get(shared.id).fromWork, true);
  assert.ok(!has(hub, own));
});

test("a link from a work Mac counts only once someone was told that every call goes", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook");
  await join(laptop, hub, { links: "none" });
  link(hub, laptop, hub, { told: false });
  const before = laptop.addCall({ title: "On my own Mac" });
  await settle(laptop, hub);
  assert.ok(has(hub, before));
  // Marked as a work Mac: the link it had stops, on both sides.
  laptop.service.setWorkMac({ workMac: true });
  assert.deepEqual(laptop.service.calls.links(), []);
  await settle(laptop, hub);
  assert.deepEqual(hub.service.files.links, []);
  const after = laptop.addCall({ title: "On a work Mac" });
  await settle(laptop, hub);
  assert.ok(!has(hub, after));
  assert.throws(() => link(hub, laptop, hub, { told: false }), /workLink/);
  // A hub that doesn't know the difference can't make it send either.
  hub.service.files.links.push({ from: laptop.id, to: "hub", since: "2026-01-01", earlier: true });
  laptop.service.files.state.policy.links = [...hub.service.files.links];
  assert.equal(laptop.service.status().calls[after.id], "nowhere");
  link(hub, laptop, hub);
  await settle(laptop, hub);
  assert.ok(has(hub, after));
});

test("a Mac paired before it could say whose it is needs the notice too", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook");
  await join(laptop, hub, { links: "none" });
  const device = hub.service.files.devices.find(({ id }) => id === laptop.id);
  delete device.work;
  assert.throws(() => link(hub, laptop, hub, { told: false }), /workLink/);
  link(hub, laptop, hub);
  // The hub itself is never a work Mac.
  link(hub, hub, laptop, { told: false });
  assert.equal(hub.service.files.links.length, 2);
});

test("a copy stays out of Echad's reach after its Mac was a work Mac for a while", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook");
  await join(laptop, hub);
  const folder = path.join(hub.root, "echad");
  fs.mkdirSync(folder);
  hub.service.setEchadFolder(folder);
  const call = laptop.addCall({ title: "Copied first", transcript: "Words", status: "ready" });
  const free = hub.addCall({ title: "The hub's own", transcript: "Words", status: "ready" });
  await settle(laptop, hub);
  assert.ok(has(hub, call));
  // Nothing is sent again, so the copy itself never hears of it.
  link(hub, laptop, hub, { on: false });
  laptop.service.setWorkMac({ workMac: true });
  await settle(laptop, hub);
  laptop.service.setWorkMac({ workMac: false });
  await settle(laptop, hub);
  assert.equal(hub.store.get(call.id).fromWork, undefined);
  const { member } = hub.service;
  const refused = () => assert.rejects(member.give(call.id, member.gift(call.id)));
  await refused();
  hub.service.removeDevice(laptop.id);
  await refused();
  await member.give(free.id, member.gift(free.id));
  assert.equal(fs.readdirSync(folder).length, 1);
});

test("trimming away what a work Mac recorded into a call doesn't free it for Echad", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "Work laptop");
  await join(laptop, hub, { workMac: true });
  const shared = hub.addCall({ title: "Studio call", transcript: "Words", status: "ready" });
  await settle(hub, laptop);
  const { calls } = laptop.service;
  assert.equal(calls.whyNotEchad(shared.id), null);
  const before = laptop.store.get(shared.id).audio;
  const take = { file: "take-x/system.caf", source: "system", offset: 2 };
  laptop.store.update(shared.id, { audio: [...before, take] });
  laptop.store.update(shared.id, { audio: before, notes: "What was said at work" });
  assert.equal(calls.whyNotEchad(shared.id), "work");
  await settle(laptop, hub);
  assert.equal(hub.store.get(shared.id).fromWork, true);
});

test("a kept call and one answered as work's never leave, by any path", async (t) => {
  const undo = { service: { undoMs: 5 } };
  const hub = await makeHub(t, "Studio", undo);
  const laptop = makeMac(t, "Work laptop", undo);
  const other = makeMac(t, "MacBook");
  await join(laptop, hub, { links: "none", workMac: true });
  await join(other, hub, { links: "none" });
  const phone = await addPhone(hub);
  const folder = path.join(hub.root, "echad");
  fs.mkdirSync(folder);
  hub.service.setEchadFolder(folder);
  const secrets = ["keep", "work", "ask"].map((sharing) =>
    laptop.addCall({ title: `Secret ${sharing}`, notes: "Private words", sharing }, [1])
  );
  const open = laptop.addCall({ title: "Open" }, [1]);
  const nothingLeft = (label) => {
    for (const call of secrets) {
      assert.ok(!has(hub, call) && !has(other, call), label);
      assert.equal(hub.service.files.state.relay?.[call.id], undefined, label);
      assert.equal(laptop.service.status().calls[call.id], "keep", label);
    }
    for (const file of held(hub))
      for (const call of secrets) assert.ok(!file.includes(call.id), label);
    assert.deepEqual(fs.readdirSync(folder), [], label);
  };
  const everyLink = () => {
    for (const to of [hub, other, phone]) link(hub, laptop, to, { earlier: true });
  };
  everyLink();
  await settle(laptop, hub, other);
  assert.ok(has(hub, open) && has(other, open));
  assert.deepEqual(await phone.titles(), ["Open"]);
  nothingLeft("links to every device, earlier calls too");

  for (const call of secrets) {
    laptop.service.setDestinations(call.id, ["hub", other.id, phone.id]);
    laptop.store.update(call.id, { notes: "Edited" });
    assert.throws(() => laptop.service.giveToEchad(call.id), /echadRefused/);
    await assert.rejects(laptop.service.member.give(call.id, laptop.service.member.gift(call.id)));
    await assert.rejects(async () => laptop.service.member.mustSend(call.id));
  }
  await settle(laptop, hub, other);
  nothingLeft("chosen for one call, edited, or given to Echad");

  await laptop.restart();
  await settle(laptop, hub, other);
  nothingLeft("a restart");

  laptop.service.setWorkMac({ workMac: false });
  await settle(laptop, hub, other);
  nothingLeft("relabelled as a personal Mac");

  await laptop.service.leave();
  hub.service.removeDevice(laptop.id);
  await join(laptop, hub, { links: "none", workMac: false });
  everyLink();
  await settle(laptop, hub, other);
  nothingLeft("paired again");
  assert.deepEqual(await phone.titles(), ["Open"]);
});

test("updating a work Mac releases nothing it was still asking about", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "Work laptop");
  await join(laptop, hub, { links: "none", workMac: true });
  const unanswered = laptop.addCall({ title: "Not answered" }, [1]);
  // Settings as the version with the question saved them.
  await laptop.service.stop();
  const file = laptop.service.files.path("config.json");
  const { askedUntil: _a, workUntil: _w, ...old } = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.writeFileSync(file, JSON.stringify({ ...old, workName: "Northwind" }));
  await laptop.restart();
  link(hub, laptop, hub, { earlier: true });
  laptop.service.setDestinations(unanswered.id, ["hub"]);
  const later = laptop.addCall({ title: "After the update" }, [1]);
  for (const relabel of [true, false]) {
    laptop.service.setWorkMac({ workMac: relabel });
    await settle(laptop, hub);
    assert.equal(laptop.service.status().calls[unanswered.id], "keep");
    assert.ok(!has(hub, unanswered));
  }
  assert.ok(has(hub, later));
  await laptop.restart();
  await settle(laptop, hub);
  assert.ok(!has(hub, unanswered));
  // Like any kept call, it takes no changes from elsewhere either.
  assert.ok(laptop.service.member.refuses(unanswered.id));
  assert.ok(!laptop.service.member.refuses(later.id));
  // Sharing it is still one tap.
  laptop.service.setSharing(unanswered.id, "mine");
  await settle(laptop, hub);
  assert.ok(has(hub, unanswered));
});

test("marking a call midway stops the copy and the hub drops what it had", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook");
  await join(laptop, hub);
  laptop.addCall({}, [40]);
  const { member } = laptop.service;
  const json = member.json.bind(member);
  let chunks = 0;
  member.json = async (method, route, options) => {
    if (method === "PUT" && route.includes("/uploads/") && ++chunks === 2)
      laptop.service.setSharing(laptop.store.index.ids[0], "keep");
    return json(method, route, options);
  };
  await laptop.sync();
  assert.equal(chunks, 2);
  assert.deepEqual(held(hub), []);
  await settle(hub);
  assert.deepEqual(hub.store.index.ids, []);
});

test("closing either app mid-copy resumes instead of starting over", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook");
  await join(laptop, hub);
  const call = laptop.addCall({ title: "Long call" }, [60]);
  const { member } = laptop.service;
  const json = member.json.bind(member);
  let sent = 0;
  member.json = async (method, route, options) => {
    const reply = await json(method, route, options);
    if (method === "PUT" && route.includes("/uploads/") && ++sent === 2) void member.close();
    return reply;
  };
  await laptop.sync();
  const [partial] = held(hub).filter((file) => file.endsWith(".part"));
  const already = fs.statSync(partial).size - 16;
  assert.ok(already >= 2 * 64 * 1024);
  await hub.sync();
  assert.deepEqual(hub.store.index.ids, []); // half a call is never shown
  // The hub is closed too, and both come back.
  await hub.restart();
  const offsets = [];
  await laptop.service.stop();
  laptop.boot();
  const { makeMember } = laptop.service;
  laptop.service.makeMember = () => {
    const next = makeMember();
    const send = next.json.bind(next);
    next.json = (method, route, options) => {
      const match = /offset=(\d+)/.exec(route);
      if (match) offsets.push(Number(match[1]));
      return send(method, route, options);
    };
    return next;
  };
  await laptop.service.start();
  assert.equal(offsets[0], already);
  await hub.sync();
  await hub.sync();
  sameAudio(laptop, hub, call);
  // Same on the way down: a half-fetched file continues with a Range request.
  const other = makeMac(t, "Mini");
  await join(other, hub);
  const fetched = hub.addCall({ title: "Down" }, [60]);
  await hub.sync();
  const down = other.service.member;
  const open = down.open.bind(down);
  let cut = false;
  const ranges = [];
  down.open = async (method, route, options) => {
    const response = await open(method, route, options);
    if (!route.includes("/audio/")) return response;
    ranges.push(options.headers.Range || null);
    if (cut) return response;
    cut = true;
    return Object.assign(
      (async function* () {
        for await (const chunk of response) {
          yield chunk;
          response.destroy();
          throw new Error("cut");
        }
      })(),
      { statusCode: response.statusCode }
    );
  };
  await other.sync();
  assert.equal(has(other, fetched), false);
  await other.sync();
  assert.equal(ranges[0], null);
  assert.match(ranges[1], /^bytes=[1-9]\d*-$/);
  assert.equal(other.store.get(fetched.id).title, "Down");
});

test("an upload that arrived whole but unchecked is finished, not stuck", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook");
  await join(laptop, hub);
  const call = laptop.addCall();
  const { held: storage } = hub.service.hub;
  const finish = storage.finish.bind(storage);
  storage.finish = async () => {
    throw new Error("closed at the worst moment");
  };
  await laptop.sync();
  assert.ok(held(hub).some((file) => file.endsWith(".part")));
  storage.finish = finish;
  await settle(laptop, hub);
  sameAudio(laptop, hub, call);
});

test("two tracks with the same bytes both arrive, in both directions", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook");
  await join(laptop, hub);
  const twins = [laptop, hub].map((mac) => {
    const call = mac.addCall();
    const [first, second] = audioFiles(mac, call);
    fs.copyFileSync(first, second);
    return call;
  });
  await settle(laptop, hub);
  for (const call of twins) sameAudio(laptop, hub, call);
});

test("two edits to the same notes keep both; edits to different parts just merge", async (t) => {
  const hub = await makeHub(t);
  const [laptop, other] = [makeMac(t, "MacBook"), makeMac(t, "Mini")];
  for (const mac of [laptop, other]) await join(mac, hub, { links: "none" });
  link(hub, laptop, other);
  link(hub, laptop, hub);
  link(hub, other, laptop);
  const everyone = [hub, laptop, other];
  const call = laptop.addCall({ title: "Plan", notes: "start" }, []);
  await settle(laptop, other, hub);
  laptop.store.update(call.id, { title: "Plan B" });
  other.store.update(call.id, { notes: "from the Mini" });
  await settle(laptop, other, hub);
  for (const mac of everyone) {
    assert.equal(mac.store.get(call.id).title, "Plan B");
    assert.equal(mac.store.get(call.id).notes, "from the Mini");
    assert.deepEqual(mac.store.get(call.id).otherVersions, []);
  }
  // Edits in turn, on top of each other, are not a conflict.
  for (const [index, mac] of [other, laptop, other, other, laptop].entries()) {
    mac.store.update(call.id, { notes: `turn ${index}` });
    await settle(laptop, other, hub);
  }
  for (const mac of everyone) {
    assert.equal(mac.store.get(call.id).notes, "turn 4");
    assert.deepEqual(mac.store.get(call.id).otherVersions, []);
  }
  // Two changes in a row from one side, before the other has looked, aren't either.
  other.store.update(call.id, { notes: "first" });
  await other.sync();
  other.store.update(call.id, { notes: "second" });
  await settle(other, laptop, hub);
  assert.equal(laptop.store.get(call.id).notes, "second");
  assert.deepEqual(laptop.store.get(call.id).otherVersions, []);
  // At the same moment: one shows and the other is kept, on every Mac.
  laptop.store.update(call.id, { notes: "laptop words" });
  other.store.update(call.id, { notes: "mini words" });
  await settle(laptop, other, hub);
  const shown = laptop.store.get(call.id).notes;
  for (const mac of everyone) {
    const item = mac.store.get(call.id);
    assert.equal(item.notes, shown);
    assert.deepEqual(
      [item.notes, ...item.otherVersions.map((version) => version.text)].sort(),
      ["laptop words", "mini words"]
    );
  }
  // Swapping keeps the other text; dismissing clears it everywhere.
  const [version] = laptop.store.get(call.id).otherVersions;
  const swapped = laptop.service.resolveVersion(call.id, version.id, true);
  assert.equal(swapped.notes, version.text);
  assert.equal(swapped.otherVersions[0].text, shown);
  laptop.service.resolveVersion(call.id, swapped.otherVersions[0].id, false);
  await settle(laptop, other, hub);
  for (const mac of everyone) {
    assert.equal(mac.store.get(call.id).notes, version.text);
    assert.deepEqual(mac.store.get(call.id).otherVersions, []);
  }
});

test("an edit typed while the same notes arrive changed keeps both", (t) => {
  const mac = makeMac(t, "MacBook");
  const call = mac.addCall({ notes: "start" }, []);
  mac.store.update(call.id, { notes: "arrived", syncedAt: "2026-12-27T00:00:00.000Z" });
  const latest = mac.store.get(call.id);
  const saved = mac.store.saveKeepingBoth(call.id, { notes: "typed" }, latest.revision);
  assert.equal(saved.notes, "typed");
  assert.equal(saved.otherVersions[0].text, "arrived");
});

test("a speaker name typed while others arrive changed loses none of them", (t) => {
  const mac = makeMac(t, "MacBook");
  const call = mac.addCall(speech("Hello"), []);
  const speakers = { microphone: "Robin", "part-0:0": "Sam" };
  mac.store.update(call.id, { speakers, syncedAt: "2026-12-27T00:00:00.000Z" });
  const save = (patch) =>
    mac.store.saveKeepingBoth(call.id, patch, mac.store.get(call.id).revision);
  const added = save({ speakers: { "part-0:1": "Kim" } });
  assert.deepEqual(added.speakers, { ...speakers, "part-0:1": "Kim" });
  assert.equal((added.otherVersions || []).length, 0);
  const renamed = save({ speakers: { microphone: "Robyn" } });
  assert.equal(renamed.speakers.microphone, "Robyn");
  assert.match(renamed.otherVersions[0].text, /Robin: Hello/);
});

test("clearing the last text of a synced call clears it elsewhere", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook");
  await join(laptop, hub);
  const call = laptop.addCall({ title: "Mistake" }, []);
  await settle(laptop, hub);
  laptop.store.update(call.id, { title: "" });
  await settle(laptop, hub);
  assert.equal(hub.store.get(call.id).title, "");
});

test("a deleted call stays deleted there and stays put elsewhere", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook");
  await join(laptop, hub);
  const first = laptop.addCall({ title: "Deleted on the laptop" });
  const second = laptop.addCall({ title: "Deleted on the hub" });
  await settle(laptop, hub);
  laptop.store.delete(first.id);
  hub.store.delete(second.id);
  laptop.store.update(second.id, { notes: "edited later" });
  await laptop.restart();
  await settle(laptop, hub);
  assert.deepEqual(laptop.store.index.ids, [second.id]);
  assert.deepEqual(hub.store.index.ids, [first.id]);
  // The hub doesn't keep holding an update for a Mac that won't take it.
  assert.deepEqual(held(hub), []);
});

test("deleting a call after it was sent doesn't cost a sleeping Mac or the phone its copy", async (t) => {
  const hub = await makeHub(t);
  const [laptop, asleep] = [makeMac(t, "MacBook"), makeMac(t, "Mini")];
  for (const mac of [laptop, asleep]) await join(mac, hub, { links: "none" });
  const phone = await addPhone(hub);
  for (const from of [laptop, hub]) for (const to of [asleep, phone]) link(hub, from, to);
  const calls = [laptop.addCall({ title: "Laptop's" }), hub.addCall({ title: "Studio's" })];
  await settle(laptop, hub);
  laptop.store.delete(calls[0].id);
  hub.store.delete(calls[1].id);
  await settle(laptop, hub);
  assert.deepEqual((await phone.titles()).sort(), ["Laptop's", "Studio's"]);
  for (const call of calls)
    assert.equal((await phone.get(`/phone/calls/${call.id}/audio`)).status, 200);
  await settle(asleep);
  for (const call of calls) assert.equal(audioFiles(asleep, call).length, 2);
  // Kept first and then deleted: taken back for good.
  const secret = laptop.addCall({ title: "Taken back" });
  await laptop.sync();
  laptop.service.setSharing(secret.id, "keep");
  laptop.store.delete(secret.id);
  await settle(laptop, hub, asleep);
  assert.equal(has(asleep, secret), false);
  assert.equal((await phone.titles()).includes("Taken back"), false);
});

test("trimming or adding audio on one Mac never shortens or replaces it on another", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook");
  await join(laptop, hub);
  const call = laptop.addCall({}, [2, 3]);
  await settle(laptop, hub);
  const before = hub.store.get(call.id).audio.map((entry) => entry.file);
  for (const file of audioFiles(laptop, call).slice(2)) fs.rmSync(file);
  laptop.store.update(call.id, { audio: call.audio.slice(0, 2), title: "Trimmed" });
  await settle(laptop, hub);
  hub.store.update(call.id, { notes: "note" });
  await settle(hub, laptop);
  assert.deepEqual(hub.store.get(call.id).audio.map((entry) => entry.file), before);
  assert.equal(hub.store.get(call.id).title, "Trimmed");
  assert.equal(laptop.store.get(call.id).notes, "note");
  assert.equal(laptop.store.get(call.id).audio.length, 2);
  // A later take arrives beside the others, whichever side recorded it.
  for (const [mac, elsewhere] of [
    [laptop, hub],
    [hub, laptop],
  ]) {
    const more = mac.addCall({ sharing: "keep" }, [1]);
    const [take] = mac.store.get(more.id).audio;
    const folder = path.dirname(take.file);
    fs.cpSync(
      path.join(mac.store.directory(more.id), folder),
      path.join(mac.store.directory(call.id), folder),
      { recursive: true }
    );
    const count = elsewhere.store.get(call.id).audio.length;
    mac.store.update(call.id, {
      audio: [...mac.store.get(call.id).audio, { ...take, offset: 5 }],
    });
    await settle(mac, elsewhere);
    assert.equal(elsewhere.store.get(call.id).audio.length, count + 1);
  }
});

test("a call in use is left alone, and sync waits while either Mac records", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook");
  await join(laptop, hub);
  const call = laptop.addCall({ title: "One" });
  for (const mac of [laptop, hub]) {
    mac.recording = true;
    await settle(laptop, hub);
    assert.deepEqual(hub.store.index.ids, []);
    assert.deepEqual(held(hub), []);
    assert.equal(laptop.service.member.health, "paused");
    mac.recording = false;
  }
  await settle(laptop, hub);
  laptop.store.update(call.id, { title: "Two" });
  hub.busy.add(call.id);
  await settle(laptop, hub);
  assert.equal(hub.store.get(call.id).title, "One");
  hub.busy.clear();
  await settle(laptop, hub);
  assert.equal(hub.store.get(call.id).title, "Two");
});

test("a finished call waits before it is sent, so there is time to mark it", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook", { timing: { settleMs: 120000 } });
  await join(laptop, hub);
  const call = laptop.addCall();
  await settle(laptop, hub);
  assert.deepEqual(hub.store.index.ids, []);
  assert.equal(laptop.service.status().calls[call.id], "waiting");
});

test("a full disk stops fetching without losing the call or blocking others", async (t) => {
  const hub = await makeHub(t);
  let free = 0;
  const laptop = makeMac(t, "MacBook", { timing: { freeBytes: () => free } });
  await join(laptop, hub);
  hub.addCall({ title: "Has audio" });
  const small = hub.addCall({ title: "Text only", notes: "x" }, []);
  await settle(hub, laptop);
  assert.deepEqual(laptop.store.index.ids, [small.id]);
  assert.equal(laptop.service.status().member.diskFull, true);
  free = 1e12;
  await settle(laptop);
  assert.equal(laptop.store.index.ids.length, 2);
  assert.equal(laptop.service.status().member.problems, 0);
});

test("damaged audio is sent as it is instead of a shortened copy", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook");
  await join(laptop, hub);
  const call = laptop.addCall();
  const [broken] = audioFiles(laptop, call);
  fs.writeFileSync(broken, Buffer.alloc(200000, 7));
  await settle(laptop, hub);
  const [copy] = audioFiles(hub, call);
  assert.equal(path.extname(copy), ".caf");
  assert.ok(fs.readFileSync(copy).equals(fs.readFileSync(broken)));
});

test("only paired devices get in, codes work once, and removal is immediate", async (t) => {
  const hub = await makeHub(t);
  const port = hub.service.port;
  const call = hub.addCall();
  for (const [method, route] of [
    ["GET", "/sync/v1/changes"],
    ["GET", `/sync/v1/calls/${call.id}`],
    ["PUT", `/sync/v1/calls/${call.id}`],
    ["PUT", `/sync/v1/calls/${call.id}/uploads/${"a".repeat(64)}?offset=0`],
    ["GET", "/phone/calls"],
    ["GET", `/phone/calls/${call.id}/audio`],
  ])
    assert.equal((await request(port, method, route)).status, 401, route);
  const pair = (kind, code) =>
    request(port, "POST", kind === "mac" ? "/sync/v1/pair" : "/phone/pair", {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, name: "Test" }),
    });
  assert.equal((await pair("mac", "")).status, 403);
  // A phone's code can't make a Mac.
  const phone = hub.service.createCode("phone");
  assert.equal((await pair("mac", phone.code)).status, 403);
  const accepted = await pair("phone", phone.code.toLowerCase());
  assert.equal(accepted.status, 200);
  assert.match(accepted.headers["set-cookie"][0], /HttpOnly; SameSite=Strict/);
  assert.equal((await pair("phone", phone.code)).status, 403);
  const cookie = accepted.headers["set-cookie"][0].split(";")[0];
  // A phone can only read.
  const value = cookie.split("=")[1];
  const headers = { cookie, Authorization: `Bearer ${value}` };
  assert.equal((await request(port, "GET", "/sync/v1/changes", { headers })).status, 401);
  assert.equal((await request(port, "DELETE", "/phone/calls", { headers })).status, 404);
  assert.equal((await request(port, "GET", "/phone/calls", { headers })).status, 200);
  const [{ id }] = hub.service.files.devices;
  assert.throws(() => hub.service.setLink({ from: id, to: "hub", on: true }));
  // The stored record can't be used as the token.
  assert.equal(JSON.stringify(hub.service.files.devices).includes(value), false);
  hub.service.removeDevice(id);
  assert.equal((await request(port, "GET", "/phone/calls", { headers })).status, 401);
  // Five wrong tries end a code.
  const guessed = hub.service.createCode("mac");
  for (let i = 0; i < 5; i++) assert.equal((await pair("mac", "WRONG")).status, 403);
  assert.equal((await pair("mac", guessed.code)).status, 403);
  // So does time.
  const late = hub.service.createCode("mac");
  hub.service.hub.pairing.expiresAt = Date.now() - 1;
  assert.equal((await pair("mac", late.code)).status, 403);
});

test("removing a Mac cuts it off mid-transfer and deletes what was held for it", async (t) => {
  const hub = await makeHub(t);
  const [laptop, other] = [makeMac(t, "MacBook"), makeMac(t, "Mini")];
  for (const mac of [laptop, other]) await join(mac, hub, { links: "none" });
  link(hub, laptop, other);
  laptop.addCall({}, [40]);
  await settle(laptop);
  assert.notDeepEqual(held(hub), []);
  const { member } = other.service;
  const report = member.report.bind(member);
  // A request that is still being sent when the Mac is removed is cut.
  const open = http.request({
    ...{ host: "127.0.0.1", port: hub.service.port, method: "PUT", agent: false },
    path: "/sync/v1/calls/11111111-1111-4111-8111-111111111111",
    headers: { Authorization: `Bearer ${other.vault.read()}`, "Content-Length": 1000 },
  });
  const ended = new Promise((resolve) => open.on("error", (error) => resolve(error.code)));
  open.write("{");
  while (![...hub.service.hub.connected.values()].includes(other.id))
    await new Promise((resolve) => setTimeout(resolve, 5));
  member.report = (...args) => {
    hub.service.removeDevice(other.id);
    return report(...args);
  };
  await other.sync();
  assert.equal(await ended, "ECONNRESET");
  assert.deepEqual(other.store.index.ids, []);
  assert.deepEqual(held(hub), []);
  assert.deepEqual(hub.service.files.links, []);
  member.report = report;
  await other.sync();
  assert.equal(other.service.member.health, "notPaired");
});

test("the hub refuses other networks and malformed calls", async (t) => {
  const outside = await makeHub(t, "Studio", { service: { allowAddress: () => false } });
  await assert.rejects(request(outside.service.port, "GET", "/"));
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook");
  await join(laptop, hub);
  const put = (id, body) => as(laptop, hub)("PUT", `calls/${id}`, body);
  const id = "11111111-1111-4111-8111-111111111111";
  const document = { id, createdAt: new Date().toISOString(), title: "x" };
  const entry = { ext: ".flac", source: "system", offset: 0, size: 5, sha256: "a".repeat(64) };
  for (const key of ["../../escape", "take-x/../../y", "/etc/x", "session.json/x", "playback-1"])
    assert.equal((await put(id, { document, audio: [{ ...entry, key }] })).status, 400, key);
  assert.equal((await put("nope", { document, audio: [] })).status, 404);
  assert.equal((await put("__proto__", { document, audio: [] })).status, 404);
  assert.equal((await put(id, { document: { ...document, id: "x" }, audio: [] })).status, 400);
  // Announced audio that isn't what it claims to be is thrown away.
  const announced = await put(id, { document, audio: [{ ...entry, key: "a" }] });
  assert.deepEqual(announced.json().missing, [entry.sha256]);
  const wrong = await request(
    hub.service.port,
    "PUT",
    `/sync/v1/calls/${id}/uploads/${entry.sha256}?offset=0`,
    { headers: { Authorization: `Bearer ${laptop.vault.read()}` }, body: "12345" }
  );
  assert.equal(wrong.status, 422);
  await hub.sync();
  assert.deepEqual(hub.store.index.ids, []);
  assert.equal((await put(id, { document, audio: [] })).status, 200);
  await hub.sync();
  assert.equal(only(hub).title, "x");
});

test("a phone lists, searches, reads and plays the calls sent to it, and no others", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook");
  await join(laptop, hub, { links: "none" });
  const page = await request(hub.service.port, "GET", "/");
  assert.equal(page.status, 200);
  assert.match(page.headers["content-security-policy"], /default-src 'none'/);
  const [phone, stranger] = [await addPhone(hub), await addPhone(hub)];
  link(hub, hub, phone);
  link(hub, laptop, phone);
  const call = hub.addCall({ title: "Garden plan", notes: "Order seeds", ...speech("Plant in March") });
  hub.addCall({ title: "Other" }, []);
  // One the Studio only holds in passing, for the phone.
  const passing = laptop.addCall({ title: "From the laptop" });
  await settle(hub, laptop);
  assert.equal(has(hub, passing), false);
  assert.deepEqual((await phone.titles()).sort(), ["From the laptop", "Garden plan", "Other"]);
  const search = (query) => phone.get(`/phone/calls?q=${query}`).then((r) => r.json().calls);
  const [found, ...rest] = await search("march");
  assert.equal(found.title, "Garden plan");
  assert.equal(rest.length, 0);
  // The preview shows the match, which is in the transcript and not the notes.
  assert.equal(found.preview, "Plant in March");
  const detail = (await phone.get(`/phone/calls/${call.id}`)).json();
  assert.equal(detail.notes, "Order seeds");
  assert.deepEqual(detail.transcript, [{ start: 0, speaker: "Microphone", text: "Plant in March" }]);
  assert.equal((await phone.get(`/phone/calls/${passing.id}`)).json().from, "MacBook");
  for (const { id } of [call, passing]) {
    const route = `/phone/calls/${id}/audio`;
    const whole = await phone.get(route);
    assert.equal(whole.headers["content-type"], "audio/mpeg");
    const part = await phone.get(route, { Range: "bytes=10-19" });
    assert.equal(part.status, 206);
    assert.ok(part.buffer.equals(whole.buffer.subarray(10, 20)));
    const past = await phone.get(route, { Range: `bytes=${whole.buffer.length}-` });
    assert.equal(past.status, 416);
    // The other phone is told nothing.
    assert.equal((await stranger.get(route)).status, 404);
    assert.equal((await stranger.get(`/phone/calls/${id}`)).status, 404);
  }
  assert.deepEqual((await stranger.get("/phone/calls")).json(), { calls: [], linked: false });
  // The readable copy goes with the link, and within the hour.
  const playing = hub.service.files.path("playing");
  assert.equal(files(playing).length, 1);
  fs.utimesSync(files(playing)[0], new Date(0), new Date(0));
  hub.service.hub.clearPlayable(3600e3);
  assert.deepEqual(files(playing), []);
  await phone.get(`/phone/calls/${passing.id}/audio`);
  link(hub, laptop, phone, { on: false });
  assert.deepEqual(files(playing), []);
  assert.equal((await phone.get(`/phone/calls/${passing.id}`)).status, 404);
  assert.deepEqual((await phone.titles()).sort(), ["Garden plan", "Other"]);
});

test("unreadable settings switch sync off instead of guessing", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "Work laptop");
  await join(laptop, hub, { workMac: true });
  await laptop.service.stop();
  fs.writeFileSync(laptop.service.files.path("config.json"), "{broken");
  laptop.boot();
  assert.equal(laptop.service.config.mode, "off");
  assert.equal(laptop.service.config.workMac, null);
  // Links that can't be read are links that are off.
  await hub.service.stop();
  fs.writeFileSync(hub.service.files.path("devices.json"), "{broken");
  hub.boot();
  assert.deepEqual(hub.service.files.links, []);
});

test("without a Tailscale tunnel nothing is sent, not even the code", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook", { service: { address: () => null } });
  laptop.service.files.setConfig({ port: hub.service.port });
  const { code } = hub.service.createCode("mac");
  await assert.rejects(
    laptop.service.join({ address: "127.0.0.1", code, workMac: false }),
    /unreachable/
  );
  assert.equal(hub.service.hub.activeCode().tries, 0);
  assert.deepEqual(hub.service.files.devices, []);
});
