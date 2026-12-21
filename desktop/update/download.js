// Gets the installer of a newer version from the public download page. No Electron in here, so tests can run it.
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { Readable, Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");

const RELEASE = "https://api.github.com/repos/bp4sp4/ninetalk-clone/releases/tags/v";
const DOWNLOADS = "https://github.com/bp4sp4/ninetalk-clone/releases/download/";
const MAX_BYTES = 600 * 1024 * 1024;
const STALL_MS = 60_000;

const numbers = (version) => /^(\d{1,5})\.(\d{1,5})\.(\d{1,5})$/.exec(version)?.slice(1).map(Number) ?? null;

/** Whether version is a plain version number above current; never back to an older one. */
function isNewer(version, current) {
  const [a, b] = [numbers(String(version)), numbers(String(current))];
  if (!a || !b) return false;
  const at = a.findIndex((value, index) => value !== b[index]);
  return at >= 0 && a[at] > b[at];
}

/**
 * The Windows installer of that version, or null when it is not complete. Its address is put together here, never taken
 * from the answer, and without the page's own SHA-256 of the file it is not used.
 */
function installerOf(release, version) {
  const name = `HanpyeongsaengTok-${version}-win-x64.exe`;
  const url = `${DOWNLOADS}v${version}/${name}`;
  if (release?.draft === true || release?.tag_name !== `v${version}` || !Array.isArray(release.assets)) return null;
  const asset = release.assets.find((item) => item?.name === name && item.browser_download_url === url && item.state === "uploaded");
  const sha256 = /^sha256:([0-9a-f]{64})$/.exec(String(asset?.digest))?.[1];
  return sha256 && Number.isInteger(asset.size) && asset.size > 0 && asset.size <= MAX_BYTES ? { name, url, size: asset.size, sha256 } : null;
}

/** Writes the installer into folder and returns its path; throws unless size and SHA-256 are the page's. */
async function download({ fetch, version, folder, onPercent }) {
  const answer = await fetch(`${RELEASE}${version}`, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "update-check" },
    signal: AbortSignal.timeout(20_000),
  });
  if (!answer.ok) throw new Error(`release page answered ${answer.status}`);
  const installer = installerOf(await answer.json(), version);
  if (!installer) throw new Error("no finished installer on the release page");

  fs.rmSync(folder, { recursive: true, force: true });
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, installer.name);
  const part = `${file}.part`;
  // No limit for the whole file (a slow line), only for a connection where nothing arrives any more.
  const stalled = new AbortController();
  let timer = null;
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => stalled.abort(new Error("the download stalled")), STALL_MS);
  };
  alive();
  try {
    const res = await fetch(installer.url, { headers: { "User-Agent": "update-check" }, signal: stalled.signal });
    if (!res.ok || !res.body) throw new Error(`download answered ${res.status}`);
    const hash = createHash("sha256");
    let received = 0;
    let shown = -1;
    const check = new Transform({
      transform(chunk, _encoding, done) {
        alive();
        received += chunk.length;
        if (received > installer.size) return done(new Error("the file is larger than announced"));
        hash.update(chunk);
        const percent = Math.floor((received / installer.size) * 100);
        if (percent !== shown) onPercent((shown = percent));
        done(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(res.body), check, fs.createWriteStream(part), { signal: stalled.signal });
    if (received !== installer.size) throw new Error("the file is not complete");
    if (hash.digest("hex") !== installer.sha256) throw new Error("the file is not the one on the release page");
    fs.renameSync(part, file);
    return file;
  } catch (error) {
    fs.rmSync(folder, { recursive: true, force: true });
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { isNewer, installerOf, download };
