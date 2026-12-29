#!/usr/bin/env bun
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { STANDALONE_USAGE, UsageError, standaloneCommand, writeBundle } from "./cli-standalone.ts";
import { parseAppManifest } from "./parse.ts";
import type { AppManifestV1 } from "./types.ts";

export interface CliIo {
  /** The file's text, or undefined when it does not exist. */
  readFile(path: string): Promise<string | undefined>;
  /** Writes the file, its folders included. */
  writeFile(path: string, content: string): Promise<void>;
  out(line: string): void;
  err(line: string): void;
}

const USAGE = `usage: lf-manifest check [dir]        checks dir/app.toml (dir defaults to .)
       lf-manifest standalone [dir]   renders it into plain Kubernetes YAML, to run
                                      the app without the platform; see --help there`;

const HELP = new Set(["--help", "-h"]);

/** Runs `lf-manifest` and returns its exit code: 0 done, 1 an invalid or missing file, 2 usage. */
export async function runCli(args: readonly string[], io: CliIo): Promise<number> {
  const [command = "", ...rest] = args;
  if (HELP.has(command) || (command === "check" && rest.some((arg) => HELP.has(arg)))) {
    io.out(USAGE);
    return 0;
  }
  if (command === "standalone") return rest.some((arg) => HELP.has(arg)) ? help(io) : await standalone(rest, io);
  if (command !== "check" || rest.length > 1) {
    io.err(USAGE);
    return 2;
  }
  const file = join(rest[0] ?? ".", "app.toml");
  if ((await readManifest(file, io)) === undefined) return 1;
  io.out(`${file}: ok`);
  return 0;
}

function help(io: CliIo): number {
  io.out(STANDALONE_USAGE);
  return 0;
}

async function standalone(args: readonly string[], io: CliIo): Promise<number> {
  try {
    const command = standaloneCommand(args);
    const manifest = await readManifest(join(command.dir, "app.toml"), io);
    if (manifest === undefined) return 1;
    // app.toml does not say it; the build's own configuration does.
    const component = manifest.kind !== "static" && (await io.readFile(join(command.dir, ".wash/config.yaml"))) !== undefined;
    const bundle = command.render(manifest, component);
    const unused = command.unused(manifest, component);
    if (unused.length) io.err(`note: no effect for ${component ? "a WebAssembly component" : "a static site"}: ${unused.join(", ")}`);
    return await writeBundle(bundle, command, io);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    for (const line of error.message.split("\n")) io.err(`error: ${line}`);
    io.err("lf-manifest standalone --help lists the options");
    return 2;
  }
}

/** The valid manifest with its warnings printed, or undefined with its errors printed. */
async function readManifest(file: string, io: CliIo): Promise<AppManifestV1 | undefined> {
  const text = await io.readFile(file);
  if (text === undefined) {
    io.err(`${file}: not found`);
    return undefined;
  }
  const result = parseAppManifest(text);
  if ("errors" in result) {
    for (const e of result.errors) {
      const at = e.line === undefined ? "" : `${e.line}:${e.column ?? 1}: `;
      const path = e.path ? `${e.path}: ` : "";
      io.err(`${file}: ${at}error: ${path}${e.message}`);
    }
    io.err(`${file}: ${result.errors.length} error${result.errors.length === 1 ? "" : "s"}`);
    return undefined;
  }
  for (const w of result.warnings) io.err(`${file}: warning: ${w.path}: ${w.message}`);
  return result.manifest;
}

if (import.meta.main) {
  const code = await runCli(process.argv.slice(2), {
    async readFile(path) {
      const f = Bun.file(path);
      return (await f.exists()) ? await f.text() : undefined;
    },
    async writeFile(path, content) {
      await mkdir(dirname(path), { recursive: true });
      await Bun.write(path, content);
    },
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  });
  process.exit(code);
}
