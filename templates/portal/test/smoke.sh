#!/usr/bin/env bash
# Builds the component and runs it under `wash dev`, then runs
# test/smoke.ts, validates the component (wasm-tools validate), checks the
# size budgets (scripts/size.ts), proves the component and web/dist hold
# none of the fake capabilities (test/no-fake.ts), and compares its real
# imports and exports with test/component.wit.snapshot.
# No cluster, no credentials: a local nats-server stands in for the
# platform's, and test/smoke.ts starts the fake capabilities on it. Needs
# on PATH: wash, nats-server, wasm-tools, openssl, bun, cargo (rustup
# reads rust-toolchain.toml).
# Uses 127.0.0.1:4222 and :8000; the fake login page takes a free port.
# The logs stay in artifacts/smoke/.
set -euo pipefail
cd "$(dirname "$0")/.."

component=target/wasm32-wasip2/release/portal.wasm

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

# With JetStream, as the chat's grant in .wash/config.yaml expects.
nats-server -js -sd "$work/jetstream" -a 127.0.0.1 -p 4222 >"$logs/nats.log" 2>&1 &
pids+=("$!")

wash dev --non-interactive >"$logs/wash.log" 2>&1 &
pids+=("$!")

if ! bun test/smoke.ts http://127.0.0.1:8000 127.0.0.1:4222 2>&1 | tee "$logs/smoke.log"; then
  echo "--- wash dev log (last 40 lines)" >&2
  tail -n 40 "$logs/wash.log" >&2
  exit 1
fi

# The release component is valid WebAssembly and a valid component.
wasm-tools validate "$component"
echo "smoke: the component validates"

# Neither the component nor the UI it embeds carries the fake.
bun test/no-fake.ts "$component" web/dist

# The size budgets: the component, scripts, CSS and fonts, each with its
# change against scripts/size.json; fails over a hard limit.
bun scripts/size.ts

# A new import is reviewed like a new grant: update the snapshot with
#   wash inspect target/wasm32-wasip2/release/portal.wasm > test/component.wit.snapshot
if ! wash inspect "$component" 2>/dev/null | diff -u test/component.wit.snapshot -; then
  echo "the component's imports or exports changed: review and update test/component.wit.snapshot" >&2
  exit 1
fi
echo "smoke: the component's WIT matches the snapshot"
