#!/usr/bin/env bash
set -euo pipefail
umask 077

# Local-only operator tool. It never pushes or exports an image or build cache.
if [[ -n "${CI:-}${GITHUB_ACTIONS:-}" ]]; then
  echo 'Private preview builds must not run in public CI.' >&2
  exit 1
fi
if [[ $# != 2 || ! "$2" =~ ^[a-f0-9]{40}$ ]]; then
  echo 'Usage: build-private-preview.sh DESIGN_CHECKOUT FULL_PRINCIPLE_SHA' >&2
  exit 2
fi

root="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
design="$1"
sha="$2"
pin=60f949e21d0fbe82dbdda5801715dbe1172e7b1b
[[ "$(git -C "$root" rev-parse --verify "$sha^{commit}")" == "$sha" ]]
[[ "$(git -C "$design" rev-parse --verify "$pin^{commit}")" == "$pin" ]]

# Do not inherit a remote Docker host or Buildx builder. Force the build to
# the selected local Unix socket, with no build-cache or image export.
unset DOCKER_HOST DOCKER_CONTEXT BUILDX_BUILDER BUILDKIT_HOST
ctx="$(docker context show)"
endpoint="$(docker context inspect "$ctx" --format '{{.Endpoints.docker.Host}}')"
if [[ "$endpoint" != unix:///* || ! -S "${endpoint#unix://}" ]]; then
  echo 'A local Docker Unix socket is required; remote builders are not allowed.' >&2
  exit 1
fi

tmp="$(mktemp -d "${TMPDIR:-/tmp}/principle-private-ui.XXXXXX")"
trap 'rm -rf -- "$tmp"' EXIT
git -C "$root" archive "$sha" | tar -x -C "$tmp"
assets="$tmp/apps/web/src/localStara"
mkdir "$assets"
git -C "$design" show "$pin:tokens/tokens.css" > "$assets/tokens.css"
git -C "$design" show "$pin:reference/fonts/InterVariable.woff2" > "$assets/InterVariable.woff2"
git -C "$design" show "$pin:reference/fonts/LICENSE.txt" > "$assets/Inter-OFL.txt"
test -s "$assets/tokens.css" && test -s "$assets/InterVariable.woff2" && test -s "$assets/Inter-OFL.txt"
cat > "$assets/preview.css" <<'CSS'
@import './tokens.css';

@font-face {
  font-family: Inter;
  src: url('./InterVariable.woff2') format('woff2');
  font-style: normal;
  font-weight: 100 900;
  font-display: swap;
}
CSS
entry="$tmp/apps/web/src/main.tsx"
{ printf "import './localStara/preview.css';\n"; cat "$entry"; } > "$entry.private"
mv "$entry.private" "$entry"
cat >> "$tmp/.dockerignore" <<'IGNORE'

!apps/web/src/localStara/
!apps/web/src/localStara/preview.css
!apps/web/src/localStara/tokens.css
!apps/web/src/localStara/InterVariable.woff2
!apps/web/src/localStara/Inter-OFL.txt
IGNORE
# Keep the font license with the built web assets, without changing the
# regular public build. Reject an unfamiliar Dockerfile instead of guessing.
grep -Fxq 'RUN npm run build --workspace apps/web' "$tmp/Dockerfile"
awk '{print} $0 == "RUN npm run build --workspace apps/web" {
  print "RUN cp apps/web/src/localStara/Inter-OFL.txt apps/web/dist/Inter-OFL.txt && chmod 0644 apps/web/dist/Inter-OFL.txt"
}' "$tmp/Dockerfile" > "$tmp/Dockerfile.private"
mv "$tmp/Dockerfile.private" "$tmp/Dockerfile"

tag="principle-private-preview:$sha"
DOCKER_BUILDKIT=0 docker --host "$endpoint" build --platform linux/amd64 --no-cache \
  --target app --label "org.opencontainers.image.revision=$sha" \
  --label "co.stara.product-system.revision=$pin" --tag "$tag" "$tmp" >&2
docker --host "$endpoint" image inspect "$tag" --format '{{.Id}}' >&2
printf '%s\n' "$tag"
