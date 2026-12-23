// A copy of packages/migrate/src in loopfactory-kit, made by `bun run migrate:copy`: change it there.
/** The client `postgres` as a `MigrationClient`. This package does not depend on it. */
import type { MigrationClient, MigrationSession } from "./index.ts";

/** What is used of `postgres({ ... })`. Give it `max: 1` if the session has settings of its own, and `onnotice`: without it the client prints each notice, and a file can write those. */
export interface PostgresJs extends Unsafe {
  begin(run: (tx: Unsafe) => Promise<unknown>): Promise<unknown>;
}

interface Unsafe {
  // `any`: the package has its own types for parameters and rows.
  unsafe(text: string, values?: any[]): PromiseLike<Iterable<any>>;
}

const session = (sql: Unsafe): MigrationSession => ({
  query: async <Row>(text: string, values: unknown[] = []) => ({ rows: [...(await sql.unsafe(text, values))] as Row[] }),
});

export const postgresJs = (sql: PostgresJs): MigrationClient => ({
  ...session(sql),
  transaction: async <T>(run: (tx: MigrationSession) => Promise<T>) => {
    // In an object, because `begin` would await the parts of an array.
    const { value } = (await sql.begin(async (tx) => ({ value: await run(session(tx)) }))) as { value: T };
    return value;
  },
});
