// The part of a call that travels between Macs, and how two copies are merged.
//
// A document is rebuilt field by field from known keys, on the way out and on
// the way in, so local-only data (export paths, errors, caches) can't leak and
// a peer can't plant unexpected fields.
const crypto = require("crypto");
const { speakerLabels } = require("../../utils/meetingSpeakers.mjs");

const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
// Units merge independently: edits to different units never conflict.
const UNITS = ["title", "notes", "speech"];
const MAX_TEXT = 2_000_000;
const MAX_VERSIONS = 200;

const hash = (value) =>
  crypto
    .createHash("sha256")
    .update(typeof value === "string" ? value : JSON.stringify(value))
    .digest("hex");

function text(value, max, name) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || value.length > max) throw new Error(`Invalid ${name}`);
  return value;
}
function seconds(value) {
  return Number.isFinite(value) && value >= 0 ? value : 0;
}
function list(value, max, name) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > max) throw new Error(`Invalid ${name}`);
  return value;
}

function cleanSpeech(value) {
  const speech = value || {};
  const speakers = {};
  const entries = Object.entries(speech.speakers || {});
  if (entries.length > 300) throw new Error("Invalid speakers");
  for (const [key, name] of entries)
    if (key.length <= 200 && key !== "__proto__") speakers[key] = text(name, 200, "speaker name");
  return {
    transcript: text(speech.transcript, MAX_TEXT, "transcript"),
    transcriptEdited: speech.transcriptEdited === true,
    segments: list(speech.segments, 100_000, "segments").map((segment) => ({
      start: seconds(segment?.start),
      end: seconds(segment?.end),
      text: text(segment?.text, MAX_TEXT, "segment"),
      speaker: text(segment?.speaker, 200, "speaker"),
    })),
    words: list(speech.words, 1_000_000, "words").map((word) => ({
      word: text(word?.word, 1000, "word"),
      start: seconds(word?.start),
      end: seconds(word?.end),
      speaker: text(word?.speaker, 200, "speaker"),
    })),
    speakers,
    provider: text(speech.provider, 100, "provider"),
    localEngine: text(speech.localEngine, 100, "engine"),
  };
}

function cleanVersions(value) {
  return list(value, MAX_VERSIONS, "versions").map((entry) => {
    if (!["title", "notes", "transcript"].includes(entry?.kind)) throw new Error("Invalid version");
    const body = text(entry.text, MAX_TEXT, "version");
    return {
      // Derived, so the same losing edit is never kept twice.
      id: hash(`${entry.kind}\0${body}`).slice(0, 32),
      kind: entry.kind,
      text: body,
      from: text(entry.from, 100, "device name"),
      at: text(entry.at, 40, "date"),
    };
  });
}

function cleanDocument(value) {
  if (!value || typeof value !== "object" || !ID.test(value.id)) throw new Error("Invalid call");
  if (typeof value.createdAt !== "string" || Number.isNaN(Date.parse(value.createdAt)))
    throw new Error("Invalid call date");
  return {
    id: value.id,
    createdAt: new Date(value.createdAt).toISOString(),
    recordedOn: text(value.recordedOn, 100, "device name"),
    recordedDuration: seconds(value.recordedDuration),
    // Some of it was recorded on a work Mac (sharingRule.js).
    ...(value.fromWork === true ? { fromWork: true } : {}),
    title: text(value.title, 1000, "title"),
    notes: text(value.notes, MAX_TEXT, "notes"),
    speech: cleanSpeech(value.speech),
    versions: cleanVersions(value.versions),
  };
}

function toDocument(item, deviceName) {
  return cleanDocument({
    id: item.id,
    createdAt: item.createdAt,
    recordedOn: item.recordedOn || deviceName,
    recordedDuration: item.recordedDuration,
    fromWork: item.fromWork,
    title: item.title,
    notes: item.notes,
    speech: item,
    versions: item.otherVersions,
  });
}

// What "changed since the last sync" is measured against.
function fingerprint(document) {
  return {
    ...Object.fromEntries(UNITS.map((unit) => [unit, hash(document[unit])])),
    versions: document.versions.map((entry) => entry.id).sort(),
  };
}

// A fingerprint from another device. Anything odd counts as "not agreed", which
// at worst keeps a second version.
function cleanPrint(value) {
  const print = (entry) => (typeof entry === "string" ? entry.slice(0, 64) : "");
  return {
    ...Object.fromEntries(UNITS.map((unit) => [unit, print(value?.[unit])])),
    versions: (Array.isArray(value?.versions) ? value.versions : [])
      .slice(0, MAX_VERSIONS)
      .map(print),
  };
}
// The common ancestor when a device sends a second change based on the same
// text as its first, and the first is still what stands here.
function laterBase(base, last, local) {
  if (!last) return base;
  const here = fingerprint(local);
  return {
    ...Object.fromEntries(
      UNITS.map((unit) => [unit, last[unit] === here[unit] ? last[unit] : base[unit]])
    ),
    versions: [...new Set([...base.versions, ...last.versions])],
  };
}

const hasSpeech = (speech) => !!speech.transcript.trim() || speech.segments.length > 0;
const isEmpty = (unit, value) => (unit === "speech" ? !hasSpeech(value) : !value.trim());

function isBlank(document) {
  return UNITS.every((unit) => isEmpty(unit, document[unit])) && !document.versions.length;
}

const stamp = (value) => {
  const s = Math.max(0, Math.floor(value));
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
};
function transcriptText(speech) {
  if (speech.transcriptEdited || !speech.segments.length) return speech.transcript;
  const labels = speakerLabels(speech);
  return speech.segments
    .map((s) => `[${stamp(s.start)}] ${labels.get(s.speaker)}: ${s.text}`)
    .join("\n\n");
}

// Same words, with speakers named on both sides and no name disagreeing.
function mergeSpeakerNames(local, remote) {
  const { speakers: mine, ...localRest } = local;
  const { speakers: theirs, ...remoteRest } = remote;
  if (hash(localRest) !== hash(remoteRest)) return null;
  const speakers = { ...theirs };
  for (const [key, name] of Object.entries(mine)) {
    if (name && speakers[key] && speakers[key] !== name) return null;
    speakers[key] = speakers[key] || name;
  }
  return { ...remote, speakers };
}

// Three-way merge. `base` is the fingerprint both sides last agreed on, or
// undefined. Where both sides changed one unit, the remote text wins the spot
// and the local text is kept as another version, so nothing is lost.
function mergeDocuments(local, remote, base, { from = "", at = new Date().toISOString() } = {}) {
  const merged = {
    ...remote,
    recordedOn: local.recordedOn || remote.recordedOn,
    ...(local.fromWork ? { fromWork: true } : {}),
  };
  const before = new Set(base?.versions || []);
  const mine = new Set(local.versions.map((entry) => entry.id));
  const theirs = new Set(remote.versions.map((entry) => entry.id));
  const versions = [
    ...remote.versions.filter((entry) => mine.has(entry.id) || !before.has(entry.id)),
    ...local.versions.filter((entry) => !theirs.has(entry.id) && !before.has(entry.id)),
  ];
  let conflicts = 0;
  for (const unit of UNITS) {
    const l = hash(local[unit]);
    const r = hash(remote[unit]);
    if (l === r || base?.[unit] === l) continue;
    if (base?.[unit] === r || isEmpty(unit, remote[unit])) {
      merged[unit] = local[unit];
      continue;
    }
    if (isEmpty(unit, local[unit])) continue;
    if (unit === "speech") {
      const named = mergeSpeakerNames(local.speech, remote.speech);
      if (named) {
        merged.speech = named;
        continue;
      }
    }
    conflicts++;
    versions.push({
      kind: unit === "speech" ? "transcript" : unit,
      text: unit === "speech" ? transcriptText(local.speech) : local[unit],
      from,
      at,
    });
  }
  const seen = new Set();
  const current = { ...merged, transcript: transcriptText(merged.speech) };
  merged.versions = cleanVersions(versions).filter(
    (entry) => entry.text !== current[entry.kind] && !seen.has(entry.id) && seen.add(entry.id)
  );
  return { document: merged, conflicts };
}

// Fields to write into a call's session.json for a merged document.
function toItemPatch(document) {
  return {
    title: document.title,
    notes: document.notes,
    transcript: document.speech.transcript,
    transcriptEdited: document.speech.transcriptEdited,
    segments: document.speech.segments,
    words: document.speech.words,
    speakers: document.speech.speakers,
    provider: document.speech.provider,
    localEngine: document.speech.localEngine,
    otherVersions: document.versions,
    recordedOn: document.recordedOn,
    ...(document.fromWork ? { fromWork: true } : {}),
  };
}

module.exports = {
  ID,
  UNITS,
  hash,
  cleanDocument,
  cleanPrint,
  laterBase,
  toDocument,
  fingerprint,
  isBlank,
  hasSpeech,
  transcriptText,
  mergeDocuments,
  toItemPatch,
};
