/**
 * IPC for appMode.js (Advanced switch + onboarding progress).
 *   app-mode:get                    → { advanced, onboarding, importedFromSS2At }
 *   app-mode:set-advanced           → boolean
 *   app-mode:onboarding-step        → (step, { accessibilitySkipped? })
 *   app-mode:complete-onboarding
 * Event: "app-mode-changed" with the new state, to every window.
 */
function registerAppModeHandlers({ ipcMain, appMode, windowManager, onOnboardingComplete }) {
  appMode.on("change", (state) => {
    for (const win of [windowManager?.mainWindow, windowManager?.controlPanelWindow]) {
      if (win && !win.isDestroyed()) win.webContents.send("app-mode-changed", state);
    }
  });

  ipcMain.handle("app-mode:get", () => appMode.get());
  ipcMain.handle("app-mode:set-advanced", (_event, enabled) => appMode.setAdvanced(enabled === true));
  ipcMain.handle("app-mode:onboarding-step", (_event, step, extra) =>
    appMode.setOnboardingStep(step, extra && typeof extra === "object" ? extra : {})
  );
  ipcMain.handle("app-mode:complete-onboarding", () => {
    const state = appMode.completeOnboarding();
    onOnboardingComplete?.();
    return state;
  });
}

module.exports = { registerAppModeHandlers };
