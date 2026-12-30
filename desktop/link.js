// 「한평생톡으로 보내기」 in the office opens hanpyeongtok://send?rows=h12,p3&text=absent1 (row ids of its lists, no names or
// numbers). It is kept here until the dashboard takes it; the dashboard only fills in the writing page. Any website
// could open such an address, so nothing in it may send, and only ids of the owner's own list mean anything there.
const { app, ipcMain } = require("electron");

const SCHEME = "hanpyeongtok";
const KEEP_MS = 10 * 60_000; // the app may have to start, or ask for the token, first
const MOST = 200;

/** @returns {{ rows: string[], text: string | null } | null} */
function parseLink(address) {
  if (typeof address !== "string" || address.length > 4000 || !address.toLowerCase().startsWith(`${SCHEME}:`)) return null;
  let url;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  if (url.hostname !== "send") return null;
  const rows = [...new Set((url.searchParams.get("rows") ?? "").split(","))];
  const text = url.searchParams.get("text");
  if (rows.length > MOST || !rows.every((row) => /^[a-z][0-9a-zA-Z-]{1,40}$/.test(row))) return null;
  if (text !== null && !/^\w{1,30}$/.test(text)) return null;
  return { rows, text };
}

let waiting = null;
let tell = () => {};

/** args: of the program's start (Windows), or one address (Mac). */
function receive(args) {
  const link = args.map(parseLink).find(Boolean);
  if (!link) return;
  waiting = { link, at: Date.now() };
  tell();
}

/** Before the app is ready: a Mac hands over the address that started the app right then. */
function register(show) {
  if (app.isPackaged) app.setAsDefaultProtocolClient(SCHEME);
  app.on("open-url", (event, address) => {
    event.preventDefault();
    receive([address]);
    show();
  });
  receive(process.argv.slice(1));
}

/** window: the dashboard's. origin: the only address whose page may take it. */
function init({ window, origin }) {
  tell = () => {
    const target = window();
    if (target && !target.isDestroyed()) target.webContents.send("link:arrived");
  };
  ipcMain.handle("link:take", (event) => {
    const frame = event.senderFrame;
    const contents = window()?.webContents;
    if (contents === undefined || event.sender !== contents || frame?.parent !== null || frame.origin !== origin) return null;
    const kept = waiting;
    waiting = null;
    return kept && Date.now() - kept.at < KEEP_MS ? kept.link : null;
  });
}

module.exports = { parseLink, receive, register, init };
