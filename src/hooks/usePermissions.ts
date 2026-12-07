import { openRecordingMicrophone } from "../helpers/recordingActivity";
import { useState, useCallback, useEffect } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { PermissionStates } from "../types/electron";

/**
 * Permission state comes from the main-process permission service
 * (src/helpers/permissionService.js), which is the only source of truth.
 * There is no localStorage cache any more: a cached "granted" outlived
 * re-signs and showed switches as on when they weren't.
 *
 * Reading state never opens a dialog. requestMicPermission and
 * requestAccessibilityPermission are the only calls that do, and only when
 * the person clicked something.
 */
export interface UsePermissionsReturn {
  state: PermissionStates;
  micPermissionGranted: boolean;
  accessibilityPermissionGranted: boolean;
  micPermissionError: string | null;
  requestMicPermission: () => Promise<boolean>;
  requestAccessibilityPermission: () => Promise<void>;
  /** Kept for existing callers: same as requestAccessibilityPermission. */
  testAccessibilityPermission: () => Promise<void>;
  openMicPrivacySettings: () => Promise<void>;
  openSoundInputSettings: () => Promise<void>;
  openAccessibilitySettings: () => Promise<void>;
  refresh: () => Promise<void>;
}

const UNKNOWN: PermissionStates = {
  microphone: "not-asked",
  accessibility: "not-asked",
  screen: "not-asked",
};

export const describeMicError = (error: unknown, t: TFunction): string => {
  const err = (error && typeof error === "object" ? error : {}) as { name?: string; message?: string };
  const name = err.name || "";
  const settingsPath = t("hooks.permissions.paths.defaultSound");
  const privacyPath = t("hooks.permissions.paths.defaultPrivacy");
  if (name === "NotFoundError") return t("hooks.permissions.micErrors.noMicrophones", { settingsPath });
  if (name === "NotAllowedError" || name === "SecurityError")
    return t("hooks.permissions.micErrors.permissionDenied", { privacyPath });
  if (name === "NotReadableError" || name === "AbortError")
    return t("hooks.permissions.micErrors.couldNotStart", { settingsPath });
  return t("hooks.permissions.micErrors.unknown", {
    error: err.message || t("hooks.permissions.micErrors.unknownFallback"),
  });
};

/**
 * @param options.poll  poll every 500 ms while mounted (onboarding's
 *                      permission screens, Settings → Permissions)
 */
export const usePermissions = (
  _showAlertDialog?: unknown,
  options: { poll?: boolean } = {}
): UsePermissionsReturn => {
  const { t } = useTranslation();
  const [state, setState] = useState<PermissionStates>(UNKNOWN);
  const [micPermissionError, setMicPermissionError] = useState<string | null>(null);
  const api = typeof window !== "undefined" ? window.electronAPI : undefined;

  const refresh = useCallback(async () => {
    const next = await api?.permissionsRefresh?.();
    if (next) setState(next);
  }, [api]);

  useEffect(() => {
    let alive = true;
    api?.permissionsGet?.().then((s) => alive && s && setState(s));
    const dispose = api?.onPermissionsChanged?.((s) => setState(s));
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      alive = false;
      dispose?.();
      window.removeEventListener("focus", onFocus);
    };
  }, [api, refresh]);

  useEffect(() => {
    if (!options.poll) return;
    void api?.permissionsPoll?.(true);
    return () => {
      void api?.permissionsPoll?.(false);
    };
  }, [api, options.poll]);

  const requestMicPermission = useCallback(async () => {
    setMicPermissionError(null);
    const next = await api?.permissionsRequest?.("microphone");
    if (next) setState(next);
    if (next && next.microphone !== "granted") {
      setMicPermissionError(t("hooks.permissions.micErrors.permissionDenied", {
        privacyPath: t("hooks.permissions.paths.defaultPrivacy"),
      }));
      return false;
    }
    // Opening the device proves more than the TCC flag: a missing or busy
    // microphone shows up here.
    try {
      const microphone = await openRecordingMicrophone({ audio: true });
      await microphone.release();
      return true;
    } catch (err) {
      setMicPermissionError(describeMicError(err, t));
      return false;
    }
  }, [api, t]);

  const requestAccessibilityPermission = useCallback(async () => {
    const next = await api?.permissionsRequest?.("accessibility");
    if (next) setState(next);
  }, [api]);

  const open = useCallback(
    (kind: "microphone" | "accessibility" | "sound") => async () => {
      await api?.permissionsOpenSettings?.(kind);
    },
    [api]
  );

  return {
    state,
    micPermissionGranted: state.microphone === "granted",
    accessibilityPermissionGranted: state.accessibility === "granted",
    micPermissionError,
    requestMicPermission,
    requestAccessibilityPermission,
    testAccessibilityPermission: requestAccessibilityPermission,
    openMicPrivacySettings: open("microphone"),
    openSoundInputSettings: open("sound"),
    openAccessibilitySettings: open("accessibility"),
    refresh,
  };
};
