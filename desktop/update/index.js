// Updating from inside the app (Windows): the dashboard's button downloads the new installer, and a second click
// closes the app, installs without questions and starts the new version. On Mac the notice stays a download link.
const { app, dialog, ipcMain, net } = require("electron");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { download, isNewer } = require("./download");

const SUPPORTED = process.platform === "win32" && app.isPackaged;
/** @type {{ phase: "idle" | "downloading" | "ready" | "installing" | "failed", version: string, percent: number }} */
let state = { phase: "idle", version: "", percent: 0 };
let installer = null;
/** Set once the user has asked for it and the app is closing: started when everything else has stopped. */
let installOnQuit = false;

const folder = () => path.join(app.getPath("userData"), "updates");

/**
 * @param window The dashboard's window. origin: the only address whose page may ask.
 * @param closeApp Closes the app as 종료 does (asks while messages are going out); resolves to false when the user stays.
 */
function init({ window, origin, closeApp, log, logError }) {
  // An installer from last time: either installed by now, or downloaded again when asked for.
  try {
    fs.rmSync(folder(), { recursive: true, force: true });
  } catch (error) {
    log("update: could not remove the old installer:", error.code ?? "error"); // it may still be closing
  }

  const fromDashboard = (event) => {
    const frame = event.senderFrame;
    const contents = window()?.webContents;
    return contents !== undefined && event.sender === contents && frame?.parent === null && frame.origin === origin;
  };
  const set = (next) => {
    state = { ...state, ...next };
    const target = window();
    if (target && !target.isDestroyed()) target.webContents.send("update:state", state);
    return state;
  };

  ipcMain.handle("update:state", (event) => (SUPPORTED && fromDashboard(event) ? state : null));

  ipcMain.handle("update:start", (event, version) => {
    if (!SUPPORTED || !fromDashboard(event)) return null;
    if (state.phase === "downloading" || state.phase === "installing" || (state.phase === "ready" && state.version === version)) return state;
    if (!isNewer(version, app.getVersion())) return state;
    installer = null;
    set({ phase: "downloading", version, percent: 0 });
    // Chromium's network, which knows the PC's proxy settings.
    download({ fetch: net.fetch, version, folder: folder(), onPercent: (percent) => set({ percent }) }).then(
      (file) => {
        installer = file;
        log("update: downloaded", version);
        set({ phase: "ready", percent: 100 });
      },
      (error) => {
        logError("update: download failed:", error?.message ?? error);
        set({ phase: "failed" });
      },
    );
    return state;
  });

  ipcMain.handle("update:install", async (event) => {
    if (!SUPPORTED || !fromDashboard(event) || state.phase !== "ready") return state;
    set({ phase: "installing" });
    installOnQuit = true;
    if (!(await closeApp().catch(() => false))) {
      installOnQuit = false;
      set({ phase: "ready" });
    }
    return state;
  });

  /** The very last thing before the app is gone. --updated: over the version that is there, --force-run: starts the new one. */
  return function runInstaller() {
    if (!installOnQuit || !installer) return Promise.resolve();
    installOnQuit = false;
    return new Promise((resolve) => {
      const failed = (error) => {
        logError("update: the installer did not start:", error?.message ?? error);
        dialog.showErrorBox("한평생톡", "새 버전 설치를 시작하지 못했습니다. 한평생톡을 다시 열어 한 번 더 시도해 주세요.");
        resolve();
      };
      try {
        const child = spawn(installer, ["--updated", "/S", "--force-run"], { detached: true, stdio: "ignore" });
        child.once("error", failed);
        child.once("spawn", () => {
          log("update: installer started");
          child.unref();
          resolve();
        });
      } catch (error) {
        failed(error);
      }
    });
  };
}

module.exports = { init };
