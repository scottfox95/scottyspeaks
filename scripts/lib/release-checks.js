/**
 * Pure checks for the SS3 release (scripts/publish-update.js), unit tested in
 * tests/release-checks.test.cjs.
 *
 * - signingProblems: a release needs a Developer ID Application certificate
 *   for the pinned Team ID and notarization access. Anything missing fails
 *   loudly with what to do; nothing falls back to the old self-signed path.
 * - scanForSecrets: nothing of Scott's may ship. Refuses .env files, key
 *   files and key-shaped strings anywhere in the packed app.
 * - buildLatestJson: the update feed the in-app updater reads.
 */
const fs = require("fs");
const path = require("path");

const TEAM_ID_PATTERN = /^[A-Z0-9]{10}$/;

/**
 * @param {object} facts
 * @param {object} facts.identity       src/config/releaseIdentity.json
 * @param {string} facts.codesignIdentities output of `security find-identity -v -p codesigning`
 * @param {object} facts.env            process.env
 */
function signingProblems({ identity, codesignIdentities, env }) {
  const problems = [];
  const teamId = String(identity?.teamId || "");
  if (!TEAM_ID_PATTERN.test(teamId)) {
    problems.push(
      "Needs Developer ID: src/config/releaseIdentity.json has no Team ID. Enroll in the Apple Developer Program, " +
        'then set "teamId" to the 10-character Team ID shown at developer.apple.com/account.'
    );
  } else {
    const hasCert = String(codesignIdentities || "")
      .split("\n")
      .some((line) => line.includes("Developer ID Application:") && line.includes(`(${teamId})`));
    if (!hasCert && !env.CSC_LINK) {
      problems.push(
        `Needs Developer ID: no "Developer ID Application: … (${teamId})" certificate in the keychain ` +
          "(and CSC_LINK isn't set). Create one in Xcode → Settings → Accounts → Manage Certificates."
      );
    }
    if (env.APPLE_TEAM_ID && env.APPLE_TEAM_ID !== teamId) {
      problems.push(`APPLE_TEAM_ID (${env.APPLE_TEAM_ID}) doesn't match the pinned Team ID (${teamId}).`);
    }
  }
  const notarize =
    !!env.APPLE_KEYCHAIN_PROFILE ||
    !!(env.APPLE_API_KEY && env.APPLE_API_KEY_ID && env.APPLE_API_ISSUER) ||
    !!(env.APPLE_ID && env.APPLE_APP_SPECIFIC_PASSWORD && env.APPLE_TEAM_ID);
  if (!notarize) {
    problems.push(
      "Needs notarization access: set APPLE_KEYCHAIN_PROFILE to a profile stored with " +
        "`xcrun notarytool store-credentials`, or the App Store Connect API key variables " +
        "(APPLE_API_KEY, APPLE_API_KEY_ID, APPLE_API_ISSUER)."
    );
  }
  return problems;
}

const SECRET_FILE_PATTERNS = [/^\.env($|\.)/i, /\.p12$/i, /\.pem$/i, /\.key$/i, /\.mobileprovision$/i, /^id_(rsa|ed25519)$/];
// Files that legitimately end in .key/.pem inside dependencies (none today)
// would go here with a reason.
const SECRET_FILE_ALLOW = [];

const SECRET_STRING_PATTERNS = [
  { name: "Anthropic key", re: /sk-ant-[A-Za-z0-9_-]{20,}/ },
  { name: "OpenAI key", re: /sk-(?!ant-|or-)(?:proj-)?[A-Za-z0-9_-]{32,}/ },
  { name: "Google API key", re: /AIza[0-9A-Za-z_-]{35}/ },
  { name: "GitHub token", re: /(?:ghp|gho|ghs|ghu)_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{40,}/ },
  { name: "Groq key", re: /gsk_[A-Za-z0-9]{40,}/ },
  { name: "Slack token", re: /xox[baprs]-[A-Za-z0-9-]{10,}/ },
  { name: "OpenRouter key", re: /sk-or-v1-[A-Za-z0-9]{40,}/ },
  { name: "private key", re: /-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/ },
];

const MAX_SCAN_BYTES = 8 * 1024 * 1024;

function isProbablyText(buf) {
  const n = Math.min(buf.length, 4096);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return false;
  return true;
}

/**
 * Walks a directory (an unpacked app or an extracted asar). Returns findings
 * [{ file, kind }] with paths relative to root. Never returns the matched text.
 */
function scanForSecrets(root, { allowFiles = SECRET_FILE_ALLOW } = {}) {
  const findings = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      if (allowFiles.includes(rel)) continue;
      if (SECRET_FILE_PATTERNS.some((re) => re.test(entry.name))) {
        findings.push({ file: rel, kind: "secret-looking file" });
        continue;
      }
      let stat;
      try {
        stat = fs.statSync(full);
      } catch {
        continue;
      }
      if (stat.size > MAX_SCAN_BYTES) continue;
      const buf = fs.readFileSync(full);
      if (!isProbablyText(buf)) continue;
      const text = buf.toString("utf8");
      for (const { name, re } of SECRET_STRING_PATTERNS) {
        if (re.test(text)) findings.push({ file: rel, kind: name });
      }
    }
  };
  walk(root);
  return findings;
}

function buildLatestJson({ version, repo, zipName, sha256, size, notes }) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Bad version ${version}`);
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error("Bad SHA-256");
  return {
    version,
    url: `https://github.com/${repo}/releases/download/v${version}/${encodeURIComponent(zipName)}`,
    sha256,
    size,
    notes: String(notes || "").slice(0, 4000),
  };
}

module.exports = { signingProblems, scanForSecrets, buildLatestJson, SECRET_STRING_PATTERNS };
