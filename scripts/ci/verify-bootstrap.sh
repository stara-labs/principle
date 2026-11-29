#!/usr/bin/env bash
set -euo pipefail

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
cmp -s "$root/tests/bootstrap/expected.txt" <(printf '%s\n' 'principle-bootstrap-ok') || {
  echo 'The synthetic bootstrap fixture did not match.'
  exit 1
}
