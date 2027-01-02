import { MAX_SECRETS } from "@loopfactory/manifest";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { appsOf } from "./check.ts";
import { look, type Facts } from "./facts.ts";
import { readRepo } from "./repo.ts";

/** An app that `lf init` looked at. Without `text` its `app.toml` was there already and stays as it is. */
export interface Begun {
  /** From the directory it was given. */
  readonly file: string;
  readonly text?: string;
}

/** Writes an `app.toml` for each app in a directory that has none. */
export async function init(dir: string): Promise<Begun[]> {
  const begun: Begun[] = [];
  for (const app of (await appsOf(dir)).apps) {
    const file = `${app.prefix}app.toml`;
    const repo = await readRepo(app.dir);
    const text = repo.names.has("app.toml") ? undefined : manifestFor(look(repo));
    // `wx`: a file that came in the meantime is not overwritten either.
    if (text !== undefined) await writeFile(join(app.dir, "app.toml"), text, { flag: "wx" });
    begun.push({ file, ...(text !== undefined && { text }) });
  }
  return begun;
}

/** The smallest file that asks for what was found. What is a guess is a comment. */
export function manifestFor({ builtOnly, postgres, readsPasswordFile, envExample, hosts }: Facts): string {
  if (builtOnly !== undefined) return `schema = 1\nkind = "static"   # built files and no server\n${builtOnly === "." ? "" : `\n[static]\ndir = "${builtOnly}"   # the build writes here\n`}`;
  const parts = ["schema = 1\n"];
  if (postgres !== undefined) {
    parts.push("[capabilities]\npostgres = true\n");
    const line = "password_file = 2";
    parts.push(readsPasswordFile ? `[postgres]\n${line}\n` : `# Once the code reads the file DATABASE_PASSWORD_FILE names for each new connection:\n# [postgres]\n# ${line}\n`);
  }
  const secrets = envExample.map((name) => [name.toLowerCase().replaceAll("_", "-"), name] as const).filter(([name]) => /^[a-z](?:[a-z0-9-]{0,30}[a-z0-9])?$/.test(name));
  if (secrets.length > 0) {
    const lines = secrets.slice(0, MAX_SECRETS).map(([name, from]) => `${name} = "TODO: say what ${from} is for, or delete this line if it is no secret"\n`);
    parts.push(`# A name and what it is for, never the value.\n[secrets]\n${lines.join("")}`);
  }
  if (hosts.size > 0) {
    parts.push(`# A guess from the code. Keep those the server itself calls, and take the # away:\n# [network]\n# outbound = [${[...hosts.keys()].map((host) => `"${host}"`).join(", ")}]\n`);
  }
  return parts.join("\n");
}
