#!/usr/bin/env bash
# Build a private debug APK from a completed static site and dedicated tool caches.
set -euo pipefail
umask 077
site=$(realpath "${1:?Pass the private static site directory}")
builder=$(realpath "${2:?Pass the private Android builder directory}")
tools_dir=$(cd "$(dirname "$0")" && pwd)
frontend_dir=$(dirname "$tools_dir")
: "${FATHAKER_JDK:?Provide a self-contained JDK 21 directory}"
: "${FATHAKER_SDK:?Provide the Android SDK directory (SDK 36 for Capacitor 8)}"
: "${FATHAKER_GRADLE:?Provide the verified Gradle 8.14.3 directory}"
: "${FATHAKER_NODE:?Provide the Node 24 binary}"
: "${FATHAKER_NPM:?Provide the npm package directory}"
test -f "$site/index.html"
if [ "${FATHAKER_ALLOW_REMOTE_CONTENT:-0}" != "1" ]; then
  if [ ! -f "$site/content/manifest.json" ] && [ ! -d "$site/content-v2/channels" ]; then
    echo "Site must contain either schema-v2 bundled content (content-v2/channels/) or legacy content/manifest.json (set FATHAKER_ALLOW_REMOTE_CONTENT=1 for remote-download benchmark builds)." >&2
    exit 1
  fi
fi
mkdir -p "$builder/home" "$builder/gradle"
if [ "${FATHAKER_PRIME_GRADLE_CACHE:-0}" != "1" ]; then
  test -d "$builder/gradle/caches/modules-2"
fi
stage=$(mktemp -d "$builder/project.XXXXXXXX")
# Mount only this copy and dedicated caches. Omit Git, local configuration and signing material.
cp "$tools_dir"/package{,-lock}.json "$frontend_dir/capacitor.config.json" "$stage/"
rsync -a --exclude=build --exclude=.gradle --exclude=.idea --exclude=local.properties \
  --exclude=assets --exclude='*.keystore' --exclude='*.jks' --exclude=google-services.json \
  "$frontend_dir/android/" "$stage/android/"
mkdir "$stage/build"
cp -R "$site/." "$stage/build/"
container=(docker run --rm --cap-drop ALL --security-opt=no-new-privileges
  --user "$(id -u):$(id -g)" -e HOME=/builder -e LANG=C.UTF-8
  -e PATH=/runtime:/jdk/bin:/gradle/bin:/usr/bin:/bin
  -v "$stage:/app" -v "$builder/home:/builder" -v "$FATHAKER_NODE:/runtime/node:ro" -w /app)
"${container[@]}" -v "$FATHAKER_NPM:/npm:ro" ubuntu:24.04 \
  node /npm/bin/npm-cli.js ci --ignore-scripts --no-audit --registry=https://registry.npmjs.org
gradle_net=(--network none)
gradle_flags=(--offline --max-workers=4 --console=plain :app:assembleDebug --rerun-tasks)
if [ "${FATHAKER_PRIME_GRADLE_CACHE:-0}" = "1" ]; then
  gradle_net=()
  gradle_flags=(--max-workers=4 --console=plain :app:assembleDebug --rerun-tasks)
fi
"${container[@]}" "${gradle_net[@]}" -v "$builder/gradle:/gradle-cache" -v "$FATHAKER_JDK:/jdk:ro" \
  -v "$FATHAKER_GRADLE:/gradle:ro" -v "$FATHAKER_SDK/platforms:/sdk/platforms:ro" \
  -v "$FATHAKER_SDK/build-tools:/sdk/build-tools:ro" -v "$FATHAKER_SDK/licenses:/sdk/licenses:ro" \
  -e JAVA_HOME=/jdk -e JAVA_TOOL_OPTIONS=-Duser.home=/builder -e ANDROID_HOME=/sdk -e GRADLE_USER_HOME=/gradle-cache \
  ubuntu:24.04 sh -ec "node node_modules/@capacitor/cli/bin/capacitor sync android
    cd android
    gradle ${gradle_flags[*]}"
sha256sum "$stage/android/app/build/outputs/apk/debug/app-debug.apk"
