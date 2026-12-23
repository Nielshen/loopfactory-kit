import type { AppliedMigration, Migration, MigrationClient, MigrationFiles, MigrationOptions, MigrationPlan, MigrationRun, MigrationSession } from "./index.ts";

/** What ran for `app` so far, or nothing where the table is not there yet. */
export async function appliedMigrations(_db: MigrationSession, _app: string): Promise<AppliedMigration[]> {
  throw new Error("not built yet");
}

/** What is still to run. Throws `changed` or `order` when the files do not continue what ran. */
export function planMigrations(_files: readonly Migration[], _applied: readonly AppliedMigration[]): MigrationPlan {
  throw new Error("not built yet");
}

/** Runs what is missing, all of it or nothing. */
export async function runMigrations(_client: MigrationClient, _files: MigrationFiles, _options: MigrationOptions): Promise<MigrationRun> {
  throw new Error("not built yet");
}
