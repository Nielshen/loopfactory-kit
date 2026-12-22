# bun-app

A CRUD app in **TypeScript on Bun** with Postgres and no runtime dependency,
as an OCI image for a Kata microVM that sleeps when nobody asks. Adding a
feature: [AGENTS.md](AGENTS.md).

```sh
bun run dev        # http://localhost:8080 with a database in memory (PGlite, no Docker)
bun test           # every test, each file with its own database
bun run typecheck
bun run migrate    # migrations/ with the DATABASE_URL of the schema's owner
bun run start      # the production server
```

`src/kit/` is the kit's code, copied into the app: `endpoint.ts` and
`schema.ts` (server), `client.ts` (browser), `db.ts`, `migrate.ts`, `http.ts`,
and `testing.ts` and `dev.ts`, which never reach the image.

## What the platform gives, and what the app must keep

| Variable | What |
|---|---|
| `DATABASE_URL` | with `postgres = true`; any host but this machine is verified (`sslmode=verify-full`) |
| `PGSSLROOTCERT` | the file of the CA that signs for the database; without it, the public CAs |
| `DATABASE_PASSWORD_FILE` | optional: the password, read again for each connection |
| `LF_APP` | the app's name; separates the migrations of apps that share a database |

- **`/healthz`** answers 200 once the migrations ran. It does not ask the
  database later: a restart would not repair that.
- **`SIGTERM`** closes the port, finishes the open requests and exits 0. After
  10 s it cuts what is still open and exits 1.
- **Sleep:** after `idle_seconds` without a request the app scales to zero and
  the next request waits for the start, about 1 to 4 s (an estimate). Keep
  nothing in memory that must survive.
- **Migrations** run at the start if the app's role may change the schema. On
  the platform it may only read and write rows: the start then stops with the
  names of the missing files, until `bun run migrate` ran as the owner.

## Not here yet

- **Sign-in.** Every endpoint is public. Before real data, add the user to
  `Context` in `createApp` (`src/server.ts`) and to every `where`.
- **Pages.** The server answers JSON only. `client.ts` expects a page on the
  same origin; a page needs its own `content-security-policy`.
- **Files.** `@loopfactory/files` fits as it is: take its `0001_files.sql` as
  your next migration, pass `db` from `src/server.ts` to
  `postgresFileRepository(db)`, and send `/api/files` to its handler before
  the app's own. It needs sign-in, the `FILES_*` variables of a bucket, and the
  package itself, which is not on npm yet and brings the AWS SDK.
