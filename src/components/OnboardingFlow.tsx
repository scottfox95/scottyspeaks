import React, { useState, useEffect, useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Card, CardContent } from "./ui/card";
import { Button } from "./ui/button";
import { Textarea } from "./ui/textarea";
import { Check, Mic, Shield, AudioLines, Lock, Footprints, Keyboard, Sparkles, Settings, AlertTriangle } from "lucide-react";
import { HotkeyInput } from "./ui/HotkeyInput";
import { useHotkeyRegistration } from "../hooks/useHotkeyRegistration";
import { usePermissions } from "../hooks/usePermissions";
import { getValidationMessage } from "../utils/hotkeyValidator";
import { formatHotkeyLabel, getDefaultHotkey } from "../utils/hotkeys";
import { getPlatform } from "../utils/platform";
import { useSettingsStore } from "../stores/settingsStore";
import { startBackgroundPolish } from "../hooks/useBackgroundPolish";
import { setAgentName as saveAgentName } from "../utils/agentName";
import type {
  MacCheck,
  OnboardingStepId,
  SpeechModelStatus,
  DictationOutcomeReport,
} from "../types/electron";

/**
 * SS3 first run: five screens, no choices, nothing pops up before a click.
 *   1. Welcome      checks the Mac and starts the 470 MB speech model
 *   2. Microphone   the macOS prompt, a live level meter, moves on when it hears you
 *   3. Accessibility adds ScottySpeaks to the list, opens the pane, polls every
 *                   500 ms; the moment the switch is on, it continues
 *   4. Try it       passes only when a dictation actually pastes
 *   5. You're set   open at login, polish downloads in the background
 * Progress is saved in the main process after every screen.
 */

const STEPS: OnboardingStepId[] = ["welcome", "microphone", "accessibility", "try", "done"];

interface OnboardingFlowProps {
  onComplete: () => void;
}

const api = () => (typeof window !== "undefined" ? window.electronAPI : undefined);

// ---------------------------------------------------------------------------
// Speech model progress, shown inside later screens (never a screen of its own)
// ---------------------------------------------------------------------------
function useSpeechModel(active: boolean) {
  const [status, setStatus] = useState<SpeechModelStatus | null>(null);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    const tick = async () => {
      const s = await api()?.speechModelStatus?.();
      if (alive && s) setStatus(s);
    };
    void tick();
    const timer = setInterval(tick, 1000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [active]);
  return status;
}

function formatEta(seconds: number | null | undefined, t: (k: string, o?: any) => string) {
  if (seconds == null) return "";
  if (seconds < 60) return t("ss3.onboarding.model.secondsLeft", { count: Math.max(1, seconds) });
  return t("ss3.onboarding.model.minutesLeft", { count: Math.ceil(seconds / 60) });
}

function SpeechModelProgress({ status, compact = false }: { status: SpeechModelStatus | null; compact?: boolean }) {
  const { t } = useTranslation();
  if (!status || status.state === "ready") return null;
  const label =
    status.state === "error"
      ? t("ss3.onboarding.model.error")
      : status.state === "preparing"
        ? t("ss3.onboarding.model.preparing")
        : t("ss3.onboarding.model.downloading", { percent: status.percent });
  return (
    <div className={compact ? "text-[11px] text-muted-foreground" : "rounded-lg border border-border/60 bg-muted/30 p-3 space-y-2"}>
      <div className="flex items-center justify-between gap-3">
        <span className={compact ? "" : "text-xs text-foreground"}>{label}</span>
        {status.state === "downloading" && (
          <span className="text-[11px] text-muted-foreground tabular-nums">{formatEta(status.secondsLeft, t)}</span>
        )}
      </div>
      {!compact && status.state !== "error" && (
        <div className="h-1.5 rounded-full bg-muted overflow-hidden" role="progressbar" aria-valuenow={status.percent} aria-valuemin={0} aria-valuemax={100}>
          <div
            className={`h-full bg-primary transition-[width] duration-500 ${status.state === "preparing" ? "animate-pulse" : ""}`}
            style={{ width: `${status.state === "preparing" ? 100 : status.percent}%` }}
          />
        </div>
      )}
      {!compact && status.state === "error" && (
        <Button size="sm" variant="outline" onClick={() => api()?.speechModelStart?.()} className="h-7 text-xs">
          {t("ss3.onboarding.model.retry")}
        </Button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 1. Welcome
// ---------------------------------------------------------------------------
function WelcomeScreen({ mac, onNext }: { mac: MacCheck | null; onNext: () => void }) {
  const { t } = useTranslation();
  const unsupported = mac && !mac.supported;
  return (
    <div className="text-center space-y-6 py-4 onb-stagger">
      <div
        className="mx-auto w-16 h-16 rounded-2xl bg-gradient-to-br from-violet-500 to-indigo-600 flex items-center justify-center"
        style={{ boxShadow: "var(--shadow-lift)" }}
      >
        <AudioLines className="w-8 h-8 text-white" />
      </div>
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold text-foreground tracking-tight">{t("ss3.onboarding.welcome.title")}</h1>
        <p className="text-sm text-muted-foreground max-w-sm mx-auto leading-relaxed">
          {t("ss3.onboarding.welcome.subtitle")}
        </p>
      </div>
      <div className="flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
        <Lock className="w-3.5 h-3.5" />
        {t("ss3.onboarding.welcome.private")}
      </div>
      {unsupported ? (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-4 text-left space-y-1" role="alert">
          <div className="flex items-center gap-2 text-sm font-medium text-foreground">
            <AlertTriangle className="w-4 h-4 text-amber-600" />
            {t("ss3.onboarding.welcome.unsupportedTitle")}
          </div>
          {mac!.problems.map((p) => (
            <p key={p} className="text-xs text-muted-foreground">
              {t(`ss3.onboarding.welcome.problems.${p}`, { free: mac!.freeDiskGB ?? "?" })}
            </p>
          ))}
        </div>
      ) : (
        <Button onClick={onNext} disabled={!mac} className="press-tactile h-10 px-8 rounded-full text-sm font-medium">
          {t("ss3.onboarding.welcome.cta")}
        </Button>
      )}
      <p className="text-[11px] text-muted-foreground/80 italic">{t("ss3.onboarding.welcome.gift")}</p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 2. Microphone
// ---------------------------------------------------------------------------
const HEARD_LEVEL = 0.06; // RMS; quiet speech is ~0.05–0.2
const HEARD_MS = 350;
const SILENT_AFTER_MS = 6000;

function MicrophoneScreen({ onNext }: { onNext: () => void }) {
  const { t } = useTranslation();
  const perms = usePermissions(undefined, { poll: true });
  const deviceId = useSettingsStore((s) => s.selectedMicDeviceId);
  const setDeviceId = useSettingsStore((s) => s.setSelectedMicDeviceId);
  const [devices, setDevices] = useState<MediaDeviceInfo[] | null>(null);
  const [level, setLevel] = useState(0);
  const [heard, setHeard] = useState(false);
  const [silent, setSilent] = useState(false);
  const [noDevice, setNoDevice] = useState(false);
  const [captureError, setCaptureError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [asking, setAsking] = useState(false);
  const granted = perms.state.microphone === "granted";
  const denied = perms.state.microphone === "denied" || perms.state.microphone === "restricted";

  // Plugging in (or removing) a microphone retries right away.
  useEffect(() => {
    const md = navigator.mediaDevices;
    if (!md?.addEventListener) return;
    const onChange = () => setAttempt((n) => n + 1);
    md.addEventListener("devicechange", onChange);
    return () => md.removeEventListener("devicechange", onChange);
  }, []);

  useEffect(() => {
    if (!granted) return;
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let raf = 0;
    let loudMs = 0;
    let last = performance.now();
    const started = last;
    let stopped = false;
    (async () => {
      try {
        const all = await navigator.mediaDevices.enumerateDevices();
        const inputs = all.filter((d) => d.kind === "audioinput");
        setDevices(inputs);
        if (inputs.length === 0) {
          setNoDevice(true);
          return;
        }
        setNoDevice(false);
        setCaptureError(false);
        // A saved microphone that's no longer connected falls back to the
        // system default instead of failing.
        if (deviceId && !inputs.some((d) => d.deviceId === deviceId)) {
          setDeviceId("");
          return;
        }
        stream = await navigator.mediaDevices.getUserMedia({
          audio: deviceId ? { deviceId: { exact: deviceId } } : true,
        });
        if (stopped) return stream.getTracks().forEach((tr) => tr.stop());
        ctx = new AudioContext();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        ctx.createMediaStreamSource(stream).connect(analyser);
        const buf = new Float32Array(analyser.fftSize);
        const loop = () => {
          analyser.getFloatTimeDomainData(buf);
          let sum = 0;
          for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
          const rms = Math.sqrt(sum / buf.length);
          const now = performance.now();
          setLevel(Math.min(1, rms * 6));
          if (rms > HEARD_LEVEL) loudMs += now - last;
          last = now;
          if (loudMs >= HEARD_MS) {
            setHeard(true);
            return;
          }
          if (now - started > SILENT_AFTER_MS) setSilent(true);
          raf = requestAnimationFrame(loop);
        };
        loop();
      } catch (err: any) {
        if (stopped) return;
        if (err?.name === "OverconstrainedError" && deviceId) setDeviceId("");
        else if (err?.name === "NotFoundError") setNoDevice(true);
        else setCaptureError(true);
      }
    })();
    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
      stream?.getTracks().forEach((tr) => tr.stop());
      void ctx?.close();
    };
  }, [granted, deviceId, attempt, setDeviceId]);

  useEffect(() => {
    if (!heard) return;
    const timer = setTimeout(onNext, 900);
    return () => clearTimeout(timer);
  }, [heard, onNext]);

  return (
    <div className="space-y-5 onb-stagger">
      <ScreenHeader icon={Mic} title={t("ss3.onboarding.microphone.title")} body={t("ss3.onboarding.microphone.body")} />
      {!granted && !denied && (
        <div className="flex justify-center">
          <Button
            className="press-tactile h-10 px-8 rounded-full"
            disabled={asking}
            onClick={async () => {
              setAsking(true);
              await perms.requestMicPermission();
              setAsking(false);
            }}
          >
            {t("ss3.onboarding.microphone.allow")}
          </Button>
        </div>
      )}
      {denied && (
        <Notice tone="warn" title={t("ss3.onboarding.microphone.deniedTitle")} body={t("ss3.onboarding.microphone.deniedBody")}>
          <Button size="sm" onClick={perms.openMicPrivacySettings} className="h-8">
            <Settings className="w-3.5 h-3.5" />
            {t("ss3.onboarding.openSettings")}
          </Button>
        </Notice>
      )}
      {granted && noDevice && (
        <Notice tone="warn" title={t("ss3.onboarding.microphone.noDeviceTitle")} body={t("ss3.onboarding.microphone.noDeviceBody")}>
          <Button size="sm" variant="ghost" onClick={onNext} className="h-8">
            {t("ss3.onboarding.continueAnyway")}
          </Button>
        </Notice>
      )}
      {granted && !noDevice && captureError && (
        <Notice tone="warn" title={t("ss3.onboarding.microphone.errorTitle")} body={t("ss3.onboarding.microphone.errorBody")}>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)} className="h-8">
              {t("ss3.onboarding.model.retry")}
            </Button>
            <Button size="sm" variant="ghost" onClick={onNext} className="h-8">
              {t("ss3.onboarding.continueAnyway")}
            </Button>
          </div>
        </Notice>
      )}
      {granted && !noDevice && (
        <div className="space-y-3">
          <div className="flex items-center gap-3">
            <div className="flex-1 h-3 rounded-full bg-muted overflow-hidden" aria-label={t("ss3.onboarding.microphone.level")}>
              <div
                className={`h-full rounded-full transition-[width] duration-75 ${heard ? "bg-emerald-500" : "bg-primary"}`}
                style={{ width: `${Math.round((heard ? 1 : level) * 100)}%` }}
              />
            </div>
            {heard && (
              <span className="onb-pop inline-flex items-center gap-1 text-xs font-medium text-emerald-600">
                <Check className="w-4 h-4" />
                {t("ss3.onboarding.microphone.heard")}
              </span>
            )}
          </div>
          <p className="text-xs text-muted-foreground text-center">
            {heard ? t("ss3.onboarding.microphone.heardBody") : t("ss3.onboarding.microphone.sayHello")}
          </p>
          {devices && devices.length > 1 && (
            <label className="flex items-center justify-center gap-2 text-xs text-muted-foreground">
              {t("ss3.onboarding.microphone.picker")}
              <select
                className="rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground max-w-[240px]"
                value={deviceId}
                onChange={(e) => {
                  setHeard(false);
                  setSilent(false);
                  setDeviceId(e.target.value);
                }}
              >
                <option value="">{t("ss3.onboarding.microphone.systemDefault")}</option>
                {devices.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label || d.deviceId.slice(0, 8)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {silent && !heard && (
            <Notice tone="warn" title={t("ss3.onboarding.microphone.silentTitle")} body={t("ss3.onboarding.microphone.silentBody")}>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" onClick={perms.openSoundInputSettings} className="h-8">
                  {t("ss3.onboarding.microphone.openSound")}
                </Button>
                <Button size="sm" variant="ghost" onClick={onNext} className="h-8">
                  {t("ss3.onboarding.continueAnyway")}
                </Button>
              </div>
            </Notice>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 3. Accessibility
// ---------------------------------------------------------------------------
function AccessibilityScreen({ onNext, onSkip }: { onNext: () => void; onSkip: () => void }) {
  const { t } = useTranslation();
  const perms = usePermissions(undefined, { poll: true });
  const granted = perms.state.accessibility === "granted";
  const [opened, setOpened] = useState(false);

  useEffect(() => () => void api()?.permissionsGuide?.(false), []);

  useEffect(() => {
    if (!granted) return;
    void api()?.permissionsGuide?.(false);
    const timer = setTimeout(onNext, 1000);
    return () => clearTimeout(timer);
  }, [granted, onNext]);

  return (
    <div className="space-y-5 onb-stagger">
      <ScreenHeader icon={Shield} title={t("ss3.onboarding.accessibility.title")} body={t("ss3.onboarding.accessibility.body")} />
      {granted ? (
        <div className="onb-pop flex items-center justify-center gap-2 text-sm font-medium text-emerald-600">
          <span className="w-7 h-7 rounded-full bg-emerald-500/10 flex items-center justify-center">
            <Check className="w-4 h-4" />
          </span>
          {t("ss3.onboarding.accessibility.granted")}
        </div>
      ) : (
        <>
          <div className="flex justify-center">
            <Button
              className="press-tactile h-10 px-8 rounded-full"
              onClick={async () => {
                setOpened(true);
                await perms.requestAccessibilityPermission();
                await api()?.permissionsGuide?.(true);
              }}
            >
              {opened ? t("ss3.onboarding.accessibility.openAgain") : t("ss3.onboarding.accessibility.open")}
            </Button>
          </div>
          {opened && (
            <p className="text-xs text-muted-foreground text-center" aria-live="polite">
              {t("ss3.onboarding.accessibility.waiting")}
            </p>
          )}
          <div className="text-center">
            <button className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground" onClick={onSkip}>
              {t("ss3.onboarding.accessibility.skip")}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 4. Try it
// ---------------------------------------------------------------------------
function PedalIfConnected() {
  const { t } = useTranslation();
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    let mounted = true;
    (window as any).electronAPI?.pedalGetStatus?.().then((s: any) => mounted && setConnected(!!s?.connected)).catch(() => {});
    const dispose = (window as any).electronAPI?.onPedalStatusChanged?.((s: any) => setConnected(!!s?.connected));
    return () => {
      mounted = false;
      dispose?.();
    };
  }, []);
  if (!connected) return null;
  return (
    <div className="flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/[0.03] p-3 text-xs text-muted-foreground">
      <Footprints className="w-4 h-4 text-emerald-600" />
      {t("onboarding.pedal.connectedDetail")}
    </div>
  );
}

function TryItScreen({
  speech,
  accessibilitySkipped,
  onNext,
}: {
  speech: SpeechModelStatus | null;
  accessibilitySkipped: boolean;
  onNext: () => void;
}) {
  const { t } = useTranslation();
  const dictationKey = useSettingsStore((s) => s.dictationKey) || getDefaultHotkey();
  const setDictationKey = useSettingsStore((s) => s.setDictationKey);
  const [text, setText] = useState("");
  const [result, setResult] = useState<DictationOutcomeReport | null>(null);
  const [passed, setPassed] = useState(false);
  const [changing, setChanging] = useState(false);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const ready = speech?.state === "ready";
  const { registerHotkey, isRegistering } = useHotkeyRegistration({
    onSuccess: (hk) => setDictationKey(hk),
    showSuccessToast: false,
    showErrorToast: true,
  });

  useEffect(() => {
    void api()?.showOverlay?.();
  }, []);
  useEffect(() => {
    if (ready) fieldRef.current?.focus();
  }, [ready]);

  useEffect(() => {
    return api()?.onDictationOutcome?.((payload) => {
      setResult(payload);
      if (payload.kind === "pasted") {
        setPassed(true);
        return;
      }
      // A real dictation that reached the clipboard because pasting into this
      // window (or without Accessibility) isn't possible still proves speech
      // works; put it in the box so the person sees it land.
      if ((payload.kind === "clipboard" || payload.kind === "manual") && payload.finalText) {
        setText((prev) => (prev ? `${prev} ${payload.finalText}` : payload.finalText!));
        setPassed(true);
      }
    });
  }, []);

  const keyLabel = formatHotkeyLabel(dictationKey);
  const polished = result?.rawText && result?.finalText && result.rawText.trim() !== result.finalText.trim();

  return (
    <div className="space-y-4 onb-stagger">
      <ScreenHeader
        icon={Keyboard}
        title={t("ss3.onboarding.try.title")}
        body={t("ss3.onboarding.try.instruction", { key: keyLabel })}
      />
      {!ready ? (
        <SpeechModelProgress status={speech} />
      ) : (
        <p className="text-center text-sm font-medium text-foreground">“{t("ss3.onboarding.try.phrase")}”</p>
      )}
      <Textarea
        ref={fieldRef}
        rows={4}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={t("ss3.onboarding.try.placeholder")}
        className="text-sm resize-none"
        aria-label={t("ss3.onboarding.try.fieldLabel")}
      />
      {passed && (
        <div className="space-y-2">
          <div className="onb-pop flex items-center justify-center gap-2 text-sm font-medium text-emerald-600">
            <Check className="w-4 h-4" />
            {t("ss3.onboarding.try.success")}
          </div>
          {result?.rawText && (
            <div className="rounded-lg border border-border/60 bg-muted/30 p-3 space-y-1 text-xs">
              <div>
                <span className="text-muted-foreground">{t("ss3.onboarding.try.heard")} </span>
                <span className="text-foreground">{result.rawText}</span>
              </div>
              {polished && (
                <div className="flex gap-1">
                  <Sparkles className="w-3.5 h-3.5 text-primary shrink-0 mt-px" />
                  <span className="text-muted-foreground">{t("ss3.onboarding.try.polished")} </span>
                  <span className="text-foreground">{result.finalText}</span>
                </div>
              )}
            </div>
          )}
        </div>
      )}
      {result && !passed && result.kind !== "cancelled" && (
        <p className="text-xs text-muted-foreground text-center">{t("ss3.onboarding.try.notYet")}</p>
      )}
      {accessibilitySkipped && (
        <p className="text-[11px] text-muted-foreground text-center">{t("ss3.onboarding.try.clipboardMode")}</p>
      )}
      <div className="flex items-center justify-center gap-4 text-xs">
        <button className="text-muted-foreground underline underline-offset-2 hover:text-foreground" onClick={() => setChanging((v) => !v)}>
          {t("ss3.onboarding.try.changeShortcut")}
        </button>
      </div>
      {changing && (
        <HotkeyInput
          value={dictationKey}
          onChange={async (hk) => {
            await registerHotkey(hk);
          }}
          disabled={isRegistering}
          validate={(hk) => getValidationMessage(hk, getPlatform())}
        />
      )}
      <PedalIfConnected />
      <div className="flex justify-center pt-1">
        <Button onClick={onNext} disabled={!passed} className="press-tactile h-9 px-6 rounded-full text-sm">
          {t("common.next")}
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 5. You're set
// ---------------------------------------------------------------------------
function DoneScreen({ mac, onFinish }: { mac: MacCheck | null; onFinish: () => void }) {
  const { t } = useTranslation();
  const dictationKey = useSettingsStore((s) => s.dictationKey) || getDefaultHotkey();
  const [openAtLogin, setOpenAtLogin] = useState(true);

  useEffect(() => {
    // On by default for a new install.
    void api()?.loginItemSet?.(true).then((v) => setOpenAtLogin(!!v));
  }, []);

  const polishNote =
    mac?.polish === "on"
      ? t("ss3.onboarding.done.polishDownloading")
      : mac?.polish === "off-disk"
        ? t("ss3.onboarding.done.polishOffDisk")
        : t("ss3.onboarding.done.polishOffMemory");

  return (
    <div className="text-center space-y-5 onb-stagger">
      <div className="mx-auto w-14 h-14 rounded-full bg-emerald-500/10 flex items-center justify-center">
        <Check className="w-7 h-7 text-emerald-600" />
      </div>
      <div className="space-y-1">
        <h2 className="text-xl font-semibold text-foreground tracking-tight">{t("ss3.onboarding.done.title")}</h2>
        <p className="text-sm text-muted-foreground">
          {t("ss3.onboarding.done.body", { key: formatHotkeyLabel(dictationKey) })}
        </p>
      </div>
      <label className="flex items-center justify-center gap-2 text-sm text-foreground">
        <input
          type="checkbox"
          checked={openAtLogin}
          onChange={async (e) => setOpenAtLogin(!!(await api()?.loginItemSet?.(e.target.checked)))}
        />
        {t("ss3.onboarding.done.openAtLogin")}
      </label>
      <p className="text-xs text-muted-foreground max-w-sm mx-auto">{polishNote}</p>
      <Button onClick={onFinish} className="press-tactile h-10 px-8 rounded-full text-sm font-medium">
        {t("ss3.onboarding.done.cta")}
      </Button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Shared bits
// ---------------------------------------------------------------------------
function ScreenHeader({ icon: Icon, title, body }: { icon: React.ElementType; title: string; body: string }) {
  return (
    <div className="text-center space-y-2">
      <div className="mx-auto w-11 h-11 rounded-xl bg-primary/10 flex items-center justify-center">
        <Icon className="w-5 h-5 text-primary" />
      </div>
      <h2 className="text-lg font-semibold text-foreground tracking-tight">{title}</h2>
      <p className="text-sm text-muted-foreground max-w-md mx-auto leading-relaxed">{body}</p>
    </div>
  );
}

function Notice({
  tone,
  title,
  body,
  children,
}: {
  tone: "warn";
  title: string;
  body: string;
  children?: React.ReactNode;
}) {
  return (
    <div
      className={`rounded-lg border p-3 space-y-2 ${tone === "warn" ? "border-amber-500/40 bg-amber-500/5" : ""}`}
      role="alert"
    >
      <div className="text-sm font-medium text-foreground">{title}</div>
      <p className="text-xs text-muted-foreground">{body}</p>
      {children}
    </div>
  );
}

function StepDots({ index }: { index: number }) {
  return (
    <div className="flex items-center justify-center gap-1.5" aria-hidden>
      {STEPS.map((s, i) => (
        <span
          key={s}
          className={`h-1.5 rounded-full transition-all duration-300 ${
            i === index ? "w-5 bg-primary" : i < index ? "w-1.5 bg-primary/60" : "w-1.5 bg-muted-foreground/25"
          }`}
        />
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Flow
// ---------------------------------------------------------------------------
export default function OnboardingFlow({ onComplete }: OnboardingFlowProps) {
  const { t } = useTranslation();
  const [step, setStep] = useState<OnboardingStepId | null>(null);
  const [mac, setMac] = useState<MacCheck | null>(null);
  const [accessibilitySkipped, setAccessibilitySkipped] = useState(false);
  const speech = useSpeechModel(step !== null && step !== "welcome" && step !== "done");

  useEffect(() => {
    let alive = true;
    (async () => {
      const mode = await api()?.appModeGet?.();
      if (!alive) return;
      setStep(mode?.onboarding.step ?? "welcome");
      setAccessibilitySkipped(!!mode?.onboarding.accessibilitySkipped);
      const check = await api()?.macCheck?.();
      if (!alive || !check) return;
      setMac(check);
      // Start the speech model right away on a supported Mac. It's a
      // download, not a prompt, so nothing interrupts the person.
      if (check.supported) void api()?.speechModelStart?.();
    })();
    return () => {
      alive = false;
    };
  }, []);

  const go = useCallback((next: OnboardingStepId, extra?: { accessibilitySkipped?: boolean }) => {
    setStep(next);
    void api()?.appModeOnboardingStep?.(next, extra);
  }, []);

  const finish = useCallback(async () => {
    saveAgentName("ScottySpeaks");
    if (mac?.polish === "on") startBackgroundPolish();
    localStorage.setItem("onboardingCompleted", "true");
    await api()?.appModeCompleteOnboarding?.();
    onComplete();
  }, [mac, onComplete]);

  const toMicrophone = useCallback(() => go("microphone"), [go]);
  const toAccessibility = useCallback(() => go("accessibility"), [go]);
  const toTry = useCallback(() => go("try"), [go]);
  const skipAccessibility = useCallback(() => {
    setAccessibilitySkipped(true);
    go("try", { accessibilitySkipped: true });
  }, [go]);
  const toDone = useCallback(() => go("done"), [go]);

  if (!step) return <div className="h-screen bg-background" />;
  const index = STEPS.indexOf(step);

  return (
    <div className="h-screen flex flex-col bg-background">
      <div className="h-10 shrink-0" style={{ WebkitAppRegion: "drag" } as React.CSSProperties} />
      <div className="flex-1 px-6 overflow-y-auto flex items-center">
        <div className="w-full max-w-md mx-auto space-y-4 py-4">
          <Card
            className="bg-card/90 backdrop-blur-2xl border border-border/50 dark:border-white/5 rounded-xl overflow-hidden"
            style={{ boxShadow: "var(--shadow-lift)" }}
          >
            <CardContent className="p-7">
              <div key={step}>
                {step === "welcome" && <WelcomeScreen mac={mac} onNext={toMicrophone} />}
                {step === "microphone" && <MicrophoneScreen onNext={toAccessibility} />}
                {step === "accessibility" && <AccessibilityScreen onNext={toTry} onSkip={skipAccessibility} />}
                {step === "try" && (
                  <TryItScreen speech={speech} accessibilitySkipped={accessibilitySkipped} onNext={toDone} />
                )}
                {step === "done" && <DoneScreen mac={mac} onFinish={finish} />}
              </div>
            </CardContent>
          </Card>
          <StepDots index={index} />
          {step !== "welcome" && step !== "try" && speech && speech.state !== "ready" && (
            <div className="text-center">
              <SpeechModelProgress status={speech} compact />
            </div>
          )}
          <p className="sr-only" aria-live="polite">
            {t("ss3.onboarding.stepOf", { current: index + 1, total: STEPS.length })}
          </p>
        </div>
      </div>
    </div>
  );
}
