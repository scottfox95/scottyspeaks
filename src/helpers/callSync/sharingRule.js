// THE rule for whether a call may leave this Mac. The member, the hub and the
// phone page all ask this one function; nothing else decides. To change what a
// work Mac may send, change it here (tests/call-sync-rule.test.cjs pins it).
//
// call.sharing, set by the person:
//   "keep"  keep on this Mac
//   "work"  answered "this is a work call" on a work Mac
//   "mine"  answered "mine", or sent on purpose
//   unset   no answer yet
// "ask" is written by this app, never chosen: the call was still unanswered
// when a work Mac was relabelled, so it keeps asking (see unanswered below).
// call.received is set only on calls that arrived from another device.
const SHARING = ["mine", "work", "keep"];

function sharingDecision(call, config) {
  const stays = (reason) => ({ send: false, reason });
  if (call.sharing === "keep" || call.sharing === "work") return stays(call.sharing);
  if (!config || config.mode === "off" || config.on !== true) return stays("off");
  // Only an explicit "this is my own Mac" skips the question.
  const workMac = config.workMac !== false;
  if (call.sharing === "mine") return { send: true, reason: "mine" };
  if (call.sharing !== undefined && call.sharing !== null) return stays("ask");
  if (call.received === true) {
    // Audio recorded here into a call from elsewhere may be a work call.
    const recordedHere = (call.audio || []).some((entry) => entry.synced !== true);
    return workMac && recordedHere ? stays("ask") : { send: true, reason: "received" };
  }
  if (workMac) return stays("ask");
  // A missing or unreadable date compares false, so it stays.
  if (!(Date.parse(call.createdAt) >= Date.parse(config.sendFrom))) return stays("older");
  return { send: true, reason: "new" };
}

// Whether a work Mac would still be waiting for an answer about this call,
// whatever the settings say now.
const unanswered = (call) =>
  sharingDecision(call, { mode: "member", on: true, workMac: true }).reason === "ask";

module.exports = { sharingDecision, unanswered, SHARING };
