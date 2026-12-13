#!/usr/bin/env bash
#
# Builds a signed release APK on this machine, without EAS.
#
#   bash mobile/build-apk.sh
#
# EAS is still the easier path when its monthly quota allows it. This exists because the quota
# ran out on the day the shop needed a build, and because a project should not be unable to
# produce its own artifact.
#
# What it needs, once:
#   - JDK 17            winget install EclipseAdoptium.Temurin.17.JDK
#   - Android SDK       platform-tools, platforms;android-35, build-tools;35.0.0
#                       (the NDK and CMake install themselves on the first build, ~3 GB)
#   - a keystore        see docs/building-the-apk.md
#
# About 45 minutes the first time, a few minutes after that.

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$HERE"

JAVA_HOME="${JAVA_HOME:-/c/Program Files/Eclipse Adoptium/jdk-17.0.20.101-hotspot}"
ANDROID_HOME="${ANDROID_HOME:-/c/android-sdk}"
export JAVA_HOME ANDROID_HOME
export ANDROID_SDK_ROOT="$ANDROID_HOME"
export PATH="$JAVA_HOME/bin:$PATH"

[ -x "$JAVA_HOME/bin/java" ] || { echo "No JDK at $JAVA_HOME -- set JAVA_HOME."; exit 1; }
[ -d "$ANDROID_HOME/platforms" ] || { echo "No Android SDK at $ANDROID_HOME -- set ANDROID_HOME."; exit 1; }

# The one that took three attempts to find.
#
# Expo treats the workspace root as the root every path is named against, so the app's entry file
# comes out as `mobile/index.js`. Metro then looks for it at the repo root and expo-updates joins
# it onto the app directory and looks for mobile/mobile/index.js -- two different wrong answers
# from one shared assumption. This makes all of them agree that mobile/ is the root.
export EXPO_NO_METRO_WORKSPACE_ROOT=1

[ -d android ] || npx expo prebuild --platform android --no-install

# Keep the native version in step with app.json.
#
# prebuild writes versionCode into android/app/build.gradle once and never looks again, and this
# script only prebuilds when android/ is missing -- so bumping app.json alone produced an APK
# whose manifest still claimed the previous build. Android reads the manifest, not app.json, so
# the shop would have been handed a "new" build it could refuse to install over the old one.
VERSION_CODE="$(node -p "require('./app.json').expo.android.versionCode")"
VERSION_NAME="$(node -p "require('./app.json').expo.version")"
sed -i -E "s/^([[:space:]]*)versionCode .*/\1versionCode $VERSION_CODE/" android/app/build.gradle
sed -i -E "s/^([[:space:]]*)versionName .*/\1versionName \"$VERSION_NAME\"/" android/app/build.gradle
echo "  version $VERSION_NAME ($VERSION_CODE)"

# Same trap for permissions: prebuild copied app.json's android.permissions into the manifest
# once. Add any listed since (location, build 58) to an existing android/ so they are not lost.
MANIFEST=android/app/src/main/AndroidManifest.xml
for PERM in $(node -p "require('./app.json').expo.android.permissions.join(' ')"); do
  grep -q "\"$PERM\"" "$MANIFEST" || {
    # On one line with \n: a real newline inside the s command is an "unterminated s command"
    # to sed, which is how build 58's location permissions stopped this script half-way.
    sed -i "0,/<application/s##<uses-permission android:name=\"$PERM\"/>\n  <application#" "$MANIFEST"
    echo "  added $PERM to the manifest"
  }
done

# And for the config plugin: its Kotlin and its manifest changes (build 97's configChanges, without
# which a barcode scanner connecting restarts the app) go into an android/ made earlier too.
# expo-camera (build 105) declares the microphone too, for video. This app only scans codes, so the
# merged manifest is told to leave it out.
grep -q 'RECORD_AUDIO" tools:node="remove"' "$MANIFEST" || {
  grep -q 'xmlns:tools=' "$MANIFEST" || sed -i '0,/<manifest /s##<manifest xmlns:tools="http://schemas.android.com/tools" #' "$MANIFEST"
  sed -i '0,/<application/s##<uses-permission android:name="android.permission.RECORD_AUDIO" tools:node="remove"/>\n  <application#' "$MANIFEST"
  echo "  left the microphone out of the manifest"
}

node -e "require('./plugins/withStylus').refreshAndroid(process.cwd(), require('./app.json').expo.android.package)"

# Written with forward slashes on purpose: a .properties file treats a backslash as an escape,
# so sdk.dir=C\:\android-sdk is read as C:android-sdk and the build dies twenty minutes later
# saying "The filename, directory name, or volume label syntax is incorrect".
printf 'sdk.dir=%s\n' "$(cd "$ANDROID_HOME" && pwd -W 2>/dev/null || echo "$ANDROID_HOME")" > android/local.properties

grep -q MYAPP_RELEASE_STORE_FILE android/gradle.properties 2>/dev/null || {
  echo "No signing key configured. See docs/building-the-apk.md -- android/ is gitignored,"
  echo "so the keystore path and passwords have to be put back after a fresh prebuild."
  exit 1
}

# The JS bundle is always made afresh. Gradle only watches this folder, so a change made only in
# ../shared (APK 92's receipt fix) left the old bundle "up to date" and the APK shipped without it.
rm -rf android/app/build/generated/assets/createBundleReleaseJsAndAssets \
  android/app/build/generated/res/createBundleReleaseJsAndAssets \
  android/app/build/intermediates/assets/release/mergeReleaseAssets

cd android
./gradlew assembleRelease --no-daemon

APK="$HERE/android/app/build/outputs/apk/release/app-release.apk"
[ -f "$APK" ] || { echo "Gradle finished but produced no APK."; exit 1; }

echo
echo "  $APK"
echo "  $(du -h "$APK" | cut -f1)"
"$ANDROID_HOME/build-tools/35.0.0/apksigner.bat" verify --print-certs "$APK" 2>/dev/null \
  | grep "certificate DN" | head -1
echo
