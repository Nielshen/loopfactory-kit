#!/usr/bin/env bun
/** `lf-migrate check [dir]`: every rule, without a database. */
import { checkMigrations, describeFinding } from "./files.ts";

const [command, dir = "migrations", ...rest] = process.argv.slice(2);
if (command !== "check" || rest.length > 0) {
  console.error("usage: lf-migrate check [dir]   checks the SQL files in dir (default: migrations)");
  process.exit(2);
}
try {
  const { count, findings } = await checkMigrations(dir);
  for (const finding of findings) console.error(describeFinding(finding));
  if (findings.length === 0) console.log(`migrations: ${count} checked, ok`);
  process.exit(findings.length === 0 ? 0 : 1);
} catch (error) {
  console.error(`migrations: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
