import { useCallback, useEffect, useState } from "react";
import type { AppModeState } from "../types/electron";

/**
 * The Advanced switch and onboarding progress, read from the main process
 * (src/helpers/appMode.js) and kept live across windows.
 *
 * Advanced off (a new install): call notes, screen recording, personal notes,
 * read-aloud, engine and compute pickers, the prompt editor and cloud
 * providers and keys are hidden. On for Scott's Macs (SS2 import or by hand).
 */
export function useAppMode() {
  const [mode, setMode] = useState<AppModeState | null>(null);

  useEffect(() => {
    let alive = true;
    window.electronAPI?.appModeGet?.().then((m) => alive && m && setMode(m));
    const dispose = window.electronAPI?.onAppModeChanged?.((m) => setMode(m));
    return () => {
      alive = false;
      dispose?.();
    };
  }, []);

  const setAdvanced = useCallback(async (enabled: boolean) => {
    const next = await window.electronAPI?.appModeSetAdvanced?.(enabled);
    if (next) setMode(next);
  }, []);

  return { mode, advanced: !!mode?.advanced, loaded: mode !== null, setAdvanced };
}
