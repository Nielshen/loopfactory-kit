# Portal template: the Loopfactory console

A Vite + React + TypeScript (strict) starter for a customer's console, built
from the console prototypes (rounds 7 to 9, "chat is the centre") in the
colour direction Loop-Teal. Tailwind CSS and shadcn/ui sit on
`@loopfactory/tokens`, so every colour comes from the shared token names.
**Copy it, then own it:** change anything, nothing here is a dependency.

## Run

```sh
bun install          # in the kit's root (the template is a workspace there)
cd templates/portal
bun run dev          # http://localhost:5173
bun run test         # component and a11y tests (happy-dom, axe-core), then the server's
bun run server       # the sign-in server, see "Sign-in with Zitadel"
bun run build
```

Open `http://localhost:5173/?als=jonas` or `?als=lea` to see the console as
another sample account, or switch in the account menu.

## Sign-in with Zitadel

The login screens (`src/login/`) are the console's own, in its look, on
Zitadel's Session API v2: sign-in with a password or a passkey, TOTP as the
second factor (set up on the spot where the login policy forces one),
sign-up where the policy allows it (the person then confirms the address
from the email and signs in), a passkey offered once after a password
sign-in, and password reset by email. They follow the flows of Zitadel's Login V2
without copying it.

How it fits together:

- The console's server (`server/`, Bun, no dependencies) is an OIDC client
  of Zitadel (code flow with PKCE and a client secret) and the login's
  backend. `GET /auth/signin` sends the browser to Zitadel; Zitadel sends it
  to `<origin>/login?authRequest=…` (the client's login base URI); the
  screens walk through the steps under `POST /auth/login/*`; the server
  finishes the auth request with the checked session, and Zitadel returns
  the browser to `/auth/callback`, where the server opens the console
  session.
- Every secret stays on the server: the client secret, the login service
  user's token (instance role `IAM_LOGIN_CLIENT`, which may act on every
  account) and Zitadel's session tokens. The browser holds only opaque
  HttpOnly cookies. Because the service user may do anything, the server
  checks each step against what the person has proven (`server/login.ts`):
  a TOTP is added only after the password and only to an account without a
  second factor or passkey, a passkey only by a fully signed-in person, and
  either only for an account with a verified email address (so a sign-up
  for someone else's address gets no factor); sign-up only when the policy
  allows it, and it does not sign in; a password reset answers the same
  whether the name exists or not.
- Writes are accepted only as JSON from the console's own origin. The
  built console is served with a strict content security policy
  (`server/main.ts`). Sessions live in memory: one replica, until a shared
  store replaces `server/store.ts`.

Run it against a Zitadel:

1. In Zitadel: an OIDC web app with a client secret, redirect URI
   `http://localhost:5173/auth/callback`, post-logout URI
   `http://localhost:5173/`, development mode (plain http on localhost),
   and Login V2 with base URI `http://localhost:5173`. A machine user with
   the instance role `IAM_LOGIN_CLIENT` and a personal access token.
2. `cp .env.example .env.local` and fill it in (`.env.local` is ignored by
   git; never commit real values).
3. `bun run server` (port 5174) and `bun run dev`; open
   `http://localhost:5173`. Vite forwards `/auth` to the server.

Passkeys use the console's host as relying party, so the passkey of
`localhost` is not the passkey of the deployed console; Zitadel may need
the console's host among the instance's trusted domains for them. Password
reset and the sign-up email need SMTP in Zitadel. Set
`ZITADEL_SIGNUP_ORG_ID` where sign-up is on, so new people land in the
intended organization. The policy in force is the account's
organization's (forced MFA there holds even where the instance does not
force it).

Known limits: one sign-in per browser at a time (a second `/login` tab
takes over the first one's flow); wrong answers count five per flow and,
for second-factor codes, ten per account in 15 minutes on this server;
switch on Zitadel's lockout policy (password and code attempts, off by
default) for the limit per account in Zitadel itself; after a TOTP set up on the
spot, the session carries the password check only (the TOTP check follows
on the next sign-in).

Not built yet: the email verification screen (Zitadel's email carries the
code; until the screen exists, an admin or Zitadel's own page verifies), other second factors (U2F, OTP by SMS or email:
accounts with one are told so), external identity providers, a QR code for
the TOTP key (the key and an `otpauth:` link are shown), per-customer
branding of the login.

## What is built

- **Navigation:** Chat · Projekte plus whatever is switched on in
  `src/navigation.ts` (the sample switches on "Bestellungen", an extension of
  the app Shop), "Suchen oder Agent fragen" (⌘K or Ctrl+K, opens the direct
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
`InsightSource` (monitoring, security, costs) and `RepositorySource` (docs
and architecture). `src/data/mock.ts` is a source over fictitious data with
three sample accounts; write one on the platform APIs and render
`<SourceProvider source={…}><Console /></SourceProvider>` in `src/main.tsx`
instead of `<MockConsole>`.

## After copying

- Replace `"@loopfactory/tokens": "workspace:*"` with a pinned version.
- Restyle by overriding token variables after the import in `src/index.css`;
  put your name and mark in `src/brand.ts`.
- Switch modules and extensions on or off in `src/navigation.ts`.
- Add shadcn/ui components with its CLI (`components.json` is set up).
- Routing is a tiny hash router in `src/router.ts`; swap it for a router
  when the portal grows.
