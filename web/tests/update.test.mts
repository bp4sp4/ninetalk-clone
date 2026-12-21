import assert from "node:assert/strict";
import { test } from "node:test";
import { newerRelease } from "../lib/update.ts";

const release = (version: string, over: object = {}, files = ["win-x64.exe", "mac-arm64.dmg"]) => ({
  tag_name: `v${version}`,
  draft: false,
  prerelease: true,
  assets: files.map((file) => ({ state: "uploaded", browser_download_url: `https://github.com/bp4sp4/ninetalk-clone/releases/download/v${version}/HanpyeongsaengTok-${version}-${file}` })),
  ...over,
});

test("a newer release is found by number, whatever the order", () => {
  const list = [release("0.1.9"), release("0.1.23"), release("0.1.22")];
  assert.deepEqual(newerRelease(list, "0.1.22", "win32"), { version: "0.1.23", url: "https://github.com/bp4sp4/ninetalk-clone/releases/download/v0.1.23/HanpyeongsaengTok-0.1.23-win-x64.exe" });
  assert.match(newerRelease(list, "0.1.8", "darwin")!.url, /0\.1\.23-mac-arm64\.dmg$/);
  assert.equal(newerRelease(list, "0.1.23", "win32"), null);
  assert.equal(newerRelease(list, "0.2.0", "win32"), null);
  assert.equal(newerRelease([release("0.1.10")], "0.1.9", "win32")?.version, "0.1.10");
});

test("nothing is offered without a finished installer at our own address", () => {
  const none = (item: object) => assert.equal(newerRelease([item], "0.1.22", "win32"), null);
  none(release("0.1.23", { draft: true }));
  none(release("0.1.23", {}, ["mac-arm64.dmg"]));
  none(release("0.1.23", { assets: [{ state: "starter", browser_download_url: release("0.1.23").assets[0].browser_download_url }] }));
  none(release("0.1.23", { assets: [{ state: "uploaded", browser_download_url: "https://example.com/HanpyeongsaengTok-0.1.23-win-x64.exe" }] }));
  none(release("0.1.23", { tag_name: "v0.1.23-beta" }));
  none(release("0.1.23", { assets: [null] }));
});

test("an odd answer or an unknown version offers nothing", () => {
  for (const odd of [null, { message: "API rate limit exceeded" }, [null], ["x"]]) assert.equal(newerRelease(odd, "0.1.22", "win32"), null);
  assert.equal(newerRelease([release("0.1.23")], "", "win32"), null);
  assert.equal(newerRelease([release("0.1.23")], "0.1.22", "linux"), null);
});
