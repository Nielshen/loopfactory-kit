# Fast apps

Ten rules for an app that builds, starts and answers fast, for people and
coding agents alike. The template [`bun-app`](../templates/bun-app/README.md)
keeps nearly all of them; keep them when you change it.

**How the figures were measured** (2026-12-29): every rule but the second was
broken alone, in a copy of `bun-app` unless it says otherwise, and compared with
the form that keeps it. Both ran on one laptop with the tests' database (PGlite)
beside them, in Chrome or with plain requests. Times are medians of 3 to 15 runs.
**A laptop is not a server,** and nothing here crossed a real network: read the
difference between two figures, not the figures.

## 1. Few packages, each pinned

Take a package only for what Bun and the browser cannot do, and pin its exact version.

- **Why:** each one is downloaded at a build, read at every start, kept in memory
  and yours to update. One that is not pinned changes without you.
- **Example:** `import { S3Client } from "bun"` signs an upload link without a
  package. Write `"postgres": "4.3.0"`, never `"^4.3.0"`, and commit `bun.lock`.
- **Measured:** with two AWS packages for S3 the first good answer came 81 ms after
  the start and the app held 54 MB; with the S3 client in Bun, 42 ms and 40 MB.
  The two bring 25 more: 1.6 s and 19.5 MB to install into an empty cache, against
  0.16 s and 0.4 MB for `postgres`, the only one `bun-app` runs with. What pinning
  saves: not measured.

## 2. No build recipe of your own without need

Keep the template's `Containerfile` and its script `build`; change them only for
something the app cannot do without, such as native code.

- **Why:** the recipe installs the packages before it copies the code, so a change
  of code does not install them again. Its base images are pinned, and the last one
  has no shell. A recipe of your own must keep all that, and you maintain it.
- **Example:** a new page goes into `src/web/` and into the script `build`. It needs
  no new stage and no `apt-get`.
- **Measured:** not measured.

## 3. Static parts apart, compressed and kept by the browser

Scripts, styles and pictures are files of their own, named after their content,
compressed at the build and kept by the browser.

- **Why:** they are the same for everybody. A name that changes with the content
  lets the browser keep a file without asking, and text shrinks to about a third.
- **Example:** what `src/web/` uses comes out as `/assets/main-96ry3rq5.js`, and
  `immutable: ["/assets/"]` in `src/server.ts` does the rest. **`bun-app`'s build
  does not compress yet:** its server sends `main.js.br` or `main.js.gz` where one
  lies beside `main.js`, as the build of
  [`landing-page`](../templates/landing-page/scripts/build.ts) makes them. A site
  that needs no server at all is a [`static-site`](../templates/static-site/).
- **Measured,** with the demo pages of the `portal` template: uncompressed and with
  `no-store`, a first visit loads 568 kB and a second one 568 kB; compressed and
  kept, 149 kB and 1.3 kB.

## 4. A start without work done ahead

Start the server, and do work when somebody asks for it.

- **Why:** each release, each restart and each waking up waits for the start.
- **Example:** no ``const all = await sql`select * from items` `` before the server
  listens. Ask for the one row in the endpoint that needs it.
- **Measured:** with 50,000 rows read into memory first, the first good answer came
  153 ms after the start and the app held 94 MB; without, 44 ms and 39 MB.

## 5. Small files and pictures

Send a picture at twice the size it is shown at, no larger, and as WebP or AVIF.

- **Why:** one picture is often larger than all the rest of a page, and a phone
  waits for every byte.
- **Example:** `await new Bun.Image("photo.jpg").resize(800).webp({ quality: 80 }).write("src/web/photo.webp")`,
  and `width` and `height` in the page, so that nothing jumps.
- **Measured,** a picture shown at 400 x 400: as a JPEG of 4000 x 4000 it is 2.2 MB,
  and the largest part of the page was seen after 60 ms; as a WebP of 800 x 800 it
  is 18 kB, and 28 ms.

## 6. Few database connections

Use the one pool in `src/kit/db.ts` with its five connections; open none yourself.

- **Why:** a new connection costs a sign-in, on a server TLS too, and the database
  has a limited number for all copies of the app. During a release two can run.
- **Example:** `sql` and `transaction` from the handler's input, never `connect(...)`
  in an endpoint. No outgoing request inside a transaction: it holds its connection
  while it waits.
- **Measured,** 400 lists, 20 at a time and without TLS: with a connection for each
  query 264 ms, 400 new connections, up to 21 open at once; with the pool 210 ms,
  none new, 5 open. What a connection costs the database in memory: not measured.

## 7. One query for a list, not one for each entry

Read a list, and what belongs to its entries, with a single query.

- **Why:** each query travels to the database and back. Twenty entries make twenty
  trips, and a longer list makes more.
- **Example:** no `await sql` inside a `for`. Use a `join`, or
  ``sql`select * from notes where item_id = any(${ids}::uuid[])` ``.
- **Measured,** a list of 20: one query for each entry is 21 queries and 12 ms; one
  for the list is 1 query and 1.4 ms.

## 8. No long work in the browser while the page loads

Send the browser what it shows first, and let it ask for the rest.

- **Why:** while a script works, the page takes no click and shows nothing new, and
  a phone works slower than your computer.
- **Example:** `GET /api/items` gives 20 items and `next`; a button asks for
  `after: next`. Sort, filter and count in the query, not in the page.
- **Measured,** 20,000 items in the table: with all of them built in the page, it was
  kept from answering for 157 ms (counted from 50 ms on), showed its largest part
  after 304 ms and loaded 6.4 MB; with the first 20, 0 ms, 28 ms and 11.5 kB.

## 9. Able to sleep: nothing only in memory

Whatever must be there tomorrow goes into the database, never only into a variable.

- **Why:** an app that wakes up, restarts or is released begins with empty memory.
  Two copies do not see each other's either.
- **Example:** no `const drafts = new Map()` for what a user wrote: make a table. An
  app with jobs in `src/jobs.ts` cannot sleep, because nothing wakes it for them.
- **Measured,** 20 entries, then a restart: from a variable 0 are left, from a table
  20. The time to wake up: not measured.

## 10. Small migrations that can be undone

Add a column first and use it later; remove only what no running release uses.

- **Why:** the release before still runs while the new one starts, and again after a
  rollback, both on the changed table. An `alter table` that writes every row anew
  also keeps everybody out of the table until it ends.
- **Example:** to rename `note`, begin with `alter table items add column remark text;`.
  The steps after it are in [`AGENTS.md`](../templates/bun-app/AGENTS.md) of
  `bun-app`, and `bun run migrate check` refuses a `RENAME` or `DROP` without a reason.
- **Measured,** 20 lists and 20 inserts by the release before: with the column renamed
  all 40 fail, with one added none. On 200,000 rows, adding a column with a new value
  in each row took 455 ms, adding an empty one 0.1 ms.
