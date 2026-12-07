/**
 * "Copy diagnostics": a short report a client can paste to Scott. Versions,
 * permission states, helper status and settings shape only. It never contains
 * dictated text, audio, history, keys, file contents or the person's name.
 */
const fs = require("fs");
const path = require("path");

const HELPERS = [
  "macos-globe-listener",
  "macos-recording-target",
  "macos-fast-paste",
  "macos-text-monitor",
  "bin/parakeet-coreml-darwin-arm64",
  "bin/llama-server-darwin-arm64",
  "bin/sherpa-onnx-ws-darwin-arm64",
];

function helperStatus(resourcesPath, fileExists = fs.existsSync) {
  const roots = [resourcesPath, path.join(resourcesPath || "", "bin")].filter(Boolean);
  return Object.fromEntries(
    HELPERS.map((rel) => {
      const name = path.basename(rel);
      const found = [path.join(resourcesPath || "", rel), ...roots.map((r) => path.join(r, name))].some((p) =>
        fileExists(p)
      );
      return [name, found ? "present" : "missing"];
    })
  );
}

function buildDiagnostics(facts) {
  const lines = [
    `ScottySpeaks ${facts.appVersion} (Electron ${facts.electronVersion})`,
    `macOS ${facts.macOSVersion} · ${facts.arch} · ${facts.memoryGB} GB RAM · ${facts.freeDiskGB ?? "?"} GB free`,
    `Installed in Applications: ${facts.inApplications ? "yes" : "no"}`,
    `Advanced: ${facts.advanced ? "on" : "off"} · Onboarding: ${facts.onboardingStep}${facts.onboarded ? " (done)" : ""}`,
    "",
    "Permissions:",
    ...Object.entries(facts.permissions || {}).map(([k, v]) => `  ${k}: ${v}`),
    "",
    `Speech model: ${facts.speech?.state || "unknown"}${facts.speech?.error ? ` (${facts.speech.error})` : ""}`,
    `Dictation key: ${facts.hotkey || "unknown"}`,
    `Updates: ${facts.updates}`,
    "",
    "Helpers:",
    ...Object.entries(facts.helpers || {}).map(([k, v]) => `  ${k}: ${v}`),
  ];
  return lines.join("\n");
}

module.exports = { buildDiagnostics, helperStatus, HELPERS };
