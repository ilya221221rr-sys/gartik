const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("electronAPI", {
  isElectron: true,
  updateOverlay: (p) => ipcRenderer.send("overlay:update", p),
  setEdit: (v) => ipcRenderer.send("overlay:edit", v),
  editDone: () => ipcRenderer.send("overlay:edit-done"),
  onOverlayUpdate: (cb) => ipcRenderer.on("overlay:update", (_e, p) => cb(p)),
  onHotkey: (cb) => ipcRenderer.on("hotkey", (_e, n) => cb(n)),
  onEditDone: (cb) => ipcRenderer.on("edit-done", () => cb()),
  setAlwaysOnTop: (v) => ipcRenderer.send("panel:always-on-top", v),
  quit: () => ipcRenderer.send("app:quit"),
  startAutoDraw: (payload) => ipcRenderer.invoke("autodraw:start", payload),
  pauseAutoDraw: (paused) => ipcRenderer.send("autodraw:pause", paused),
  stopAutoDraw: () => ipcRenderer.send("autodraw:stop"),
});
