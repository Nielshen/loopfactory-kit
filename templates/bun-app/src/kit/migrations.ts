/**
 * The files of `migrations/`: what they are called, in which order they run and
 * the checksum under which the database remembers them. `migrate.ts` and
 * whatever else runs or checks the files share this.
 */
import { readdir } from "node:fs/promises";
import { type Finding, lint } from "./lint.ts";

export const MIGRATIONS_DIR = new URL("../../migrations/", import.meta.url).pathname;
const FILE = /^(\d{4})_[a-z0-9_]+\.sql$/;

export interface Migration {
  readonly name: string;
  /** With `\n` at the end of each line, whatever the file has. */
  readonly text: string;
  /** SHA-256 of `text` in hex. */
  readonly checksum: string;
}

/** The files in their order, and which names do not fit. */
export async function readMigrations(dir: string): Promise<{ files: Migration[]; problems: Finding[] }> {
  const names = (await readdir(dir)).filter((name) => name.endsWith(".sql")).toSorted();
  const files: Migration[] = [];
  const problems: Finding[] = [];
  let last = 0;
  for (const name of names) {
    const number = Number(FILE.exec(name)?.[1] ?? Number.NaN);
    if (number !== last + 1) {
      const expected = String(last + 1).padStart(4, "0");
      problems.push({
        file: name,
        line: 1,
        rule: "file-name",
        what: `expected number ${expected}`,
        instead: `Small letters, digits and _ after the number, as in ${expected}_create_items.sql, without gaps or doubles.`,
        contract: false,
      });
    }
    last = Number.isNaN(number) ? last + 1 : number;
    const text = (await Bun.file(`${dir}/${name}`).text()).replaceAll("\r\n", "\n");
    files.push({ name, text, checksum: new Bun.CryptoHasher("sha256").update(text).digest("hex") });
  }
  return { files, problems };
}

/** Everything `bun run migrate check` finds, without a database. */
export async function checkMigrations(dir: string): Promise<{ count: number; findings: Finding[] }> {
  const { files, problems } = await readMigrations(dir);
  const strays = (await readdir(dir)).filter((name) => /\.sql$/i.test(name) && !name.endsWith(".sql")).toSorted();
  const unread = strays.map((file) => ({
    file,
    line: 1,
    rule: "file-name",
    what: "never runs, because its name does not end in .sql",
    instead: "Rename it, or move it elsewhere.",
    contract: false,
  }));
  return { count: files.length, findings: [...unread, ...problems, ...files.flatMap(({ name, text }) => lint(name, text))] };
}

export const describeFinding = ({ file, line, rule, what, instead }: Finding) => `migrations/${file}:${line}: ${rule}: ${what}. ${instead}`;
