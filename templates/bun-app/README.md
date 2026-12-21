# bun-app

Minimal native **TypeScript on Bun** HTTP service with zero external runtime
dependencies. Built as a standard OCI image (`Containerfile`) for
hardware-isolated Kata microVMs (`kata-clh`) with HTTP scale-to-zero enabled
in `app.toml`.

## What is inside

- `app.toml`: `kind = "service"` with `[scaling] scale_to_zero = true, idle_seconds = 300`.
- `src/server.ts`: native `Bun.serve` on `PORT` (default `8080`), `/healthz` returning `200 ok`, and graceful `SIGINT`/`SIGTERM` shutdown.
- `src/server.test.ts`: unit tests for port parsing, routing, and clean shutdown.
- `Containerfile` & `.dockerignore`: pinned `oven/bun:1.4.2-slim`, root-owned read-only app files (`0:0`, `0444`), non-root runtime user `1000:1000`, read-only root filesystem compatible (`HOME=/tmp`, `TMPDIR=/tmp`).

## Commands

```sh
bun run dev        # run with file watching on http://localhost:8080
bun run start      # start the production server
bun test           # run unit tests
bun run typecheck  # strict TypeScript check
```
