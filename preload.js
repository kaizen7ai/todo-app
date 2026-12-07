// Safe bridge between the web pages and Electron's main process.
// Exposed as window.desktop (absent when index.html is opened in a normal browser).
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("desktop", {
  // Main window → widget
  openCountdown: (payload) => ipcRenderer.send("countdown:open", payload),
  closeCountdown: () => ipcRenderer.send("countdown:close"),
  onCountdownClosed: (cb) => ipcRenderer.on("countdown:closed", () => cb()),
  onWidgetAction: (cb) => ipcRenderer.on("widget:action", (_e, action) => cb(action)),
  onIdleChange: (cb) => ipcRenderer.on("idle:change", (_e, info) => cb(info)), // { idle, lastInputAt }

  // Widget
  onCountdown: (cb) => ipcRenderer.on("countdown:set", (_e, payload) => cb(payload)),
  resizeCountdown: (width, height) => ipcRenderer.send("countdown:resize", { width, height }),
  moveCountdownBy: (dx, dy) => ipcRenderer.send("countdown:moveBy", { dx, dy }),
  widgetAction: (action) => ipcRenderer.send("widget:action", action), // pause | resume | toggle | stop | done
  focusMain: () => ipcRenderer.send("main:focus"),
  notify: (title, body) => ipcRenderer.send("alarm:notify", { title, body }), // Windows notification for an alarm
});
