# Portal template: the Loopfactory console

The console a customer gets, as one native server in a container: a Rust
binary that serves the console UI, embedded from `web/`, and its API. The
UI is a Vite + React + TypeScript (strict) app built from the console
prototypes (rounds 7 to 9, "chat is the centre") in the colour direction
Loop-Blue. Tailwind CSS and shadcn/ui sit on `@loopfactory/tokens`, so
every colour comes from the shared token names. **Copy it, then own it:**
change anything, nothing here is a dependency.

The server is `hyper` with an `axum` router, a request frame around it, and
the crates `domain` and `api`. What it needs from outside comes through the
kit's traits, on one NATS connection. It serves the UI, which reads only
`/api/v1`, the API's read routes on the platform capabilities (see "The
read routes" below), sign-in and sign-out (`/auth/…`), and the CSRF
middleware every `/api` route runs behind. The clients of the platform
capabilities it calls are in `src/platform/`.

| Path | What |
|---|---|
| `src/main.rs` | the process: environment, signals, exit code |
| `src/env.rs` | the variables the server reads, checked at the start (see "Environment") |
| `src/server.rs` | connections, time limits, the health check, the graceful stop; the only module with `hyper` and sockets (see "The server's limits") |
| `src/host.rs` | the kit's host: the operating system's clocks, randomness and standard output, and NATS |
| `src/nats.rs` | the kit's `Bus`, `Kv` and `Stream` on one NATS connection; the only module with `async-nats`; its module doc says what each error means |
| `src/http/` | the request frame (`mod.rs`), the router (`router.rs`), the routes (`routes/`), the CSRF middleware (`csrf.rs`), the cookies (`session.rs`), static files, security headers, the error envelope, the request id |
| `src/settings.rs` | the typed settings, parsed at the top of every request |
| `src/log.rs` | the log lines: a JSON line per request, and one per event of the server itself |
| `src/ambient.rs` | clocks, secure randomness and the log sink, as a trait, with a test host |
| `src/platform/` | the clients of the platform capabilities `identity`, `delivery`, `insight` and `secrets` on `kit::Bus`: the protocol's wire types, nested timeouts, one error mapping (see below) |
| `src/chat/` | the interim chat store on `kit::Stream` and `kit::Kv`: messages in the stream `chat`, pages of the newest 200, read cursors, the send count and the pulse record in the bucket `chat-state`, every write by compare-and-set; no stream call on a polled path (see its module doc); and the Offen store (`offen.rs`): each user's actions under `offen.<org>.<user>`, the organisation's mentions under `mentions.<org>`, and the Offen revision in the pulse record (`pulse.rs`, everything the pulse reads), and the owner's export (`export.rs`) |
| `src/kit/` | the kit traits (`Config`, `Bus`, `Kv`, `Stream`, `Host`, `Send` shape) and their fakes, a copy of `templates/wasm-app/src/kit/` (see its README); the portal does not use its `kit::http` |
| `src/assets.rs`, `build.rs` | `web/dist` embedded at build time, each file once: a compressed text file as its gzip only, never a source map; `build.rs` uses the standard library only |
| `web/scripts/compress.ts` | after `vite build`: `<file>.gz` beside each text file it shrinks, with Bun's zlib |
| `web/scripts/bundle-check.ts` | after `vite build`: fails when `dist/` holds the fixture responder or a fixture |
| `scripts/size.ts`, `scripts/size.json` | the size budgets, each size printed with its change against the committed baseline; fails over a hard limit |
| `crates/api/` | the wire types of `/api/v1`: the error envelope, the types of every route of the console plan and the logout answer, `garde` on the inputs; `ts-rs` writes the TypeScript, in the tests only (feature `ts`) |
| `web/src/api/gen/` | the TypeScript of `crates/api`, generated and committed; never edited. After changing a type: `API_GEN=write cargo test -p portal-api --test generate`. The test fails while the committed files differ |
| `web/src/api/` | the one fetch client (`client.ts`, the only file that calls `fetch`), the decoders of every answer (`guards.ts`, tested against the fixtures; a new enum value is additive in v1, see `web/src/api/README.md`), the route map (`routes.ts`, held to `routes.snapshot.json` until K22 generates it), the error codes (`errors.ts`) |
| `web/src/common/` | pure helpers that import nothing local: retry timing |
| `web/src/text/` | the text catalogue: `t(key, ...params)` over `de.ts` (the first page) and `de-lazy.ts` (the lazy chunks), one sentence per error code; `test/no-literals.test.ts` fails on a literal in JSX |
| `web/src/lib/{time,format}.ts` | dates, relative times and numbers through `Intl` with `de-DE` |
| `fixtures/api/v1/default/` | golden JSON of every `/api/v1` body in scenario `default`; `crates/api/tests/fixtures.rs` round-trips each through its type |
| `fixtures/api/v1/demo/` | the demo organisation the UI runs on in `dev:ui`, `build:demo` and the tests (see "Data") |
| `crates/domain/` | the pure rules: page limits, and the chat's window, positions, cursors, send rate and key tokens (`chat.rs`, with property tests in `tests/chat.rs`) |
| `app.toml` | what the portal asks the platform for: the capabilities `identity`, `delivery` and `insight`, the bucket `chat-state` and the stream `chat` |
| `Containerfile`, `Containerfile.dockerignore` | the image: a static binary, nothing else, not root (see "The image") |
| `tests/` | the server over real sockets (`server.rs`), NATS (`nats.rs`, against a stub, and with `--ignored` against a real server), static files, the frame's headers, the log, the host seam, the platform clients against the protocol's scenarios, the chat store (`chat_store.rs`), the chat routes (`chat_routes.rs`), the pulse (`pulse.rs`) |
| `tests/snapshots/` | the `insta` snapshots of `tests/`, committed |
| `Cargo.toml` `[workspace.lints]`, `clippy.toml`, `rustfmt.toml`, `deny.toml`, `.config/nextest.toml` | the gates' configuration, the harness's shape `rust-wasm` with the exceptions of a native server (see "The gates" below) |
| `test/copied.sh` | the Rust tests in a copy of the template outside the kit, with the protocol package where `bun install` puts it |
| `e2e/` | the browser journeys, one per acceptance criterion and extra journey (see "The browser journeys"), their ARIA snapshots and the planted faults |
| `test/smoke.sh`, `test/smoke.ts` | the release server against a local nats-server and the fake capabilities (health without NATS, sign-in, session, projects, a chat message sent and polled, injected faults, the stop on SIGTERM), the size budgets, no fake in the build (`test/no-fake.ts`), and the NATS tests on a real server; logs in `artifacts/smoke/` |
| `package.json`, `scripts/dev.ts`, `scripts/verify.ts`, `scripts/platform.ts` | `bun run dev`, `dev:ui` and `verify` (see "Run"); `platform.ts` plays the platform's part of a local run: the chat's stream and bucket, and the fake capabilities |
| `web/` | the console UI; the `src/` and `test/` paths from "What is built" on are under `web/` |

## Run

```sh
bun install                    # in the kit's root (the template and web/ are workspaces there)
cd templates/portal
bun run dev                    # the whole stack: NATS, the fake capabilities, the server, Vite on :5173
bun run dev:ui                 # the UI alone on the demo scenario, http://localhost:5173
bun run verify                 # every level, timed, into artifacts/verify/summary.json
bun run --cwd web test         # component and a11y tests (happy-dom, axe-core)
cargo test --workspace         # the server, the frame, the files, the crates
cargo nextest run              # the same tests as CI runs them (see "The gates")
bun run --cwd web build        # web/dist, which the next command embeds
cargo build --release          # target/release/portal
bun scripts/size.ts            # the size budgets; --update writes scripts/size.json
test/smoke.sh                  # the release server; needs nats-server, openssl, curl, bun, cargo
```

`dev:ui` answers `/api/v1` in the page from `fixtures/api/v1/demo`; open
`http://localhost:5173/?scenario=default` for another scenario. No Rust,
no NATS.

`bun run dev` starts `nats-server -js` on 4222, the chat's stream and
bucket, the fake capabilities with their login page on
`https://127.0.0.1:8001`, the server on 8000 and Vite on 5173, which sends
`/api` and `/auth` to the server. Open `http://localhost:5173`; the
console sends you to the fake login page (a self-signed certificate:
trust it once). Pick a scenario, an account and, if you like, faults
there; or put `?scenario=busy` and `?fault=insight:timeout` on its
address. Each sign-in is one session in one world: two tabs can show two
scenarios. `--scenario <name>` sets the one preselected, `--clock fixture`
keeps the fixtures' times instead of moving them to today. A change under
`src/`, `crates/` or `Cargo.toml` builds and restarts the server; sessions
survive it. Ctrl-C stops only what the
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
while a tab is open, 200 % zoom and reduced motion; and one for apps that
scale to zero and static websites (`at-rest.spec.ts`, on the protocol's
scenario `asleep`). Each runs at 390 px
and 1280 px, in the light and the dark theme, in Chromium, against the
release server with the fake capabilities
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
4222 and the server; `LOGIN_ORIGIN` reuses a running fake). Chromium: as
in `templates/wasm-app/README.md`.

### The fake capabilities

`@loopfactory/console-protocol/fake` is a NATS responder on
`lf.cap.<cap>.v1.>` that answers `identity`, `delivery`, `insight` and
`secrets` from the protocol's scenario catalogue, with a login page in place of Zitadel.
It sets nothing the real kernel would not: requests are checked by the
protocol's guards, a session op without a handle it issued, or past the
session's 12 h or idle 60 min, is `unauthenticated`, errors carry the call's request id, `ifRev` answers
`notModified`. The faults of `?fault=<capability or op>:<kind>`:

| Kind | The call |
|---|---|
| `timeout` | gets no reply: the server answers `504 timeout` after 2.5 s |
| `none` | gets "no responders": `503 unavailable` |
| `malformed` | gets the `malformed` scenario's broken reply: `502` |
| `slow` | is answered after 2 s |

The fake never ships: only `scripts/` and `test/` import it, nothing in
`src/`, `crates/` or `web/src/` names it or reads `fault` or `scenario`
(`scripts/templates.test.ts` in the kit), and `test/no-fake.ts` proves the
built server and `web/dist` hold none of it.

### What a local run does not show

| | On this machine | On the platform |
|---|---|---|
| Connection | `nats://127.0.0.1:4222`, plain, no credentials | TLS with the platform's CA and the app's own user |
| Permissions | none: every subject is allowed | only what `app.toml` names; `tests/nats.rs` checks that a missing one shows as `Denied` |
| Capability subjects | `lf.cap.<cap>.v1.<op>`, as the app publishes them | the account's import rewrites them to `lf.cap.<cap>.v1.<ns>.<app>.<op>`; the fake parses both |
| Stream and bucket | made by `scripts/platform.ts` | made by the platform from `app.toml` |
| HTTP | plain, on 127.0.0.1 | behind the Gateway: TLS, HSTS, rate limits |

## Environment

The server reads these once, when it starts. A missing or malformed one
ends the start with exit code 1 and one log line that names it, never its
value. A change needs a restart. The two files are the exception: what
`NATS_CREDS` and `NATS_CA` hold is read again for each connection.

| Variable | Value | Default |
|---|---|---|
| `NATS_URL` | `tls://host:port`, several separated by commas; `nats://` only to 127.0.0.1, `[::1]` or `localhost` | required |
| `NATS_CA` | path of a PEM file with the CA of the NATS servers. No other CA is trusted, not even the system's | required with `tls://` |
| `NATS_CREDS` | path of the creds file of the app's NATS user | required with `tls://`, or the next two |
| `NATS_JWT`, `NATS_NKEY_SEED` | the same user as two values; a new user then needs a restart | |
| `NATS_INBOX_PREFIX` | where replies come to; the platform sets `_INBOX_<app>`, the one inbox the app's user may subscribe to | `_INBOX_portal` |
| `ORIGIN` | the console's public origin, `https://host[:port]` in lower case, without a slash at the end. Needed only for browsers without Fetch Metadata | none |
| `PORT` | the port to listen on | `8080` |
| `HEALTH_PORT` | the port of the health check, another than `PORT` | `8081` |
| `BIND` | the address both listen on | `0.0.0.0` |

`LF_BUILD`, the build's id in the header `Lf-Build`, is read when the
server is built, not when it runs; the image has a default (see "The
image").

**Rotating the NATS user:** mount the creds file as a volume (see below)
and replace it before the old user
expires. The server signs in with the new one at its next connection,
which NATS forces when the old user expires or is revoked. While the file
is missing or half written, it logs `nats.credentials-refused` and tries
again.

## What the platform must do

**Tenants are kept apart by the permissions of the NATS account alone.**
The server publishes on whatever subject its code names, and nothing in
the process stops it: a user with a grant too many reaches another
tenant's data. So the account holds one tenant, and its user gets exactly
this:

| | Subjects |
|---|---|
| publish | `lf.cap.identity.v1.>`, `lf.cap.delivery.v1.>`, `lf.cap.insight.v1.>` |
| publish | `$JS.API.STREAM.INFO.KV_chat-state`, `$JS.API.DIRECT.GET.KV_chat-state.>`, `$KV.chat-state.>` |
| publish | `chat.>`, `$JS.API.DIRECT.GET.chat` |
| subscribe | `_INBOX_portal.>` |

`_INBOX_portal` is the app's own prefix for replies: `NATS_INBOX_PREFIX`,
which the platform sets to `_INBOX_` and the app's name, so the grant
follows the name the app runs under. Without the variable it is `_INBOX_`
and the crate's name (`DEFAULT_INBOX_PREFIX` in `src/env.rs`). With the
clients' default `_INBOX`, every other user of the account that may
subscribe to `_INBOX.>` could read the answers, sessions among them.
Without the grant no answer arrives: each call is a timeout, and the log
says `nats.inbox-refused`.

**The pod needs an egress policy.** A wasm component could reach only what
its WIT world imports. This is an ordinary process: code in it can open a
connection to any address the pod can reach. Clippy and
`tests/seam.rs` keep that out of the source, but not out of a dependency
or an exploit. Allow DNS and the NATS servers, and nothing else.

**The Gateway must limit what one client takes.** Behind it every
connection has the Gateway's address, so the server counts all clients
together: one could take all 1024 connections, all 128 requests, or, with
a session, the two places for exports and the room for unread answers,
large or small. 270 unread connections with pages of 63 KB fill the small
one: the API then answers `503`, while the page itself (`/`) still loads.
Limit per client:

- the connections, and the requests running at once;
- the time for a whole upload and a whole download, not only the time
  without a byte. The server's own limits (15 s for a body, 60 s for an
  answer) see the Gateway's pace, not the client's, once it buffers.

**HTTP/1.1 from the Gateway to the pod.** The server speaks nothing else:
no HTTP/2, no upgrade.

**Ingress to 8080 from the Gateway alone.** The limits above, TLS and HSTS
are the Gateway's, and another pod would pass them by.

**A memory limit of 512 MB, never below 256.** The process takes about
8 MB when nothing happens, and what clients can make it hold adds up:
16 MiB each for the small and the large answers, two exports of 4 MiB with
what they are made from, and 64 KiB of a body on each of 1024 connections,
with buffers and the allocator's share. Measured on macOS: 1000 clients
with such a body, in chunks of one byte, take the process to about 160 MB,
and everything together to 188 MB. Linux also counts the buffers of the
pod's sockets towards its limit, which that number does not hold. With too
little memory, slow clients could end the process.

**An open-file limit well above 1100:** 1024 connections, 64 for probes,
NATS, the listeners and the runtime's own. 4096 is enough. At the limit the
server logs `server.accept-failed` and takes no one, the probes neither.

**The creds and the CA file must be readable by user 1000,** as which the
image runs: a Secret volume with `fsGroup: 1000` and mode `0440`, for
instance. Mount the volume, not a file with `subPath`: that one never
changes when the Secret does.

**Probes** go to `HEALTH_PORT`, which only the kubelet needs to reach; no
route leads there.

**A short pause before the stop,** as `preStop` with `sleep` (the image
has no shell): 5 s. A pod gets SIGTERM while the Gateway may still send it
requests, and the server stops listening at once. The grace period must
cover the pause and the 15 s below; the default of 30 s does.

## The server's limits

What a client can take is bounded in `src/server.rs` (`Limits`), whatever
the Gateway in front allows:

| What | Limit | Then |
|---|---|---|
| the head of a connection's first request | 10 s, 16 KiB | the connection closes; `431` |
| the next request on a connection | 75 s; longer than the 60 s a proxy commonly keeps an idle connection, so the proxy closes first | the connection closes |
| a request's body | 64 KiB, 15 s | `413`, `408` |
| a handler | 12 s, above the 8 s of its calls together | `504` |
| requests at once; one counts from when it is there whole | 128 | `503` with `Retry-After` |
| answers no client has read yet, together; the files do not count, since all clients share them | 16 MiB for those up to 64 KiB, 16 MiB for the larger ones | `503` with `Retry-After` |
| chat exports at once, from the first message read to the last byte sent; about 4 MiB each, and not in the row above | 2 | `503` with `Retry-After` |
| connections at once | 1024 | the next one waits |
| an answer the client does not read | 30 s without a byte, 60 s for all of it | the connection closes |
| running requests after SIGTERM | 15 s | they are cut, exit code 1 |

- **Health:** `GET /healthz` on `HEALTH_PORT` answers `200 ok` as long as
  the process serves requests, also while the console's port has no
  connection free and during the stop. It does not ask NATS and writes no
  log line. Use it for the readiness and the liveness probe: a restart
  would not bring NATS back. The console's port answers it too, within the
  limit on connections: not for probes.
- **NATS:** the server starts without NATS and connects in the background.
  While the connection is down, calls fail at once and routes answer
  `503`; it comes back by itself, with 100 ms to 4 s between attempts.
- **A panic** in a handler answers `500` and logs `server.panic` with file
  and line. The process lives on.
- **SIGTERM or SIGINT:** no new connection; one without a whole request is
  closed at once; the running requests finish; exit code 0.
- **Events in the log**, beside the line per request: `server.started`,
  `server.not-started`, `server.stopped`, `server.cut`, `server.panic`,
  `server.accept-failed`, `nats.connected`, `nats.disconnected`,
  `nats.not-reached` (also a certificate from another CA than `NATS_CA`),
  `nats.tls-failed` (a wrong name in the certificate, for one),
  `nats.credentials-refused`, `nats.inbox-refused`, `nats.server-stops`, `nats.server-error`,
  `nats.slow-consumer`, `nats.client-error`, `nats.closed`.

## The image

`Containerfile` builds the UI, then a static binary, and puts only the
binary into an empty image. It runs as user 1000 and writes nothing, so
the root file system can be read-only. The base images are pinned by
digest; the Rust image and `rust-toolchain.toml` name the same version.

`cargo auditable` writes the list of crates into the binary, so a scanner
such as Trivy can tell which advisories concern it: the image holds no
operating system and no package list. It is a tool of the build only,
pinned in `Containerfile`.

The UI uses workspace packages of the kit. So build from a directory that
stands alone, which a script of the kit writes from its last commit:

```sh
bun scripts/portal-alone.ts <product repo>/apps/portal   # empty or missing
docker build -f apps/portal/Containerfile apps/portal    # in the product repo
```

It is this template with the packages it needs in `packages/`, a
`bun.lock` with the kit's versions, the kit's licence, and `kit.lock`.
Nothing outside it is needed, and no build argument; `LF_BUILD` names the build, else the UI's
hash does. Put your host into `app.toml` before the first build.
`lf-kit update` brings a newer template, but not newer `packages/` nor
`bun.lock`: take those from a directory written anew at the same commit.

A product repo that holds the packages in a workspace of its own builds
from its root: `docker build -f apps/<name>/Containerfile --build-arg
APP=apps/<name> .`

## The routes

| Route | What |
|---|---|
| `GET`, `HEAD` of `/healthz` | `ok`; the process serves requests. The probes ask on `HEALTH_PORT` |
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
   nonce, both from the operating system's secure randomness. If that
   fails, the request fails closed: 500, the nil
   UUID as its id, no nonce, and `cause` `random` in the log; never an id
   or a nonce with predictable bytes. An inbound `X-Request-Id` is never
   adopted, since a client can set it; when it is a UUID, the log line
   carries it as `inboundRequestId` to join it with the Gateway's log.
   Adopting it is safe only behind a Gateway that overwrites the header on
   every edge request (Envoy: `preserve_external_request_id: false`), and
   would need a setting saying so.
2. It answers what the server could not serve (see "The server's
   limits") and refuses a body above 64 KiB (413) and a path with `..`, an encoded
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
`index.html`, which gets its nonce per response. The server embeds
only the gzip and serves it as it is, with `Content-Encoding: gzip`, to a
client whose `Accept-Encoding` allows gzip; any other client gets it
inflated with `flate2`, byte for byte the original; the first such client
inflates it, and the others share the result. Both answers carry
`Vary: Accept-Encoding`. Brotli would save more but needs a decoder that
is not on the curated list. The platform's Gateway does not compress for
the portal: it is Cilium's Gateway API implementation (Envoy), Gateway API
has no compression setting, and the platform adds no Envoy filter, so the
server's `Content-Encoding` passes through unchanged (read from the
configuration, not yet measured on a cluster).

**Size budgets** (`scripts/size.ts`): the release server at most 8 MiB
(target 6 MiB); the JavaScript `index.html` loads, gzip, at most 250 kB
(target 150 kB); each lazily loaded chunk at most 60 kB; all CSS 30 kB;
fonts 60 kB. `test/smoke.sh` runs it after the release build, and in CI
the table goes to the job summary.

**Sign-in, the cookies and CSRF.** The browser holds one long cookie,
`__Host-lf_session` (`Secure`, `HttpOnly`, `SameSite=Strict`, `Path=/`,
no `Domain`): an opaque handle only `identity` can resolve, never a token.
For the minutes of a sign-in it also holds `__Host-lf_login` (`Lax`, so it
survives the provider's redirect back; 10 minutes; the login id only).
`identity` runs the OpenID Connect flow; the server only carries ids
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
server forwards it to the capabilities, so a poll never extends the
session's idle time.

**Headers on every response:** a content security policy without
`'unsafe-inline'` (`default-src 'none'`, scripts, styles, fonts, images and
requests only from the portal's own origin, images also as `data:`,
`frame-ancestors 'none'`, Trusted Types required for script sinks),
`Cross-Origin-Opener-Policy` and `Cross-Origin-Resource-Policy`
`same-origin`, a `Permissions-Policy`, `Referrer-Policy`, `nosniff` and
`X-Frame-Options: DENY`. Radix UI's modal menus lock scrolling with one
`<style>` element whose content depends on the scrollbar width, so no hash
fits: the server writes a fresh nonce into the CSP and into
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

Pinned: Rust 1.100.1 (`rust-toolchain.toml`), every crate exactly in
`Cargo.toml`, `Cargo.lock` committed. The lints and the other gates are
below.
The test host (`portal::ambient::fake`) exists only under `cfg(test)` and
with the `test-support` feature, which the crate's own integration tests
switch on through a dev-dependency on itself; the server never has it.
That holds only under Cargo's resolver 2 or 3: a product repo's workspace
must set `resolver = "3"` (or `"2"`), since a virtual workspace without
it falls back to resolver 1 and builds the test host into the server.
`tests/seam.rs` fails without it.

## The gates

CI runs the Cargo gates of the harness's shape `rust-wasm`, as for
`templates/wasm-app`, with its configuration files copied unchanged except
for the lists marked as the product's own and the exceptions below:

| Gate | Command | Configured in |
|---|---|---|
| format | `cargo fmt --check` | `rustfmt.toml` |
| lint | `cargo clippy --locked --all-targets -- -D warnings` | `Cargo.toml` `[workspace.lints]`, `clippy.toml` |
| test | `cargo nextest run --locked --profile ci`, then `cargo test --locked --doc` (nextest runs no doc tests); `CI=true`, `PROPTEST_CASES=256` | `.config/nextest.toml` |
| docs | `cargo doc --locked --no-deps` with `RUSTDOCFLAGS=-D warnings` | `Cargo.toml` `[workspace.lints.rustdoc]` |
| unused dependencies | `cargo machete` | |
| advisories, licences, bans, sources | `cargo deny --locked check` | `deny.toml` |
| artifact | the size budgets of `scripts/size.ts`, no fake in the build; in `test/smoke.sh`. CI also builds the image and starts it with a read-only root file system | `scripts/size.json`, `Containerfile` |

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

`clippy.toml` is the shape's, with tokio's sockets added to what the app
never uses: it lets tests unwrap, expect, panic, index
and print; caps a function at 60 lines, 5 arguments, a nesting depth of
4, a cognitive complexity of 15 and a type complexity of 200; and lists
what the app never calls itself (the clocks and the environment outside the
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
| `src/host.rs` (`System`), `src/main.rs` (`variable`) | `clippy::disallowed_methods` | the seams: the one place that reads the clocks, and the one that reads the environment |
| `src/server.rs`; `tests/server.rs`, `tests/common/nats.rs` | `clippy::disallowed_types` | the seam: the one module that opens sockets; its tests, and the tests' own NATS server |
| `src/assets.rs` (`Inflated`) | `clippy::disallowed_types` | a file is inflated once, and its bytes never change after that |
| `build.rs` | `clippy::disallowed_macros`, `clippy::disallowed_methods` | a build script speaks to cargo on stdout and reads the environment cargo sets; the shape's copy, unchanged |
| `src/lib.rs`, `platform` | `missing_docs` | the capability protocol's wire types: the protocol package documents each field, variant and op |
| `crates/api/src/lib.rs` | `missing_docs` | the API's wire types: a field has a comment where its name and type do not say it all, and `ts-rs` copies it into the TypeScript |
| `crates/api/src/validate.rs` | `clippy::ref_option`, `clippy::trivially_copy_pass_by_ref` | `garde` calls a custom validator as `fn(&T, &Context)` |
| `crates/api/src/offen.rs`, `src/platform/insight.rs` (`TaskKind`); `crates/api/src/session.rs` (`PollHints`) | `clippy::enum_variant_names`; `clippy::struct_field_names` | the names serialise to the wire's |
| `crates/api/src/chat.rs` (the export's line) | `clippy::large_enum_variant` | a line is built, written and dropped one at a time |
| `src/kit/fake.rs` | `clippy::unused_async_trait_impl` | the kit traits' `async` signatures, on fakes that answer at once |
| `src/kit/fake.rs` (`block_on`) | `clippy::panic` | a hung future fails a test |
| `src/chat/store.rs`, `src/chat/pulse.rs` (`impl ChatStore`) | `clippy::multiple_inherent_impl` | the chat store's methods sit with their part: the export in `src/chat/export.rs`, the pulse record in `src/chat/pulse.rs` |
| `src/platform/wire/mod.rs` (`Empty`) | `clippy::empty_structs_with_brackets` | serde writes a unit struct as `null`; the wire wants `{}` |
| `crates/api/tests/generate.rs` (`writing`), `tests/routes_read.rs` (the snapshot test) | `clippy::disallowed_methods` | tests read their regenerate switch, `API_GEN` or `ROUTES_GEN`, from the environment |
| `tests/nats.rs` | `clippy::disallowed_types`, `deprecated` | it starts `openssl` and `nats-server`; ring is the TLS provider `async-nats` is built with here |
| `tests/platform.rs` (`call_op`) | `clippy::panic_in_result_fn` | an op without a client is a broken test, not an error the fixture walk compares |

An inner `#![allow(lint, reason = "…")]` passes `allow_attributes`, which
checks outer attributes only; `allow_attributes_without_reason` still
needs its reason. The template has five: `dead_code` in the three files of
`tests/common/` (each test binary uses part of them), and the panic paths
in the two files of `crates/api/tests/`, whose helpers Clippy flags in
spite of `clippy.toml`'s `allow-*-in-tests`.

`deny.toml` marks the product's own lists: the crates whose build script
may run (`allow-build-scripts`, each crate in the tree that has one) and
the accepted duplicates, each with its reason. Its `bans.deny` keeps the
HTTP crates (`axum`, `hyper`, `tower`, …) and `async-nats` out of
`crates/domain` and `crates/api`: only the server's crate (`portal`) may
depend on them. Path dependencies carry a version, since cargo-deny counts
a path without one as a wildcard.

**The exceptions to the shape** `rust-wasm`, all in `deny.toml`: the
image's target in place of `wasm32-wasip2`, `hyper-util` among the
wrappers of `hyper` and `http-body`, and `bans.build.bypass` for three
crates that ship scripts their build script does not run. They go when
the kit takes the harness's shape `rust-native`.

`scripts/harness-shape.test.ts` (in the kit) holds `clippy.toml`, the
crates' `clippy.toml`, `deny.toml` and `[workspace.lints]` to a vendored
copy of the shape's files, but for these exceptions.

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
  `permission`, `secrets.off`, `secrets.absent`) and `op`.
- **Answers** are types of `crates/api` only; `tests/routes_read.rs`
  refuses `serde_json::Value` and `json!` in `src/http/`.

## Setting an app's secret

`POST /api/v1/secrets` (`src/http/routes/secrets.rs`) and the page Secrets in
the gear (`web/src/screens/admin/secrets.tsx`) set one value of an app's own
secret; `GET /api/v1/secrets?project=&env=` says which ones are set. **Both are off** in the template, because a platform that does not know
the capability refuses an `app.toml` that asks for it. To switch them on, once
the platform offers `secrets` and grants the portal `lf.cap.secrets.v1.>`, add
the word at the end of the list in `app.toml`:

```toml
platform = ["identity", "delivery", "insight", "secrets"]
```

Nothing else: the file is built into the server (`src/settings.rs`), and without
the word the route is `404` and the session has no feature `secrets`. With it,
the server adds the feature for a session that may call `secrets.set` (the roles
`owner` and `admin`) or `secrets.list` (also `entwickler`, who sees the list and
gets no form).

- **The value** stands in the body alone and goes into no answer, log line,
  error text or cache. A body that does not parse is `400 invalid` without the
  parser's text, which quotes what it could not read. The page keeps the value
  in its field only, hides it, and empties the field before the request leaves.
- **What it replaces:** a request names the version it replaces, 0 for a value
  never set; another version set is `409`. The page names the version it showed
  when somebody turned to the secret, not one that came up while they typed.
  After a `409` it reads the list again and offers a second button for the
  version that is there now.
- **What is set:** the list has, per secret that the running release asks for,
  its name and reason, the version, and the time since when it is set; no
  time means that there is no value. Nothing else is passed on, whatever the
  platform adds.
- **A platform without the list:** its session names no permission
  `secrets.list`, so the page does not ask. If the page asks all the same, a
  platform that does not know the op answers `invalid`, and the route `501`.
  In both cases, and when the list fails, the page says that it cannot tell
  what is set; the person types the name and, after a `409`, the version.
- **What the tab keeps** (`web/src/lib/secret-log.ts`): the place, the version
  and the outcome of what was sent, never the value. It is in memory only, for
  one person in one organisation. So an outcome that comes after somebody left
  the page, or beside a session that expired, is still shown. A sign-out, in
  any tab, and a session of somebody else drop it.
- **A value is sent once.** The answer says what happened to the value:

| Answer | The value |
|---|---|
| `200` | set, as the `version` in the answer |
| `400`, `401`, `403`, `404`, `409`, `413`, `429` | not set |
| `424` | not set: the session could not be checked, so the value never left the server. In the log it is an `info` line, not an `error` |
| `501` | not set: nobody serves the capability, or it is not granted |
| no answer, `500`, `502`, `503`, `504` | not known: the page says so and does not send it again by itself |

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
  under the browser's 10 s and the server's 12 s for a handler. Joined calls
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
yet (Kosten, Team, KI-Modelle, the project tabs Sicherheit, Docs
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
  on the device). The server decides what a role reads: a customer's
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
  and offers Rückgängig, and brings it back when the server refuses.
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
- **At rest** (`src/lib/rest.ts`): an app without a replica because nobody
  asks for it is healthy and says "schläft", in the colour of "gesund", and
  its tile says that the next request starts it; while that happens it says
  "wacht auf". "aus" is one that somebody switched off. A project sleeps
  when its prod does, also while dev wakes. A fault beside it wins. An app
  whose state the platform cannot tell says "Zustand gerade nicht bekannt".
- **A static website** is an app whose environments carry a release
  (`site`) in place of an image: the same tile with commit, ref and address,
  without a digest; its card names what prod serves and links the address.
  The deploy history names images, so it has none for a website and says so.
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

**Scenarios.** `fixtures/api/v1/<scenario>/` holds what the server
answers, one file per route (`<route>.json`, `<route>.<id>.json` for one
id). `default` is the golden set the Rust types round-trip; `demo` is a
whole organisation, Nordwerk, made from the console protocol's `demo`
scenario: its session (Mara, owner and platform admin), the platform and
three apps, Offen, the channels and their messages. In the `demo` mode of
Vite (`bun run --cwd web dev:ui`, `bun run --cwd web build:demo`)
`src/dev/fixture-fetch.ts` answers `/api/v1` in the page from a scenario,
`?scenario=<name>` picks one, `demo` is the default; it keeps what you do
(an Offen action and its Rückgängig, a sent message, a read mark) until
the page reloads, and moves the pulse as the server would, so a second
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

- Rename the crate in `Cargo.toml`, among the wrappers of `deny.toml`'s
  `bans.deny` (cargo-deny refuses `hyper`, `axum` and the rest under a
  parent it does not list) and in `Containerfile` (`BIN`) together, and
  name your hosts in `app.toml`. A copy the harness's `new-app` makes has
  the new name in all three already, and `kit.lock` records it;
  `deny.toml` is protected, so renamed by hand it is a change `lf-kit
  verify` reports.
- A directory of `scripts/portal-alone.ts` needs neither of the next two
  steps, only `bun install` at its root. That fails if a `package.json`
  further up lists the directory in its `workspaces`: leave it out there.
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
  put your name and mark in `src/brand.ts`. A logo of your own is a square
  picture in `web/public/`, named there as `{ file: '/logo.svg' }`; for the
  browser's tab add `<link rel="icon" href="/logo.svg" />` to
  `web/index.html`, and change its `<title>`.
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
  The server serves `index.html` for every path without a file
  extension, so keep ids free of a final `.ext`.
