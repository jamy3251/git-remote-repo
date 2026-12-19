// The dashboard can tell it runs inside the PC app (e.g. to hide "install as app" hints).
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("devhubDesktop", {
  version: process.versions.electron,
  // what waits for the person, for the taskbar and tray icon (web/lib/runner/icon-badge.ts draws it)
  setBadge: (b) => ipcRenderer.send("badge", b),
});
