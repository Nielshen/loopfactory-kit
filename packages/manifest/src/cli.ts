#!/usr/bin/env bun
import { join } from "node:path";
import { parseAppManifest } from "./parse.ts";

export interface CliIo {
  /** The file's text, or undefined when it does not exist. */
  readFile(path: string): Promise<string | undefined>;
  out(line: string): void;
  err(line: string): void;
}

const USAGE = "usage: lf-manifest check [dir]   checks dir/app.toml (dir defaults to .)";

/** Runs `lf-manifest` and returns its exit code: 0 valid, 1 invalid, 2 usage. */
export async function runCli(args: readonly string[], io: CliIo): Promise<number> {
  const [command, dir = ".", ...rest] = args;
  if (command !== "check" || rest.length > 0) {
    io.err(USAGE);
    return 2;
  }
  const file = join(dir, "app.toml");
  const text = await io.readFile(file);
  if (text === undefined) {
    io.err(`${file}: not found`);
    return 1;
  }
  const result = parseAppManifest(text);
  if ("errors" in result) {
    for (const e of result.errors) {
      const at = e.line === undefined ? "" : `${e.line}:${e.column ?? 1}: `;
      const path = e.path ? `${e.path}: ` : "";
      io.err(`${file}: ${at}error: ${path}${e.message}`);
    }
    io.err(`${file}: ${result.errors.length} error${result.errors.length === 1 ? "" : "s"}`);
    return 1;
  }
  for (const w of result.warnings) io.err(`${file}: warning: ${w.path}: ${w.message}`);
  io.out(`${file}: ok`);
  return 0;
}

if (import.meta.main) {
  const code = await runCli(process.argv.slice(2), {
    async readFile(path) {
      const f = Bun.file(path);
      return (await f.exists()) ? await f.text() : undefined;
    },
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  });
  process.exit(code);
}
