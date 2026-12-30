// Bridge for the dashboard: its "지금 업데이트" button (./index.js) and people handed over by the office (../link.js).
// Only these calls reach the main process.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("appUpdate", {
  state: () => ipcRenderer.invoke("update:state"),
  start: (version) => ipcRenderer.invoke("update:start", String(version)),
  install: () => ipcRenderer.invoke("update:install"),
  onState: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on("update:state", listener);
    return () => ipcRenderer.removeListener("update:state", listener);
  },
});

contextBridge.exposeInMainWorld("appLink", {
  take: () => ipcRenderer.invoke("link:take"),
  onArrive: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("link:arrived", listener);
    return () => ipcRenderer.removeListener("link:arrived", listener);
  },
});
