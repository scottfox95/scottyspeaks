// MediaRecorder formats for the camera file, best first. MP4/H.264 opens in
// every editor; WebM is the fallback if this Chromium can't record MP4.
const WITH_AUDIO = [
  "video/mp4;codecs=avc1.640028,mp4a.40.2",
  "video/mp4;codecs=avc1,mp4a.40.2",
  "video/mp4",
  "video/webm;codecs=vp9,opus",
  "video/webm",
];
const VIDEO_ONLY = [
  "video/mp4;codecs=avc1.640028",
  "video/mp4;codecs=avc1",
  "video/mp4",
  "video/webm;codecs=vp9",
  "video/webm",
];

export function pickCameraMimeType(isTypeSupported, audio) {
  for (const type of audio ? WITH_AUDIO : VIDEO_ONLY) {
    try {
      if (isTypeSupported(type)) return type;
    } catch {}
  }
  return "";
}

// getUserMedia constraints: the chosen camera (or the default) at up to
// 1080p30. The bubble crops it; the camera file keeps the full frame.
export function cameraConstraints(deviceId) {
  return {
    audio: false,
    video: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      width: { ideal: 1920 },
      height: { ideal: 1080 },
      frameRate: { ideal: 30, max: 30 },
    },
  };
}

// The microphone for the camera file, untouched: Chromium's echo canceller
// switches macOS to voice processing, which ducks other audio on the Mac.
export const MIC_CONSTRAINTS = {
  audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  video: false,
};

// Maps a getUserMedia failure to the codes main understands.
export function cameraErrorCode(error) {
  const name = error && error.name;
  if (name === "NotAllowedError" || name === "SecurityError") return "permission";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "missing";
  return "camera";
}
