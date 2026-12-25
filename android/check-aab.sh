#!/usr/bin/env bash
# check-aab.sh <file.aab> <build number>: is this the LEGENDS bundle Google Play should get?
# Needs no key: it compares public certificates only.
set -euo pipefail
aab=$(realpath "$1") build=$2 here=$(cd "$(dirname "$0")" && pwd) tmp=$(mktemp -d)
app=online.waveshadownexussocial.legends site=https://waveshadownexussocial.online
fail=0; check() { if [ "$2" = "$3" ]; then echo "PASS $1: $2"; else echo "::error::FAIL $1: got '$2', expected '$3'"; fail=1; fi; }
tool() { (cd "$here" && sh ./gradlew --no-daemon -q bundletool -PbtArgs="$*"); }
hex() { tr -d ':[:space:]' | tr 'A-F' 'a-f'; }

tool validate "--bundle=$aab" > "$tmp/validate"; echo "PASS bundletool validates the bundle"
tool dump manifest "--bundle=$aab" > "$tmp/manifest.xml"
attr() { grep -oP "$1=\"\K[^\"]+" "$tmp/manifest.xml" | head -1 || true; }
check 'package' "$(attr ' package')" "$app"
check 'versionCode' "$(attr 'android:versionCode')" "$build"
check 'versionName' "$(attr 'android:versionName')" "1.$build"
check 'target Android API' "$(attr 'android:targetSdkVersion')" 36
check 'oldest Android API' "$(attr 'android:minSdkVersion')" 24
check 'debuggable' "$(attr 'android:debuggable')" ''
check 'opens the website' "$(grep -A1 'trusted.DEFAULT_URL\|DEFAULT_URL' "$tmp/manifest.xml" | grep -oP 'https://[^"]+' | head -1 || true)" "$site/"

# Google Play refuses a number it has seen; phones refuse a lower one than the published APK's.
last=$(git ls-remote --tags origin 'refs/tags/android-1.*' | grep -oP 'android-1\.\K\d+$' | sort -n | tail -1 || true)
[ "$build" -ge "${last:-0}" ] && echo "PASS versionCode $build is not below the last published APK (${last:-none})" || { echo "::error::FAIL versionCode $build is below the published APK $last"; fail=1; }

jarsigner -verify "$aab" > "$tmp/jar"; grep -q '^jar verified' "$tmp/jar" && echo 'PASS the signature covers the bundle' || { cat "$tmp/jar"; echo '::error::FAIL signature'; fail=1; }
mine=$(keytool -printcert -jarfile "$aab" | grep -oP 'SHA256: \K[0-9A-F:]+' | head -1 | hex)
repo=$(jq -r '.[0].target.sha256_cert_fingerprints[0]' "$here/../.well-known/assetlinks.json" | hex)
live=$(curl -fsS -m 30 "$site/.well-known/assetlinks.json" | jq -r '.[0].target.sha256_cert_fingerprints[0]' | hex)
curl -fsSL -m 120 -o "$tmp/old.apk" "https://github.com/$GITHUB_REPOSITORY/releases/latest/download/LEGENDS.apk"
signer=$(ls -d "$ANDROID_HOME"/build-tools/*/ | sort -V | tail -1)apksigner
apk=$("$signer" verify --print-certs "$tmp/old.apk" | grep -oiP 'SHA-256 digest: \K[0-9a-f]{64}' | head -1)
check 'certificate = assetlinks.json in the repository' "$mine" "$repo"
check 'certificate = assetlinks.json on the live website' "$mine" "$live"
check 'certificate = the published LEGENDS.apk' "$mine" "$apk"
ls -l "$aab"; sha256sum "$aab"
rm -rf "$tmp"; exit $fail
