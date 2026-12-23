# The curated list

What a tenant app may build with. Nothing outside this list may be added
to an app: no other crate, no other npm package, no git or path dependency
on outside code. The coding agent writes everything else for the app, with
tests, and may take only ideas from outside packages.

- [`crates.toml`](crates.toml): the Rust crates, machine-readable.
- [`npm.toml`](npm.toml): the npm packages, machine-readable.
- This file: the same lists for people, with the reasons.

`scripts/curated.test.ts` fails when a name is in one place and not in the
other.

## Why the list is short

- Every outside package is code the platform builds, scans and answers
  for.
- In Rust, a `build.rs` script and a procedural macro run arbitrary code
  at build time, with the build's rights.
- Network, TLS, database, key-value and messaging come from the host
  through the kit's traits, so an app needs no client library for them.
  In a native server the kit's own host is part of the program: the
  crates it needs are listed for that one purpose.
- What is left is small enough for an agent to write per app, except the
  critical functions below, where a vetted library beats code written per
  app (cryptography above all).

## Rules

1. **Only listed packages, only listed features.** A crate's default
   features count as allowed unless its row says otherwise.
2. **Transitive dependencies come with a listed package** at the versions
   of the template's lockfile. They are not a licence to depend on them
   directly: a direct dependency must have its own row.
3. **Versions are pinned in the kit, not here.** The pins are the
   templates' `Cargo.toml`, `Cargo.lock`, `package.json` and `bun.lock`;
   a `version` in `crates.toml` repeats a pin that a decision fixed. On
   the platform, builds resolve only from the platform's own Cargo and npm
   registries, which hold only the listed versions.
4. **Pure Rust is the default.** A crate with C code needs the WASI SDK in
   the build image and says so in its row.
5. **A missing library is a request to the platform,** not a reason to
   add it. Until it is listed, write the part you need, with tests.
6. **A change to this list, or to an app's use of a listed cryptography,
   login or payment library, is reviewed by a person.**

## Rust crates

Checked for `wasm32-wasip2` with `cargo check`, partly run in Wasmtime.
Where a row offers two crates, an app picks one and stays with it. The
rows marked "native server" are not for `wasm32-wasip2`; they were checked
by building and running the console.

| Purpose | Crates or kit trait | Notes |
|---|---|---|
| WASI async runtime, HTTP server and client | `wstd` | instead of tokio's net and hyper |
| WIT bindings, async host interfaces | `wit-bindgen`, `futures` | `wit-bindgen` `=0.60.0` with `async-spawn`; `futures` 0.3.34 comes with that feature. See [the amendment](#amendment-2026-12-18-wit-bindgen-and-futures) |
| HTTP routing | `axum`, `tower-service`, `wstd-axum` | `axum` without default features, with `matched-path` only. The component keeps `wit-bindgen`'s P3 export and calls the `Router` through `tower-service`'s `Service` trait. `wstd-axum` is not usable with the P3 template at `wit-bindgen` 0.60: a handler under it cannot await a `wit-bindgen` async import. See [the amendment](#amendment-2026-12-18-tower-service) |
| Outgoing HTTP | `kit::http` on `wasi:http` | instead of `reqwest` |
| Database | `kit::db`, with `sea-query` and `postgres-types` | instead of `sqlx`, `tokio-postgres` |
| Key-value | `kit::kv` | on NATS key-value |
| Messaging and realtime | `kit::bus` | on NATS, and NATS over WebSocket in the browser; instead of `tokio-tungstenite` and of `async-nats` in app code |
| RPC | `connectrpc`, `prost` | instead of the `tonic` transport; the runtime is still open |
| Async helpers | `tokio` | only `rt`, `sync`, `time`, `macros`, `io-util`; a native server also `net`, `rt-multi-thread`, `signal` |
| HTTP server, native server only | `hyper`, `hyper-util`, `http-body-util` | in the one module that accepts connections (`use = "server"`). See [the amendment](#amendment-2026-12-22-a-native-server) |
| NATS client, native server only | `async-nats`, `nkeys` | in the one module that implements the kit traits (`use = "server"`); app code uses `kit::bus` and `kit::kv`. See [the amendment](#amendment-2026-12-22-a-native-server) |
| Tests of the NATS client, tests only | `tokio-rustls` | a dev-dependency only (`use = "dev"`), at the version `async-nats` brings |
| Serialisation | `serde`, `serde_json` | |
| Validation | `garde`, `validator` | `garde` first, with its `derive` feature only |
| TypeScript types, OpenAPI | `ts-rs`, `utoipa` | `ts-rs` in tests only, never compiled into what ships; its output is committed |
| Password hashing | `argon2`, `bcrypt` | `bcrypt` for old hashes only |
| JWT, JOSE | `jsonwebtoken` | with the RustCrypto backend |
| Cryptography | `ring`, or RustCrypto: `sha2`, `hmac`, `aes-gcm`, `ed25519-dalek`; `aws-lc-rs` | `aws-lc-rs` only with the WASI SDK |
| TLS, rarely needed | `rustls` | with `ring`; the host normally ends HTTPS |
| OIDC, OAuth, WebAuthn, TOTP | `openidconnect`, `oauth2`, `webauthn-rs`, `totp-rs` | their HTTP goes through `kit::http` |
| Errors | `thiserror`, `anyhow` | |
| Logging, tracing | `tracing`, `tracing-subscriber` | JSON output |
| Time | `time`, `chrono` | |
| IDs, randomness | `uuid`, `rand`, `getrandom` | `uuid` with `v4`, `v7` |
| Regular expressions | `regex` | |
| Property tests, tests only | `proptest` | `=1.12.0`, a dev-dependency only (`use = "dev"`), never in a component; without default features, `std` only. See [the amendment](#amendment-2026-12-18-proptest) |
| Snapshot tests, tests only | `insta` | `=1.49.0`, a dev-dependency only (`use = "dev"`), never in a component; without default features and with no feature. See [the amendment](#amendment-2026-12-18-insta) |
| Images | `image` | heavy work goes to the platform's `media` capability |
| Compression | `flate2`, `ruzstd`, `zstd`, `lz4_flex` | |
| Archives | `zip` | |
| Creating PDFs | `typst`, `typst-pdf`, `printpdf` | |
| Editing PDFs | `lopdf` | |
| Office files | `calamine`, `rust_xlsxwriter`, `docx-rs` | |
| Markdown, templates | `pulldown-cmark`, `comrak`, `askama`, `maud`, `minijinja` | |
| Rust server-side rendering, optional | `leptos`, `leptos_wasi` | SSR only; a pilot |
| Mail | `lettre` | as a message builder only; sending goes through the platform's `mail` capability |
| SQLite, temporary only | `rusqlite` | bundled, with the WASI SDK; never persistent storage |

The kit traits (`kit::http`, `kit::db`, `kit::kv`, `kit::bus`) are not
crates from a registry: they are the kit's own code, today in
`templates/wasm-app/src/kit/`.

### Not used

These are refused, because the host or a kit trait does their job, or
because they need what a component does not have (sockets, threads, a file
system, processes):

- `reqwest`: use `kit::http`.
- `sqlx`, `tokio-postgres`: use `kit::db`.
- `tokio-tungstenite`, `redis`: use `kit::bus` and `kit::kv`. The same
  goes for `async-nats` everywhere but in a native server's NATS module.
- the `tonic` transport: use `connectrpc`.
- `axum` with default features, and its features `http1`, `http2`,
  `ws` and `tokio`: they pull in `hyper` and `tokio`'s network.
- `tokio`'s features `fs` and `process`, and in a component also `net`,
  `signal` and `rt-multi-thread`.

### Amendment 2026-12-18: wit-bindgen and futures

The `wasmcloud:nats` interfaces of wasmCloud 2 are async, and `wstd` does
not cover them, so a component needs the async bindings of `wit-bindgen`
itself. Added:

- `wit-bindgen` `=0.60.0` with the feature `async-spawn`: the component's
  WIT bindings and its async tasks.
- `futures` 0.3.34: pulled in by `async-spawn`.

Their transitive crates come with them, at the versions of
[`templates/wasm-app/Cargo.lock`](../templates/wasm-app/Cargo.lock). Some
run in the component (`bitflags`, the `futures-*` crates,
`pin-project-lite`, `slab`); most run only at build time inside the
`generate!` macro (`wit-bindgen-rust-macro`, `wit-bindgen-rust`,
`wit-bindgen-core`, `wit-component`, `wit-parser`, `wasm-encoder`,
`wasm-metadata`, `wasmparser`, `syn`, `quote`, `proc-macro2` and their
helpers). A procedural macro is exactly the build-time risk this list
exists for, so `wit-bindgen` moves only together with the host version,
in a kit pull request.

`wstd` stays on the list for `wasi:http`.

### Amendment 2026-12-18: tower-service

The console's spike (K2) tried both ways to run an `axum` router in the
component. Under `wstd-axum`, a handler that awaits a `wit-bindgen` 0.60
async import traps: `wstd` drives its own WASI 0.2 event loop, and the
import's future needs the task of `wit-bindgen`'s P3 export. So the
component keeps that export, converts the WASI request into `axum::http`
types itself, and calls the `Router` as a `tower_service::Service`.
Added:

- `tower-service` `=0.3.3`: the `Service` trait. `axum` depends on it
  already, so nothing new is compiled.

`wstd` and `wstd-axum` stay listed, for a later move to `wasm32-wasip3`
together with the host; the server side does not use them until then.

### Amendment 2026-12-18: proptest

The console's sign-in takes a `return_to` from the browser and turns it
into a redirect, and the security plan asks for it to be fuzzed: a
hand-written list of bad cases misses the one a URL parser reads
differently. Added:

- `proptest` `=1.12.0`, without default features, with `std` only: no
  `fork` (a child process per case) and no `timeout` (a thread per
  case). A dev-dependency of a template's tests, never a dependency of a
  component, so nothing of it reaches the platform's build of an app.

Its transitive crates come with it, at the versions of
[`templates/portal/Cargo.lock`](../templates/portal/Cargo.lock): `rand`,
`rand_core`, `rand_xorshift`, `chacha20`, `getrandom`, `regex-syntax`,
`num-traits`, `bitflags`, `unarray` and their helpers. None is a
procedural macro; four have a `build.rs` (`getrandom`, `libc`,
`num-traits`, `cpufeatures`), which runs in the test build only.

### Amendment 2026-12-18: insta

The harness's shape `rust-wasm` names `insta` and `proptest` as the
dev-dependencies of an app's tests, and the template gates (K10) adopt
the shape. A snapshot test compares an answer, a header set or generated
text with a file committed beside the test (`tests/snapshots/`), so a
change shows in the pull request's diff. Added:

- `insta` `=1.49.0`, without default features and with no feature: no
  terminal colours and no `cargo-insta`. (It came with `json`, which no
  test used; the K10 review dropped it.) Under `CI=true` a changed
  snapshot fails and nothing is written; a change is accepted with
  `INSTA_UPDATE=always` and reviewed in the diff. A dev-dependency of a
  template's tests, never a dependency of a component.

Its transitive crates come with it, at the versions of
[`templates/portal/Cargo.lock`](../templates/portal/Cargo.lock):
`similar`, `once_cell`, `tempfile` and through it `fastrand`, `rustix`,
`errno` and `linux-raw-sys`. None is a procedural macro; `rustix` has a
`build.rs`, which runs in the test build only.

### Amendment 2026-12-22: a native server

The console moved from a wasmCloud component to a native Rust server in a
container. What the wasmCloud host did (accept HTTP, talk to NATS, end
TLS to it) is now part of the program, in two modules behind the kit's
traits. Added with the owner's approval (rule 6), with `use = "server"`:

- `hyper` `=1.13.1`, `hyper-util` `=0.1.22`, `http-body-util` `=0.1.5`: the
  HTTP/1.1 server. Not `axum::serve`: it sets no time limit for a head and
  does not say when a stop is done.
- `async-nats` `=0.53.0`, without default features: core, JetStream and
  key-value, TLS through `rustls` with `ring`. No websockets, no object
  store.
- `nkeys` `=0.4.5`, already in the tree of `async-nats`: the server signs in
  with the creds file as it is at each connection, so a rotated one needs
  no restart. `async-nats` reads the file once.
- `tokio`'s features `net`, `rt-multi-thread` and `signal`.

And for its tests, as a dev-dependency: `tokio-rustls` `=0.26.6`, already in
the tree of `async-nats`.

Their transitive crates come with them, at the versions of
[`templates/portal/Cargo.lock`](../templates/portal/Cargo.lock). The
weightiest is `ring`, already listed: it compiles C and assembly, so the
build needs a C compiler. The build scripts that may run, and the
duplicates that come with `async-nats`, are named in
[`templates/portal/deny.toml`](../templates/portal/deny.toml).

A component template keeps the narrower list.

## npm packages

The list is the direct dependencies of the kit's templates, at their
pins; `scripts/curated.test.ts` fails on a template dependency that is
not listed. The kit's own workspace packages (`@loopfactory/*`) are
always allowed.

Shipped to the browser:

| Package | Purpose |
|---|---|
| `react`, `react-dom` | the UI library |
| `radix-ui` | accessible primitives under the shadcn/ui components |
| `class-variance-authority`, `clsx`, `tailwind-merge` | class names for the shadcn/ui components |
| `@uppy/core`, `@uppy/aws-s3` | resumable uploads to an S3-compatible store |

Runs in a Bun server:

| Package | Purpose |
|---|---|
| `postgres` | the Postgres client; see [the amendment](#amendment-2026-12-22-postgres) |

Build and test only:

| Package | Purpose |
|---|---|
| `vite`, `@vitejs/plugin-react` | the build |
| `tailwindcss`, `@tailwindcss/vite` | styles |
| `typescript`, `@types/react`, `@types/react-dom`, `@types/bun` | types |
| `@testing-library/react`, `@testing-library/dom`, `@testing-library/user-event` | component tests |
| `@happy-dom/global-registrator` | a DOM for the tests |
| `axe-core` | accessibility checks in the tests |
| `@playwright/test` | the browser journeys against the running app; see [the amendment](#amendment-2026-12-18-playwright) |
| `@axe-core/playwright` | accessibility checks in the browser journeys |
| `@electric-sql/pglite` | Postgres in the process, for tests and development without Docker; see [the amendment](#amendment-2026-12-22-pglite) |

shadcn/ui is not a package: its components are copied into the app
(`components/ui/`) and belong to it. There is no schema or validation
library, no data-fetching library, no router and no state library on the
list: an app writes its fetch client, its guards and its routing itself.

### Amendment 2026-12-18: Playwright

A component's frontend is checked in a browser before it ships: every
journey fails on an accessibility finding, a content security policy
violation, a console error or a request to another origin. Unit tests in
a simulated DOM cannot see the policy the component sends, nor colour
contrast in each theme. An app writing its own browser driver is no
option, so the owner approved two `dev` packages (question Q6 of the
console plan):

- `@playwright/test` `1.66.0`: the test runner and the browser driver.
  It brings `playwright` and `playwright-core` at the same version.
- `@axe-core/playwright` `4.14.1`: runs `axe-core`, already listed, in
  the page under test.

Neither ships to the browser, and neither downloads a browser on
install. A browser is never fetched at test time in CI: the workflow
installs one Chromium headless shell build, pinned by version and
sha256, and Playwright moves only together with that pin. A template's
`bun run verify` runs the journeys; see `templates/wasm-app/README.md`
and, for the console's journeys named after its acceptance criteria,
`templates/portal/README.md`. Both templates pin the same two versions,
and share the guard and the harness (`e2e/guard.ts`, `e2e/harness.ts`).

### Amendment 2026-12-22: PGlite

An app with a database needs a real Postgres in its tests: SQL checked
against a stand-in is not checked. PGlite is Postgres compiled to
WebAssembly, runs in the test's process and needs neither Docker nor a
server. `packages/files` tests with it already. Added for `templates/bun-app`:

- `@electric-sql/pglite` `0.6.3`: a `dev` package, no dependencies of its own.
  `.dockerignore` keeps the two files that import it out of the image, and
  `scripts/templates.test.ts` checks that the server does not reach it.

### Amendment 2026-12-22: postgres

`templates/bun-app` first used Bun's own client, `Bun.SQL`. Measured with Bun
1.4.2, it reports a transaction as saved after a statement in it failed, sends
no cancel request, does not close a connection whose server is silent, and with
`idleTimeout` or `maxLifetime` cuts a query that is still running. The template
can work around each, with about 50 more lines of code. The package needs none
of these workarounds:

- `postgres` `4.3.0`: a `runtime` package, no dependencies of its own, no
  install script, plain JavaScript, licence Unlicense. Only `src/kit/db.ts`
  imports it.

The 4.x line is young: 4.0.0 is of 2026-10-29, 4.3.0 of 2026-12-08, from the
one maintainer who also keeps 3.x, without npm provenance. So 3.4.11 (also of
2026-12-08) went through the same tests, and against Postgres 18. It gets the
failed transaction, the cancel request and long queries right, but:

- it has no `query_timeout`, `queue_timeout` or `cancel_timeout`: once a
  connection's server fell silent, queries got no answer at all, where 4.3.0
  worked again 3 s later;
- when the server ends a connection, as it does with a transaction over its
  limit, it threw a `TypeError` outside of any promise, which no `catch` in the
  app can take.

Hence 4.3.0, pinned exactly; an update goes through the tests of `db.ts` again,
with `TEST_POSTGRES_URL` set.

It is the first npm package in this server, so the image now installs packages,
from the `bun.lock` that comes with the template.
