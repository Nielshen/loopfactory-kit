import { expect, test } from "bun:test";
// By the name an app uses, so that the package's `exports` are tried too.
import { neverFromHistory, type PageView } from "@loopfactory/auth/browser";

test("a page is hidden when it is left, and loaded anew only when the browser had kept it", () => {
  const did: string[] = [];
  const listeners = new Map<string, (event: { persisted: boolean }) => void>();
  const view: PageView = {
    addEventListener: (type, listener) => void listeners.set(type, listener),
    document: { documentElement: { style: { setProperty: (...property) => void did.push(property.join(" ")) } } },
    location: { reload: () => void did.push("reload") },
  };
  neverFromHistory(view);
  listeners.get("pageshow")?.({ persisted: false });
  expect(did).toEqual([]);
  listeners.get("pagehide")?.({ persisted: true });
  expect(did).toEqual(["display none important"]);
  listeners.get("pageshow")?.({ persisted: true });
  expect(did).toEqual(["display none important", "reload"]);
});

test("nothing of the server comes along into the browser", async () => {
  const built = await Bun.build({ entrypoints: [new URL("./browser.ts", import.meta.url).pathname], target: "browser", metafile: true });
  expect(Object.keys(built.metafile?.inputs ?? {}).map((path) => path.replace(/^.*\//, ""))).toEqual(["browser.ts"]);
});
