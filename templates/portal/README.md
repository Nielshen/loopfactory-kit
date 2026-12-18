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
and the crates `domain` and `api`. It serves the UI, which still runs on
mock data, the API's read routes on the platform capabilities (see "The
read routes" below), sign-in and sign-out (`/auth/…`), and the CSRF
middleware every `/api` route runs behind. The clients of the platform
capabilities it calls are in `src/platform/`.

| Path | What |
|---|---|
| `src/host.rs` | wasmCloud (wasm32 only), the only module with WIT bindings: the `wasi:http/handler@0.3.2` export, the conversion to and from `axum::http`, `Ambient` on WASI clocks and randomness, the kit's `Bus` on `wasmcloud:nats/core` |
| `src/http/` | the request frame (`mod.rs`), the router (`router.rs`), the routes (`routes/`), the CSRF middleware (`csrf.rs`), the cookies (`session.rs`), static files, security headers, the error envelope, the request id |
| `src/settings.rs` | the typed settings, parsed at the top of every request |
| `src/log.rs` | the one log function: a JSON line per request |
| `src/ambient.rs` | clocks, secure randomness and the log sink, as a trait, with a test host |
| `src/platform/` | the clients of the platform capabilities `identity`, `delivery` and `insight` on `kit::Bus`: the protocol's wire types, nested timeouts, one error mapping (see below) |
| `src/kit/` | the kit traits (`Config`, `Bus`, `Kv`, `Host`, `Send` shape) and their fakes, a copy of `templates/wasm-app/src/kit/` (see its README); the portal does not use its `kit::http` |
| `src/assets.rs`, `build.rs` | `web/dist` embedded at build time, each file once: a compressed text file as its gzip only, never a source map; `build.rs` uses the standard library only |
| `web/scripts/compress.ts` | after `vite build`: `<file>.gz` beside each text file it shrinks, with Bun's zlib |
| `scripts/size.ts`, `scripts/size.json` | the size budgets, each size printed with its change against the committed baseline; fails over a hard limit |
| `crates/api/` | the wire types of `/api/v1`: the error envelope, the types of every route of the console plan and the logout answer, `garde` on the inputs; `ts-rs` writes the TypeScript, natively only |
| `web/src/api/gen/` | the TypeScript of `crates/api`, generated and committed; never edited. After changing a type: `API_GEN=write cargo test -p portal-api --test generate`. The test fails while the committed files differ |
| `web/src/api/` | the one fetch client (`client.ts`, the only file that calls `fetch`), the decoders of every answer (`guards.ts`, tested against the fixtures; a new enum value is additive in v1, see `web/src/api/README.md`), the route map (`routes.ts`, held to `routes.snapshot.json` until K22 generates it), the error codes (`errors.ts`) |
| `web/src/common/` | pure helpers that import nothing local: retry timing |
| `web/src/text/de.ts` | the text catalogue: one sentence per error code |
| `fixtures/api/v1/default/` | golden JSON of every `/api/v1` body in scenario `default`; `crates/api/tests/fixtures.rs` round-trips each through its type |
| `crates/domain/` | the pure rules: empty so far |
| `wit/` | the world, and its dependencies vendored unchanged |
| `app.toml` | what the portal asks the platform for: the capabilities `identity`, `delivery` and `insight` |
| `.wash/config.yaml` | the build, for `wash build` and `wash dev` |
| `tests/` | natively: static files, the frame's headers, the log, the host seam, the platform clients against the protocol's scenarios |
| `tests/snapshots/` | the `insta` snapshots of `tests/`, committed |
| `Cargo.toml` `[workspace.lints]`, `clippy.toml`, `rustfmt.toml`, `deny.toml`, `.config/nextest.toml` | the gates' configuration, the harness's shape `rust-wasm` (see "The gates" below) |
| `test/copied.sh` | the Rust tests in a copy of the template outside the kit, with the protocol package where `bun install` puts it |
| `test/smoke.sh` | the component under `wash dev` against a local nats-server, the size budgets, and its real WIT against `test/component.wit.snapshot` |
| `web/` | the console UI; the `src/` and `test/` paths from "What is built" on are under `web/` |

## Run

```sh
bun install                    # in the kit's root (web/ is a workspace there)
cd templates/portal
bun run --cwd web dev          # the UI alone, http://localhost:5173
bun run --cwd web test         # component and a11y tests (happy-dom, axe-core)
cargo test --workspace         # the frame, the files, the crates; native
cargo nextest run              # the same tests as CI runs them (see "The gates")
wash build                     # web/dist, then target/wasm32-wasip2/release/portal.wasm
bun scripts/size.ts            # the size budgets; --update writes scripts/size.json
test/smoke.sh                  # the component under wash dev; needs wash, nats-server, bun, cargo
```

Open `http://localhost:5173/?als=jonas` or `?als=lea` to see the console as
another sample account, or switch in the account menu. `wash dev` serves the
component on port 8000; with Vite beside it, Vite sends `/api` there.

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
restriction picks that close panic paths, output and wildcard matches,
and the rustc and rustdoc lints for docs, visibility and casts. The five
panic-path lints the kit denied before the shape existed stay `deny`
(`unwrap_used`, `expect_used`, `panic`, `indexing_slicing`,
`dbg_macro`); the rest warn in the file and fail under CI's
`-D warnings`. `clippy.toml` lets tests unwrap, expect, panic, index and
print.

**Every loosening carries its reason.** `#[allow]` is denied
(`allow_attributes`, `allow_attributes_without_reason`): a lint is
loosened only with `#[expect(lint, reason = "…")]` on the smallest item,
and an expectation that no longer fires is itself a warning. The
template's expectations:

| Where | Lint | Why |
|---|---|---|
| `src/host.rs`, the bindings module | `unsafe_code`, `clippy::same_length_and_capacity` | `wit-bindgen`'s generated code; the export sits inside the module so that nothing else is exempt |
| `src/lib.rs`, `platform` | `missing_docs` | the capability protocol's wire types: the protocol package documents each field, variant and op |
| `crates/api/src/lib.rs` | `missing_docs` | the API's wire types: a field has a comment where its name and type do not say it all, and `ts-rs` copies it into the TypeScript |
| `crates/api/src/validate.rs` | `clippy::ref_option`, `clippy::trivially_copy_pass_by_ref` | `garde` calls a custom validator as `fn(&T, &Context)` |
| `crates/api/src/offen.rs`, `src/platform/insight.rs` (`TaskKind`); `crates/api/src/session.rs` (`PollHints`) | `clippy::enum_variant_names`; `clippy::struct_field_names` | the names serialise to the wire's |
| `src/kit/fake.rs`, `src/host.rs` (`NoKv`) | `clippy::unused_async_trait_impl` | the kit traits' `async` signatures, on fakes that answer at once |
| `src/kit/fake.rs` (`block_on`) | `clippy::panic` | a hung future fails a test |

An inner `#![allow(lint, reason = "…")]` passes `allow_attributes`, which
checks outer attributes only; `allow_attributes_without_reason` still
needs its reason. The template has four: `dead_code` in the two files of
`tests/common/` (each test binary uses part of them), and the panic paths
in the two files of `crates/api/tests/`, whose helpers Clippy flags in
spite of `clippy.toml`'s `allow-*-in-tests`.

`deny.toml` marks the product's own lists: the crates whose build script
may run (`allow-build-scripts`, each crate in the tree that has one) and
the accepted duplicates (`syn` 2 beside 3, build-time macros only). Path
dependencies carry a version, since cargo-deny counts a path without one
as a wildcard.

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

- **Navigation:** Chat · Projekte plus whatever is switched on in
  `src/navigation.ts` (the sample switches on the module "Dateien" and
  "Bestellungen", an extension of the app Shop), "Suchen oder Agent fragen" (⌘K or Ctrl+K, opens the direct
  chat with the dev-agent; Escape leaves it), the gear for Verwaltung
  (Kosten, Secrets, Team & Zugriff and the module KI-Modelle) and the account
  menu. There is no Home: the console starts in Chat. A skip link is the
  first tab stop. On a phone the navigation collapses to icons.
- **Signed in and roles:** the account menu shows who is signed in, the
  organization and the roles, and the theme (System, Hell, Dunkel,
  remembered on the device). Roles change what is visible
  (`src/lib/roles.ts`): Owner and Admin see everything of their
  organization; Entwickler roll out and see secrets, but no costs and no team
  changes; Lesen sees everything else and talks in the chat, but gets no
  secrets, no costs and none of the buttons that change projects (roll out,
  new app, share a doc, decide tracked changes, issues from Monitoring). Only platform admins see the platform in full; for everyone
  else it is a read-only entry with its status and maintenance notices, and
  its channel is read-only. A page the role does not cover says so. Hiding is
  a convenience: the mock source, as the real APIs must, refuses what the
  session may not read (costs, secrets, the platform's tabs) and filters the
  rest (platform items, other people's direct chats).
- **Auf einen Blick**, above Offen: apps, agents at work, open alerts (the
  worst named) and, for roles that see costs, this month's costs, plus
  today's deploys, readable without a click.
- **Chat, Offen:** the first sidebar entry and the default view, with its
  count: "Bei mir" and "Bei anderen" across all projects. Rows carry quick
  answers (A/B, Netto/Brutto), ✓ (with what it does), ✨ Entwurf, → Issue,
  Ignorieren, a doc link and a jump to the message; acting makes the item
  disappear, with Rückgängig. One finding across projects is one item with
  the projects as chips; avatars and chips tell humans from agents.
- **Chat, channels:** Plattform, Apps, general channels and direct chats;
  a marker on project channels with something waiting on me. Each project
  channel has a slim "N offen hier ▾" strip filtered to its project.
  Message types: plain (agent answers with sources and "Korrigieren"),
  deploy and digest lines, doc and PR comments with the quoted passage and
  link, the ADR live card (Annehmen, Ablehnen, Kommentieren), alert and
  security cards (compact, unfold, → Issue, Ignorieren), the AI review card
  whose remarks are the thread, the call transcript card (→ ADR-Entwurf).
  Threads open in place as "Gemeinsame Session · läuft auf der Plattform".
  The composer's ✨ draft is "Nur für dich" with its sources as cards; sent
  as my message it is mine ("mit KI-Hilfe" when largely unedited), or
  "Agent antworten lassen". On a phone the sidebar folds into a channel
  picker with Offen one tap away.
- **Projekte:** the group Plattform pinned on top (the platform is a
  project like an app: dev → prod cluster tiles, its channel `#plattform`),
  then the apps, each with ↗ links to its channel and sites.
- **A project** has five tabs, the same for the platform and every app, as
  deep links `#/projekte/<id>/<tab>` that keep the "Fassung ▾":
  **Überblick** (environments always left to right, Sandboxen → dev → prod,
  with commit hashes; today's numbers, what is open, the Sicherheit tile;
  for the platform its updates and apps), **Monitoring** (runtime health:
  metrics, alerts with → Issue and "Im Chat ↗"), **Sicherheit** (findings
  by severity, policy violations, images with SBOM and signature, secrets
  as metadata only, access with elevations and break-glass, the audit log
  with export; the platform's tab covers every project with a filter),
  **Docs** (documents, ADRs, RFCs, presentations and videos with filter
  chips, each with its visibility: "Nur ich", shared with named people, or
  "Alle"; "Für alle freigeben" opens a pull request against the project's
  repository, for a video with its manifest while the file stays in object
  storage; the open document carries margin comments and tracked changes,
  each with "Im Chat ↗") and **Architektur** (services compared with main).
- **Dateien** (module, on `@loopfactory/files`): my files, or for owners
  and admins all of the organisation, with size, type and age, a page at a
  time ("Mehr laden"); a drop zone
  and a picker; uploads with progress, cancel, retry and errors in words;
  download through a short-lived URL; delete after a confirm. Readers see
  and download but upload and delete nothing. The upload engine is Uppy,
  headless (`@uppy/core` and `@uppy/aws-s3`, MIT, `src/lib/uploads.ts`):
  one PUT or S3 multipart straight from the browser to the object store,
  every request signed by the files endpoints; the page draws everything
  with the console's own components and tokens.
- **Verwaltung:** Kosten (month, forecast, budget), Team & Zugriff (who
  has access with role, grant, last activity, elevations and hints about
  unused rights; each role in plain words; inviting and reducing for admins).
- **Empty states:** Secrets, KI-Modelle and the extension "Bestellungen"
  show their place and what they will hold. The architecture diagram (a slot
  for the diagram component) and the presentation and video previews are
  placeholders with the real layout and navigation.

## Data

Screens read only the types in `src/data/contracts.ts` (the session, open
items, channels and messages, drafts, projects, environments, versions and
the project tabs) through a `ConsoleSource`; writes (`act`, `respond`,
`send`, `shareWithAll`) go through it too, so the source decides what an
answer changes. `ConsoleSource` is made of parts, each named after the API
that fills it: `IdentitySource` (Zitadel session and members),
`MessagingSource` (NATS: Offen, chat, the summary), `DeliverySource` (Flux
status and Forgejo: projects, environments, versions, notices),
`InsightSource` (monitoring, security, costs), `RepositorySource` (docs
and architecture) and `FilesSource` (the files endpoints and how bytes
travel: `createFilesClient()` and `createUppyUploader` for real, an
in-memory store and a simulated transfer in the mock). `src/data/mock.ts` is a source over fictitious data with
three sample accounts; write one on the platform APIs and render
`<SourceProvider source={…}><Console /></SourceProvider>` in `src/main.tsx`
instead of `<MockConsole>`.

## After copying

- Rename the crate in `Cargo.toml` and the component path in
  `.wash/config.yaml` together, and name your hosts in `app.toml`.
- Replace each `"@loopfactory/…": "workspace:*"` in `web/package.json`
  (`console-protocol`, `files`, `tokens`) with a pinned version. The Rust
  tests read `@loopfactory/console-protocol` from `web/node_modules`, so
  run `bun install` in `web/` before `cargo test`.
- Restyle by overriding token variables after the import in `src/index.css`;
  put your name and mark in `src/brand.ts`.
- Switch modules and extensions on or off in `src/navigation.ts`.
- Add shadcn/ui components with its CLI (`components.json` is set up).
- For Dateien: mount the files endpoints of `@loopfactory/files` in the
  portal's backend, set the bucket's CORS for the portal's origin (with
  `ETag` exposed), add its origin to the CSP's `connect-src`, and give the
  source `files: createFilesClient()` and `uploader: createUppyUploader`.
  `bun test/files-server.ts` (in `web/`) starts the endpoints on a fake
  store to try the page against.
- Routing is a tiny hash router in `src/router.ts`; swap it for a router
  when the portal grows.

## Licences of the vendored WIT

`wit/deps/` holds WIT files copied unchanged: `wasi-*-0.3.2` from WASI
(Apache-2.0 WITH LLVM-exception), `wasi:http` and what it depends on, and
`wasmcloud-nats-0.1.4` as shipped with wasmCloud 2.14.0 (Apache-2.0).
