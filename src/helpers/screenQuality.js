// Screen recording quality presets. The helper (resources/screen-recorder.swift)
// receives explicit --fps / --max-long-side / --bitrate values from here, so this
// file is the single source of truth for what each preset records and for the
// size estimate shown before recording.
//
// "long" is the original setting, tuned for multi-hour calls. "demo" records at
// the display's native (Retina) resolution, 30 or 60 fps, at a bitrate scaled to
// the pixel rate so text stays crisp when the video is scaled or zoomed later.

const PRESETS = {
  long: { fps: 15, maxLongSide: 1920 },
  demo: { fps: 30, maxLongSide: 0 },
};
const DEMO_FPS = [30, 60];
// HEVC's level limit; also keeps a 6K/8K display within what the encoder accepts.
const HEVC_MAX_SIDE = 8192;
const LONG_BITRATE = 1_200_000;
// Bits per pixel per frame for demo recordings. Screen content compresses far
// better than camera footage; 0.05 gives 4K30 about 12 Mbps.
const DEMO_BITS_PER_PIXEL = 0.05;
const DEMO_MIN_BITRATE = 6_000_000;
const DEMO_MAX_BITRATE = 40_000_000;
const SYSTEM_AUDIO_BITRATE = 96_000;
const MIC_BITRATE = 64_000;
// The camera file (MediaRecorder in the bubble window): up to 1080p30 H.264.
const CAMERA_VIDEO_BITRATE = 6_000_000;
const CAMERA_AUDIO_BITRATE = 128_000;

// Accepts "long", "demo", { preset: "demo", fps: 60 } or nothing; anything
// unknown falls back to "long" so a bad value can never record a giant file.
function normalizeQuality(value) {
  const preset = typeof value === "string" ? value : value?.preset;
  if (preset !== "demo") return { preset: "long", ...PRESETS.long };
  const fps = DEMO_FPS.includes(Number(value?.fps)) ? Number(value.fps) : PRESETS.demo.fps;
  return { preset: "demo", fps, maxLongSide: PRESETS.demo.maxLongSide };
}

// Output size for a capture of `width`×`height` native pixels, rounded to even
// numbers as the encoder requires.
function outputSize(width, height, quality) {
  const q = normalizeQuality(quality);
  let w = Math.max(2, Number(width) || 0);
  let h = Math.max(2, Number(height) || 0);
  const cap = q.maxLongSide > 0 ? q.maxLongSide : HEVC_MAX_SIDE;
  const shrink = Math.max(w, h) / cap;
  if (shrink > 1) {
    w /= shrink;
    h /= shrink;
  }
  return { width: Math.max(2, Math.floor(w) & ~1), height: Math.max(2, Math.floor(h) & ~1) };
}

function videoBitrate(width, height, quality) {
  const q = normalizeQuality(quality);
  if (q.preset === "long") return LONG_BITRATE;
  const size = outputSize(width, height, q);
  const bits = size.width * size.height * q.fps * DEMO_BITS_PER_PIXEL;
  return Math.round(Math.min(DEMO_MAX_BITRATE, Math.max(DEMO_MIN_BITRATE, bits)));
}

// Arguments for the helper. With the default ("long") these match what the
// helper did before presets existed.
function helperArgs(quality) {
  const q = normalizeQuality(quality);
  const args = ["--fps", String(q.fps), "--max-long-side", String(q.maxLongSide)];
  if (q.preset === "long") args.push("--bitrate", String(LONG_BITRATE));
  else
    args.push(
      "--bits-per-pixel",
      String(DEMO_BITS_PER_PIXEL),
      "--min-bitrate",
      String(DEMO_MIN_BITRATE),
      "--max-bitrate",
      String(DEMO_MAX_BITRATE)
    );
  return args;
}

const mbPerMinute = (bitsPerSecond) => (bitsPerSecond * 60) / 8 / 1e6;

// Upper-bound size estimate in MB per minute. Real files are usually smaller:
// a static screen sends no new frames.
function estimate({ width, height, quality, systemAudio, microphone, camera, cleanCopy } = {}) {
  const q = normalizeQuality(quality);
  const size = outputSize(width || 1920, height || 1080, q);
  const video = videoBitrate(size.width, size.height, q);
  const audio = (systemAudio ? SYSTEM_AUDIO_BITRATE : 0) + (microphone ? MIC_BITRATE : 0);
  const screen = mbPerMinute(video + audio);
  const clean = camera && cleanCopy ? mbPerMinute(video) : 0;
  const cam = camera ? mbPerMinute(CAMERA_VIDEO_BITRATE + (microphone ? CAMERA_AUDIO_BITRATE : 0)) : 0;
  const parts = [screen, clean, cam].map(Math.round);
  return {
    preset: q.preset,
    fps: q.fps,
    width: size.width,
    height: size.height,
    videoBitrate: video,
    screenMbPerMinute: parts[0],
    cleanMbPerMinute: parts[1],
    cameraMbPerMinute: parts[2],
    // The sum of the parts shown, so the numbers on screen add up.
    totalMbPerMinute: parts[0] + parts[1] + parts[2],
  };
}

module.exports = {
  normalizeQuality,
  outputSize,
  videoBitrate,
  helperArgs,
  estimate,
  DEMO_FPS,
  CAMERA_VIDEO_BITRATE,
  CAMERA_AUDIO_BITRATE,
  LONG_BITRATE,
};
