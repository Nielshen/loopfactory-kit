import { expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { copies } from "./copy.ts";

test("the copy in the bun-app template is up to date (run `bun run migrate:copy`)", async () => {
  const wanted = await copies();
  for (const [path, text] of wanted) expect(await Bun.file(path).text()).toBe(text);
  const dir = dirname(wanted[0]?.[0] ?? "");
  expect((await readdir(dir)).toSorted()).toEqual(wanted.map(([path]) => basename(path)).toSorted());
});
