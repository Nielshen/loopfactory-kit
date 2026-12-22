import { lstat, mkdir, readdir, realpath, rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";

const DEFAULT_DIR = "dist";
/** The platform serves everything below this path as immutable. */
const ASSETS = "assets";
/** The starter's own directories. Dot directories (`.git`) are refused as well. */
const RESERVED = ["src", "static", "scripts", "node_modules"];
/** Empty file in the output: this build made the directory and may empty it. */
const MARKER = ".static-site-build";
/** The one dot name in static/ that is meant for the public. */
const PUBLIC_DOT_NAME = ".well-known";

export interface BuildResult {
  outDir: string;
  files: string[];
}

/** `[static] dir` of an `app.toml`: the directory the platform uploads. */
export function staticDir(appToml: string): string {
  const { static: table } = Bun.TOML.parse(appToml) as { static?: { dir?: unknown } };
  const dir = table?.dir ?? DEFAULT_DIR;
  if (typeof dir !== "string") throw new Error("static-site build refused: [static] dir in app.toml must be a string");
  return dir;
}

/** The build empties its output directory, so it must hold nothing else. */
async function assertSafeOutDir(rootDir: string, dir: string): Promise<string> {
  if (dir.trim() === "") throw new Error("static-site build refused: [static] dir must not be empty");
  const out = resolve(rootDir, dir);
  const fromRoot = relative(rootDir, out);
  if (fromRoot === "" || fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) {
    throw new Error(`static-site build refused: [static] dir ${JSON.stringify(dir)} must stay strictly inside ${rootDir}`);
  }
  assertNotReserved(dir, fromRoot);
  const existing = await nearestExisting(out);
  const real = relative(await realpath(rootDir), await realpath(existing === out ? dirname(out) : existing));
  if (real === ".." || real.startsWith(`..${sep}`) || isAbsolute(real)) {
    throw new Error(`static-site build refused: [static] dir ${JSON.stringify(dir)} leads out of ${rootDir} through a link`);
  }
  assertNotReserved(dir, real);
  if (existing !== out) return out;
  if (!(await lstat(out)).isDirectory()) {
    throw new Error(`static-site build refused: [static] dir ${JSON.stringify(dir)} is not a directory`);
  }
  const names = await readdir(out);
  if (names.length > 0 && !names.includes(MARKER)) {
    throw new Error(`static-site build refused: ${out} holds files this build did not make; move them or delete the directory`);
  }
  return out;
}

function assertNotReserved(dir: string, fromRoot: string): void {
  // Lower case: macOS treats `SRC` and `src` as one directory.
  const top = fromRoot.split(sep)[0]!.toLowerCase();
  if (top.startsWith(".") || RESERVED.includes(top)) {
    throw new Error(`static-site build refused: [static] dir ${JSON.stringify(dir)} must not be in ${top}/`);
  }
}

/** The path itself, or its nearest parent that exists. */
async function nearestExisting(path: string): Promise<string> {
  const found = await lstat(path).then(
    () => true,
    () => false,
  );
  return found || dirname(path) === path ? path : nearestExisting(dirname(path));
}

async function filesIn(dir: string, pattern: string): Promise<string[]> {
  const files: string[] = [];
  for await (const path of new Bun.Glob(pattern).scan({ cwd: dir, onlyFiles: true, dot: true })) {
    if (basename(path) !== ".DS_Store") files.push(path.split(sep).join("/"));
  }
  return files.sort();
}

/** Bundles the pages; everything they load gets a content hash in its name. */
async function bundle(srcDir: string, pages: string[]): Promise<Map<string, Blob>> {
  const built = await Bun.build({
    entrypoints: pages.map((page) => join(srcDir, page)),
    root: srcDir,
    target: "browser",
    minify: true,
    publicPath: "/",
    // `/favicon.ico` and the like come from static/ and keep their name.
    external: ["/*"],
    naming: {
      entry: "[dir]/[name].[ext]",
      chunk: `${ASSETS}/[name]-[hash].[ext]`,
      asset: `${ASSETS}/[name]-[hash].[ext]`,
    },
    throw: false,
  });
  if (!built.success) throw new Error(`static-site build failed:\n${built.logs.map(String).join("\n")}`);
  return new Map(built.outputs.map((file) => [posix.normalize(file.path.split(sep).join("/")), file]));
}

/** The addresses in a `srcset`: each up to a space or the comma that ends it. */
function srcsetUrls(value: string): string[] {
  return [...value.matchAll(/([^\s,](?:\S*[^\s,])?)(?:\s+[\d.]+[wxh])*\s*(?:,|$)/g)].map((match) => match[1]!);
}

/**
 * Removes the empty script Bun adds to a page without one, and lists the files
 * the page loads that are not in the output. Those would be a 404 on the site.
 */
function finishPage(page: string, html: string, files: Map<string, Blob>): { html: string; missing: string[] } {
  const origin = "http://site.invalid";
  const missing: string[] = [];
  const rewriter = new HTMLRewriter().on("*", {
    element(element) {
      const single = element.tagName === "link" ? ["href"] : ["src", "poster"];
      const values = [
        ...single.map((name) => element.getAttribute(name)),
        ...["srcset", "imagesrcset"].flatMap((name) => srcsetUrls(element.getAttribute(name) ?? "")),
      ];
      for (const value of values) {
        if (value === null) continue;
        const url = new URL(value, `${origin}/${page}`);
        if (url.origin !== origin) continue;
        const path = decodeURIComponent(url.pathname).slice(1);
        const file = files.get(path === "" || path.endsWith("/") ? `${path}index.html` : path);
        if (file === undefined) missing.push(`${page}: ${value}`);
        else if (element.tagName === "script" && file.size === 0) element.remove();
      }
    },
  });
  return { html: rewriter.transform(html), missing };
}

/** Builds `src/` and `static/` into the directory `app.toml` names. */
export async function buildStaticSite(root: string): Promise<BuildResult> {
  const rootDir = resolve(root);
  const outDir = await assertSafeOutDir(rootDir, staticDir(await Bun.file(join(rootDir, "app.toml")).text()));
  const srcDir = join(rootDir, "src");
  const fixedDir = join(rootDir, "static");

  const pages = await filesIn(srcDir, "**/*.html");
  if (!pages.includes("index.html")) throw new Error(`static-site build failed: ${join(srcDir, "index.html")} is missing`);
  const fixed = (await readdir(rootDir)).includes("static") ? await filesIn(fixedDir, "**/*") : [];

  // Only the bundler writes below assets/: a file without a hash there would
  // stay in browser caches after it changed.
  const unhashed = [...pages, ...fixed].find((path) => path.split("/")[0]!.toLowerCase() === ASSETS);
  if (unhashed !== undefined) {
    throw new Error(`static-site build refused: ${unhashed} has no content hash, so it must not be in ${ASSETS}/`);
  }

  const hidden = [...pages, ...fixed].find((path) => path.split("/").some((name) => name.startsWith(".") && name !== PUBLIC_DOT_NAME));
  if (hidden !== undefined) {
    throw new Error(`static-site build refused: ${hidden} would be public; of the dot names only ${PUBLIC_DOT_NAME}/ may be`);
  }

  const output = await bundle(srcDir, pages);
  for (const path of fixed) {
    if (output.has(path)) throw new Error(`static-site build refused: ${path} is in both src/ and static/`);
    output.set(path, Bun.file(join(fixedDir, path)));
  }

  const missing: string[] = [];
  for (const page of pages) {
    const finished = finishPage(page, await output.get(page)!.text(), output);
    missing.push(...finished.missing);
    output.set(page, new Blob([finished.html]));
  }
  if (missing.length > 0) throw new Error(`static-site build failed: a page loads files that are not in the output:\n${missing.join("\n")}`);
  for (const [path, file] of output) if (path.endsWith(".js") && file.size === 0) output.delete(path);

  await rm(outDir, { recursive: true, force: true });
  await Bun.write(join(outDir, MARKER), "");
  for (const [path, file] of output) {
    const target = join(outDir, path);
    await mkdir(dirname(target), { recursive: true });
    await Bun.write(target, file);
  }
  return { outDir, files: [...output.keys()].sort() };
}

if (import.meta.main) {
  const result = await buildStaticSite(join(import.meta.dir, ".."));
  console.log(`built ${result.files.length} files to ${result.outDir}: ${result.files.join(", ")}`);
}
