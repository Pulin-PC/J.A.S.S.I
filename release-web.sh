#!/bin/zsh
# Fast release (about a minute): ships what changed in server/, public/ and brain/ to every installed Mac and Windows
# app, with no reinstall. The apps check every minute, install the signed pack, restart their server and reload.
#
#   ./release-web.sh "What changed, in one sentence"
#   ./release-web.sh "What changed" --dry-run        build, test and sign only, publish nothing
#
# It ships what is pushed to origin/own-computer-desktop (commit and push first), never your unfinished work.
# Changes to the Rust app (apps/desktop), Node.js or package versions still need a full release (release.sh).
# A pack is signed with the updater key (~/.jassi/keys/jassi-updater.key); the apps refuse anything else.
set -euo pipefail

REPO="Pulin-PC/J.A.S.S.I"; BRANCH="own-computer-desktop"; TAG="web"
KEY="$HOME/.jassi/keys/jassi-updater.key"; KEYPW="$HOME/.jassi/keys/jassi-updater.password"
die() { print -u2 "\n✗ $1"; exit 1; }
ok() { print "✓ $1  (${SECONDS}s)"; }

NOTES="${1:-}"; DRY="${2:-}"
[[ -n "$NOTES" ]] || die 'Usage: ./release-web.sh "What changed" [--dry-run]'
[[ -f "$KEY" && -f "$KEYPW" ]] || die "The updater key is not on this computer ($KEY)."
command -v gh >/dev/null || die "Install the GitHub CLI (brew install gh) and sign in."
SIGNER="$HOME/.cargo/bin/cargo-tauri"; [[ -x "$SIGNER" ]] || die "cargo-tauri is missing (cargo install tauri-cli)."

HERE="${0:A:h}"; cd "$HERE"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT

# ---- exactly what is on GitHub
git fetch -q origin "$BRANCH"
SRC="$WORK/src"; mkdir -p "$SRC"; COMMIT="$(git rev-parse --short "origin/$BRANCH")"
git archive "origin/$BRANCH" | tar -x -C "$SRC"   # a plain copy of the commit: much faster than a worktree here
# The packages: this checkout's, if package-lock.json is the same (else install them fresh).
if cmp -s "$SRC/package-lock.json" package-lock.json && [[ -d node_modules ]]; then ln -s "$HERE/node_modules" "$SRC/node_modules"
else ( cd "$SRC" && npm ci --silent ) || die "npm ci failed."; fi
ok "origin/$BRANCH at $COMMIT"

# ---- tests
( cd "$SRC" && npm test >/dev/null 2>&1 ) || die "Server tests failed (npm test)."
ok "Tests pass"

# ---- the pack
SHELL_MIN="$(node -p "require('$SRC/apps/desktop/tauri.conf.json').version")"
SEQ="$(date +%s)"; VERSION="$SHELL_MIN+$COMMIT"; FILE="web-$SEQ.tar.gz"
node "$SRC/apps/desktop/dev/web-pack.mjs" "$SRC" "$WORK/pack" "$SEQ" "$VERSION" "$SHELL_MIN" >/dev/null || die "Staging the pack failed."
COPYFILE_DISABLE=1 tar --no-mac-metadata --no-xattrs -czf "$WORK/$FILE" -C "$WORK/pack" manifest.json app
TAURI_SIGNING_PRIVATE_KEY_PASSWORD="$(cat "$KEYPW")" "$SIGNER" signer sign -f "$KEY" "$WORK/$FILE" >/dev/null 2>&1 || die "Signing failed."
SHA="$(shasum -a 256 "$WORK/$FILE" | cut -d' ' -f1)"; SIZE="$(stat -f%z "$WORK/$FILE")"
node -e 'const [seq,version,shell_min,file,sha256,size,sig,notes]=process.argv.slice(1);process.stdout.write(JSON.stringify({seq:+seq,version,shell_min,file,sha256,size:+size,sig,notes},null,2)+"\n")' \
  "$SEQ" "$VERSION" "$SHELL_MIN" "$FILE" "$SHA" "$SIZE" "$(cat "$WORK/$FILE.sig")" "$NOTES" > "$WORK/web.json"
ok "Pack $VERSION ($SEQ), $(( SIZE / 1024 )) KB, signed, for apps $SHELL_MIN and newer"

if [[ "$DRY" == "--dry-run" ]]; then KEEP="$(mktemp -d)"; cp "$WORK/$FILE" "$WORK/web.json" "$KEEP/"; print "\nDry run: nothing published. Pack and web.json: $KEEP"; exit 0; fi

# ---- publish: the pack first, then web.json (what the apps read), on the rolling release "web"
gh release view "$TAG" -R "$REPO" >/dev/null 2>&1 ||
  gh release create "$TAG" -R "$REPO" --prerelease --latest=false --target main --title "Web updates" \
    --notes "Fast updates of J.A.S.S.I's server and pages for the Mac and Windows apps (release-web.sh). Not an installer." >/dev/null
gh release upload "$TAG" -R "$REPO" "$WORK/$FILE" >/dev/null
gh release upload "$TAG" -R "$REPO" "$WORK/web.json" --clobber >/dev/null
ok "Published: installed apps pick it up within a minute"

# ---- keep the newest three packs on the release
packs=("${(@f)$(gh release view "$TAG" -R "$REPO" --json assets -q '.assets[].name' | grep -E '^web-[0-9]+\.tar\.gz$' | sort -t- -k2 -n)}")
if (( ${#packs} > 3 )); then for old in "${packs[@]:0:$(( ${#packs} - 3 ))}"; do gh release delete-asset "$TAG" "$old" -R "$REPO" -y >/dev/null 2>&1 || true; done; fi
print "\nDone in ${SECONDS}s."
