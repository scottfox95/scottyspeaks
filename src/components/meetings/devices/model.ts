// What the three views draw, from the hub's picture (whereCalls.js) and links.
import type { CallGroup, CallSyncStatus, WhereCalls } from "../../../types/callSync";

export type Hub = NonNullable<CallSyncStatus["hub"]>;
export type Device = Hub["devices"][number];
export type Mark = "recorded" | "keep" | "here" | "waiting" | "changes" | "old";
export interface Copy {
  mark: Mark;
  /** Sent by a choice for this one call. */
  chosen: boolean;
}
export interface Call {
  id: string;
  title: string;
  createdAt: string;
  /** The device that recorded it; null when it was removed. */
  from: string | null;
  /** By device id. A device without one doesn't have the call. */
  on: Record<string, Copy>;
}
/** Calls that may only be counted. */
export interface Tally {
  here: number;
  waiting: number;
}
/** Everything recorded on one Mac, wherever it is now. */
export interface Source {
  device: Device | null;
  calls: Call[];
  uncounted: Record<string, Tally>;
  /** How many calls the tallies are about. */
  more: number;
}

export const linkOf = (hub: Hub, from: string, to: string) =>
  hub.links.find((link) => link.from === from && link.to === to);
export const macs = (hub: Hub) => hub.devices.filter(({ kind }) => kind === "mac");
export const sendersTo = (hub: Hub, id: string) => macs(hub).filter((mac) => mac.id !== id);
/** The calls recorded on `from` that are, or will be, on `to`. */
export const groupOf = (where: WhereCalls | null, from: string | null, to: string) =>
  where?.devices[to]?.find((group) => group.from === from);

/** A device without a call that can be named opens on its switches. */
export const firstPanel = (where: WhereCalls | null, device: Device) =>
  !where || where.devices[device.id]?.some((group) => group.calls.length)
    ? "calls"
    : "connections";

export function tally(groups: CallGroup[]): Tally {
  const total = { here: 0, waiting: 0 };
  for (const group of groups) {
    const late = group.calls.filter(({ mark }) => mark === "waiting").length;
    total.waiting += late + group.unlistedWaiting;
    total.here += group.calls.length - late + group.unlisted;
  }
  return total;
}

export function sourcesOf(hub: Hub, where: WhereCalls | null): Source[] {
  const from = (device: Device | null): Source => {
    const id = device?.id ?? null;
    const calls = new Map<string, Call>();
    const uncounted: Source["uncounted"] = {};
    for (const { id: to } of hub.devices) {
      const group = groupOf(where, id, to);
      if (!group) continue;
      if (group.unlisted || group.unlistedWaiting)
        uncounted[to] = { here: group.unlisted, waiting: group.unlistedWaiting };
      for (const { id: call, mark, chosen } of group.calls) {
        const found = calls.get(call) || { id: call, from: id, on: {}, ...where!.calls[call] };
        found.on[to] = { mark: mark || (to === id ? "recorded" : "here"), chosen };
        calls.set(call, found);
      }
    }
    return {
      device,
      calls: [...calls.values()].sort(newest),
      uncounted,
      more: Math.max(0, ...Object.values(uncounted).map((count) => count.here + count.waiting)),
    };
  };
  const removed = from(null);
  return [...macs(hub).map(from), ...(removed.calls.length || removed.more ? [removed] : [])];
}
export const newest = (a: Call, b: Call) =>
  String(b.createdAt || "").localeCompare(String(a.createdAt || ""));

export function matching(calls: Call[], query: string) {
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return words.length
    ? calls.filter(({ title }) => words.every((word) => title.toLocaleLowerCase().includes(word)))
    : calls;
}
