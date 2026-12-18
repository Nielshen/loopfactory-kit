# `web/src/api`: the client and its decoders

| File | What |
|---|---|
| `client.ts` | the one fetch client, the only file that calls `fetch` (see its header) |
| `guards.ts` | a decoder per answer of `/api/v1`, and `decode()` |
| `routes.ts` | the route map: method, path, decoder, query and body type per route; hand-written until K22 generates it, held to `routes.snapshot.json` by `routes.test.ts` |
| `errors.ts` | the error codes the client reports; their sentences are in `text/de.ts` |
| `cache.ts` | the resource cache: keys, stale-while-revalidate, dedupe, optimistic patches, structural sharing (see its header) |
| `pulse.ts` | the pulse poller, which invalidates what changed, and the helpers screens read off it |
| `use-resource.ts` | `useResource(key, loader)` and `usePulse(poller)`, the only way a screen reads data |
| `gen/` | generated from `crates/api`; never edited |

## The rule for values: a new enum value is additive in v1

Within `/api/v1` the component may add a field, and a value to an enum.
An open tab of the previous build must keep working, so every client maps
an unknown value to a fallback or drops what carries it:

| What is unknown | What the client does |
|---|---|
| a field | leaves it out of the decoded value |
| a value of an enum that is only shown | its fallback: health `unknown`, severity `warn`, alert state `pending`, deploy outcome `progressing`, section `stale`, actor kind `agent`, channel kind `general`, environment kind `sandbox`, project kind `app`, intent state `pending` |
| a value that decides what an element is or may do: a tagged union's `type`, an Offen reason or task kind, a panel's name or unit | drops the element from its list; an alert keeps itself and loses an unknown panel |
| an action in an item's `actions`, a role in `roles` | drops that value; an unknown role grants nothing |
| any of these in a single answer with no list (the reply of `chat.send`) | refuses the answer as `malformed` |
| an error code | refuses the envelope; the client falls back to the HTTP status |

Every fallback and drop is a `Note` (path, kind, value). The client raises
`unknown` with the notes of an answer, so nothing is dropped silently;
`client.test.ts` fails on a note no test asked for.

Never tolerated: an own key `__proto__`, `constructor` or `prototype`
anywhere in the body, under unknown fields too (the whole body is scanned
once before decoding); a missing required field; a wrong type; `null`
where the type has none; a count that is not a whole number from 0 to
2^32 - 1. An interval under 1 s (`pollMs`, the poll hints) is raised to
1 s and noted.

## The cache and the pulse

- The cache is cleared on `session-expired` (`connect(cache, client)`), on
  logout (`logout(client, cache)`), and when a `session` answer names
  another user than the last one; that last case reloads what the screens
  watch at once. A clear also drops the last pulse, its cursor and `ETag`,
  and cancels the pulse in flight.
- `refreshOnFocus(cache, window)` reloads the session on every window
  `focus`, so a sign-in as someone else in another tab clears this tab's
  cache when the user returns to it (`cache.test.ts`, "window focus";
  `shell.test.tsx`, "The session in another tab").
- After a clear, the first pulse that succeeds (a sign-in again, in this
  tab or another) invalidates every resource, so the screens the clear
  left `loading` load again (`pulse.test.ts`, "a 401, a sign-in
  elsewhere").
- A screen never polls. The pulse invalidates `offen` on `offen.rev`,
  `glance` on `revs.glance`, `projects` and every path below it on
  `revs.projects`, and `chat/channels` when a channel's entry changed. The
  open channel reads `messages?after=` itself when its `lastSeq` moved.
- The Offen badge: `pulse.offen` also counts items this build drops from
  the list as unknown. Show `offenBadge(pulse.offen, offenSnapshot)`: the
  decoded list's counts while that list is complete and `ready`, else the
  pulse's.
- The read mark, settled in the protocol: a chat page read with `after`
  (or the newest page) always carries `nextCursor`, the sequence of the
  newest message the component included (`MessagePage` in
  `crates/api/src/chat.rs`, held by `crates/api/tests/fixtures.rs`). So
  `PUT …/read` takes `readMark(page)`, never the last message shown, which
  may come before a dropped one (`pulse.test.ts`, "the protocol's
  nextCursor").
- `useResource`'s `stale` means the value is behind the server and nothing
  is reloading it, or the last reload failed (`error` says why). A reload
  after an invalidation is quiet: the state stays `ready`.
- A write that got no answer (status 0) is rolled back and its resource
  reloaded, since the component may have applied it.
- A loader's value becomes the cache's: structural sharing never changes
  it, but the loader must not either.

## Casts

No `as` in `api/` except `as const`, and one in `guards.ts`'s `obj()`,
where every key of the type was decoded by its own decoder.
