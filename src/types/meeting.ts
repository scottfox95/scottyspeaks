export interface MeetingSegment {
  start: number;
  end: number;
  text: string;
  speaker: string;
}
export interface Meeting {
  id: string;
  title: string;
  notes: string;
  transcript: string;
  transcriptEdited: boolean;
  segments: MeetingSegment[];
  speakers: Record<string, string>;
  revision: number;
  createdAt: string;
  updatedAt: string;
  status: string;
  provider: string;
  audio: { file: string; source: string; offset: number }[];
  exportPath?: string;
  lastError?: string;
  lastErrorCode?: string | null;
  lastErrorStatus?: number | null;
  lastErrorDetail?: string | null;
  recordedDuration?: number;
  needsTranscription?: boolean;
  progress?: { completed: number; total: number };
  autoStopped?: boolean;
  autoStopSeconds?: number;
  /** Set only when the person marked it. Older values count as "keep"; see callSync/sharingRule.js. */
  sharing?: import("./callSync").CallSharing;
  /** Devices chosen for this one call, over the links; see callSync/links.js. */
  sendTo?: string[] | null;
  /** Arrived from another device, named in recordedOn. */
  received?: boolean;
  recordedOn?: string;
  syncedAt?: string;
  /** The other side of conflicting edits, kept until used or dismissed. */
  otherVersions?: import("./callSync").CallVersion[];
}
export interface SpeechAnalysis {
  duration: number;
  segments: { start: number; end: number }[];
  suggestions: { end: number; quietSeconds: number; resumesAt: number | null }[];
}
export interface MeetingFolder {
  id: string;
  name: string;
  path: string;
  /** Parent and folder ("TenenbaumAI / docs"), longer only when pins would collide. */
  label?: string;
}
export interface MeetingSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  status: string;
  revision: number;
  exportPath?: string;
  provider: string;
  recordedDuration?: number;
  recordedOn?: string;
  preview: string;
}
export interface MeetingConfig {
  provider: "local" | "openrouter";
  localEngine: "whisper" | "nvidia";
  localModel: string;
  hasKey: boolean;
  autoStopMinutes: number;
  captureAvailable: boolean;
}
export interface CaptureStatus {
  id: string | null;
  startedAt?: number;
  stopping?: boolean;
  autoStopSeconds?: number;
  lastSpeech?: number | null;
  /** "verifying" until the capture files are seen growing. */
  health?: "verifying" | "ok" | "stalled";
  autoStopWarning?: { secondsLeft: number } | null;
  /** Meeting app whose live call is holding off auto-stop. */
  heldBy?: string | null;
}
export type MeetingResult<T> = { success: true; data: T } | { success: false; error: string };
export interface MeetingAPI {
  playback(args: {
    id: string;
    source?: "all" | "microphone" | "system" | "audio";
  }): Promise<MeetingResult<{ url: string; durationSeconds: number }>>;
  releasePlayback(args: { url: string }): Promise<MeetingResult<null>>;
  exportAudio(args: {
    id: string;
    source?: "all" | "microphone" | "system" | "audio";
  }): Promise<MeetingResult<{ path: string } | null>>;
  list(args?: { query?: string }): Promise<MeetingResult<MeetingSummary[]>>;
  create(args?: unknown): Promise<MeetingResult<Meeting>>;
  get(args: { id: string }): Promise<MeetingResult<Meeting>>;
  save(args: {
    id: string;
    patch: Partial<Meeting>;
    revision: number;
    /** Save over text that arrived from another device, keeping that text as another version. */
    keepBoth?: boolean;
  }): Promise<MeetingResult<Meeting>>;
  folders(args?: unknown): Promise<MeetingResult<MeetingFolder[]>>;
  delete(args: { id: string }): Promise<MeetingResult<null>>;
  pinFolder(args?: unknown): Promise<MeetingResult<MeetingFolder | null>>;
  unpinFolder(args: { id: string }): Promise<MeetingResult<void>>;
  file(args: {
    id: string;
    folderId: string;
    asCopy?: boolean;
  }): Promise<MeetingResult<{ path: string; meeting: Meeting }>>;
  reveal(args: { id: string }): Promise<MeetingResult<void>>;
  getConfig(args?: unknown): Promise<MeetingResult<MeetingConfig>>;
  setConfig(
    args: Partial<MeetingConfig> & { apiKey?: string }
  ): Promise<MeetingResult<MeetingConfig>>;
  importTranscript(args?: unknown): Promise<MeetingResult<Meeting | null>>;
  importAudio(args?: unknown): Promise<MeetingResult<Meeting | null>>;
  startCapture(args: { id: string }): Promise<MeetingResult<CaptureStatus>>;
  stopCapture(args: { id: string }): Promise<MeetingResult<Meeting>>;
  captureStatus(args?: unknown): Promise<MeetingResult<CaptureStatus>>;
  keepRecording(args: { id: string }): Promise<MeetingResult<CaptureStatus>>;
  transcribe(args: { id: string; force?: boolean }): Promise<MeetingResult<Meeting>>;
  cancelTranscription(args: { id: string }): Promise<MeetingResult<void>>;
  analyzeSpeech(args: { id: string }): Promise<MeetingResult<SpeechAnalysis>>;
  trim(args: { id: string; end: number }): Promise<MeetingResult<Meeting>>;
}
