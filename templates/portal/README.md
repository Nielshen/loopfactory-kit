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
bun test             # component and a11y tests (happy-dom, axe-core)
bun run build
```

Open `http://localhost:5173/?als=jonas` or `?als=lea` to see the console as
another sample account, or switch in the account menu.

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

- Replace `"@loopfactory/tokens": "workspace:*"` with a pinned version.
- Restyle by overriding token variables after the import in `src/index.css`;
  put your name and mark in `src/brand.ts`.
- Switch modules and extensions on or off in `src/navigation.ts`.
- Add shadcn/ui components with its CLI (`components.json` is set up).
- For Dateien: mount the files endpoints of `@loopfactory/files` in the
  portal's backend, set the bucket's CORS for the portal's origin (with
  `ETag` exposed), and give the source `files: createFilesClient()` and
  `uploader: createUppyUploader`. `bun test/files-server.ts` starts the
  endpoints on a fake store to try the page against.
- Routing is a tiny hash router in `src/router.ts`; swap it for a router
  when the portal grows.
