# bun-app

A CRUD app in **TypeScript on Bun** with Postgres and one runtime package (the
client `postgres`), as an OCI image for a Kata microVM. Adding a feature:
[AGENTS.md](AGENTS.md).

```sh
bun install        # from bun.lock, like the image: commit it with every change of package.json
bun run dev        # http://localhost:8080 with a database in memory (PGlite, no Docker)
bun test           # every test, each file with its own database
bun run typecheck
bun run migrate check   # what may stand in migrations/; needs no database
bun run check           # all three
bun run migrate    # migrations/ with the DATABASE_URL of the schema's owner
bun run start      # the production server
```

`src/kit/` is the kit's code, copied into the app: `endpoint.ts` and
`schema.ts` (server), `client.ts` (browser), `db.ts` with `db-errors.ts` and
`password-file.ts`, `secret.ts`, `mounted-file.ts` (which those two read their
files with), `http.ts`, `migrate.ts` with `migrations/` (how the files are
read, checked and run, a copy of `@loopfactory/migrate`), and `testing.ts` and
`dev.ts`, which never reach the image.

## After copying it

1. **The name:** `bun-app` in `package.json`, `src/server.ts`, `src/routes.ts`
   and `src/server.test.ts`.
2. **The host:** `[network] public` in `app.toml`, one that the platform granted.
   With any other the app is released all the same, and nobody reaches it.
3. **Without a database,** take all of it out. `postgres = true` alone is not
   enough: the server does not start without `DATABASE_URL`, and the platform
   refuses migrations of an app that asks for no database.
   - `app.toml`: `postgres = true`
   - `migrations/`, its `COPY` in the `Containerfile`, and in `package.json` the
     script `migrate` and `bun run migrate check` in `check`
   - `src/items.ts` and `src/items.test.ts`, and its line in `src/routes.ts`
   - what uses `db` or `sql` in `src/server.ts` and `src/context.ts`, and with it
     `src/test-app.ts` and the tests in `src/server.test.ts` that need it
   - in `AGENTS.md` the migrations, the steps of a table and the rules on SQL
   - `dev`: `bun --watch src/server.ts`; `src/kit/dev.ts` starts a database
   - in `src/kit/`: `db.ts`, `password-file.ts`, `migrate.ts`, `migrations/`,
     `testing.ts`, `dev.ts` and the tests of the first three; then the packages
     `postgres` and `@electric-sql/pglite`. `db-errors.ts` stays: `endpoint.ts`
     reads it. So does `mounted-file.ts`: `secret.ts` reads it.

## What the platform gives, and what the app must keep

| Variable | What |
|---|---|
| `DATABASE_URL` | with `postgres = true`; any host but this machine is verified (`sslmode=verify-full`) |
| `PGSSLROOTCERT` | the file of the CA that signs for the database, read once: a new CA needs a restart; without it, the public CAs |
| `DATABASE_PASSWORD_FILE` | optional: a file with the password, which then need not be in the URL; read again for each connection, see below |
| `LF_APP` | the app's name; separates the migrations of apps that share a database |

- **`/healthz`** answers 200 once the app started, and never looks at the
  database. The platform asks it both whether to send requests and whether to
  restart, so a check of the database there would restart every copy when the
  database is away. So watch the 503s of the requests, not `/healthz`: it stays
  200 while no query works. The app recovers by itself when the database is
  back: while it cannot connect or sign in it tries less and less often, in
  the end every 2.5 to 5 s, and answers 503 at once in between. So it is back
  5 s at most after the database is, or 10 s if the database did not answer
  at all: a sign-in under way then first runs into its own limit of 5 s. A
  renewed password in `DATABASE_URL` needs a restart that nothing triggers;
  one in `DATABASE_PASSWORD_FILE` does not.
- **A password that changes while the app runs:** give the URL without one and
  the path of a file, such as a mounted Secret (as a directory: Kubernetes does
  not renew one mounted with `subPath`):

  ```sh
  DATABASE_URL=postgres://shop@pooler.example:5432/shop?sslmode=verify-full
  DATABASE_PASSWORD_FILE=/run/secrets/database/password
  ```

  Line 1 is the password now (`current`); line 2, if there is one, the password
  after it (`next`). To change it, write both, change it in Postgres, then
  write the new one as line 1. Keep this order: with the new one in line 1
  before Postgres has changed, transactions with their own `limitMs` can fail
  at that moment. The file wins over a password in the URL, and that one is not
  used when the file is missing. Each new connection reads the file and signs
  in with `current`; if the server refuses it, the next one uses the other
  password, which stays in use until it is refused too or the file changes. A
  query goes on trying for up to 1 s, so with two wrong passwords the 503 comes
  that much later. Once a password works again the app is back within 5 s, or
  within 10 s if it is the one tried second: line 2 of a file that changed,
  else the one refused last. A transaction with its own `limitMs` tries each password
  once; it has a connection of its own and so no pause in common with others:
  with two wrong passwords each such transaction makes two sign-ins. Any other
  error does not try `next`. PgBouncer's refusal is known by its text, as
  version 1.26 words it. Open connections go on with the password they signed in
  with. An empty line 1, a third line, a line break other than
  LF or CRLF, spaces around a password or more than 8 KiB are refused. A file
  that is missing or refused counts as the database being away: 503, and the
  reason, without the content, in the log.
- **Secrets of the app's own,** such as a mail provider's key: name each in
  `[secrets]` in `app.toml` with what it is for, never the value, and call
  `await secret("mail-key")` (`src/kit/secret.ts`) each time you need it. So a
  changed value works without a restart, after some minutes: withdraw the old
  one only then. One kept in a variable does not. A value that is missing or
  empty throws. On your machine, put each into a file of that name in a
  directory outside the repository and start with
  `APP_SECRETS_DIR=<that directory>`. The platform refuses `[secrets]` in
  `app.toml` so far.
- **Time limit:** a query, or a whole transaction, has 10 s, the wait for a
  connection included; then it is undone and answers 503. This needs **Postgres
  17 or later**. An older one limits each statement and each pause between two,
  but not their sum.
- **`SIGTERM`** closes the port, finishes the open requests and exits 0. After
  10 s it cuts what is still open and exits 1.
- **Memory:** a release or a restart starts the app anew. Keep nothing in memory
  that must survive.
- **Migrations:** the start runs what is missing in `migrations/`, in one
  transaction, and refuses psql commands, `CREATE EXTENSION` and `SECURITY
  DEFINER`, but does not see them in SQL that a file makes at run time
  (`EXECUTE` in a `DO` block). All other rules are only in `bun run migrate check`, so run that
  before a release: a file that ran cannot be corrected, and an empty database
  must still take it. If the app's role may not change the schema, the start
  stops with the names of the files; run `bun run migrate` as the owner then.
  Planned, not there yet: a job of the platform runs the files before each
  release, as a role that owns only this app's schema, and the app's own role
  never changes it.

## Not here yet

- **Sleep.** The platform refuses `[scaling]` in `app.toml` so far and runs one
  copy. Once it can, the app scales to zero after `idle_seconds` without a
  request, and the next one waits for the start.
- **A check of `app.toml`** in `bun run check`. It needs `@loopfactory/manifest`
  on npm, or a copy of its parser in `src/kit/`.
- **Sign-in. Every endpoint is public,** the deletes too. Before real data, add
  the user to `Context` in `createApp` (`src/server.ts`) and to every `where`.
  `@loopfactory/auth` fits as it is: its `0001_auth.sql` as your next migration,
  `db` as its `sql`, its `handle` before the app's own handler, its `session` in
  `createApp`. It is not on npm yet, and the platform refuses `[login]` in
  `app.toml` so far.
- **Pages.** The server answers JSON only. `client.ts` expects a page on the
  same origin; a page needs its own `content-security-policy`.
- **Files.** `@loopfactory/files` fits as it is: take its `0001_files.sql` as
  your next migration, pass `db` from `src/server.ts` to
  `postgresFileRepository(db)`, and send `/api/files` to its handler before
  the app's own. It needs sign-in, the `FILES_*` variables of a bucket, and the
  package itself, which is not on npm yet and brings the AWS SDK.
