/**
 * In-app updater for ScottySpeaks (SS3).
 *
 * Each release on GitHub carries a ScottySpeaks-<version>.zip (the .app) and
 * a small latest.json feed:
 *   { "version": "1.0.1", "url": ".../ScottySpeaks-1.0.1.zip",
 *     "sha256": "<64 hex>", "notes": "plain text" }
 * The feed is fetched from releases/latest/download/latest.json: a plain
 * download, not the GitHub API, so a shared office IP never hits the API's
 * 60-requests-an-hour limit.
 *
 * Copy-then-swap, as before, but every check fails closed:
 *   1. the feed must parse, point at this repo's release downloads, and name
 *      a newer version;
 *   2. the zip's SHA-256 must match the feed;
 *   3. the unpacked app must have the expected version and bundle id;
 *   4. codesign must verify it, and it must satisfy the pinned requirement:
 *      Apple-anchored Developer ID, this bundle id, and this Team ID;
 *   5. spctl must accept it (notarized);
 *   6. the running app must satisfy the same requirement, so a dev or
 *      self-signed build never replaces itself.
 * If any check can't run (codesign or spctl fails to execute, no Team ID is
 * configured), the update is refused (SS3 bug 5: the old updater skipped the
 * identity check when it couldn't read the requirement).
 *
 * The swap runs from a detached script after the app quits. It asks for an
 * admin password through the standard macOS prompt when the app's folder
 * isn't writable, relaunches, and waits for the new version to confirm it
 * started; otherwise it puts the old app back. The result is written to
 * userData and shown on the next launch, never only to a log.
 *
 * Never interrupts a recording. Set SS2_AUTO_UPDATE=0 to turn the automatic
 * background download off; manual checks keep working.
 */
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile, spawn } = require("child_process");
const { promisify } = require("util");

const identity = require("./config/releaseIdentity.json");

const execFileAsync = promisify(execFile);

const STARTUP_CHECK_DELAY_MS = 15000;
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const CONFIRM_TIMEOUT_S = 90;
const TEAM_ID_PATTERN = /^[A-Z0-9]{10}$/;
const BUNDLE_ID_PATTERN = /^[A-Za-z0-9.-]+$/;

function feedUrl(repo = identity.repo) {
  return `https://github.com/${repo}/releases/latest/download/${identity.feedAsset}`;
}

// `codesign -d -r-` prints "designated => <requirement>".
function parseDesignatedRequirement(output) {
  const match = String(output || "").match(/designated => (.+)/);
  return match ? match[1].trim() : null;
}

function parseVersion(v) {
  return String(v || "")
    .trim()
    .replace(/^v/i, "")
    .split(/[.-]/)
    .slice(0, 3)
    .map((n) => parseInt(n, 10) || 0);
}

function isNewer(candidate, current) {
  const a = parseVersion(candidate);
  const b = parseVersion(current);
  for (let i = 0; i < 3; i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return false;
}

function shellQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

/**
 * The code requirement every update (and the running app) must satisfy.
 * Throws when no valid Team ID is configured: without one there is nothing
 * to pin, so updates are off rather than unchecked.
 */
function pinnedRequirement({ bundleId = identity.bundleId, teamId = identity.teamId } = {}) {
  if (!TEAM_ID_PATTERN.test(String(teamId || ""))) {
    throw new UpdateRefused(
      "needs-developer-id",
      "Updates are off in this build: no Apple Developer ID Team ID is configured (src/config/releaseIdentity.json)."
    );
  }
  if (!BUNDLE_ID_PATTERN.test(String(bundleId || ""))) {
    throw new UpdateRefused("bad-identity", `Invalid bundle id in release identity: ${bundleId}`);
  }
  return (
    `anchor apple generic and identifier "${bundleId}" and ` +
    `certificate 1[field.1.2.840.113635.100.6.2.6] /* exists */ and ` +
    `certificate leaf[field.1.2.840.113635.100.6.1.13] /* exists */ and ` +
    `certificate leaf[subject.OU] = "${teamId}"`
  );
}

class UpdateRefused extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * Validates latest.json. Returns { version, url, sha256, notes } or throws.
 * Notes are plain text (SS3 bug 6: HTML notes were rendered raw); anything
 * that isn't a string is dropped and length is capped.
 */
function parseFeed(data, { repo = identity.repo, zipPrefix = identity.zipPrefix } = {}) {
  if (!data || typeof data !== "object") throw new Error("Update feed is not a JSON object");
  const version = String(data.version || "").replace(/^v/i, "");
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Update feed has a bad version: ${data.version}`);
  const url = String(data.url || "");
  const prefix = `https://github.com/${repo}/releases/download/`;
  if (!url.startsWith(prefix)) throw new Error("Update feed points outside this app's releases");
  const fileName = decodeURIComponent(url.slice(url.lastIndexOf("/") + 1));
  if (!fileName.startsWith(`${zipPrefix}-`) || !fileName.endsWith(".zip"))
    throw new Error(`Update feed names an unexpected file: ${fileName}`);
  const sha256 = String(data.sha256 || "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error("Update feed has no valid SHA-256");
  const notes = typeof data.notes === "string" ? data.notes.slice(0, 4000) : "";
  const size = Number.isFinite(data.size) && data.size > 0 ? data.size : 0;
  return { version, url, sha256, notes, size, fileName };
}

async function sha256File(file) {
  const hash = crypto.createHash("sha256");
  await new Promise((resolve, reject) => {
    fs.createReadStream(file).on("data", (c) => hash.update(c)).on("end", resolve).on("error", reject);
  });
  return hash.digest("hex");
}

/**
 * The detached installer. Pure string builder so it can be tested.
 * Exit statuses go to resultPath as JSON lines the next launch reads.
 */
function buildSwapScript({ pid, target, staged, stagingDir, resultPath, confirmPath, version, relaunch, logPath }) {
  const q = shellQuote;
  return `#!/bin/bash
exec >>${q(logPath)} 2>&1
echo "=== $(date) installing ${version} ==="
PID=${Number(pid)}
TARGET=${q(target)}
STAGED=${q(staged)}
RESULT=${q(resultPath)}
CONFIRM=${q(confirmPath)}
VERSION=${q(version)}
result() { printf '{"version":"%s","status":"%s","detail":"%s","at":"%s"}\\n' "$VERSION" "$1" "$2" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$RESULT"; }

for i in $(seq 1 120); do kill -0 "$PID" 2>/dev/null || break; sleep 0.5; done
if kill -0 "$PID" 2>/dev/null; then result failed "app-still-running"; exit 1; fi

SWAP=$(mktemp -t scottyspeaks-swap)
cat > "$SWAP" <<'SWAPEOF'
#!/bin/bash
set -u
TARGET="$1"; STAGED="$2"; NEW="$TARGET.new-update"; OLD="$TARGET.old-update"
rm -rf "$NEW" "$OLD"
/usr/bin/ditto "$STAGED" "$NEW" || { rm -rf "$NEW"; exit 10; }
/usr/bin/codesign --verify --strict "$NEW" || { rm -rf "$NEW"; exit 11; }
mv "$TARGET" "$OLD" || { rm -rf "$NEW"; exit 12; }
if ! mv "$NEW" "$TARGET"; then mv "$OLD" "$TARGET"; rm -rf "$NEW"; exit 13; fi
exit 0
SWAPEOF
chmod 700 "$SWAP"

# Restore and cleanup need the same rights the swap had.
RESTORE=$(mktemp -t scottyspeaks-restore)
cat > "$RESTORE" <<'RESTOREEOF'
#!/bin/bash
set -u
TARGET="$1"; OLD="$TARGET.old-update"; FAILED="$TARGET.failed-update"
rm -rf "$FAILED"
mv "$TARGET" "$FAILED" || exit 20
if ! mv "$OLD" "$TARGET"; then mv "$FAILED" "$TARGET"; exit 21; fi
rm -rf "$FAILED"
exit 0
RESTOREEOF
CLEANUP=$(mktemp -t scottyspeaks-cleanup)
printf '#!/bin/bash\\nrm -rf "$1.old-update"\\n' > "$CLEANUP"
chmod 700 "$RESTORE" "$CLEANUP"

PARENT=$(dirname "$TARGET")
ELEVATED=0
if [ ! -w "$PARENT" ] || [ ! -w "$TARGET" ]; then ELEVATED=1; fi
# run_step <script> <args...>: as this user, or through the standard macOS
# administrator prompt when the app folder isn't writable by this user.
run_step() {
  if [ "$ELEVATED" = "0" ]; then
    /bin/bash "$@"
  else
    /usr/bin/osascript - "$@" <<'ASEOF'
on run argv
  set cmd to "/bin/bash"
  repeat with a in argv
    set cmd to cmd & " " & quoted form of (a as text)
  end repeat
  do shell script cmd with administrator privileges
end run
ASEOF
  fi
}
run_step "$SWAP" "$TARGET" "$STAGED"; CODE=$?
rm -f "$SWAP"
OLD="$TARGET.old-update"

if [ "$CODE" != "0" ]; then
  echo "swap failed ($CODE)"
  result failed "swap-$CODE"
  rm -f "$RESTORE" "$CLEANUP"
  ${relaunch ? 'open "$TARGET"' : ":"}
  exit 1
fi
/usr/bin/xattr -dr com.apple.quarantine "$TARGET" 2>/dev/null || true
rm -rf ${q(stagingDir || "")}
rm -f "$CONFIRM"
${
  relaunch
    ? `open "$TARGET"
for i in $(seq 1 ${CONFIRM_TIMEOUT_S * 2}); do [ -f "$CONFIRM" ] && break; sleep 0.5; done
if [ -f "$CONFIRM" ]; then
  run_step "$CLEANUP" "$TARGET" || true
  result ok ""
else
  echo "new version did not confirm; restoring the previous app"
  pkill -f "$TARGET/Contents/MacOS/" 2>/dev/null; sleep 1
  if run_step "$RESTORE" "$TARGET"; then
    result restored "not-confirmed"
  else
    result failed "restore-failed"
  fi
  open "$TARGET"
fi`
    : `run_step "$CLEANUP" "$TARGET" || true
result installed ""`
}
rm -f "$RESTORE" "$CLEANUP"
rm -f "$0"
`;
}

class UpdateManager {
  constructor({ exec = execFileAsync, fetchImpl = (...a) => fetch(...a), identityConfig = identity } = {}) {
    this.exec = exec;
    this.fetch = fetchImpl;
    this.identity = identityConfig;
    this.mainWindow = null;
    this.controlPanelWindow = null;
    this.updateAvailable = false;
    this.updateDownloaded = false;
    this.lastUpdateInfo = null;
    this.isInstalling = false;
    this.isDownloading = false;
    this.isStartupCheck = false;
    this.release = null; // parsed feed
    this.stagedAppPath = null;
    this.stagingDir = null;
    this.quitHookInstalled = false;
    this.onStateChange = null; // tray: ({version} | {error} | null)
    this.lastError = null;
  }

  get isDev() {
    return process.env.NODE_ENV === "development";
  }

  setWindows(mainWindow, controlPanelWindow) {
    this.mainWindow = mainWindow;
    this.controlPanelWindow = controlPanelWindow;
  }

  notifyRenderers(channel, data) {
    for (const win of [this.mainWindow, this.controlPanelWindow]) {
      if (win && !win.isDestroyed() && win.webContents) {
        win.webContents.send(channel, data);
      }
    }
  }

  emitState() {
    const state = this.lastError
      ? { error: this.lastError }
      : this.updateDownloaded && this.release
        ? { version: this.release.version }
        : null;
    try {
      this.onStateChange?.(state);
    } catch {}
  }

  reportError(err, { visible = !this.isStartupCheck } = {}) {
    console.error("❌ Updater error:", err);
    const message = err?.message || String(err);
    if (visible) this.notifyRenderers("update-error", message);
  }

  /** Path of the running .app bundle, or null when not running from one. */
  getRunningBundlePath() {
    const bundle = path.resolve(process.execPath, "..", "..", "..");
    return bundle.endsWith(".app") ? bundle : null;
  }

  userDataFile(name) {
    const { app } = require("electron");
    return path.join(app.getPath("userData"), name);
  }

  async fetchLatestRelease() {
    const res = await this.fetch(feedUrl(this.identity.repo), {
      headers: { "User-Agent": "ScottySpeaks-Updater", Accept: "application/json" },
      redirect: "follow",
    });
    if (res.status === 404) throw new Error("No release with an update feed has been published yet");
    if (!res.ok) throw new Error(`Update feed request failed (HTTP ${res.status})`);
    return parseFeed(await res.json(), this.identity);
  }

  async checkForUpdates() {
    if (this.isDev) {
      return { updateAvailable: false, message: "Update checks are disabled in development mode" };
    }
    if (process.platform !== "darwin") {
      return { updateAvailable: false, message: "Updates are only published for macOS" };
    }

    const { app } = require("electron");
    this.notifyRenderers("checking-for-update");

    try {
      const release = await this.fetchLatestRelease();
      const current = app.getVersion();

      if (!isNewer(release.version, current)) {
        this.updateAvailable = false;
        this.lastUpdateInfo = null;
        this.notifyRenderers("update-not-available", { version: release.version });
        return { updateAvailable: false, message: "You are running the latest version" };
      }

      if (this.release && this.release.version !== release.version) this.discardStaged();

      this.release = release;
      this.updateAvailable = true;
      this.lastUpdateInfo = {
        version: release.version,
        releaseNotes: release.notes,
        files: [{ url: release.url, size: release.size }],
      };
      this.notifyRenderers("update-available", this.lastUpdateInfo);
      if (this.updateDownloaded) this.notifyRenderers("update-downloaded", this.lastUpdateInfo);
      return { updateAvailable: true, ...this.lastUpdateInfo };
    } catch (error) {
      this.reportError(error);
      throw error;
    }
  }

  async downloadUpdate() {
    if (this.isDev) {
      return { success: false, message: "Update downloads are disabled in development mode" };
    }
    if (this.isDownloading) return { success: true, message: "Download already in progress" };
    if (this.updateDownloaded) {
      return { success: true, message: "Update already downloaded. Ready to install." };
    }
    if (!this.release) {
      await this.checkForUpdates();
      if (!this.release) return { success: false, message: "No update available" };
    }

    this.isDownloading = true;
    this.performDownload().catch((err) => {
      this.isDownloading = false;
      this.discardStaged();
      this.reportError(err);
    });
    return { success: true, message: "Update download started" };
  }

  async performDownload() {
    const { version, url, sha256, fileName, size } = this.release;
    // Refuse before downloading anything if this build can't verify updates.
    const requirement = pinnedRequirement(this.identity);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `scottyspeaks-update-${version}-`));
    this.stagingDir = dir;
    const zipPath = path.join(dir, fileName);

    const res = await this.fetch(url, { headers: { "User-Agent": "ScottySpeaks-Updater" }, redirect: "follow" });
    if (!res.ok || !res.body) throw new Error(`Download failed (HTTP ${res.status})`);

    const total = Number(res.headers.get("content-length")) || size || 0;
    let transferred = 0;
    let lastSent = 0;
    const out = fs.createWriteStream(zipPath);
    try {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        transferred += value.length;
        if (!out.write(Buffer.from(value))) await new Promise((r) => out.once("drain", r));
        const now = Date.now();
        if (now - lastSent > 250) {
          lastSent = now;
          this.notifyRenderers("update-download-progress", {
            percent: total ? (transferred / total) * 100 : 0,
            transferred,
            total,
          });
        }
      }
    } finally {
      await new Promise((r) => out.end(r));
    }

    const actual = await sha256File(zipPath);
    if (actual !== sha256) throw new Error("Downloaded update doesn't match the published checksum");

    const extractDir = path.join(dir, "extract");
    fs.mkdirSync(extractDir);
    await this.exec("/usr/bin/ditto", ["-x", "-k", zipPath, extractDir]);
    fs.rmSync(zipPath, { force: true });

    const appPath = this.findApp(extractDir);
    if (!appPath) throw new Error("Update zip did not contain an app");

    await this.verifyApp(appPath, version, requirement);

    this.stagedAppPath = appPath;
    this.isDownloading = false;
    this.updateDownloaded = true;
    this.lastError = null;
    this.installQuitHook();
    this.notifyRenderers("update-download-progress", { percent: 100, transferred, total });
    this.notifyRenderers("update-downloaded", this.lastUpdateInfo);
    this.emitState();
  }

  findApp(root, depth = 0) {
    if (depth > 3) return null;
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const p = path.join(root, entry.name);
      if (entry.name.endsWith(".app")) return p;
      const found = this.findApp(p, depth + 1);
      if (found) return found;
    }
    return null;
  }

  async readPlist(appPath, key) {
    const plist = path.join(appPath, "Contents", "Info.plist");
    return (await this.exec("/usr/bin/defaults", ["read", plist, key])).stdout.trim();
  }

  /**
   * Every step either passes or throws; a step that can't run throws too.
   * `running` is the installed bundle (null when not running from one, which
   * also refuses: there is nothing to compare against).
   */
  async verifyApp(appPath, expectedVersion, requirement = pinnedRequirement(this.identity), running = this.getRunningBundlePath()) {
    const newVersion = await this.readPlist(appPath, "CFBundleShortVersionString");
    if (newVersion !== expectedVersion) {
      throw new Error(`Downloaded app is v${newVersion}, expected v${expectedVersion}`);
    }
    const newId = await this.readPlist(appPath, "CFBundleIdentifier");
    if (newId !== this.identity.bundleId) {
      throw new Error(`Downloaded app has bundle id ${newId}, expected ${this.identity.bundleId}`);
    }
    if (!running) throw new UpdateRefused("not-in-bundle", "Not running from an installed app; can't verify the update against it");
    if (running.includes("/AppTranslocation/")) {
      throw new UpdateRefused("translocated", "Move ScottySpeaks to the Applications folder, then update");
    }

    await this.exec("/usr/bin/xattr", ["-dr", "com.apple.quarantine", appPath]).catch(() => {});
    try {
      await this.exec("/usr/bin/codesign", ["--verify", "--deep", "--strict", "-R", `=${requirement}`, appPath]);
    } catch (err) {
      throw new Error(`Downloaded app isn't signed by ScottySpeaks's Developer ID: ${err.stderr || err.message}`);
    }
    try {
      await this.exec("/usr/sbin/spctl", ["--assess", "--type", "execute", appPath]);
    } catch (err) {
      throw new Error(`Downloaded app isn't notarized: ${err.stderr || err.message}`);
    }
    // The running app must carry the same identity; a dev or self-signed
    // build (or one whose requirement can't be read) never self-updates.
    try {
      await this.exec("/usr/bin/codesign", ["--verify", "-R", `=${requirement}`, running]);
    } catch (err) {
      throw new UpdateRefused(
        "running-unsigned",
        `This copy of ScottySpeaks isn't signed with the release Developer ID, so it can't update itself: ${err.stderr || err.message}`
      );
    }
  }

  async satisfiesRequirement(appPath, requirement) {
    try {
      await this.exec("/usr/bin/codesign", ["--verify", "--strict", "-R", `=${requirement}`, appPath]);
      return true;
    } catch {
      return false;
    }
  }

  async designatedRequirement(appPath) {
    try {
      const { stdout, stderr } = await this.exec("/usr/bin/codesign", ["-d", "-r-", appPath]);
      return parseDesignatedRequirement(`${stdout}\n${stderr}`);
    } catch {
      return null;
    }
  }

  spawnSwapScript({ relaunch }) {
    const target = this.getRunningBundlePath();
    if (!target) throw new Error("Not running from an app bundle; can't install update");
    if (!this.stagedAppPath || !fs.existsSync(this.stagedAppPath)) {
      throw new Error("Downloaded update is missing; download it again");
    }
    const logPath = this.userDataFile("update.log");
    const resultPath = this.userDataFile("update-result.json");
    const confirmPath = this.userDataFile("update-confirmed");
    fs.writeFileSync(
      this.userDataFile("update-pending.json"),
      JSON.stringify({ version: this.release.version, at: new Date().toISOString() })
    );
    const script = buildSwapScript({
      pid: process.pid,
      target,
      staged: this.stagedAppPath,
      stagingDir: this.stagingDir,
      resultPath,
      confirmPath,
      version: this.release.version,
      relaunch,
      logPath,
    });
    const scriptPath = path.join(os.tmpdir(), `scottyspeaks-install-update-${process.pid}.sh`);
    fs.writeFileSync(scriptPath, script, { mode: 0o700 });
    const child = spawn("/bin/bash", [scriptPath], { detached: true, stdio: "ignore" });
    child.unref();
  }

  installQuitHook() {
    if (this.quitHookInstalled) return;
    this.quitHookInstalled = true;
    const { app } = require("electron");
    app.on("will-quit", () => {
      if (this.updateDownloaded && !this.isInstalling && !this.isRecording?.()) {
        try {
          this.isInstalling = true;
          this.spawnSwapScript({ relaunch: false });
        } catch (err) {
          console.error("❌ Install-on-quit failed:", err);
        }
      }
    });
  }

  async installUpdate() {
    if (this.isDev) {
      return { success: false, message: "Update installation is disabled in development mode" };
    }
    if (!this.updateDownloaded) return { success: false, message: "No update available to install" };
    if (this.isInstalling) return { success: false, message: "Update installation already in progress" };
    if (this.isRecording?.()) {
      return {
        success: false,
        message: "Stop the call or screen recording first; the update installs when ScottySpeaks quits.",
      };
    }

    this.isInstalling = true;
    try {
      this.spawnSwapScript({ relaunch: true });
    } catch (error) {
      this.isInstalling = false;
      this.lastError = error.message;
      this.emitState();
      this.reportError(error, { visible: true });
      throw error;
    }

    const { app, BrowserWindow } = require("electron");
    app.removeAllListeners("window-all-closed");
    BrowserWindow.getAllWindows().forEach((win) => win.removeAllListeners("close"));
    setTimeout(() => app.quit(), 100);
    setTimeout(() => app.exit(0), 8000);
    return { success: true, message: "Update installation started" };
  }

  discardStaged() {
    if (this.stagingDir) fs.rmSync(this.stagingDir, { recursive: true, force: true });
    this.stagingDir = null;
    this.stagedAppPath = null;
    const wasDownloaded = this.updateDownloaded;
    this.updateDownloaded = false;
    if (wasDownloaded) this.emitState();
  }

  async getAppVersion() {
    const { app } = require("electron");
    return { version: app.getVersion() };
  }

  async getUpdateStatus() {
    let updatesConfigured = true;
    try {
      pinnedRequirement(this.identity);
    } catch {
      updatesConfigured = false;
    }
    return {
      updateAvailable: this.updateAvailable,
      updateDownloaded: this.updateDownloaded,
      isDevelopment: this.isDev,
      updatesConfigured,
      lastError: this.lastError,
      refusal: this.refusal || null,
      justUpdatedFrom: this.justUpdatedFrom || null,
    };
  }

  async getUpdateInfo() {
    return this.lastUpdateInfo;
  }

  get autoUpdateEnabled() {
    return process.env.SS2_AUTO_UPDATE !== "0";
  }

  t(key, options) {
    return require("./helpers/i18nMain").i18nMain.t(key, options);
  }

  notify(title, body) {
    try {
      const { Notification } = require("electron");
      if (Notification?.isSupported?.()) new Notification({ title, body }).show();
    } catch {}
  }

  /**
   * First thing at launch: confirm a pending update so the installer keeps
   * it, announce "Updated to x.y.z", and surface a failed or rolled-back
   * install from the previous run.
   */
  announceIfUpdated() {
    try {
      const { app } = require("electron");
      const current = app.getVersion();
      const pendingFile = this.userDataFile("update-pending.json");
      let pending = null;
      try {
        pending = JSON.parse(fs.readFileSync(pendingFile, "utf8"));
      } catch {}
      if (pending && pending.version === current) {
        fs.writeFileSync(this.userDataFile("update-confirmed"), current);
        fs.rmSync(pendingFile, { force: true });
      }

      let result = null;
      try {
        result = JSON.parse(fs.readFileSync(this.userDataFile("update-result.json"), "utf8"));
      } catch {}
      if (result && result.status !== "ok" && result.status !== "installed" && result.version !== current) {
        this.lastError = this.t("ss3.updater.installFailed", { version: result.version });
        this.notify(this.t("ss3.updater.installFailedTitle"), this.lastError);
        fs.rmSync(this.userDataFile("update-result.json"), { force: true });
        fs.rmSync(pendingFile, { force: true });
        this.emitState();
      } else if (result) {
        fs.rmSync(this.userDataFile("update-result.json"), { force: true });
      }

      const file = this.userDataFile("last-run-version.json");
      let previous = null;
      try {
        previous = JSON.parse(fs.readFileSync(file, "utf8")).version;
      } catch {}
      if (previous !== current) fs.writeFileSync(file, JSON.stringify({ version: current }));
      if (previous && isNewer(current, previous)) {
        this.notify(
          this.t("updaterNotice.updated.title", { version: current }),
          this.t("updaterNotice.updated.body", { previous })
        );
        this.justUpdatedFrom = previous;
      }
    } catch (err) {
      console.warn("Could not record the running version:", err.message || err);
    }
  }

  async backgroundCheck() {
    if (this.isDownloading || this.isInstalling) return;
    if (this.updateDownloaded && !(this.stagedAppPath && fs.existsSync(this.stagedAppPath)))
      this.discardStaged();
    this.isStartupCheck = true;
    try {
      const result = await this.checkForUpdates();
      if (!result?.updateAvailable || !this.autoUpdateEnabled || this.updateDownloaded) return;
      const version = this.release.version;
      this.isDownloading = true;
      try {
        await this.performDownload();
      } catch (err) {
        this.isDownloading = false;
        this.discardStaged();
        throw err;
      }
      if (this.announcedReady !== version) {
        this.announcedReady = version;
        this.notify(
          this.t("updaterNotice.ready.title", { version }),
          this.t("updaterNotice.ready.body")
        );
      }
    } catch (err) {
      // A refused update is a real problem worth showing (in Settings), but
      // not a notification every six hours.
      if (err instanceof UpdateRefused) this.refusal = { code: err.code, message: err.message };
      console.warn("Background update check failed:", err.message || err);
    } finally {
      this.isStartupCheck = false;
    }
  }

  checkForUpdatesOnStartup() {
    if (this.isDev) return;
    this.announceIfUpdated();
    setTimeout(() => void this.backgroundCheck(), STARTUP_CHECK_DELAY_MS);
    this.checkTimer = setInterval(() => void this.backgroundCheck(), CHECK_INTERVAL_MS);
    this.checkTimer.unref?.();
  }

  cleanup() {
    clearInterval(this.checkTimer);
    if (!this.updateDownloaded && this.stagingDir && !this.isDownloading) this.discardStaged();
  }
}

UpdateManager._internal = {
  isNewer,
  parseVersion,
  parseDesignatedRequirement,
  parseFeed,
  pinnedRequirement,
  buildSwapScript,
  sha256File,
  feedUrl,
  UpdateRefused,
};

module.exports = UpdateManager;
