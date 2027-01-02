/** What is in an app's directory, read without following a link and without opening a file that may hold a secret. */
import type { Dirent } from "node:fs";
import { lstat, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

export interface RepoFile {
  /** From the app's directory, with `/`. */
  readonly path: string;
  readonly text: string;
}

export interface Repo {
  /** Every file and link, those that were not opened too. */
  readonly names: ReadonlySet<string>;
  readonly links: ReadonlySet<string>;
  /** The app's own code, without tests and without the configuration of tools. */
  readonly code: readonly RepoFile[];
  /** The text of a file at this path, if it is one of those that are opened. */
  text(path: string): string | undefined;
  /** There were more or larger files than are read. */
  readonly partly: boolean;
}

/** Made by tools, or somebody else's. */
const SKIPPED = new Set(["node_modules", "bower_components", "vendor", "venv", "env", "__pycache__", "site-packages", "target", "dist", "build", "out", "coverage"]);
const MIGRATIONS = "migrations/";
const MAX_FILES = 5000;
const MAX_BYTES = 512 * 1024;

const CODE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|py|go|rs|rb|php|java|kt|cs|exs?)$/;
const NOT_THE_APP = /(?:^|\/)(?:tests?|__tests__|spec|e2e|fixtures|examples?|docs|stories|scripts)\/|[._](?:test|spec|stories|config)\.[^/]+$|(?:^|\/)(?:test_[^/]*|conftest)\.py$|(?:^|\/)test-[^/]*$|\.d\.ts$/;
/**
 * Opened beside the code. A list of what is opened, not of what is not: a
 * `.env`, a key or a dump is never read, whatever it is called.
 */
const OPENED = /^(?:app\.toml|package\.json|requirements[^/]*\.txt|pyproject\.toml|Pipfile|Procfile|Containerfile|Dockerfile|\.gitignore|\.gitattributes|index\.html|next\.config\.[cm]?[jt]s|prisma\/schema\.prisma|\.env\.(?:example|sample|template))$/;

export async function readRepo(dir: string): Promise<Repo> {
  const names = new Set<string>();
  const links = new Set<string>();
  const texts = new Map<string, string>();
  let partly = false;

  const open = async (path: string): Promise<void> => {
    try {
      if ((await lstat(join(dir, path))).size > MAX_BYTES) partly = true;
      else texts.set(path, await readFile(join(dir, path), "utf8"));
    } catch (error) {
      // Without one of these the answer would be wrong, without some code it is only shorter.
      if (OPENED.test(path)) throw error;
      partly = true;
    }
  };
  const walk = async (folder: string): Promise<void> => {
    // The faults come from these two: read first and whole, however much else there is.
    const needed = folder === "" || folder === MIGRATIONS;
    let entries: Dirent[];
    try {
      entries = await readdir(join(dir, folder), { withFileTypes: true });
    } catch (error) {
      if (needed) throw error;
      partly = true;
      return;
    }
    const rank = (entry: Dirent) => (entry.isDirectory() ? (`${folder}${entry.name}/` === MIGRATIONS ? 1 : 2) : 0);
    for (const entry of entries.toSorted((a, b) => rank(a) - rank(b) || (a.name < b.name ? -1 : 1))) {
      const path = folder + entry.name;
      const always = needed && (!entry.isDirectory() || `${path}/` === MIGRATIONS);
      if (!always && names.size >= MAX_FILES) {
        partly = true;
        return;
      }
      if (entry.isDirectory()) {
        // Folders with a dot belong to tools.
        if (!SKIPPED.has(entry.name) && !entry.name.startsWith(".")) await walk(`${path}/`);
        continue;
      }
      names.add(path);
      if (!entry.isFile()) links.add(path);
      else if (OPENED.test(path) || (CODE.test(path) && !NOT_THE_APP.test(path))) await open(path);
    }
  };
  await walk("");

  const code = [...texts].filter(([path]) => CODE.test(path) && !NOT_THE_APP.test(path)).map(([path, text]) => ({ path, text }));
  return { names, links, code, text: (path) => texts.get(path), partly };
}

export interface Place {
  readonly file: string;
  readonly line: number;
}

const COMMENT = /^\s*(?:\/\/|\/?\*|#|<!--|--)/;

/** Each match of a pattern with the flag `g`, line by line. A line that is a comment does not count. */
export function* matches(files: readonly RepoFile[], pattern: RegExp): Generator<Place & { readonly match: RegExpMatchArray }> {
  for (const { path, text } of files) {
    for (const [at, line] of text.split("\n").entries()) {
      if (COMMENT.test(line)) continue;
      for (const match of line.matchAll(pattern)) yield { file: path, line: at + 1, match };
    }
  }
}

/** As `matches`, for a pattern that may go over several lines. */
export function* spans(files: readonly RepoFile[], pattern: RegExp): Generator<Place & { readonly rest: string }> {
  for (const { path, text: all } of files) {
    const text = all.split("\n").map((line) => (COMMENT.test(line) ? "" : line)).join("\n");
    let line = 1;
    let counted = 0;
    let left = MAX_CALLS;
    for (const { index, 0: found } of text.matchAll(pattern)) {
      if (left-- === 0) break;
      for (; counted < index; counted++) if (text[counted] === "\n") line++;
      yield { file: path, line, rest: text.slice(index + found.length, index + found.length + MAX_CALL) };
    }
  }
}

/** Longer than the options of any call this command looks at, and more than a file has of them. */
const MAX_CALL = 1000;
const MAX_CALLS = 100;

/**
 * The names and numbers a call is given, for a pattern that ends with its `(`:
 * without texts, comments and what stands deeper than its options.
 */
export function* calls(files: readonly RepoFile[], pattern: RegExp): Generator<Place & { readonly options: string }> {
  for (const { file, line, rest } of spans(files, pattern)) yield { file, line, options: options(rest, file.endsWith(".py")) };
}

function options(rest: string, python: boolean): string {
  let kept = "";
  const open = ["("];
  for (const [part] of rest.matchAll(python ? /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|#.*|[^]/g : /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\/\/.*|\/\*[^]*?\*\/|[^]/g)) {
    if (part.length > 1) continue;
    if (/[)\]}]/.test(part)) open.pop();
    if (open.length === 0) break;
    if (open.length === 1 || (open.length === 2 && open[1] === "{")) kept += part;
    if (/[([{]/.test(part)) open.push(part);
  }
  return kept;
}

export const first = (files: readonly RepoFile[], pattern: RegExp): Place | undefined => {
  for (const { file, line } of matches(files, pattern)) return { file, line };
  return undefined;
};

/**
 * The line of `app.toml` a field path such as `network.outbound[1]` stands on,
 * or of the nearest table or field around it. Undefined when nothing of it is there.
 */
export function lineOf(text: string, path: string): number | undefined {
  const tables = new Map<string, number>();
  let table = "";
  let best: { readonly line: number; readonly length: number } | undefined;
  for (const [at, line] of text.split("\n").entries()) {
    const header = /^\s*(\[\[?)\s*([\w."'-]+)\s*\]/.exec(line);
    const key = /^\s*([\w."'-]+)\s*=/.exec(line)?.[1]?.replaceAll(/["']/g, "");
    let place: string;
    if (header) {
      table = (header[2] ?? "").replaceAll(/["']/g, "");
      if (header[1] === "[[") {
        const count = tables.get(table) ?? 0;
        tables.set(table, count + 1);
        table += `[${count}]`;
      }
      place = table;
    } else if (key === undefined) continue;
    else place = table === "" ? key : `${table}.${key}`;
    const length = within(path, place) ? place.length : within(place, path) ? path.length : 0;
    if (length > (best?.length ?? 0)) best = { line: at + 1, length };
  }
  return best?.line;
}

/** Whether `path` is `outer` or something in it. */
const within = (path: string, outer: string): boolean => path === outer || path.startsWith(`${outer}.`) || path.startsWith(`${outer}[`);
