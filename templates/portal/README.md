# Portal template: the Loopfactory console

A Vite + React + TypeScript (strict) starter for a customer's console, built
from the console prototype round 5 in the colour direction Loop-Teal.
Tailwind CSS and shadcn/ui sit on `@loopfactory/tokens`, so every colour
comes from the shared token names. **Copy it, then own it:** change
anything, nothing here is a dependency.

## Run

```sh
bun install          # in the kit's root (the template is a workspace there)
cd templates/portal
bun run dev          # http://localhost:5173
bun test             # component and a11y tests (happy-dom, axe-core)
bun run build
```

## What is built

- **Navigation:** Home · Chat · Apps, "Frag den Agenten" (⌘K), the gear
  for Verwaltung (Kosten, Secrets, Team & Zugriff, Plattform for admins).
- **Home, the inbox:** "Bei mir" cards (change with demo, sandbox and CI;
  extension request; access review; call transcript) with the main action,
  ✓ Erledigt, → Issue and Ignorieren plus an undo toast; "Bei anderen" rows
  with the chip of who has the ball (agents in the agent colours); the
  reading pane; the digest; the agents; an app filter; costs as one number.
- **Apps:** one card per app (sandboxes, dev, prod, jump links ↗), and the
  app's **Überblick**: the header with "Fassung ▾" (the version picker; the
  other tabs follow it) and the environment tiles Sandboxen → dev → prod
  (commit, age, change, branch, who rolled it out, sandbox expiry, commits
  behind dev).
- **Stubs:** Chat, the app tabs Monitoring, Docs, Architektur and Galerie,
  and the Verwaltung pages.

## Data

Screens read only the types in `src/data/contracts.ts` (ball items, apps,
environments, versions) through a `ConsoleSource`. `src/data/mock.ts` is a
source over fictitious data; write one on NATS, Flux or the platform APIs
and pass it to `<SourceProvider>` in `src/main.tsx`.

## After copying

- Replace `"@loopfactory/tokens": "workspace:*"` with a pinned version.
- Restyle by overriding token variables after the import in `src/index.css`.
- Add shadcn/ui components with its CLI (`components.json` is set up).
- Routing is a tiny hash router in `src/router.ts`; swap it for a router
  when the portal grows.
