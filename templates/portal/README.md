# Portal template: the Loopfactory console

The console a customer gets, as a wasmCloud 2 component: a Rust
`wasi:http` handler at the root that serves the console UI, embedded from
`web/`. The UI is a Vite + React + TypeScript (strict) app built from the
console prototypes (rounds 7 to 9, "chat is the centre") in the colour
direction Loop-Teal. Tailwind CSS and shadcn/ui sit on
`@loopfactory/tokens`, so every colour comes from the shared token names.
**Copy it, then own it:** change anything, nothing here is a dependency.

The component is built like `templates/wasm-app`: same toolchain, same
pinned crates, same lints, the same kit copy. Its layout is ADR 0014's: an
`axum` router behind the `wit-bindgen` P3 export, a request frame around it,
and the crates `domain` and `api`. It serves the UI, which reads only
`/api/v1`, the API's read routes on the platform capabilities (see "The
read routes" below), sign-in and sign-out (`/auth/…`), and the CSRF
middleware every `/api` route runs behind. The clients of the platform
capabilities it calls are in `src/platform/`.

| Path | What |
|---|---|
| `src/host.rs` | wasmCloud (wasm32 only), the only module with WIT bindings: the `wasi:http/handler@0.3.2` export, the conversion to and from `axum::http`, `Ambient` on WASI clocks and randomness, the kit's `Bus` on `wasmcloud:nats/core`, its `Kv` on `wasmcloud:nats/kv` and its `Stream` on `wasmcloud:nats/jetstream` |
| `src/http/` | the request frame (`mod.rs`), the router (`router.rs`), the routes (`routes/`), the CSRF middleware (`csrf.rs`), the cookies (`session.rs`), static files, security headers, the error envelope, the request id |
| `src/settings.rs` | the typed settings, parsed at the top of every request |
| `src/log.rs` | the one log function: a JSON line per request |
| `src/ambient.rs` | clocks, secure randomness and the log sink, as a trait, with a test host |
| `src/platform/` | the clients of the platform capabilities `identity`, `delivery` and `insight` on `kit::Bus`: the protocol's wire types, nested timeouts, one error mapping (see below) |
| `src/chat/` | the interim chat store on `kit::Stream` and `kit::Kv`: messages in the stream `chat`, pages of the newest 200, read cursors, the send count and the pulse record in the bucket `chat-state`, every write by compare-and-set; no stream call on a polled path (see its module doc); and the Offen store (`offen.rs`): each user's actions under `offen.<org>.<user>`, the organisation's mentions under `mentions.<org>`, and the Offen revision in the pulse record (`pulse.rs`, everything the pulse reads), and the owner's export (`export.rs`) |
| `src/kit/` | the kit traits (`Config`, `Bus`, `Kv`, `Stream`, `Host`, `Send` shape) and their fakes, a copy of `templates/wasm-app/src/kit/` (see its README); the portal does not use its `kit::http` |
| `src/assets.rs`, `build.rs` | `web/dist` embedded at build time, each file once: a compressed text file as its gzip only, never a source map; `build.rs` uses the standard library only |
| `web/scripts/compress.ts` | after `vite build`: `<file>.gz` beside each text file it shrinks, with Bun's zlib |
| `web/scripts/bundle-check.ts` | after `vite build`: fails when `dist/` holds the fixture responder or a fixture |
| `scripts/size.ts`, `scripts/size.json` | the size budgets, each size printed with its change against the committed baseline; fails over a hard limit |
| `crates/api/` | the wire types of `/api/v1`: the error envelope, the types of every route of the console plan and the logout answer, `garde` on the inputs; `ts-rs` writes the TypeScript, natively only |
| `web/src/api/gen/` | the TypeScript of `crates/api`, generated and committed; never edited. After changing a type: `API_GEN=write cargo test -p portal-api --test generate`. The test fails while the committed files differ |
| `web/src/api/` | the one fetch client (`client.ts`, the only file that calls `fetch`), the decoders of every answer (`guards.ts`, tested against the fixtures; a new enum value is additive in v1, see `web/src/api/README.md`), the route map (`routes.ts`, held to `routes.snapshot.json` until K22 generates it), the error codes (`errors.ts`) |
| `web/src/common/` | pure helpers that import nothing local: retry timing |
| `web/src/text/` | the text catalogue: `t(key, ...params)` over `de.ts` (the first page) and `de-lazy.ts` (the lazy chunks), one sentence per error code; `test/no-literals.test.ts` fails on a literal in JSX |
| `web/src/lib/{time,format}.ts` | dates, relative times and numbers through `Intl` with `de-DE` |
| `fixtures/api/v1/default/` | golden JSON of every `/api/v1` body in scenario `default`; `crates/api/tests/fixtures.rs` round-trips each through its type |
| `fixtures/api/v1/demo/` | the demo organisation the UI runs on in `dev:ui`, `build:demo` and the tests (see "Data") |
| `crates/domain/` | the pure rules: page limits, and the chat's window, positions, cursors, send rate and key tokens (`chat.rs`, with property tests in `tests/chat.rs`) |
| `wit/` | the world, and its dependencies vendored unchanged |
| `app.toml` | what the portal asks the platform for: the capabilities `identity`, `delivery` and `insight`, the bucket `chat-state` and the stream `chat` |
| `.wash/config.yaml` | the build, for `wash build` and `wash dev` |
| `tests/` | natively: static files, the frame's headers, the log, the host seam, the platform clients against the protocol's scenarios, the chat store (`chat_store.rs`), the chat routes (`chat_routes.rs`), the pulse (`pulse.rs`) |
| `tests/snapshots/` | the `insta` snapshots of `tests/`, committed |
| `Cargo.toml` `[workspace.lints]`, `clippy.toml`, `rustfmt.toml`, `deny.toml`, `.config/nextest.toml` | the gates' configuration, the harness's shape `rust-wasm` (see "The gates" below) |
| `test/copied.sh` | the Rust tests in a copy of the template outside the kit, with the protocol package where `bun install` puts it |
| `e2e/` | the browser journeys, one per acceptance criterion and extra journey (see "The browser journeys"), their ARIA snapshots and the planted faults |
| `test/smoke.sh`, `test/smoke.ts` | the component under `wash dev` against a local nats-server and the fake capabilities (sign-in, session, projects, a chat message sent and polled, injected faults), the size budgets, no fake in the build (`test/no-fake.ts`), and its real WIT against `test/component.wit.snapshot`; logs in `artifacts/smoke/` |
| `package.json`, `scripts/dev.ts`, `scripts/verify.ts`, `scripts/platform.ts` | `bun run dev`, `dev:ui` and `verify` (see "Run"); `platform.ts` plays the platform's part of a local run: the chat's stream and bucket, and the fake capabilities |
| `web/` | the console UI; the `src/` and `test/` paths from "What is built" on are under `web/` |

## Run

```sh
bun install                    # in the kit's root (the template and web/ are workspaces there)
cd templates/portal
bun run dev                    # the whole stack: NATS, the fake capabilities, wash dev, Vite on :5173
bun run dev:ui                 # the UI alone on the demo scenario, http://localhost:5173
bun run verify                 # every level, timed, into artifacts/verify/summary.json
bun run --cwd web test         # component and a11y tests (happy-dom, axe-core)
cargo test --workspace         # the frame, the files, the crates; native
cargo nextest run              # the same tests as CI runs them (see "The gates")
wash build                     # web/dist, then target/wasm32-wasip2/release/portal.wasm
bun scripts/size.ts            # the size budgets; --update writes scripts/size.json
test/smoke.sh                  # the component under wash dev; needs wash, nats-server, openssl, bun, cargo
```

`dev:ui` answers `/api/v1` in the page from `fixtures/api/v1/demo`; open
`http://localhost:5173/?scenario=default` for another scenario. No Rust,
no NATS.

`bun run dev` starts `nats-server -js` on 4222, the chat's stream and
bucket, the fake capabilities with their login page on
`https://127.0.0.1:8001`, `wash dev` on 8000 and Vite on 5173, which sends
`/api` and `/auth` to the component. Open `http://localhost:5173`; the
console sends you to the fake login page (a self-signed certificate:
trust it once). Pick a scenario, an account and, if you like, faults
there; or put `?scenario=busy` and `?fault=insight:timeout` on its
address. Each sign-in is one session in one world: two tabs can show two
scenarios. `--scenario <name>` sets the one preselected, `--clock fixture`
keeps the fixtures' times instead of moving them to today. A change under
`src/`, `crates/` or `Cargo.toml` restarts `wash dev`, which rebuilds the
component in seconds; sessions survive it. Ctrl-C stops only what the
script started.

`bun run verify` runs levels 1 to 4 (`cargo nextest run`), 5 (`bun run
--cwd web test`) and 6 (`test/smoke.sh --journeys`: the smoke test, then
the browser journeys on the same stack) and writes each level's result
and wall time to `artifacts/verify/summary.json`; `--levels 5,6` picks.

### The browser journeys

`e2e/` holds one Playwright spec per acceptance criterion of the console
plan that a browser can check (AC-1, AC-3, AC-7, AC-11, AC-12; the test
titles start with the id) and one per extra journey of its section 6.3:
keyboard-only triage without a pointer event, the return from the login
to a deep link, a second tab with a colleague's message, a new build
while a tab is open, 200 % zoom and reduced motion. Each runs at 390 px
and 1280 px, in the light and the dark theme, in Chromium, against the
component under `wash dev` with the fake capabilities
(`e2e/platform.setup.ts` starts them; every page's clock starts at the
fixtures' time). The summary names each criterion with pass or fail,
and as proven only when none of its journeys needed an axe finding or a
CSP report excused: AC-3, AC-7, AC-11 and AC-12 pass but are not proven
while `KNOWN` lets the Label-in-Name findings through.

A journey fails on its own assertions and on the guard (`e2e/guard.ts`,
the same file as in `templates/wasm-app`): an axe violation of WCAG 2.2 A
or AA, a CSP report, a console error, or a request to another origin than
the console's and the login page's. `e2e/aria/` holds the ARIA snapshot
of each screen at each width; a change to a screen's accessibility tree
shows as a diff there (`bun x --bun playwright test -c
e2e/playwright.config.ts --update-snapshots` writes it). `e2e/planted/`
proves the guard: an inline script in `index.html` turns AC-3 red, the
send button without its label turns AC-11 red.

The journeys run one at a time: they share one organisation's Offen and
chat in the one NATS. Each starts with no Offen action and no send
counted (`e2e/fixtures.ts` purges those keys of `chat-state`). Findings
in screens another task owns are let through by name in `KNOWN` in
`e2e/fixtures.ts`, and show in the summary as `excused`; a known defect
is a `test.fail` that turns red once it is fixed.

Against a stack that already runs: `APP_URL=http://127.0.0.1:8000 bun x
--bun playwright test -c e2e/playwright.config.ts` (needs nats-server on
4222 and `wash dev`; `LOGIN_ORIGIN` reuses a running fake). Chromium: as
in `templates/wasm-app/README.md`.

### The fake capabilities

`@loopfactory/console-protocol/fake` is a NATS responder on
`lf.cap.<cap>.v1.>` that answers `identity`, `delivery` and `insight` from
the protocol's scenario catalogue, with a login page in place of Zitadel.
It sets nothing the real kernel would not: requests are checked by the
protocol's guards, a session op without a handle it issued, or past the
session's 12 h or idle 60 min, is `unauthenticated`, errors carry the call's request id, `ifRev` answers
`notModified`. The faults of `?fault=<capability or op>:<kind>`:

| Kind | The call |
|---|---|
| `timeout` | gets no reply: the component answers `504 timeout` after 2.5 s |
| `none` | gets "no responders": `503 unavailable` |
| `malformed` | gets the `malformed` scenario's broken reply: `502` |
| `slow` | is answered after 2 s |

The fake never ships: only `scripts/` and `test/` import it, nothing in
`src/`, `crates/` or `web/src/` names it or reads `fault` or `scenario`
(`scripts/templates.test.ts` in the kit), and `test/no-fake.ts` proves the
built component and `web/dist` hold none of it.

### wash dev and the host group

What a run under `wash dev` 2.14 does differently from the platform's host
group, observed with the smoke test and `bun run dev` (2026-12-18):

| | `wash dev` | host group |
|---|---|---|
| Capability subjects | arrive as the app publishes them, `lf.cap.<cap>.v1.<op>`: no account import | rewritten by the account's import to `lf.cap.<cap>.v1.<ns>.<app>.<op>`; the fake parses both |
| Grant | the `wasmcloud-nats` plugin's `subject-allow`, `stream-allow`, `bucket-allow` in `.wash/config.yaml` | the tenant account's permissions and imports, set by the platform |
| Connection | `nats://127.0.0.1:4222`, no credentials | the host's connection with the tenant account's credentials |
| Stream and bucket | made by `scripts/platform.ts` before the first call | made by the platform from `app.toml` |
| Headers of a call | only the component's: `Lf-Request-Id`, `Lf-Session`, `Lf-User-Initiated` (the smoke test prints them) | the same, plus what the server adds on an import (`Nats-Request-Info` across accounts, from the spike; not seen here) |
| No responders | a reply with status `503` from a responder is reported as no responders, as the server's own is | the server's own |
| Rebuild | once, when it starts: a changed source does not rebuild (90 s watched, non-interactive); `bun run dev` restarts it | a new image, deployed |
| HTTP | plain HTTP on `0.0.0.0:8000`, reachable from the network the machine is on | behind the Gateway: TLS, HSTS, rate limits |
| Outbound | `workload.allowedHosts` admits every host unless set | the platform's policy; the portal imports no outbound HTTP anyway |
| Config | no `wasi:config` (the world imports none) | the same until the world imports it |
| Logs | the component's JSON lines and the host's own on one stream; a body refused over the cap is also an `ERROR` line of the host (`HttpRequestBodySize`) | collected per workload |

The first `wasmcloud:nats` request under axum that got an answer is the
smoke test's `GET /api/v1/session`; KV and JetStream ran for the first
time under `wash dev` with its chat send and poll.

## The component

| Route | What |
|---|---|
| `GET /api/v1/session`, `/glance`, `/projects`, `/projects/{id}`, `/projects/{id}/monitoring?env&range`, `/projects/{id}/deployments?env&after&limit` | the read routes, see below; behind the CSRF rules below |
| any other `/api`, `/api/*` | a JSON 404 or 405, `no-store` |
| `GET /auth/login?return_to=<path>` | starts a sign-in through `identity`: `303` to the login provider, sets `__Host-lf_login` |
| `GET /auth/callback?code&state` | completes it: sets `__Host-lf_session`, deletes `__Host-lf_login`, `303` to `return_to` |
| `POST /auth/logout` | ends the session: `{"endSessionUrl"?}`, deletes the cookie, `Clear-Site-Data: "cache", "storage"` |
| `GET`, `HEAD` of a file in `web/dist` | the file |
| `GET`, `HEAD` of a path without a file extension | `index.html`; the UI routes itself |
| anything else | a JSON 404, or 405 for a method other than `GET` and `HEAD` |

**The request frame** (`src/http/mod.rs`) runs around the router for every
request:

1. It makes its own request id, a UUID v7, and draws a fresh style
   nonce, both from the host's secure randomness. If the host gives fewer
   random bytes than asked for, the request fails closed: 500, the nil
   UUID as its id, no nonce, and `cause` `random` in the log; never an id
   or a nonce with predictable bytes. An inbound `X-Request-Id` is never
   adopted, since a client can set it; when it is a UUID, the log line
   carries it as `inboundRequestId` to join it with the Gateway's log.
   Adopting it is safe only behind a Gateway that overwrites the header on
   every edge request (Envoy: `preserve_external_request_id: false`), and
   would need a setting saying so.
2. It refuses a body above 64 KiB (413) and a path with `..`, an encoded
   `/` or `\`, a bad escape or a control character (400), before routing.
   axum gets the raw path; nothing is decoded twice.
3. It parses the settings; a malformed key answers 500 and the log names
   the key, never the value.
4. It calls the `Router` as a `tower_service::Service`.
5. It writes every error as `{"error": {"code", "message", "fields",
   "requestId"}}`, with the closed code list of `crates/api`.
6. It sets the security headers, `Lf-Request-Id`, `Lf-Build` (from
   `LF_BUILD` at build time, `dev` without it), and `no-store` on errors
   and API answers.
7. It writes one JSON log line: `ts`, `level`, `event`, `requestId`,
   `method`, `route` (the template), `status`, `durationMs`, an error's
   `code` and `cause`, the capability `op` that failed, and
   `inboundRequestId` (see 1). Never a cookie, any other header, the
   query, the path, a body, or a host's or a capability's error text.

Content-hashed files under `/assets/` are cached for a year (`immutable`);
a missing one is a 404, never `index.html`. `index.html` is never stored,
since it carries the nonce; every other file is revalidated (`no-cache`).

**Compression.** `bun run --cwd web build` gzips each text file that
shrinks (`web/scripts/compress.ts`, Bun's zlib at level 9), except
`index.html`, which gets its nonce per response. The component embeds
only the gzip and serves it as it is, with `Content-Encoding: gzip`, to a
client whose `Accept-Encoding` allows gzip; any other client gets it
inflated with `flate2`, byte for byte the original. Both answers carry
`Vary: Accept-Encoding`. Brotli would save more but needs a decoder that
is not on the curated list. The platform's Gateway does not compress for
the portal: it is Cilium's Gateway API implementation (Envoy), Gateway API
has no compression setting, and the platform adds no Envoy filter, so the
component's `Content-Encoding` passes through unchanged (read from the
configuration, not yet measured on a cluster).

**Size budgets** (`scripts/size.ts`): the release component at most 4 MiB
(target 1.5 MiB); the JavaScript `index.html` loads, gzip, at most 250 kB
(target 150 kB); each lazily loaded chunk at most 60 kB; all CSS 30 kB;
fonts 60 kB. `test/smoke.sh` runs it after the release build, and in CI
the table goes to the job summary.

**Sign-in, the cookies and CSRF.** The browser holds one long cookie,
`__Host-lf_session` (`Secure`, `HttpOnly`, `SameSite=Strict`, `Path=/`,
no `Domain`): an opaque handle only `identity` can resolve, never a token.
For the minutes of a sign-in it also holds `__Host-lf_login` (`Lax`, so it
survives the provider's redirect back; 10 minutes; the login id only).
`identity` runs the OpenID Connect flow; the component only carries ids
between the cookies and the capability's `Lf-Session` header, and the
handle never reaches a log line, a URL or a body (`src/http/session.rs`,
`tests/auth.rs`). `return_to` must be a path on this origin; anything else
becomes `/`, checked again before the final redirect. One middleware
(`src/http/csrf.rs`) runs before every route, by the decoded path:

| Path | Needs |
|---|---|
| `/api`, `/api/*`, `/auth/logout` | `Sec-Fetch-Site: same-origin`; without that header, an `Origin` equal to the setting `origin` |
| the same, not `GET` or `HEAD` | also `X-LF-CSRF: 1` and `Content-Type: application/json` |
| `/auth/login` | `Sec-Fetch-Site` `same-origin` or `none`; without it, the `Origin` rule |
| `/auth/callback` | a top-level navigation; the one route another site may send a browser to |

A refusal is `403 forbidden`, and the log line's `cause` names the rule.
Sign-in needs a browser that sends Fetch Metadata (`Sec-Fetch-Site`; every
current engine does): a navigation carries no `Origin`, so without it
`/auth/login` is refused. The logout answer's `endSessionUrl` must not
carry the ID token (`id_token_hint`), since page script reads it;
`client_id` and `post_logout_redirect_uri` suffice.
The UI sends `Lf-User-Initiated: 1` on a request a person caused, and the
component forwards it to the capabilities, so a poll never extends the
session's idle time.

**Headers on every response:** a content security policy without
`'unsafe-inline'` (`default-src 'none'`, scripts, styles, fonts, images and
requests only from the portal's own origin, images also as `data:`,
`frame-ancestors 'none'`, Trusted Types required for script sinks),
`Cross-Origin-Opener-Policy` and `Cross-Origin-Resource-Policy`
`same-origin`, a `Permissions-Policy`, `Referrer-Policy`, `nosniff` and
`X-Frame-Options: DENY`. Radix UI's modal menus lock scrolling with one
`<style>` element whose content depends on the scrollbar width, so no hash
fits: the component writes a fresh nonce into the CSP and into
`<meta name="lf-style-nonce">` in `index.html`, and `web/public/theme.js`
hands it to Radix through `window.__webpack_nonce__`, which
`react-style-singleton` reads. `theme.js` also applies the stored theme
before the first paint; it is a file because no inline script is allowed.
A portal that uploads files straight to an object store adds the store's
origin to `connect-src` in `src/http/security.rs`.

**Trusted Types, still unproven in a browser.** The CSP says
`require-trusted-types-for 'script'; trusted-types default`: no script sink
takes a plain string, and only a policy named `default` may be created. The
portal creates none. Two script sinks sit in the bundle, both React DOM's:
a `<script>` element rendered from JSX (`div.innerHTML = "<script>…"`) and
`dangerouslySetInnerHTML`. Under the CSP either throws once reached.
Until K11a's browser journey proves the following, a real UI must not rely
on Trusted Types:

- every screen of the journey renders and works in Chromium with this CSP
  enforced, and the page sees no `securitypolicyviolation` event and no
  Trusted Types `TypeError`, so neither React sink is ever reached;
- `window.trustedTypes.defaultPolicy` is `null` after load and after the
  journey: no first- or third-party script registers a `default` policy,
  which would apply to every sink;
- the same journey passes with `trusted-types 'none'`. Then the header
  switches to `'none'`, unless a real policy is needed by then.

Pinned as in `templates/wasm-app`: Rust 1.100.1 (`rust-toolchain.toml`,
with the `wasm32-wasip2` target), `wit-bindgen` 0.60.0, `axum` 0.8.9
without default features (plus `matched-path`), `tower-service` 0.3.3,
`serde` 1.0.230, `serde_json` 1.0.157, `Cargo.lock` committed; wash 2.14.0
in CI. The lints and the other gates are below.
The test host (`portal::ambient::fake`) exists only under `cfg(test)` and
with the `test-support` feature, which the crate's own integration tests
switch on through a dev-dependency on itself; the component never has it.
That holds only under Cargo's resolver 2 or 3: a product repo's workspace
must set `resolver = "3"` (or `"2"`), since a virtual workspace without
it falls back to resolver 1 and builds the test host into the component.
`tests/seam.rs` fails without it.

The world imports, beside the export, the P3 clocks, `wasi:random/random`
and `wasmcloud:nats/core@0.1.4` (request and reply, for the platform
clients). The component's real imports also hold what Rust's standard
library brings (`wasi:cli`, `wasi:io`, the P2 clocks) and
`wasi:random/insecure-seed`, from the `HashMap` seed under axum's router.
Since routes call the platform clients they hold
`wasmcloud:nats/core@0.1.4` and `wasmcloud:nats/types@0.1.4` (the message
and error records `core` uses) too. `test/smoke.sh` fails when the real
imports change; review a change like a new grant.

## The gates

CI runs, for this template and for `templates/wasm-app`, the Cargo gates of
the harness's shape `rust-wasm`, with its configuration files copied
unchanged except for the lists marked as the product's own:

| Gate | Command | Configured in |
|---|---|---|
| format | `cargo fmt --check` | `rustfmt.toml` |
| lint | `cargo clippy --locked --all-targets -- -D warnings`, and again with `--target wasm32-wasip2` | `Cargo.toml` `[workspace.lints]`, `clippy.toml` |
| test | `cargo nextest run --locked --profile ci`, then `cargo test --locked --doc` (nextest runs no doc tests); `CI=true`, `PROPTEST_CASES=256` | `.config/nextest.toml` |
| docs | `cargo doc --locked --no-deps` with `RUSTDOCFLAGS=-D warnings` | `Cargo.toml` `[workspace.lints.rustdoc]` |
| unused dependencies | `cargo machete` | |
| advisories, licences, bans, sources | `cargo deny --locked check` | `deny.toml` |
| artifact | the release component: `wasm-tools validate`, its WIT against `test/component.wit.snapshot`, the size budgets of `scripts/size.ts`; in `test/smoke.sh` | `scripts/size.json` |

The lint set is the shape's: Clippy's default groups, `pedantic`, the
nursery and restriction picks of the shape (panic paths, output, wildcard
matches, lossy conversions, errors that disappear, shared state, one way
to write a thing, nesting and complexity), and the rustc and rustdoc
lints for docs, visibility, lifetimes and casts. The five panic-path
lints the kit denied before the shape existed stay `deny`
(`unwrap_used`, `expect_used`, `panic`, `indexing_slicing`,
`dbg_macro`), and so do the architecture's three lists
(`disallowed_methods`, `disallowed_types`, `disallowed_macros`); the rest
warn in the file and fail under CI's `-D warnings`.

`clippy.toml` is the shape's: it lets tests unwrap, expect, panic, index
and print; caps a function at 60 lines, 5 arguments, a nesting depth of
4, a cognitive complexity of 15 and a type complexity of 200; and lists
what a component never calls (the clocks and the environment outside the
kit traits, threads and processes, files and sockets, lazy statics,
`Rc` and `RefCell`, `print!` and `dbg!`). `crates/domain/clippy.toml`
and `crates/api/clippy.toml` repeat it, since Clippy reads only the
nearest one, with `HashMap` and `HashSet` in place of `Rc` and `RefCell`:
the domain and the wire types keep a stable order.

**Every loosening carries its reason.** `#[allow]` is denied
(`allow_attributes`, `allow_attributes_without_reason`): a lint is
loosened only with `#[expect(lint, reason = "…")]` on the smallest item,
and an expectation that no longer fires is itself a warning. The
template's expectations:

| Where | Lint | Why |
|---|---|---|
| `src/host.rs`, the bindings module | `unsafe_code`, `clippy::same_length_and_capacity`, `clippy::mem_forget` | `wit-bindgen`'s generated code; the export sits inside the module so that nothing else is exempt |
| `build.rs` | `clippy::disallowed_macros`, `clippy::disallowed_methods` | a build script speaks to cargo on stdout and reads the environment cargo sets; the shape's copy, unchanged |
| `src/lib.rs`, `platform` | `missing_docs` | the capability protocol's wire types: the protocol package documents each field, variant and op |
| `crates/api/src/lib.rs` | `missing_docs` | the API's wire types: a field has a comment where its name and type do not say it all, and `ts-rs` copies it into the TypeScript |
| `crates/api/src/validate.rs` | `clippy::ref_option`, `clippy::trivially_copy_pass_by_ref` | `garde` calls a custom validator as `fn(&T, &Context)` |
| `crates/api/src/offen.rs`, `src/platform/insight.rs` (`TaskKind`); `crates/api/src/session.rs` (`PollHints`) | `clippy::enum_variant_names`; `clippy::struct_field_names` | the names serialise to the wire's |
| `src/kit/fake.rs` | `clippy::unused_async_trait_impl` | the kit traits' `async` signatures, on fakes that answer at once |
| `src/kit/fake.rs` (`block_on`) | `clippy::panic` | a hung future fails a test |
| `src/chat/store.rs`, `src/chat/pulse.rs` (`impl ChatStore`) | `clippy::multiple_inherent_impl` | the chat store's methods sit with their part: the export in `src/chat/export.rs`, the pulse record in `src/chat/pulse.rs` |
| `src/platform/wire/mod.rs` (`Empty`) | `clippy::empty_structs_with_brackets` | serde writes a unit struct as `null`; the wire wants `{}` |
| `crates/api/tests/generate.rs` (`writing`), `tests/routes_read.rs` (the snapshot test) | `clippy::disallowed_methods` | native tests read their regenerate switch, `API_GEN` or `ROUTES_GEN`, from the environment |
| `tests/platform.rs` (`call_op`) | `clippy::panic_in_result_fn` | an op without a client is a broken test, not an error the fixture walk compares |

An inner `#![allow(lint, reason = "…")]` passes `allow_attributes`, which
checks outer attributes only; `allow_attributes_without_reason` still
needs its reason. The template has four: `dead_code` in the two files of
`tests/common/` (each test binary uses part of them), and the panic paths
in the two files of `crates/api/tests/`, whose helpers Clippy flags in
spite of `clippy.toml`'s `allow-*-in-tests`.

`deny.toml` marks the product's own lists: the crates whose build script
may run (`allow-build-scripts`, each crate in the tree that has one) and
the accepted duplicates (`syn` 2 beside 3, build-time macros only). Its
`bans.deny` is the shape's: the HTTP frame (`axum`, `hyper`, `tower`, …)
and the WASI runtime and bindings (`wstd`, `wasi`, `wit-bindgen`, …) may
reach the tree only through the component crate (`portal`), never through
`crates/domain` or `crates/api`. Path dependencies carry a version, since
cargo-deny counts a path without one as a wildcard.

`scripts/harness-shape.test.ts` (in the kit) holds `clippy.toml`, the
crates' `clippy.toml`, `deny.toml` and `[workspace.lints]` to a vendored
copy of the shape's files, so a copy the harness's `new-app` makes passes
its `check`.

## The read routes

`src/http/routes/` has one route table, `READ_ROUTES`: per route its
method, path, query and answer type of `crates/api`, the capability ops it
calls and the ops whose permission its answer needs, and whether it
answers with an `ETag`. The router is built from it, and
`tests/routes_read.rs` writes it to `routes.snapshot.json` (after a
change: `ROUTES_GEN=write cargo test --test routes_read`).

| Route | Bus calls in scenario `default` | `ETag` |
|---|---|---|
| `GET /api/v1/session` | `identity.session.get` | no, `no-store` |
| `GET /api/v1/glance` | the session, `delivery.projects`, `insight.alerts`, `insight.tasks`, `delivery.deployments` since midnight UTC; one more call per further page of today's deploys (at most 5 pages) | the user, today's date and every revision; `304` on a match |
| `GET /api/v1/projects` | the session, `delivery.projects` | the user and the `rev`; `ifRev` to the capability |
| `GET /api/v1/projects/{id}` | the session, `delivery.project` | the same |
| `GET /api/v1/projects/{id}/monitoring?env&range` | the session, `insight.monitoring` | the same |
| `GET /api/v1/projects/{id}/deployments?env&after&limit` | the session, `delivery.deployments` | the same |

- **Inputs, then the session.** A malformed path id or query is `400`
  before any call. Then every route joins `identity.session.get` with its
  reads. A failed session decides the answer (`401`, or `503`/`504` when
  `identity` is down or slow), so no data leaves without a checked
  session. A session whose `permissions` lack an op the answer needs gets
  `403`, even if the capability answered.
- **Joined calls** share the 8 s handler budget; a route's calls per
  scenario are pinned by the tests.
- **`ETag`** is `"<build>.<user>.<rev>"`, each part percent-encoded;
  answers with one are `private, no-cache` and `Vary: Cookie`. A matching
  `If-None-Match` becomes the capability's `ifRev`, and its `notModified`
  a `304` without a body, but only for the user the tag names: a browser
  keeps its cache when a session merely expires, so another user's
  request is read again without `ifRev`. `notModified` for a revision not
  asked for is `502`.
- **Pages** (`http/page.rs`): `limit` 1 to 100, 50 by default (the
  numbers live in `crates/domain` and are the protocol's too); `after`
  and `nextCursor` are opaque and pass through unchanged.
- **Queries** (`http/query.rs`) are parsed into the types of `crates/api`
  and checked with `garde`: an unknown, repeated or malformed parameter
  is `400 invalid`.
- **Failures** map as the platform clients' table says; a `rate-limited`
  refusal's `retryAfterMs` becomes `Retry-After` in whole seconds. The log
  line gets `cause` (`platform.timeout`, `platform.unavailable`,
  `platform.denied`, `platform.malformed`, `platform.refused`,
  `permission`) and `op`.
- **Answers** are types of `crates/api` only; `tests/routes_read.rs`
  refuses `serde_json::Value` and `json!` in `src/http/`.

## The chat and the pulse

`src/http/routes/chat.rs` and `pulse.rs` (tables `CHAT_ROUTES` and
`PULSE`, in `routes.snapshot.json` beside the read routes) serve the chat
on the interim store and the one request an idle tab makes. Their module
docs hold the rules; in short:

| Route | Bus calls | `ETag` |
|---|---|---|
| `GET /api/v1/chat/channels` | the session, `delivery.projects` | the user and the list; `304` on a match |
| `GET /api/v1/chat/channels/{id}/messages?after&before&limit` | the session, and `delivery.project` on a project channel | no |
| `POST /api/v1/chat/channels/{id}/messages` (`Idempotency-Key`) | the same | no; `201`, or `200` for a retry |
| `PUT /api/v1/chat/channels/{id}/read` | the same | no |
| `GET /api/v1/pulse?cursor` | the session; at most every 15 s per organisation `delivery.projects`, `insight.alerts`, `insight.tasks`; `insight.alerts` and `insight.tasks` when the user's Offen counts moved | the user's view of the pulse record; `304` on a match |
| `GET /api/v1/chat/export?after` (owner, NDJSON, not in the snapshot) | the session | no |

- **Channels** are `c-<project id>`, one per project `delivery` shows the
  caller, and the general `plattform`. There is no direct message: no
  route, no channel kind, and a channel id of neither kind is `404`.
- **Permissions:** `console.chat.read` for every chat route,
  `console.chat.send` to send, `console.chat.export` (the owner) for the
  export; refused with `403`.
- **The pulse** costs `identity.session.get` and one key-value read when
  nothing changed for the user (`tests/pulse.rs` counts it); a second
  read, of the user's read cursors, when it answers `200`. The refresh of
  the `delivery` and `insight` revisions is taken by compare-and-set of a
  timestamp in the record, by exactly one request; no memory and no
  background task.
- **A mention** (`mentions` in the send's body, at most 20 user ids)
  puts the message in each mentioned user's Offen. One in the platform
  project's channel is seen only with `console.platform.view`; a full
  record drops the oldest settled mention, else the oldest of the author
  with the most open ones.

## The platform clients

`src/platform/` calls the platform capabilities over NATS request and
reply, on the subjects `lf.cap.<capability>.v1.<op>`, in the protocol of
`@loopfactory/console-protocol` (`packages/console-protocol` in the kit).
A handler builds one `Platform` per request from the host, a `Caller`
(the session handle, the request id, whether a person caused the request)
and a `Budget`, and calls the traits `Identity`, `Delivery` and
`Insight`; it never builds a subject or parses a reply itself.

- **Headers:** every call carries `Lf-Request-Id`, a call of a session op
  `Lf-Session`, a call a person caused `Lf-User-Initiated: 1`. A handle that
  is not 16 to 128 base64url characters is never sent: the call fails as
  `unauthenticated` without reaching the bus.
- **Timeouts nest:** each call waits at most 2.5 s (the protocol's
  `replyWithinMs`) and never past the handler's 8 s budget, which stays
  under the browser's 10 s and the host's response timeout. Joined calls
  share the budget; with less than 100 ms left a call is not sent. No
  retry: the browser retries.
- **One error mapping,** in `PlatformError::code` and `status`: a timeout
  is `504 timeout`; no responders or a lost connection `503 unavailable`;
  a refusal by the grant `500 internal` (the manifest is wrong); a reply
  that breaks the protocol `502 unavailable`; a capability's error its
  code's status. The browser gets the portal's own message; the
  capability's stays in the log.
- **Replies** ignore unknown fields. Beyond their shape, the client checks
  what the portal acts on: the URLs it links or redirects to are `https`,
  a session handle is one, `returnTo` stays on the origin, a read's `rev`
  is a printable token, `pollMs` is between 1 s and an hour.
- **Tests** (`tests/platform.rs`) read the protocol package's files: every
  scenario's requests and replies round-trip through the Rust types, every
  exchange reaches its client as documented (values unchanged, refusals by
  code, every malformed reply refused, faults as timeout or unavailable),
  and the op list, the constants and `app.toml` equal the package's. The
  package is a dependency of `web/`; the tests find it in
  `web/node_modules`, a workspace's `node_modules` above, or next to the
  template in the kit, and fail without it. `test/copied.sh` runs them in
  a copy outside the kit.

## What is built

Everything a screen shows comes from `/api/v1` and nothing else: the
session's `features` say which entries exist, its `permissions` which
buttons, and an entry or tab whose feature is off is neither in the
navigation nor a route ("Nicht gefunden"). What the API has no route for
yet (Kosten, Team, Secrets, KI-Modelle, the project tabs Sicherheit, Docs
and Architektur) is not drawn; its place comes back with its route.

- **Navigation:** the session's features in the order of
  `src/navigation.ts`: Chat (`chat`), Projekte (`projects`), the module
  Dateien (`files`), the extension Bestellungen (`shop.orders`), and in
  the gear for Verwaltung Kosten (`costs`), Secrets (`secrets`), Team &
  Zugriff (`team`) and KI-Modelle (`ai-models`); the gear is there when
  one of those is. The console starts in the first entry, Chat when it is
  on; there is no Home. Chat carries the count of what waits on me
  (`offen`). A skip link is the first tab stop; on a phone the navigation
  collapses to icons. Without a session the console says so and links the
  sign-in, which returns to the same place.
- **Signed in and roles:** the account menu shows who is signed in, the
  organisation, the roles and the theme (System, Hell, Dunkel, remembered
  on the device). The component decides what a role reads: a customer's
  projects hold no platform. A role without `console.chat.send` reads the
  channels without a composer. Focusing the window reloads the session,
  so a sign-in as someone else in another tab clears what this tab showed.
- **Auf einen Blick**, above Offen (with `projects`): apps with their
  health, open alerts with the worst named and linked to its Monitoring,
  today's deploys, and the owner's tasks due and overdue.
- **Chat, Offen** (`offen`): the first sidebar entry and the default view,
  with its count: "Bei mir" and "Bei anderen" across all projects, each
  row with why it is open (mentioned, alert, task, overdue) and what ✓
  does. Rows carry the item's actions: quick answers from its choices, ✓
  and Ignorieren; acting takes the item out at once, says what was done
  and offers Rückgängig, and brings it back when the component refuses.
  From the keyboard (`src/screens/chat/triage.tsx`): `j` and `k` move the
  focus through the rows, Enter opens the item, `e` ✓, `i` Ignorieren,
  `1` … `9` a quick answer, `z` Rückgängig, `r` the reply in the item's
  thread; the focus moves on to the next row. One item across projects
  shows the projects as chips; avatars tell humans from agents and bots.
- **Chat, channels:** Plattform, Apps and the general channels, a marker on
  project channels with something waiting on me, and on each project
  channel a slim "N offen hier ▾" strip filtered to its project. Messages
  are text with mentions, deploy lines and alert cards that link to
  Monitoring, in a `role="log"` with a "Neu" line where the read mark was
  when the channel opened; opening it moves the read mark. A message
  shows at once as "wird gesendet" and stays as "nicht gesendet" with the
  reason, Erneut senden and Verwerfen when it fails; its id is its
  idempotency key, the same on every retry. Drafts and unsent messages
  are kept per channel in `sessionStorage` (`src/lib/draft.ts`). When the
  pulse moves the channel's `lastSeq`, its messages reload; a new one
  below the viewport shows a "N neue Nachrichten ↓" pill instead of
  moving the page. `j` and `k` move through the messages, `r` answers the
  focused one in its thread, Escape leaves the thread.
- **Projekte:** the group Plattform pinned on top (for those who may read
  it), then the apps, each with its prod state, version, how far prod is
  behind dev, what is open for me and its channel.
- **A project** has the tabs its features give it, the same for the
  platform and every app, as deep links `/projekte/<id>/<tab>`:
  **Überblick** (`projects`: environments always left to right, Sandboxen
  → dev → prod, with commit hashes, the last deploys, what is open for me;
  for the platform its apps) and **Monitoring** (`monitoring`: the panels
  of an environment and a range, the alerts, a firing alert marking its
  panel).
- **Dateien** (module `files`, on `@loopfactory/files`): my files, or for
  owners and admins all of the organisation, with size, type and age, a
  page at a time ("Mehr laden"); a drop zone and a picker; uploads with
  progress, cancel, retry and errors in words; download through a
  short-lived URL; delete after a confirm. Readers see and download but
  upload and delete nothing. The upload engine is Uppy, headless
  (`@uppy/core` and `@uppy/aws-s3`, MIT, `src/lib/uppy.ts`): one PUT or
  S3 multipart straight from the browser to the object store, every
  request signed by the files endpoints. It is a chunk of its own, loaded
  on the first upload (`lazyEngine` in `src/lib/uploads.ts`).
- **The shell:** routes are paths (`/chat`, `/chat/offen`,
  `/chat/<channel>/<message>`, `/projekte/<id>/<tab>`,
  `/verwaltung/<page>`; `src/router.ts`), so every place has one address,
  also through the login: the sign-in link carries it as `return_to`, a
  relative path only. The skip link is the first tab stop. ⌘K or Ctrl+K
  (or "Gehe zu …") opens the palette over sections, projects, channels and
  project tabs, an APG combobox loaded on first use. The key map lives in
  `src/lib/keys.ts` (`g o`, `g p`, `g c`, `[` and `]`, `?` for the
  overview); single keys are off in text fields and can be switched off in
  the account menu. A screen binds a row with `useShortcut`. Under 640 px
  a bottom bar (Offen, Projekte, Chat, Mehr) replaces the top entries.
- **Empty states:** a switched-on module or extension without a screen
  (Bestellungen, the Verwaltung pages) shows its place and where it comes
  from.

## Data

One data path: a screen reads through `useResource` (`src/api/use-resource.ts`)
with the hooks of `src/resources.ts`, over the cache (`src/api/cache.ts`)
and the one fetch client (`src/api/client.ts`); writes go through the
client, Offen's optimistically with `cache.mutate`. `src/runtime.tsx`
builds the client, the cache and the pulse once; `src/main.tsx` starts the
pulse. Dateien has its own client on the files endpoints
(`src/screens/files/source.tsx`).

**Scenarios.** `fixtures/api/v1/<scenario>/` holds what the component
answers, one file per route (`<route>.json`, `<route>.<id>.json` for one
id). `default` is the golden set the Rust types round-trip; `demo` is a
whole organisation, Nordwerk, made from the console protocol's `demo`
scenario: its session (Mara, owner and platform admin), the platform and
three apps, Offen, the channels and their messages. In the `demo` mode of
Vite (`bun run --cwd web dev:ui`, `bun run --cwd web build:demo`)
`src/dev/fixture-fetch.ts` answers `/api/v1` in the page from a scenario,
`?scenario=<name>` picks one, `demo` is the default; it keeps what you do
(an Offen action and its Rückgängig, a sent message, a read mark) until
the page reloads, and moves the pulse as the component would, so a second
runtime over the same responder is another tab. The tests render
the console on the same responder (`test/render.tsx`), as Jonas
(Entwickler) or Lea (Lesen) by overriding the session.

**Never in the product.** Only `src/main.tsx` imports `src/dev/`, by a
dynamic import behind `import.meta.env.MODE === 'demo'`, so `vite build`
drops it. `web/scripts/bundle-check.ts` runs after every `vite build` and
fails when `dist/` holds the responder's mark or a scenario's build id;
`build:demo` runs it the other way round, so the marks are known to reach
a bundle. `src/one-data-path.test.ts` fails on an import of `data/` or a
mock module, and decodes every scenario through the guards.

## After copying

- Rename the crate in `Cargo.toml`, the component path in
  `.wash/config.yaml` and the component crate among the wrappers of
  `deny.toml`'s `bans.deny` together (cargo-deny refuses `wit-bindgen`,
  `axum` and the rest under a parent it does not list), and name your
  hosts in `app.toml`. A copy the harness's `new-app` makes has the new
  name in all three already, and `kit.lock` records it; `deny.toml` is
  protected, so renamed by hand it is a change `lf-kit verify` reports.
- Replace each `"@loopfactory/…": "workspace:*"` in `web/package.json`
  (`console-protocol`, `files`, `tokens`) with a pinned version. The Rust
  tests read `@loopfactory/console-protocol` from `web/node_modules`, so
  run `bun install` in `web/` before `cargo test`.
- Do the same in the template's own `package.json` (`console-protocol`
  and `manifest`, dev only) and run `bun install` at the copy's root too:
  `bun run dev`, `bun run verify`, `test/smoke.sh`, `test/no-fake.ts` and
  `e2e/` import the fake capabilities and the manifest parser from there. Without
  that install they fail with "Cannot find package"; `test/copied.sh`
  covers only the Rust tests.
- Restyle by overriding token variables after the import in `src/index.css`;
  put your name and mark in `src/brand.ts`.
- Add a module or extension to `src/navigation.ts` with its feature; the
  session's `features` switch it on.
- Add shadcn/ui components with its CLI (`components.json` is set up).
- For Dateien: mount the files endpoints of `@loopfactory/files` in the
  portal's backend, set the bucket's CORS for the portal's origin (with
  `ETag` exposed), add its origin to the CSP's `connect-src`, and list
  `files` in the session's features (`src/main.tsx` already gives the page
  `httpFilesSource()`).
  `bun test/files-server.ts` (in `web/`) starts the endpoints on a fake
  store to try the page against.
- Routing is a small path router over the History API in `src/router.ts`;
  a new section adds its route there and its screen in `src/console.tsx`.
  The component serves `index.html` for every path without a file
  extension, so keep ids free of a final `.ext`.

## Licences of the vendored WIT

`wit/deps/` holds WIT files copied unchanged: `wasi-*-0.3.2` from WASI
(Apache-2.0 WITH LLVM-exception), `wasi:http` and what it depends on, and
`wasmcloud-nats-0.1.4` as shipped with wasmCloud 2.14.0 (Apache-2.0).
