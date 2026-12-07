const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { signingProblems, scanForSecrets, buildLatestJson } = require("../scripts/lib/release-checks.js");
const UpdateManager = require("../src/updater");

const identity = { teamId: "ABCDE12345", bundleId: "ai.tenenbaum.scottyspeaks" };
const certLine = '  1) 0123ABCD "Developer ID Application: Scott Tenenbaum (ABCDE12345)"';
const notarizeEnv = { APPLE_KEYCHAIN_PROFILE: "scottyspeaks-notary" };

test("a release without a Team ID says it needs a Developer ID", () => {
  const problems = signingProblems({ identity: { teamId: "" }, codesignIdentities: "", env: {} });
  assert.match(problems[0], /^Needs Developer ID: .*no Team ID/);
  assert.match(problems.at(-1), /notarization/);
});

test("a release needs the Developer ID certificate for the pinned team", () => {
  const selfSigned = '  1) 99 "ScottySpeaks Local Signing"';
  assert.match(
    signingProblems({ identity, codesignIdentities: selfSigned, env: notarizeEnv })[0],
    /Developer ID Application: … \(ABCDE12345\)/
  );
  const otherTeam = '  1) 0123 "Developer ID Application: Someone (ZZZZZ99999)"';
  assert.equal(signingProblems({ identity, codesignIdentities: otherTeam, env: notarizeEnv }).length, 1);
  assert.deepEqual(signingProblems({ identity, codesignIdentities: certLine, env: notarizeEnv }), []);
  assert.deepEqual(
    signingProblems({
      identity,
      codesignIdentities: certLine,
      env: { APPLE_API_KEY: "/k.p8", APPLE_API_KEY_ID: "K", APPLE_API_ISSUER: "I" },
    }),
    []
  );
  assert.match(
    signingProblems({ identity, codesignIdentities: certLine, env: { ...notarizeEnv, APPLE_TEAM_ID: "OTHER12345" } })[0],
    /doesn't match/
  );
});

function tree(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "scan-"));
  for (const [rel, content] of Object.entries(files)) {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  return root;
}

test("the release scan refuses .env files, key files and key-shaped strings", () => {
  const fakeAnthropic = ["sk", "ant", "api03", "x".repeat(40)].join("-");
  const fakeGoogle = "AIza" + "B".repeat(35);
  const root = tree({
    "Resources/.env": "X=1",
    "Resources/app/identity.p12": "binary",
    "Resources/app/config.js": `const key = "${fakeAnthropic}";`,
    "Resources/app/other.js": `x = "${fakeGoogle}"`,
    "Resources/app/clean.js": "module.exports = 1;",
    "Resources/bin/tool": Buffer.from([0, 1, 2, 3]),
  });
  const findings = scanForSecrets(root);
  const byFile = Object.fromEntries(findings.map((f) => [f.file, f.kind]));
  assert.equal(byFile["Resources/.env"], "secret-looking file");
  assert.equal(byFile["Resources/app/identity.p12"], "secret-looking file");
  assert.equal(byFile["Resources/app/config.js"], "Anthropic key");
  assert.equal(byFile["Resources/app/other.js"], "Google API key");
  assert.equal(byFile["Resources/app/clean.js"], undefined);
  // Findings never carry the matched text.
  assert.ok(!JSON.stringify(findings).includes("xxxxxxxxxx"));
});

test("the repo's own app sources pass the scan", () => {
  const findings = scanForSecrets(path.join(__dirname, "..", "src", "helpers"));
  assert.deepEqual(findings, []);
});

test("latest.json is built in the shape the updater accepts", () => {
  const feed = buildLatestJson({
    version: "1.0.0",
    repo: "scottfox95/scottyspeaks",
    zipName: "ScottySpeaks-1.0.0.zip",
    sha256: "b".repeat(64),
    size: 123,
    notes: "First SS3 release",
  });
  const parsed = UpdateManager._internal.parseFeed(feed, {
    repo: "scottfox95/scottyspeaks",
    zipPrefix: "ScottySpeaks",
  });
  assert.equal(parsed.version, "1.0.0");
  assert.equal(parsed.size, 123);
  assert.throws(() => buildLatestJson({ version: "1.0", repo: "r", zipName: "z", sha256: "b".repeat(64) }));
});

test("the release script no longer signs with the local self-signed identity", () => {
  const publish = fs.readFileSync(path.join(__dirname, "../scripts/publish-update.js"), "utf8");
  assert.doesNotMatch(publish, /ensure-signing|sign-mac-app|SS2_ALLOW_IDENTITY_CHANGE/);
  assert.match(publish, /notarize=true/);
  assert.match(publish, /stapler/);
  assert.match(publish, /scanForSecrets/);
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "../package.json"), "utf8"));
  assert.equal(pkg.scripts["postbuild:mac"], undefined);
  assert.equal(pkg.scripts["postbuild:mac:arm64"], undefined);
});

test("the build is hardened, timestamped, arm64-only and macOS 14+", () => {
  const builder = JSON.parse(fs.readFileSync(path.join(__dirname, "../electron-builder.json"), "utf8"));
  assert.equal(builder.mac.hardenedRuntime, true);
  assert.ok(builder.mac.timestamp, "secure timestamp");
  assert.equal(builder.mac.minimumSystemVersion, "14.0");
  for (const t of builder.mac.target) assert.deepEqual(t.arch, ["arm64"]);
  assert.ok(builder.dmg.contents.some((c) => c.type === "link" && c.path === "/Applications"));
  const inherit = fs.readFileSync(path.join(__dirname, "..", builder.mac.entitlementsInherit), "utf8");
  assert.doesNotMatch(inherit, /disable-library-validation/);
});
