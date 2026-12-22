#!/usr/bin/env bash
set -euo pipefail

edge=infra/staging-edge
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
export TF_DATA_DIR="$scratch/providers"

# Validate the complete root, including the two declarative imports.
tofu -chdir="$edge" fmt -check -recursive
tofu -chdir="$edge" init -backend=false -input=false -lockfile=readonly
tofu -chdir="$edge" validate

# OpenTofu 1.13.10 mock providers cannot import. Keep imports in their own
# file and run the route and grant checks on a disposable copy without it.
cp "$edge"/{main.tf,app.tf,.terraform.lock.hcl} "$scratch/"
cp -R "$edge/tests" "$scratch/"
tofu -chdir="$scratch" test
