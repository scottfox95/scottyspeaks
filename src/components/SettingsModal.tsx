import React, { useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Sliders, Mic, Brain, Wrench, Keyboard, Shield } from "lucide-react";
import SidebarModal, { SidebarItem } from "./ui/SidebarModal";
import SettingsPage, { SettingsSectionType } from "./SettingsPage";
import { useAppMode } from "../hooks/useAppMode";

export type { SettingsSectionType };

// Maps old section IDs to new ones for backward-compatible deep-linking
const SECTION_ALIASES: Record<string, SettingsSectionType> = {
  aiModels: "intelligence",
  agentConfig: "intelligence",
  prompts: "intelligence",
  softwareUpdates: "system",
  privacy: "privacyData",
  permissions: "privacyData",
  developer: "system",
};

interface SettingsModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialSection?: string;
}

export default function SettingsModal({ open, onOpenChange, initialSection }: SettingsModalProps) {
  const { t } = useTranslation();
  const { advanced } = useAppMode();
  const sidebarItems: SidebarItem<SettingsSectionType>[] = useMemo(
    () => ([
      {
        id: "general",
        label: t("settingsModal.sections.general.label"),
        icon: Sliders,
        description: t("settingsModal.sections.general.description"),
        group: t("settingsModal.groups.app"),
      },
      {
        id: "hotkeys",
        label: t("settingsModal.sections.hotkeys.label"),
        icon: Keyboard,
        description: t("settingsModal.sections.hotkeys.description"),
        group: t("settingsModal.groups.app"),
      },
      {
        id: "transcription",
        label: t("settingsModal.sections.transcription.label"),
        icon: Mic,
        description: t("settingsModal.sections.transcription.description"),
        group: t("settingsModal.groups.speechAi"),
      },
      {
        id: "intelligence",
        label: t("settingsModal.sections.intelligence.label"),
        icon: Brain,
        description: t("settingsModal.sections.intelligence.description"),
        group: t("settingsModal.groups.speechAi"),
      },
      {
        id: "privacyData",
        label: t("settingsModal.sections.privacyData.label"),
        icon: Shield,
        description: t("settingsModal.sections.privacyData.description"),
        group: t("settingsModal.groups.system"),
      },
      {
        id: "system",
        label: t("settingsModal.sections.system.label"),
        icon: Wrench,
        description: t("settingsModal.sections.system.description"),
        group: t("settingsModal.groups.system"),
      },
    ] as SidebarItem<SettingsSectionType>[]).filter(
      // Engine and compute pickers, models, the prompt editor and cloud
      // providers and keys are Advanced only.
      (item) => advanced || (item.id !== "transcription" && item.id !== "intelligence")
    ),
    [t, advanced]
  );

  const [activeSection, setActiveSection] = React.useState<SettingsSectionType>("general");

  // Navigate to initial section when modal opens, resolving legacy aliases.
  // Unknown ids (including the removed account/billing pages) open General.
  useEffect(() => {
    if (!open) return;
    const resolved = initialSection
      ? (SECTION_ALIASES[initialSection] ?? initialSection)
      : "general";
    setActiveSection(
      sidebarItems.some((item) => item.id === resolved)
        ? (resolved as SettingsSectionType)
        : "general"
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialSection]);

  // Turning Advanced off while on an Advanced-only section goes back to General.
  useEffect(() => {
    if (!sidebarItems.some((item) => item.id === activeSection)) setActiveSection("general");
  }, [sidebarItems, activeSection]);

  return (
    <SidebarModal<SettingsSectionType>
      open={open}
      onOpenChange={onOpenChange}
      title={t("settingsModal.title")}
      sidebarItems={sidebarItems}
      activeSection={activeSection}
      onSectionChange={setActiveSection}
    >
      <SettingsPage activeSection={activeSection} />
    </SidebarModal>
  );
}
