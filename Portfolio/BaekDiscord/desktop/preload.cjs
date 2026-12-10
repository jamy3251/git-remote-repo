// The dashboard can tell it runs inside the PC app (e.g. to hide "install as app" hints).
const { contextBridge } = require("electron");
contextBridge.exposeInMainWorld("devhubDesktop", { version: process.versions.electron });
