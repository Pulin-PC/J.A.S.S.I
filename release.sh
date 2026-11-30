#!/bin/zsh
# Publishes a new J.A.S.S.I version to GitHub. Installed apps pick it up by themselves:
#   Mac / Windows  check latest.json when they open and every 6 hours, install a signed update on "Update"
#   Android        checks version.json when it opens, installs a checked APK on "Update" (like Nazar Rakho)
#   all of them    get "J.A.S.S.I x.y is ready" as a notification while running (the server tells them)
#
#   ./release.sh 0.2.0 "What's new, in one or two sentences"            build, check, then ask before publishing
#   ./release.sh 0.2.0 "What's new" --dry-run                           build and check only, publish nothing
#
# It refuses to publish if: tests fail, the version isn't higher than the last release, the APK isn't signed with
# the same key as the published app (so installed phones could never accept it), or the APK is debuggable.
# It works in fresh checkouts of origin's branches, so your own unfinished work is never released by accident.
set -euo pipefail

REPO="Pulin-PC/J.A.S.S.I"
# SHA-256 of the certificate the published Android app is signed with. Any other key and installed phones refuse it.
SIGNER="88132d983e1ad35c8e3afcd87ad6c6c41f78d54f15d4635a876459ec3555059b"
export JAVA_HOME="${JAVA_HOME:-/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home}"
SDK="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
TOOLS="$(ls -d "$SDK"/build-tools/*/ | sort -V | tail -1)"

die() { print -u2 "\n✗ $1"; exit 1; }
ok() { print "✓ $1"; }

VERSION="${1:-}"; NOTES="${2:-}"; DRY="${3:-}"
[[ "$VERSION" =~ '^[0-9]+\.[0-9]+\.[0-9]+$' ]] || die "Usage: ./release.sh 0.2.0 \"What's new\" [--dry-run]"
[[ -n "$NOTES" ]] || die "Say what's new (it is shown to users in the Update prompt)."
TAG="v$VERSION"

HERE="${0:A:h}"
cd "$HERE"
command -v gh >/dev/null || die "Install the GitHub CLI (brew install gh) and sign in (gh auth login)."

# ---- the version must go up
LAST="$(gh release list -R "$REPO" --limit 1 --json tagName -q '.[0].tagName' 2>/dev/null | sed 's/^v//')"
if [[ -n "$LAST" ]]; then
  [[ "$(printf '%s\n%s\n' "$LAST" "$VERSION" | sort -V | tail -1)" == "$VERSION" && "$LAST" != "$VERSION" ]] || die "$VERSION isn't higher than the last release ($LAST)."
fi
ok "Version $VERSION (last release: ${LAST:-none})"

# ---- fresh checkouts of what is on GitHub
WORK="$(mktemp -d)"; trap 'git -C "$HERE" worktree remove --force "$WORK/desktop" 2>/dev/null; git -C "$HERE" worktree remove --force "$WORK/android" 2>/dev/null; rm -rf "$WORK"' EXIT
git fetch -q origin main native-desktop native-android
git worktree add -q --detach "$WORK/desktop" origin/native-desktop
git worktree add -q --detach "$WORK/android" origin/native-android
ok "Fresh copies of main, native-desktop and native-android from GitHub"

# ---- tests
( git stash list >/dev/null; [[ -z "$(git status --porcelain -- server worker public test)" ]] ) || print "  (note: tests run on this checkout; it has local changes)"
npm test >/dev/null 2>&1 || die "Server tests failed (npm test)."
( cd "$WORK/desktop/apps/desktop" && . dev/env.sh && cargo test -q >/dev/null 2>&1 ) || die "Desktop tests failed (cargo test)."
ok "Tests pass"

# ---- bump the versions
cd "$WORK/desktop/apps/desktop"
node -e 'const f="tauri.conf.json",c=JSON.parse(require("fs").readFileSync(f));c.version=process.argv[1];require("fs").writeFileSync(f,JSON.stringify(c,null,2)+"\n")' "$VERSION"
sed -i '' -E "s/^version = \"[0-9.]+\"/version = \"$VERSION\"/" Cargo.toml
# Cargo.lock carries the same version for the app itself: keep the two in step.
perl -0pi -e "s/(name = \"jassi-desktop\"\nversion = \")[0-9.]+/\${1}$VERSION/" Cargo.lock
cd "$WORK/android/apps/android"
CODE=$(( $(sed -nE 's/^ *versionCode = ([0-9]+).*/\1/p' app/build.gradle.kts) + 1 ))
sed -i '' -E "s/^( *versionCode = )[0-9]+/\1$CODE/; s/^( *versionName = )\"[^\"]*\"/\1\"$VERSION\"/" app/build.gradle.kts
ok "Desktop $VERSION, Android $VERSION (build $CODE)"

# ---- build and check the Android app
print "sdk.dir=$SDK" > local.properties
BUILD="$WORK/android-build"
./gradlew -q -Pjassi.buildRoot="$BUILD" assembleRelease testReleaseUnitTest >/dev/null 2>&1 || die "Android build or tests failed (./gradlew assembleRelease)."
APK="$BUILD/app/outputs/apk/release/app-release.apk"
GOT="$(PATH="$JAVA_HOME/bin:$PATH" "$TOOLS/apksigner" verify --print-certs "$APK" | sed -nE 's/.*certificate SHA-256 digest: ([0-9a-f]+).*/\1/p' | head -1)"
[[ "$GOT" == "$SIGNER" ]] || die "The APK is signed with a different key ($GOT). Installed phones would refuse it."
BADGE="$("$TOOLS/aapt2" dump badging "$APK")"
[[ "$BADGE" == *"package: name='app.jassi.android' versionCode='$CODE'"* ]] || die "The APK isn't J.A.S.S.I build $CODE."
[[ "$BADGE" != *"application-debuggable"* ]] || die "The APK is debuggable."
cp "$APK" "$WORK/JASSI-android.apk"
SHA="$(shasum -a 256 "$WORK/JASSI-android.apk" | cut -d' ' -f1)"; SIZE="$(stat -f%z "$WORK/JASSI-android.apk")"
node -e 'const [v,c,sha,size,notes,repo,tag]=process.argv.slice(1);process.stdout.write(JSON.stringify({versionName:v,versionCode:+c,apk:`https://github.com/${repo}/releases/download/${tag}/JASSI-android.apk`,sha256:sha,size:+size,notes},null,2)+"\n")' \
  "$VERSION" "$CODE" "$SHA" "$SIZE" "$NOTES" "$REPO" "$TAG" > "$WORK/version.json"
ok "Android APK: right key, not debuggable, build $CODE, $(( SIZE / 1024 / 1024 )) MB"

if [[ "$DRY" == "--dry-run" ]]; then ok "Dry run: nothing published."; exit 0; fi
print -n "\nPublish J.A.S.S.I $VERSION to everyone? [y/N] "; read -r yes; [[ "$yes" == "y" ]] || die "Not published."

# ---- publish: version bumps first (the desktop build reads them), then the release, then the desktop builds
git -C "$WORK/desktop" commit -qam "Release $TAG" && git -C "$WORK/desktop" push -q origin HEAD:native-desktop
git -C "$WORK/android" commit -qam "Release $TAG" && git -C "$WORK/android" push -q origin HEAD:native-android
gh release create "$TAG" -R "$REPO" --target main --title "J.A.S.S.I $VERSION" --notes "$NOTES" "$WORK/JASSI-android.apk" "$WORK/version.json"
ok "Release $TAG is up with the Android app"
gh workflow run desktop-release.yml -R "$REPO" -f tag="$TAG"
sleep 5
RUN="$(gh run list -R "$REPO" --workflow desktop-release.yml --limit 1 --json url -q '.[0].url')"
ok "Building the Mac and Windows apps: $RUN"
print "  Installed apps see the update as soon as that finishes (about 15 minutes); Android right away."
