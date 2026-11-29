#!/usr/bin/env bash
set -euo pipefail
expected=${1:?Expected 40-character commit SHA required}
[[ "$expected" =~ ^[a-f0-9]{40}$ ]] || exit 2
cmp -s - <(printf '%s\n' "$expected") || {
  echo 'Staging response did not match the expected merged commit.'
  exit 1
}
