// Copied to ignored src/temp/workspace-preview by preview-workspace.mjs.
// Only sample data lives here. Every host operation below stays in memory.
import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider, useTranslation } from "react-i18next";
import i18n, { i18nReady } from "../../i18n";
import HomeView from "../../components/HomeView";
import MeetingsView from "../../components/meetings/MeetingsView";
import ControlPanelSidebar from "../../components/ControlPanelSidebar";
import { SpeechProvider } from "../../hooks/useSpeech";
import { ToastProvider, useToast } from "../../components/ui/Toast";
import "../../index.css";

const clone = (value) => structuredClone(value);
const ok = async (value) => ({ success: true, data: clone(value) });
const now = Date.now();
const listeners = new Set();
const publishHistory = () => listeners.forEach((listener) => listener(history.slice(0, 50)));
const sampleTexts = [
  "Let’s keep the next version focused on reliable recording, clear notes, and finding what I said.",
  "Follow up with the project team on Friday. Ask for the revised drawings and a firm delivery date.",
  "The best version of this is simple: press a key, say it once, and keep moving.",
  "Add a reminder to review the call notes before tomorrow’s planning session.",
  "I want the action items to stay close to the conversation that created them.",
  "We agreed to keep the first prototype small and try it for a week.",
];
let history = Array.from({ length: 72 }, (_, index) => ({
  id: 1000 - index,
  timestamp: new Date(now - index * 3_600_000).toISOString(),
  text:
    index === 64
      ? "Archived lighthouse planning note: confirm the material samples."
      : sampleTexts[index % sampleTexts.length],
  raw_text: index === 63 ? "raw-only compass reference" : sampleTexts[index % sampleTexts.length],
}));
const sampleSegments = [
  {
    start: 0,
    end: 8,
    speaker: "microphone",
    text: "Let’s leave this call with a clear plan for the prototype.",
  },
  {
    start: 12,
    end: 24,
    speaker: "system",
    text: "The recording flow looks good. I’ll send the revised scope on Friday.",
  },
  {
    start: 28,
    end: 42,
    speaker: "microphone",
    text: "I’ll test the first version this week and write down anything that slows me down.",
  },
  {
    start: 48,
    end: 61,
    speaker: "system",
    text: "Great. Let’s review the feedback together next Tuesday.",
  },
];
const makeCall = (id, title, days, notes, recorded = false) => ({
  id,
  title,
  notes,
  transcript: recorded ? sampleSegments.map((segment) => segment.text).join("\n\n") : "",
  transcriptEdited: false,
  segments: recorded ? clone(sampleSegments) : [],
  speakers: { microphone: "Me", system: "Alex" },
  revision: 1,
  createdAt: new Date(now - days * 86_400_000).toISOString(),
  updatedAt: new Date(now - days * 86_400_000).toISOString(),
  status: recorded ? "ready" : "draft",
  provider: "local",
  audio: recorded
    ? [
        { file: "sample.wav", source: "microphone", offset: 0 },
        { file: "sample-system.wav", source: "system", offset: 0 },
      ]
    : [],
  recordedDuration: recorded ? 72 : 0,
});
let calls = [
  makeCall(
    "preview-planning",
    "Prototype planning",
    0,
    "## Decisions\nKeep the first version focused on recording and useful notes.\n\n## Next steps\n- [ ] Alex: send the revised scope on Friday\n- [ ] Me: test the prototype this week\n- [ ] Review feedback next Tuesday",
    true
  ),
  makeCall(
    "preview-project",
    "Project check-in",
    1,
    "## Before the call\n- Confirm the delivery date\n- Review material samples\n- Clarify who owns the next update"
  ),
  makeCall(
    "preview-ideas",
    "A few ideas to try",
    3,
    "Capture the thought while it’s fresh. Clean it up later.\n\n- Faster access to old dictations\n- One place for the audio and the notes"
  ),
];
let folders = [{ id: "preview-folder", name: "Sample project", path: "/Preview/Sample project" }];
let capture = { id: null };
let config = {
  provider: "local",
  localEngine: "nvidia",
  localModel: "parakeet-tdt-0.6b-v3",
  hasKey: false,
  captureAvailable: true,
};
let retention = { retentionDays: 7 };
// A call from "Calls by device", made when it is first opened.
const openSample = (id) => {
  const { devices = [], links = [] } = sync.hub || {};
  const from = devices.find((device) => device.kind === "mac" && id.startsWith(`${device.id}-`));
  const sample = from && samplesFrom(from.id).find((call) => call.id === id);
  if (!sample) return null;
  const mine = from.id === "hub";
  const item = Object.assign(makeCall(id, sample.title, 0, "", true), {
    createdAt: sample.createdAt,
    ...(mine ? {} : { received: true, recordedOn: from.name }),
    ...(sample.keep ? { sharing: "keep" } : {}),
  });
  calls.push(item);
  sync.calls[id] = mine ? (sample.keep ? "keep" : "synced") : "received";
  if (mine)
    sync.goesTo[id] = links.filter((link) => link.from === "hub").map((link) => link.to);
  return item;
};
const findCall = (id) => {
  const item = calls.find((call) => call.id === id) || openSample(id);
  if (!item) throw new Error("Sample call no longer exists.");
  return item;
};
const updateCall = (id, patch) => {
  const item = findCall(id);
  Object.assign(item, patch, { revision: item.revision + 1, updatedAt: new Date().toISOString() });
  return item;
};
const createCall = () => {
  const item = makeCall(`preview-${Date.now()}`, i18n.t("meetings.new"), 0, "");
  calls.unshift(item);
  return item;
};
const silentAudio = () => {
  const samples = 8000 * 72;
  const bytes = new ArrayBuffer(44 + samples * 2);
  const view = new DataView(bytes);
  const text = (offset, value) =>
    [...value].forEach((character, index) =>
      view.setUint8(offset + index, character.charCodeAt(0))
    );
  text(0, "RIFF");
  view.setUint32(4, 36 + samples * 2, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 8000, true);
  view.setUint32(28, 16000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples * 2, true);
  return {
    url: URL.createObjectURL(new Blob([bytes], { type: "audio/wav" })),
    durationSeconds: 72,
  };
};
const sampleCaptures = history.slice(0, 3).map((item) => ({
  id: `capture-${item.id}`,
  historyId: item.id,
  createdAt: item.timestamp,
  durationSeconds: 12,
  mimeType: "audio/wav",
  settings: { provider: "parakeet", model: "parakeet-tdt-0.6b-v3", language: "en" },
  status: "ready",
  rawText: item.raw_text,
  finalText: item.text,
  attempts: [],
  audioAvailable: true,
  audioUnavailableReason: null,
}));
const copyText = async (text) => {
  if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
  else {
    const input = document.createElement("textarea");
    input.value = text;
    document.body.append(input);
    input.select();
    const copied = document.execCommand("copy");
    input.remove();
    if (!copied) throw new Error("Copy was unavailable.");
  }
  return { success: true };
};
const agentState = {
  ready: false,
  lastConnectedAt: null,
  shared: false,
  drafts: [],
  configuration: { json: "{}", codex: "", claude: "" },
};
// ?sync=off (default), hub or work shows the call sync screens in that state.
// &theme=dark or light; otherwise as the device is set.
const previewQuery = new URLSearchParams(location.search);
const previewDark = previewQuery.get("theme")
  ? previewQuery.get("theme") === "dark"
  : matchMedia("(prefers-color-scheme: dark)").matches;
document.documentElement.classList.toggle("dark", previewDark);
const syncListeners = new Set();
const sync = {
  mode: "off",
  on: false,
  workMac: null,
  deviceName: "Sample Mac",
  calls: {},
  goesTo: {},
  devices: [],
  hub: null,
  member: null,
};
const sampleHub = () => ({
  mode: "hub",
  on: true,
  workMac: false,
  devices: [
    { id: "a", kind: "mac", name: "Sample MacBook" },
    { id: "c", kind: "mac", name: "Work laptop" },
    { id: "b", kind: "phone", name: "iPhone" },
  ],
  hub: {
    state: "listening",
    address: "100.64.0.1",
    port: 47832,
    code: null,
    links: [
      { from: "hub", to: "a" },
      { from: "hub", to: "b" },
      { from: "a", to: "hub" },
      { from: "a", to: "b" },
    ].map((link) => ({ earlier: false, sample: true, ...link })),
    heldBytes: 212e6,
    devices: [
      { id: "hub", kind: "mac", name: "Studio", lastSeenAt: null, waiting: 0, work: false },
      {
        id: "a",
        kind: "mac",
        name: "Sample MacBook",
        lastSeenAt: new Date(now - 26e6).toISOString(),
        waiting: 3,
        work: false,
      },
      {
        id: "c",
        kind: "mac",
        name: "Work laptop",
        lastSeenAt: new Date(now).toISOString(),
        waiting: 0,
        work: true,
      },
      {
        id: "b",
        kind: "phone",
        name: "iPhone",
        lastSeenAt: new Date(now - 9e7).toISOString(),
        waiting: 0,
        work: false,
      },
      ...[
        { id: "d", kind: "mac", name: "Kitchen Mac mini" },
        { id: "e", kind: "phone", name: "An older phone with a long name" },
        // Paired before it could say whether it is a work Mac.
        { id: "f", kind: "mac", name: "Family iMac", work: null },
      ].map((device) => ({
        work: false,
        lastSeenAt: new Date(now).toISOString(),
        waiting: 0,
        ...device,
      })),
    ].slice(0, Number(previewQuery.get("devices")) || 4),
  },
});
// Which sample calls are where. Like the real hub, it names a call only when
// the call is in its own library. &calls=200 gives every Mac that many, and
// &devices=2 to 7 that many devices.
const sampleTitles = [
  "Quote from the tile shop",
  "Podcast planning with Robin",
  "Birthday surprise for Sam",
  "Site walk with the builder",
  "School fundraiser",
  "Flight change with the airline",
  "Garden plans, and what to do about the fence before the spring",
];
const samplesFrom = (id) =>
  Array.from({ length: Number(previewQuery.get("calls") ?? 7) }, (_, index) => ({
    id: `${id}-${index}`,
    from: id,
    title: sampleTitles[(index + { hub: 0, a: 3, c: 5, d: 1, f: 2 }[id]) % sampleTitles.length],
    createdAt: new Date(now - (index * 26 + id.charCodeAt(0) % 9) * 36e5).toISOString(),
    keep: id === "hub" && index === 2,
    late: id === "hub" && index === 0,
  })).map((call) => {
    // What was chosen in the opened call.
    const opened = calls.find((item) => item.id === call.id);
    return opened ? { ...call, keep: opened.sharing === "keep", sendTo: opened.sendTo } : call;
  });
const sampleWhere = () => {
  if (!sync.hub || !sync.on) return null;
  const { devices, links } = sync.hub;
  const result = { calls: {}, devices: {} };
  const initial = sampleHub().hub.links;
  const has = (list, from, to) => list.find((link) => link.from === from && link.to === to);
  const had = (call, to) => !call.keep && !!has(initial, call.from, to);
  for (const device of devices)
    result.devices[device.id] = devices
      .filter((from) => from.kind === "mac")
      .map((from) => {
        const group = { from: from.id, calls: [], unlisted: 0, unlistedWaiting: 0 };
        for (const call of samplesFrom(from.id)) {
          let mark = call.keep ? "keep" : null;
          if (from !== device) {
            const link = call.sendTo
              ? call.sendTo.includes(device.id) && { earlier: true }
              : has(links, from.id, device.id);
            const sent = !call.keep && link && (link.earlier || link.sample);
            const copy = had(call, device.id) && !(call.late && device.id === "a");
            if (!sent && (!copy || device.kind === "phone")) continue;
            mark = !sent ? "old" : copy || device.kind === "phone" ? null : "waiting";
          }
          if (from.id === "hub" || had(call, "hub")) {
            result.calls[call.id] = { title: call.title, createdAt: call.createdAt };
            // One edit still on its way, and one call sent by its own choice.
            if (call.id === "hub-1" && device.id === "a" && !mark) mark = "changes";
            const chosen = !!call.sendTo || (call.id === "a-2" && device.id === "b");
            group.calls.push({ id: call.id, mark, chosen });
          } else if (mark === "waiting") group.unlistedWaiting++;
          else group.unlisted++;
        }
        return group;
      })
      .filter((group) => group.calls.length + group.unlisted + group.unlistedWaiting);
  return result;
};
const sampleMember = (workMac) => ({
  mode: "member",
  on: true,
  workMac,
  devices: [
    { id: "hub", kind: "mac", name: "Studio" },
    { id: "a", kind: "mac", name: "Sample MacBook" },
    { id: "b", kind: "phone", name: "iPhone" },
  ],
  member: {
    hubAddress: "100.64.0.1",
    hubName: "Studio",
    sendsTo: ["Studio", "iPhone"],
    receivesFrom: [],
    health: "ok",
    busy: false,
    progress: null,
    lastSyncAt: new Date(now).toISOString(),
    problems: 0,
    diskFull: false,
  },
});
const syncChanged = (patch) => {
  Object.assign(sync, patch);
  syncListeners.forEach((listener) => listener());
  return ok(sync);
};
const syncScenario = previewQuery.get("sync");
if (syncScenario === "hub") {
  Object.assign(sync, sampleHub(), {
    calls: {
      "preview-planning": "synced",
      "preview-project": "waiting",
      "preview-ideas": "nowhere",
    },
    goesTo: { "preview-project": ["a", "b"] },
  });
  Object.assign(calls[0], {
    received: true,
    recordedOn: "Sample MacBook",
    otherVersions: [
      {
        id: "v1",
        kind: "notes",
        text: "## Decisions\nKeep the first version small.\n\n- [ ] Alex: send the revised scope on Monday",
        from: "Sample MacBook",
        at: new Date(now - 36e5).toISOString(),
      },
    ],
  });
} else if (syncScenario === "work") {
  Object.assign(sync, sampleMember(true), {
    calls: {
      "preview-planning": "waiting",
      "preview-project": "keep",
      "preview-ideas": "older",
    },
    goesTo: { "preview-planning": ["hub", "b"] },
  });
}
const sampleCallSync = {
  status: () => ok(sync),
  whereCalls: () => ok(sampleWhere()),
  becomeHub: () => syncChanged(sampleHub()),
  join: ({ workMac }) => syncChanged(sampleMember(workMac)),
  setOn: ({ on }) => syncChanged({ on }),
  leave: () => syncChanged({ mode: "off", on: false, hub: null, member: null, calls: {} }),
  setWorkMac: (patch) => syncChanged(patch),
  createCode: ({ kind }) =>
    syncChanged({
      hub: { ...sync.hub, code: { kind, code: "ABCD2345", expiresAt: Date.now() + 6e5 } },
    }),
  cancelCode: () => syncChanged({ hub: { ...sync.hub, code: null } }),
  removeDevice: ({ id }) =>
    syncChanged({
      hub: { ...sync.hub, devices: sync.hub.devices.filter((device) => device.id !== id) },
    }),
  setLink: ({ from, to, on, earlier = false }) => {
    const others = sync.hub.links.filter((link) => link.from !== from || link.to !== to);
    const links = on ? [...others, { from, to, earlier }] : others;
    return syncChanged({ hub: { ...sync.hub, links } });
  },
  setDestinations: ({ id, to }) => {
    const linked = sync.hub?.links.filter((link) => link.from === "hub").map((link) => link.to);
    const goesTo = { ...sync.goesTo, [id]: to || linked || ["b"] };
    const state = goesTo[id].length ? "waiting" : "nowhere";
    syncChanged({ goesTo, calls: { ...sync.calls, [id]: state } });
    return ok(updateCall(id, { sendTo: to }));
  },
  syncNow: () => ok(sync),
  setSharing: ({ id, sharing }) => {
    const mine = sync.goesTo[id]?.length ? "waiting" : "nowhere";
    const state = sharing === "mine" ? mine : sharing;
    syncChanged({ calls: { ...sync.calls, [id]: state } });
    return ok(updateCall(id, { sharing }));
  },
  resolveVersion: ({ id, versionId, use }) => {
    const item = findCall(id);
    const version = item.otherVersions.find((value) => value.id === versionId);
    return ok(
      updateCall(id, {
        ...(use ? { [version.kind]: version.text } : {}),
        otherVersions: item.otherVersions.filter((value) => value !== version),
      })
    );
  },
  onChanged: (listener) => {
    syncListeners.add(listener);
    return () => syncListeners.delete(listener);
  },
};
window.electronAPI = {
  callSync: sampleCallSync,
  getUsageStats: async () => ({
    totalDays: 14,
    totalWords: 8632,
    totalDictations: history.length,
    averageWpm: 142,
  }),
  queryTranscriptions: async ({ query = "", limit = 50, cursor } = {}) => {
    const value = query.trim().toLocaleLowerCase();
    const matches = history.filter(
      (item) =>
        (!value ||
          item.text.toLocaleLowerCase().includes(value) ||
          item.raw_text.toLocaleLowerCase().includes(value)) &&
        (!cursor ||
          item.timestamp < cursor.timestamp ||
          (item.timestamp === cursor.timestamp && item.id < cursor.id))
    );
    const items = matches.slice(0, limit),
      last = items.at(-1),
      hasMore = matches.length > limit;
    return clone({
      items,
      hasMore,
      nextCursor: hasMore && last ? { id: last.id, timestamp: last.timestamp } : null,
    });
  },
  getTranscriptions: async (limit = 50) => clone(history.slice(0, limit)),
  updateTranscription: async (id, text) => {
    history = history.map((item) => (item.id === id ? { ...item, text } : item));
    publishHistory();
    return { success: true, transcription: clone(history.find((item) => item.id === id)) };
  },
  addStyleExample: async () => ({ success: true }),
  writeClipboard: copyText,
  getLogLevel: async () => "error",
  log: async () => {},
  openExternal: async () => ({ success: false }),
  listWhisperModels: async () => ({ success: true, models: [{ model: "tiny", downloaded: true }] }),
  listParakeetModels: async () => ({
    success: true,
    models: [{ model: "parakeet-tdt-0.6b-v3", downloaded: true }],
  }),
  speech: {
    status: async () => ({
      available: false,
      recording: false,
      speaking: false,
      starting: false,
      settings: { rate: 200 },
    }),
    onChange: () => () => {},
  },
  meetings: {
    list: ({ query = "" } = {}) => {
      const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
      return ok(
        calls
          .filter((item) => {
            const text = `${item.title}\n${item.notes}\n${item.transcript}`.toLocaleLowerCase();
            return terms.every((term) => text.includes(term));
          })
          .map((item) => ({
            ...item,
            preview: (item.notes || item.transcript).replace(/\s+/g, " ").slice(0, 160),
          }))
      );
    },
    get: ({ id }) => ok(findCall(id)),
    create: () => ok(createCall()),
    save: async ({ id, revision, patch }) =>
      revision !== findCall(id).revision
        ? { success: false, error: "Sample revision conflict" }
        : ok(updateCall(id, patch)),
    delete: ({ id }) => {
      calls = calls.filter((item) => item.id !== id);
      return ok(null);
    },
    folders: () => ok(folders),
    pinFolder: () => {
      const pin = {
        id: `folder-${folders.length}`,
        name: "Sample notes",
        path: "/Preview/Sample notes",
      };
      folders.push(pin);
      return ok(pin);
    },
    unpinFolder: ({ id }) => {
      folders = folders.filter((folder) => folder.id !== id);
      return ok(null);
    },
    file: ({ id, folderId }) => {
      const destination = `${folders.find((folder) => folder.id === folderId)?.path}/sample.md`;
      return ok({ path: destination, meeting: updateCall(id, { exportPath: destination }) });
    },
    reveal: () => ok(null),
    getConfig: () => ok(config),
    setConfig: (patch) => {
      const { apiKey, ...preferences } = patch;
      config = { ...config, ...preferences, ...(apiKey === undefined ? {} : { hasKey: !!apiKey }) };
      return ok(config);
    },
    captureStatus: () => ok(capture),
    startCapture: ({ id }) => {
      capture = { id, startedAt: Date.now() };
      updateCall(id, { status: "recording" });
      return ok(capture);
    },
    stopCapture: ({ id }) => {
      capture = { id: null };
      return ok(
        updateCall(id, {
          status: "ready",
          audio: [{ file: "simulated.wav", source: "microphone", offset: 0 }],
          recordedDuration: 72,
          segments: clone(sampleSegments),
          transcript: sampleSegments.map((item) => item.text).join("\n\n"),
        })
      );
    },
    transcribe: ({ id }) =>
      ok(
        updateCall(id, {
          status: "ready",
          segments: clone(sampleSegments),
          transcript: sampleSegments.map((item) => item.text).join("\n\n"),
        })
      ),
    cancelTranscription: () => ok(null),
    importTranscript: () => {
      const item = createCall();
      return ok(
        updateCall(item.id, {
          title: "Imported sample transcript",
          transcript: sampleSegments.map((segment) => segment.text).join("\n\n"),
        })
      );
    },
    importAudio: () => {
      const item = createCall();
      return ok(
        updateCall(item.id, {
          title: "Imported sample recording",
          audio: [{ file: "sample.wav", source: "audio", offset: 0 }],
        })
      );
    },
    playback: () => ok(silentAudio()),
    releasePlayback: ({ url }) => {
      URL.revokeObjectURL(url);
      return ok(null);
    },
    exportAudio: () => ok(null),
  },
  captures: {
    list: () => ok(sampleCaptures),
    getConfig: () => ok(retention),
    setConfig: (value) => {
      retention = value;
      return ok(retention);
    },
    playback: () => ok(silentAudio()),
    releasePlayback: ({ url }) => {
      URL.revokeObjectURL(url);
      return ok(null);
    },
    listFixtures: () => ok([]),
    cancelRetry: () => ok(null),
    retryStatus: () => ok({ stage: "idle" }),
    retry: ({ id }) => {
      const item = sampleCaptures.find((value) => value.id === id);
      const attempt = {
        id: `attempt-${Date.now()}`,
        createdAt: new Date().toISOString(),
        settings: item.settings,
        rawText: item.rawText,
        finalText: item.finalText,
      };
      item.attempts.push(attempt);
      return ok(attempt);
    },
    acceptAttempt: ({ id, attemptId }) => {
      const item = sampleCaptures.find((value) => value.id === id);
      item.acceptedAttemptId = attemptId;
      item.acceptedText = item.attempts.find((attempt) => attempt.id === attemptId)?.finalText;
      return ok(item);
    },
    saveFixture: () => ok({ id: "sample-fixture", path: "/Preview/example.json" }),
    deleteFixture: () => ok(null),
  },
  callAgent: {
    state: () => ok(agentState),
    grant: () => {
      agentState.shared = true;
      return ok(agentState);
    },
    revoke: () => {
      agentState.shared = false;
      return ok(agentState);
    },
    handoff: ({ callId }) => {
      const item = findCall(callId);
      return ok(`# ${item.title}\n\n${item.notes}\n\n${item.transcript}`);
    },
  },
};

function Preview() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const viewFromHash = () => location.hash.slice(1) || "meetings";
  const [view, setView] = useState(viewFromHash);
  const [recent, setRecent] = useState(() => history.slice(0, 50));
  useEffect(() => {
    const navigate = () => setView(viewFromHash());
    window.addEventListener("hashchange", navigate);
    listeners.add(setRecent);
    return () => {
      window.removeEventListener("hashchange", navigate);
      listeners.delete(setRecent);
    };
  }, []);
  const copy = async (text) => {
    try {
      await copyText(text);
      toast({ title: t("controlPanel.history.copiedTitle"), variant: "success" });
    } catch {
      toast({ title: t("controlPanel.history.couldNotCopyTitle"), variant: "destructive" });
    }
  };
  return (
    // Tailwind skips this ignored folder, so a class only used here has no effect.
    <div
      className="flex min-h-0 flex-col bg-background text-foreground"
      style={{ height: "100dvh" }}
    >
      <div
        className="shrink-0 border-b border-amber-500/20 bg-amber-500/10 px-4 py-2 text-center text-xs text-foreground"
        role="status"
      >
        {t("workspacePreview.banner")}
      </div>
      <div className="flex min-h-0 flex-1">
        <ControlPanelSidebar
          activeView={view}
          onViewChange={(next) => {
            location.hash = next;
          }}
          onOpenSettings={() => {
            location.hash = "settings";
          }}
        />
        <main className="min-h-0 min-w-0 flex-1 overflow-auto">
          {view === "meetings" ? (
            <MeetingsView />
          ) : view === "home" ? (
            <HomeView
              history={recent}
              isLoading={false}
              hotkey="GLOBE"
              copyToClipboard={copy}
              deleteTranscription={(id) => {
                history = history.filter((item) => item.id !== id);
                publishHistory();
              }}
            />
          ) : (
            <p className="p-8 text-sm text-muted-foreground">{t("workspacePreview.desktopOnly")}</p>
          )}
        </main>
      </div>
    </div>
  );
}

void i18nReady.then(() => {
  createRoot(document.getElementById("root")).render(
    <I18nextProvider i18n={i18n}>
      <ToastProvider>
        <SpeechProvider>
          <Preview />
        </SpeechProvider>
      </ToastProvider>
    </I18nextProvider>
  );
});
