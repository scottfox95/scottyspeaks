import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Send } from "lucide-react";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../ui/dialog";
import type { Meeting, MeetingResult } from "../../types/meeting";
import type { CallSharing, CallSyncStatus } from "../../types/callSync";

const muted = "text-xs leading-relaxed text-muted-foreground";

/** On the hub: the folder Echad picks files up from. Nothing can be given without one. */
export function EchadFolder({
  folder,
  disabled,
  run,
}: {
  folder: string;
  disabled: boolean;
  run: (action: Promise<MeetingResult<CallSyncStatus>>) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const api = window.electronAPI.callSync!;
  return (
    <section aria-labelledby="echad-folder" data-echad-folder className="flex flex-col gap-3">
      <div className="max-w-prose">
        <h3 id="echad-folder" className="text-sm font-semibold">
          Echad
        </h3>
        <p className={`mt-0.5 ${muted}`}>
          {t("callSync.echad.help")} {t("callSync.echad.cloud")}
        </p>
      </div>
      {folder && (
        <p role="status" title={folder} className="max-w-prose break-words text-sm">
          {t("callSync.echad.savesTo", { folder: folder.split("/").filter(Boolean).at(-1) })}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => void run(api.chooseEchadFolder())}
        >
          {folder ? t("callSync.echad.change") : t("callSync.echad.choose")}
        </Button>
        {folder && (
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled}
            onClick={() => void run(api.clearEchadFolder())}
          >
            {t("callSync.echad.stop")}
          </Button>
        )}
      </div>
    </section>
  );
}

/** One call: the button that gives it to Echad, or why it can't go. */
export function EchadRow({
  meeting,
  status,
  disabled,
  onGive,
  onUndo,
  onShare,
  loadFile,
}: {
  meeting: Meeting;
  status: CallSyncStatus;
  disabled: boolean;
  onGive: (again: boolean) => void;
  onUndo: () => void;
  onShare: (sharing: CallSharing) => void;
  /** Saves pending edits first, so this is what would really go. */
  loadFile: (show: (file: { name: string; text: string }) => void) => void;
}) {
  const { t, i18n } = useTranslation();
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const row = useRef<HTMLDivElement>(null);
  const see = useRef<HTMLButtonElement>(null);
  const acted = useRef(false);
  const echad = status.echad?.[meeting.id];
  const step = echad && [echad.going, echad.failed, echad.givenAt, echad.blocked].join();
  useEffect(() => {
    acted.current = false;
    setFile(null);
  }, [meeting.id]);
  // The pressed button is replaced by what it led to; focus stays in the row,
  // unless it has moved on, such as to the notes.
  useEffect(() => {
    if (acted.current && document.activeElement === document.body) row.current?.focus();
  }, [step]);
  if (!echad || echad.blocked === "off" || echad.blocked === "unreadable") return null;
  // Not finished: still recording or being transcribed, or nothing in it yet.
  if (echad.blocked === "busy" || (echad.blocked === "empty" && !meeting.audio.length)) return null;

  const { blocked, going, failed, givenAt, changed } = echad;
  const work = status.workName || t("callSync.work");
  const hub = status.hub ? status.deviceName : status.member?.hubName || status.member?.hubAddress;
  const act = (action: () => void) => () => {
    acted.current = true;
    action();
  };
  const given =
    givenAt &&
    t("callSync.echad.given", {
      time: new Date(givenAt).toLocaleString(i18n.language, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      }),
    });
  const settled = !!given && !changed && !failed;
  const notesOnly = !meeting.transcript?.trim() && !meeting.segments?.length;
  // Given first, kept or marked as work later: what Echad has stays there.
  const stopped = !!given && (blocked === "keep" || blocked === "work");
  const says = blocked
    ? [
        given,
        stopped
          ? t("callSync.echad.noMore")
          : t(`callSync.echad.blocked.${blocked}`, {
              work,
              question: t("callSync.question", { work }),
            }),
      ]
    : going
      ? [t(going === "soon" ? "callSync.echad.soon" : "callSync.echad.going")]
      : failed
        ? [
            status.hub && (failed === "echadFolder" || failed === "echadOff")
              ? t(`callSync.errors.${failed}`)
              : t(`callSync.echad.failed.${failed}`, { hub }),
          ]
        : given
          ? [given, changed && t("callSync.echad.changed")]
          : [t(notesOnly ? "callSync.echad.notesOnly" : "callSync.echad.what")];
  const give = failed
    ? t("callSync.phone.tryAgain")
    : given
      ? t("callSync.echad.giveNew")
      : t("callSync.echad.give");
  return (
    <div
      ref={row}
      tabIndex={-1}
      data-echad={going || failed || blocked || (given ? "given" : "ready")}
      className="flex flex-wrap items-center gap-x-3 gap-y-2 outline-none"
    >
      {!going && !settled && !stopped && (
        <Button
          size="sm"
          variant="outline"
          disabled={disabled || !!blocked}
          // Not "again": a retry of the same text never makes a second file.
          onClick={act(() => onGive(false))}
        >
          <Send />
          {blocked ? t("callSync.echad.give") : give}
        </Button>
      )}
      <p
        role="status"
        className={`inline-flex items-center gap-1.5 ${muted} ${failed && !blocked ? "text-destructive" : ""}`}
      >
        {settled && !blocked && !going && (
          <Check className="size-3.5 shrink-0" aria-hidden="true" />
        )}
        <span>{says.filter(Boolean).join(" ")}</span>
      </p>
      {going === "soon" && (
        <Button size="sm" variant="outline" onClick={act(onUndo)}>
          {t("callSync.echad.undo")}
        </Button>
      )}
      {/* Normally asked above; not when this Mac sends its calls nowhere. */}
      {blocked === "ask" && status.calls[meeting.id] !== "ask" && (
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled}
            onClick={act(() => onShare("work"))}
          >
            {t("callSync.answerWork", { work })}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled}
            onClick={act(() => onShare("mine"))}
          >
            {t("callSync.echad.mine")}
          </Button>
        </div>
      )}
      {!blocked && !going && (
        <div className="flex flex-wrap max-sm:-ml-3">
          {settled && (
            <Button size="sm" variant="ghost" disabled={disabled} onClick={act(() => onGive(true))}>
              {t("callSync.echad.giveAgain")}
            </Button>
          )}
          <Button
            ref={see}
            size="sm"
            variant="ghost"
            disabled={disabled}
            onClick={() => loadFile(setFile)}
          >
            {t("callSync.echad.see")}
          </Button>
        </div>
      )}
      <Dialog open={!!file} onOpenChange={(open) => !open && setFile(null)}>
        <DialogContent
          className="max-h-[85dvh] max-w-2xl grid-rows-[auto_minmax(0,1fr)]"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            see.current?.focus();
          }}
        >
          <div className="flex flex-col gap-1 pr-8">
            <DialogTitle>{t("callSync.echad.see")}</DialogTitle>
            <DialogDescription className="break-words">
              {t("callSync.echad.seeHelp", { hub })}
              <span className="block font-medium text-foreground">{file?.name}</span>
            </DialogDescription>
          </div>
          <pre
            tabIndex={0}
            data-echad-file
            className="select-text overflow-auto overscroll-contain whitespace-pre-wrap break-words rounded-lg bg-muted/40 p-4 font-mono text-xs leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {file?.text}
          </pre>
        </DialogContent>
      </Dialog>
    </div>
  );
}
