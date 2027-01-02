import { expect, test } from "bun:test";
import { NOT_YET_RUN, notYetRun, parseAppManifest } from "./index.ts";

test.each(NOT_YET_RUN.map((entry) => [entry.path, entry] as const))("%s: its example is valid and asks for it alone", (_, entry) => {
  expect(parseAppManifest(entry.example)).toHaveProperty("manifest");
  expect(notYetRun(entry.example)).toEqual([entry]);
});

test("a file that asks for nothing of it, or is no TOML, gives none", () => {
  expect(notYetRun('schema = 1\n[network]\npublic = ["shop.example.com"]\n[capabilities]\npostgres = true\n[postgres]\npassword_file = 2\n')).toEqual([]);
  expect(notYetRun("schema = \n")).toEqual([]);
});

test("another error in the file, or a value of the wrong kind, hides nothing", () => {
  const text = 'schema = 1\ntypo = 1\nservice = "x"\n[capabilities]\nblobstore = true\n[login]\n';
  expect(parseAppManifest(text)).toHaveProperty("errors");
  expect(notYetRun(text).map(({ path }) => path)).toEqual(["login", "capabilities.blobstore"]);
});
