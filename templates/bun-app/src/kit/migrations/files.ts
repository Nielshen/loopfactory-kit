// A copy of packages/migrate/src in loopfactory-kit, made by `bun run migrate:copy`: change it there.
/** The files of `migrations/`: what they are called, in which order they run, and their checksums. */
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Finding, Migration, MigrationFiles } from "./index.ts";
import { lint } from "./lint.ts";

const FILE = /^(\d{4})_[a-z0-9_]+\.sql$/;
/** Longer ones are refused by the platform; only the check says so, for one that ran keeps its name. */
const LONGEST = "0001_.sql".length + 100;

const normalized = (text: string) => text.replaceAll("\r\n", "\n");

/** SHA-256 in hex of the text in UTF-8, with `\n` at the end of each line. */
export const migrationChecksum = (text: string): string => createHash("sha256").update(normalized(text)).digest("hex");

/** From names and texts, whatever they come from. A name that does not end in `.sql` is left out. */
export function orderMigrations(entries: Iterable<{ readonly name: string; readonly text: string }>): MigrationFiles {
  // By code unit, not by the language of the machine.
  const sorted = [...entries].filter(({ name }) => name.endsWith(".sql")).toSorted((a, b) => (a.name < b.name ? -1 : 1));
  const problems: Finding[] = [];
  let last = 0;
  for (const { name } of sorted) {
    const number = Number(FILE.exec(name)?.[1] ?? Number.NaN);
    if (number !== last + 1) {
      const expected = String(last + 1).padStart(4, "0");
      problems.push(nameFinding(name, `expected number ${expected}`, `Small letters, digits and _ after the number, as in ${expected}_create_items.sql, without gaps or doubles.`));
    }
    last = Number.isNaN(number) ? last + 1 : number;
  }
  const files: Migration[] = sorted.map(({ name, text }) => ({ name, text: normalized(text), checksum: migrationChecksum(text) }));
  return { files, problems };
}

/** The `.sql` files of a directory. */
export async function readMigrations(dir: string): Promise<MigrationFiles> {
  const names = (await readdir(dir)).filter((name) => name.endsWith(".sql"));
  // As `Bun.file().text()` reads them, which made the first checksums: without a byte order mark.
  return orderMigrations(await Promise.all(names.map(async (name) => ({ name, text: new TextDecoder().decode(await readFile(join(dir, name))) }))));
}

/** Everything `lf-migrate check` finds in a directory: names, order and every rule of `lint`. */
export async function checkMigrations(dir: string): Promise<{ count: number; findings: Finding[] }> {
  const { files, problems } = await readMigrations(dir);
  // A README too: the platform takes a release's migrations only from a directory that holds nothing else.
  // The Finder's own file stays out of git, so it reaches nobody.
  const strays = (await readdir(dir)).filter((name) => !name.endsWith(".sql") && name !== ".DS_Store").toSorted();
  const unread = strays.map((name) => nameFinding(name, "never runs, because its name does not end in .sql", "Rename it, or move it elsewhere."));
  const long = files.filter(({ name }) => name.length > LONGEST).map(({ name }) => nameFinding(name, "the name is too long", "At most 100 characters between the number and .sql."));
  return { count: files.length, findings: [...unread, ...problems, ...long, ...files.flatMap(({ name, text }) => lint(name, text))] };
}

const nameFinding = (file: string, what: string, instead: string): Finding => ({ file, line: 1, rule: "file-name", what, instead, contract: false });

export const describeFinding = ({ file, line, rule, what, instead }: Finding): string => `migrations/${file}:${line}: ${rule}: ${what}. ${instead}`;
