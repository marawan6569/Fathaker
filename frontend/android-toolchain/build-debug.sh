#!/usr/bin/env bash
# Build a private debug APK from a completed static site and dedicated tool caches.
#
# The site is copied first and only that copy is verified and packaged, so later changes to the
# source directory have no effect. The finished APK is then compared with the verified inventory.
#
# The client mode comes from the site's own fathaker-build.json. FATHAKER_CLIENT_MODE is optional and
# must agree with it. It is required for a V2 site built before that file existed, and then only
# private_development is accepted. FATHAKER_ALLOW_REMOTE_CONTENT=1 permits a site with no bundled
# library. Usage statistics follow the site as well (off unless it says otherwise). A staging site needs
# FATHAKER_GOOGLE_SERVICES, the google-services.json of the staging Firebase project.
# The verifier needs `npm ci` in frontend/ and generates everything else itself.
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

stage=$(mktemp -d "$builder/project.XXXXXXXX")
stage_identity=$(stat -c %d:%i -- "$stage")
# Kept outside the directory the containers can write to.
inventory=$(mktemp "$builder/inventory.XXXXXXXX")
# A failed build deletes its own staging directory, and only while that is still the one created above:
# a real directory at the same canonical path in the builder, owned by this user, same device and inode.
remove_stage() {
  if [ -n "$stage" ] && [ -d "$stage" ] && [ ! -L "$stage" ] && [ -O "$stage" ] &&
    [ "$(realpath -e -- "$stage")" = "$stage" ] && [ "$(dirname -- "$stage")" = "$builder" ] &&
    [ "$(stat -c %d:%i -- "$stage")" = "$stage_identity" ]; then
    rm -rf --one-file-system -- "${stage:?}"
  else
    echo "UNSAFE_CLEANUP: '$stage' is not the directory this build created, so nothing was deleted." >&2
  fi
}
cleanup() {
  local rc=$?
  rm -f -- "$inventory"
  if [ "$rc" -ne 0 ]; then
    remove_stage
  fi
}
trap cleanup EXIT
mkdir "$stage/build"
cp -R "$site/." "$stage/build/"
"$FATHAKER_NODE" "$frontend_dir/scripts/v2-product-site.mjs" site "$stage/build" "$inventory"
analytics=$("$FATHAKER_NODE" -p 'JSON.parse(fs.readFileSync(process.argv[1], "utf8")).analytics?.environment ?? "off"' "$inventory")
if [ "$analytics" = production ]; then
  echo "ANALYTICS_CONFIG_INVALID: a debug APK must not report to the live property." >&2
  exit 1
elif [ "$analytics" = staging ] && [ ! -f "${FATHAKER_GOOGLE_SERVICES:-}" ]; then
  echo "ANALYTICS_CONFIG_INVALID: a staging site needs FATHAKER_GOOGLE_SERVICES." >&2
  exit 1
elif [ "$analytics" != staging ] && [ -n "${FATHAKER_GOOGLE_SERVICES:-}" ]; then
  echo "ANALYTICS_CONFIG_INVALID: FATHAKER_GOOGLE_SERVICES has no meaning with analytics=$analytics." >&2
  exit 1
fi

mkdir -p "$builder/home/.android" "$builder/gradle"
chmod 700 "$builder/home/.android"
if [ -n "${FATHAKER_DEBUG_KEYSTORE:-}" ]; then
  if [ ! -f "$FATHAKER_DEBUG_KEYSTORE" ]; then
    echo "Pinned debug keystore not found: $FATHAKER_DEBUG_KEYSTORE" >&2
    exit 1
  fi
  cp -p "$FATHAKER_DEBUG_KEYSTORE" "$builder/home/.android/debug.keystore"
  chmod 600 "$builder/home/.android/debug.keystore"
fi
if [ "${FATHAKER_PRIME_GRADLE_CACHE:-0}" != "1" ]; then
  test -d "$builder/gradle/caches/modules-2"
fi
# Mount only this copy and dedicated caches. Omit Git, local configuration and signing material.
cp "$tools_dir"/package{,-lock}.json "$frontend_dir/capacitor.config.json" "$stage/"
rsync -a --exclude=build --exclude=.gradle --exclude=.idea --exclude=local.properties \
  --exclude=assets --exclude='*.keystore' --exclude='*.jks' --exclude=google-services.json \
  "$frontend_dir/android/" "$stage/android/"
if [ "$analytics" = staging ]; then
  cp "$FATHAKER_GOOGLE_SERVICES" "$stage/android/app/google-services.json"
fi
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
    gradle -PfathakerAnalytics=$analytics ${gradle_flags[*]}"
apk="$stage/android/app/build/outputs/apk/debug/app-debug.apk"
"$FATHAKER_NODE" "$frontend_dir/scripts/v2-product-site.mjs" apk "$apk" "$inventory"
apksigner_bin=$(find "$FATHAKER_SDK/build-tools" -maxdepth 2 -name apksigner | sort -V | tail -n 1 || true)
if [ -n "$apksigner_bin" ] && [ -x "$apksigner_bin" ]; then
  cert_info=$(JAVA_HOME="$FATHAKER_JDK" "$apksigner_bin" verify --print-certs "$apk")
  actual_sha256=$(printf '%s\n' "$cert_info" | awk '/Signer #1 certificate SHA-256 digest:/ {print tolower($NF)}')
  echo "APK_SIGNING_CERT_SHA256=$actual_sha256"
  if [ -n "${FATHAKER_EXPECTED_SIGNING_SHA256:-}" ]; then
    expected_sha256=$(printf '%s' "$FATHAKER_EXPECTED_SIGNING_SHA256" | tr -d ':' | tr '[:upper:]' '[:lower:]')
    if [ "$actual_sha256" != "$expected_sha256" ]; then
      echo "Signing certificate mismatch! expected=$expected_sha256 actual=$actual_sha256" >&2
      exit 1
    fi
  fi
elif [ -n "${FATHAKER_EXPECTED_SIGNING_SHA256:-}" ]; then
  echo "Cannot check the expected signing certificate: no apksigner in $FATHAKER_SDK/build-tools." >&2
  exit 1
fi
cp "$inventory" "$stage/site-inventory.json"
sha256sum "$apk"
