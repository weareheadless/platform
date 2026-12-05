#!/usr/bin/env bash
# Build this checkout and show it on one design's demo site, without touching any other site.
#
#   site/scripts/preview-design.sh <design>      → https://wh-site-demo-<design>.weareheadless.workers.dev
#
# Builds site/, uploads it as a release that is NOT made current (customer sites keep theirs),
# puts it on the demo site demo-<design> and applies the design's pack (pages, menus, starter
# entries). Run from anywhere inside the repository checkout (a worktree works).
set -euo pipefail
design="${1:?usage: preview-design.sh <design>}"
root="$(cd "$(dirname "$0")/../.." && pwd)"
export PATH=/home/admin/.local/bin:$PATH
cd "$root/site" && npm run build 2>&1 | grep -E "seed:|error|Error|Complete!" | tail -5
cd "$root"
version=$(set -a; . /SOCIAL/configs/cloudflare.env; set +a; node packages/sites/scripts/release.mjs --no-promote 2>&1 | tee /dev/stderr | grep -oP '^RELEASE=\K.*')
(set -a; . /SOCIAL/configs/cloudflare-sites.env; set +a; PLATFORM_SIGNING_KEY_FILE=/home/admin/.platform-site-signing-key.json \
  node packages/sites/scripts/update-sites.mjs --release "$version" --design "$design" "demo-$design")
echo "https://wh-site-demo-$design.weareheadless.workers.dev"
