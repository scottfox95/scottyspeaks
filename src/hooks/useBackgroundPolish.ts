import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSettingsStore } from "../stores/settingsStore";
import { DEFAULT_POLISH_MODEL } from "../stores/localFirstDefaults";
import { enableLocalPolish } from "../stores/polishSetup";

/**
 * Polish downloads in the background after onboarding, on Macs with 16 GB or
 * more, and switches itself on when it's ready, with a notification.
 * Dictation works unpolished until then. An interrupted download picks up on
 * the next launch (state lives in localStorage: "pending" → "done").
 */
const KEY = "backgroundPolish";

export function startBackgroundPolish(): void {
  if (localStorage.getItem(KEY) !== "done") localStorage.setItem(KEY, "pending");
}

export interface BackgroundPolishState {
  active: boolean;
  percent: number;
  error: string | null;
}

export function useBackgroundPolish(): BackgroundPolishState {
  const { t } = useTranslation();
  const [state, setState] = useState<BackgroundPolishState>({ active: false, percent: 0, error: null });

  useEffect(() => {
    if (localStorage.getItem(KEY) !== "pending") return;
    const api = window.electronAPI as any;
    if (!api?.modelDownload) return;
    let alive = true;
    const model = DEFAULT_POLISH_MODEL;
    const dispose = api.onModelDownloadProgress?.((_event: unknown, data: any) => {
      const payload = data?.modelId ? data : _event;
      if (payload?.modelId !== model || !alive) return;
      setState((s) => ({ ...s, percent: Math.round(payload.progress ?? 0) }));
    });

    (async () => {
      setState({ active: true, percent: 0, error: null });
      const already = await api.modelCheck?.(model).catch(() => false);
      const result = already ? { success: true } : await api.modelDownload(model);
      if (!alive) return;
      if (!result?.success) {
        // Stay "pending": the next launch tries again.
        setState({ active: false, percent: 0, error: result?.error || "download failed" });
        return;
      }
      enableLocalPolish(useSettingsStore.getState(), model);
      localStorage.setItem(KEY, "done");
      setState({ active: false, percent: 100, error: null });
      try {
        new Notification(t("ss3.polish.readyTitle"), { body: t("ss3.polish.readyBody") });
      } catch {}
    })();

    return () => {
      alive = false;
      dispose?.();
    };
  }, [t]);

  return state;
}
