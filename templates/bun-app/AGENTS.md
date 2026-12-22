# Working on this app

Change `src/*.ts`, `migrations/` and `app.toml`. Leave `src/kit/` alone: it is
the kit's code. Add no package without asking.

**Every endpoint is public.** There is no sign-in: whoever knows the address can
read, change and delete. Say so to the user before real data goes in; the place
for it is `createApp` in `src/server.ts`, see the README.

## Add a resource

1. `migrations/0002_create_<name>.sql`: the next number, plain SQL. Never edit
   a file that has run; write the next one. Only add what the version still
   running can live with, and remove columns one release later. All files run
   in one transaction, later by a job of the platform (planned): no `BEGIN` or
   `COMMIT`, no `SET ROLE` or `search_path`, no psql command (`\copy`), no
   `CREATE EXTENSION`, no `SECURITY DEFINER`, no `CREATE INDEX CONCURRENTLY`.
2. `src/<name>.ts`: copy `src/items.ts`. Each entry is one endpoint:
   `"PATCH /api/items/:id": endpoint({ params, query, body, output, status }, handler)`.
3. `src/routes.ts`: import it and spread it into `routes`.
4. `src/<name>.test.ts`: copy `src/items.test.ts`. `app.api(...)` is the typed
   client against the real server and a real Postgres.
5. `bun test && bun run typecheck`

One more endpoint on a resource is steps 2 and 4 only.

## Rules

- **SQL** only as ``sql<Row>`... ${value}` ``. A value is always a parameter,
  never a piece of SQL. Dates and JSON (`${value}::jsonb`, without
  `JSON.stringify`) go in as they are, a list as `= any(${ids}::uuid[])`. Cast a
  value that can be null. `bigint` and `numeric` come back as strings: write `count(*)::int`.
- **No session state:** the pooler changes connections between transactions. No
  `SET`, no `LISTEN`, no session lock.
- **Several writes** that belong together: `transaction(async ({ sql }) => ...)`,
  10 s in all, never with an outgoing request inside. Once a statement in it failed, all of it
  fails with that error, also if you catch it: use `on conflict do nothing`
  instead of catching a duplicate.
- **Input** is refused unless a schema allows it; give every string a `max`.
  **Output** holds only the fields of `output`, named like the columns.
- **Errors:** `found(row)` answers 404; `throw new HttpError(409, "sold_out")`
  for your own. A unique or foreign key violation is a 409 by itself. Anything
  else is a 500 without details, or a 503 while the database is away; the log
  has the cause under the `x-request-id`. Do not let code repeat a write after a
  503, above all not after `outcome_unknown`: it may have been saved.
- **Outgoing requests** with `http(url)` from the handler's input, never
  `fetch`. Add the host to `[network] outbound` in `app.toml` first.
- **Browser:** `createClient<Api>()` from `src/kit/client.ts`, with
  `import type { Api } from "./routes.ts"`.
