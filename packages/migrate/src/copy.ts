/**
 * Writes the copy of this package in the bun-app template: `bun run migrate:copy`.
 * A template is copied into an app, which cannot install the package yet. A
 * test fails while the copy is out of date.
 */
const FILES = ["files.ts", "index.ts", "lint.ts", "postgres-js.ts", "run.ts", "sql.ts"];
const TARGET = new URL("../../../templates/bun-app/src/kit/migrations/", import.meta.url);
const NOTE = "// A copy of packages/migrate/src in loopfactory-kit, made by `bun run migrate:copy`: change it there.\n";

/** What the copy must hold, by path. */
export const copies = async (): Promise<[path: string, text: string][]> =>
  Promise.all(FILES.map(async (name) => [new URL(name, TARGET).pathname, NOTE + (await Bun.file(new URL(name, import.meta.url)).text())]));

if (import.meta.main) {
  for (const [path, text] of await copies()) await Bun.write(path, text);
  console.log("migrations copied");
}
