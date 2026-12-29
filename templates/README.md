# Templates and examples

Everything opinionated lives here, not in packages: pages, flows, starters
and the standard console modules. An agent copies a template into the
customer's repository and adapts it; from then on the customer owns the
copy and changes it freely. Templates are examples of good practice, never
dependencies.

Before you change one, read [Fast apps](../docs/fast-apps.md): ten short rules
with measured figures.

| Path | What |
|---|---|
| `bun-app/` | a CRUD app in TypeScript on Bun with one runtime package: Postgres with migrations, endpoints with one schema for server and typed client, outgoing HTTP to the hosts in `app.toml`, its built pages from its own pod with a strict content security policy, jobs on a schedule, tests on PGlite without Docker, open requests finished on `SIGTERM`, a non-root image for a read-only root file system |
| `landing-page/` | a small website from its own pod on Bun, without a runtime package: German and English pages with imprint and privacy to fill in, the name and all that belongs to it in one file, closed to search engines and without a host until one switch opens it, compressed at the build, with the canonical address, preview data, sitemap and `robots.txt` made from the host in `app.toml` |
| `static-site/` | a static site without pods (`kind = "static"`): Bun bundles the pages into the directory `app.toml` names, with content-hashed files in `assets/`; it refuses foreign scripts, styles and fonts, missing `alt` texts and pages over their size budget |
| `portal/` | the Loopfactory console as a native Rust server in a container (`hyper` and `axum`, `async-nats`, non-root, read-only root file system) that serves its embedded UI (Vite, React, Tailwind, shadcn/ui on `@loopfactory/tokens`, mock data for now) and reserves `/api` |
| `wasm-app/` | a tenant app as a wasmCloud 2 Rust component: `wasi:http` with an embedded React frontend, config, NATS request/reply and key-value behind thin adapters |
