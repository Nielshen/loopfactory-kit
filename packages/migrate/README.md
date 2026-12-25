# @loopfactory/migrate

An app's database migrations: numbered SQL files, forward only, each run
once, everything that is missing in one transaction. No database client, no
logins, no opinion on where it runs.

**Why it is a package:** the app at its start, the platform's job before a
release and the check on a laptop must agree on what a file is called, what its
checksum is, where it is written down that it ran, and what it may not do.
Otherwise a file runs twice, or not at all.

Pre-release and optional, like every package in this kit. The bun-app template
has a copy, made by `bun run migrate:copy`.

## Check

```sh
lf-migrate check [dir]     # names, order and every rule; needs no database
```

The rules, and what they cannot see, are in [`src/lint.ts`](src/lint.ts). What
breaks the version before needs `-- contract: <reason>` in the file
(`contractReason` reads it).

Only the check refuses other files beside the `.sql` ones, a README too, and
names with more than 100 characters after the number: the platform takes no
release with them. A run leaves them alone.

Two limits bound the time and memory of a check, whatever a file holds: at most
4 `DO` in the text of each other (`too-deep`), and 1,000,000 words and signs in a
file (`too-long`). A file beyond them is not run, whatever `rules` a caller
chose, since the rest of it was not checked.

No option turns them off, also not for a file that ran somewhere before there
were limits: no real file is known to come near them. Where it ran, a run does
not read it again. An empty database refuses it: fill it from a dump of one where
it ran, with `app_migrations`. `lf-migrate check` stays red for such a file, and
changing it is no way out, since a run refuses a file that changed.

## Run

```ts
import { postgresJs, readMigrations, runMigrations } from "@loopfactory/migrate";

const run = await runMigrations(postgresJs(sql), await readMigrations("migrations"), {
  app: "web",
  hooks: {
    async begin(tx) {}, // settings, before the lock and any file
    async beforeCommit(tx, ran) {}, // your checks of pg_catalog; throw to undo everything
  },
});
// { app: "web", ran: [{ name, checksum, ms }], unknown: [] }
```

The client is anything with `query` and `transaction`: PGlite as it is, or
`postgres` through `postgresJs`. A run that did not happen throws, a
`MigrationError` with `code`, `file` and `sqlstate` where the files are the
reason. The types and their promises are in [`src/index.ts`](src/index.ts).

In the transaction, in this order:

1. `begin`, then an advisory lock per app, then the table `app_migrations`
   (`app`, `name`, `checksum`, `applied_at`) in the first schema of the session's
   `search_path` that has it, or in the first that can.
2. Each missing file inside of `EXECUTE`, where Postgres refuses `COMMIT`. After
   it, role and `search_path` must be as before, also those stored for later
   sessions (with `strictSettings`: every stored setting), the table must be the plain one, and it must hold exactly what ran.
3. What the files deferred: triggers fire, constraints are checked, cursors are
   closed. Then the same checks again.
4. `beforeCommit`, then `set transaction read only`. So a trigger that defers
   itself once more cannot write behind the checks, and a transaction that has
   failed cannot pass for a commit.

Only the files run with the caller's `search_path`. All else, the hooks too, runs
with `pg_catalog, pg_temp`: otherwise an operator that a file made could answer
for one of Postgres. For the same reason the table is not read, at the start
either, before the catalog says that nobody added an index, a trigger, a policy
or anything else that runs code. If it was, the run stops with `history`.

## What it leaves to you

- **Rights.** The SQL may do whatever its role may do. If you do not trust it,
  give the role one schema, and check in `beforeCommit` what a role does not
  prevent, such as `SECURITY DEFINER` functions.
- **A connection for each run,** closed afterwards, with its `search_path` set and
  a time limit: SQL can sleep, loop, turn off its timeouts, and leave settings,
  temporary tables and locks behind.
- **The login that reads the history:** never one that may do more than the role
  of the files.
- **Apps that share a role.** Each can change the tables of the others. A run that
  takes rows of another app out of the history is refused, not more.
- **A commit without an answer.** If the client loses the connection there, ask
  `appliedMigrations`.
- `CREATE INDEX CONCURRENTLY` and long backfills: they do not fit one
  transaction.
