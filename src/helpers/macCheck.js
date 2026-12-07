/**
 * Onboarding's Welcome screen checks the Mac before anything downloads, so an
 * unsupported Mac hears it up front instead of failing later.
 *
 * - Apple Silicon only (dictation runs on the Neural Engine).
 * - macOS 14 or later (Darwin 23+).
 * - Enough free disk for the speech model.
 * - Polish by memory: 16 GB or more gets the local polish model in the
 *   background; 8 GB gets deterministic cleanup only (polish unmeasured
 *   there); low disk turns polish off and says why.
 */
const GB = 1024 ** 3;

const SPEECH_MODEL_BYTES = 470 * 1024 ** 2;
const POLISH_MODEL_BYTES = 2.5 * GB;
// Model plus headroom for the compile cache and normal use.
const SPEECH_FREE_NEEDED = 1.5 * GB;
const POLISH_FREE_NEEDED = POLISH_MODEL_BYTES + 3 * GB;
const POLISH_MIN_MEMORY = 15.5 * GB; // "16 GB" Macs report a little under

function macOSMajorFromDarwin(release) {
  const darwin = parseInt(String(release || "").split(".")[0], 10);
  if (!Number.isFinite(darwin)) return null;
  // Darwin 20 = macOS 11 … Darwin 23 = macOS 14, Darwin 24 = macOS 15.
  // Apple then renumbered by year: Darwin 25 = macOS 26 (Tahoe).
  if (darwin >= 25) return darwin + 1;
  return darwin >= 20 ? darwin - 9 : null;
}

/**
 * @returns {{ supported: boolean, problems: string[], polish: "on"|"off-memory"|"off-disk",
 *            arch: string, macOS: number|null, memoryGB: number, freeDiskGB: number|null }}
 * problems are codes the UI turns into words: "intel", "old-macos", "low-disk".
 */
function assessMac({ platform, arch, darwinRelease, totalMemBytes, freeDiskBytes }) {
  const problems = [];
  const macOS = macOSMajorFromDarwin(darwinRelease);
  if (platform !== "darwin") problems.push("not-mac");
  if (arch !== "arm64") problems.push("intel");
  if (macOS !== null && macOS < 14) problems.push("old-macos");
  const knownDisk = Number.isFinite(freeDiskBytes);
  if (knownDisk && freeDiskBytes < SPEECH_FREE_NEEDED) problems.push("low-disk");

  let polish = "on";
  if (!(totalMemBytes >= POLISH_MIN_MEMORY)) polish = "off-memory";
  else if (knownDisk && freeDiskBytes < POLISH_FREE_NEEDED) polish = "off-disk";

  return {
    supported: problems.length === 0,
    problems,
    polish,
    arch,
    macOS,
    memoryGB: Math.round((totalMemBytes || 0) / GB),
    freeDiskGB: knownDisk ? Math.round((freeDiskBytes / GB) * 10) / 10 : null,
    speechModelMB: Math.round(SPEECH_MODEL_BYTES / 1024 ** 2),
  };
}

async function freeDiskBytes(dir) {
  try {
    const stats = await require("fs").promises.statfs(dir);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return NaN;
  }
}

async function checkThisMac(homeDir = require("os").homedir()) {
  const os = require("os");
  return assessMac({
    platform: process.platform,
    arch: process.arch,
    darwinRelease: os.release(),
    totalMemBytes: os.totalmem(),
    freeDiskBytes: await freeDiskBytes(homeDir),
  });
}

module.exports = {
  assessMac,
  checkThisMac,
  macOSMajorFromDarwin,
  SPEECH_MODEL_BYTES,
  POLISH_MODEL_BYTES,
};
