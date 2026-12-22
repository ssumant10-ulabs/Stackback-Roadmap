#!/bin/sh
# Copies the live StackBack storefront widget (portal-blocks.js, its chunks and its three
# stylesheets) into public/widget-lab/sb-live, so the Widget Lab's add-on preview runs the
# same code shoppers see.
#   sh scripts/sync-sb-live.sh [store-domain]            (a store with the StackBack app; default the1970shop.com)
#   ACCEPT=<digest> sh scripts/sync-sb-live.sh          (install a changed build held in quarantine)
# A changed build is held in .sb-live-quarantine (outside public/, gitignored) with the
# SHA-256 of its SHA256SUMS. ACCEPT must equal that digest; the install copies the held
# files after re-checking every hash, never a fresh download.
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
Q="$(cd "$(dirname "$0")/.." && pwd)/.sb-live-quarantine"
install_from() {
  mkdir -p "$OUT"
  rm -f "$OUT"/portal-* "$OUT"/SHA256SUMS "$OUT"/VERSION.txt
  cp "$1"/portal-* "$1"/SHA256SUMS "$1"/VERSION.txt "$OUT"/
  cat "$OUT/SHA256SUMS"
  echo "Review before committing: git diff --stat -- public/widget-lab/sb-live"
}
if [ -n "${ACCEPT:-}" ]; then
  [ -f "$Q/SHA256SUMS" ] || { echo "nothing in quarantine to accept" >&2; exit 1; }
  HELD="$(shasum -a 256 "$Q/SHA256SUMS" | cut -d' ' -f1)"
  [ "$ACCEPT" = "$HELD" ] || { echo "ACCEPT does not match the held build ($HELD)" >&2; exit 1; }
  (cd "$Q" && shasum -a 256 -c --quiet SHA256SUMS) || { echo "held files no longer match their hashes" >&2; exit 1; }
  install_from "$Q"; rm -rf "$Q"; exit 0
fi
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
# The stylesheets load nothing from elsewhere: read as one line, any case, there is no
# @import or image-set, every url( opens a data: URI, and a backslash only escapes
# punctuation (Tailwind's \[ \/ \: \.), never a hex digit, letter or line break.
for f in "$TMP"/portal-*.css; do
  flat="$(tr '\n\r\f' '   ' < "$f")"
  if printf '%s' "$flat" | grep -qiE '@import|image-set' \
    || printf '%s' "$flat" | grep -oiE 'url\([[:space:]]*["'"'"']?.{0,5}' | grep -qviE '^url\([[:space:]]*["'"'"']?data:' \
    || grep -qE '\\([0-9A-Za-z[:space:]]|$)' "$f"; then
    echo "$(basename "$f") loads or may hide a load from elsewhere; not syncing" >&2; exit 1
  fi
done
# These checks are tripwires, not a guarantee: the real gate is reading the diff before commit.
(cd "$TMP" && shasum -a 256 portal-* > SHA256SUMS)
# Fail closed: a build that differs from the approved SHA256SUMS goes to quarantine, and
# only ACCEPT=<digest of its SHA256SUMS> installs it.
if [ -f "$OUT/SHA256SUMS" ] && ! cmp -s "$OUT/SHA256SUMS" "$TMP/SHA256SUMS"; then
  diff "$OUT/SHA256SUMS" "$TMP/SHA256SUMS" >&2 || true
  date -u +"%Y-%m-%d from $STORE" > "$TMP/VERSION.txt"
  rm -rf "$Q"; mkdir -p "$Q"; cp "$TMP"/portal-* "$TMP"/SHA256SUMS "$TMP"/VERSION.txt "$Q"/
  echo "The widget build changed (above). It is held in $Q. Read it there, then run:" >&2
  echo "  ACCEPT=$(shasum -a 256 "$Q/SHA256SUMS" | cut -d' ' -f1) sh scripts/sync-sb-live.sh" >&2
  exit 1
fi
date -u +"%Y-%m-%d from $STORE" > "$TMP/VERSION.txt"
install_from "$TMP"
