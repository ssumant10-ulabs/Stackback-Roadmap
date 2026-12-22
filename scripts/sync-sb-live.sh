#!/bin/sh
# Copies the live StackBack storefront widget (portal-blocks.js, its chunks and its three
# stylesheets) into public/widget-lab/sb-live, so the Widget Lab's add-on preview runs the
# same code shoppers see. Run again whenever the widget ships a new build.
#   sh scripts/sync-sb-live.sh [store-domain]   (any store with the StackBack app; default the1970shop.com)
set -e
STORE="${1:-the1970shop.com}"
OUT="$(dirname "$0")/../public/widget-lab/sb-live"
BASE="https://$STORE/apps/stackback-portal/assets"
mkdir -p "$OUT"
curl -fsSL -A "Mozilla/5.0" "$BASE/portal-blocks.js" -o "$OUT/portal-blocks.js"
for f in $(grep -o '\./portal-[A-Za-z0-9_-]*\.js' "$OUT/portal-blocks.js" | sort -u); do
  curl -fsSL -A "Mozilla/5.0" "$BASE/${f#./}" -o "$OUT/${f#./}"
done
for f in $(cat "$OUT"/portal-*.js | grep -o '\./portal-[A-Za-z0-9_-]*\.js' | sort -u); do
  [ -f "$OUT/${f#./}" ] || curl -fsSL -A "Mozilla/5.0" "$BASE/${f#./}" -o "$OUT/${f#./}"
done
for f in portal-assets.css portal-assets2.css portal-assets3.css; do
  curl -fsSL -A "Mozilla/5.0" "$BASE/$f" -o "$OUT/$f"
done
date -u +"%Y-%m-%d from $STORE" > "$OUT/VERSION.txt"
ls -la "$OUT"
