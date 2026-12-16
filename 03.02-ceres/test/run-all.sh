#!/usr/bin/env sh
# Release test battery. Run from anywhere; it locates the tree relative to
# itself. Individual tests skip honestly when their fixture tree is absent
# (the plugin host smoke test and the deploy/-only concurrency test).
set -eu
cd "$(dirname "$0")/.."

node test/static-check.mjs
node test/standalone.mjs
node test/chat-card.mjs
node test/smoke.mjs
node test/concurrency.mjs

echo "release test battery passed"
