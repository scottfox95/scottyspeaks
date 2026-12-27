// The hub's picture of which calls are on which device, as columns or as a map.
// Both draw the same data and the same links. Titles come only from this Mac's
// own library (src/helpers/callSync/whereCalls.js); the rest are counts.
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { Clock, Laptop, Smartphone } from "lucide-react";
import { cn } from "../lib/utils";
import type { CallGroup, CallSyncStatus, WhereCalls } from "../../types/callSync";

type Hub = NonNullable<CallSyncStatus["hub"]>;
type Device = Hub["devices"][number];
export type Direction = { from: string; to: string };
type Ask = (direction: Direction, control: HTMLButtonElement) => void;
interface Shared {
  hub: Hub;
  where: WhereCalls | null;
  work: string;
  disabled: boolean;
  /** The direction being asked about, and its question. */
  asking: Direction | null;
  question: ReactNode;
  onAsk: Ask;
  /** Drops the question unanswered: another device was picked. */
  onDrop: () => void;
  /** Last seen and Remove, for every device but this one. */
  about: (device: Device) => ReactNode;
  /** The call picked out on every device. */
  lit: string | null;
  onLit: (id: string | null) => void;
}

/** How many calls a list shows before "Show all". */
const RECENT = 4;
const ring =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background";
const amber = "text-amber-800 dark:text-amber-300";

const linkOf = (hub: Hub, from: string, to: string) =>
  hub.links.find((link) => link.from === from && link.to === to);
const callOn = (where: WhereCalls | null, device: string, id: string | null) =>
  where?.devices[device]?.flatMap((group) => group.calls).find((call) => call.id === id);
function count(groups: CallGroup[]) {
  let here = 0;
  let waiting = 0;
  for (const group of groups) {
    const late = group.calls.filter((call) => call.mark === "waiting").length;
    waiting += late + group.unlistedWaiting;
    here += group.calls.length - late + group.unlisted;
  }
  return { here, waiting };
}
const DeviceIcon = ({ device, className }: { device: Device; className?: string }) => {
  const Icon = device.kind === "phone" ? Smartphone : Laptop;
  return <Icon className={cn("size-4 shrink-0", className)} aria-hidden="true" />;
};

export function CallSyncWhere(props: Omit<Shared, "where" | "lit" | "onLit">) {
  const { hub } = props;
  const { t, i18n } = useTranslation();
  const [view, setView] = useState<"columns" | "map">("columns");
  const [lit, setLit] = useState<string | null>(null);
  const [where, setWhere] = useState<WhereCalls | null>(null);
  // `hub` is a new object each time anything about sync changes.
  useEffect(() => {
    let current = true;
    void window.electronAPI.callSync
      ?.whereCalls()
      .then((result) => current && setWhere(result.success ? result.data : null))
      .catch(() => current && setWhere(null));
    return () => {
      current = false;
    };
  }, [hub]);
  const shared = { ...props, where, lit, onLit: setLit };
  // Where the picked call is, in words.
  const picked = lit && where?.calls[lit];
  const names = (waiting: boolean) =>
    new Intl.ListFormat(i18n.language, { type: "conjunction" }).format(
      hub.devices
        .filter((device) => {
          const call = callOn(where, device.id, lit);
          return call && (call.mark === "waiting") === waiting;
        })
        .map((device) => device.name)
    );
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div
          role="group"
          aria-label={t("callSync.where.view")}
          className="inline-flex gap-0.5 rounded-lg bg-muted p-0.5"
        >
          {(["columns", "map"] as const).map((name) => (
            <button
              key={name}
              type="button"
              aria-pressed={view === name}
              onClick={() => setView(name)}
              className={cn(
                "h-8 rounded-md px-4 text-sm transition-colors duration-150",
                ring,
                view === name
                  ? "bg-card font-medium shadow-[var(--shadow-card)]"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              {t(`callSync.where.${name}`)}
            </button>
          ))}
        </div>
        <p
          role="status"
          className={cn(
            "min-w-0 flex-1 basis-64 [overflow-wrap:anywhere]",
            picked ? "text-sm" : "text-xs text-muted-foreground"
          )}
        >
          {picked
            ? [
                t("callSync.where.pickedOn", {
                  title: picked.title || t("meetings.untitled"),
                  devices: names(false),
                }),
                names(true) && t("callSync.where.pickedWaiting", { devices: names(true) }),
              ]
                .filter(Boolean)
                .join(" ")
            : t(view === "columns" ? "callSync.where.columnsHelp" : "callSync.where.mapHelp")}
        </p>
      </div>
      {view === "columns" ? <Columns {...shared} /> : <DeviceMap {...shared} />}
    </>
  );
}

function Columns(props: Shared) {
  return (
    <div className="-mx-1 grid snap-x scroll-px-1 auto-cols-[minmax(13.5rem,1fr)] grid-flow-col items-start gap-3 overflow-x-auto px-1 pb-3 pt-1 max-[700px]:auto-cols-[86%]">
      {props.hub.devices.map((device) => (
        <DeviceCalls key={device.id} {...props} device={device} switches />
      ))}
    </div>
  );
}

function Counts({ device, groups }: { device: Device; groups: CallGroup[] }) {
  const { t } = useTranslation();
  const { here, waiting } = count(groups);
  // Another Mac may have calls this one was never told about.
  const partial = device.kind === "mac" && device.lastSeenAt;
  return (
    <>
      <span className="whitespace-nowrap">
        {t("callSync.where.total", { total: partial ? `${here}+` : here })}
      </span>
      {waiting > 0 && (
        <span data-waiting className="whitespace-nowrap font-medium">
          {t("callSync.where.waitingCount", { total: waiting })}
        </span>
      )}
    </>
  );
}

/** One device: its calls, by where they were recorded. */
function DeviceCalls({
  device,
  switches,
  ...props
}: Shared & { device: Device; switches?: boolean }) {
  const { t } = useTranslation();
  const { hub, where, asking } = props;
  const groups = where?.devices[device.id] || [];
  const find = (from: string | null) => groups.find((group) => group.from === from);
  const own = find(device.id);
  const removed = find(null);
  const senders = hub.devices.filter((other) => other.kind === "mac" && other.id !== device.id);
  const heading = "text-xs font-medium text-muted-foreground [overflow-wrap:anywhere]";
  return (
    <section
      data-device={device.name}
      aria-label={device.name}
      className="flex min-w-0 snap-start flex-col gap-3 rounded-lg bg-card p-3 shadow-[var(--shadow-card)]"
    >
      <div>
        <h4 className="flex items-start gap-2 text-sm font-semibold">
          <DeviceIcon device={device} className="mt-0.5 text-muted-foreground" />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            {device.lastSeenAt ? device.name : t("callSync.thisMac", { name: device.name })}
          </span>
        </h4>
        {where && (
          <p
            className={cn(
              "mt-0.5 flex flex-wrap gap-x-2 pl-6 text-xs tabular-nums text-muted-foreground",
              "[&_[data-waiting]]:text-amber-800 dark:[&_[data-waiting]]:text-amber-300"
            )}
          >
            <Counts device={device} groups={groups} />
          </p>
        )}
      </div>
      {own && (
        <div>
          <h5 className={heading}>{t("callSync.where.recordedOn", { device: device.name })}</h5>
          <CallList
            {...props}
            group={own}
            label={t("callSync.where.recordedOn", { device: device.name })}
          />
        </div>
      )}
      {senders.map((sender) => {
        const group = find(sender.id);
        if (!switches && !group) return null;
        return (
          <div key={sender.id} className="border-t border-border pt-2">
            {switches ? (
              <LinkSwitch {...props} from={sender} to={device} />
            ) : (
              <h5 className={heading}>{t("callSync.from", { device: sender.name })}</h5>
            )}
            {switches && asking?.from === sender.id && asking.to === device.id && props.question}
            {group && (
              <CallList
                {...props}
                group={group}
                label={t("callSync.linkName", { from: sender.name, to: device.name })}
              />
            )}
          </div>
        );
      })}
      {removed && (
        <div className="border-t border-border pt-2">
          <h5 className={heading}>{t("callSync.where.fromRemoved")}</h5>
          <CallList {...props} group={removed} label={t("callSync.where.fromRemoved")} />
        </div>
      )}
      {where && !groups.length && (
        <p className="text-xs text-muted-foreground">{t("callSync.where.none")}</p>
      )}
      {device.lastSeenAt && (
        <div className="border-t border-border pt-2">{props.about(device)}</div>
      )}
    </section>
  );
}

/** The switch for one direction, where its calls arrive. */
function LinkSwitch({ hub, disabled, onAsk, from, to }: Shared & { from: Device; to: Device }) {
  const { t } = useTranslation();
  const link = linkOf(hub, from.id, to.id);
  return (
    <button
      type="button"
      role="switch"
      aria-checked={!!link}
      data-link={`${from.id}>${to.id}`}
      // Starts with the words on screen, so voice control finds it.
      aria-label={[
        t("callSync.from", { device: from.name }),
        t("callSync.linkName", { from: from.name, to: to.name }),
        link?.earlier && t("callSync.where.earlier"),
      ]
        .filter(Boolean)
        .join(". ")}
      // Not `disabled`, which would drop keyboard focus on every change.
      aria-disabled={disabled}
      onClick={(event) =>
        !disabled && onAsk({ from: from.id, to: to.id }, event.currentTarget)
      }
      className={cn(
        "flex min-h-9 w-full items-center justify-between gap-2 rounded text-left text-xs aria-disabled:cursor-not-allowed aria-disabled:opacity-50",
        ring
      )}
    >
      <span className="min-w-0">
        <span className="block font-medium [overflow-wrap:anywhere]">
          {t("callSync.from", { device: from.name })}
        </span>
        {link?.earlier && (
          <span className="block text-muted-foreground">{t("callSync.where.earlier")}</span>
        )}
      </span>
      <span
        aria-hidden="true"
        className={cn(
          "flex h-5 w-9 shrink-0 items-center rounded-full px-0.5 transition-colors duration-150",
          link ? "bg-primary" : "bg-muted-foreground/70"
        )}
      >
        <span
          className={cn(
            "size-4 rounded-full bg-white transition-transform duration-150 motion-reduce:transition-none",
            link && "translate-x-4"
          )}
        />
      </span>
    </button>
  );
}

function CallList({
  hub,
  where,
  work,
  lit,
  onLit,
  group,
  label,
}: Shared & { group: CallGroup; label: string }) {
  const { t, i18n } = useTranslation();
  const titlesOn = hub.devices[0].name;
  const [all, setAll] = useState(false);
  // A picked call shows even when it is further down than the recent ones.
  const calls = group.calls.filter((call, index) => all || index < RECENT || call.id === lit);
  const date = (value: string) =>
    new Date(value).toLocaleString(i18n.language, {
      month: "short",
      day: "numeric",
      ...(new Date(value).getFullYear() !== new Date().getFullYear() && { year: "numeric" }),
      hour: "numeric",
      minute: "2-digit",
    });
  const marks = {
    keep: t("callSync.where.kept"),
    work: t("callSync.where.workCall", { work }),
    ask: t("callSync.question", { work }),
    waiting: t("callSync.where.waiting"),
    changes: t("callSync.where.changes"),
    old: t("callSync.where.old"),
  };
  const toggle = all
    ? t("callSync.where.showFewer")
    : t("callSync.where.showAll", { total: group.calls.length });
  return (
    <>
      <ul className="-mx-2" aria-label={label}>
        {calls.map(({ id, mark, chosen }) => {
          const late = mark === "waiting" || mark === "changes";
          return (
            <li key={id}>
              <button
                type="button"
                data-where-call={id}
                aria-pressed={lit === id}
                onClick={() => onLit(lit === id ? null : id)}
                className={cn(
                  "w-full rounded px-2 py-1.5 text-left",
                  ring,
                  lit === id ? "bg-muted shadow-[inset_0_0_0_1.5px_var(--color-primary)]" : "hover:bg-muted/60"
                )}
              >
                <span
                  className={cn(
                    "line-clamp-2 text-sm leading-snug [overflow-wrap:anywhere]",
                    mark === "waiting" && "text-muted-foreground"
                  )}
                >
                  {where!.calls[id].title || t("meetings.untitled")}
                </span>
                <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs tabular-nums text-muted-foreground">
                  <span>{date(where!.calls[id].createdAt)}</span>
                  {mark && (
                    <span
                      className={cn(
                        "inline-flex items-center gap-1 font-medium",
                        late || mark === "ask" ? amber : "text-foreground"
                      )}
                    >
                      {late && <Clock className="size-3" aria-hidden="true" />}
                      {marks[mark]}
                    </span>
                  )}
                  {chosen && <span>{t("callSync.where.chosen")}</span>}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {group.calls.length > RECENT && (
        <button
          type="button"
          aria-expanded={all}
          aria-label={`${toggle}. ${label}`}
          onClick={() => setAll(!all)}
          className={cn("min-h-7 rounded text-xs font-medium underline underline-offset-2", ring)}
        >
          {toggle}
        </button>
      )}
      {group.unlisted > 0 && (
        <p className="py-1 text-xs text-muted-foreground">
          {t("callSync.where.unlisted", { hub: titlesOn, total: group.unlisted })}
        </p>
      )}
      {group.unlistedWaiting > 0 && (
        <p className={cn("flex items-center gap-1 py-1 text-xs", amber)}>
          <Clock className="size-3 shrink-0" aria-hidden="true" />
          {t("callSync.where.unlistedWaiting", { hub: titlesOn, total: group.unlistedWaiting })}
        </p>
      )}
    </>
  );
}

/** Devices and arrows; the picked one's calls beside them. */
function DeviceMap(props: Shared) {
  const { hub, where, disabled, asking, onAsk, onDrop, lit } = props;
  const arrived = (from: Device, to: Device) => {
    const group = where?.devices[to.id]?.find((item) => item.from === from.id);
    return count(group ? [group] : []);
  };
  const { t } = useTranslation();
  const arrow = useId();
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [picked, setPicked] = useState(hub.devices[0].id);
  const { devices } = hub;
  const device = devices.find((item) => item.id === picked) || devices[0];
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const measure = () => setWidth(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const height = devices.length > 6 ? 600 : devices.length > 4 ? 500 : 420;
  const [nodeWidth, nodeHeight] = [width < 480 ? 104 : 136, 78];
  // This Mac at the top, the others around it.
  const spot = (id: string) => {
    const angle = (devices.findIndex((item) => item.id === id) / devices.length) * 2 * Math.PI;
    return {
      x: width / 2 + (width / 2 - nodeWidth / 2 - 4) * Math.sin(angle),
      y: height / 2 - (height / 2 - nodeHeight / 2 - 4) * Math.cos(angle),
    };
  };
  const arrows = devices
    .filter((from) => from.kind === "mac")
    .flatMap((from) => devices.filter((to) => to !== from).map((to) => ({ from, to })))
    .map(({ from, to }) => {
      const live = !!linkOf(hub, from.id, to.id);
      // A phone sends nothing, so picking it puts the switches on what comes in.
      const mine = from === device || (device.kind === "phone" && to === device);
      const [a, b] = [spot(from.id), spot(to.id)];
      const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      // Each direction bows to its own side, so a pair stays apart.
      const bow = Math.min(34, length / 6);
      const bend = {
        x: (a.x + b.x) / 2 - ((b.y - a.y) / length) * bow,
        y: (a.y + b.y) / 2 + ((b.x - a.x) / length) * bow,
      };
      // Where the line meets the edge of a device's box.
      const edge = ({ x, y }: { x: number; y: number }) => {
        const [dx, dy] = [bend.x - x, bend.y - y];
        const reach = Math.min(
          (nodeWidth / 2 + 5) / Math.abs(dx || 1e-6),
          (nodeHeight / 2 + 5) / Math.abs(dy || 1e-6)
        );
        return { x: x + dx * reach, y: y + dy * reach };
      };
      const [start, end] = [edge(a), edge(b)];
      return {
        from,
        to,
        live,
        mine,
        near: mine || to === device,
        path: `M${start.x} ${start.y}Q${bend.x} ${bend.y} ${end.x} ${end.y}`,
        middle: {
          left: (start.x + 2 * bend.x + end.x) / 4,
          top: (start.y + 2 * bend.y + end.y) / 4,
        },
      };
    })
    .filter(({ live, mine }) => live || mine)
    // The picked device's own lines go on top.
    .sort((a, b) => Number(a.near && a.live) - Number(b.near && b.live));

  return (
    <div className="grid items-start gap-4 min-[1200px]:grid-cols-[minmax(0,1.6fr)_minmax(16rem,1fr)]">
      <div ref={box} data-map className="relative w-full" style={{ height }}>
        {width > 0 && (
          <>
            <svg aria-hidden="true" className="absolute inset-0 size-full">
              <defs>
                {["near", "far"].map((name) => (
                  <marker
                    key={name}
                    id={`${arrow}${name}`}
                    viewBox="0 0 8 8"
                    refX="7"
                    refY="4"
                    markerWidth="9"
                    markerHeight="9"
                    markerUnits="userSpaceOnUse"
                    orient="auto"
                  >
                    <path
                      d="M0 0L8 4L0 8z"
                      className={name === "near" ? "fill-foreground" : "fill-muted-foreground/50"}
                    />
                  </marker>
                ))}
              </defs>
              {arrows.map(({ from, to, live, near, path }) => (
                <path
                  key={`${from.id}>${to.id}`}
                  d={path}
                  fill="none"
                  strokeWidth={live && near ? 1.8 : 1.2}
                  strokeDasharray={live ? undefined : "3 5"}
                  markerEnd={live ? `url(#${arrow}${near ? "near" : "far"})` : undefined}
                  className={live && near ? "stroke-foreground" : "stroke-muted-foreground/50"}
                />
              ))}
            </svg>
            {devices.map((item) => {
              const { x, y } = spot(item.id);
              const on = item === device;
              const call = callOn(where, item.id, lit);
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={on}
                  title={item.name}
                  onClick={() => {
                    if (item !== device) onDrop();
                    setPicked(item.id);
                  }}
                  style={{ left: x, top: y, width: nodeWidth, height: nodeHeight }}
                  className={cn(
                    "absolute flex -translate-x-1/2 -translate-y-1/2 flex-col items-center justify-center rounded-lg px-2 text-center text-xs tabular-nums shadow-[var(--shadow-card)] transition-colors duration-150",
                    ring,
                    // On every device that has the picked call; dashed while it waits.
                    call && "outline-2 outline-offset-2 outline-foreground",
                    call?.mark === "waiting" && "outline-dashed",
                    on
                      ? "bg-primary text-primary-foreground"
                      : "bg-card text-muted-foreground hover:bg-muted [&_[data-waiting]]:text-amber-800 dark:[&_[data-waiting]]:text-amber-300"
                  )}
                >
                  <DeviceIcon device={item} />
                  <span
                    className={cn("w-full truncate text-sm font-semibold", !on && "text-foreground")}
                  >
                    {item.name}
                  </span>
                  {where && <Counts device={item} groups={where.devices[item.id] || []} />}
                </button>
              );
            })}
            {/* What comes in is only a number; its switch is on the device that sends. */}
            {where &&
              arrows
                .filter(({ near, mine }) => near && !mine)
                .map(({ from, to, middle }) => (
                  <span
                    key={`${from.id}>${to.id}`}
                    aria-hidden="true"
                    style={middle}
                    className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded bg-background px-1.5 text-xs font-semibold tabular-nums"
                  >
                    {arrived(from, to).here}
                  </span>
                ))}
            {arrows
              .filter(({ mine }) => mine)
              .map(({ from, to, live, middle }) => {
                const { here, waiting } = arrived(from, to);
                const label = [
                  t("callSync.linkName", { from: from.name, to: to.name }),
                  where && live && t("callSync.where.total", { total: here }),
                  waiting > 0 && t("callSync.where.waitingCount", { total: waiting }),
                ]
                  .filter(Boolean)
                  .join(". ");
                return (
                  <button
                    key={`${from.id}>${to.id}`}
                    type="button"
                    role="switch"
                    data-link={`${from.id}>${to.id}`}
                    aria-checked={live}
                    aria-label={label}
                    title={label}
                    aria-disabled={disabled}
                    onClick={(event) =>
                      !disabled && onAsk({ from: from.id, to: to.id }, event.currentTarget)
                    }
                    style={middle}
                    className={cn(
                      "absolute inline-flex h-8 min-w-8 -translate-x-1/2 -translate-y-1/2 items-center justify-center gap-1 rounded-full px-2 text-xs font-semibold tabular-nums aria-disabled:cursor-not-allowed aria-disabled:opacity-50",
                      ring,
                      asking?.from === from.id &&
                        asking.to === to.id &&
                        "outline-2 outline-offset-2 outline-foreground",
                      !live
                        ? "bg-background text-foreground shadow-[inset_0_0_0_1.5px_var(--color-muted-foreground)] hover:bg-muted"
                        : waiting
                          ? "bg-amber-100 text-amber-900 shadow-[inset_0_0_0_1px_var(--color-amber-300)] dark:bg-amber-950 dark:text-amber-200"
                          : "bg-primary text-primary-foreground"
                    )}
                  >
                    {!live ? "+" : where ? here : "✓"}
                    {live && waiting > 0 && (
                      <>
                        <Clock className="size-3" aria-hidden="true" />+{waiting}
                      </>
                    )}
                  </button>
                );
              })}
          </>
        )}
      </div>
      <div className="flex min-w-0 flex-col gap-3">
        {asking && props.question}
        <DeviceCalls key={device.id} {...props} device={device} />
      </div>
    </div>
  );
}
