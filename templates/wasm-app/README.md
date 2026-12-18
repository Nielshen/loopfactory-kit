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
| `src/kit/` | `Config`, `Bus`, `Kv`, `Host`, plain HTTP types, in-memory fakes |
| `src/host.rs` | wasmCloud: `wasi:http/handler@0.3.2`, `wasi:config/store@0.2.0-rc.1`, `wasmcloud:nats/{core,kv}@0.1.4` (wasm32 only) |
| `build.rs` | embeds `web/dist`; standard library only |
| `web/` | the frontend: Vite, React, Tailwind, shadcn/ui on `@loopfactory/tokens` |
| `wit/` | the world, and its dependencies vendored unchanged |
| `app.toml` | what the app asks the platform for |
| `.wash/config.yaml` | the build, and the local grants for `wash dev` |
| `tests/app.rs` | the app against the fakes |
| `test/smoke.sh` | the component under `wash dev` against a local NATS |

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

`Config`, `Bus`, `Kv` and `Host` in `src/kit/mod.rs` have one shape:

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

If a later `wit-bindgen` makes its import futures non-`Send`, `host.rs`
runs each host call with `wit_bindgen::spawn_local` and hands back the
receiving end of a `futures::channel::oneshot`, which is `Send`; the
traits stay as they are.

`templates/portal/src/kit/` holds a copy of `mod.rs` and `fake.rs`;
change both together (`scripts/templates.test.ts` fails if they differ).

## Build and test

Pinned: Rust 1.100.1 (`rust-toolchain.toml`, with the `wasm32-wasip2`
target), `wit-bindgen` 0.60.0, `serde` 1.0.230, `serde_json` 1.0.157,
`Cargo.lock` committed; wash 2.14.0 and nats-server 2.15.4 in CI.

```sh
cargo test                                   # the app against the fakes, native
bun run --cwd web build                      # the frontend into web/dist
cargo build --release --target wasm32-wasip2 # target/wasm32-wasip2/release/wasm_app.wasm
wash build                                   # both steps, as .wash/config.yaml says
test/smoke.sh                                # needs wash, nats-server, bun, cargo
```

`wash dev` serves the app on port 8000 against `nats-server -js` on
127.0.0.1:4222; the smoke test creates the `notes` bucket and answers
`greeter.greet`, as the platform and the other app would. For the
frontend with hot reload, run `bun run --cwd web dev` beside `wash dev`:
Vite sends `/api` to port 8000.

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
