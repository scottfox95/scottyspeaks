import { useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { ArrowRight, ChevronLeft, Clock, Spline } from "lucide-react";
import { cn } from "../../lib/utils";
import { DeviceArt, tintOf } from "./DeviceArt";
import { DeviceDetail, RouteDetail } from "./details";
import { layout, routes } from "./mapLayout";
import { firstPanel, linkOf, type Device } from "./model";
import { CountOn, Kind, along, useWords, type ViewProps } from "./parts";

interface Drag {
  from: Device;
  pointer: number;
  start: { x: number; y: number };
  at: { x: number; y: number };
  moved: boolean;
  target: string | null;
}

/** The devices and who sends to whom. Dragging from a Mac to a device starts a link. */
export function DeviceMap(view: ViewProps) {
  const { hub, where, narrow, disabled, onOpen } = view;
  const { devices, links } = hub;
  const { t } = useTranslation();
  const words = useWords();
  const canvas = useRef<HTMLDivElement>(null);
  const inspector = useRef<HTMLElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [picked, setPicked] = useState(devices[0].id);
  const [route, setRoute] = useState<{ from: string; to: string } | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const justDragged = useRef(false);

  useLayoutEffect(() => {
    const box = canvas.current!;
    // Hidden while a call is open: keep the last size.
    const measure = () =>
      box.clientWidth && setSize({ width: box.clientWidth, height: box.clientHeight });
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    measure();
    return () => watch.disconnect();
  }, []);

  const find = (id: string) => devices.find((device) => device.id === id);
  const selected = find(picked) || devices[0];
  const from = route && find(route.from);
  const to = route && find(route.to);
  // With many links at once, only the selected device's are drawn.
  const star = devices.length > 4;
  const few = star || links.length > 5;
  const { node, points } = layout(devices.length, devices.indexOf(selected), size, narrow);
  const near = (link: { from: string; to: string }) =>
    from && to
      ? link.from === from.id && link.to === to.id
      : link.from === selected.id || link.to === selected.id;
  const drawn = routes(
    links
      .filter((link) => !few || link.from === selected.id || link.to === selected.id)
      .map((link) => ({
        ...link,
        a: devices.findIndex(({ id }) => id === link.from),
        b: devices.findIndex(({ id }) => id === link.to),
        both: !!linkOf(hub, link.to, link.from),
      })),
    points,
    node,
    narrow
  );

  const open = (link: { from: string; to: string }) => {
    if (narrow) return onOpen({ kind: "route", from: link.from, to: link.to });
    if (link.from !== selected.id && link.to !== selected.id) setPicked(link.from);
    setRoute({ from: link.from, to: link.to });
    inspector.current?.scrollTo({ top: 0 });
  };
  const place = (event: PointerEvent) => {
    const box = canvas.current!.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  const grab = (event: PointerEvent<HTMLButtonElement>, device: Device) => {
    if (disabled || event.button !== 0 || !event.isPrimary || device.kind !== "mac") return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const start = place(event);
    const { pointerId: pointer } = event;
    setDrag({ from: device, pointer, start, at: start, moved: false, target: null });
  };
  const move = (event: PointerEvent) => {
    if (!drag || drag.pointer !== event.pointerId) return;
    const at = place(event);
    if (!drag.moved && Math.hypot(at.x - drag.start.x, at.y - drag.start.y) < 7) return;
    const over = document
      .elementFromPoint(event.clientX, event.clientY)
      ?.closest<HTMLElement>("[data-node]")?.dataset.node;
    setDrag({ ...drag, at, moved: true, target: over && over !== drag.from.id ? over : null });
  };
  const drop = (event: PointerEvent) => {
    if (!drag || drag.pointer !== event.pointerId) return;
    setDrag(null);
    if (!drag.moved) return;
    // The click that follows a drag isn't a choice.
    justDragged.current = true;
    setTimeout(() => (justDragged.current = false), 100);
    if (event.type === "pointercancel" || !drag.target) return;
    const link = { from: drag.from.id, to: drag.target };
    if (linkOf(hub, link.from, link.to)) return open(link);
    // Selected, so the new line is drawn even when only one device's lines are.
    setPicked(link.from);
    setRoute(null);
    onOpen({ kind: "link", ...link });
  };

  return (
    <div className="cd-workspace" data-map>
      <div className="cd-canvas-wrap">
        <div
          ref={canvas}
          className={cn("cd-canvas", star && "star")}
          style={devices.length > 7 ? { minHeight: devices.length * 76 } : undefined}
          onPointerMove={move}
          onPointerUp={drop}
          onPointerCancel={drop}
        >
          <svg className="cd-lines" aria-hidden="true">
            {drawn.map(({ from: a, to: b, path }) => (
              <path key={`${a}>${b}`} d={path} className={cn(near({ from: a, to: b }) && "near")} />
            ))}
            {drag?.moved && (
              <path
                className="drag"
                d={`M${drag.start.x} ${drag.start.y}L${drag.at.x} ${drag.at.y}`}
              />
            )}
          </svg>
          {devices.map((device, index) => (
            <button
              key={device.id}
              type="button"
              data-node={device.id}
              title={device.name}
              aria-pressed={
                from && to ? device.id === from.id || device.id === to.id : device === selected
              }
              className={cn(
                "cd-node",
                `cd-${tintOf(device, devices)}`,
                device.kind,
                drag?.target === device.id && "target"
              )}
              style={{
                left: points[index].x,
                top: points[index].y,
                width: node.width,
                height: node.height,
              }}
              onPointerDown={(event) => grab(event, device)}
              onClick={() => {
                if (justDragged.current) return;
                setPicked(device.id);
                setRoute(null);
                if (narrow) onOpen({ kind: "device", id: device.id });
              }}
            >
              <DeviceArt device={device} devices={devices} className="cd-node-art" />
              <b>{device.name}</b>
              <small className="cd-quiet tabular-nums">
                {!device.lastSeenAt && !narrow && `${t("callSync.where.hub")} · `}
                {where ? <CountOn device={device} where={where} /> : <Kind device={device} />}
              </small>
            </button>
          ))}
          {drawn.map(({ from: a, to: b, chip, angle }) => {
            const count = along(where, a, b);
            const name = t("callSync.linkName", { from: find(a)?.name, to: find(b)?.name });
            const label = [
              name,
              where && words.calls(count.here),
              count.waiting > 0 && t("callSync.where.waitingCount", { total: count.waiting }),
            ]
              .filter(Boolean)
              .join(". ");
            return (
              <button
                key={`${a}>${b}`}
                type="button"
                data-route={`${a}>${b}`}
                aria-label={label}
                title={label}
                aria-pressed={from?.id === a && to?.id === b}
                className={cn("cd-edge", near({ from: a, to: b }) && "near")}
                style={{ left: chip.x, top: chip.y } as CSSProperties}
                onClick={() => open({ from: a, to: b })}
              >
                <span className="tabular-nums">
                  <ArrowRight style={{ rotate: `${angle}deg` }} aria-hidden="true" />
                  {where && (count.here > 0 || !count.waiting) && count.here}
                  {count.waiting > 0 && (
                    <>
                      <Clock className="cd-edge-late" aria-hidden="true" />
                      {count.waiting}
                    </>
                  )}
                </span>
              </button>
            );
          })}
        </div>
        <p className="cd-hint cd-quiet">
          <Spline className="size-4 shrink-0" aria-hidden="true" />
          <span>
            {t("callSync.where.dragHint")}{" "}
            {few && t("callSync.where.showing", { name: selected.name })}
          </span>
        </p>
      </div>
      {!narrow && (
        <aside ref={inspector} className="cd-inspector" aria-label={selected.name}>
          {from && to ? (
            <>
              <button
                type="button"
                className="cd-back"
                autoFocus
                onClick={() => {
                  setRoute(null);
                  canvas.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
                }}
              >
                <ChevronLeft className="size-4" aria-hidden="true" />
                {selected.name}
              </button>
              <h3 className="cd-heading">
                {t("callSync.linkName", { from: from.name, to: to.name })}
              </h3>
              <RouteDetail key={`${from.id}>${to.id}`} {...view} from={from} to={to} />
            </>
          ) : (
            <>
              <h3 className="cd-heading">{selected.name}</h3>
              <DeviceDetail key={selected.id} {...view} device={selected} first={firstPanel(where, selected)} />
            </>
          )}
        </aside>
      )}
    </div>
  );
}
