#!/bin/sh
# Stamp ?v=<timestamp> on CSS/JS references so browsers never mix a new page with old scripts.
# Run before committing any change under docs/.
cd "$(dirname "$0")/../docs" || exit 1
V=$(date +%Y%m%d%H%M)
for f in index.html share.html; do
  sed -i '' -E "s#(src|href)=\"([a-z]+\.(js|css))(\?v=[0-9a-z]+)?\"#\1=\"\2?v=$V\"#g" "$f"
done
echo "assets stamped v=$V"
