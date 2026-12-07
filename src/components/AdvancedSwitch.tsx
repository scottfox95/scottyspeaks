import React from "react";
import { useTranslation } from "react-i18next";
import { Toggle } from "./ui/toggle";
import { SettingsRow } from "./ui/SettingsSection";
import { useAppMode } from "../hooks/useAppMode";

/**
 * Settings → System → Advanced. Off on a new install; on for Scott's Macs.
 * Off hides call notes, screen recording, personal notes, read-aloud, engine
 * and compute pickers, the prompt editor, and cloud providers and keys.
 */
export default function AdvancedSwitch() {
  const { t } = useTranslation();
  const { advanced, loaded, setAdvanced } = useAppMode();
  return (
    <div className="rounded-lg border border-border/60 px-4 py-3">
      <SettingsRow label={t("ss3.advanced.title")} description={t("ss3.advanced.description")}>
        <Toggle
          checked={advanced}
          disabled={!loaded}
          onChange={(value) => void setAdvanced(value)}
          ariaLabel={t("ss3.advanced.title")}
        />
      </SettingsRow>
    </div>
  );
}
