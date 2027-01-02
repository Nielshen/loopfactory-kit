# What `lf check` says, rule by rule

`lf` prepares an app for the platform before any push. It works on your machine
alone: it sends nothing, and it never opens a `.env` file.

From a clone of this repository, after `bun install`:

```sh
bun packages/lf/src/cli.ts init [dir]             # writes app.toml once, and says what the app still needs
bun packages/lf/src/cli.ts check [dir] [--json]   # exit 0 no faults, 1 faults, 2 wrong use or unreadable
```

It is not on npm: the package called `lf` there is somebody else's, so never `bunx lf`.
Where this kit is installed, `bunx --no-install lf` does the same.

```json
{
  "ok": false,
  "faults": [
    {
      "rule": "manifest/incompatible",
      "app": "shop",
      "file": "app.toml",
      "line": 4,
      "message": "capabilities.blobstore: no storage yet",
      "fix": "remove capabilities.blobstore"
    }
  ],
  "hints": []
}
```

- **A fault** is certain: a push would fail on it. All are given at once.
- **A hint** is not: it is what the files show, or do not show. Look at each one,
  and leave it when it is wrong. It never changes the exit code.
- **`rule`** is stable: what it means does not change, so a program may act on it.
- **`file`** and **`line`** are there where they are known, **`fix`** only where it is
  certain.
- **`app`** is the directory's name. The platform names an app at the root of a
  repository after the repository.

Recipes and code to copy are in [app-examples.md](./app-examples.md).

No faults does not promise that the app runs. What only the running app or its
image shows is not seen here:

- Only `/tmp` can be written, 64 MiB, and it is empty after each start.
- 256 MiB of memory and half a processor.
- An answer that takes very long is cut off, a long stream too.
- A database has three connections for each app, each lent for one transaction: no
  `LISTEN`, no `SET` for a session.
- An image with a secret, a critical known hole or a
  [forbidden licence](./app-examples.md#what-holds-for-every-image) is refused.

## Faults

| Rule | It means | What to do |
|---|---|---|
| `app/name` | The app's directory in `apps/` has a name the platform does not take | Small letters, digits and `-`, a letter first, at most 32; not `lf` or `source` |
| `app/recipe` | No `Containerfile` and no `Dockerfile` in the app's directory | Add one. Its server listens on `0.0.0.0:8080` |
| `app/link` | `app.toml`, the recipe, a migration or an entry of `apps/` is a symbolic link | A file or folder of its own instead. Look first where it leads: what lies outside the repository may not be meant for it |
| `render/static` | `kind = "static"`: the platform does not release static sites yet | Until then `kind = "service"`, and a small web server in a container that serves the built files |
| `manifest/missing` | No `app.toml` | `lf init`, or write the one line `schema = 1` |
| `manifest/incompatible` | Two fields that do not go together, or something the platform does not run yet | As the message says |
| `manifest/toml` | The file is no valid TOML | Correct the line |
| `manifest/too-large` | The file is too large | Shorten it |
| `manifest/schema-version` | `schema` is not a version that exists | `schema = 1` |
| `manifest/required` | A field is missing | Add it |
| `manifest/type` | A value of the wrong kind, such as a text for a number | Correct it |
| `manifest/unknown-field` | A field that does not exist, often a slip of the pen | Correct or remove it |
| `manifest/duplicate` | The same entry twice | Remove one |
| `manifest/name` | A name with characters that are not allowed | As the message says |
| `manifest/host` | No valid host name | The name alone, without `https://` and without a path |
| `manifest/wildcard` | `*` where it is not allowed | Name the host |
| `manifest/port` | No valid port | A number from 1 to 65535 |
| `manifest/domain` | The host is too wide or not one an app can have | Name a host of your own |
| `manifest/subject` | No valid subject of a message | As the message says |
| `manifest/runtime` | A runtime that does not exist | As the message says |
| `manifest/platform-capability` | A capability of the platform that does not exist | As the message says |
| `manifest/kind` | A `kind` that does not exist | Leave it out for an app with a server |
| `manifest/path` | `static.dir` is no folder below the app's | A relative path without `..` |
| `manifest/range` | A number, or a number of entries, outside what is allowed | As the message says |
| `manifest/login-users` | `login.users` is not one of the values | As the message says |
| `manifest/login-address` | The sign-in has no address it could return to | As the message says |
| `manifest/secret-reason` | A secret without a reason | Two words or more: what it is for, never its value |
| `manifest/password-file` | A `password_file` that does not exist | `2`, once the code does what it says |
| `migrations/file-name` | A file in `migrations/` that is not called `0001_name.sql`, or a gap in the numbers; or `migrations` is no folder | Rename it, or move it out |
| `migrations/security-definer` | A function with the rights of its maker | Leave that out |
| `migrations/concurrently` | `CONCURRENTLY`: all files run in one transaction | The plain statement |
| `migrations/transaction-control` | `BEGIN`, `COMMIT` and the like | Leave them out |
| `migrations/role-or-path` | `SET ROLE` or `search_path` | Write the schema in front of the name |
| `migrations/vacuum` | `VACUUM` | Leave it out |
| `migrations/extension` | `CREATE EXTENSION` | Do without it, or ask the platform |
| `migrations/outside-schema` | Something outside the app's own schema | Leave it out, or ask the platform |
| `migrations/psql` | A command of `psql`, as `pg_dump` writes them | Plain SQL only |
| `migrations/unreadable` | A text or a comment that is never closed | Close it |
| `migrations/too-deep` | `DO` blocks in each other | One is enough |
| `migrations/too-long` | The file is too long to check | Split it |
| `migrations/drop` | Something is dropped that the version before may still use | Release code without it first, then drop it with the line `-- contract: <reason>` |
| `migrations/rename` | The same for a new name | Add the new one beside the old one first |
| `migrations/type-change` | The same for a new type | Add a column with the new type first |
| `migrations/not-null` | `NOT NULL` without a default | Give a default, or set it in a later release |

## Hints

| Rule | It means | What to do if it is right |
|---|---|---|
| `manifest/bun-exception` | `runtime = "bun"` is an exception the platform has to know of | Leave it out, or ask |
| `manifest/not-everywhere` | Something not every environment runs yet | Ask before you rely on it |
| `manifest/todo` | A reason still says `TODO` | Say what the secret is for, or delete the line |
| `app/address` | `app.toml` names no address | `[network] public`, with a host the platform approved |
| `app/build` | Something in the recipe the platform's build does not give or use | No build arguments, no build secrets; a `Containerfile` goes before a `Dockerfile` |
| `app/build-env` | Values such as `VITE_…` that the build writes into the page | Write them into the code. Everybody can read them, so never a secret |
| `app/connections` | A pool of more than three connections | `max: 3`; all copies of the app share them |
| `app/disk` | A database on the disk | Postgres; only `/tmp` can be written, and it is empty after each start |
| `app/env` | The code reads names the platform does not set | A secret through `[secrets]`, anything else as a default in the code or `ENV` in the recipe |
| `app/env-file` | A `.env` that git does not ignore | Put it into `.gitignore`; replace every secret in it that was ever pushed |
| `app/git` | Submodules or LFS | Put the files themselves into the repository |
| `app/health` | No `/healthz` | `GET /healthz` answers 200 and does not ask the database |
| `app/host` | The server listens on `127.0.0.1` | `0.0.0.0` |
| `app/next` | Settings Next.js needs here | Those the message names |
| `app/outbound` | Hosts in the code that `app.toml` does not name | Those the server itself calls into `[network] outbound`; each has to be approved. What only the browser calls needs nothing |
| `app/packages` | Packages from a path, a workspace or over SSH | Publish them, or copy them into the app's directory |
| `app/partly-read` | The repository is larger than what this command reads | Look at the rest yourself |
| `app/password-file` | The code does not read the password's file, reads one line of it, or gives `pg` a URL beside the password | [Code to copy](./app-examples.md#database-sign-in) |
| `app/port` | Nothing says 8080 | Listen on `0.0.0.0:8080` |
| `app/postgres` | The code uses Postgres, and `app.toml` does not ask for it | `[capabilities] postgres = true` |
| `app/services` | Redis, a queue or another database | Postgres, or a service elsewhere through `outbound` |
| `app/supabase` | The app uses Supabase | It may stay there; use its new key for the page |
| `app/tables` | The code makes tables, or another tool does | `migrations/0001_<name>.sql`; the platform runs them before the new version starts |
| `app/user` | The image runs as root | `USER 1000:1000` at the end of the recipe |
