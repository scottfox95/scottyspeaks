export type ScreenRecordingResult<T> =
  | { success: true; data: T }
  | { success: false; error: string; code: string | null };

export interface ScreenSource {
  type: "display" | "window";
  id: number;
}

export interface ScreenDisplay {
  id: number;
  index: number;
  width: number;
  height: number;
  pixelWidth?: number;
  pixelHeight?: number;
}

export interface ScreenWindow {
  id: number;
  title: string;
  app: string;
}

/** "long": 15 fps, long side ≤1920 px. "demo": native resolution at 30 or 60 fps. */
export interface ScreenQuality {
  preset: "long" | "demo";
  fps?: 30 | 60;
}

export interface ScreenRecordingEstimate {
  preset: "long" | "demo";
  fps: number;
  width: number;
  height: number;
  videoBitrate: number;
  screenMbPerMinute: number;
  cleanMbPerMinute: number;
  cameraMbPerMinute: number;
  totalMbPerMinute: number;
}

export interface ScreenRecordingOutcome {
  name: string;
  file: string | null;
  /** Set when the recording was saved as a folder (camera bubble on). */
  folder?: string | null;
  files?: { screen?: string; clean?: string; camera?: string };
  duration: number;
  error: string | null;
  reason: "disk" | null;
  convertError?: string;
  cameraError?: string;
  cleanError?: string;
}

export interface ScreenRecordingStatus {
  recording: boolean;
  stopping?: boolean;
  startedAt?: number;
  name?: string;
  bytes?: number;
  /** "verifying" until the file is seen growing. */
  health?: "verifying" | "ok" | "stalled";
  /** The chosen window was unavailable, so the display is being recorded. */
  fellBack?: boolean;
  quality?: { preset: "long" | "demo"; fps: number };
  camera?: { recording: boolean; error: string | null } | null;
  /** Whether the copy without the camera bubble is still recording (null: not requested). */
  clean?: boolean | null;
  finalizing: boolean;
  last: ScreenRecordingOutcome | null;
}

export interface ScreenRecordingFile {
  name: string;
  bytes: number;
  modifiedAt: number;
  /** A session folder's videos (screen, screen without camera, camera). */
  files?: { name: string; bytes: number; modifiedAt: number }[];
}

export interface ScreenRecordingConfig {
  available: boolean;
  directory: string;
  permission: "granted" | "denied" | "not-determined" | "restricted" | "unknown";
  cameraAvailable?: boolean;
}

export type CameraBubbleSize = "small" | "medium" | "large";
export type CameraBubbleShape = "circle" | "rounded";

export interface CameraBubbleState {
  enabled: boolean;
  deviceId: string;
  size: CameraBubbleSize;
  shape: CameraBubbleShape;
  visible: boolean;
  live: { label: string; width: number | null; height: number | null; deviceId: string } | null;
  error: { code: "permission" | "missing" | "camera"; message: string } | null;
  devices: { deviceId: string; label: string }[];
  permission: "granted" | "denied" | "not-determined" | "restricted" | "unknown";
  recording: boolean;
}

export interface ScreenRecordingAPI {
  status: () => Promise<ScreenRecordingResult<ScreenRecordingStatus>>;
  config: () => Promise<ScreenRecordingResult<ScreenRecordingConfig>>;
  sources: () => Promise<
    ScreenRecordingResult<{ displays: ScreenDisplay[]; windows: ScreenWindow[] }>
  >;
  list: () => Promise<ScreenRecordingResult<ScreenRecordingFile[]>>;
  estimate: (args: {
    quality: ScreenQuality;
    source?: ScreenSource;
    systemAudio: boolean;
    microphone: boolean;
    camera: boolean;
    cleanCopy: boolean;
  }) => Promise<ScreenRecordingResult<ScreenRecordingEstimate>>;
  cameraState: () => Promise<ScreenRecordingResult<CameraBubbleState | null>>;
  setCamera: (args: {
    enabled?: boolean;
    deviceId?: string | null;
    size?: CameraBubbleSize;
    shape?: CameraBubbleShape;
  }) => Promise<ScreenRecordingResult<CameraBubbleState>>;
  start: (args: {
    source?: ScreenSource;
    systemAudio: boolean;
    microphone: boolean;
    quality?: ScreenQuality;
    camera?: boolean;
    cleanCopy?: boolean;
  }) => Promise<ScreenRecordingResult<ScreenRecordingStatus>>;
  stop: () => Promise<ScreenRecordingResult<ScreenRecordingOutcome | null>>;
  open: (args: { name: string; file?: string }) => Promise<ScreenRecordingResult<void>>;
  reveal: (args: { name: string; file?: string }) => Promise<ScreenRecordingResult<void>>;
  openFolder: () => Promise<ScreenRecordingResult<void>>;
  delete: (args: { name: string }) => Promise<ScreenRecordingResult<void>>;
  openPermissionSettings: () => Promise<ScreenRecordingResult<void>>;
  openCameraSettings: () => Promise<ScreenRecordingResult<void>>;
}

export type CameraBubbleCommand =
  | {
      type: "config";
      active: boolean;
      deviceId: string;
      size: CameraBubbleSize;
      shape: CameraBubbleShape;
    }
  | {
      type: "record";
      id: number;
      audio: boolean;
      videoBitsPerSecond: number;
      audioBitsPerSecond: number;
    }
  | { type: "stop"; id: number };

export interface CameraBubbleAPI {
  onCommand: (callback: (command: CameraBubbleCommand) => void) => () => void;
  event: (payload: Record<string, unknown>) => Promise<boolean>;
  chunk: (id: number, data: Uint8Array) => Promise<boolean>;
}
