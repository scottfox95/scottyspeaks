/**
 * Main-process support for the five-screen onboarding and Settings:
 *   system:mac-check            → macCheck.assessMac for this Mac
 *   speech-model:start/status   → SpeechModelSetup (download + Neural Engine prep)
 *   permissions:guide           → show/hide the small guide window beside System Settings
 *   login-item:get/set          → "Open at login"
 *   dictation-outcome (send)    → relayed from the overlay to the control panel, so
 *                                 "Try it" passes only on a real paste
 *   overlay:show                → onboarding screen 4 brings the overlay up
 *   diagnostics:copy            → "Copy diagnostics" (no text, audio or keys)
 */
const path = require("path");
const { BrowserWindow, app, clipboard, screen } = require("electron");
const { checkThisMac } = require("./macCheck");
const { SpeechModelSetup } = require("./speechModelSetup");
const { buildDiagnostics, helperStatus } = require("./diagnostics");

function guideHtml({ title, body, appName }) {
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
  html,body{margin:0;font:13px -apple-system,BlinkMacSystemFont,sans-serif;color:#1d1d1f;background:transparent;-webkit-user-select:none}
  .card{margin:8px;padding:14px 16px;border-radius:14px;background:rgba(255,255,255,.96);box-shadow:0 8px 28px rgba(0,0,0,.18),0 0 0 .5px rgba(0,0,0,.12);-webkit-app-region:drag}
  h1{font-size:13px;margin:0 0 6px;font-weight:600}
  p{margin:0 0 10px;color:#515154;line-height:1.4}
  .row{display:flex;align-items:center;justify-content:space-between;padding:8px 10px;border-radius:8px;background:#f2f2f4}
  .name{font-weight:500}
  .switch{width:34px;height:20px;border-radius:10px;background:#34c759;position:relative;animation:pulse 1.6s ease-in-out infinite}
  .switch:after{content:"";position:absolute;right:2px;top:2px;width:16px;height:16px;border-radius:50%;background:#fff}
  @keyframes pulse{0%,100%{box-shadow:0 0 0 0 rgba(52,199,89,.45)}50%{box-shadow:0 0 0 6px rgba(52,199,89,0)}}
  @media (prefers-reduced-motion:reduce){.switch{animation:none}}
  @media (prefers-color-scheme:dark){.card{background:rgba(40,40,42,.96);color:#f5f5f7}p{color:#a1a1a6}.row{background:#3a3a3c}}
</style></head><body><div class="card"><h1>${esc(title)}</h1><p>${esc(body)}</p>
<div class="row"><span class="name">${esc(appName)}</span><span class="switch"></span></div></div></body></html>`;
}

function registerOnboardingHandlers({
  ipcMain,
  windowManager,
  parakeetManager,
  permissionService,
  appMode,
  updateManager,
  getHotkey,
  i18n,
}) {
  const speech = new SpeechModelSetup({ parakeetManager });
  let guide = null;

  ipcMain.handle("system:mac-check", () => checkThisMac());
  ipcMain.handle("speech-model:start", () => speech.start());
  ipcMain.handle("speech-model:status", () => speech.status());

  const closeGuide = () => {
    if (guide && !guide.isDestroyed()) guide.close();
    guide = null;
  };
  ipcMain.handle("permissions:guide", (_event, show) => {
    if (!show) return closeGuide();
    if (guide && !guide.isDestroyed()) return;
    const area = screen.getPrimaryDisplay().workArea;
    const width = 300;
    const height = 150;
    guide = new BrowserWindow({
      width,
      height,
      x: area.x + area.width - width - 16,
      y: area.y + 16,
      frame: false,
      transparent: true,
      resizable: false,
      movable: true,
      alwaysOnTop: true,
      focusable: false,
      skipTaskbar: true,
      hasShadow: false,
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false },
    });
    guide.setAlwaysOnTop(true, "floating");
    guide.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    const html = guideHtml({
      title: i18n.t("ss3.onboarding.accessibility.guideTitle"),
      body: i18n.t("ss3.onboarding.accessibility.guideBody"),
      appName: app.getName(),
    });
    guide.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    guide.once("ready-to-show", () => guide?.showInactive());
    guide.on("closed", () => (guide = null));
  });
  // The guide goes away the moment the switch is on.
  permissionService.on("accessibility-granted", closeGuide);

  ipcMain.handle("login-item:get", () => app.getLoginItemSettings().openAtLogin);
  ipcMain.handle("login-item:set", (_event, enabled) => {
    app.setLoginItemSettings({ openAtLogin: enabled === true });
    return app.getLoginItemSettings().openAtLogin;
  });

  ipcMain.on("dictation-outcome", (event, payload) => {
    if (event.sender !== windowManager.mainWindow?.webContents) return;
    const panel = windowManager.controlPanelWindow;
    if (panel && !panel.isDestroyed()) panel.webContents.send("dictation-outcome", payload);
  });

  ipcMain.handle("overlay:show", () => windowManager.showDictationPanel?.());

  ipcMain.handle("diagnostics:copy", async () => {
    const mac = await checkThisMac();
    const mode = appMode.get();
    let updates = "unknown";
    try {
      const s = await updateManager.getUpdateStatus();
      updates = s.updatesConfigured ? (s.lastError ? `error: ${s.lastError}` : "ok") : "off (no Developer ID yet)";
    } catch {}
    const text = buildDiagnostics({
      appVersion: app.getVersion(),
      electronVersion: process.versions.electron,
      macOSVersion: process.getSystemVersion?.() || "?",
      arch: process.arch,
      memoryGB: mac.memoryGB,
      freeDiskGB: mac.freeDiskGB,
      inApplications: app.isInApplicationsFolder?.() ?? false,
      advanced: mode.advanced,
      onboarded: mode.onboarding.completed,
      onboardingStep: mode.onboarding.step,
      permissions: permissionService.getState(),
      speech: speech.status(),
      hotkey: getHotkey?.(),
      updates,
      helpers: helperStatus(app.isPackaged ? process.resourcesPath : path.join(__dirname, "..", "..", "resources")),
    });
    clipboard.writeText(text);
    return text;
  });

  return { speech, closeGuide };
}

module.exports = { registerOnboardingHandlers, guideHtml };
