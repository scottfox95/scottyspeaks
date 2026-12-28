import type { Meeting, MeetingResult } from "./meeting";

export type CallSharing = "mine" | "keep";
/** Where a call stands: moving, or why it is staying on this Mac. */
export type CallSyncState =
  | "synced"
  | "waiting"
  | "problem"
  | "keep"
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
/** Calls on one device that were recorded on `from`; null: a removed device. */
export interface CallGroup {
  from: string | null;
  calls: {
    id: string;
    mark: "keep" | "waiting" | "changes" | "old" | null;
    /** Sent by a choice for this one call, not by a link. */
    chosen: boolean;
  }[];
  /** Calls this Mac may only count. */
  unlisted: number;
  unlistedWaiting: number;
}
export interface WhereCalls {
  calls: Record<string, { title: string; createdAt: string }>;
  devices: Record<string, CallGroup[]>;
}
/** Why a call can't be exported; from utils/callTranscript.mjs. */
export type ExportBlock =
  | "recording"
  | "pending"
  | "untranscribed"
  | "failed"
  | "silent"
  | "nothing";
/** One call and Echad: whether it can be given, and what became of a tap. */
export interface EchadCallState {
  /** Why it can't be given now: the sharing rule's reason, in use, or no transcript. */
  blocked: "keep" | "work" | "off" | "unreadable" | "busy" | ExportBlock | null;
  /** "soon": can still be undone. */
  going: "soon" | "sending" | null;
  failed: "offline" | "recording" | "takenBack" | "echadFolder" | "echadOff" | "other" | null;
  givenAt: string | null;
  /** The words changed since it was given. */
  changed: boolean;
}
export interface CallSyncStatus {
  mode:"off" | "hub" | "member";
  on: boolean;
  workMac: boolean | null;
  deviceName: string;
  calls: Record<string, CallSyncState>;
  /** Device ids each call recorded here goes to. */
  goesTo: Record<string, string[]>;
  /** Every other device, as last told by the hub. */
  devices: { id: string; kind: "mac" | "phone"; name: string }[];
  /** By call id. Null until a folder for Echad is chosen on the hub. */
  echad?: Record<string, EchadCallState> | null;
  hub: {
    /** Where the hub saves calls given to Echad; empty when not set up. */
    echadFolder?: string;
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
      /** A work Mac; null until that Mac has said. */
      work: boolean | null;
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
  /** The hub's overview. Null on any other Mac, or while sync isn't running. */
  whereCalls(): Promise<MeetingResult<WhereCalls | null>>;
  becomeHub(): Reply;
  join(args: { address: string; code: string; workMac: boolean }): Reply;
  setOn(args: { on: boolean }): Reply;
  leave(): Reply;
  setWorkMac(args: { workMac: boolean }): Reply;
  createCode(args: { kind: "mac" | "phone" }): Reply;
  cancelCode(): Reply;
  removeDevice(args: { id: string }): Reply;
  setLink(args: {
    from: string;
    to: string;
    on: boolean;
    earlier?: boolean;
    /** The person was told a work Mac sends its work calls too. Refused without it. */
    told?: boolean;
  }): Reply;
  syncNow(): Reply;
  setSharing(args: { id: string; sharing: CallSharing }): Promise<MeetingResult<Meeting>>;
  /** Devices for this one call; null follows the links again. */
  setDestinations(args: { id: string; to: string[] | null }): Promise<MeetingResult<Meeting>>;
  resolveVersion(args: {
    id: string;
    versionId: string;
    use: boolean;
  }): Promise<MeetingResult<Meeting>>;
  chooseEchadFolder(): Reply;
  clearEchadFolder(): Reply;
  /** Goes after a few seconds, unless undone. */
  giveToEchad(args: { id: string; again?: boolean }): Reply;
  undoGive(args: { id: string }): Reply;
  /** Exactly the file Echad would get. */
  echadFile(args: { id: string }): Promise<MeetingResult<{ name: string; text: string }>>;
  onChanged(callback: () => void): () => void;
}
