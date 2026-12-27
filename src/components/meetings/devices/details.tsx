// What opens from the three views: a device, one direction, one call, and the
// question before a direction is turned on or off.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowRight } from "lucide-react";
import { Button } from "../../ui/button";
import { ConfirmButton } from "../ConfirmButton";
import { DeviceArt, DeviceIcon } from "./DeviceArt";
import { linkOf, type Call, type Device, type Hub } from "./model";
import {
  About,
  CallList,
  LinkSwitch,
  MarkOf,
  Receives,
  Sends,
  useWords,
  type ViewProps,
} from "./parts";

export function DeviceDetail({
  device,
  first,
  ...view
}: ViewProps & { device: Device; first: "calls" | "connections" }) {
  const { t } = useTranslation();
  const words = useWords();
  const [panel, setPanel] = useState(first);
  const remove = t("callSync.removeDevice", { name: device.name });
  return (
    <div className="cd-detail">
      <p>
        <About device={device} where={view.where} />
      </p>
      <div className="cd-segments">
        {(["calls", "connections"] as const).map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={panel === value}
            onClick={() => setPanel(value)}
          >
            {t(value === "calls" ? "callSync.where.callsTitle" : "callSync.where.connections")}
          </button>
        ))}
      </div>
      {panel === "calls" ? (
        <CallList {...view} device={device} />
      ) : (
        <>
          <Receives {...view} device={device} />
          <Sends {...view} device={device} />
          {device.lastSeenAt && (
            <section>
              <p className="cd-quiet">
                {t("callSync.lastSeen", { time: words.at(device.lastSeenAt) })}
              </p>
              <div className="mt-1 [&>button]:-ml-3">
                <ConfirmButton
                  label={remove}
                  message={`${remove}? ${t(
                    device.kind === "phone" ? "callSync.removePhoneHelp" : "callSync.removeMacHelp"
                  )}`}
                  action={t("callSync.remove")}
                  disabled={view.disabled}
                  onConfirm={() => view.onRemove(device)}
                />
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}

export function RouteDetail({ from, to, ...view }: ViewProps & { from: Device; to: Device }) {
  const { t } = useTranslation();
  const link = linkOf(view.hub, from.id, to.id);
  return (
    <div className="cd-detail">
      <div className="cd-line">
        <span>
          <span>
            {link ? t("callSync.isOn") : t("callSync.isOff")}
            {link?.earlier && (
              <span className="cd-quiet block">{t("callSync.where.earlier")}</span>
            )}
          </span>
        </span>
        <LinkSwitch {...view} from={from} to={to} />
      </div>
      <section>
        <h4 className="cd-label">{t("callSync.where.callsTitle")}</h4>
        <CallList {...view} device={to} from={from.id} />
      </section>
    </div>
  );
}

/** Every device that has the call, or is getting it. */
export function CallDetail({
  call,
  hub,
  onOpenCall,
}: {
  call: Call;
  hub: Hub;
  onOpenCall: (id: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="cd-detail">
      <ul>
        {hub.devices
          .filter(({ id }) => call.on[id])
          .map((device) => {
            const copy = call.on[device.id];
            const chosen = copy.chosen && copy.mark !== "recorded" && copy.mark !== "keep";
            return (
              <li key={device.id} className="cd-line">
                <span>
                  <DeviceIcon device={device} className="text-muted-foreground" />
                  <span>
                    {device.name}
                    {chosen && (
                      <span className="cd-quiet block">{t("callSync.where.chosen")}</span>
                    )}
                  </span>
                </span>
                <MarkOf copy={copy} />
              </li>
            );
          })}
      </ul>
      <Button size="sm" variant="outline" onClick={() => onOpenCall(call.id)}>
        {t("callSync.where.openCall")}
      </Button>
    </div>
  );
}

/** Says what turning one direction on or off does, before it does it. */
export function LinkQuestion({
  hub,
  from,
  to,
  disabled,
  onAnswer,
  onCancel,
}: {
  hub: Hub;
  from: Device;
  to: Device;
  disabled: boolean;
  onAnswer: (choice: { on: boolean; earlier?: boolean; told?: boolean }) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  // From now on is always the one already chosen; on a work Mac that matters most.
  const [earlier, setEarlier] = useState(false);
  const on = !!linkOf(hub, from.id, to.id);
  // Not known yet counts as a work Mac: better told once too often.
  const work = from.work !== false;
  return (
    <form
      className="cd-detail"
      onSubmit={(event) => {
        event.preventDefault();
        if (!disabled) onAnswer(on ? { on: false } : { on: true, earlier, told: work });
      }}
    >
      <div className="cd-duo">
        <div>
          <DeviceArt device={from} devices={hub.devices} />
          {from.name}
        </div>
        <ArrowRight className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div>
          <DeviceArt device={to} devices={hub.devices} />
          {to.name}
        </div>
      </div>
      {on ? (
        <p className="text-sm">
          {to.kind === "phone"
            ? t("callSync.stopPhone", { from: from.name, to: to.name })
            : `${t("callSync.stopMac", { to: to.name })} ${t("callSync.stopChosen")}`}
        </p>
      ) : (
        <>
          {work && (
            <p data-work-notice className="cd-notice">
              {t(from.work ? "callSync.linkWork" : "callSync.linkUnknown", { from: from.name })}{" "}
              {t("callSync.linkEvery", { from: from.name, to: to.name })}
            </p>
          )}
          <fieldset className="flex flex-col gap-2">
            <legend className="sr-only">{t("callSync.where.callsTitle")}</legend>
            {[false, true].map((value) => (
              <label key={String(value)} className="cd-choice">
                <input
                  type="radio"
                  name="call-sync-earlier"
                  checked={earlier === value}
                  onChange={() => setEarlier(value)}
                />
                {t(value ? "callSync.withEarlier" : "callSync.fromNow")}
              </label>
            ))}
          </fieldset>
        </>
      )}
      <div className="flex flex-wrap justify-end gap-2 max-[700px]:flex-col-reverse">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        <Button type="submit" size="sm" disabled={disabled}>
          {t(on ? "callSync.stopSending" : "callSync.startSending")}
        </Button>
      </div>
    </form>
  );
}
