const test = require("node:test");
const assert = require("node:assert/strict");
const { sharingDecision, echadDecision } = require("../src/helpers/callSync/sharingRule");
const { audience } = require("../src/helpers/callSync/links");
const { tailnetAddress, isTailnetAddress } = require("../src/helpers/callSync/tailnet");

const own = { mode: "member", on: true, workMac: false };
const work = { ...own, workMac: true };
const call = { createdAt: "2026-12-20T10:00:00.000Z", audio: [] };
const reason = (item, config) => sharingDecision({ ...call, ...item }, config).reason;
const sends = (item, config) => sharingDecision({ ...call, ...item }, config).send;

const forEchad = (item, config) => echadDecision({ ...call, ...item }, config).reason;
const added = {
  received: true,
  audio: [{ file: "a.flac", synced: true }, { file: "take/system.caf" }],
};

test("a kept call, and one once answered as work's or never answered, stays on every Mac", () => {
  for (const config of [own, work, { ...work, askedUntil: null, workUntil: null }])
    // "work" and "ask" are what the old question left behind.
    for (const sharing of ["keep", "work", "ask", "yes", "", true])
      for (const item of [{}, { received: true }, { sendTo: ["hub"] }, added]) {
        assert.deepEqual(sharingDecision({ ...call, sharing, ...item }, config), {
          send: false,
          reason: "keep",
        });
        assert.equal(forEchad({ sharing, ...item }, config), "keep");
      }
});

test("a call on a work Mac follows the links like any other", () => {
  assert.equal(reason({}, work), "own");
  assert.equal(reason({}, own), "own");
  assert.equal(reason({ sharing: "mine" }, work), "mine");
});

test("what a work Mac never got an answer about stays, until someone shares it", () => {
  for (const workMac of [true, false]) {
    const config = { ...own, workMac, askedUntil: "2026-12-20T10:00:01.000Z" };
    assert.equal(reason({}, config), "keep");
    assert.equal(reason({ sendTo: ["hub"] }, config), "keep");
    assert.equal(reason({ createdAt: undefined }, config), "keep");
    assert.equal(reason(added, config), "keep");
    assert.equal(sends({ received: true }, config), true);
    assert.equal(sends({ sharing: "mine" }, config), true);
    assert.equal(sends({ createdAt: "2026-12-20T10:00:02.000Z" }, config), true);
  }
});

test("nothing leaves while sync is off", () => {
  for (const config of [{ ...own, on: false }, { ...own, mode: "off" }, undefined])
    assert.equal(sends({ sharing: "mine" }, config), false);
});

test("nothing recorded on a work Mac can go to Echad, wherever the copy is", () => {
  assert.equal(forEchad({}, own), "own");
  // Nobody has said whose Mac this is: treated as a work Mac.
  for (const workMac of [true, null, undefined]) {
    assert.equal(forEchad({}, { ...own, workMac }), "work");
    assert.equal(forEchad({ sharing: "mine" }, { ...own, workMac }), "work");
    assert.equal(forEchad(added, { ...own, workMac }), "work");
    assert.equal(forEchad({ received: true }, { ...own, workMac }), "received");
  }
  assert.equal(forEchad({ received: true, fromWork: true }, own), "work");
  // Trimming away what was recorded here doesn't change where it came from.
  assert.equal(forEchad({ received: true, recordedHere: true }, work), "work");
  const relabelled = { ...own, workUntil: "2026-12-20T10:00:01.000Z" };
  assert.equal(forEchad({}, relabelled), "work");
  assert.equal(forEchad({ createdAt: "2026-12-20T10:00:02.000Z" }, relabelled), "own");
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
