import type { Meeting, MeetingResult } from "./meeting";

export type CallSharing = "mine" | "work" | "keep";
/** Where a call stands: moving, or why it is staying on this Mac. */
export type CallSyncState =
  | "synced"
  | "waiting"
  | "problem"
  | "keep"
  | "work"
  | "ask"
  /** From another device, and changes made here don't go back. */
  | "received"
  /** No link points anywhere from this Mac, or none was chosen for the call. */
  | "nowhere"
  /** Recorded before this Mac's links were turned on. */
  | "older"
  | "off"
  | "unreadable";
export interface CallVersion {
  id: string;
  kind: "title" | "notes" | "transcript";
  text: string;
  from: string;
  at: string;
}
export interface CallSyncStatus {
  mode: "off" | "hub" | "member";
  on: boolean;
  workMac: boolean | null;
  workName: string;
  deviceName: string;
  calls: Record<string, CallSyncState>;
  /** Device ids each call recorded here goes to. */
  goesTo: Record<string, string[]>;
  /** Every other device, as last told by the hub. */
  devices: { id: string; kind: "mac" | "phone"; name: string }[];
  hub: {
    state: "off" | "listening" | "noTailscale" | "portBusy" | "noKeychain";
    address: string | null;
    port: number;
    code: { kind: "mac" | "phone"; code: string; expiresAt: number } | null;
    /** Who sends to whom, one direction each. */
    links: { from: string; to: string; earlier: boolean }[];
    /** Room taken by calls held in passing. */
    heldBytes: number;
    /** The hub itself comes first, with no lastSeenAt. */
    devices: {
      id: string;
      kind: "mac" | "phone";
      name: string;
      lastSeenAt: string | null;
      waiting: number;
    }[];
  } | null;
  member: {
    hubAddress: string;
    hubName?: string;
    health: "idle" | "ok" | "offline" | "notPaired" | "paused";
    busy: boolean;
    progress: { direction: "sending" | "receiving"; done: number; total: number } | null;
    lastSyncAt: string | null;
    problems: number;
    diskFull: boolean;
    /** Device names. */
    sendsTo: string[];
    receivesFrom: string[];
  } | null;
}
type Reply = Promise<MeetingResult<CallSyncStatus>>;
export interface CallSyncAPI {
  status(): Reply;
  becomeHub(): Reply;
  join(args: {
    address: string;
    code: string;
    workMac: boolean;
    workName: string;
  }): Reply;
  setOn(args: { on: boolean }): Reply;
  leave(): Reply;
  setWorkMac(args: { workMac: boolean; workName?: string }): Reply;
  createCode(args: { kind: "mac" | "phone" }): Reply;
  cancelCode(): Reply;
  removeDevice(args: { id: string }): Reply;
  setLink(args: { from: string; to: string; on: boolean; earlier?: boolean }): Reply;
  syncNow(): Reply;
  setSharing(args: { id: string; sharing: CallSharing }): Promise<MeetingResult<Meeting>>;
  /** Devices for this one call; null follows the links again. */
  setDestinations(args: { id: string; to: string[] | null }): Promise<MeetingResult<Meeting>>;
  resolveVersion(args: {
    id: string;
    versionId: string;
    use: boolean;
  }): Promise<MeetingResult<Meeting>>;
  onChanged(callback: () => void): () => void;
}
