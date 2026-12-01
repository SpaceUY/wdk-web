#!/usr/bin/env bash
# Fails if a product name appears in any tracked file. The word is assembled at run time so this
# script passes its own check.
set -euo pipefail
word=$(printf '%s%s' au ra)
if hits=$(git grep -n -i -I "$word" -- . ':(exclude)pnpm-lock.yaml'); then
  printf 'Product name found in tracked files:\n%s\n' "$hits" >&2
  exit 1
fi
echo 'check-agnostic: clean'
