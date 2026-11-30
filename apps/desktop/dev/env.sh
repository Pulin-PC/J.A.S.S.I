# Build settings for this project. Use:  . dev/env.sh   (from apps/desktop/)
# Homebrew's rustup is not on the PATH by default, and build output must stay out of the synced folder.
if command -v brew >/dev/null 2>&1; then PATH="$(brew --prefix rustup 2>/dev/null)/bin:$PATH"; fi
export PATH="$HOME/.cargo/bin:$PATH"
export CARGO_TARGET_DIR="$HOME/Library/Caches/jassi/desktop-target"
# Sign every build with the release certificate (~/.jassi/keys, dev/release-signing.sh), the same one published
# updates carry, so macOS sees local builds and updates as one app and keeps every permission. It lives in its own
# keychain, unlocked here, like the release workflow does: no password prompts, the login keychain untouched.
# A Developer ID set in APPLE_SIGNING_IDENTITY beforehand wins. Without the release keys: this Mac's own
# certificate (dev/local-signing.sh), else ad hoc (every rebuild then asks for permissions again).
if [ -z "${APPLE_SIGNING_IDENTITY:-}" ] && [ -f "$HOME/.jassi/keys/jassi-mac-signing.p12" ]; then
  (
    set -e; umask 077
    keys="$HOME/.jassi/keys"; kc="$HOME/Library/Keychains/jassi-signing.keychain-db"; pw="$keys/jassi-signing-keychain.password"
    [ -s "$pw" ] || /usr/bin/openssl rand -hex 16 | tr -d '\n' > "$pw"
    if [ ! -f "$kc" ]; then
      security create-keychain -p "$(cat "$pw")" "$kc"
      security set-keychain-settings "$kc"   # never locks by itself
      security import "$keys/jassi-mac-signing.p12" -k "$kc" -P "$(cat "$keys/jassi-mac-signing.password")" -T /usr/bin/codesign >/dev/null
      security set-key-partition-list -S apple-tool:,apple: -s -k "$(cat "$pw")" "$kc" >/dev/null
    fi
    security unlock-keychain -p "$(cat "$pw")" "$kc"
    security list-keychains -d user | grep -qF "jassi-signing.keychain-db" ||
      eval "security list-keychains -d user -s $(security list-keychains -d user | tr '\n' ' ') \"$kc\""
  ) && export APPLE_SIGNING_IDENTITY="J.A.S.S.I Release Signing"
fi
if [ -z "${APPLE_SIGNING_IDENTITY:-}" ] && security find-certificate -c "J.A.S.S.I Local Signing" >/dev/null 2>&1; then
  export APPLE_SIGNING_IDENTITY="J.A.S.S.I Local Signing"
fi
