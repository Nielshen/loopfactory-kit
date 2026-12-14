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

## What is built

- **Navigation:** Chat · Projekte, "Suchen oder Agent fragen" (⌘K, opens the
  direct chat with the dev-agent), the gear for Verwaltung (Kosten, Secrets,
  Team & Zugriff). There is no Home: the console starts in Chat. On a phone
  the navigation collapses to icons.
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
- **Stubs:** the Verwaltung pages; the architecture diagram and the
  presentation and video previews are placeholders with the real layout and navigation.

## Data

Screens read only the types in `src/data/contracts.ts` (open items,
channels and messages, drafts, projects, environments, versions and
the project tabs) through a
`ConsoleSource`; writes (`act`, `respond`, `send`, `shareWithAll`) go through it too, so the
source decides what an answer changes. `src/data/mock.ts` is a source over
fictitious data; write one on NATS, Flux or the platform APIs and pass it to
`<SourceProvider>` in `src/main.tsx`.

## After copying

- Replace `"@loopfactory/tokens": "workspace:*"` with a pinned version.
- Restyle by overriding token variables after the import in `src/index.css`.
- Add shadcn/ui components with its CLI (`components.json` is set up).
- Routing is a tiny hash router in `src/router.ts`; swap it for a router
  when the portal grows.
