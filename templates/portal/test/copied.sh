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
copy="$work/portal"
# Cargo's fingerprint of a workspace crate does not include its absolute
# path, and tar keeps the mtimes: in the shared target dir, the copy and
# the template would run each other's test binaries, which read files
# through the CARGO_MANIFEST_DIR they were built with. So the three
# crates are cleaned before the copy builds them and again after it.
own_crates() {
  CARGO_TARGET_DIR="$PWD/target" cargo clean --quiet --manifest-path "$1" -p portal -p portal-api -p portal-domain 2>/dev/null || true
}
cleanup() {
  own_crates "$copy/Cargo.toml"
  rm -rf "$work"
}
trap cleanup EXIT
own_crates Cargo.toml
mkdir -p "$copy"
# The template's own files, without build output and installs.
tar -C . --exclude ./target --exclude ./node_modules --exclude ./artifacts --exclude ./web/node_modules --exclude ./web/dist -cf - . | tar -C "$copy" -xf -
mkdir -p "$copy/web/node_modules/@loopfactory"
cp -R "$kit/packages/console-protocol" "$copy/web/node_modules/@loopfactory/console-protocol"

CARGO_TARGET_DIR="$PWD/target" cargo test --locked --manifest-path "$copy/Cargo.toml"
echo "copied: the portal's tests pass outside the kit"
