#!/bin/sh
# Publish the canopy grain as its own content-addressed asset in the shared map bucket.
#
# The URL is /atlas-map/<sha256-prefix>/canopy-grain.pmtiles; the archive's own bytes name it,
# so a rebuild is a new prefix and an old page keeps its own file. Not part of the map set:
# nothing under /atlas-map/<set-hash>/ is touched and the set hash does not move.
#
#   sh tools/canopy-grain/upload.sh out/canopy-grain.pmtiles
set -eu
file=${1:-}
[ -f "$file" ] || { echo "usage: sh tools/canopy-grain/upload.sh <canopy-grain.pmtiles>"; exit 1; }
# wrangler runs from the platform checkout, so the path must be absolute before the cd.
file=$(cd "$(dirname "$file")" && pwd)/$(basename "$file")

sum=$(sha256sum "$file" | cut -d' ' -f1)
fp=$(printf '%s' "$sum" | cut -c1-12)
echo "fingerprint: $fp"
echo "  $(stat -c %s "$file") B  sha256:$sum"

set -a
. /SOCIAL/configs/cloudflare.env
set +a

cd /home/admin/headless-platform
name="canopy-grain.pmtiles"
echo "put  $fp/$name  (image/webp, packaged pmtiles)"
npx wrangler r2 object put "wh-atlas-map/$fp/$name" \
	--file "$file" \
	--content-type "application/octet-stream" \
	--cache-control "public, max-age=31536000, immutable" \
	--remote --force > /dev/null
tmp="/home/admin/.cache/opencode-tmp/opencode/canopy-grain-roundtrip.pmtiles"
npx wrangler r2 object get "wh-atlas-map/$fp/$name" --file "$tmp" --remote > /dev/null
got=$(sha256sum "$tmp" | cut -d' ' -f1)
[ "$got" = "$sum" ] || { echo "readback mismatch: $got"; exit 1; }
echo "verified $fp/$name read back byte-identical ($(stat -c %s "$tmp") B)"
echo "url: /atlas-map/$fp/$name"
