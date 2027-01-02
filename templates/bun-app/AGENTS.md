# Working on this app

Change `src/*.ts`, `migrations/` and `app.toml`. Leave `src/kit/` alone: it is
the kit's code. Add no package without asking.

**Every endpoint is public.** There is no sign-in: whoever knows the address can
read, change and delete. Say so to the user before real data goes in; the place
for it is `createApp` in `src/server.ts`, see the README.

**Keep it fast.** Read
[Fast apps](https://github.com/Nielshen/loopfactory-kit/blob/main/docs/fast-apps.md)
before you add a package, a list, a picture, a migration or work at the start: ten
short rules with measured figures.

## Before a push

The command is `lf` from
[loopfactory-kit](https://github.com/Nielshen/loopfactory-kit/tree/main/packages/lf).
It works on this machine alone and never opens a `.env`. It is not on npm (the `lf`
there is another program): from a clone of the kit, after `bun install`, `lf` below
is `bun packages/lf/src/cli.ts`, with this directory behind `init` or `check`.

1. `lf init`: writes `app.toml` if there is none, and says what the app still needs.
2. Change the code, then `lf check --json`, until `faults` is empty. Look at each
   entry of `hints`: it may be wrong. [What each rule
   means](https://github.com/Nielshen/loopfactory-kit/blob/main/docs/app-rules.md).
3. Show the person what changed and what `app.toml` asks for.
4. Push only when they say so.

## Add a resource

1. `migrations/0003_create_<name>.sql`: the next number, plain SQL. Never edit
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

## Add a job

What the app does by itself, on a schedule, goes into `src/jobs.ts`:

```ts
export const jobs: Jobs<Context> = {
  "pull-prices": {
    everyMinutes: 15, // or once a day: dailyHour: 2, between 02:00 and 03:00 UTC
    limitSeconds: 300,
    async run({ sql, http, signal }) {
      const answer = await http("https://api.example.com/prices", { signal });
      if (!answer.ok) throw new Error(`the prices answered ${answer.status}`);
      for (const { id, price } of (await answer.json()) as Price[]) {
        signal.throwIfAborted();
        await sql`insert into prices (id, price) values (${id}, ${price}) on conflict (id) do update set price = excluded.price`;
      }
    },
  },
};
```

- **A job must be safe to repeat.** It can run twice, or stop in the middle at a
  release and begin again. So write with `on conflict`, and never count on "the
  last run finished".
- **Stop when `signal` is aborted:** at the time limit, and when the app stops.
  Hand it to `http`, and call `signal.throwIfAborted()` before each step. A job
  that ignores it and hangs stands still until the app starts again. If another
  copy of the app runs meanwhile, as during a release, two run at once.
- **Work in pieces.** The job shares memory and processor with the requests: one
  that needs too much memory takes the whole app down. No loop without an `await`.
- **It never sleeps with the app:** an app with jobs must not ask for
  `scale_to_zero`, because nothing wakes it for a job.
- **Nobody gets a message when it fails.** Tell the user so. The log has one line
  for each run, and `jobStates(sql, jobs)` from `src/kit/jobs.ts` says for each
  job when it last began, succeeded and failed, and the last error. An endpoint
  for a page of the app, without the error, since every endpoint is public:

  ```ts
  "GET /api/jobs": endpoint(
    { output: s.array(s.object({ name: s.string(), running: s.boolean(), succeededAt: s.nullable(s.dateTime()), failedAt: s.nullable(s.dateTime()) })) },
    ({ sql }) => jobStates(sql, jobs),
  ),
  ```
- Test the function that does the work with `startTestApp()`; the tests start no
  jobs by themselves.

## Change a table: expand, then contract

The version before keeps running on the new schema, during a release and after a
rollback. So a file only adds, and what the old code still uses goes in a later
release. To rename `note` to `remark`:

1. Release 1, `0004_add_remark.sql`: `alter table items add column remark text;`.
   The code writes both columns and reads `coalesce(remark, note)`.
2. Release 2, `0005_fill_remark.sql`: `update items set remark = note where
   remark is distinct from note;`. The code uses `remark` only.
3. Release 3, `0006_drop_note.sql`, with the reason the check asks for:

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
