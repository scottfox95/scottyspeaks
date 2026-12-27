const test = require("node:test");
const assert = require("node:assert/strict");
const { sharingDecision, unanswered } = require("../src/helpers/callSync/sharingRule");
const { audience } = require("../src/helpers/callSync/links");
const { tailnetAddress, isTailnetAddress } = require("../src/helpers/callSync/tailnet");

const own = { mode: "member", on: true, workMac: false };
const work = { ...own, workMac: true };
const call = { createdAt: "2026-12-20T10:00:00.000Z", audio: [] };
const reason = (item, config) => sharingDecision({ ...call, ...item }, config).reason;
const sends = (item, config) => sharingDecision({ ...call, ...item }, config).send;

test("a work Mac asks about every call and sends nothing until it is answered", () => {
  assert.equal(reason({}, work), "ask");
  assert.equal(sends({}, work), false);
  assert.equal(sends({ sharing: "work" }, work), false);
  assert.equal(sends({ sharing: "mine" }, work), true);
});

test("keep and work marks win over everything, on every Mac", () => {
  for (const config of [own, work])
    for (const sharing of ["keep", "work"])
      for (const item of [{}, { received: true }, { sendTo: ["hub"] }])
        assert.equal(sends({ sharing, ...item }, config), false);
});

test("anything unclear stays put", () => {
  // Nobody has said whose Mac this is: treated as a work Mac.
  assert.equal(reason({}, { ...own, workMac: null }), "ask");
  assert.equal(reason({}, { ...own, workMac: undefined }), "ask");
  assert.equal(reason({ sharing: "yes" }, own), "ask");
  assert.equal(sends({ sharing: "mine" }, { ...own, on: false }), false);
  assert.equal(sends({ sharing: "mine" }, { ...own, mode: "off" }), false);
  assert.equal(sends({ sharing: "mine" }, undefined), false);
});

test("choosing devices for a call doesn't answer the work question", () => {
  assert.equal(reason({ sendTo: ["hub"] }, work), "ask");
});

test("a call from elsewhere keeps syncing, but audio added on a work Mac asks first", () => {
  const received = { received: true, audio: [{ file: "a.flac", synced: true }] };
  assert.equal(sends(received, work), true);
  const added = { ...received, audio: [...received.audio, { file: "take/system.caf" }] };
  assert.equal(reason(added, work), "ask");
  assert.equal(unanswered({ ...call, ...added }), true);
  assert.equal(sends(added, own), true);
});

test("a call goes exactly where the links from its Mac point", () => {
  const devices = ["hub", "a", "b", "phone"].map((id) => ({ id }));
  const since = "2026-12-01T00:00:00.000Z";
  const link = (from, to, extra) => ({ from, to, since, earlier: false, ...extra });
  const from = (item, links) => audience({ ...call, from: "a", ...item }, links, devices);
  assert.deepEqual(from({}, []), { to: [], reason: "nowhere" });
  // Links pointing at a device, or between others, send nothing from it.
  assert.deepEqual(from({}, [link("hub", "a"), link("b", "phone")]).to, []);
  assert.deepEqual(from({}, [link("a", "hub")]).to, ["hub"]);
  assert.deepEqual(from({}, [link("a", "hub"), link("a", "phone")]).to, ["hub", "phone"]);
  // Only calls recorded since the link was turned on, unless earlier ones are included.
  const old = { createdAt: "2026-11-01T00:00:00.000Z" };
  assert.deepEqual(from(old, [link("a", "hub")]), { to: [], reason: "older" });
  assert.deepEqual(from(old, [link("a", "hub"), link("a", "b", { earlier: true })]).to, ["b"]);
  assert.deepEqual(from({ createdAt: undefined }, [link("a", "hub")]).to, []);
  // A choice for one call replaces the links, both ways.
  assert.deepEqual(from({ sendTo: ["b"] }, [link("a", "hub")]).to, ["b"]);
  assert.deepEqual(from({ sendTo: [] }, [link("a", "hub")]), { to: [], reason: "nowhere" });
  // Never back to itself, and never to a device that isn't paired.
  assert.deepEqual(from({ sendTo: ["a", "gone", "hub"] }, []).to, ["hub"]);
  assert.deepEqual(from({}, [link("a", "a"), link("a", "gone")]).to, []);
});

test("sync only uses a Tailscale tunnel address", () => {
  const v4 = (address) => [{ family: "IPv4", address }];
  assert.equal(tailnetAddress({ en0: v4("192.168.1.4"), utun3: v4("100.101.2.3") }), "100.101.2.3");
  // The same range on Wi-Fi is a carrier's address, not Tailscale.
  assert.equal(tailnetAddress({ en0: v4("100.101.2.3"), utun1: v4("10.0.0.2") }), null);
  for (const bad of ["100.63.1.1", "100.128.0.1", "8.8.8.8", "127.0.0.1", "example.com", ""])
    assert.equal(isTailnetAddress(bad), false);
  assert.equal(isTailnetAddress("::ffff:100.64.0.1"), true);
});
