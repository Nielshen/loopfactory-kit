# @loopfactory/console-protocol

The protocol between a console component and the platform's capabilities
`identity`, `delivery` and `insight`, version 1: wire types, NATS subjects
and headers, error codes, the op list, the permission table, guards, and a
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
Unknown request fields are refused. A reply is exactly one of:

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
  100 at most) and answer `nextCursor`, absent on the last page.
- **Times** are RFC 3339 in UTC. **Ids, revisions and cursors** are
  strings. **No integer** is larger than 2^32 - 1. **Optional fields** are
  absent, never `null`; `null` appears only as a gap in a panel's
  `values`.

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
| `<cap>.intent.create`, `<cap>.intent.status` | intent | **reserved** for writes through the platform's confirm page; not served, refused for everyone |

An environment is named by `name`, unique within its project (`dev`,
`prod`, a sandbox's name); requests take it as `env`. A workload's state
is masked to `{ready, reason}` with a kebab-case reason code; the
cluster's own message text never leaves the platform. `Version.digest` is
always there; `commit` and `title` only when the image carries the
annotations, so a tile can say it shows a digest only.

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
| `lesen` | `default` as a reader: owner tasks are `forbidden` |
| `degraded-insight` | `default` with insight timing out |
| `degraded-delivery` | `default` with no responder for delivery |
| `identity-down` | `default` with no responder for identity |
| `slow` | `default`, every answer after 2 s |
| `malformed` | replies that break the protocol |
| `expired` | `default` after the session ended: every op that needs a session answers `unauthenticated` |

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
  only in `malformed`; `raw` then may hold bytes that are not JSON. Guards
  must refuse every such reply, and a contract test that round-trips
  replies through typed structs skips them.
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
  malformed passes `guardReply`; every malformed one is refused, and
  `malformed` has one for every op.
- A session's `permissions` equal `permissionsFor(roles)`. A read op's
  reply is `forbidden` for an account exactly when the table refuses its
  roles. Only accounts with `console.platform.view` see the platform's
  project.
- **No real names:** every URL, host name and e-mail address is under a
  name reserved for documentation (`.test`, `.example`, `.invalid`,
  `.localhost`, `example.com`, `example.net`, `example.org`), every IPv4
  address in a documentation range, and organisations are the made-up
  ones. A private consumer adds its own deny list through
  `LF_FIXTURE_DENY` (comma-separated); the list itself is never committed
  here.

## Using it from Rust

Read the JSON files from a pinned copy of this package: map each
`request` and `reply` of every exchange not marked malformed into the
typed structs, serialise back and compare, so a field a struct drops
shows up. Keep the error code enum equal to `ops.v1.json`'s `errors` and
the op list equal to its `ops`.

## Using it from a capability server

Parse the subject with `parseExportSubject`, check the caller's account
and session, then `allowed(id, session.roles)`: deny by default. Answer
each scenario's requests with exactly its replies in the server's
contract tests.
