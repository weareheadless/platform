#!/bin/sh
# For now the front builds against the engine's install (site/node_modules has every package
# above at these exact versions), to save disk on the build box. A front build is frozen once
# stored, so this only matters when building a new front version. Replace with `npm install`
# in front/ when it gets its own lockfile.
set -e
cd "$(dirname "$0")/.."
[ -e node_modules ] || ln -s ../site/node_modules node_modules
echo "front/node_modules -> $(readlink node_modules)"
