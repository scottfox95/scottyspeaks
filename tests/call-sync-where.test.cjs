// What the hub's screen may show about calls on other devices.
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeMac, makeHub, join, link, settle } = require("./fixtures/callSync.cjs");

const group = (hub, device, from) =>
  hub.service.whereCalls().devices[device.id].find((item) => item.from === (from && from.id));
const listed = (hub, device, from) =>
  (group(hub, device, from)?.calls || []).map(({ id, mark }) => [id, mark]);
const text = (hub) => JSON.stringify(hub.service.whereCalls());

test("the hub names only calls in its own library, and counts the rest", async (t) => {
  const hub = await makeHub(t);
  const work = makeMac(t, "Work laptop");
  const home = makeMac(t, "Home laptop");
  await join(work, hub, { links: "none", workMac: true, workName: "Northwind" });
  await join(home, hub, { links: "none" });
  link(hub, work, home);
  link(hub, hub, home);
  await settle(hub, work, home);

  const secret = work.addCall({ title: "Work secret", sharing: "work" });
  const asked = work.addCall({ title: "Unanswered secret" });
  const kept = work.addCall({ title: "Kept secret", sharing: "keep" });
  const passing = work.addCall({ title: "Passing secret", sharing: "mine" });
  const own = hub.addCall({ title: "From the hub" });
  const ownKept = hub.addCall({ title: "Kept on the hub", sharing: "keep" });
  await settle(work, hub);

  // On its way: counted for the Mac it is meant for, named nowhere.
  assert.equal(group(hub, home, work).unlistedWaiting, 1);
  assert.equal(group(hub, work, work).unlisted, 1);
  assert.deepEqual(listed(hub, home, hub), [[own.id, "waiting"]]);
  await settle(home, hub);

  assert.equal(home.store.get(passing.id).title, "Passing secret");
  assert.deepEqual(group(hub, home, work), {
    from: work.id,
    calls: [],
    unlisted: 1,
    unlistedWaiting: 0,
  });
  assert.deepEqual(listed(hub, home, hub), [[own.id, null]]);
  assert.deepEqual(new Map(listed(hub, hub, hub)), new Map([[own.id, null], [ownKept.id, "keep"]]));
  // Neither a title nor an id of a call that isn't in the hub's library.
  for (const call of [secret, asked, kept, passing]) {
    assert.ok(!text(hub).includes(call.title));
    assert.ok(!text(hub).includes(call.id));
  }
  // Only the hub has this picture.
  assert.equal(home.service.whereCalls(), null);
});

test("a call taken back by the Mac that recorded it is no longer named", async (t) => {
  const hub = await makeHub(t);
  const work = makeMac(t, "Work laptop");
  await join(work, hub, { workMac: true, workName: "Northwind" });
  const call = work.addCall({ title: "Answered by mistake", sharing: "mine" });
  await settle(work, hub);
  assert.deepEqual(listed(hub, hub, work), [[call.id, null]]);
  assert.ok(text(hub).includes("Answered by mistake"));

  work.service.setSharing(call.id, "work");
  await settle(work, hub);
  assert.ok(!text(hub).includes("Answered by mistake"));
  assert.ok(!text(hub).includes(call.id));
  assert.equal(group(hub, hub, work).unlisted, 1);

  // Still not named once the hub no longer knows that Mac, or stops being a hub.
  hub.service.removeDevice(work.id);
  await settle(hub);
  assert.equal(group(hub, hub, null).unlisted, 1);
  assert.ok(!text(hub).includes("Answered by mistake"));
  await hub.service.leave();
  await hub.service.becomeHub();
  assert.ok(!text(hub).includes("Answered by mistake"));
});

test("an edit on its way to the hub's own copy shows as changes waiting", async (t) => {
  const hub = await makeHub(t);
  const home = makeMac(t, "Home laptop");
  await join(home, hub);
  const call = home.addCall({ title: "First title" });
  await settle(home, hub);
  // The hub's relay has a newer version that its own library hasn't fetched.
  const { relay } = hub.service.hub;
  relay.entries[call.id].version = relay.nextVersion();
  assert.deepEqual(listed(hub, hub, home), [[call.id, "changes"]]);
});

test("a copy deleted under one hub is never reported to the next", async (t) => {
  const hub = await makeHub(t);
  const home = makeMac(t, "Home laptop");
  await join(home, hub);
  const call = hub.addCall({ title: "Sent" });
  await settle(hub, home);
  home.store.delete(call.id);
  assert.deepEqual(Object.keys(home.service.files.state.deletedCopies), [call.id]);
  await home.service.leave();
  assert.equal(home.service.files.state.deletedCopies, undefined);
});

test("turning a link off leaves a copy that is no longer updated", async (t) => {
  const hub = await makeHub(t);
  const home = makeMac(t, "Home laptop");
  await join(home, hub);
  const sent = hub.addCall({ title: "Sent" });
  const got = home.addCall({ title: "Received" });
  await settle(hub, home);
  assert.deepEqual(listed(hub, home, hub), [[sent.id, null]]);
  assert.deepEqual(listed(hub, hub, home), [[got.id, null]]);

  link(hub, hub, home, { on: false });
  link(hub, home, hub, { on: false });
  assert.deepEqual(listed(hub, home, hub), [[sent.id, "old"]]);
  assert.deepEqual(listed(hub, hub, home), [[got.id, "old"]]);

  hub.service.setDestinations(sent.id, [home.id]);
  await settle(hub, home);
  assert.equal(group(hub, home, hub).calls[0].chosen, true);
});

test("deleted copies and removed devices drop out, and pausing hides it all", async (t) => {
  const hub = await makeHub(t);
  const home = makeMac(t, "Home laptop");
  await join(home, hub);
  const sent = hub.addCall({ title: "Sent" });
  const got = home.addCall({ title: "Received" });
  await settle(hub, home);

  home.store.delete(sent.id);
  await settle(home, hub);
  assert.equal(group(hub, home, hub), undefined);

  hub.service.removeDevice(home.id);
  // Asked again at once, before the hub's own copy of the links catches up.
  assert.deepEqual(Object.keys(hub.service.whereCalls().devices), ["hub"]);
  await settle(hub);
  assert.deepEqual(listed(hub, hub, null), [[got.id, null]]);

  await hub.service.setOn(false);
  assert.equal(hub.service.whereCalls(), null);
});
