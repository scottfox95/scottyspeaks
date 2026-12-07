const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const UpdateManager = require("../src/updater");

const {
  isNewer,
  parseDesignatedRequirement,
  parseFeed,
  pinnedRequirement,
  buildSwapScript,
  sha256File,
  feedUrl,
  UpdateRefused,
} = UpdateManager._internal;

const IDENTITY = {
  productName: "ScottySpeaks",
  bundleId: "ai.tenenbaum.scottyspeaks",
  teamId: "ABCDE12345",
  repo: "scottfox95/scottyspeaks",
  zipPrefix: "ScottySpeaks",
  feedAsset: "latest.json",
};

const goodFeed = {
  version: "1.0.1",
  url: "https://github.com/scottfox95/scottyspeaks/releases/download/v1.0.1/ScottySpeaks-1.0.1.zip",
  sha256: "a".repeat(64),
  notes: "Faster polish.\n- Fixed paste in Mail",
};

test("version comparison", () => {
  assert.equal(isNewer("0.3.13", "0.3.12"), true);
  assert.equal(isNewer("v0.4.0", "0.3.99"), true);
  assert.equal(isNewer("0.3.12", "0.3.12"), false);
  assert.equal(isNewer("0.3.11", "0.3.12"), false);
});

test("the feed is a plain download from this repo's releases, not the API", () => {
  assert.equal(
    feedUrl("scottfox95/scottyspeaks"),
    "https://github.com/scottfox95/scottyspeaks/releases/latest/download/latest.json"
  );
});

test("latest.json is validated strictly", () => {
  const parsed = parseFeed(goodFeed, IDENTITY);
  assert.equal(parsed.version, "1.0.1");
  assert.equal(parsed.fileName, "ScottySpeaks-1.0.1.zip");
  assert.equal(parsed.notes, goodFeed.notes);

  assert.throws(() => parseFeed(null, IDENTITY), /not a JSON object/);
  assert.throws(() => parseFeed({ ...goodFeed, version: "1.0" }, IDENTITY), /bad version/);
  assert.throws(
    () => parseFeed({ ...goodFeed, url: "https://evil.example/ScottySpeaks-1.0.1.zip" }, IDENTITY),
    /outside this app's releases/
  );
  assert.throws(
    () =>
      parseFeed(
        { ...goodFeed, url: "https://github.com/someone/else/releases/download/v1/ScottySpeaks-1.0.1.zip" },
        IDENTITY
      ),
    /outside/
  );
  assert.throws(
    () =>
      parseFeed(
        { ...goodFeed, url: "https://github.com/scottfox95/scottyspeaks/releases/download/v1/SS2-1.0.1.zip" },
        IDENTITY
      ),
    /unexpected file/
  );
  assert.throws(() => parseFeed({ ...goodFeed, sha256: "abc" }, IDENTITY), /SHA-256/);
});

// SS3 bug 6: notes were HTML rendered with dangerouslySetInnerHTML.
test("release notes are plain text only, capped, and never objects", () => {
  assert.equal(parseFeed({ ...goodFeed, notes: { html: "<b>x</b>" } }, IDENTITY).notes, "");
  assert.equal(parseFeed({ ...goodFeed, notes: "x".repeat(10000) }, IDENTITY).notes.length, 4000);
  const settings = fs.readFileSync(path.join(__dirname, "../src/components/SettingsPage.tsx"), "utf8");
  assert.doesNotMatch(settings, /dangerouslySetInnerHTML/);
});

test("the pinned requirement needs Apple's Developer ID anchor, the bundle id and the Team ID", () => {
  const req = pinnedRequirement(IDENTITY);
  assert.match(req, /^anchor apple generic/);
  assert.match(req, /identifier "ai\.tenenbaum\.scottyspeaks"/);
  assert.match(req, /certificate leaf\[subject\.OU\] = "ABCDE12345"/);
  assert.match(req, /1\.2\.840\.113635\.100\.6\.2\.6/); // Developer ID CA
  assert.match(req, /1\.2\.840\.113635\.100\.6\.1\.13/); // Developer ID Application leaf
});

test("with no Team ID configured, updates refuse loudly instead of skipping the check", () => {
  assert.throws(
    () => pinnedRequirement({ ...IDENTITY, teamId: "" }),
    (err) => err instanceof UpdateRefused && err.code === "needs-developer-id"
  );
  assert.throws(() => pinnedRequirement({ ...IDENTITY, teamId: 'X" or true' }), UpdateRefused);
  assert.throws(() => pinnedRequirement({ ...IDENTITY, bundleId: 'a" or "b' }), UpdateRefused);
});

test("the shipped release identity has the new bundle id and no Team ID until enrollment", () => {
  const shipped = require("../src/config/releaseIdentity.json");
  assert.equal(shipped.bundleId, "ai.tenenbaum.scottyspeaks");
  const builder = JSON.parse(fs.readFileSync(path.join(__dirname, "../electron-builder.json"), "utf8"));
  assert.equal(builder.appId, shipped.bundleId);
  assert.equal(builder.productName, shipped.productName);
});

function fakeExec(failures = {}) {
  const calls = [];
  const exec = async (cmd, args) => {
    calls.push([cmd, ...args]);
    const key = path.basename(cmd);
    if (key === "defaults") {
      const k = args[2];
      return { stdout: k === "CFBundleShortVersionString" ? "1.0.1\n" : "ai.tenenbaum.scottyspeaks\n" };
    }
    if (failures[key]) {
      const fail = failures[key];
      if (typeof fail === "function" ? fail(args) : true) {
        const err = new Error(`${key} failed`);
        err.stderr = `${key}: refused`;
        throw err;
      }
    }
    return { stdout: "", stderr: "" };
  };
  return { exec, calls };
}

const RUNNING = "/Applications/ScottySpeaks.app";

test("a correctly signed, notarized download from the same identity is accepted", async () => {
  const { exec, calls } = fakeExec();
  const m = new UpdateManager({ exec, identityConfig: IDENTITY });
  await m.verifyApp("/tmp/x/ScottySpeaks.app", "1.0.1", pinnedRequirement(IDENTITY), RUNNING);
  const tools = calls.map((c) => path.basename(c[0]));
  assert.ok(tools.includes("spctl"), "notarization is assessed");
  const verifyRunning = calls.find((c) => c.includes(RUNNING));
  assert.ok(verifyRunning, "the running app is checked against the same requirement");
});

// SS3 bug 5: when codesign couldn't read the running app's requirement, the
// old updater installed without comparing identities.
test("if any signature check fails or can't run, the update is refused", async () => {
  for (const failures of [
    { codesign: (args) => args.includes("--deep") },
    { spctl: true },
    { codesign: (args) => args.includes(RUNNING) },
  ]) {
    const { exec } = fakeExec(failures);
    const m = new UpdateManager({ exec, identityConfig: IDENTITY });
    await assert.rejects(m.verifyApp("/tmp/x/ScottySpeaks.app", "1.0.1", pinnedRequirement(IDENTITY), RUNNING));
  }
});

test("wrong version, wrong bundle id, no bundle, or a translocated app are refused", async () => {
  const m = new UpdateManager({ exec: fakeExec().exec, identityConfig: IDENTITY });
  const req = pinnedRequirement(IDENTITY);
  await assert.rejects(m.verifyApp("/tmp/a.app", "1.0.2", req, RUNNING), /expected v1\.0\.2/);
  await assert.rejects(m.verifyApp("/tmp/a.app", "1.0.1", req, null), /Not running from an installed app/);
  await assert.rejects(
    m.verifyApp("/tmp/a.app", "1.0.1", req, "/private/var/folders/x/AppTranslocation/y/ScottySpeaks.app"),
    /Applications folder/
  );
  const other = new UpdateManager({ exec: fakeExec().exec, identityConfig: { ...IDENTITY, bundleId: "com.scottfox.scottyspeaks" } });
  await assert.rejects(other.verifyApp("/tmp/a.app", "1.0.1", req, RUNNING), /bundle id/);
});

test("the download is refused before fetching when no Team ID is configured", async () => {
  let fetched = false;
  const m = new UpdateManager({
    exec: fakeExec().exec,
    identityConfig: { ...IDENTITY, teamId: "" },
    fetchImpl: async () => {
      fetched = true;
      throw new Error("should not fetch");
    },
  });
  m.release = parseFeed(goodFeed, IDENTITY);
  await assert.rejects(m.performDownload(), /no Apple Developer ID Team ID/);
  assert.equal(fetched, false);
});

test("a checksum mismatch rejects the download", async () => {
  const body = Buffer.from("not the real zip");
  const m = new UpdateManager({
    exec: fakeExec().exec,
    identityConfig: IDENTITY,
    fetchImpl: async () => new Response(body, { status: 200, headers: { "content-length": String(body.length) } }),
  });
  m.release = parseFeed(goodFeed, IDENTITY);
  await assert.rejects(m.performDownload(), /checksum/);
  m.discardStaged();
});

test("sha256File hashes a file", async () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "upd-")), "a");
  fs.writeFileSync(f, "abc");
  assert.equal(await sha256File(f), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("the installer script asks for admin rights only when needed, confirms the relaunch, and restores on failure", () => {
  const script = buildSwapScript({
    pid: 123,
    target: "/Applications/ScottySpeaks.app",
    staged: "/tmp/s/ScottySpeaks.app",
    stagingDir: "/tmp/s",
    resultPath: "/u/update-result.json",
    confirmPath: "/u/update-confirmed",
    version: "1.0.1",
    relaunch: true,
    logPath: "/u/update.log",
  });
  assert.match(script, /with administrator privileges/);
  assert.match(script, /if \[ ! -w "\$PARENT" \] \|\| \[ ! -w "\$TARGET" \]; then ELEVATED=1; fi/);
  assert.match(script, /result restored "not-confirmed"/);
  assert.match(script, /codesign --verify --strict "\$NEW"/);
  // Swap, restore and cleanup all go through the same (possibly elevated) runner.
  assert.match(script, /run_step "\$SWAP" "\$TARGET" "\$STAGED"/);
  assert.match(script, /if run_step "\$RESTORE" "\$TARGET"; then/);
  assert.match(script, /run_step "\$CLEANUP" "\$TARGET"/);
  assert.doesNotMatch(script, /mv "\$TARGET" "\$FAILED" 2>\/dev\/null/);
  // Valid bash.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "swap-"));
  const file = path.join(dir, "s.sh");
  fs.writeFileSync(file, script);
  execFileSync("/bin/bash", ["-n", file]);

  // The restore step itself puts the old app back and removes the failed one.
  const restore = script.split("<<'RESTOREEOF'\n")[1].split("\nRESTOREEOF")[0];
  const restoreFile = path.join(dir, "restore.sh");
  fs.writeFileSync(restoreFile, restore);
  const target = path.join(dir, "App.app");
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, "v"), "new");
  fs.mkdirSync(`${target}.old-update`);
  fs.writeFileSync(path.join(`${target}.old-update`, "v"), "old");
  execFileSync("/bin/bash", [restoreFile, target]);
  assert.equal(fs.readFileSync(path.join(target, "v"), "utf8"), "old");
  assert.equal(fs.existsSync(`${target}.failed-update`), false);
  assert.equal(fs.existsSync(`${target}.old-update`), false);

  const quit = buildSwapScript({
    pid: 1, target: "/A/S.app", staged: "/t/S.app", stagingDir: "/t", resultPath: "/r",
    confirmPath: "/c", version: "1.0.1", relaunch: false, logPath: "/l",
  });
  assert.match(quit, /result installed/);
  assert.doesNotMatch(quit, /open "\$TARGET"\nfor/);
});

test("the running app's designated requirement is read from codesign output", () => {
  const output =
    "Executable=/Applications/SS2.app/Contents/MacOS/SS2\n" +
    'designated => identifier "com.scottfox.scottyspeaks" and certificate root = H"54f4472e8f162e22dee03cb43e9c6d7ad21bc58b"\n';
  assert.equal(
    parseDesignatedRequirement(output),
    'identifier "com.scottfox.scottyspeaks" and certificate root = H"54f4472e8f162e22dee03cb43e9c6d7ad21bc58b"'
  );
  assert.equal(parseDesignatedRequirement("Executable=/x\n"), null);
});

// Runs the real codesign against a system app, so the argument format is proven.
test(
  "requirement checks use codesign's inline-requirement syntax",
  { skip: process.platform !== "darwin" },
  async () => {
    const app = "/System/Applications/Calculator.app";
    const manager = new UpdateManager();
    const requirement = await manager.designatedRequirement(app);
    assert.ok(requirement, "read the designated requirement");
    assert.equal(await manager.satisfiesRequirement(app, requirement), true);
    // A system app is not Developer ID signed by our team.
    assert.equal(await manager.satisfiesRequirement(app, pinnedRequirement(IDENTITY)), false);
  }
);
