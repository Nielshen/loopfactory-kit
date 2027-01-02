# @loopfactory/lf

The command `lf`: prepares an app for the platform before any push, for a person
or for their coding agent.

**Why it is a package:** the form of a fault and the names of the rules are a
contract. An agent acts on a rule by its name, and the platform is to answer a
release in the same form.

```sh
bunx --no-install lf init [dir]             # reads the repository, writes app.toml once, says what the app still needs
bunx --no-install lf check [dir] [--json]   # every fault at once, and advice; exit 0 no faults, 1 faults, 2 wrong use
```

Each rule is explained in [`docs/app-rules.md`](../../docs/app-rules.md).

- **On your machine alone.** No network, no account. `login`, `status` and
  `preview` do not exist yet.
- **No secrets.** It follows no link and opens only files on a short list: source
  code, lists of packages, recipes. Never a `.env`; from `.env.example` it takes the
  names. It shows names, hosts and lines, never the text of a line.
- **`app.toml` is yours.** `init` never changes one that exists.
- **Guesses are marked.** What is certain is a fault, everything else a hint. In a
  file that `init` writes, a guessed host is a comment.

What the platform does not run yet is one list, `NOT_YET_RUN` in
[`@loopfactory/manifest`](../manifest/src/not-yet-run.ts). The migrations are
checked as by `lf-migrate check`.
