# Publishing J.A.S.S.I 0.5.0 (the own-computer apps)

0.5.0 is the first release whose Mac and Windows apps run J.A.S.S.I's own server on the computer (no Cloudflare).
It is published like any other release (`release.sh` does the same steps for `native-desktop`), with two differences:
the desktop apps are built from `own-computer-desktop`, and the workflow comes from the `release-own-computer` branch
(it adds the `branch` and `dry_run` inputs, Node.js inside the app, and the optional Google client).

Run everything from the repository root, on the Mac that holds the Android release key. Nothing here is undone easily:
once the release exists, installed phones update from it.

## 0. Before you start

- `own-computer-desktop` is pushed and already says 0.5.0 (`apps/desktop/tauri.conf.json`, `Cargo.toml`, `Cargo.lock`).
  Check: `git fetch origin && git show origin/own-computer-desktop:apps/desktop/tauri.conf.json | grep '"version"'`
- A dry run of exactly that commit passed:
  `gh workflow run desktop-release.yml --ref release-own-computer -f tag=v0.5.0-dryrun -f branch=own-computer-desktop -f dry_run=true`
  (publishes nothing; the installers are kept as artifacts of the run).
- Optional: repository secrets `GOOGLE_DESKTOP_CLIENT_ID` and `GOOGLE_DESKTOP_CLIENT_SECRET` (Google OAuth client of type
  "Desktop app"). When set, the workflow puts them inside the apps so Calendar and Gmail work on testers' computers;
  when not set, that step is skipped and everything else still works.
- Decide which branch the Android app comes from (`native-android` unless the Android work for 0.5.0 lives elsewhere):

```zsh
REPO="Pulin-PC/J.A.S.S.I"; VERSION=0.5.0; TAG="v$VERSION"; ANDROID_BRANCH=native-android
NOTES="What's new, in one or two sentences (shown to users in the Update prompt)"
gh release list -R "$REPO" --limit 1   # must be lower than 0.5.0 (0.4.1 at the time of writing)
```

## 1. Tests

```zsh
WORK="$(mktemp -d)"
git fetch -q origin main own-computer-desktop "$ANDROID_BRANCH"
git worktree add -q --detach "$WORK/desktop" origin/own-computer-desktop
git worktree add -q --detach "$WORK/android" "origin/$ANDROID_BRANCH"
( cd "$WORK/desktop" && npm ci && npm test )
( cd "$WORK/desktop/apps/desktop" && . dev/env.sh && cargo test -q )
```

## 2. Android: bump, build, check (as release.sh does)

```zsh
export JAVA_HOME="${JAVA_HOME:-/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home}"
SDK="${ANDROID_HOME:-$HOME/Library/Android/sdk}"; TOOLS="$(ls -d "$SDK"/build-tools/*/ | sort -V | tail -1)"
SIGNER="88132d983e1ad35c8e3afcd87ad6c6c41f78d54f15d4635a876459ec3555059b"   # the published app's certificate
cd "$WORK/android/apps/android"
CODE=$(( $(sed -nE 's/^ *versionCode = ([0-9]+).*/\1/p' app/build.gradle.kts) + 1 ))
sed -i '' -E "s/^( *versionCode = )[0-9]+/\1$CODE/; s/^( *versionName = )\"[^\"]*\"/\1\"$VERSION\"/" app/build.gradle.kts
print "sdk.dir=$SDK" > local.properties
./gradlew -q -Pjassi.buildRoot="$WORK/android-build" assembleRelease testReleaseUnitTest
APK="$WORK/android-build/app/outputs/apk/release/app-release.apk"
PATH="$JAVA_HOME/bin:$PATH" "$TOOLS/apksigner" verify --print-certs "$APK" | grep -q "SHA-256 digest: $SIGNER" || echo "STOP: wrong signing key"
"$TOOLS/aapt2" dump badging "$APK" | grep -q "package: name='app.jassi.android' versionCode='$CODE'" || echo "STOP: not build $CODE"
"$TOOLS/aapt2" dump badging "$APK" | grep -q "application-debuggable" && echo "STOP: debuggable APK"
cp "$APK" "$WORK/JASSI-android.apk"
cd -
```

Stop if any line printed `STOP`.

## 3. version.json (what installed phones read)

The Android app (`Updater.kt`) reads `https://github.com/Pulin-PC/J.A.S.S.I/releases/latest/download/version.json` and
refuses it unless:

| field | must be |
|---|---|
| `versionCode` | a number higher than the installed build (here `$CODE`, the bumped `versionCode`) |
| `versionName` | `"0.5.0"` (letters, digits, `. _ -` and spaces only, at most 20 characters) |
| `apk` | exactly `https://github.com/Pulin-PC/J.A.S.S.I/releases/download/v0.5.0/JASSI-android.apk` |
| `sha256` | the APK's SHA-256, 64 lowercase hex characters (checked after download) |
| `size` | the APK's size in bytes, at most 120 MB |
| `notes` | the release notes (shown in the Update prompt, first 600 characters) |

The whole file must stay under 32 KB. The phone also checks the downloaded APK is signed with the same certificate as
the installed app and carries that `versionCode`. Make it exactly as release.sh does:

```zsh
SHA="$(shasum -a 256 "$WORK/JASSI-android.apk" | cut -d' ' -f1)"; SIZE="$(stat -f%z "$WORK/JASSI-android.apk")"
node -e 'const [v,c,sha,size,notes,repo,tag]=process.argv.slice(1);process.stdout.write(JSON.stringify({versionName:v,versionCode:+c,apk:`https://github.com/${repo}/releases/download/${tag}/JASSI-android.apk`,sha256:sha,size:+size,notes},null,2)+"\n")' \
  "$VERSION" "$CODE" "$SHA" "$SIZE" "$NOTES" "$REPO" "$TAG" > "$WORK/version.json"
cat "$WORK/version.json"
```

## 4. Publish

From here on it is live. The Android bump is committed first (as release.sh does); the desktop bump is already on
`own-computer-desktop`.

```zsh
git -C "$WORK/android" commit -qam "Release $TAG" && git -C "$WORK/android" push -q origin "HEAD:$ANDROID_BRANCH"
gh release create "$TAG" -R "$REPO" --target main --title "J.A.S.S.I $VERSION" --notes "$NOTES" \
  "$WORK/JASSI-android.apk" "$WORK/version.json"
gh workflow run desktop-release.yml -R "$REPO" --ref release-own-computer -f tag="$TAG" -f branch=own-computer-desktop
sleep 5; gh run list -R "$REPO" --workflow desktop-release.yml --limit 1 --json url -q '.[0].url'
```

Watch it: `gh run watch <run id> -R "$REPO" --exit-status` (about 15 to 25 minutes). If it fails, the release stays up
with only the Android files: fix, then run the same `gh workflow run` line again (uploads use `--clobber`).

Clean up afterwards: `git worktree remove --force "$WORK/desktop"; git worktree remove --force "$WORK/android"; rm -rf "$WORK"`

## 5. Check after publishing

- [ ] Release `v0.5.0` is marked Latest and holds: `JASSI-android.apk`, `version.json`, `JASSI-macos.dmg`,
      `JASSI-macos.app.tar.gz`, `JASSI-macos.app.tar.gz.sig`, `JASSI-windows-setup.exe`, `JASSI-windows-setup.exe.sig`,
      `latest.json`: `gh release view v0.5.0 -R "$REPO" --json assets -q '.assets[].name'`
- [ ] `latest.json` says `"version": "0.5.0"` with all three platforms (`darwin-aarch64`, `darwin-x86_64`,
      `windows-x86_64`): `curl -sL https://github.com/Pulin-PC/J.A.S.S.I/releases/latest/download/latest.json`
- [ ] `version.json` from the same address has `versionCode` = `$CODE` and the right `sha256`:
      `curl -sL https://github.com/Pulin-PC/J.A.S.S.I/releases/latest/download/version.json`
- [ ] The workflow log shows "Node.js inside the app runs: v26.13.1" (Mac) and an installer size check (Windows), and
      the Mac certificate check passed (`certificate leaf = H"d2d8abe3…"`).
- [ ] Mac: an installed 0.4.1 offers 0.5.0, installs it, and keeps its permissions (microphone, Accessibility,
      Contacts are not asked again). The app opens to J.A.S.S.I with no Node.js installed on the Mac
      (Settings shows the server running on `localhost`).
- [ ] Mac: `lipo -info "/Applications/J.A.S.S.I.app/Contents/Resources/resources/node/node"` lists `x86_64 arm64`, and
      `codesign --verify --strict --deep /Applications/J.A.S.S.I.app` passes.
- [ ] Windows: an installed 0.4.1 updates (or the new installer installs) and J.A.S.S.I opens with no Node.js installed,
      no console window appears, and quitting leaves no `node.exe` or `claude` running (Task Manager).
- [ ] Windows: the brain answers a question (needs Claude Code installed and logged in on that PC).
- [ ] Android: a phone on build 13 shows "J.A.S.S.I 0.5.0 is ready" and the update installs.
- [ ] If the Google secrets were set: Calendar or Gmail connects on a computer that never had a `.env`.
