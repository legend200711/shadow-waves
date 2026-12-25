#!/usr/bin/env bash
# Installs the app in a fresh emulator, opens it and checks that LEGENDS is on the screen, full screen.
# Chrome is told to trust this test build: the site only vouches for the real key.
set -euo pipefail
mkdir -p shots
SITE=https://waveshadownexussocial.online APP=online.waveshadownexussocial.legends
IMG='system-images;android-34;google_apis;x86_64'
sudo chmod 666 /dev/kvm
bin=$(ls -d "$ANDROID_HOME"/cmdline-tools/*/bin | sort -V | tail -1)
(yes || true) | "$bin/sdkmanager" --install emulator platform-tools "$IMG" > sdk.log 2>&1 || { tail -5 sdk.log; exit 1; }
export ANDROID_AVD_HOME=$PWD/avd; mkdir -p "$ANDROID_AVD_HOME"
echo no | "$bin/avdmanager" create avd -n t -k "$IMG" -d pixel_6 > /dev/null
"$ANDROID_HOME/emulator/emulator" -avd t -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader_indirect > emulator.log 2>&1 &
trap 'kill %1 2>/dev/null || true' EXIT
PATH="$ANDROID_HOME/platform-tools:$PATH"
timeout 300 adb wait-for-device
timeout 300 bash -c 'until [ "$(adb shell getprop sys.boot_completed | tr -d "\r")" = 1 ]; do sleep 3; done'
sleep 15
adb root > /dev/null; sleep 3; adb wait-for-device
adb shell "echo 'chrome --disable-fre --no-first-run --disable-digital-asset-link-verification-for-url=$SITE' > /data/local/tmp/chrome-command-line; chmod 644 /data/local/tmp/chrome-command-line"
adb shell am set-debug-app --persistent com.android.chrome
adb shell am force-stop com.android.chrome
echo "Chrome $(adb shell dumpsys package com.android.chrome | grep -m1 -o 'versionName=[0-9.]*')"
adb install -r "$1"
adb logcat -c
adb shell monkey -p $APP -c android.intent.category.LAUNCHER 1 > /dev/null
look() { adb shell uiautomator dump /sdcard/ui.xml > /dev/null 2>&1 || true; adb shell cat /sdcard/ui.xml > shots/ui.xml || true; }
# A phone where Chrome was never opened shows Chrome's own welcome first: go through it, as a person would.
sleep 25; look
for i in 1 2 3 4; do
  at=$(grep -oP 'text="(Use without an account|Accept & continue|Accept &amp; continue|No thanks|No, thanks|Got it|Continue)"[^>]*bounds="\K[^"]+' shots/ui.xml | head -1 || true)
  [ -n "$at" ] || break
  read -r a b c d <<< "$(tr -cs '0-9' ' ' <<< "$at")"
  echo "Chrome's welcome: step $i"; adb shell input tap $(((a + c) / 2)) $(((b + d) / 2)); sleep 6; look
done
sleep 25; look
adb exec-out screencap -p > shots/open.png
top=$(adb shell dumpsys activity activities | grep -m1 -E 'topResumedActivity|mResumedActivity' || true)
echo "On top: $top"
echo "Texts: $(grep -oP '(text|content-desc)="\K[^"]+' shots/ui.xml | head -40 | tr '\n' '|')"
adb logcat -d > shots/log.txt
fail=0; check() { if eval "$2"; then echo "PASS $1"; else echo "::error::FAIL $1"; fail=1; fi; }
check 'the app did not crash' '! grep -q "FATAL EXCEPTION" shots/log.txt'
check 'Chrome shows it inside the app' 'grep -qi "chrome.*customtab" <<< "$top"'
check 'LEGENDS is on the screen' 'grep -qi "legends" shots/ui.xml'
check 'no address bar' '! grep -qE "id/(url_bar|title_url_container|custom_tabs_toolbar)|text=\"waveshadownexussocial" shots/ui.xml'
# The website hides coin sales in the app (legends/js/core/android-app.js): it must be able to tell.
adb forward tcp:9222 localabstract:chrome_devtools_remote > /dev/null
from=$(SITE=$SITE node --input-type=module -e '
const page = (await (await fetch("http://127.0.0.1:9222/json/list")).json()).find(p => p.url.startsWith(process.env.SITE));
const ws = new WebSocket(page.webSocketDebuggerUrl);
ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: "document.referrer" } }));
ws.onmessage = m => { console.log(JSON.parse(m.data).result.result.value); process.exit(0); };
setTimeout(() => process.exit(1), 10000);' || true)
echo "Opened by: $from"
check 'the website can tell that it is in the app' '[ "$from" = "android-app://$APP/" ]'
exit $fail
