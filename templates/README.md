# Templates and examples

Everything opinionated lives here, not in packages: pages, flows, starters
and the standard console modules. An agent copies a template into the
customer's repository and adapts it; from then on the customer owns the
copy and changes it freely. Templates are examples of good practice, never
dependencies.

| Path | What |
|---|---|
| `portal/` | the Loopfactory console (Vite, React, Tailwind, shadcn/ui on `@loopfactory/tokens`) with mock data |
| `wasm-app/` | a tenant app as a wasmCloud 2 Rust component: `wasi:http` with an embedded React frontend, config, NATS request/reply and key-value behind thin adapters |
