# wasm-app: a tenant app as a wasmCloud 2 component

A Rust component (`wasm32-wasip2`, WASI P3 where wasmCloud 2.14 has it)
that serves its embedded React frontend and a small JSON API over
`wasi:http`. It reads config through `wasi:config`, and does one NATS
request/reply and key-value get, put and create through `wasmcloud:nats`.

The app code never imports vendor WIT. It is written against small
traits in `src/kit/`; `src/host.rs` implements them on wasmCloud and is
the only module that sees the bindings. Another host needs only another
`host.rs`.

| Path | What |
|---|---|
| `src/app.rs` | the routes, on plain types |
| `src/kit/` | `Config`, `Bus`, `Kv`, `Stream`, `Host`, plain HTTP types, in-memory fakes |
| `src/host.rs` | wasmCloud: `wasi:http/handler@0.3.2`, `wasi:config/store@0.2.0-rc.1`, `wasmcloud:nats/{core,kv}@0.1.4` (wasm32 only) |
| `build.rs` | embeds `web/dist`; standard library only |
| `web/` | the frontend: Vite, React, Tailwind, shadcn/ui on `@loopfactory/tokens` |
| `wit/` | the world, and its dependencies vendored unchanged |
| `app.toml` | what the app asks the platform for |
| `.wash/config.yaml` | the build, and the local grants for `wash dev` |
| `tests/app.rs` | the app against the fakes |
| `test/smoke.sh` | the component under `wash dev` against a local NATS |
| `test/platform.ts` | the platform's part for a local run: the bucket, and the app `greeter` |
| `e2e/` | the browser journeys (Playwright, axe), at two widths and in two themes |
| `scripts/verify.ts` | `bun run verify`: the component under `wash dev`, the smoke test and the journeys |

## Routes

| Route | Uses |
|---|---|
| `GET /api/hello` | config key `greeting` |
| `GET`, `PUT /api/notes/{id}` | the key-value bucket `notes` |
| `POST /api/notes/{id}` | the same bucket, with `create`: `201` for a new note, `409` if it exists |
| `POST /api/greet` | a request to the app `greeter` on `greeter.greet`, 2 s timeout |
| anything else | the frontend; `index.html` for a path without a file extension |

Errors are JSON, `{"error": {"code", "message"}}`, without host details;
the details go to the log (stderr). Bodies above 64 KiB are refused
with 413. Hashed files under `/assets/` are cached for a year, everything
else is revalidated; HTML carries a content security policy.

## The kit traits

`Config`, `Bus`, `Kv`, `Stream` and `Host` in `src/kit/` have one shape:

```rust
pub trait Kv: Send + Sync + 'static {
    fn get(&self, key: &str) -> impl Future<Output = Result<Option<Vec<u8>>, KitError>> + Send;
    // …
}
```

- **Why `Send`:** `axum` runs a handler only if its future is `Send`, and
  a handler holds the host across its awaits. A component is
  single-threaded; the bound only lets the futures through. `wit-bindgen`
  0.60's import futures are `Send`, so `src/host.rs` awaits them directly:
  no `unsafe`, no extra runtime. A test (`the_handler_future_is_send`) and
  a compile-time check in `src/host.rs` keep it so.
- **Implementations** may write `async fn`; the compiler checks that the
  future is `Send`. Hold no `MutexGuard`, `Rc` or `RefCell` borrow across
  an await.
- **Fakes** (`kit::fake`) keep their state behind `Mutex`, shared through
  `Arc` between handles, and recover a poisoned lock instead of
  unwrapping it. They record their calls (`FakeBus::calls`,
  `FakeHost::kv_calls`) and fail on demand (`FakeBus::fail`,
  `FakeHost::fail_next_kv`). Native tests drive them with `block_on`,
  since every fake answers at once.
- **Bus headers:** `request_with_headers` sends `(name, value)` pairs as
  NATS headers, such as a request id; `request` is the same without any.
  Callers of `request` are unchanged. An implementation writes only
  `request_with_headers`: an older one renames its `fn request` and adds
  the `headers` parameter, which a host passes on. The host, and the fake
  like it, refuses a name that is not printable ASCII or holds `:`, and a
  value with CR or LF, as `Denied`; the fake records the headers of every
  call.
- **Key-value with a revision:** `get_revision` returns the value and its
  revision; `create` writes only a new key and `update` only at the
  expected revision, else `KitError::RevisionMismatch` with the current
  one. State two requests may change at once is written that way, never
  read, changed and `put`.
- **Streams:** `Stream::publish` appends with a message id, and within
  the stream's duplicate window a second publish with that id stores
  nothing and answers the first one's sequence, marked `duplicate`;
  `get` reads one message by sequence. There is no scan: what a request
  reads again belongs in a bucket. This template's world imports no
  JetStream, so its host denies every stream call (`NoStream`);
  `templates/portal` implements it on `wasmcloud:nats/jetstream`. The
  fake (`FakeHost::with_stream`) records its calls
  (`FakeHost::stream_calls`) and fails on demand
  (`FakeHost::fail_next_stream`).

If a later `wit-bindgen` makes its import futures non-`Send`, `host.rs`
runs each host call with `wit_bindgen::spawn_local` and hands back the
receiving end of a `futures::channel::oneshot`, which is `Send`; the
traits stay as they are.

`templates/portal/src/kit/` holds a copy of `mod.rs`, `stream.rs` and
`fake.rs`; change both together (`scripts/templates.test.ts` fails if they differ).

## The gates

CI runs the Cargo gates of the harness's shape `rust-wasm` here as in
`templates/portal` (its README lists them): rustfmt, Clippy on both
targets with `-D warnings`, nextest and the doc tests, rustdoc,
cargo-machete and cargo-deny. `Cargo.toml` `[workspace.lints]`,
`clippy.toml`, `rustfmt.toml`, `deny.toml` and `.config/nextest.toml`
are the shape's, `deny.toml`'s marked lists filled for this crate's tree.
`deny.toml`'s `bans.deny` names the component crate (`wasm-app`) as the
one parent the HTTP frame and the WASI crates may have: a copy renamed by
hand renames it there too, with `Cargo.toml` and `.wash/config.yaml`
(the harness's `new-app` does all three).
A lint is loosened only with `#[expect(lint, reason = "…")]`: here on the
bindings module (`unsafe_code`, `mem_forget`), the one log function in
`src/app.rs` (`print_stderr`, `disallowed_macros`), `build.rs`, which
speaks to cargo on stdout and reads its environment (`disallowed_macros`,
`disallowed_methods`), the kit fakes and `NoStream` in `src/host.rs`
(`unused_async_trait_impl`).

## Build and test

Pinned: Rust 1.100.1 (`rust-toolchain.toml`, with the `wasm32-wasip2`
target), `wit-bindgen` 0.60.0, `serde` 1.0.230, `serde_json` 1.0.157,
`Cargo.lock` committed; wash 2.14.0 and nats-server 2.15.4 in CI;
`@playwright/test` 1.66.0 and `@axe-core/playwright` 4.14.1
(`package.json`), driving Chrome Headless Shell 160.0.8195.19, which CI
installs by version and sha256.

```sh
cargo test                                   # the app against the fakes, native
cargo nextest run                            # the same, as CI runs them
bun run --cwd web build                      # the frontend into web/dist
cargo build --release --target wasm32-wasip2 # target/wasm32-wasip2/release/wasm_app.wasm
wash build                                   # both steps, as .wash/config.yaml says
test/smoke.sh                                # needs wash, nats-server, bun, cargo
bun run verify                               # the same, then the browser journeys
```

`wash dev` serves the app on port 8000 against `nats-server -js` on
127.0.0.1:4222; the smoke test creates the `notes` bucket and answers
`greeter.greet`, as the platform and the other app would. For the
frontend with hot reload, run `bun run --cwd web dev` beside `wash dev`:
Vite sends `/api` to port 8000.

## Browser journeys

`bun run verify` builds the component, starts it under `wash dev` with a
local NATS, plays the platform's part (`test/platform.ts`), and runs
`test/smoke.ts` and then Playwright on `e2e/`. Each journey runs at
390 px and 1280 px, in the light and the dark theme, in Chromium. It
writes `artifacts/verify/`: `summary.json` (each step and each journey
with its result, its time and what the guard found), Playwright's JSON
report, the logs, and a trace and a screenshot for each failure.

A journey fails, besides on its own assertions, when the guard in
`e2e/guard.ts` finds any of these, on every page of the browser context:

- an axe violation of WCAG 2.2 A or AA, at each `guard.axe()` step;
- a content security policy violation;
- a console error or an uncaught exception;
- a request or WebSocket to another origin than the app's and the
  `allowedOrigins` a journey reaches on purpose (it is also stopped).

`e2e/guard.ts` and `e2e/harness.ts` (the two widths and themes, and the
reading of Playwright's report into the summary) are the same files in
every template of the kit; `scripts/templates.test.ts` in the kit holds
them equal. A finding a journey expects is named with `guard.allow()` and
lands in the summary as `excused`, with its reason.

`e2e/planted/` proves the guard: it plants an inline script, an unlabeled
button and an image from another origin (once under the CSP, once with
the CSP widened to allow it) into the served page, each of which must
turn the first journey red. Add a journey as a file in
`e2e/journeys/` that uses `test` from `e2e/fixtures.ts`.

Playwright needs a Chromium headless shell. Locally, install it once with
`bunx playwright install --only-shell chromium`; or set `CHROMIUM_PATH`
to one, as CI does. Playwright never downloads a browser by itself.

## On the platform

The platform builds the component, pushes it to its registry and renders
the workload from `app.toml`: the NATS binding with the app's own
credentials, the grants (`subject-allow`, `bucket-allow`) and the bucket.
The component never sees a server address or a credential, and reaches
only what its grants allow. Config reaches it through `wasi:config`; a
change needs a restart.

## Adding to it

- **Another capability:** add a trait to `src/kit/`, a fake beside it,
  the import to `wit/world.wit`, its WIT under `wit/deps/`, and the
  implementation to `src/host.rs`. Name it in `app.toml`.
- **Crates:** only those on the [curated list](../../curated/README.md). `wit-bindgen`
  (and `futures`, which its `async-spawn` feature pulls in) is needed for
  any component.
- **Tests:** use the fakes in `kit::fake` and `block_on`; the routes need
  no runtime.
- **Another trait:** in the same shape, `Send + Sync + 'static` with
  methods returning `impl Future<Output = …> + Send`, and a fake on
  `Arc<Mutex<…>>`.

## Licences of the vendored WIT

`wit/deps/` holds WIT files copied unchanged: `wasi-*-0.3.2` from WASI
(Apache-2.0 WITH LLVM-exception), `wasi-config-0.2.0-rc.1` and
`wasmcloud-nats-0.1.4` as shipped with wasmCloud 2.14.0 (Apache-2.0).
