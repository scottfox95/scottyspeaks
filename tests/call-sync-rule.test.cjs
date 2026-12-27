const test = require("node:test");
const assert = require("node:assert/strict");
const { sharingDecision } = require("../src/helpers/callSync/sharingRule");
const { tailnetAddress, isTailnetAddress } = require("../src/helpers/callSync/tailnet");

const own = { mode: "member", on: true, workMac: false, sendFrom: "2026-12-01T00:00:00.000Z" };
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
  for (const config of [own, work, { ...own, sendFrom: "0000" }])
    for (const sharing of ["keep", "work"]) {
      assert.equal(sends({ sharing }, config), false);
      assert.equal(sends({ sharing, received: true }, config), false);
    }
});

test("anything unclear stays put", () => {
  // Nobody has said whose Mac this is: treated as a work Mac.
  assert.equal(reason({}, { ...own, workMac: null }), "ask");
  assert.equal(reason({}, { ...own, workMac: undefined }), "ask");
  assert.equal(reason({ sharing: "yes" }, own), "ask");
  assert.equal(sends({ sharing: "mine" }, { ...own, on: false }), false);
  assert.equal(sends({ sharing: "mine" }, { ...own, mode: "off" }), false);
  assert.equal(sends({ sharing: "mine" }, undefined), false);
  assert.equal(reason({}, { ...own, sendFrom: null }), "older");
  assert.equal(reason({ createdAt: undefined }, own), "older");
});

test("on a personal Mac, new calls sync and earlier ones wait to be sent", () => {
  assert.equal(sends({}, own), true);
  assert.equal(reason({ createdAt: "2026-11-01T00:00:00.000Z" }, own), "older");
  assert.equal(sends({ createdAt: "2026-11-01T00:00:00.000Z", sharing: "mine" }, own), true);
  assert.equal(sends({ createdAt: "2020-01-01T00:00:00.000Z" }, { ...own, sendFrom: "0000" }), true);
});

test("a call from elsewhere keeps syncing, but audio added on a work Mac asks first", () => {
  const received = { received: true, audio: [{ file: "a.flac", synced: true }] };
  assert.equal(sends(received, work), true);
  const added = { ...received, audio: [...received.audio, { file: "take/system.caf" }] };
  assert.equal(reason(added, work), "ask");
  assert.equal(sends(added, own), true);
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
