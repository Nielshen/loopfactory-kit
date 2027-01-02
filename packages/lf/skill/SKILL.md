---
name: lf
description: Use when an app is to go onto the Loopfactory platform, when its app.toml is missing, wrong or to be changed, or before any push of such an app. Runs lf init and lf check, changes the code until nothing is refused, and pushes only at the person's word.
---

# Put an app on the platform

`lf` is in [loopfactory-kit](https://github.com/Nielshen/loopfactory-kit/tree/main/packages/lf).
It works on this machine alone, sends nothing and never opens a `.env` file. From a
clone of the kit, after one `bun install` there, it is
`bun packages/lf/src/cli.ts <command> <dir>`.

1. **`lf init`** in the app's repository. It writes `app.toml` if there is none, and
   says what the app still needs. Read the file: a commented line is a guess, a
   `TODO` is a reason you have to write.
2. **Change the code.** The server listens on `0.0.0.0:8080`, `GET /healthz` answers
   200 without asking the database, it runs as user 1000 and writes to `/tmp` only.
   With Postgres, read the file `DATABASE_PASSWORD_FILE` names for each new
   connection, both lines, and make tables in `migrations/0001_<name>.sql`, never in
   the code. Recipes and sign-in code to copy:
   [app-examples](https://github.com/Nielshen/loopfactory-kit/blob/main/docs/app-examples.md).
3. **`lf check --json`**, and again after each change, until `faults` is empty.
   - A fault is certain. Act on its `rule`:
     [what each means](https://github.com/Nielshen/loopfactory-kit/blob/main/docs/app-rules.md).
   - A hint is not. Look at the place; when it is wrong, leave it and say so.
   - Never silence one by writing what is not true, such as `password_file = 2` while
     the code does not read the file, or `-- contract:` while old code still uses the
     column.
4. **Run the app** and its tests, as built and not only in development. No faults does
   not mean that it works, and the limits no file shows are in
   [app-rules](https://github.com/Nielshen/loopfactory-kit/blob/main/docs/app-rules.md):
   256 MiB of memory, three database connections, no session in the database.
5. **Show the person** what you changed, what `app.toml` asks for and why, which hints
   are left, and what only they can do: type a secret's value, have a host approved.
   Say who can open the app, and whether data that exists has to move: `lf` moves none.
6. **Push only when they say so,** and to the address of the repository they were given
   for it. Without their word or that address, stop here.

## Secrets

- Never read, print or commit a `.env` or the value of a key, and never ask the person
  to paste one into the chat.
- `app.toml` has a secret's name and what it is for, never its value.
- A `.env` that was ever pushed: say so at once. Its secrets have to be replaced.

`lf login`, `lf status` and `lf preview` do not exist yet.
