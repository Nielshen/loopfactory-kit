#!/usr/bin/env bash
# Builds the server for release and runs it against a local nats-server,
# then runs test/smoke.ts, stops it as Kubernetes does, checks the size
# budgets (scripts/size.ts), proves the server and web/dist hold none of
# the fake capabilities (test/no-fake.ts), and runs the tests that need a
# real nats-server (tests/nats.rs).
# No cluster, no credentials: the local nats-server stands in for the
# platform's, and test/smoke.ts starts the fake capabilities on it. Needs
# on PATH: nats-server, openssl, curl, bun, cargo (rustup reads
# rust-toolchain.toml).
# Uses 127.0.0.1:4222, :8000 and :8081 (health); the fake login page and the tests take
# free ports. The logs stay in artifacts/smoke/.
#
#   test/smoke.sh [--journeys]
#
# With --journeys, the browser journeys (e2e/) run against the same
# server and NATS after the smoke test; their report goes to
# artifacts/verify/. They need a Chromium headless shell: CHROMIUM_PATH,
# or `bun x playwright install --only-shell chromium` once.
set -euo pipefail
cd "$(dirname "$0")/.."

journeys=false
for arg in "$@"; do
  case "$arg" in
    --journeys) journeys=true ;;
    *) echo "usage: test/smoke.sh [--journeys]" >&2; exit 2 ;;
  esac
done

for tool in nats-server openssl curl bun cargo; do
  command -v "$tool" >/dev/null || { echo "smoke: $tool is not on PATH" >&2; exit 1; }
done

server=target/release/portal
app=http://127.0.0.1:8000

work="$(mktemp -d)"
logs=artifacts/smoke
rm -rf "$logs"
mkdir -p "$logs"
pids=()
cleanup() {
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
  wait 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT

bun run --cwd web build
cargo build --release --locked

# The server starts before NATS is there and serves the UI; the calls to
# NATS work as soon as it is (test/smoke.ts waits for its own connection).
NATS_URL=nats://127.0.0.1:4222 BIND=127.0.0.1 PORT=8000 "$server" >"$logs/server.log" 2>&1 &
server_pid=$!
pids+=("$server_pid")
if ! curl --silent --show-error --fail --retry 20 --retry-delay 1 --retry-connrefused http://127.0.0.1:8081/healthz >/dev/null; then
  cat "$logs/server.log" >&2
  exit 1
fi
echo "smoke: healthy without NATS"

# With JetStream, for the chat's stream and bucket.
nats-server -js -sd "$work/jetstream" -a 127.0.0.1 -p 4222 >"$logs/nats.log" 2>&1 &
pids+=("$!")

if ! bun test/smoke.ts "$app" 127.0.0.1:4222 2>&1 | tee "$logs/smoke.log"; then
  echo "--- the server's log (last 40 lines)" >&2
  tail -n 40 "$logs/server.log" >&2
  exit 1
fi

# The browser journeys, on the same server and NATS; e2e/platform.setup.ts
# starts the fake capabilities again. A red journey fails the run after the
# checks below.
journeys_failed=false
if [ "$journeys" = true ]; then
  rm -rf artifacts/verify/test-results
  if ! APP_URL="$app" NATS_ADDRESS=127.0.0.1:4222 bun x --bun playwright test -c e2e/playwright.config.ts; then
    journeys_failed=true
  fi
fi

# SIGTERM ends it in order, with exit code 0.
kill -TERM "$server_pid"
if ! wait "$server_pid"; then
  echo "smoke: the server did not stop in order; see $logs/server.log" >&2
  exit 1
fi
echo "smoke: the server stopped in order"

# Neither the server nor the UI it embeds carries the fake.
bun test/no-fake.ts "$server" web/dist

# The size budgets: the server, scripts, CSS and fonts, each with its
# change against scripts/size.json; fails over a hard limit.
bun scripts/size.ts

# What each NATS error means, permissions and TLS, on servers of its own.
cargo test --locked --test nats -- --ignored

if [ "$journeys_failed" = true ]; then
  echo "smoke: a browser journey failed; see artifacts/verify/playwright.json" >&2
  exit 1
fi
