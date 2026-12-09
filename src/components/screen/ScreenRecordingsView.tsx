import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Circle,
  Square,
  Loader2,
  FolderOpen,
  Play,
  Trash2,
  RefreshCw,
  ShieldAlert,
  MonitorPlay,
  Presentation,
  Folder,
  Video,
} from "lucide-react";
import RecordingAlertBanner from "../RecordingAlertBanner";
import { startGatedPolling } from "../../utils/pollingGate.mjs";
import type { CaptureStatus, MeetingResult } from "../../types/meeting";
import { Button } from "../ui/button";
import { Toggle } from "../ui/toggle";
import type {
  ScreenRecordingResult,
  ScreenRecordingStatus,
  ScreenRecordingConfig,
  ScreenRecordingFile,
  ScreenDisplay,
  ScreenWindow,
  ScreenQuality,
  ScreenRecordingEstimate,
  CameraBubbleState,
  CameraBubbleSize,
  CameraBubbleShape,
} from "../../types/screenRecording";

type QualityChoice = "long" | "demo30" | "demo60";
const QUALITY: Record<QualityChoice, ScreenQuality> = {
  long: { preset: "long" },
  demo30: { preset: "demo", fps: 30 },
  demo60: { preset: "demo", fps: 60 },
};
const SIZES: CameraBubbleSize[] = ["small", "medium", "large"];
const SHAPES: CameraBubbleShape[] = ["circle", "rounded"];

// A small segmented control for the bubble's size and shape.
function Segmented<T extends string>({
  value,
  options,
  label,
  disabled,
  onChange,
}: {
  value: T;
  options: { value: T; label: string }[];
  label: string;
  disabled?: boolean;
  onChange: (value: T) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded border border-border p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          disabled={disabled}
          onClick={() => onChange(option.value)}
          className={`rounded px-2.5 py-1 text-xs transition-colors ${
            value === option.value
              ? "bg-primary text-primary-foreground"
              : "text-muted-foreground hover:bg-muted"
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

class ScreenRecordingError extends Error {
  code: string | null;
  constructor(message: string, code: string | null) {
    super(message);
    this.code = code;
  }
}

async function unwrap<T>(promise: Promise<ScreenRecordingResult<T>>): Promise<T> {
  const result = await promise;
  if (!result.success)
    throw new ScreenRecordingError(
      "error" in result ? result.error : "Screen recording failed",
      "code" in result ? result.code : null
    );
  return result.data;
}

async function callData<T>(promise: Promise<MeetingResult<T>>): Promise<T> {
  const result = await promise;
  if (result.success === true) return result.data;
  throw new Error("error" in result ? result.error : "Call recording failed");
}

const clock = (seconds: number) => {
  const n = Math.max(0, Math.floor(seconds));
  const h = Math.floor(n / 3600);
  const mm = String(Math.floor((n % 3600) / 60)).padStart(2, "0");
  const ss = String(n % 60).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
};
const megabytes = (bytes: number) =>
  bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(2)} GB`
    : `${Math.round(bytes / 1024 ** 2)} MB`;
const PREFS_KEY = "screenRecordingPrefs";

export default function ScreenRecordingsView() {
  const { t, i18n } = useTranslation();
  const api = window.electronAPI.screenRecordings;
  const [config, setConfig] = useState<ScreenRecordingConfig | null>(null);
  const [status, setStatus] = useState<ScreenRecordingStatus>({
    recording: false,
    finalizing: false,
    last: null,
  });
  const [files, setFiles] = useState<ScreenRecordingFile[]>([]);
  const [displays, setDisplays] = useState<ScreenDisplay[]>([]);
  const [windows, setWindows] = useState<ScreenWindow[]>([]);
  const [source, setSource] = useState("display:");
  const [prefs, setPrefs] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(PREFS_KEY) || "{}");
      return {
        systemAudio: true,
        microphone: true,
        cleanCopy: true,
        ...saved,
        quality: (Object.hasOwn(QUALITY, saved.quality) ? saved.quality : "long") as QualityChoice,
      };
    } catch {
      return { systemAudio: true, microphone: true, cleanCopy: true, quality: "long" as QualityChoice };
    }
  });
  const [camera, setCamera] = useState<CameraBubbleState | null>(null);
  const [estimate, setEstimate] = useState<ScreenRecordingEstimate | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [permissionProblem, setPermissionProblem] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [call, setCall] = useState<CaptureStatus>({ id: null });

  const refreshFiles = useCallback(async () => {
    setFiles(await unwrap(api.list()));
  }, [api]);

  const refreshSources = useCallback(async () => {
    try {
      const data = await unwrap(api.sources());
      setDisplays(data.displays);
      setWindows(data.windows);
      setPermissionProblem(false);
    } catch (e) {
      if (e instanceof ScreenRecordingError && e.code === "permission") setPermissionProblem(true);
    }
  }, [api]);

  useEffect(() => {
    void unwrap(api.config()).then((value) => {
      setConfig(value);
      if (value.permission === "denied") setPermissionProblem(true);
    });
    void refreshFiles().catch(() => {});
  }, [api, refreshFiles]);

  useEffect(() => {
    let previous = false;
    const tick = async () => {
      try {
        const next = await unwrap(api.status());
        setStatus(next);
        const callStatus = await window.electronAPI.meetings?.captureStatus();
        if (callStatus?.success) setCall(callStatus.data);
        // The bubble's own controls (size, shape, hide) change it from outside this page.
        const cameraState = await api.cameraState();
        if (cameraState.success) setCamera(cameraState.data);
        setNow(Date.now());
        const busyNow = next.recording || next.finalizing;
        if (previous && !busyNow) void refreshFiles().catch(() => {});
        previous = busyNow;
      } catch {}
    };
    // Live elapsed/size stays visible while unfocused; only a hidden window pauses.
    return startGatedPolling(() => void tick(), 1000);
  }, [api, refreshFiles]);

  useEffect(() => {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {}
  }, [prefs]);

  const sourceArg = () => {
    const [type, id] = source.split(":");
    return id ? { type: type as "display" | "window", id: Number(id) } : undefined;
  };
  const cameraOn = !!camera?.enabled && !source.startsWith("window:");

  useEffect(() => {
    const [type, id] = source.split(":");
    let alive = true;
    void unwrap(
      api.estimate({
        quality: QUALITY[prefs.quality as QualityChoice],
        source: id ? { type: type as "display" | "window", id: Number(id) } : undefined,
        systemAudio: prefs.systemAudio,
        microphone: prefs.microphone,
        camera: cameraOn,
        cleanCopy: prefs.cleanCopy,
      })
    )
      .then((value) => alive && setEstimate(value))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [api, source, prefs, cameraOn]);

  const changeCamera = (value: Parameters<typeof api.setCamera>[0]) =>
    act(async () => {
      setCamera(await unwrap(api.setCamera(value)));
    });

  const startOptions = () => ({
    quality: QUALITY[prefs.quality as QualityChoice],
    camera: cameraOn,
    cleanCopy: prefs.cleanCopy,
  });

  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (e) {
      if (e instanceof ScreenRecordingError && e.code === "permission") setPermissionProblem(true);
      else
        setError(
          e instanceof ScreenRecordingError && e.code === "disk"
            ? t("screenRecordings.lowDisk")
            : e instanceof Error
              ? e.message
              : String(e)
        );
    } finally {
      setBusy(false);
    }
  };

  const start = () =>
    act(async () => {
      const next = await unwrap(
        api.start({
          source: sourceArg(),
          systemAudio: prefs.systemAudio,
          microphone: prefs.microphone,
          ...startOptions(),
        })
      );
      setPermissionProblem(false);
      setStatus(next);
    });

  // "Record demo": the whole screen with system audio and mic, plus a call
  // recording as an independent backup. Either side failing never stops the other.
  const startDemo = () =>
    act(async () => {
      const meetings = window.electronAPI.meetings;
      const [screen, backup] = await Promise.allSettled([
        unwrap(api.start({ systemAudio: true, microphone: true, ...startOptions(), camera: !!camera?.enabled })),
        (async () => {
          const created = await callData(meetings.create());
          return callData(meetings.startCapture({ id: created.id }));
        })(),
      ]);
      if (screen.status === "fulfilled") setStatus(screen.value);
      if (backup.status === "fulfilled") setCall(backup.value);
      const failures = [
        screen.status === "rejected" &&
          t("screenRecordings.demo.screenFailed", {
            error: String(screen.reason?.message || screen.reason),
          }),
        backup.status === "rejected" &&
          t("screenRecordings.demo.callFailed", {
            error: String(backup.reason?.message || backup.reason),
          }),
      ].filter(Boolean);
      if (failures.length) throw new Error(failures.join(" "));
    });

  const stop = () =>
    act(async () => {
      await unwrap(api.stop());
      await refreshFiles();
    });

  const stopCall = () =>
    act(async () => {
      if (!call.id) return;
      await callData(window.electronAPI.meetings.stopCapture({ id: call.id }));
      setCall({ id: null });
    });

  const last = status.last;
  const recording = status.recording;
  const cameraPermissionProblem =
    !!camera && (camera.error?.code === "permission" || camera.permission === "denied");
  const qualityChoice = prefs.quality as QualityChoice;
  const elapsed = recording && status.startedAt ? (now - status.startedAt) / 1000 : 0;
  const unavailable = config && !config.available;

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold tracking-tight">{t("screenRecordings.title")}</h1>
        <p className="text-sm text-muted-foreground">{t("screenRecordings.subtitle")}</p>
      </header>

      <div className="-mx-6 overflow-hidden rounded-lg md:mx-0">
        <RecordingAlertBanner source="screen" />
        <RecordingAlertBanner source="call" />
      </div>

      {permissionProblem && (
        <section
          role="alert"
          className="flex flex-col gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4"
        >
          <div className="flex items-start gap-3">
            <ShieldAlert size={18} className="mt-0.5 shrink-0 text-destructive" />
            <div className="flex flex-col gap-1">
              <p className="text-sm font-medium">{t("screenRecordings.permission.title")}</p>
              <p className="text-sm text-muted-foreground">
                {t("screenRecordings.permission.body")}
              </p>
            </div>
          </div>
          <div className="flex gap-2 pl-7">
            <Button size="sm" onClick={() => void api.openPermissionSettings()}>
              {t("screenRecordings.permission.open")}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void refreshSources()}>
              {t("screenRecordings.permission.retry")}
            </Button>
          </div>
        </section>
      )}

      {cameraPermissionProblem && (
        <section
          role="alert"
          className="flex flex-col gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4"
        >
          <div className="flex items-start gap-3">
            <ShieldAlert size={18} className="mt-0.5 shrink-0 text-destructive" />
            <div className="flex flex-col gap-1">
              <p className="text-sm font-medium">{t("screenRecordings.camera.permission.title")}</p>
              <p className="text-sm text-muted-foreground">
                {t("screenRecordings.camera.permission.body")}
              </p>
            </div>
          </div>
          <div className="flex gap-2 pl-7">
            <Button size="sm" onClick={() => void api.openCameraSettings()}>
              {t("screenRecordings.camera.permission.open")}
            </Button>
          </div>
        </section>
      )}

      <section className="flex flex-col gap-4 rounded-lg border border-border bg-card p-5 shadow-[var(--shadow-card)]">
        {recording ? (
          <div className="flex flex-wrap items-center gap-4" aria-live="polite">
            <span
              className={`size-2.5 shrink-0 animate-pulse rounded-full ${
                status.health === "verifying" ? "bg-muted-foreground" : "bg-destructive"
              }`}
            />
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="font-mono text-2xl tabular-nums">{clock(elapsed)}</span>
              <span
                className={`text-xs ${status.health === "stalled" ? "text-destructive" : "text-muted-foreground"}`}
              >
                {status.health === "verifying"
                  ? t("screenRecordings.verifying")
                  : status.health === "stalled"
                    ? t("screenRecordings.stalled")
                    : t("screenRecordings.recordingDetail", { size: megabytes(status.bytes || 0) })}
              </span>
              {status.fellBack && (
                <span className="text-xs text-amber-600">{t("screenRecordings.fellBack")}</span>
              )}
              {status.quality?.preset === "demo" && (
                <span className="text-xs text-muted-foreground">
                  {t("screenRecordings.quality.recordingDemo", { fps: status.quality.fps })}
                </span>
              )}
              {status.camera &&
                (status.camera.error ? (
                  <span className="text-xs text-amber-600">
                    {t("screenRecordings.camera.failed", { error: status.camera.error })}
                  </span>
                ) : (
                  <span className="text-xs text-muted-foreground">
                    {t("screenRecordings.camera.recording")}
                  </span>
                ))}
            </div>
            <Button
              variant="destructive"
              disabled={busy || status.stopping}
              onClick={() => void stop()}
            >
              {status.stopping ? <Loader2 className="animate-spin" /> : <Square />}
              {status.stopping ? t("screenRecordings.saving") : t("screenRecordings.stop")}
            </Button>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-end gap-4">
              <label className="flex min-w-56 flex-1 flex-col gap-1 text-xs">
                {t("screenRecordings.source")}
                <div className="flex gap-2">
                  <select
                    className="min-w-0 flex-1 rounded border border-border bg-background p-2 text-sm"
                    value={source}
                    disabled={busy}
                    onFocus={() => void refreshSources()}
                    onChange={(e) => setSource(e.target.value)}
                  >
                    <option value="display:">{t("screenRecordings.entireScreen")}</option>
                    {displays.length > 1 &&
                      displays.map((display) => (
                        <option key={display.id} value={`display:${display.id}`}>
                          {t("screenRecordings.display", {
                            index: display.index,
                            width: display.width,
                            height: display.height,
                          })}
                        </option>
                      ))}
                    {windows.length > 0 && (
                      <optgroup label={t("screenRecordings.windows")}>
                        {windows.map((window) => (
                          <option key={window.id} value={`window:${window.id}`}>
                            {window.title ? `${window.app} — ${window.title}` : window.app}
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={t("screenRecordings.refreshSources")}
                    title={t("screenRecordings.refreshSources")}
                    disabled={busy}
                    onClick={() => void refreshSources()}
                  >
                    <RefreshCw />
                  </Button>
                </div>
              </label>
            </div>
            <div className="flex flex-wrap gap-6">
              <label className="flex items-center gap-3 text-sm">
                <Toggle
                  checked={prefs.systemAudio}
                  disabled={busy}
                  ariaLabel={t("screenRecordings.systemAudio")}
                  onChange={(systemAudio) => setPrefs({ ...prefs, systemAudio })}
                />
                {t("screenRecordings.systemAudio")}
              </label>
              <label className="flex items-center gap-3 text-sm">
                <Toggle
                  checked={prefs.microphone}
                  disabled={busy}
                  ariaLabel={t("screenRecordings.microphone")}
                  onChange={(microphone) => setPrefs({ ...prefs, microphone })}
                />
                {t("screenRecordings.microphone")}
              </label>
            </div>
            <div className="flex flex-col gap-1">
              <label className="flex max-w-sm flex-col gap-1 text-xs">
                {t("screenRecordings.quality.label")}
                <select
                  className="rounded border border-border bg-background p-2 text-sm"
                  value={qualityChoice}
                  disabled={busy}
                  onChange={(e) => setPrefs({ ...prefs, quality: e.target.value as QualityChoice })}
                >
                  <option value="long">{t("screenRecordings.quality.long")}</option>
                  <option value="demo30">{t("screenRecordings.quality.demo30")}</option>
                  <option value="demo60">{t("screenRecordings.quality.demo60")}</option>
                </select>
              </label>
              {estimate && (
                <p className="text-xs text-muted-foreground" aria-live="polite">
                  {t("screenRecordings.quality.estimate", {
                    total: estimate.totalMbPerMinute,
                    width: estimate.width,
                    height: estimate.height,
                    fps: estimate.fps,
                  })}
                  {(estimate.cameraMbPerMinute > 0 || estimate.cleanMbPerMinute > 0) &&
                    ` ${t("screenRecordings.quality.estimateParts", {
                      screen: estimate.screenMbPerMinute,
                      clean: estimate.cleanMbPerMinute,
                      camera: estimate.cameraMbPerMinute,
                    })}`}
                </p>
              )}
            </div>
            {config?.cameraAvailable && camera && (
              <div className="flex flex-col gap-3 border-t border-border pt-4">
                <label className="flex items-center gap-3 text-sm">
                  <Toggle
                    checked={camera.enabled}
                    disabled={busy}
                    ariaLabel={t("screenRecordings.camera.toggle")}
                    onChange={(enabled) => void changeCamera({ enabled })}
                  />
                  <Video size={16} className="text-muted-foreground" />
                  {t("screenRecordings.camera.toggle")}
                </label>
                {camera.enabled && (
                  <div className="flex flex-col gap-3 pl-14">
                    <div className="flex flex-wrap items-end gap-4">
                      <label className="flex min-w-48 flex-col gap-1 text-xs">
                        {t("screenRecordings.camera.device")}
                        <select
                          className="rounded border border-border bg-background p-2 text-sm"
                          value={camera.deviceId}
                          disabled={busy}
                          onChange={(e) => void changeCamera({ deviceId: e.target.value })}
                        >
                          <option value="">{t("screenRecordings.camera.defaultDevice")}</option>
                          {camera.devices.map((device, index) => (
                            <option key={device.deviceId} value={device.deviceId}>
                              {device.label || t("screenRecordings.camera.unnamed", { index: index + 1 })}
                            </option>
                          ))}
                        </select>
                      </label>
                      <div className="flex flex-col gap-1 text-xs">
                        {t("screenRecordings.camera.size")}
                        <Segmented
                          label={t("screenRecordings.camera.size")}
                          value={camera.size}
                          disabled={busy}
                          options={SIZES.map((value) => ({
                            value,
                            label: t(`screenRecordings.camera.sizes.${value}`),
                          }))}
                          onChange={(size) => void changeCamera({ size })}
                        />
                      </div>
                      <div className="flex flex-col gap-1 text-xs">
                        {t("screenRecordings.camera.shape")}
                        <Segmented
                          label={t("screenRecordings.camera.shape")}
                          value={camera.shape}
                          disabled={busy}
                          options={SHAPES.map((value) => ({
                            value,
                            label: t(`screenRecordings.camera.shapes.${value}`),
                          }))}
                          onChange={(shape) => void changeCamera({ shape })}
                        />
                      </div>
                    </div>
                    <label className="flex items-center gap-3 text-sm">
                      <Toggle
                        checked={prefs.cleanCopy}
                        disabled={busy}
                        ariaLabel={t("screenRecordings.camera.cleanCopy")}
                        onChange={(cleanCopy) => setPrefs({ ...prefs, cleanCopy })}
                      />
                      {t("screenRecordings.camera.cleanCopy")}
                    </label>
                    {camera.error && camera.error.code !== "permission" && (
                      <p className="text-xs text-destructive">{camera.error.message}</p>
                    )}
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      {source.startsWith("window:")
                        ? t("screenRecordings.camera.windowNote")
                        : t("screenRecordings.camera.help")}
                    </p>
                  </div>
                )}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <Button
                disabled={busy || !!unavailable || status.finalizing}
                onClick={() => void start()}
              >
                {busy ? (
                  <Loader2 className="animate-spin" />
                ) : (
                  <Circle className="fill-current text-destructive" />
                )}
                {t("screenRecordings.start")}
              </Button>
              <Button
                variant="outline"
                disabled={busy || !!unavailable || status.finalizing || !!call.id}
                title={t("screenRecordings.demo.help")}
                onClick={() => void startDemo()}
              >
                <Presentation />
                {t("screenRecordings.demo.start")}
              </Button>
              {status.finalizing && (
                <span
                  role="status"
                  className="flex items-center gap-2 text-xs text-muted-foreground"
                >
                  <Loader2 size={14} className="animate-spin" />
                  {t("screenRecordings.finalizing")}
                </span>
              )}
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {unavailable
                ? t("screenRecordings.unavailable")
                : qualityChoice === "long"
                  ? t("screenRecordings.help")
                  : t("screenRecordings.quality.demoHelp")}
            </p>
            {source.startsWith("window:") && (
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t("screenRecordings.windowNote")}
              </p>
            )}
          </>
        )}
      </section>

      {call.id && (
        <section
          aria-label={t("screenRecordings.demo.callBackup")}
          className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card px-5 py-3 text-sm"
        >
          <span
            className={`size-2 shrink-0 rounded-full ${
              call.health === "stalled"
                ? "bg-destructive"
                : call.health === "ok"
                  ? "bg-emerald-500"
                  : "animate-pulse bg-muted-foreground"
            }`}
          />
          <span className="flex-1">
            {t("screenRecordings.demo.callBackup")} ·{" "}
            {call.health === "stalled"
              ? t("meetings.stalled")
              : call.health === "ok"
                ? t("meetings.recording")
                : t("meetings.verifying")}{" "}
            <span className="font-mono tabular-nums">
              {clock((now - (call.startedAt || now)) / 1000)}
            </span>
          </span>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy || call.stopping}
            onClick={() => void stopCall()}
          >
            <Square />
            {t("screenRecordings.demo.stopCall")}
          </Button>
        </section>
      )}

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {!recording && last?.reason === "disk" && (
        <p role="status" className="text-sm text-destructive">
          {t("screenRecordings.stoppedForDisk")}
        </p>
      )}
      {!recording && last?.error && last.reason !== "disk" && (
        <p role="status" className="text-sm text-destructive">
          {last.file ? t("screenRecordings.endedEarly", { error: last.error }) : last.error}
        </p>
      )}
      {!recording && last?.cameraError && (
        <p role="status" className="text-sm text-amber-600">
          {t("screenRecordings.camera.notSaved", { error: last.cameraError })}
        </p>
      )}
      {!recording && last?.cleanError && (
        <p role="status" className="text-sm text-amber-600">
          {t("screenRecordings.camera.cleanNotSaved", { error: last.cleanError })}
        </p>
      )}

      <section className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-medium">{t("screenRecordings.saved")}</h2>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void act(() => unwrap(api.openFolder()))}
          >
            <FolderOpen />
            {t("screenRecordings.openFolder")}
          </Button>
        </div>
        {files.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
            {t("screenRecordings.empty")}
          </p>
        ) : (
          <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
            {files.map((file) => (
              <li key={file.name} className="flex items-center gap-3 px-4 py-3">
                {file.files ? (
                  <Folder size={16} className="shrink-0 self-start text-muted-foreground" />
                ) : (
                  <MonitorPlay size={16} className="shrink-0 text-muted-foreground" />
                )}
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm">{file.name}</span>
                  <span className="text-xs text-muted-foreground">
                    {new Date(file.modifiedAt).toLocaleString(i18n.language)} ·{" "}
                    {megabytes(file.bytes)}
                    {file.name.endsWith(".mov") && ` · ${t("screenRecordings.unmixed")}`}
                  </span>
                  {file.files && (
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      {file.files.map((inner) => (
                        <button
                          key={inner.name}
                          type="button"
                          title={t("screenRecordings.play")}
                          className="flex items-center gap-1 rounded border border-border px-2 py-0.5 text-xs hover:bg-muted"
                          onClick={() =>
                            void act(() => unwrap(api.open({ name: file.name, file: inner.name })))
                          }
                        >
                          <Play size={12} />
                          {inner.name} · {megabytes(inner.bytes)}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={t("screenRecordings.play")}
                  title={t("screenRecordings.play")}
                  onClick={() => void act(() => unwrap(api.open({ name: file.name })))}
                >
                  <Play />
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={t("screenRecordings.reveal")}
                  title={t("screenRecordings.reveal")}
                  onClick={() => void act(() => unwrap(api.reveal({ name: file.name })))}
                >
                  <FolderOpen />
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={t("screenRecordings.delete")}
                  title={t("screenRecordings.delete")}
                  onClick={() =>
                    void act(async () => {
                      await unwrap(api.delete({ name: file.name }));
                      await refreshFiles();
                    })
                  }
                >
                  <Trash2 />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
