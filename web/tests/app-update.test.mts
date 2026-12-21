import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import updater from "../../desktop/update/download.js";

const { download, installerOf, isNewer } = updater;
const bytes = Buffer.alloc(300_000, "x");
const name = "HanpyeongsaengTok-0.2.0-win-x64.exe";
const url = `https://github.com/bp4sp4/ninetalk-clone/releases/download/v0.2.0/${name}`;
const asset = { name, size: bytes.length, state: "uploaded", digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, browser_download_url: url };
const release = (over: object = {}) => ({ tag_name: "v0.2.0", draft: false, assets: [{ ...asset, ...over }] });
const root = mkdtempSync(path.join(tmpdir(), "app-update-"));
after(() => rmSync(root, { recursive: true, force: true }));

const get = (body: Buffer) => {
  const folder = path.join(root, "updates");
  const fetch = async (address: string) => (address === url ? new Response(new Uint8Array(body)) : Response.json(release()));
  return { folder, run: (onPercent: (percent: number) => void = () => {}) => download({ fetch, version: "0.2.0", folder, onPercent }) };
};

test("only a newer plain version", () => {
  assert.equal(isNewer("0.1.10", "0.1.9"), true);
  for (const version of ["0.1.9", "0.1.8", "0.2.0-beta", "../0.2.0", "", undefined]) assert.equal(isNewer(version, "0.1.9"), false);
});

test("only a finished installer with a SHA-256 at our own address", () => {
  assert.equal(installerOf(release(), "0.2.0")?.url, url);
  for (const over of [{ digest: null }, { digest: "md5:1" }, { state: "starter" }, { size: 0 }, { browser_download_url: `https://example.com/${name}` }]) assert.equal(installerOf(release(over), "0.2.0"), null);
  assert.equal(installerOf({ ...release(), draft: true }, "0.2.0"), null);
  assert.equal(installerOf({ message: "Not Found" }, "0.2.0"), null);
});

test("the installer is kept only when it is exactly the released file", async () => {
  const percents: number[] = [];
  const good = get(bytes);
  const file = await good.run((percent) => percents.push(percent));
  assert.equal(path.basename(file), name);
  assert.deepEqual(readFileSync(file), bytes);
  assert.equal(percents.at(-1), 100);
  for (const body of [bytes.subarray(1), Buffer.concat([bytes, bytes]), Buffer.alloc(bytes.length, "y")]) {
    const bad = get(body);
    await assert.rejects(bad.run());
    assert.equal(existsSync(bad.folder), false);
  }
});
