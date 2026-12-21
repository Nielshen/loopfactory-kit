import { mkdir, rm } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export interface BuildResult {
  outDir: string;
  files: string[];
}

function assertSafeOutDir(rootDir: string, outDir: string): string {
  if (outDir.trim() === "") {
    throw new Error("static-site build refused: outDir must not be empty");
  }
  const resolvedRoot = resolve(rootDir);
  const resolvedSrc = resolve(resolvedRoot, "src");
  const resolvedOut = resolve(resolvedRoot, outDir);
  const relToRoot = relative(resolvedRoot, resolvedOut);
  if (relToRoot === "" || relToRoot === "." || relToRoot === ".." || relToRoot.startsWith(`..${sep}`) || isAbsolute(relToRoot)) {
    throw new Error(`static-site build refused: outDir ${JSON.stringify(outDir)} must stay strictly inside ${resolvedRoot}`);
  }
  const relToSrc = relative(resolvedSrc, resolvedOut);
  if (relToSrc === "" || relToSrc === "." || (!relToSrc.startsWith(`..${sep}`) && relToSrc !== "..")) {
    throw new Error(`static-site build refused: outDir ${JSON.stringify(outDir)} must not overlap ${resolvedSrc}`);
  }
  return resolvedOut;
}

/** Copies static assets from `src/` into a clean output directory inside `rootDir` (default `dist`). */
export async function buildStaticSite(rootDir: string, outDir = join(rootDir, "dist")): Promise<BuildResult> {
  const resolvedRoot = resolve(rootDir);
  const srcDir = join(resolvedRoot, "src");
  const safeOutDir = assertSafeOutDir(resolvedRoot, outDir);

  await rm(safeOutDir, { recursive: true, force: true });
  await mkdir(safeOutDir, { recursive: true });

  const files: string[] = [];
  const glob = new Bun.Glob("**/*");
  for await (const relativePath of glob.scan({ cwd: srcDir, onlyFiles: true })) {
    const sourceFile = Bun.file(join(srcDir, relativePath));
    const targetPath = join(safeOutDir, relativePath);
    await mkdir(dirname(targetPath), { recursive: true });
    await Bun.write(targetPath, sourceFile);
    files.push(relativePath);
  }

  files.sort();
  if (!files.includes("index.html")) {
    throw new Error(`static-site build failed: ${join(srcDir, "index.html")} is missing`);
  }
  return { outDir: safeOutDir, files };
}

if (import.meta.main) {
  const rootDir = join(import.meta.dir, "..");
  const result = await buildStaticSite(rootDir);
  console.log(`built ${result.files.length} files to ${result.outDir}: ${result.files.join(", ")}`);
}
