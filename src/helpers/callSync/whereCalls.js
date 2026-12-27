// Which calls are on which device, as far as the hub may say.
//
// Titles come only from this Mac's own call library. A call that is just
// passing through is counted, never named, even though the hub holds its text.
// The same goes for a call its owner took back (kept, or a work call): the hub
// isn't told which, so it names neither. Calls that never left another Mac are
// unknown here and don't appear at all.
const { HUB } = require("./links");

// Returns { calls: { id: { title, createdAt } }, devices: { id: [group] } }
// group: { from, calls: [{ id, mark, chosen }], unlisted, unlistedWaiting }
//   from      the device that recorded them; null when it was removed
//   mark      keep, work, ask    why a call recorded on the hub stays here
//             waiting, changes   the call, or its newest changes, still to arrive
//             old                a copy that gets no more changes
//   chosen    sent here by a choice for this one call, whatever the link says
function whereCalls({ relay, calls, state }) {
  const named = {};
  const devices = Object.fromEntries(relay.devices().map(({ id }) => [id, new Map()]));
  const library = new Set(calls.ids());
  const place = (device, from, id, listed, mark = null, chosen = false) => {
    const groups = devices[device];
    if (!groups) return; // removed since this Mac last checked in
    if (!groups.has(from))
      groups.set(from, { from, calls: [], unlisted: 0, unlistedWaiting: 0 });
    const group = groups.get(from);
    const call = listed && calls.summary(id);
    if (!call) {
      if (mark === "waiting") group.unlistedWaiting++;
      else group.unlisted++;
      return;
    }
    named[id] ||= { title: call.title, createdAt: call.createdAt };
    group.calls.push({ id, mark, chosen });
  };

  for (const id of library) {
    const call = calls.summary(id);
    const entry = Object.hasOwn(relay.entries, id) ? relay.entries[id] : undefined;
    if (call?.received) {
      const origin = entry?.origin || state.calls[id]?.origin;
      const from = relay.device(origin) ? origin : null;
      const listed = !entry?.stopped && !state.takenBack?.[id];
      const meant = !!entry && relay.audience(id).includes(HUB);
      let mark = null;
      if (meant && relay.pending(id).includes(HUB)) mark = "changes";
      else if (entry && !entry.left && !meant) mark = "old";
      place(HUB, from, id, listed, mark, meant && Array.isArray(entry.sendTo));
      continue;
    }
    const { send, reason } = calls.decision(id);
    const { to } = calls.destinations(id);
    const mark = ["keep", "work"].includes(reason) || (reason === "ask" && to.length) ? reason : null;
    place(HUB, HUB, id, true, mark);
    // Finished, but this Mac hasn't passed it on yet.
    if (send && !entry && !call?.blank)
      for (const device of to) place(device, HUB, id, true, "waiting", Array.isArray(call.sendTo));
  }

  for (const [id, entry] of Object.entries(relay.entries)) {
    const { origin, got, sendTo } = entry;
    const listed = library.has(id) && (origin === HUB || !entry.stopped);
    const audience = relay.audience(id);
    const pending = relay.device(origin) ? relay.pending(id) : [];
    if (origin !== HUB && !entry.left && relay.device(origin)) place(origin, origin, id, listed);
    for (const { id: to, kind } of relay.devices()) {
      if (to === origin || (to === HUB && library.has(id))) continue;
      const meant = audience.includes(to);
      let mark;
      if (kind === "phone") mark = !meant ? undefined : relay.shows(id, to) ? null : "waiting";
      // Kept or deleted there: which of the two isn't known here.
      else if (got[to]?.declined) mark = undefined;
      else if (pending.includes(to)) mark = got[to]?.version ? "changes" : "waiting";
      // Deleted from the hub's library, so it isn't on this Mac any more.
      else if (got[to]?.version && to !== HUB) mark = meant || entry.left ? null : "old";
      if (mark !== undefined) place(to, origin, id, listed, mark, meant && Array.isArray(sendTo));
    }
  }

  const made = ({ id }) => String(named[id].createdAt || "");
  const newest = (a, b) => made(b).localeCompare(made(a));
  return {
    calls: named,
    devices: Object.fromEntries(
      Object.entries(devices).map(([id, groups]) => [
        id,
        [...groups.values()].map((group) => ({ ...group, calls: group.calls.sort(newest) })),
      ])
    ),
  };
}

module.exports = { whereCalls };
