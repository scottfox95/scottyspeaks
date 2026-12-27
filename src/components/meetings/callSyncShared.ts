import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { MeetingResult } from "../../types/meeting";
import type { CallSyncStatus } from "../../types/callSync";

export type Run = (action: Promise<MeetingResult<CallSyncStatus>>) => Promise<boolean>;

/** Runs one change to sync, and keeps what it answered or why it failed. */
export function useSyncRun(onStatus: (status: CallSyncStatus) => void) {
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
  return { busy, error, run, clear: () => setError("") };
}

/** Why the hub can't be reached right now; empty when it can. */
export function useHubMessage(on: boolean, hub: NonNullable<CallSyncStatus["hub"]>) {
  const { t } = useTranslation();
  if (!on) return t("callSync.hubPaused");
  if (hub.state === "portBusy") return t("callSync.portBusy");
  if (hub.state === "noTailscale") return t("callSync.noTailscale");
  if (hub.state === "noKeychain") return t("callSync.noKeychain");
  return "";
}
