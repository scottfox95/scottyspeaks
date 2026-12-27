import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CallList, Profile, Receives, type ViewProps } from "./parts";

/** One card per device: who it receives from, and the calls on it. */
export function DeviceColumns({ fits, ...view }: ViewProps & { fits: number }) {
  const { devices } = view.hub;
  const { t } = useTranslation();
  const rail = useRef<HTMLDivElement>(null);
  const names = useRef<HTMLElement>(null);
  const [showing, setShowing] = useState(0);
  // With one card at a time, its name is marked and kept in view.
  const follow = () => {
    const box = rail.current!;
    if (fits > 1 || !box.clientWidth) return;
    const gaps = [...box.children].map((card) =>
      Math.abs((card as HTMLElement).offsetLeft - box.offsetLeft - box.scrollLeft)
    );
    const next = gaps.indexOf(Math.min(...gaps));
    if (next === showing) return;
    setShowing(next);
    const name = names.current?.children[next] as HTMLElement | undefined;
    if (name) names.current!.scrollLeft = name.offsetLeft - names.current!.offsetLeft - 40;
  };
  return (
    <>
      {devices.length > fits && (
        <nav ref={names} className="cd-jump" aria-label={t("callSync.where.devices")}>
          {devices.map((device, index) => (
            <button
              key={device.id}
              type="button"
              title={device.name}
              aria-current={fits === 1 && index === showing ? "true" : undefined}
              onClick={() => {
                const card = rail.current?.children[index] as HTMLElement | undefined;
                card?.scrollIntoView({ block: "nearest", inline: "start" });
                card?.focus({ preventScroll: true });
              }}
            >
              {device.name}
            </button>
          ))}
        </nav>
      )}
      <div className="cd-rail" ref={rail} onScroll={follow}>
        {devices.map((device) => (
          <article
            key={device.id}
            tabIndex={-1}
            aria-label={device.name}
            data-device={device.name}
            className="cd-column"
          >
            <Profile {...view} device={device} />
            <Receives {...view} device={device} />
            <section>
              <h4 className="cd-label">{t("callSync.where.callsTitle")}</h4>
              <CallList {...view} device={device} />
            </section>
          </article>
        ))}
      </div>
    </>
  );
}
