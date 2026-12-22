#!/bin/sh
# Copies the live StackBack storefront widget (portal-blocks.js, its chunks and its three
# stylesheets) into public/widget-lab/sb-live, so the Widget Lab's add-on preview runs the
# same code shoppers see.
#   sh scripts/sync-sb-live.sh [store-domain]            (a store with the StackBack app; default the1970shop.com)
#   ACCEPT=1 sh scripts/sync-sb-live.sh [store-domain]   (take files whose hashes differ from SHA256SUMS)
#
# These files are served from this app's own origin, so treat a sync as a code change:
# the source is a merchant domain, not a StackBack build host. Files land in a temp folder
# first, only when every download succeeds do they replace the copy, and SHA256SUMS
# records each file. Review `git diff --stat public/widget-lab/sb-live` and the hash
# changes before committing; never commit a sync you have not looked at.
set -eu
STORE="${1:-the1970shop.com}"
case "$STORE" in *[!a-z0-9.-]*|"") echo "store must be a bare domain" >&2; exit 1;; esac
OUT="$(cd "$(dirname "$0")/.." && pwd)/public/widget-lab/sb-live"
BASE="https://$STORE/apps/stackback-portal/assets"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
get() { curl -fsSL --proto '=https' --proto-redir '=https' --max-redirs 2 -A "Mozilla/5.0" "$BASE/$1" -o "$TMP/$1"; }
ok_name() { case "$1" in portal-[A-Za-z0-9_-]*.js) ;; *) echo "unexpected chunk name: $1" >&2; exit 1;; esac; }

get portal-blocks.js
for pass in 1 2; do
  for f in $(cat "$TMP"/portal-*.js | grep -o '\./portal-[A-Za-z0-9_-]*\.js' | sort -u); do
    f="${f#./}"; ok_name "$f"; [ -f "$TMP/$f" ] || get "$f"
  done
done
for f in portal-assets.css portal-assets2.css portal-assets3.css; do get "$f"; done
# The bundle must only import its own relative chunks: anything else means it changed shape.
if grep -ohE '(import|export)[{}*A-Za-z0-9_$, ]*from"[^"]*"|import\("[^"]*"\)|import"[^"]*"' "$TMP"/portal-*.js | grep -v '"\./portal-[A-Za-z0-9_-]*\.js"' >/dev/null; then
  echo "bundle imports something other than ./portal-* chunks; not syncing" >&2; exit 1
fi
# The stylesheets load nothing from elsewhere today: no @import, no url() but data:, no escapes.
if grep -ohE '@import|url\([^)]*\)|image-set|\\[0-9a-fA-F]' "$TMP"/portal-*.css | grep -vE '^url\(["'"'"']?data:' >/dev/null; then
  echo "a stylesheet loads something from elsewhere (@import, url(), image-set or an escape); not syncing" >&2; exit 1
fi
# These checks are tripwires, not a guarantee: the real gate is reading the diff before commit.
(cd "$TMP" && shasum -a 256 portal-* > SHA256SUMS)
# Fail closed: files that differ from the approved SHA256SUMS are only taken with ACCEPT=1,
# after the new build has been read.
if [ -f "$OUT/SHA256SUMS" ] && ! cmp -s "$OUT/SHA256SUMS" "$TMP/SHA256SUMS"; then
  diff "$OUT/SHA256SUMS" "$TMP/SHA256SUMS" >&2 || true
  if [ "${ACCEPT:-}" != "1" ]; then
    echo "The widget build changed (above). Read it, then rerun with ACCEPT=1 to take it." >&2; exit 1
  fi
fi
date -u +"%Y-%m-%d from $STORE" > "$TMP/VERSION.txt"
mkdir -p "$OUT"
rm -f "$OUT"/portal-* "$OUT"/SHA256SUMS "$OUT"/VERSION.txt
cp "$TMP"/portal-* "$TMP"/SHA256SUMS "$TMP"/VERSION.txt "$OUT"/
cat "$OUT/SHA256SUMS"
echo "Review before committing: git diff --stat -- public/widget-lab/sb-live"
