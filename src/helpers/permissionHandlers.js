/**
 * IPC and app wiring for the permission service (permissionService.js).
 *
 * Renderer API (preload: window.electronAPI.permissions*):
 *   permissions:get             → current states, no prompts
 *   permissions:refresh         → re-read now
 *   permissions:request         → "microphone" | "accessibility" (shows the macOS prompt)
 *   permissions:open-settings   → "microphone" | "accessibility" | "screen" | "sound"
 *   permissions:poll            → true starts 500 ms polling for this window, false stops
 * Event: "permissions-changed" with the new states.
 */
const { app } = require("electron");

function registerPermissionHandlers({
  ipcMain,
  service,
  windowManager,
  clipboardManager,
  getGlobeKeyManager,
  getTrayManager,
  isOnboarded,
  debugLogger = require("./debugLogger"),
}) {
  const broadcast = (state) => {
    for (const win of [windowManager?.mainWindow, windowManager?.controlPanelWindow]) {
      if (win && !win.isDestroyed()) win.webContents.send("permissions-changed", state);
    }
  };

  const fixPermissions = async () => {
    await windowManager?.createControlPanelWindow?.();
    const panel = windowManager?.controlPanelWindow;
    if (panel && !panel.isDestroyed()) {
      panel.show();
      panel.focus();
      panel.webContents.send("navigate-to-settings", "permissions");
    }
  };

  const updateTray = (state = service.getState()) => {
    const tray = getTrayManager?.();
    if (!tray?.setPermissionWarning) return;
    // During onboarding the screens themselves explain what's missing.
    const missing = isOnboarded?.() ? service.missingForDictation(state) : [];
    tray.setPermissionWarning(missing, fixPermissions);
  };

  service.on("change", (state, changed) => {
    debugLogger.info("[Permissions] changed", { changed, state });
    broadcast(state);
    updateTray(state);
  });

  service.on("accessibility-granted", () => {
    clipboardManager?.invalidateAccessibilityCache?.();
    const restarted = getGlobeKeyManager?.()?.restartAfterPermissionGrant?.();
    debugLogger.info("[Permissions] Accessibility granted", { globeListenerRestarted: !!restarted });
  });

  // Refresh whenever the app becomes active: the person may have just been in
  // System Settings.
  app.on("browser-window-focus", () => service.refresh());
  app.on("did-become-active", () => service.refresh());

  const pollers = new Map(); // webContents.id → release()
  const stopPollingFor = (id) => {
    const release = pollers.get(id);
    if (release) release();
    pollers.delete(id);
  };

  ipcMain.handle("permissions:get", () => service.getState());
  ipcMain.handle("permissions:refresh", () => service.refresh());
  ipcMain.handle("permissions:request", async (_event, kind) => {
    if (kind === "microphone") return service.requestMicrophone();
    if (kind === "accessibility") return service.requestAccessibility();
    throw new Error(`Unknown permission: ${kind}`);
  });
  ipcMain.handle("permissions:open-settings", (_event, kind) => service.openSettings(kind));
  ipcMain.handle("permissions:poll", (event, enabled) => {
    const id = event.sender.id;
    if (!enabled) {
      stopPollingFor(id);
      return false;
    }
    if (!pollers.has(id)) {
      pollers.set(id, service.startPolling(`webContents:${id}`));
      event.sender.once("destroyed", () => stopPollingFor(id));
    }
    service.refresh();
    return true;
  });

  return { updateTray, fixPermissions };
}

module.exports = { registerPermissionHandlers };
