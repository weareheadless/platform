#!/usr/bin/env bash
# Build this checkout and show it on one design's demo site, without touching any other site.
#
#   site/scripts/preview-design.sh <design>      → https://wh-site-demo-<design>.weareheadless.workers.dev
#
# A design lives in the front (front/src/designs/<id>: rendering) and declares its section
# types to the engine (blocks.json, read by the engine's seed). So this builds both, stores a
# front version and an engine release that are NOT made current (customer sites keep theirs),
# puts both on the demo site demo-<design> and applies the design's pack (pages, menus,
# starter entries). Run from anywhere inside the repository checkout (a worktree works).
set -euo pipefail
design="${1:?usage: preview-design.sh <design>}"
root="$(cd "$(dirname "$0")/../.." && pwd)"
export PATH=/home/admin/.local/bin:$PATH
(cd "$root/front" && { [ -d node_modules ] || npm ci --no-audit --no-fund >/dev/null; } && npx astro build 2>&1 | grep -E "error|Error|Complete!" | tail -3)
(cd "$root/site" && npm run build 2>&1 | grep -E "seed:|error|Error|Complete!" | tail -5)
cd "$root"
front=$(set -a; . /SOCIAL/configs/cloudflare.env; set +a; node packages/sites/scripts/release-front.mjs --no-promote 2>&1 | tee /dev/stderr | grep -oP '^FRONT=\K.*')
engine=$(set -a; . /SOCIAL/configs/cloudflare.env; set +a; node packages/sites/scripts/release.mjs --no-promote --no-gate 2>&1 | tee /dev/stderr | grep -oP '^RELEASE=\K.*')
(set -a; . /SOCIAL/configs/cloudflare-sites.env; set +a; PLATFORM_SIGNING_KEY_FILE=/home/admin/.platform-site-signing-key.json \
  node packages/sites/scripts/update-sites.mjs --release "$engine" --set-front "$front" --design "$design" "demo-$design")
echo "https://wh-site-demo-$design.weareheadless.workers.dev"
