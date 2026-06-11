#!/bin/sh
# Launcher so the extension works whether bun or node (>=22.6 with
# type stripping) is on PATH.
dir="$(cd "$(dirname "$0")" && pwd)"
if command -v bun >/dev/null 2>&1; then
  exec bun "$dir/index.ts"
fi
exec node --experimental-strip-types --no-warnings "$dir/index.ts"
