// THE rule for WHETHER a call may leave this Mac, asked before every request
// that carries any of it. Nothing else decides, and no link or per-call choice
// of devices can override it (tests/call-sync-rule.test.cjs pins it). WHERE it
// goes is links.js.
//
// call.sharing, set by the person:
//   "keep"  keep on this Mac
//   "mine"  sent on purpose after being kept
//   unset   follows the links
// Work Macs used to ask whose each call was. Those answers, "work" and "ask"
// (never answered), mean "keep" for good, and so does anything unknown.
// call.received is set only on calls that arrived from another device.
const SHARING = ["mine", "keep"];

const kept = (call) =>
  call.sharing !== undefined && call.sharing !== null && call.sharing !== "mine";
// call.recordedHere is kept by the store, so trimming the audio away changes nothing.
const recordedHere = (call) =>
  call.received !== true ||
  call.recordedHere === true ||
  (call.audio || []).some((entry) => entry.synced !== true);
// A missing or unreadable date counts as before.
const before = (call, date) => !!date && !(Date.parse(call.createdAt) >= Date.parse(date));

// Whether a call stays on this Mac, sync on or off: kept, or recorded while this
// Mac still promised to ask first and never answered.
const staysHere = (call, config) =>
  kept(call) ||
  (call.sharing !== "mine" && recordedHere(call) && before(call, config?.askedUntil));

function sharingDecision(call, config) {
  const stays = (reason) => ({ send: false, reason });
  if (staysHere(call, config)) return stays("keep");
  if (!config || config.mode === "off" || config.on !== true) return stays("off");
  if (call.sharing === "mine") return { send: true, reason: "mine" };
  return { send: true, reason: call.received === true ? "received" : "own" };
}

// Only an explicit "this is my own Mac" makes it one.
const isWorkMac = (config) => config.workMac !== false;

// Whether any of a call was recorded on a work Mac: this one, now or until it
// was relabelled, or the one it came from.
const recordedAtWork = (call, config) =>
  call.fromWork === true ||
  (recordedHere(call) && (isWorkMac(config) || before(call, config.workUntil)));

// Whether a call may be given to Echad: never one recorded on a work Mac.
function echadDecision(call, config) {
  const decision = sharingDecision(call, config);
  return decision.send && recordedAtWork(call, config) ? { send: false, reason: "work" } : decision;
}

module.exports = { sharingDecision, echadDecision, recordedAtWork, isWorkMac, staysHere, SHARING };
