// Which release on the public download page is newer than this app. Pure, so tests can run it.

const DOWNLOADS = "https://github.com/bp4sp4/ninetalk-clone/releases/download/";
const FILES: Record<string, string> = { win32: "win-x64.exe", darwin: "mac-arm64.dmg" };

export type Update = { version: string; url: string };

const numbers = (version: string) => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version)?.slice(1).map(Number) ?? null;

/** Below 0: a is older than b. By number, so 0.1.9 is older than 0.1.10. */
function compare(a: number[], b: number[]) {
  const at = a.findIndex((value, index) => value !== b[index]);
  return at < 0 ? 0 : a[at] - b[at];
}

/** Two versions as text, e.g. "0.1.9" and "0.1.10"; one that is no version is older than any. */
export const compareVersions = (a: string, b: string) => compare(numbers(a) ?? [-1, 0, 0], numbers(b) ?? [-1, 0, 0]);

/** The newest release with an installer for this kind of PC, when it is newer than the app; otherwise null. */
export function newerRelease(releases: unknown, current: string, platform: string): Update | null {
  let best = numbers(current);
  const file = FILES[platform];
  if (!best || !file || !Array.isArray(releases)) return null;
  let found: Update | null = null;
  for (const release of releases as { tag_name?: unknown; draft?: unknown; assets?: unknown }[]) {
    const version = typeof release?.tag_name === "string" ? numbers(release.tag_name) : null;
    if (!version || release.draft === true || !Array.isArray(release.assets) || compare(version, best) <= 0) continue;
    // Only our own address and file name: the button opens it in the browser.
    const url = `${DOWNLOADS}v${version.join(".")}/HanpyeongsaengTok-${version.join(".")}-${file}`;
    if (!release.assets.some((asset) => asset?.browser_download_url === url && asset.state === "uploaded")) continue;
    best = version;
    found = { version: version.join("."), url };
  }
  return found;
}
