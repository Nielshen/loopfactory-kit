# Code to copy: the recipe, the database sign-in, the address

For an app that was not made from this kit's `bun-app` template; the template has all
of this. Each part ran on the platform in this or a simpler form, unless it says so; the change
to the second line of the password file ran on a made-up server only.

## What holds for every image

- **The platform builds it,** from the app's directory, for `linux/amd64`. The build
  reaches public registries of images and packages, and is given no arguments, no
  values and no secrets.
- **A `.dockerignore` beside the recipe,** with `.env*`, `.git` and `node_modules`.
  `COPY . .` takes what it does not name, and Next copies a `.env` it finds into
  `.next/standalone`. The platform builds from git, where no `.env` should be; an image
  you build on your own machine would hold it.
- **Any public base image.** A small one has fewer known holes: a critical one that has
  a fix refuses the release. Write a version, and best its digest too (`@sha256:…`).
- **Licences.** An image with a package under the AGPL or another licence that our
  scanner puts in its class `forbidden` is refused. GPL and LGPL are not.
- **It runs as user 1000** on a read-only disk, with 256 MiB of memory, and is asked
  for `GET /healthz` on port 8080.
- **`Host` and `Origin` arrive as the browser sent them,** so a check may compare the
  two, as Next.js does for form actions.

## The address

```toml
[network]
public = ["shop.example.com"]   # the name alone; the platform has to approve it first
```

## Recipes

### Next.js

With `output: "standalone"` and `images: { unoptimized: true }` in `next.config.ts`.

```dockerfile
FROM node:24-trixie-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# An app without public/ gets an empty one, or the COPY below fails.
RUN npm run build && mkdir -p public

FROM node:24-trixie-slim
# The app needs no package manager; what is not there has no findings.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /opt/yarn*
WORKDIR /app
COPY --from=build --chown=0:0 /app/.next/standalone ./
# The standalone server comes without these two.
COPY --from=build --chown=0:0 /app/.next/static ./.next/static
COPY --from=build --chown=0:0 /app/public ./public
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=8080 HOME=/tmp TMPDIR=/tmp NODE_OPTIONS=--max-old-space-size=160
USER 1000:1000
# HOSTNAME here and not in ENV: in the cluster it is set to the container's name, and Next listens there.
CMD ["/bin/sh", "-c", "HOSTNAME=0.0.0.0 exec node server.js"]
```

A page that asks the database needs `export const dynamic = "force-dynamic"`: the build
has no database.

### Python

```dockerfile
FROM python:3.14-slim-trixie
WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir --no-compile --only-binary=:all: -r requirements.txt && pip uninstall -y pip
COPY --chown=0:0 . .
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HOME=/tmp TMPDIR=/tmp
USER 1000:1000
# One worker: 256 MiB for the whole container.
CMD ["python", "-m", "uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8080", "--workers", "1"]
```

### Built files alone

What Vite and the like build. `kind = "static"` is refused today, so leave `kind` out and
serve the files. With a `package-lock.json` alone, run `bun install` once and commit the
`bun.lock` it writes.

```dockerfile
FROM oven/bun:1.4.2-slim AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
# With .env: Vite writes its VITE_ values into the page, and a build here gets no other values.
COPY . .
RUN bun --bun run build

FROM oven/bun:1.4.2-distroless
WORKDIR /app
COPY --chown=0:0 serve.ts ./
COPY --from=build --chown=0:0 /app/dist ./dist
ENV NODE_ENV=production HOME=/tmp TMPDIR=/tmp
USER 1000:1000
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/bun"]
CMD ["serve.ts"]
```

```ts
// serve.ts: serves the built page.
import { join, normalize } from "node:path";

const ROOT = join(import.meta.dir, "dist");
const YEAR = "public, max-age=31536000, immutable";

/** The file below ROOT, or nothing. */
async function fileAt(pathname: string) {
  try {
    const path = normalize(join(ROOT, decodeURIComponent(pathname)));
    if (!path.startsWith(`${ROOT}/`)) return undefined;
    const file = Bun.file(path);
    return (await file.exists()) ? file : undefined;
  } catch {
    return undefined; // Not a name a file can have, such as `/%` or `/%00`.
  }
}

Bun.serve({
  hostname: "0.0.0.0",
  port: 8080,
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === "/healthz") return new Response("ok");
    if (request.method !== "GET" && request.method !== "HEAD")
      return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } });
    const found = pathname === "/" ? undefined : await fileAt(pathname);
    const headers = { "x-content-type-options": "nosniff", "referrer-policy": "strict-origin-when-cross-origin" };
    if (found !== undefined)
      return new Response(found, {
        headers: { ...headers, "cache-control": pathname.startsWith("/assets/") ? YEAR : "no-cache" },
      });
    // A missing asset is an error; any other path belongs to the page's own router.
    if (pathname.startsWith("/assets/")) return new Response("not found", { status: 404, headers });
    return new Response(Bun.file(join(ROOT, "index.html")), { headers: { ...headers, "cache-control": "no-cache" } });
  },
});
```

## Database sign-in

`DATABASE_URL` has no password. It is in the file `DATABASE_PASSWORD_FILE` names: line 1
the current one, line 2, when there, the next. The file changes while the app runs.

- **Read the file for each new connection.** A password read once at the start works
  until the next change. Connections that are open stay.
- **Line 1 first, line 2 after a refusal.** The refusal is `28P01`, or from the pooler
  `08P01` with a text about authentication. `08P01` alone is not enough: the pooler
  sends it for other errors too, and a statement may have run by then.
- **Three connections for the whole app,** all its copies together: what comes on top
  waits for a free one, and after a while fails. No prepared statements that live
  longer than a transaction. The server's certificate is checked; its CA is found by
  itself (`NODE_EXTRA_CA_CERTS`, `PGSSLROOTCERT`).
- **`password_file = 2`** under `[postgres]` in `app.toml` says that the app does all
  this. Write it only when it does.

On your own machine give the app such a file too, with one line.

### Node and Bun: the password

**Never `connectionString` and a `password` function together:** `pg` takes the password
from the URL, here an empty one, and never calls the function.

```ts
// database-login.ts
import { readFile } from "node:fs/promises";

let seen = "";
let turn = 0;
let turned = 0;

/** The password for one new connection. A file that changed starts with line 1. */
export async function password(): Promise<string> {
  const path = process.env.DATABASE_PASSWORD_FILE;
  if (!path) throw new Error("DATABASE_PASSWORD_FILE is not set");
  const text = (await content(path)).trimEnd();
  const lines = text.split(/\r?\n/);
  if (lines.length > 2 || lines.some((line) => line === "" || line !== line.trim()))
    throw new Error("DATABASE_PASSWORD_FILE must hold one or two passwords, one in each line");
  if (text !== seen) [seen, turn, turned] = [text, 0, 0];
  return lines[turn % lines.length]!;
}

/** For about a second after a change the app may see the file's old link, which leads nowhere. */
async function content(path: string): Promise<string> {
  for (let left = 20; ; left -= 1) {
    try {
      return await readFile(path, "utf8");
    } catch (error) {
      if (left === 0 || (error as { code?: unknown }).code !== "ENOENT") throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

/**
 * Runs it again with the other line when the sign-in was refused: then nothing of it has
 * run. More than once, because it may get a connection that began with the old line.
 */
export async function signedIn<T>(run: () => PromiseLike<T>): Promise<T> {
  for (let left = 10; ; left -= 1) {
    try {
      return await run();
    } catch (error) {
      if (left === 0 || !refused(error)) throw error;
      // Of several refused at about the same time only the first changes the line.
      if (Date.now() - turned > 200) [turn, turned] = [turn + 1, Date.now()];
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}

function refused(error: unknown): boolean {
  const { code, message } = error as { code?: unknown; message?: unknown };
  return code === "28P01" || (code === "08P01" && /^(password|SASL) authentication failed/.test(String(message)));
}

/** Field by field: beside a URL the clients do not ask the function for the password. */
export function server() {
  const url = new URL(process.env.DATABASE_URL ?? "");
  return {
    host: url.hostname,
    port: Number(url.port || 5432),
    user: decodeURIComponent(url.username),
    database: decodeURIComponent(url.pathname.slice(1)),
    password,
    ssl: { rejectUnauthorized: true },
  };
}
```

### `pg`

```ts
// db.ts
import { Pool } from "pg";
import { server, signedIn } from "./database-login.ts";

class PlatformPool extends Pool {
  // `query` comes through here too, with a callback.
  override connect(done?: any): any {
    const client = signedIn(() => super.connect());
    if (done === undefined) return client;
    client.then((one) => done(undefined, one, one.release), done);
  }
}

let made: Pool | undefined;

/** Made on first use: `next build` imports this file and has no database. */
export function pool(): Pool {
  if (made !== undefined) return made;
  made = new PlatformPool({ ...server(), max: 3, connectionTimeoutMillis: 5_000, idleTimeoutMillis: 30_000 });
  // Without a listener a connection that breaks while idle ends the process.
  made.on("error", (error) => console.error("idle connection:", error.message));
  return made;
}
```

Give a query no `name`: that makes it a prepared statement.

### `postgres`

```ts
// db.ts
import postgres from "postgres";
import { server } from "./database-login.ts";

let made: postgres.Sql | undefined;

/** Made on first use: a build has no database. */
export function sql(): postgres.Sql {
  made ??= postgres({
    ...server(),
    max: 3,
    prepare: false,
    fetch_types: false,
    connect_timeout: 5,
    idle_timeout: 30,
    // Seconds after so many failed sign-ins. Its own pause grows to 20 s, also after a renewal.
    backoff: (failures) => Math.min(failures / 20, 5),
  });
  return made;
}
```

This client has no place to try again by itself, so each query and each transaction goes
through `signedIn`:

```ts
const rows = await signedIn(() => sql()`select * from notes where id = ${id}`);
await signedIn(() => sql().begin(async (tx) => { await tx`insert into notes (title) values (${title})`; }));
```

### Prisma

With `DATABASE_URL` alone it does not work. What can work is the adapter
`@prisma/adapter-pg` with the pool for `pg` above (read in its source, version 6.19.0;
not run). `prisma migrate deploy` and `prisma db push` do not work here: write the tables
into `migrations/`.

```ts
// prisma.ts
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { pool } from "./db.ts"; // the one for `pg` above

let made: PrismaClient | undefined;
export const prisma = () => (made ??= new PrismaClient({ adapter: new PrismaPg(pool()) }));
```

### `psycopg` 3

Needs the packages `psycopg[binary]` and `psycopg_pool`.

```python
# db.py
import os
import time
from pathlib import Path

import psycopg
from psycopg_pool import ConnectionPool


def content(path: str) -> str:
    # For about a second after a change the app may see the file's old link, which leads nowhere.
    for _ in range(20):
        try:
            return Path(path).read_text()
        except FileNotFoundError:
            time.sleep(0.1)
    return Path(path).read_text()


class PlatformConnection(psycopg.Connection):
    @classmethod
    def connect(cls, conninfo: str = "", **kwargs):
        lines = content(os.environ["DATABASE_PASSWORD_FILE"]).split()
        if not lines:
            raise psycopg.OperationalError("the password file is empty")
        for password in lines[:-1]:
            try:
                return super().connect(conninfo, password=password, **kwargs)
            except psycopg.OperationalError:
                pass  # Perhaps refused: the next line may be the one that counts now.
        return super().connect(conninfo, password=lines[-1], **kwargs)


pool = ConnectionPool(
    os.environ["DATABASE_URL"],
    connection_class=PlatformConnection,
    # No prepared statements: the pooler gives each transaction another server connection.
    kwargs={"prepare_threshold": None, "connect_timeout": 5},
    min_size=1,
    max_size=3,
    timeout=10,
    open=False,
)
```

Open it when the app starts (`pool.open()`, with FastAPI in `lifespan`) and not on import,
and do not wait for it there: `/healthz` must answer without the database.

### SQLAlchemy

With the class `PlatformConnection` from above, and without the `pool` there. Not run.
`metadata.create_all()` and Alembic do not work here: write the tables into `migrations/`.

```python
# engine.py
import os

from sqlalchemy import create_engine

from db import PlatformConnection

engine = create_engine(
    "postgresql+psycopg://",
    creator=lambda: PlatformConnection.connect(
        os.environ["DATABASE_URL"], prepare_threshold=None, connect_timeout=5
    ),
    pool_size=3,
    max_overflow=0,
    pool_timeout=10,
    pool_pre_ping=True,
)
```
