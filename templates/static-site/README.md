# static-site

Minimal pure static site / landing page starter with zero runtime
dependencies, zero pods, and zero idle cluster memory. Built assets in
`dist/` are deployed to object storage (S3) behind a CDN.

## What is inside

- `app.toml`: `kind = "static"` with `[static] dir = "dist", spa = true`.
- `src/index.html` and `src/styles.css`: semantic, accessible starter page with no external resource requests.
- `scripts/build.ts`: zero-dependency Bun build script that emits a clean `dist/`.

## Commands

```sh
bun run build      # emit static files into dist/
bun run typecheck  # strict TypeScript check
```
