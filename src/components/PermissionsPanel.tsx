import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, AlertTriangle, Mic, Shield, MonitorPlay, Copy } from "lucide-react";
import { Button } from "./ui/button";
import { SettingsRow } from "./ui/SettingsSection";
import { usePermissions } from "../hooks/usePermissions";
import { useAppMode } from "../hooks/useAppMode";
import type { PermissionState } from "../types/electron";

/**
 * Settings → Permissions: live state of every permission (polled while
 * visible), each with a one-click fix, and "Copy diagnostics" so a client can
 * send Scott a report. The report never contains text or audio.
 */
export default function PermissionsPanel() {
  const { t } = useTranslation();
  const perms = usePermissions(undefined, { poll: true });
  const { advanced } = useAppMode();
  const [copied, setCopied] = useState(false);

  const status = (state: PermissionState) => {
    const ok = state === "granted";
    return (
      <span
        className={`inline-flex items-center gap-1 text-xs font-medium ${ok ? "text-emerald-600" : "text-amber-600"}`}
      >
        {ok ? <Check className="w-3.5 h-3.5" /> : <AlertTriangle className="w-3.5 h-3.5" />}
        {t(`ss3.permissions.states.${state}`)}
      </span>
    );
  };

  const rows: Array<{
    kind: "microphone" | "accessibility" | "screen";
    icon: React.ElementType;
    fix: () => void;
  }> = [
    {
      kind: "microphone",
      icon: Mic,
      fix: () =>
        perms.state.microphone === "not-asked" ? void perms.requestMicPermission() : void perms.openMicPrivacySettings(),
    },
    {
      kind: "accessibility",
      icon: Shield,
      fix: () =>
        perms.state.accessibility === "not-asked"
          ? void perms.requestAccessibilityPermission()
          : void perms.openAccessibilitySettings(),
    },
  ];
  // Screen recording is asked only when a call or screen recording starts,
  // and only exists in Advanced.
  if (advanced) {
    rows.push({ kind: "screen", icon: MonitorPlay, fix: () => void window.electronAPI?.permissionsOpenSettings?.("screen") });
  }

  return (
    <div className="space-y-2">
      <div className="rounded-lg border border-border/60 divide-y divide-border/50">
        {rows.map(({ kind, icon: Icon, fix }) => {
          const state = perms.state[kind];
          return (
            <div key={kind} className="flex items-center gap-3 px-4 py-3">
              <Icon className="w-4 h-4 text-muted-foreground shrink-0" />
              <SettingsRow
                className="flex-1"
                label={t(`ss3.permissions.${kind}.title`)}
                description={t(`ss3.permissions.${kind}.why`)}
              >
                <div className="flex items-center gap-3">
                  {status(state)}
                  {state !== "granted" && (
                    <Button size="sm" variant="outline" className="h-7 text-xs" onClick={fix}>
                      {state === "not-asked" ? t("ss3.permissions.allow") : t("ss3.permissions.fix")}
                    </Button>
                  )}
                </div>
              </SettingsRow>
            </div>
          );
        })}
      </div>
      <div className="flex items-center justify-between gap-3 pt-1">
        <p className="text-xs text-muted-foreground">{t("ss3.permissions.diagnosticsHint")}</p>
        <Button
          size="sm"
          variant="outline"
          className="h-7 text-xs shrink-0"
          onClick={async () => {
            await window.electronAPI?.copyDiagnostics?.();
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          }}
        >
          {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
          {copied ? t("ss3.permissions.copied") : t("ss3.permissions.copyDiagnostics")}
        </Button>
      </div>
    </div>
  );
}
