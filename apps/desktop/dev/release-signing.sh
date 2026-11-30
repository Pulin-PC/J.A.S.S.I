#!/bin/sh
# Once ever: the certificate every Mac release is signed with. The same certificate each time means macOS sees an
# update as the same app, so Accessibility, microphone and the other permissions stay. It is free and self-made
# (not an Apple Developer ID: a first install still needs "Open Anyway").
# Use:  sh dev/release-signing.sh   (from apps/desktop/). It keeps the certificate in ~/.jassi/keys and hands it to
# the release workflow as GitHub secrets. Run again, it re-uploads the same one. Back that folder up: a new
# certificate would make every installed Mac ask for its permissions again.
set -eu
umask 077
NAME="J.A.S.S.I Release Signing"
REPO="Pulin-PC/J.A.S.S.I"
KEYS="$HOME/.jassi/keys"
P12="$KEYS/jassi-mac-signing.p12"; PASS="$KEYS/jassi-mac-signing.password"; CERT="$KEYS/jassi-mac-signing.cer.pem"

if [ ! -f "$P12" ]; then
  mkdir -p "$KEYS"
  TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
  cat > "$TMP/cert.cnf" <<CNF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = $NAME
[ext]
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
CNF
  /usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 7300 -config "$TMP/cert.cnf" -keyout "$TMP/key.pem" -out "$CERT" 2>/dev/null
  /usr/bin/openssl rand -hex 24 | tr -d '\n' > "$PASS"
  /usr/bin/openssl pkcs12 -export -inkey "$TMP/key.pem" -in "$CERT" -name "$NAME" -out "$P12" -passout "file:$PASS"
  echo "Created: $NAME (in $KEYS)"
fi

base64 < "$P12" | gh secret set MAC_SIGN_P12 -R "$REPO"
gh secret set MAC_SIGN_P12_PASSWORD -R "$REPO" < "$PASS"
echo "MAC_SIGNER (for .github/workflows/desktop-release.yml): $(/usr/bin/openssl x509 -in "$CERT" -noout -fingerprint -sha1 | sed 's/.*=//; s/://g' | tr 'A-F' 'a-f')"
