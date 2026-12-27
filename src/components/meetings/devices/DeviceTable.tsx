import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { ArrowRight, Clock } from "lucide-react";
import { cn } from "../../lib/utils";
import { DeviceArt, DeviceIcon, tintOf } from "./DeviceArt";
import { matching, type Source } from "./model";
import {
  CountOn,
  LinkSwitch,
  MarkOf,
  ShowAll,
  hides,
  partial,
  recent,
  useWords,
  type ViewProps,
} from "./parts";

/** One row per call, one column per device, grouped by the Mac that recorded it. */
export function DeviceTable(view: ViewProps) {
  const { hub, where, sources, query, onOpen } = view;
  const { t } = useTranslation();
  const shown = query ? sources.filter(({ calls }) => matching(calls, query).length) : sources;
  // Each Mac's row of switches stays in view under the heading, whose height
  // depends on the names.
  const box = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLTableSectionElement>(null);
  useLayoutEffect(() => {
    const watch = new ResizeObserver(() =>
      box.current?.style.setProperty("--cd-head", `${head.current?.offsetHeight || 0}px`)
    );
    watch.observe(head.current!);
    return () => watch.disconnect();
  }, []);
  return (
    <>
      <div
        ref={box}
        className="cd-table"
        style={{ "--cd-devices": hub.devices.length } as CSSProperties}
      >
        <table aria-label={t("callSync.where.title")}>
          <thead ref={head}>
            <tr>
              <th scope="col">{t("callSync.where.recording")}</th>
              {hub.devices.map((device) => (
                <th key={device.id} scope="col" className={`cd-${tintOf(device, hub.devices)}`}>
                  <button
                    type="button"
                    data-open-device={device.id}
                    onClick={() => onOpen({ kind: "device", id: device.id })}
                  >
                    <DeviceArt device={device} devices={hub.devices} />
                    <b>{device.name}</b>
                    <span className="cd-quiet tabular-nums">
                      <CountOn device={device} where={where} />
                    </span>
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          {shown.map((source) => (
            <Recorded key={source.device?.id ?? ""} source={source} {...view} />
          ))}
        </table>
        {!shown.length && (
          <p className="cd-quiet px-5 py-8 text-center">{t("callSync.phone.noMatch")}</p>
        )}
      </div>
      <div className="cd-legend">
        {(["recorded", "here", "keep", "old"] as const).map((mark) => (
          <MarkOf key={mark} copy={{ mark, chosen: false }} />
        ))}
        {hub.devices.some(({ lastSeenAt, kind }) => lastSeenAt && kind === "mac") && (
          <span className="cd-quiet">{t("callSync.where.atLeast")}</span>
        )}
      </div>
    </>
  );
}

function Recorded({ source, ...view }: ViewProps & { source: Source }) {
  const { hub, where, query, onOpen } = view;
  const { t } = useTranslation();
  const words = useWords();
  const [all, setAll] = useState(false);
  const { device, uncounted, more } = source;
  const found = matching(source.calls, query);
  const calls = all || query ? found : recent(found);
  const some = !!device && partial(device);
  const name = device?.name ?? t("callSync.where.fromRemoved");
  return (
    <tbody>
      <tr className="cd-rule">
        <th scope="rowgroup">
          <span>
            {device && <DeviceIcon device={device} />}
            {device ? t("callSync.where.sender", { name }) : name}
            {device && <ArrowRight className="size-4 shrink-0" aria-hidden="true" />}
          </span>
        </th>
        {hub.devices.map((to) => (
          <td key={to.id}>
            {device && device.id === to.id ? (
              <span className="cd-quiet">{t("callSync.where.source")}</span>
            ) : (
              device && <LinkSwitch {...view} from={device} to={to} />
            )}
          </td>
        ))}
      </tr>
      {calls.map((call) => (
        // The button in the first cell is the keyboard's way in; its press lands here too.
        <tr
          key={call.id}
          className="cd-entry link"
          data-where-call={call.id}
          onClick={() => onOpen({ kind: "call", id: call.id })}
        >
          <th scope="row">
            <button type="button">
              <span className="cd-title">{words.title(call)}</span>
              <span className="cd-quiet tabular-nums">{words.when(call.createdAt)}</span>
            </button>
          </th>
          {hub.devices.map((to) => {
            const copy = call.on[to.id];
            return (
              <td key={to.id}>
                {copy ? (
                  <MarkOf copy={copy} quiet={copy.mark !== "waiting" && copy.mark !== "changes"} />
                ) : (
                  <span className="cd-dash">–</span>
                )}
              </td>
            );
          })}
        </tr>
      ))}
      {!query && hides(found) && (
        <tr className="cd-entry">
          <th scope="row">
            <ShowAll all={all} total={found.length} label={name} onChange={setAll} />
          </th>
          <td colSpan={hub.devices.length} />
        </tr>
      )}
      {!query && more > 0 && (
        <tr className="cd-entry">
          <th scope="row" className="cd-quiet">
            {found.length ? words.more(more) : words.calls(more, some)}
          </th>
          {hub.devices.map((to) => {
            const count = uncounted[to.id];
            return (
              <td key={to.id} className="cd-quiet tabular-nums">
                {count?.here || (!count?.waiting && <span className="cd-dash">–</span>)}
                {!!count?.waiting && (
                  <span
                    className={cn("cd-mark waiting", count.here && "ml-2")}
                    title={t("callSync.where.waitingCount", { total: count.waiting })}
                  >
                    <Clock aria-hidden="true" />
                    <span className="sr-only">{words.marks.waiting}</span>
                    {count.waiting}
                  </span>
                )}
              </td>
            );
          })}
        </tr>
      )}
      {where && !found.length && !more && (
        <tr className="cd-entry">
          <th scope="row" className="cd-quiet">
            {t(some ? "callSync.where.noneKnown" : "callSync.where.none")}
          </th>
          <td colSpan={hub.devices.length} />
        </tr>
      )}
    </tbody>
  );
}
