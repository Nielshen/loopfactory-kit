# @loopfactory/console-protocol

The protocol between a console component and the platform's capabilities
`identity`, `delivery`, `insight` and `secrets`, version 1: wire types, NATS
subjects and headers, error codes, the op list, the permission table, guards, and a
catalogue of test scenarios.

**Why it is a package:** three parties speak this protocol and must not
drift apart. The component (Rust) calls it, the web reads what the
component composes from it, and the platform's capability servers answer
it. All three read the same JSON files in `v1/`, so a change on one side
fails the other two before anything is deployed.

Pre-release and optional, like every package in this kit.

## What is in it

| Path | What | Read by |
|---|---|---|
| [`v1/ops.v1.json`](v1/ops.v1.json) | every op with its kind, flags and type names; subjects, headers, the error codes with their HTTP status, page limits, the reply deadline | Rust, TypeScript, the capability servers |
| [`v1/permissions.v1.json`](v1/permissions.v1.json) | who may use each op and each console action | the capability servers (enforce), the component and the web (hide) |
| [`v1/scenarios/`](v1/scenarios) | named worlds as golden JSON: the exchanges each op answers in each world | contract tests on all three sides, the fake capabilities |
| `src/types.ts` | the wire types | TypeScript |
| `src/subjects.ts` | building and strictly parsing subjects | the capability kernel, the fake capabilities |
| `src/guards.ts` | hand-written guards for every request and reply | the web, the fakes, tests |
| `src/ops.ts` | the op list and `allowed(id, roles)` | everyone |
| `src/scenarios.ts` | loading the catalogue and answering a call like a fake | tests and the fake capabilities (Bun or Node; not for the browser) |
| `src/scan.ts` | the scan that keeps real names out of the fixtures | tests |
| `src/fake/` | the fake capabilities: a NATS responder that answers each session from its scenario, with faults, and a login page in place of Zitadel (see below) | local runs and smoke tests of a console; never a product build |

```ts
import { guardReply, localSubject, allowed, HEADERS } from "@loopfactory/console-protocol";
import { loadScenario, answer } from "@loopfactory/console-protocol/scenarios";
```

## Versions

- **The wire major is `v1`.** It is in every subject and every file name.
  Within v1 only additions happen: a new op, a new optional request
  field, a new reply field. Removing or renaming a field, changing its
  type, or adding a value to an enum a client matches on is `v2`, served
  beside `v1`.
- **`revision`** in `ops.v1.json` counts the additions within v1. It
  starts at 1; every additive change raises it by one.

  | `revision` | Added |
  |---|---|
  | 1 | the first list of ops |
  | 2 | `Environment.site`, a static website's release; the reason codes `asleep` and `waking` |
  | 3 | the capability `secrets` with `secrets.set`, and the kind `write` |
  | 4 | `secrets.list` |

- **The package version** follows semver on top: an addition is a minor
  release, a fix a patch. A major release of the package means a new wire
  major and ships with its codemod.
- A capability answers a call on a retired major with the error code
  `gone`, never with silence. The platform serves a major for at least
  12 months after its successor (a proposal, not yet decided).

## Subjects and headers

```
the app publishes      lf.cap.<cap>.v1.<op>              e.g. lf.cap.identity.v1.session.get
a capability receives  lf.cap.<cap>.v1.<ns>.<app>.<op>   e.g. lf.cap.identity.v1.acme-dev.portal.session.get
an app imports         lf.cap.<cap>.v1.<ns>.<app>.>      mapped from lf.cap.<cap>.v1.>
a capability exports   lf.cap.<cap>.v1.*.*.>             its responders' queue group subscribes here
```

The app's account imports each capability under its local name, pinned to
`<ns>.<app>`; the server puts the pin in front of whatever the app
publishes. An app cannot drop or replace the pin, and a `*` or `>` it
appends arrives as a literal token. So `parseExportSubject` accepts only
`lf.cap.<cap>.v1.<ns>.<app>.<op>` with a known op of that capability,
and refuses anything else: an extra or empty token, a wildcard token,
another major, another capability's op. `<op>` may span tokens (`session.get`).

| Header | Value | When |
|---|---|---|
| `Lf-Session` | the opaque session handle from the cookie | every op with `session: true`; never in a subject, a log or a URL |
| `Lf-Request-Id` | the request's id | every call; it comes back in `error.requestId` |
| `Lf-User-Initiated` | `1` | a call a person caused; only such calls extend the session's idle time, so a pulse does not |

`replyWithinMs` (2500) is how long a caller waits for one reply.

## Requests and replies

A request body is always a JSON object, `{}` when an op takes nothing.
Unknown request fields are refused. The keys `__proto__`, `constructor`
and `prototype` are refused in requests and replies alike, at any level,
so no body can change an object's prototype when a consumer merges it. A reply is exactly one of:

```jsonc
{ "rev": "41", "value": { … } }            // a value; rev exactly on read ops
{ "rev": "41", "notModified": true }       // a read op whose ifRev is still current
{ "error": { "code": "forbidden", "message": "…", "requestId": "…" } }
```

- **Read ops** (`kind: "read"`) take an optional `ifRev` and always answer
  with a `rev`. When `ifRev` equals the current `rev`, they answer
  `notModified`; the component turns that into `304`. Other ops neither
  take `ifRev` nor answer `rev`.
- **Unknown reply fields are ignored,** at every level, so the platform can
  add a field within v1.
- **Paged ops** take `after` (an opaque cursor) and `limit` (50 by default,
  100 at most) and answer `nextCursor`, absent on the last page. One
  exception, in the component's own API: a chat page read with `after`
  (and the newest page) always carries `nextCursor`, the sequence of the
  newest message it includes, so that a client moves its cursor and read
  mark past a message it drops as unknown (`MessagePage` in the portal's
  `crates/api/src/chat.rs`). This is additive under the tolerant-reader
  rule: an older client reads the field as it did.
- **Times** are RFC 3339 in UTC. **Ids, revisions and cursors** are
  strings. **No integer** is larger than 2^32 - 1. **Optional fields** are
  absent, never `null`; `null` appears only as a gap in a panel's
  `values`. Text fields are never blank.

### Error codes

| Code | HTTP status in the component | Meaning |
|---|---|---|
| `unauthenticated` | 401 | no valid session, or a sign-in that failed its checks |
| `forbidden` | 403 | the session's roles do not allow the op |
| `not-found` | 404 | no such thing, or one the caller may not know of |
| `invalid` | 400 | the request is wrong; `fields` names what |
| `conflict` | 409 | a state changed under the caller |
| `rate-limited` | 429 | too many calls; `retryAfterMs` says when to retry |
| `timeout` | 504 | a backend of the capability did not answer in time |
| `unavailable` | 503 | a backend of the capability is down |
| `internal` | 500 | anything else |
| `gone` | 410 | this protocol major is retired; the console is too old |

`message` is for logs and support; a client branches on `code` only.

## Ops

| Op | Kind | What |
|---|---|---|
| `identity.login.begin` | login | starts a sign-in; answers Zitadel's authorize URL and a login id for the short cookie |
| `identity.login.complete` | login | checks state, PKCE and nonce; answers the session handle and `returnTo` |
| `identity.session.get` | session | user, organisation, roles, `features`, `permissions`, lifetimes, `pollMs` |
| `identity.logout` | session | ends the session and the Zitadel session |
| `delivery.projects` | read | projects with their environments |
| `delivery.project` | read | one project; `not-found` for one the caller cannot see |
| `delivery.deployments` | read, paged | deploy history, newest first; by project, environment and `since` |
| `delivery.notices` | read | the platform's status and maintenance notices |
| `insight.monitoring` | read | the named panels of one environment over `1h`, `24h` or `7d`, with its open alerts |
| `insight.alerts` | read | pending and firing alerts, and those resolved in the last 24 hours |
| `insight.tasks` | read | owner tasks that are due (secrets to rotate by hand); never a secret value |
| `insight.health` | read | health per project and environment |
| `secrets.set` | write | sets a value of an app's own secret; answers its version, never the value |
| `secrets.list` | read | which of an app's own secrets are set, their version and since when; never a value |
| `<cap>.intent.create`, `<cap>.intent.status` | intent | **reserved** for writes through the platform's confirm page; not served, refused for everyone |

An environment is named by `name`, unique within its project (`dev`,
`prod`, a sandbox's name); requests take it as `env`. A workload's state
is masked to `{ready, reason}` with a kebab-case reason code; the
cluster's own message text never leaves the platform. `Version.digest` is
always there; `commit` and `title` only when the image carries the
annotations, so a tile can say it shows a digest only.

**Apps that scale to zero.** The reason codes are an open list; these tell
an app without replicas apart:

| `reason` | `ready` | `health` | Meaning |
|---|---|---|---|
| `asleep` | `true` | `ok` | nobody asks for it; the next request wakes it |
| `waking` | `false` | `unknown` | that request came, no replica is ready yet |
| `stopped` | `false` | `off` | switched off; a request does not wake it |

A failed start has the codes of any fault, with `health: "bad"`.

**Static websites** are projects of kind `app` whose environments carry
`site` (the release: commit, title, ref) in place of `version`, and no
replicas: they are `ready` with no reason while they are served. `url` is
their address. The deploy history has no entry for them, since
`Deployment.version` names an image.

**An older reader** meets nothing it refuses: `asleep` and `waking` are codes
in an open list beside a `ready` and a `health` it knows, and `site` is a
field it ignores. It shows a sleeping app as healthy and a website as a
healthy app without a version. That is why neither is a new `Health` or
`ProjectKind`: a reader matches on those, so a new value there is `v2`.
`src/revision-1.test.ts` holds every scenario to it.

### Setting a secret

`secrets.set` puts a value into an app's own secret, one of those `[secrets]`
in its `app.toml` names. It goes in only: no op reads one.

```jsonc
{ "project": "shop", "env": "prod", "name": "mail-key", "version": 3, "value": "…" }
{ "value": { "version": 4 } }
```

- **`version`** is the one the value replaces, `0` for one never set. When
  somebody else set it since, the answer is `conflict` and nothing is written.
  So a request that comes twice is set once. `secrets.list` tells the version
  that is set now.
- **`value`** is text of at most 32 KiB in UTF-8 (less where most of its
  characters need a `\` in JSON, since a capability may bound the whole body),
  not blank, and of all
  control characters has only tabs and line ends. A capability may drop one
  line end at the very end, which editors add and nobody means.
- **`not-found`** is an environment that is not the organisation's, or a name
  that the running release does not ask for. A capability that cannot tell the
  names sets it all the same and says so in its own documentation.
- **After `timeout`, `unavailable` or `internal`** the value may be set.
  A console says so and does not send it again by itself. Sending the same
  request again does no harm: if the first one went through, the answer is
  `conflict`.
- **Nobody repeats what was sent.** The guard's problems name a field and its
  rule, not the value and not the name of an unknown field, which may be the
  value in the wrong place. A console keeps the value out of every log line,
  error text, trace and cache. A capability answers the version alone, and its
  error messages say nothing of the value. `guardReply` ignores fields it does
  not know, as everywhere in v1, so a capability checks its own answer for this
  op strictly before it sends it.
- **`owner` and `admin` only.** `platform-admin` is left out on purpose: the
  organisation sets its own secrets.

### What is set

`secrets.list` answers for one app in one environment which secrets its
running release asks for, and which of them are set.

```jsonc
{ "project": "shop", "env": "prod" }
{ "rev": "…", "value": { "items": [
  { "name": "mail-key", "reason": "Sends the order confirmations.", "version": 3, "setAt": "2026-02-11T10:20:00Z" },
  { "name": "payment-key", "reason": "Takes the payments of the shop.", "version": 0 }
] } }
```

- **Never of the value:** not a part of it, not its length, not a hash, and
  nothing else the store keeps beside it. `guardReply` ignores fields it does
  not know, so a capability checks its own answer for this op strictly before
  it sends it, as for `secrets.set`.
- **`setAt`** is since when this version is set. Without it there is no value
  now. The `version` still counts then: a value that is gone keeps its number,
  and `secrets.set` has to name it.
- **`name` and `reason`** are what `[secrets]` in the app's `app.toml` says.
  The names come from the release that runs and not from the store, so one that
  nobody set is there, and one that no release asks for any more is not.
- **`not-found`** is an environment that is not the organisation's, or an app
  that does not run there.
- **`owner`, `admin` and `entwickler`.** Who builds an app sees what is
  missing, and only who administers the organisation sets it.
- **An older platform** does not know the op and answers `invalid`, as for
  any subject it does not serve, or nothing at all. A console says that it cannot tell what is set and goes on
  offering to set one.

A session lists `secrets.set` and `secrets.list` in its `permissions` by its roles alone. Whether
the console has the capability at all is for its `app.toml` and the platform's
grant to say; without them the call finds no responder.

## The permission table

`permissions.v1.json` holds one row per op and per console action:

```json
{ "id": "insight.tasks", "kind": "op", "access": "roles", "roles": ["owner", "admin", "platform-admin"], "scope": "org", "summary": "…" }
```

| `access` | Who |
|---|---|
| `public` | anyone, without a session (sign-in only) |
| `session` | any valid session, whatever its roles |
| `roles` | a valid session holding one of `roles` |
| `nobody` | no one (the reserved intent ops) |

- **Deny by default:** an id without a row is refused for everyone.
  `allowed(id, roles)` answers this; the capability kernel enforces it, the
  web hides what it refuses, and a test fails when an op has no row.
- **Roles** are Zitadel project roles of the organisation: `owner`,
  `admin`, `entwickler`, `lesen`; and `platform-admin`, which only the
  platform's own organisation has.
- **Console actions** are `console.<area>.<verb>`: `console.platform.view`
  (the platform's own project; delivery and insight leave it out for other
  roles), `console.chat.read`, `console.chat.send`, `console.chat.export`
  (owner only) and `console.offen.act` (done, ignore and undo on one's own
  items).
- **`scope`** is `org` everywhere. A role on one project only can follow as
  `project`, additively.
- `identity.session.get` lists the session's `permissions`:
  `permissionsFor(roles)`, every non-public id the roles allow, in the
  table's order.

## The scenario catalogue

| Scenario | World |
|---|---|
| `default` | Nordwerk, three apps, the owner signed in; two firing alerts and one resolved, one secret due |
| `demo` | the template's demo world with three accounts: owner and platform-admin, entwickler, lesen |
| `empty` | a new tenant: no apps, nothing open |
| `busy` | 60 apps, 400 open alerts and 100 tasks, 250 deploys over five pages |
| `lesen` | `default` as a reader: owner tasks and the secrets are `forbidden` |
| `degraded-insight` | `default` with insight timing out |
| `degraded-delivery` | `default` with no responder for delivery |
| `identity-down` | `default` with no responder for identity |
| `slow` | `default`, every answer after 2 s |
| `malformed` | replies that break the protocol |
| `expired` | `default` after the session ended: every op that needs a session answers `unauthenticated` |
| `asleep` | the default owner with four other projects: one asleep, one waking, one switched off, one static website; no alerts |

### Files

```
v1/scenarios/<name>/scenario.json        {"description": "…", "base": "default", "delayMs": 2000}
v1/scenarios/<name>/<cap>/<op>.json      {"fault": "timeout", "delayMs": 0, "exchanges": [ … ]}
```

- **`base`:** an op without a file in a scenario comes from its base. A
  base has no base of its own.
- **An op file** either names a `fault` (`timeout`: no reply in time;
  `no-responders`: nobody serves the subject) with no exchanges, or holds
  one or more exchanges.
- **An exchange** is `{session?, request?, reply}`:
  - `session`: only calls with this `Lf-Session` match; any session without it.
  - `request`: only calls whose body has every field named here with an
    equal value match (`ifRev` is ignored; extra fields are allowed). When
    present it is a complete, valid request. Any call without it.
  - `reply`: the reply body. `note` says why the exchange exists.
  - The first exchange that matches answers. When the call's `ifRev`
    equals the reply's `rev`, the answer is `{rev, notModified: true}`.
- **`malformed: true`** marks a reply that breaks the protocol on purpose,
  only in `malformed`; `raw` then may hold bytes that are not JSON. A
  malformed `reply` names the problem paths the guards must report in
  `expectProblems`, exactly, so it cannot pass the test through an
  incidental defect. A contract test that round-trips replies through
  typed structs skips malformed exchanges.
- **Sign-in in fixtures:** `login.complete` answers a fixture handle such
  as `fx-default-owner-0001`; `session.get` matches that handle by
  `session`. In `demo`, the code (`fx-code-mara`, `fx-code-jonas`,
  `fx-code-lea`) picks the account.
- **Time:** every fixture time is relative to `FIXTURE_NOW`,
  `2026-03-02T09:00:00Z`. Tests fix their clock to it.
- **Format:** canonical JSON, two-space indent, one trailing newline.

### What the tests hold the catalogue to

- Every scenario is complete for every served op, through its base.
- Every fixture request passes `guardRequest`; every reply not marked
  malformed passes `guardReply`; every malformed one is refused for
  exactly its `expectProblems`, and `malformed` has one for every op.
- Every account of a scenario gets an answer from every read and write op, so
  inheriting from a base cannot leave an account without one.
- A session's `permissions` equal `permissionsFor(roles)`. A read or write
  op's reply is `forbidden` for an account exactly when the table refuses its
  roles. Only accounts with `console.platform.view` see the platform's
  project.
- **No real names:** every URL, e-mail address and dotted name whose last
  label is a word is under a name reserved for documentation (`.test`,
  `.example`, `.invalid`, `.localhost`, `example.com`, `example.net`,
  `example.org`). That catches `.internal`, `.local`, `.svc` and any
  top-level name, listed or not. Op ids, action ids, subject templates
  and file names are exempt. Every IPv4 address is in a documentation
  range (RFC 5737), every IPv6 address in `2001:db8::/32` (RFC 3849), and
  organisations are the made-up ones. The scan is a pattern match over
  text, not a proof: a host name without a dot, or one written with
  spaces, passes it. A private consumer adds its own deny list through
  `LF_FIXTURE_DENY` (comma-separated); the list itself is never committed
  here.

## The fake capabilities

```ts
import { startFakeCapabilities } from "@loopfactory/console-protocol/fake";
const fake = await startFakeCapabilities({ nats: "127.0.0.1:4222", appOrigin: "http://127.0.0.1:8000" });
```

Or `bun src/fake/responder.ts --nats 127.0.0.1:4222 --app http://127.0.0.1:8000`.
It subscribes to `lf.cap.<cap>.v1.>` for each capability and accepts the
local and the export form of a subject. `identity.login.begin` answers an
authorize URL on its own login page (HTTPS on 127.0.0.1:8001 with a
self-signed certificate it makes with `openssl`, because the protocol
allows only `https` there). The page offers each scenario's accounts
(every sign-in its `login.complete` answers) and takes `?scenario=` and
`?fault=<capability or op>:<timeout|none|malformed|slow>` (for the
session's calls; the sign-in ops take none, a scenario such as
`identity-down` fails them); it redirects to
the app's `/auth/callback` with a one-time code. `login.complete` answers a
fresh handle bound to that scenario, account and faults; every later call
with it is answered from the scenario as the account's fixture session.

As the real kernel would: every request passes `guardRequest` or is
`invalid`; a session op without a handle it issued, or after the
session's 12 h or its idle 60 min (only a call with `Lf-User-Initiated: 1`
extends the idle time), is `unauthenticated`;
an error carries the call's `Lf-Request-Id`; a read whose `ifRev` is
current answers `notModified`; the fixture's own faults and delays apply.
Fixture times move to the present (`clock: "fixture"` keeps them).
`identity.logout` points at the page's `/logout`. `none` is sent as a
reply with NATS status `503`, which a client reads as "no responders".

It never ships: a console's build must hold none of it (the portal
template's `test/no-fake.ts`), and the package's browser entry does not
reach it. `src/fake/fake.test.ts` runs it against a stub NATS server.

## Using it from Rust

Read the JSON files from a pinned copy of this package: map each
`request` and `reply` of every exchange not marked malformed into the
typed structs, serialise back and compare, so a field a struct drops
shows up. Keep the error code enum equal to `ops.v1.json`'s `errors` and
the op list equal to its `ops`.

## Using it from a capability server

Parse the subject with `parseExportSubject`, check the caller's account
and session, then `allowed(id, session.roles)`: deny by default.

`allowed` trusts the session's roles and knows nothing of organisations.
So `identity` must never put `platform-admin` into a session whose
organisation is not the platform's own: that role opens
`console.platform.view`, and nothing else in this package stops it. Answer
each scenario's requests with exactly its replies in the server's
contract tests.
