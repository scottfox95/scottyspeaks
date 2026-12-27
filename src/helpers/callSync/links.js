// WHERE a call goes: the "who sends to whom" links, each in one direction.
// Whether it may leave its Mac at all is sharingRule.js, which always comes
// first. A Mac uses this to decide what to send, and the hub uses the same
// function again on every request.
//
// link: { from, to, since, earlier, work }
//   earlier: also calls recorded before since
//   work:    turned on by someone told that every call on that work Mac goes
const HUB = "hub"; // the hub's own library, as a sender and receiver

// call: { from, createdAt, sendTo }. sendTo is set when the person chose
// destinations for this one call; it replaces the links.
function audience(call, links, devices) {
  const known = devices.map((device) => device.id).filter((id) => id !== call.from);
  const here = (ids) => known.filter((id) => ids.includes(id));
  if (Array.isArray(call.sendTo)) {
    const to = here(call.sendTo);
    return { to, reason: to.length ? null : "nowhere" };
  }
  const mine = links.filter((link) => link.from === call.from);
  const linked = here(mine.map((link) => link.to));
  if (!linked.length) return { to: [], reason: "nowhere" };
  // A missing or unreadable date compares false, so it stays.
  const to = here(
    mine
      .filter((link) => link.earlier || Date.parse(call.createdAt) >= Date.parse(link.since))
      .map((link) => link.to)
  );
  return { to, reason: to.length ? null : "older" };
}

const linked = (links, from, to) => links.some((link) => link.from === from && link.to === to);

module.exports = { HUB, audience, linked };
