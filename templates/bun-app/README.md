# bun-app

Minimal native **TypeScript on Bun** HTTP service with zero external runtime
dependencies. Built as a standard OCI image (`Containerfile`) for
hardware-isolated Kata microVMs (`kata-clh`) with HTTP scale-to-zero enabled
in `app.toml`.

## Sleep and wake

After `idle_seconds` without a request, the KEDA HTTP add-on scales the app to
zero. It holds the next request while the app starts. Expect 1 to 4 s; this is
an estimate until it is measured, not a promise. Two things must stay when you
change the app:

- **`/healthz`** answers 200 as soon as the app can serve requests.
- **`SIGTERM`** closes the port, finishes the open requests and exits 0. After
  10 s it cuts what is still open and exits 1.

Keep no state in memory that must survive a sleep.

## What is inside

- `app.toml`: `kind = "service"` with `[scaling] scale_to_zero = true, idle_seconds = 300`.
- `src/server.ts`: native `Bun.serve` on `PORT` (default `8080`), `/healthz` returning `200 ok`, and graceful `SIGINT`/`SIGTERM` shutdown.
- `src/server.test.ts`: unit tests for port parsing, routing and shutdown, with a real `SIGTERM` during an open request.
- `Containerfile` & `.dockerignore`: `oven/bun:1.4.2-slim` pinned by digest, root-owned read-only app files (`0:0`, `0444`), non-root runtime user `1000:1000`, read-only root filesystem compatible (`HOME=/tmp`, `TMPDIR=/tmp`).

## Commands

```sh
bun run dev        # run with file watching on http://localhost:8080
bun run start      # start the production server
bun test           # run unit tests
bun run typecheck  # strict TypeScript check
```
