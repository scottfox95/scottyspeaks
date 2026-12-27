import type { Meeting, MeetingResult } from "./meeting";

export type CallSharing = "mine" | "work" | "keep";
/** Where a call stands: moving, or why it is staying on this Mac. */
export type CallSyncState =
  | "synced"
  | "waiting"
  | "problem"
  | "gone"
  | "keep"
  | "work"
  | "ask"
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
  /** Calls already on this Mac. */
  earlier: number;
  hub: {
    state: "off" | "listening" | "noTailscale" | "portBusy";
    address: string | null;
    port: number;
    code: { kind: "mac" | "phone"; code: string; expiresAt: number } | null;
    devices: { id: string; kind: "mac" | "phone"; name: string; lastSeenAt: string }[];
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
  } | null;
}
type Reply = Promise<MeetingResult<CallSyncStatus>>;
export interface CallSyncAPI {
  status(): Reply;
  becomeHub(args: { includeEarlier: boolean }): Reply;
  join(args: {
    address: string;
    code: string;
    workMac: boolean;
    workName: string;
    includeEarlier: boolean;
  }): Reply;
  setOn(args: { on: boolean }): Reply;
  leave(): Reply;
  setWorkMac(args: { workMac: boolean; workName?: string }): Reply;
  createCode(args: { kind: "mac" | "phone" }): Reply;
  cancelCode(): Reply;
  removeDevice(args: { id: string }): Reply;
  syncNow(): Reply;
  setSharing(args: { id: string; sharing: CallSharing }): Promise<MeetingResult<Meeting>>;
  resolveVersion(args: {
    id: string;
    versionId: string;
    use: boolean;
  }): Promise<MeetingResult<Meeting>>;
  onChanged(callback: () => void): () => void;
}
