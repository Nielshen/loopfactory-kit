#!/usr/bin/env bash
# Runs the portal's Rust tests in a copy of the template outside the kit,
# as a product repo has it: no kit folder above it, and the protocol
# package where `bun install` in web/ puts it (in a product repo, the
# pinned version web/package.json names). A test that reads a file from
# outside the template other than through a declared dependency fails
# here. Needs cargo; reuses the template's target dir, so the
# dependencies are not built twice.
set -euo pipefail
cd "$(dirname "$0")/.."
kit="$(cd ../.. && pwd)"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
copy="$work/portal"
mkdir -p "$copy"
# The template's own files, without build output and installs.
tar -C . --exclude ./target --exclude ./web/node_modules --exclude ./web/dist -cf - . | tar -C "$copy" -xf -
mkdir -p "$copy/web/node_modules/@loopfactory"
cp -R "$kit/packages/console-protocol" "$copy/web/node_modules/@loopfactory/console-protocol"

CARGO_TARGET_DIR="$PWD/target" cargo test --locked --manifest-path "$copy/Cargo.toml"
echo "copied: the portal's tests pass outside the kit"
