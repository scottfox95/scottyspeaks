import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Laptop, Smartphone } from "lucide-react";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Toggle } from "../ui/toggle";
import type { Meeting, MeetingResult } from "../../types/meeting";
import type { CallSharing, CallSyncStatus } from "../../types/callSync";

const field = "h-9 rounded border border-border bg-background px-2 text-sm";
const spaced = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`;

/** Live sync status. Null until known, or when this build has no sync. */
export function useCallSync() {
  const [status, setStatus] = useState<CallSyncStatus | null>(null);
  const refresh = useCallback(async () => {
    const result = await window.electronAPI.callSync?.status().catch(() => null);
    if (result?.success) setStatus(result.data);
  }, []);
  useEffect(() => {
    void refresh();
    return window.electronAPI.callSync?.onChanged(() => void refresh());
  }, [refresh]);
  return { status, setStatus };
}

/** A button that says what will happen before it happens. */
function ConfirmButton({
  label,
  ariaLabel,
  message,
  action,
  disabled,
  onConfirm,
}: {
  label: string;
  ariaLabel?: string;
  message: string;
  action: string;
  disabled: boolean;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  const [asking, setAsking] = useState(false);
  if (!asking)
    return (
      <Button
        size="sm"
        variant="ghost"
        disabled={disabled}
        aria-label={ariaLabel}
        onClick={() => setAsking(true)}
      >
        {label}
      </Button>
    );
  return (
    <div role="group" aria-label={message} className="flex flex-wrap items-center gap-2">
      <p className="text-sm">{message}</p>
      <Button
        size="sm"
        variant="outline"
        disabled={disabled}
        onClick={() => {
          setAsking(false);
          onConfirm();
        }}
      >
        {action}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        autoFocus
        disabled={disabled}
        onClick={() => setAsking(false)}
      >
        {t("common.cancel")}
      </Button>
    </div>
  );
}

type Run =(action: Promise<MeetingResult<CallSyncStatus>>) => Promise<boolean>;

export function CallSyncSettings({
  status,
  onStatus,
}: {
  status: CallSyncStatus;
  onStatus: (status: CallSyncStatus) => void;
}) {
  const { t } = useTranslation();
  const api = window.electronAPI.callSync!;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run: Run = async (action) => {
    setBusy(true);
    setError("");
    try {
      const result = await action;
      if (!result.success) throw new Error("error" in result ? result.error : "");
      onStatus(result.data);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return (
    <div data-call-sync className="flex flex-col gap-4 border-t border-border pt-4">
      <div className="flex items-center justify-between gap-4">
        <h2 className="text-sm font-semibold">{t("callSync.title")}</h2>
        {status.mode !== "off" && (
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            {status.on ? t("callSync.isOn") : t("callSync.isOff")}
            <Toggle
              checked={status.on}
              disabled={busy}
              ariaLabel={t("callSync.title")}
              onChange={(on) => void run(api.setOn({ on }))}
            />
          </label>
        )}
      </div>
      {status.mode === "off" && <Setup status={status} busy={busy} run={run} />}
      {status.mode === "hub" && status.hub && (
        <Hub on={status.on} hub={status.hub} busy={busy} run={run} />
      )}
      {status.mode === "member" && status.member && (
        <Member status={status} member={status.member} busy={busy} run={run} />
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {status.mode !== "off" && (
        <div className="-ml-3">
          <ConfirmButton
            label={status.mode === "hub" ? t("callSync.stopHub") : t("callSync.disconnect")}
            action={status.mode === "hub" ? t("callSync.stopHub") : t("callSync.disconnect")}
            message={status.mode === "hub" ? t("callSync.leaveHubHelp") : t("callSync.leaveHelp")}
            disabled={busy}
            onConfirm={() => void run(api.leave())}
          />
        </div>
      )}
    </div>
  );
}

function IncludeEarlier({
  count,
  checked,
  onChange,
}: {
  count: number;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const { t } = useTranslation();
  if (!count) return null;
  return (
    <label className="flex items-center gap-2 text-sm">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {t("callSync.includeEarlier", { total: count })}
    </label>
  );
}

function Setup({ status, busy, run }: { status: CallSyncStatus; busy: boolean; run: Run }) {
  const { t } = useTranslation();
  const api = window.electronAPI.callSync!;
  const [step, setStep] = useState<"choose" | "hub" | "join">("choose");
  const [earlier, setEarlier] = useState(false);
  const [address, setAddress] = useState("");
  const [code, setCode] = useState("");
  const [workMac, setWorkMac] = useState<boolean | null>(status.workMac);
  const [workName, setWorkName] = useState(status.workName);
  if (step === "choose")
    return (
      <>
        <p className="max-w-prose text-xs leading-relaxed text-muted-foreground">
          {t("callSync.offBody")}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => setStep("join")}>
            {t("callSync.joinHub")}
          </Button>
          {status.workMac !== true && (
            <Button size="sm" variant="outline" onClick={() => setStep("hub")}>
              {t("callSync.makeHub")}
            </Button>
          )}
        </div>
      </>
    );
  if (step === "hub")
    return (
      <>
        <p className="max-w-prose text-xs leading-relaxed text-muted-foreground">
          {t("callSync.hubHelp")}
        </p>
        <IncludeEarlier count={status.earlier} checked={earlier} onChange={setEarlier} />
        <div className="flex gap-2">
          <Button
            size="sm"
            disabled={busy}
            onClick={() => void run(api.becomeHub({ includeEarlier: earlier }))}
          >
            {t("callSync.makeHub")}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setStep("choose")}>
            {t("common.cancel")}
          </Button>
        </div>
      </>
    );
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void run(
          // An unanswered "whose Mac" is refused with a sentence that says so.
          api.join({ address, code, workMac: workMac!, workName, includeEarlier: earlier && !workMac })
        );
      }}
    >
      <p className="max-w-prose text-xs leading-relaxed text-muted-foreground">
        {t("callSync.joinHelp")}
      </p>
      <div className="flex flex-wrap gap-4">
        <label className="flex flex-col gap-1 text-xs">
          {t("callSync.address")}
          <Input
            className="w-44"
            value={address}
            autoComplete="off"
            spellCheck={false}
            placeholder="100.x.x.x"
            onChange={(e) => setAddress(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs">
          {t("callSync.phone.code")}
          <Input
            className="w-36 uppercase tracking-wider"
            value={code}
            autoComplete="off"
            spellCheck={false}
            maxLength={9}
            placeholder="XXXX-XXXX"
            onChange={(e) => setCode(e.target.value)}
          />
        </label>
      </div>
      <fieldset className="flex flex-col gap-2 text-sm">
        <legend className="mb-1 text-xs">{t("callSync.whose")}</legend>
        <label className="flex items-center gap-2">
          <input
            type="radio"
            name="call-sync-owner"
            checked={workMac === false}
            onChange={() => setWorkMac(false)}
          />
          {t("callSync.ownMac")}
        </label>
        <label className="flex items-center gap-2">
          <input
            type="radio"
            name="call-sync-owner"
            checked={workMac === true}
            onChange={() => setWorkMac(true)}
          />
          {t("callSync.workMac")}
        </label>
      </fieldset>
      {workMac === true && <WorkName value={workName} onChange={setWorkName} />}
      {workMac === false && (
        <IncludeEarlier count={status.earlier} checked={earlier} onChange={setEarlier} />
      )}
      <div className="flex gap-2">
        <Button
          size="sm"
          type="submit"
          disabled={busy}
        >
          {busy ? t("callSync.connecting") : t("callSync.phone.connect")}
        </Button>
        <Button
          size="sm"
          type="button"
          variant="ghost"
          disabled={busy}
          onClick={() => setStep("choose")}
        >
          {t("common.cancel")}
        </Button>
      </div>
    </form>
  );
}

function WorkName({
  value,
  onChange,
  onCommit,
}: {
  value: string;
  onChange: (value: string) => void;
  onCommit?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-2">
      <label className="flex flex-col gap-1 text-xs">
        {t("callSync.workName")}
        <Input
          className="w-56"
          value={value}
          maxLength={40}
          onChange={(e) => onChange(e.target.value)}
          onBlur={onCommit}
        />
      </label>
      <p className="max-w-prose text-xs leading-relaxed text-muted-foreground">
        {t("callSync.workHelp", {
          question: t("callSync.question", { work: value.trim() || t("callSync.work") }),
        })}
      </p>
    </div>
  );
}

function Hub({
  on,
  hub,
  busy,
  run,
}: {
  on: boolean;
  hub: NonNullable<CallSyncStatus["hub"]>;
  busy: boolean;
  run: Run;
}) {
  const { t, i18n } = useTranslation();
  const api = window.electronAPI.callSync!;
  const time = (value: string | number) =>
    new Date(value).toLocaleTimeString(i18n.language, { hour: "numeric", minute: "2-digit" });
  const listening = on && hub.state === "listening";
  const page = `http://${hub.address}:${hub.port}`;
  return (
    <>
      <p role="status" className="max-w-prose text-sm">
        {!on
          ? t("callSync.hubPaused")
          : hub.state === "portBusy"
            ? t("callSync.portBusy")
            : hub.state === "noTailscale"
              ? t("callSync.noTailscale")
              : t("callSync.hubOn")}
      </p>
      {!listening ? null : hub.code ? (
        <div className="flex max-w-prose flex-col gap-3 rounded-lg bg-card p-4 shadow-[var(--shadow-card)]">
          <p className="text-sm">
            {hub.code.kind === "mac" ? t("callSync.macSteps") : t("callSync.phoneSteps")}
          </p>
          <dl className="flex flex-wrap gap-6">
            <div>
              <dt className="text-xs text-muted-foreground">{t("callSync.address")}</dt>
              <dd className="select-text font-mono text-lg">
                {hub.code.kind === "mac" ? hub.address : page}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t("callSync.phone.code")}</dt>
              <dd className="select-text font-mono text-lg">{spaced(hub.code.code)}</dd>
            </div>
          </dl>
          <div className="flex flex-wrap items-center gap-3">
            {hub.code.kind === "phone" && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => void navigator.clipboard.writeText(`${page}/#code=${hub.code!.code}`)}
              >
                {t("callSync.copyLink")}
              </Button>
            )}
            <span className="text-xs text-muted-foreground">
              {t("callSync.codeUntil", { time: time(hub.code.expiresAt) })}
            </span>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void run(api.cancelCode())}
            >
              {t("common.cancel")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void run(api.createCode({ kind: "mac" }))}
          >
            <Laptop />
            {t("callSync.addMac")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void run(api.createCode({ kind: "phone" }))}
          >
            <Smartphone />
            {t("callSync.addPhone")}
          </Button>
        </div>
      )}
      {hub.devices.length > 0 && (
        <ul aria-label={t("callSync.devices")} className="max-w-prose divide-y divide-border">
          {hub.devices.map((device) => (
            <li key={device.id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
              {device.kind === "phone" ? (
                <Smartphone className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              ) : (
                <Laptop className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              )}
              <span className="min-w-40 flex-1 truncate" title={device.name}>
                {device.name}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {t("callSync.lastSeen", {
                  time: new Date(device.lastSeenAt).toLocaleString(i18n.language, {
                    month: "short",
                    day: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                  }),
                })}
              </span>
              {on && (
                <ConfirmButton
                  label={t("callSync.remove")}
                  ariaLabel={t("callSync.removeDevice", { name: device.name })}
                  message={
                    device.kind === "phone"
                      ? t("callSync.removePhoneHelp")
                      : t("callSync.removeMacHelp")
                  }
                  action={t("callSync.remove")}
                  disabled={busy}
                  onConfirm={() => void run(api.removeDevice({ id: device.id }))}
                />
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Member({
  status,
  member,
  busy,
  run,
}: {
  status: CallSyncStatus;
  member: NonNullable<CallSyncStatus["member"]>;
  busy: boolean;
  run: Run;
}) {
  const { t, i18n } = useTranslation();
  const api = window.electronAPI.callSync!;
  const [workName, setWorkName] = useState(status.workName);
  const hub = member.hubName || member.hubAddress;
  const message = !status.on
    ? t("callSync.pausedHere")
    : member.health === "offline"
      ? t("callSync.offline", { hub })
      : member.health === "notPaired"
        ? t("callSync.notPaired")
        : member.health === "paused"
          ? t("callSync.waitingForRecording")
          : member.progress
            ? t(`callSync.${member.progress.direction}`, {
                percent: Math.floor((member.progress.done / member.progress.total) * 100),
              })
            : member.lastSyncAt
              ? t("callSync.lastCheck", {
                  hub,
                  time: new Date(member.lastSyncAt).toLocaleTimeString(i18n.language, {
                    hour: "numeric",
                    minute: "2-digit",
                  }),
                })
              : t("callSync.checking", { hub });
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <p role="status" className="max-w-prose text-sm tabular-nums">
          {message}
        </p>
        {status.on && member.health !== "notPaired" && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy || member.busy}
            onClick={() => void run(api.syncNow())}
          >
            {t("callSync.syncNow")}
          </Button>
        )}
      </div>
      {member.problems > 0 && (
        <p className="max-w-prose text-sm">
          {member.diskFull
            ? t("callSync.diskFull")
            : t("callSync.problems", { total: member.problems })}
        </p>
      )}
      <label className="flex flex-col gap-1 self-start text-xs">
        {t("callSync.whose")}
        <select
          className={field}
          value={status.workMac === false ? "own" : "work"}
          disabled={busy}
          onChange={(e) =>
            void run(api.setWorkMac({ workMac: e.target.value === "work", workName }))
          }
        >
          <option value="own">{t("callSync.ownMac")}</option>
          <option value="work">{t("callSync.workMac")}</option>
        </select>
      </label>
      {status.workMac !== false && (
        <WorkName
          value={workName}
          onChange={setWorkName}
          onCommit={() => {
            if (workName !== status.workName) void run(api.setWorkMac({ workMac: true, workName }));
          }}
        />
      )}
    </>
  );
}

/** One call: the work question, where it stands, and any other versions. */
export function CallSyncRow({
  meeting,
  status,
  tab,
  disabled,
  onShare,
  onVersion,
}: {
  meeting: Meeting;
  tab: string;
  status: CallSyncStatus;
  disabled: boolean;
  onShare: (sharing: CallSharing) => void;
  onVersion: (versionId: string, use: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const state = status.calls[meeting.id];
  const work = status.workName || t("callSync.work");
  // The title is always in view; notes and transcript versions go with their tab.
  const versions = (meeting.otherVersions || []).filter(
    ({ kind }) => kind === "title" || kind === tab
  );
  const stays = state === "keep"|| state === "work" || state === "older";
  return (
    <>
      {state === "ask" && (
        <div
          data-call-sync-question
          className="flex flex-wrap items-center gap-3 rounded-lg bg-warning/10 px-4 py-3"
        >
          <div className="min-w-48 flex-1">
            <p className="text-sm font-semibold">{t("callSync.question", { work })}</p>
            <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
              {t("callSync.questionHelp")}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={disabled} onClick={() => onShare("work")}>
              {t("callSync.answerWork", { work })}
            </Button>
            <Button size="sm" variant="outline" disabled={disabled} onClick={() => onShare("mine")}>
              {t("callSync.answerMine")}
            </Button>
          </div>
        </div>
      )}
      {state && state !== "ask" && state !== "off" && (
        <div data-call-sync-state={state} className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <p className="text-xs text-muted-foreground">
            {meeting.received && meeting.recordedOn && (
              <>{t("callSync.from", { device: meeting.recordedOn })} · </>
            )}
            {t(`callSync.state.${state}`, { work })}
          </p>
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled}
            onClick={() => onShare(stays ? "mine" : "keep")}
          >
            {stays
              ? t("callSync.share")
              : state === "synced"
                ? t("callSync.stopSharing")
                : t("callSync.keep")}
          </Button>
        </div>
      )}
      {versions.map((version) => (
        <section
          key={version.id}
          data-call-version
          className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4"
        >
          <div>
            <h2 className="text-sm font-semibold">{t(`callSync.other.${version.kind}`)}</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {[
                version.from,
                new Date(version.at).toLocaleString(i18n.language, {
                  month: "short",
                  day: "numeric",
                  hour: "numeric",
                  minute: "2-digit",
                }),
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            <p className="mt-2 max-w-prose text-sm">{t("callSync.versionHelp")}</p>
          </div>
          <p className="max-h-48 max-w-prose overflow-y-auto whitespace-pre-wrap break-words text-sm leading-relaxed">
            {version.text}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => onVersion(version.id, true)}
            >
              {t("callSync.useVersion")}
            </Button>
            <ConfirmButton
              label={t("callSync.deleteVersion")}
              message={t("callSync.deleteVersionHelp")}
              action={t("callSync.deleteVersion")}
              disabled={disabled}
              onConfirm={() => onVersion(version.id, false)}
            />
          </div>
        </section>
      ))}
    </>
  );
}
