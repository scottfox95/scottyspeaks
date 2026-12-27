// The hub's page: which calls are on which device, and who sends to whom.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronLeft, Columns3, Search, Table2, Waypoints } from "lucide-react";
import type { CallSyncStatus, WhereCalls } from "../../../types/callSync";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../../ui/dialog";
import { Input } from "../../ui/input";
import { useHubMessage, useSyncRun } from "../callSyncShared";
import { DeviceArtDefs } from "./DeviceArt";
import { DeviceColumns } from "./DeviceColumns";
import { DeviceMap } from "./DeviceMap";
import { DeviceTable } from "./DeviceTable";
import { CallDetail, DeviceDetail, LinkQuestion, RouteDetail } from "./details";
import { firstPanel, sourcesOf, type Hub } from "./model";
import { useWords, type Sheet, type ViewProps } from "./parts";
import "./callDevices.css";

type View = "table" | "columns" | "map";
const VIEWS = [
  ["columns", Columns3],
  ["map", Waypoints],
  ["table", Table2],
] as const;
const SAVED = "callDevicesView";
const saved = () => {
  const value = localStorage.getItem(SAVED);
  return VIEWS.some(([view]) => view === value) ? (value as View) : null;
};

export function CallDevices({
  status,
  hub,
  hidden,
  onStatus,
  onOpenCall,
}: {
  status: CallSyncStatus;
  hub: Hub;
  /** Out of sight but as it was left, while a call or the settings are open. */
  hidden: boolean;
  onStatus: (status: CallSyncStatus) => void;
  onOpenCall: (id: string) => void;
}) {
  const { t } = useTranslation();
  const words = useWords();
  const api = window.electronAPI.callSync!;
  const { busy, error, run, clear } = useSyncRun(onStatus);
  const message = useHubMessage(status.on, hub);
  const [where, setWhere] = useState<WhereCalls | null>(null);
  // Why the calls below may be out of date.
  const [stale, setStale] = useState("");
  const [tries, setTries] = useState(0);
  const [chosen, setChosen] = useState<View | null>(saved);
  const [query, setQuery] = useState("");
  const [width, setWidth] = useState(0);
  // The last one is showing; Back goes to the one before, which stays as it was.
  const [sheets, setSheets] = useState<Sheet[]>([]);
  const page = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const body = useRef<HTMLDivElement>(null);
  /** What opened each sheet, to give focus back to. */
  const openers = useRef<(Element | null)[]>([]);

  useLayoutEffect(() => {
    const measure = () => page.current!.clientWidth && setWidth(page.current!.clientWidth);
    const watch = new ResizeObserver(measure);
    watch.observe(page.current!);
    measure();
    return () => watch.disconnect();
  }, []);
  // The status changes whenever a call or a link does.
  useEffect(() => {
    let current = true;
    void api
      .whereCalls()
      .then((result) => {
        if (!result.success) throw new Error("error" in result ? result.error : "");
        if (!current) return;
        setWhere(result.data);
        setStale("");
      })
      .catch((e) => current && setStale(e instanceof Error ? e.message : String(e)));
    return () => {
      current = false;
    };
  }, [api, hub, tries]);

  const sources = useMemo(() => sourcesOf(hub, where), [hub, where]);
  const narrow = width <= 700;
  const view = chosen || (narrow ? "columns" : "table");
  const disabled = busy || !!message;
  const device = (id: string) => hub.devices.find((item) => item.id === id);
  const props: ViewProps = {
    hub,
    where,
    sources,
    query: query.trim(),
    disabled,
    narrow,
    onOpen: (sheet) => {
      clear();
      openers.current = [...openers.current.slice(0, open.length), document.activeElement];
      setSheets([...open.map((item) => item.sheet), sheet]);
    },
    onRemove: ({ id }) => {
      setSheets([]);
      void run(api.removeDevice({ id })).then(() => {
        // The button that led here went with the device.
        if (document.activeElement === document.body) heading.current?.focus();
      });
    },
  };

  // Null once what it was about is gone.
  const describe = (sheet: Sheet) => {
    if (sheet.kind === "device") {
      const item = device(sheet.id);
      return (
        item && {
          title: item.name,
          body: (
            <DeviceDetail
              {...props}
              query=""
              device={item}
              first={view === "map" ? firstPanel(where, item) : "connections"}
            />
          ),
        }
      );
    }
    if (sheet.kind === "call") {
      const call = sources.flatMap(({ calls }) => calls).find(({ id }) => id === sheet.id);
      const recorder = call?.from && device(call.from);
      return (
        call && {
          title: words.title(call),
          about: [
            words.at(call.createdAt),
            recorder
              ? t("callSync.where.recordedOn", { device: recorder.name })
              : t("callSync.where.fromRemoved"),
          ].join(" · "),
          body: (
            <CallDetail
              call={call}
              hub={hub}
              onOpenCall={(id) => {
                setSheets([]);
                onOpenCall(id);
              }}
            />
          ),
        }
      );
    }
    const [from, to] = [device(sheet.from), device(sheet.to)];
    if (!from || !to) return null;
    const names = { from: from.name, to: to.name };
    if (sheet.kind === "route")
      return {
        title: t("callSync.linkName", names),
        body: <RouteDetail {...props} query="" from={from} to={to} />,
      };
    const on = hub.links.some((link) => link.from === from.id && link.to === to.id);
    return {
      title: t(on ? "callSync.linkStop" : "callSync.linkStart", names),
      body: (
        <LinkQuestion
          hub={hub}
          from={from}
          to={to}
          disabled={disabled}
          onCancel={() => back(sheet)}
          onAnswer={(choice) =>
            // Stays open, with the reason, when it didn't work.
            void run(api.setLink({ from: from.id, to: to.id, ...choice })).then(
              (done) => done && back(sheet)
            )
          }
        />
      ),
    };
  };
  const open = sheets.flatMap((sheet) => {
    const content = describe(sheet);
    return content ? [{ sheet, ...content }] : [];
  });
  function back(from = open.at(-1)?.sheet) {
    clear();
    setSheets((all) => all.filter((sheet) => sheet !== from));
  }
  // Stays filled in while it fades out.
  const last = useRef(open);
  if (open.length) last.current = open;
  const shown = last.current;
  const top = shown.at(-1);
  const depth = open.length;
  // The dialog looks after the first one's focus; the rest open and close inside it.
  const wasDeep = useRef(0);
  useEffect(() => {
    const closed = depth < wasDeep.current;
    wasDeep.current = depth;
    if (closed && depth) {
      const opener = openers.current[depth];
      if (opener instanceof HTMLElement) opener.focus();
    }
    if (closed || depth < 2) return;
    const layer = body.current?.lastElementChild;
    if (layer?.contains(document.activeElement)) return;
    layer?.querySelector<HTMLElement>("input:checked, button")?.focus();
  }, [depth]);

  return (
    <section
      ref={page}
      className="cd cd-page"
      hidden={hidden}
      aria-labelledby="call-devices"
      data-call-devices
    >
      <DeviceArtDefs />
      <header className="cd-bar">
        <h2 ref={heading} id="call-devices" tabIndex={-1}>
          {t("callSync.where.title")}
        </h2>
        <div className="cd-segments" role="group" aria-label={t("callSync.where.view")}>
          {VIEWS.map(([value, Icon]) => (
            <button
              key={value}
              type="button"
              aria-pressed={view === value}
              onClick={() => {
                localStorage.setItem(SAVED, value);
                setChosen(value);
              }}
            >
              <Icon className="size-4 shrink-0" aria-hidden="true" />
              {t(`callSync.where.${value}`)}
            </button>
          ))}
        </div>
        {view !== "map" || !narrow ? (
          <label className="cd-search">
            <span className="sr-only">{t("callSync.phone.search")}</span>
            <Search className="size-4" aria-hidden="true" />
            <Input
              type="search"
              value={query}
              placeholder={t("callSync.phone.search")}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
        ) : null}
      </header>
      {(message || error) && (
        <p role={error ? "alert" : "status"} className={error ? "cd-alert" : "cd-status"}>
          {error || message}
        </p>
      )}
      {stale && (
        <p role="alert" className="cd-alert">
          {stale}{" "}
          <button type="button" className="underline" onClick={() => setTries(tries + 1)}>
            {t("callSync.phone.tryAgain")}
          </button>
        </p>
      )}
      <div className="cd-body">
        {width > 0 &&
          (view === "table" ? (
            <DeviceTable {...props} />
          ) : view === "columns" ? (
            <DeviceColumns {...props} fits={narrow ? 1 : width <= 940 ? 3 : 4} />
          ) : (
            <DeviceMap {...props} />
          ))}
      </div>
      <Dialog open={depth > 0} onOpenChange={(stay) => !stay && setSheets([])}>
        <DialogContent
          className="cd cd-sheet"
          aria-describedby={undefined}
          onEscapeKeyDown={(event) => {
            if (depth < 2) return;
            event.preventDefault();
            back();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const from = openers.current[0];
            (from instanceof HTMLElement && from.isConnected && from !== document.body
              ? from
              : heading.current
            )?.focus();
          }}
        >
          <div className="flex flex-col gap-1 pr-8">
            {shown.length > 1 && (
              <button type="button" className="cd-back self-start" onClick={() => back()}>
                <ChevronLeft className="size-4 shrink-0" aria-hidden="true" />
                {shown.at(-2)?.title}
              </button>
            )}
            <DialogTitle className="cd-sheet-title">{top?.title}</DialogTitle>
            {top && "about" in top && (
              <DialogDescription className="cd-quiet">{top.about}</DialogDescription>
            )}
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div ref={body}>
            {shown.map((item, index) => (
              <div
                key={`${index} ${JSON.stringify(item.sheet)}`}
                hidden={index < shown.length - 1}
              >
                {item.body}
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
