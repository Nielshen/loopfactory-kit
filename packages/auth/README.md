# @loopfactory/auth

People sign in to your app at an OpenID Connect issuer, and your server
learns who asks. The app holds no password and no client secret, the browser
holds one cookie, and no token of the issuer is stored anywhere.

**Why it is a package:** it is security-relevant. What a sign-in must check
before it lets somebody in, and which page may act with a signed-in user's
cookie, has to hold the same way for every app. The pages around it are
yours; this package has no screen but two sentences and a link.

For any issuer that speaks OpenID Connect, signs with RS256 and lets a client
prove itself with a key (`private_key_jwt`), Zitadel for one. Pre-release and
optional, like every package in this kit.

## Setup

1. **Database:** take [`migrations/0001_auth.sql`](migrations/0001_auth.sql)
   as your next migration, under your next number. It makes `auth_sign_ins`
   and `auth_sessions` in the app's own schema.
2. **Configuration:** on the platform, `[login]` in `app.toml` is to set it
   ([`packages/manifest`](../manifest/README.md)); the platform refuses the
   field until it does. Elsewhere, fill in
   [`auth.env.example`](auth.env.example) and register at the issuer, for each
   host: return address `https://<host>/auth/callback`, address after signing
   out `https://<host>/`.
3. **Server:** let the package answer first, then ask it who is there.

```ts
import { AuthError, authConfigFromEnv, createAuth } from "@loopfactory/auth";

const auth = createAuth({
  config: authConfigFromEnv(process.env, { idleMinutes: 30 }), // shorter than 60 and 12 h, or neither
  sql: db,                                                     // query(text, params) and transaction(run)
  onEvent: (event) => console.log(JSON.stringify(event)),      // no token, no code, no key in it
});

async function handle(request: Request): Promise<Response> {
  const answer = await auth.handle(request); // /auth/login, /auth/callback, /auth/logout
  if (answer !== undefined) return answer;
  try {
    const session = await auth.requireRole(request, "member", "owner");
    return Response.json({ hello: session.user.name });
  } catch (error) {
    if (error instanceof AuthError) return error.response(); // 401 or 403
    throw error;
  }
}
```

4. **Pages:** send a user without a session to
   `/auth/login?return_to=/items`, a path of your app. Sign out with a form:

```html
<form method="post" action="/auth/logout"><button>Sign out</button></form>
```

5. **After a sign-out** the browser's Back button must not show the last page. That
   needs both: send private pages and data with `cache-control: private, no-store`,
   for the answers a browser keeps, and call this in the script of every page that
   shows something private, for the page it keeps in memory as it was left:

```ts
import { neverFromHistory } from "@loopfactory/auth/browser";

neverFromHistory(); // hidden when it is left, loaded anew when the browser had kept it
```

   Its price: Back always loads such a page anew, so a half-filled form and the place
   on the page are lost, for a signed-in user too.

| | |
|---|---|
| `handle(request)` | the three addresses; nothing for any other path |
| `session(request)` | `user` (`id`, `name`), `organisation`, `roles`, `how`, `signedInAt`; or nothing |
| `requireRole(request, ...roles)` | the session if it has one of the roles, else `AuthError` |
| `signOut(request)` | what `POST /auth/logout` does |
| `endSessionsOf(userId)` | ends all sessions of a user, after you removed them for instance |

`failurePage` in the options replaces the page of a failed sign-in, for your
own words and language.

## What it holds

- **The sign-in ends in the browser that began it.** `state`, `nonce` and the
  PKCE verifier are made per attempt and kept for ten minutes. The callback
  takes them once, whatever comes of it. Several tabs can sign in side by side.
- **The ID token is checked in full:** RS256 with a key the issuer
  publishes (one it took back is gone here after ten minutes), `iss`, `aud`, `azp`, `exp`, `iat`, `nonce`, with 60 s between the clocks.
- **Whose users come in** is checked here too, not only at the issuer: with
  `OIDC_PROJECT` and `OIDC_ORGANISATION` only users of that organisation who
  hold a role in that project (Zitadel's claims). With any other issuer there
  are no roles, and `OIDC_ANY_USER=true` says that everybody it knows may in.
- **A session** ends after 60 minutes without a request and 12 hours in all. An
  app can only shorten both. It ends too when the configuration names another
  issuer, client, project or organisation. Each sign-in makes a new one and ends the one this
  browser had.
- **The cookie** is `__Host-session`: `HttpOnly`, `Secure`, `SameSite=Lax`, a
  random value whose SHA-256 is all the database has. Its name counts only
  letter by letter, and one that stands there twice counts as none.
- **No foreign page acts for the user.** A page under the same parent domain is
  same-site, so its requests carry the cookie. With the cookie, everything but
  `GET`, `HEAD` and `OPTIONS`, and opening a WebSocket, therefore needs the
  `Origin` of exactly the host it came to; `session` throws otherwise. So a
  `GET` must not change anything.
- **The host** is one of `AUTH_HOSTS`, and the `Host` header only chooses which.
- **The sign-out** ends the session in the database, takes the cookie away and tells
  the browser to drop the answers it kept (`Clear-Site-Data: "cache"`). What the app
  stored there itself stays; to have it dropped too, set the header on the answer of
  `signOut(request)` to `"cache", "storage"`.
- **The client's key** is read again at each sign-in, so a new one needs no
  restart. While the file is unusable, the last good key serves.

**What no server can prevent:** a browser can keep a page in memory as it was left and
show it again without a request, so neither the ended session nor a header of the
sign-out reaches it. Tried with Chrome 159: a page sent with `no-cache` came back
with its data after the sign-out, `Clear-Site-Data` or not. With `no-store` it did
not, nor with `neverFromHistory` and the `Clear-Site-Data` of the sign-out together.
Safari and Firefox are not tried. And:

- Another tab or window that is open goes on showing what it has loaded, until it is
  loaded anew or its own script reacts to the 401 of a request.
- What the page itself stored (`localStorage`, `IndexedDB`, a service worker's
  cache), a download or a printout stays. Clear what the page stored before you sign out.
- Without JavaScript only `no-store` is left, which a browser may read in its own way.

On a shared computer the last step is to close the browser.

Good to know:

- A page with a form needs a `referrer-policy` that lets the browser name its
  own origin, such as `same-origin`: with `no-referrer` it sends `Origin: null`
  and is refused. `fetch` is not affected.
- `/auth/login` writes a small row before anybody is known. Limit how often one
  address may ask for it, in front of the app.
- Chrome and Firefox take the cookies on `http://localhost`, Safari does not.

## Not here yet

- **Roles and removals reach an open session late:** they are as of the
  sign-in. Until it renews them at the issuer, somebody whose access was taken
  away stays in for up to 12 hours. `endSessionsOf` ends that with the next request.
- **An open WebSocket** is asked for its session once, when it opens. Close a
  user's yourself when you end their sessions.
- **Bearer tokens:** apps on a phone, routines and agents.

## Why no JOSE library

`node:crypto` signs and verifies RS256 and reads the issuer's keys (JWK). With
one algorithm, what a library would add is splitting a token at two dots, and
with it every algorithm and form this package must refuse. That part is
[`src/jwt.ts`](src/jwt.ts), and the tests hold the forgeries against it.

## Tests of your app

`@loopfactory/auth/testing` has `FakeIssuer`, an OpenID provider in the same
process: pass its `fetch` to `createAuth`, its `newClientKey()` as the key file,
and let a user in with `signIn(authorizeUrl, { sub: "alice" })`, which answers
the address the browser goes to next.

## End-user accounts in Postgres (`createOwnAuth`)

For a SaaS app's own end-users (where you do not want every customer's end-user
stored in Zitadel), apply both `migrations/0001_auth.sql` and
`migrations/0002_own_users.sql` and use `createOwnAuth({ config: { hosts }, sql })`:

- **Argon2id passwords** via `Bun.password`, two at once at most (each takes
  64 MiB), with 32 more waiting. Beyond that `register`, `authenticate` and
  `resetPassword` throw an `AuthError` with `status` 503 and code `busy`: answer
  with its `response()`. `authenticate` hashes for an unknown email too, so its
  time tells little about who has an account.
- **Same hardened sessions:** reuses `auth_sessions`, `__Host-session` cookies
  (`HttpOnly; Secure; SameSite=Lax`) and strict `Origin` / `Sec-Fetch-Site`
  CSRF checks on unsafe methods, isolated from OIDC team sessions via a
  distinct `admission` digest.
- **Single-use hashed tokens:** `issueToken` / `consumeToken` / `resetPassword`
  / `verifyEmail` store only the SHA-256 hex digest with TTL; password reset
  and `disableUser` atomically revoke all active sessions and tokens.
- **A reset beats a sign-in under way.** `createSession` gives nothing if the
  password was changed or the account disabled since `authenticate` or
  `consumeToken` gave the user: answer as to a wrong password.
- **Roles count as they are now.** `session` reads them from `auth_users` at
  each request.
- **A password only for a verified email.** `authenticate` gives nothing before
  `verifyEmail`, or a reset by mail, which verifies too. So does a `magic` token,
  and it drops the password and the sessions of an account that was unverified
  until then: somebody else may have made it. An app that sends no mail sets
  `sendsMail: false` in the config.
- **Zero lock-in:** every end-user account, password hash and role lives in
  your app's Postgres and migrates 1:1 with a plain `pg_dump`.

What your app must do itself, for the package does not:

- **Limit the attempts.** Nothing here counts failed sign-ins, registrations or
  mails sent. Without a limit per address and per account anybody can guess
  passwords, and keep the places for a hash taken, so that nobody else signs in.
- **Give the same answer for known and unknown emails.** `register` says
  `email_taken` and `issueToken` gives nothing for an unknown one: show neither,
  and send the mail after the answer.
- **Open no session for a user fresh from `register`,** whose email nobody has
  verified. Somebody may have registered another person's address.
- **For an address that is registered already, mail a `reset` token,** not a
  `verify` one: verifying makes the password good that somebody else may have
  set.
- **Pass `register` its roles as the second argument,** never from the request.
