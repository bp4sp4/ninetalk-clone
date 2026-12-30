import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import { test } from "node:test";

// desktop/link.js needs Electron, which is not there in a test: an empty one will do for reading an address.
const load = (Module as unknown as { _load: (name: string, ...rest: unknown[]) => unknown })._load;
(Module as unknown as { _load: typeof load })._load = (name, ...rest) => (name === "electron" ? { app: {}, ipcMain: {} } : load(name, ...rest));
const { parseLink } = createRequire(import.meta.url)("../../desktop/link.js") as { parseLink(address: string): { rows: string[]; text: string | null } | null };

test("the office's address gives row ids and a text", () => {
  assert.deepEqual(parseLink("hanpyeongtok://send?rows=h12,p3,h12&text=absent1"), { rows: ["h12", "p3"], text: "absent1" });
  assert.deepEqual(parseLink("hanpyeongtok://send/?rows=c00000000-0000-4000-8000-000000000001"), { rows: ["c00000000-0000-4000-8000-000000000001"], text: null });
});

test("anything else is not taken", () => {
  const many = Array.from({ length: 201 }, (_, i) => `h${i}`).join(",");
  for (const address of ["", "--updated", "https://send?rows=h1", "hanpyeongtok://open?rows=h1", "hanpyeongtok://send", "hanpyeongtok://send?rows=", "hanpyeongtok://send?rows=h1,../x", "hanpyeongtok://send?rows=h1&text=<b>", `hanpyeongtok://send?rows=${many}`]) assert.equal(parseLink(address), null, address);
});
