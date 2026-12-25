# Working on this app

Change `src/*.ts`, `migrations/` and `app.toml`. Leave `src/kit/` alone: it is
the kit's code. Add no package without asking.

**Every endpoint is public.** There is no sign-in: whoever knows the address can
read, change and delete. Say so to the user before real data goes in; the place
for it is `createApp` in `src/server.ts`, see the README.

## Add a resource

1. `migrations/0002_create_<name>.sql`: the next number, plain SQL. Never edit
   a file that has run; write the next one. `bun run migrate check` names what
   may not stand in one, such as `COMMIT` or `CREATE EXTENSION`, and what to do
   instead.
2. `src/<name>.ts`: copy `src/items.ts`. Each entry is one endpoint:
   `"PATCH /api/items/:id": endpoint({ params, query, body, output, status }, handler)`.
3. `src/routes.ts`: import it and spread it into `routes`.
4. `src/<name>.test.ts`: copy `src/items.test.ts`. `app.api(...)` is the typed
   client against the real server and a real Postgres.
5. `bun run check`

One more endpoint on a resource is steps 2 and 4 only.

## Change a table: expand, then contract

The version before keeps running on the new schema, during a release and after a
rollback. So a file only adds, and what the old code still uses goes in a later
release. To rename `note` to `remark`:

1. Release 1, `0003_add_remark.sql`: `alter table items add column remark text;`.
   The code writes both columns and reads `coalesce(remark, note)`.
2. Release 2, `0004_fill_remark.sql`: `update items set remark = note where
   remark is distinct from note;`. The code uses `remark` only.
3. Release 3, `0005_drop_note.sql`, with the reason the check asks for:

   ```sql
   -- contract: no code uses note since release 2
   alter table items drop column note;
   ```

The check wants that line for `DROP`, `RENAME`, a new type and `NOT NULL` without
a default. Write it only when it is true: the check catches mistakes, not intent,
and does not see SQL made at run time (`EXECUTE` in a `DO` block).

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
- **Secrets:** never in the code, in `app.toml` or in a log. Name one in
  `[secrets]` in `app.toml` with what it is for, and call `await secret("<name>")`
  (`src/kit/secret.ts`) where it is used; keep it in no variable outside the function.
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

## Add a page

1. `src/web/index.html` is the example: a page with its script and its style in
   files of their own. The content security policy refuses both in the HTML, and
   everything from another host.
2. For another page add `src/web/<name>.html` and its path to the script `build`
   in `package.json`. Its address is `/<name>.html`.
3. Put text from users or the server into a page with `textContent`, never with
   `innerHTML`.
4. If the browser's console says that the policy refused something the page needs,
   add that one source to `csp` in `loadWeb` (`src/server.ts`), never `*` or
   `'unsafe-inline'` for scripts.
5. Keep endpoints below `/api`. **Every page is public,** as every endpoint is. A
   page behind a sign-in never goes into `src/web/`: its script and images would be
   public in `/assets/`. It gets a folder and a build of its own, see "Pages behind a
   sign-in" in the README.
