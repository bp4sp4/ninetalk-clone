// Bridge for the dashboard's "지금 업데이트" button. Only these calls reach the main process (./index.js).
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
