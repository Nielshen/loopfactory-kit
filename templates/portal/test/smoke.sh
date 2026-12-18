#!/usr/bin/env bash
# Builds the component and runs it under `wash dev`, then runs
# test/smoke.ts. No cluster, no NATS, no credentials: the portal imports
# nothing yet. Needs on PATH: wash, bun, cargo (rustup reads
# rust-toolchain.toml). Uses 127.0.0.1:8000.
set -euo pipefail
cd "$(dirname "$0")/.."

work="$(mktemp -d)"
pids=()
cleanup() {
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
  wait 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT

wash dev --non-interactive >"$work/wash.log" 2>&1 &
pids+=("$!")

if ! bun test/smoke.ts http://127.0.0.1:8000; then
  echo "--- wash dev log (last 40 lines)" >&2
  tail -n 40 "$work/wash.log" >&2
  exit 1
fi
