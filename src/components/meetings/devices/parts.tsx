// Pieces the three views share: the switch for one direction, a call's marks,
// a device's calls, and who it sends to.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AudioLines, Check, ChevronRight, CirclePause, Clock, Lock, RefreshCw } from "lucide-react";
import type { WhereCalls } from "../../../types/callSync";
import { cn } from "../../lib/utils";
import { DeviceArt, DeviceIcon, tintOf } from "./DeviceArt";
import {
  groupOf,
  linkOf,
  matching,
  newest,
  sendersTo,
  tally,
  type Call,
  type Copy,
  type Device,
  type Hub,
  type Mark,
  type Source,
} from "./model";

export type Sheet =
  | { kind: "link"; from: string; to: string }
  | { kind: "device"; id: string }
  | { kind: "route"; from: string; to: string }
  | { kind: "call"; id: string };
export interface ViewProps {
  hub: Hub;
  where: WhereCalls | null;
  sources: Source[];
  query: string;
  disabled: boolean;
  narrow: boolean;
  onOpen: (sheet: Sheet) => void;
  onRemove: (device: Device) => void;
}

/** How many calls a list shows before "Show all", which never hides just one. */
const RECENT = 6;
export const hides = (calls: Call[]) => calls.length > RECENT + 1;
export const recent = (calls: Call[]) => (hides(calls) ? calls.slice(0, RECENT) : calls);
const ICONS = {
  recorded: AudioLines,
  keep: Lock,
  here: Check,
  waiting: Clock,
  changes: RefreshCw,
  old: CirclePause,
};

export function useWords() {
  const { t, i18n } = useTranslation();
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  return {
    marks: {
      recorded: t("callSync.where.recordedHere"),
      keep: t("callSync.where.kept"),
      here: t("callSync.where.here"),
      waiting: t("callSync.where.waiting"),
      changes: t("callSync.where.changes"),
      old: t("callSync.where.old"),
    } satisfies Record<Mark, string>,
    title: (call: { title: string }) => call.title || t("meetings.untitled"),
    /** The time today, otherwise the day. */
    when: (value: string) => {
      const [date, now] = [new Date(value), new Date()];
      if (same(date, now))
        return date.toLocaleTimeString(i18n.language, { hour: "numeric", minute: "2-digit" });
      return date.toLocaleDateString(i18n.language, {
        month: "short",
        day: "numeric",
        ...(date.getFullYear() !== now.getFullYear() && { year: "numeric" }),
      });
    },
    at: (value: string) =>
      new Date(value).toLocaleString(i18n.language, {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      }),
    calls: (count: number, more = false) =>
      t("callSync.where.calls", {
        count,
        total: `${new Intl.NumberFormat(i18n.language).format(count)}${more ? "+" : ""}`,
      }),
    more: (count: number) => t("callSync.where.more", { count }),
  };
}
/** Another Mac may have calls this one was never told about. */
export const partial = (device: Device) => device.kind === "mac" && !!device.lastSeenAt;

export function CountOn({ device, where }: { device: Device; where: WhereCalls | null }) {
  const { t } = useTranslation();
  const words = useWords();
  if (!where) return null;
  const { here } = tally(where.devices[device.id] || []);
  if (!here && partial(device)) return <>{t("callSync.where.noneKnown")}</>;
  return <>{words.calls(here, partial(device))}</>;
}
/** What it is, in two or three words. */
export function Kind({ device }: { device: Device }) {
  const { t } = useTranslation();
  if (!device.lastSeenAt)
    return (
      <>
        {t("callSync.where.hub")} · {t("callSync.where.thisMac")}
      </>
    );
  if (device.kind === "phone") return <>{t("callSync.where.phone")}</>;
  return device.work ? <>{t("callSync.where.workMac")}</> : null;
}
export function About({ device, where }: { device: Device; where: WhereCalls | null }) {
  const { t } = useTranslation();
  const kind = !device.lastSeenAt || device.kind === "phone" || device.work;
  const { waiting } = tally(where?.devices[device.id] || []);
  return (
    <span className="cd-quiet tabular-nums">
      <CountOn device={device} where={where} />
      {waiting > 0 && ` · ${t("callSync.where.waitingCount", { total: waiting })}`}
      {where && kind && " · "}
      {kind && <Kind device={device} />}
    </span>
  );
}

/** One direction, on or off. Changing it always asks first. */
export function LinkSwitch({
  hub,
  from,
  to,
  disabled,
  onOpen,
}: {
  hub: Hub;
  from: Device;
  to: Device;
  disabled: boolean;
  onOpen: ViewProps["onOpen"];
}) {
  const { t } = useTranslation();
  const link = linkOf(hub, from.id, to.id);
  const name = t("callSync.linkName", { from: from.name, to: to.name });
  return (
    <button
      type="button"
      role="switch"
      className="cd-switch"
      aria-checked={!!link}
      aria-label={name}
      title={link?.earlier ? `${name}. ${t("callSync.where.earlier")}` : name}
      data-link={`${from.id}>${to.id}`}
      // Not `disabled`, which would drop keyboard focus on every change.
      aria-disabled={disabled}
      onClick={() => !disabled && onOpen({ kind: "link", from: from.id, to: to.id })}
    >
      <span />
    </button>
  );
}

/** Where a call stands on one device: a shape and a word, the word sometimes only heard. */
export function MarkOf({ copy, quiet }: { copy: Copy; quiet?: boolean }) {
  const { t } = useTranslation();
  const { marks } = useWords();
  const Icon = ICONS[copy.mark];
  const chosen = copy.chosen && copy.mark !== "recorded" && copy.mark !== "keep";
  const label = [marks[copy.mark], chosen && t("callSync.where.chosen")].filter(Boolean).join(". ");
  return (
    <span className={cn("cd-mark", copy.mark)} title={label}>
      <Icon aria-hidden="true" />
      <span className={quiet ? "sr-only" : undefined}>{quiet ? label : marks[copy.mark]}</span>
    </span>
  );
}

export function ShowAll({
  all,
  total,
  label,
  onChange,
}: {
  all: boolean;
  total: number;
  label: string;
  onChange: (all: boolean) => void;
}) {
  const { t } = useTranslation();
  const text = all ? t("callSync.where.showFewer") : t("callSync.where.showAll", { total });
  return (
    <button
      type="button"
      className="cd-more"
      aria-expanded={all}
      aria-label={`${text}. ${label}`}
      onClick={() => onChange(!all)}
    >
      {text}
    </button>
  );
}

/** The calls on one device, newest first; or only those recorded on `from`. */
export function CallList({
  hub,
  where,
  sources,
  query,
  onOpen,
  device,
  from,
}: ViewProps & { device: Device; from?: string }) {
  const { t } = useTranslation();
  const words = useWords();
  const [all, setAll] = useState(false);
  const wanted = sources.filter((source) => from === undefined || source.device?.id === from);
  const every = wanted.flatMap((source) => source.calls).filter((call) => call.on[device.id]);
  const found = matching(every, query).sort(newest);
  const shown = all || query ? found : recent(found);
  // The device itself may have calls this Mac was never told about.
  const some = from === undefined && partial(device);
  const more = query
    ? { here: 0, waiting: 0 }
    : wanted.reduce(
        (sum, { uncounted }) => ({
          here: sum.here + (uncounted[device.id]?.here || 0),
          waiting: sum.waiting + (uncounted[device.id]?.waiting || 0),
        }),
        { here: 0, waiting: 0 }
      );
  if (!where) return null;
  const recorder = (call: Call) => hub.devices.find(({ id }) => id === call.from);
  return (
    <>
      <ul aria-label={device.name}>
        {shown.map((call) => {
          const copy = call.on[device.id];
          const source = recorder(call);
          return (
            <li key={call.id}>
              <button
                type="button"
                className="cd-call"
                data-where-call={call.id}
                onClick={() => onOpen({ kind: "call", id: call.id })}
              >
                <span className="cd-title">{words.title(call)}</span>
                <span className="cd-sub cd-quiet tabular-nums">
                  <span>
                    {call.from === device.id ? (
                      words.marks.recorded
                    ) : source ? (
                      <>
                        <DeviceIcon device={source} />
                        {source.name}
                      </>
                    ) : (
                      t("callSync.where.fromRemoved")
                    )}
                  </span>
                  <span className="ml-auto flex items-center gap-2">
                    {copy.mark !== "recorded" && copy.mark !== "here" && <MarkOf copy={copy} />}
                    {words.when(call.createdAt)}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {!query && hides(found) && (
        <ShowAll all={all} total={found.length} label={device.name} onChange={setAll} />
      )}
      {more.here > 0 && (
        <p className="cd-quiet py-2 tabular-nums">
          {every.length ? words.more(more.here) : words.calls(more.here, some)}
        </p>
      )}
      {more.waiting > 0 && (
        <p className="cd-mark waiting py-2">
          <Clock aria-hidden="true" />
          {t("callSync.where.waitingCount", { total: more.waiting })}
        </p>
      )}
      {!shown.length && !more.here && !more.waiting && (
        <p className="cd-quiet py-2">
          {query
            ? t("callSync.phone.noMatch")
            : t(some ? "callSync.where.noneKnown" : "callSync.where.none")}
        </p>
      )}
    </>
  );
}

function Lines({
  title,
  others,
  directions,
  ...view
}: Pick<ViewProps, "hub" | "disabled" | "onOpen"> & {
  title: string;
  others: Device[];
  directions: (other: Device) => { from: Device; to: Device };
}) {
  const { t } = useTranslation();
  if (!others.length) return null;
  return (
    <section>
      <h4 className="cd-label">{title}</h4>
      {others.map((other) => {
        const direction = directions(other);
        return (
          <div key={other.id} className="cd-line">
            <span>
              <DeviceIcon device={other} className="text-muted-foreground" />
              <span>
                {other.name}
                {linkOf(view.hub, direction.from.id, direction.to.id)?.earlier && (
                  <span className="cd-quiet block">{t("callSync.where.earlier")}</span>
                )}
              </span>
            </span>
            <LinkSwitch {...view} {...direction} />
          </div>
        );
      })}
    </section>
  );
}
export function Receives({ device, ...view }: Pick<ViewProps, "hub" | "disabled" | "onOpen"> & { device: Device }) {
  const { t } = useTranslation();
  return (
    <Lines
      {...view}
      title={t("callSync.where.receivesFrom")}
      others={sendersTo(view.hub, device.id)}
      directions={(from) => ({ from, to: device })}
    />
  );
}
export function Sends({ device, ...view }: Pick<ViewProps, "hub" | "disabled" | "onOpen"> & { device: Device }) {
  const { t } = useTranslation();
  if (device.kind !== "mac") return null;
  return (
    <Lines
      {...view}
      title={t("callSync.where.sendsTo")}
      others={view.hub.devices.filter((other) => other.id !== device.id)}
      directions={(to) => ({ from: device, to })}
    />
  );
}

/** The drawing with name and count; opens the device. */
export function Profile({ hub, where, device, onOpen }: ViewProps & { device: Device }) {
  return (
    <button
      type="button"
      data-open-device={device.id}
      className={cn("cd-profile", `cd-${tintOf(device, hub.devices)}`)}
      onClick={() => onOpen({ kind: "device", id: device.id })}
    >
      <DeviceArt device={device} devices={hub.devices} />
      <h3>
        <span>{device.name}</span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      </h3>
      <About device={device} where={where} />
    </button>
  );
}

/** How many calls recorded on `from` are on `to`, and on their way there. */
export const along = (where: WhereCalls | null, from: string, to: string) => {
  const group = groupOf(where, from, to);
  return tally(group ? [group] : []);
};
