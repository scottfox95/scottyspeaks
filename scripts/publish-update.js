#!/usr/bin/env node
/**
 * Ship a ScottySpeaks (SS3) release: Developer ID signed, notarized, stapled,
 * scanned, and published to GitHub Releases with a latest.json feed.
 *
 * Every step before the GitHub release is a gate:
 *   1. Preflight: clean git tree (untracked files included), Developer ID
 *      certificate for the pinned Team ID, notarization access, gh logged in,
 *      tag not already published, then `npm test` and `npm run typecheck`.
 *      Anything missing fails loudly ("Needs Developer ID: …"); there is no
 *      fallback to the old self-signed identity.
 *   2. Bump package.json + package-lock.json and commit it.
 *   3. Build with electron-builder: hardened runtime, secure timestamp,
 *      every Mach-O signed, the app notarized and stapled. Then notarize and
 *      staple the DMG.
 *   4. Check the result: codesign against the pinned requirement, spctl for
 *      the app and the DMG, stapler validate, and a scan of the whole bundle
 *      (asar included) for .env files and key-shaped strings.
 *   5. Zip the app, write latest.json (version, zip URL, SHA-256, plain-text
 *      notes) and check it with the updater's own parser, push ONLY the tag,
 *      and create a DRAFT GitHub Release with the zip, ScottySpeaks.dmg and
 *      latest.json. Installs only see it once it's published by hand
 *      (`gh release edit vX.Y.Z --draft=false --latest`, printed at the end).
 *
 * Usage: npm run release                (= --local: build, sign, notarize,
 *                                        staple and verify; publish nothing)
 *        npm run publish                (patch bump)
 *        npm run publish -- minor|major|none
 *        npm run publish -- --dry-run   (preflight + tests only, change nothing)
 *        npm run publish -- none --replace
 * Notes for the release come from RELEASE_NOTES (plain text), else a default.
 */
const { execFileSync } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  parsePublishArgs,
  nextVersion,
  withPackageVersion,
  withLockfileVersion,
  preflightProblems,
  releaseAssetNames,
  releaseCreateArgs,
  promoteCommand,
} = require("./lib/release-utils.js");
const { signingProblems, scanForSecrets, buildLatestJson, materializeApiKey } = require("./lib/release-checks.js");
const identity = require("../src/config/releaseIdentity.json");
const notary = require("./notary.json");
const { pinnedRequirement, parseFeed } = require("../src/updater")._internal;

const PROJECT = path.join(__dirname, "..");
const REPO = identity.repo;
const PKG_PATH = path.join(PROJECT, "package.json");
const LOCK_PATH = path.join(PROJECT, "package-lock.json");
const APP_NAME = `${identity.productName}.app`;
const PACKED_APP = path.join(PROJECT, "dist", "mac-arm64", APP_NAME);

// The App Store Connect key arrives as contents (with-secrets); notarytool
// needs a file. It lives in a mode-600 temp file only until notarization ends.
const apiKey = materializeApiKey({ ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: "true" }, { notary });
const ENV = apiKey.env;
process.on("exit", apiKey.cleanup);
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    apiKey.cleanup();
    process.exit(130);
  });
}

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { cwd: PROJECT, stdio: "inherit", env: ENV, ...opts });
const capture = (cmd, args) =>
  execFileSync(cmd, args, { cwd: PROJECT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: ENV }).trim();
const succeeds = (cmd, args) => {
  try {
    execFileSync(cmd, args, { cwd: PROJECT, stdio: "ignore", env: ENV });
    return true;
  } catch {
    return false;
  }
};

function fail(message) {
  console.error(`\n[publish] ${message}\n`);
  process.exit(1);
}

function releaseExists(tag) {
  return (
    succeeds("git", ["ls-remote", "--exit-code", "--tags", "origin", `refs/tags/${tag}`]) ||
    succeeds("gh", ["release", "view", tag, "--repo", REPO])
  );
}

function notarytoolAuthArgs() {
  if (ENV.APPLE_KEYCHAIN_PROFILE) return ["--keychain-profile", ENV.APPLE_KEYCHAIN_PROFILE];
  if (ENV.APPLE_API_KEY) return ["--key", ENV.APPLE_API_KEY, "--key-id", ENV.APPLE_API_KEY_ID, "--issuer", ENV.APPLE_API_ISSUER];
  return ["--apple-id", ENV.APPLE_ID, "--team-id", ENV.APPLE_TEAM_ID, "--password", ENV.APPLE_APP_SPECIFIC_PASSWORD];
}

function preflight(opts, version, tag) {
  if (process.platform !== "darwin" || process.arch !== "arm64") fail("Releases are built on an Apple Silicon Mac.");
  let identities = "";
  try {
    identities = capture("security", ["find-identity", "-v", "-p", "codesigning"]);
  } catch {}
  const problems = [
    ...signingProblems({ identity, codesignIdentities: identities, env: ENV }),
    // A local build publishes nothing, so git, gh and the tag don't matter.
    ...(opts.local
      ? []
      : preflightProblems({
          porcelain: capture("git", ["status", "--porcelain", "--untracked-files=all"]),
          signing: null,
          ghAuthed: succeeds("gh", ["auth", "status"]),
          tagExists: releaseExists(tag),
          replace: opts.replace,
          tag,
        })),
  ];
  if (problems.length) fail(`Cannot publish ${version}:\n\n- ${problems.join("\n\n- ")}`);

  console.log("[publish] Running tests and typecheck...");
  try {
    run("npm", ["test"]);
    run("npm", ["run", "typecheck"]);
  } catch {
    fail("Tests or typecheck failed. Nothing was bumped, built or published.");
  }
}

function bumpAndCommit(version, kind) {
  if (kind === "none") return;
  fs.writeFileSync(PKG_PATH, withPackageVersion(fs.readFileSync(PKG_PATH, "utf8"), version));
  fs.writeFileSync(LOCK_PATH, withLockfileVersion(fs.readFileSync(LOCK_PATH, "utf8"), version));
  run("git", ["add", "package.json", "package-lock.json"]);
  run("git", ["commit", "-m", `release: ScottySpeaks ${version}`]);
}

function build() {
  // Native helpers, the electron better-sqlite3 build and third-party binaries.
  run("npm", ["run", "compile:native"]);
  run("npm", ["run", "rebuild:electron-native"]);
  run("npm", ["run", "download:llama-server"]);
  run("npm", ["run", "download:sherpa-onnx"]);
  run("npm", ["run", "download:whisper-cpp"]);
  run("npm", ["run", "build:renderer"]);
  // Developer ID signing + notarization of the app (stapled by electron-builder).
  run("npx", ["electron-builder", "--mac", "--arm64", "--publish", "never", "-c.mac.notarize=true"]);
}

function findDmg(version) {
  const dist = path.join(PROJECT, "dist");
  const dmg = fs.readdirSync(dist).find((f) => f.endsWith(".dmg") && f.includes(version));
  if (!dmg) fail(`No DMG for ${version} in dist/.`);
  return path.join(dist, dmg);
}

function verifyBuild(version, dmg) {
  if (!fs.existsSync(PACKED_APP)) fail(`No packed app at ${PACKED_APP}.`);
  const built = capture("plutil", ["-extract", "CFBundleShortVersionString", "raw", "-o", "-", path.join(PACKED_APP, "Contents", "Info.plist")]);
  if (built !== version) fail(`The packed app is version ${built}, expected ${version}.`);
  const requirement = pinnedRequirement(identity);
  const checks = [
    ["codesign", ["--verify", "--deep", "--strict", "-R", `=${requirement}`, PACKED_APP], "signed with the pinned Developer ID"],
    ["spctl", ["--assess", "--type", "execute", "-vv", PACKED_APP], "accepted by Gatekeeper (notarized)"],
    ["xcrun", ["stapler", "validate", PACKED_APP], "app ticket stapled"],
    ["xcrun", ["stapler", "validate", dmg], "DMG ticket stapled"],
    ["spctl", ["--assess", "--type", "open", "--context", "context:primary-signature", "-vv", dmg], "DMG accepted by Gatekeeper"],
  ];
  for (const [cmd, args, what] of checks) {
    if (!succeeds(cmd, args)) fail(`Release check failed: ${what}. Ran: ${cmd} ${args.join(" ")}`);
    console.log(`[publish] ✓ ${what}`);
  }

  // Nothing of Scott's ships: scan the bundle and the extracted asar.
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "ss3-scan-"));
  try {
    const asar = path.join(PACKED_APP, "Contents", "Resources", "app.asar");
    require("@electron/asar").extractAll(asar, path.join(scratch, "asar"));
    const findings = [
      ...scanForSecrets(path.join(scratch, "asar")).map((f) => ({ ...f, file: `app.asar/${f.file}` })),
      ...scanForSecrets(path.join(PACKED_APP, "Contents")).filter((f) => !f.file.endsWith("app.asar")),
    ];
    if (findings.length) {
      fail(
        "The packed app contains something that looks like a key or private file. Nothing was published.\n" +
          findings.map((f) => `  - ${f.file}: ${f.kind}`).join("\n")
      );
    }
    console.log("[publish] ✓ no .env files or key-shaped strings in the bundle");
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function notarizeDmg(dmg) {
  run("xcrun", ["notarytool", "submit", dmg, "--wait", ...notarytoolAuthArgs()]);
  run("xcrun", ["stapler", "staple", dmg]);
}

function main() {
  let opts;
  try {
    opts = parsePublishArgs(process.argv.slice(2));
  } catch (error) {
    fail(error.message);
  }
  const current = JSON.parse(fs.readFileSync(PKG_PATH, "utf8")).version;
  const version = nextVersion(current, opts.kind);
  const tag = `v${version}`;
  const verb = opts.local ? "Building (local, not published)" : "Publishing";
  console.log(`\n=== ${opts.dryRun ? "Dry run: " : ""}${verb} ScottySpeaks ${current} -> ${version} ===\n`);

  preflight(opts, version, tag);

  if (opts.dryRun) {
    console.log("\n[publish] Dry run passed. A real run would:");
    if (opts.kind !== "none") console.log(`  - commit "release: ScottySpeaks ${version}"`);
    console.log(`  - build, sign with Developer ID (Team ${identity.teamId}), notarize and staple the app and DMG`);
    console.log("  - verify codesign/spctl/stapler and scan the bundle for keys");
    if (!opts.local) {
      console.log(`  - push tag ${tag} only and create a DRAFT GitHub release with the zip, DMG and latest.json`);
    }
    return;
  }

  bumpAndCommit(version, opts.kind);
  const releaseCommit = capture("git", ["rev-parse", "HEAD"]);

  try {
    build();
  } catch {
    fail(
      `Build or notarization failed. ${opts.kind === "none" ? "" : `The bump is committed as ${releaseCommit.slice(0, 7)}; `}` +
        `fix it and rerun with \`${opts.local ? "npm run release" : "npm run publish -- none"}\`.`
    );
  }
  const dmg = findDmg(version);
  try {
    notarizeDmg(dmg);
  } catch {
    fail("Notarizing or stapling the DMG failed (see notarytool's output above).");
  } finally {
    // Notarization is over: the key file goes now, not at exit.
    apiKey.cleanup();
  }
  verifyBuild(version, dmg);

  if (opts.local) {
    console.log(`\n=== Built ScottySpeaks ${version} (signed, notarized, stapled; not published) ===`);
    console.log(`App : ${PACKED_APP}`);
    console.log(`DMG : ${dmg}`);
    run("spctl", ["--assess", "--type", "execute", "-vv", PACKED_APP]); // prints "source=Notarized Developer ID"
    return;
  }

  const stage = fs.mkdtempSync(path.join(os.tmpdir(), "ss3-pub-"));
  const names = releaseAssetNames(identity, version);
  const zipName = names.zip;
  const zipPath = path.join(stage, zipName);
  execFileSync("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", PACKED_APP, zipPath]);
  const sha256 = crypto.createHash("sha256").update(fs.readFileSync(zipPath)).digest("hex");
  const notes =
    process.env.RELEASE_NOTES ||
    `ScottySpeaks ${version}\n\nBuilt ${new Date().toDateString()} from ${releaseCommit.slice(0, 7)}.`;
  const feedPath = path.join(stage, names.feed);
  const feed = buildLatestJson({ version, repo: REPO, zipName, sha256, size: fs.statSync(zipPath).size, notes });
  // The installed app's own parser must accept the feed, or nobody updates.
  const parsed = parseFeed(feed, identity);
  if (parsed.version !== version || parsed.fileName !== zipName || parsed.sha256 !== sha256) {
    fail("latest.json doesn't round-trip through the updater's parser. Nothing was published.");
  }
  fs.writeFileSync(feedPath, JSON.stringify(feed, null, 2));
  const dmgAsset = path.join(stage, names.dmg);
  fs.copyFileSync(dmg, dmgAsset);

  if (opts.replace) {
    succeeds("gh", ["release", "delete", tag, "--repo", REPO, "--yes", "--cleanup-tag"]);
    succeeds("git", ["push", "origin", `:refs/tags/${tag}`]);
  }
  succeeds("git", ["tag", "-d", tag]);
  run("git", ["tag", "-a", tag, "-m", `ScottySpeaks ${version}`, releaseCommit]);
  run("git", ["push", "origin", `refs/tags/${tag}`]);
  run("gh", releaseCreateArgs({ tag, repo: REPO, version, notes, files: [zipPath, dmgAsset, feedPath] }));
  fs.rmSync(stage, { recursive: true, force: true });

  console.log(`\n=== Draft release ${tag} created (not public, no install sees it yet) ===`);
  console.log(`Draft   : https://github.com/${REPO}/releases (open "ScottySpeaks ${version}")`);
  console.log(`Publish : ${promoteCommand({ tag, repo: REPO })}`);
  console.log(`Then installs find it at https://github.com/${REPO}/releases/latest/download/${names.feed}`);
  console.log(`and friends download https://github.com/${REPO}/releases/latest/download/${names.dmg}`);
}

main();
