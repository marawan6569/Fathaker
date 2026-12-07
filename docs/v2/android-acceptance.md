# Private Android acceptance

The owner review APK is `~/fathaker-readiness-private/Fathaker-qualified-debug.apk`. It contains the owner's private local development data. Keep it on the authorized test devices. Package ID `com.fathaker.app` is provisional. It uses a dedicated debug signature. Size is **18,112,850 bytes** and SHA-256 is **`12e01e014f5b91a97c96f4f4fb31f02edf805040b178ef63076e206f7230baf2`**.

## Install on an approved test phone

1. Record the phone model, Android version, Android System WebView version, navigation mode and free space. Use a device the owner has explicitly approved. Keep an existing installation and its data if its package or signing identity is unknown.
2. On that device, enable USB debugging, connect by USB and approve the workstation when Android asks. Run the following from the workstation, replacing the serial with the approved device's value.

```bash
R="$HOME/fathaker-readiness-private"
sha256sum "$R/Fathaker-qualified-debug.apk"
adb devices -l
DEVICE_SERIAL='approved-device-serial'
adb -s "$DEVICE_SERIAL" install -r "$R/Fathaker-qualified-debug.apk"
adb -s "$DEVICE_SERIAL" shell am start -n com.fathaker.app/.MainActivity
```

3. If Android reports a signing mismatch, stop and record it. Uninstalling the existing app deletes its local records. A second device or separate test profile avoids that loss.

## Checklist for the device owner

Record PASS, FAIL or UNRUN for each row, with the action, observed result and screenshot or timestamp. Keep any private screenshots with the APK.

| Exercise | Expected result |
|---|---|
| Enable airplane mode before first launch, open فذكر, wait for the library | Home and native navigation open locally. Verified Ready appears once. There is no web footer or PWA install prompt. |
| Open the first, middle and last Mushaf pages, save a reading position, adjust the reader font | Correct Arabic text, marks and page controls. The saved position is available on Home. No clipped marks or hidden controls in either orientation. |
| Search with and without marks, follow a result, inspect Mutashabihat and use Back | Results and related references work in airplane mode. A range supported by the source may be highlighted. Back closes the dialog first and restores the prior view. |
| Favorite a station, switch the theme, switch apps and force-close/reopen Fathaker | Favorite, saved page, reader scale and theme persist. Broadcast streaming requires a connection. |
| Restore connectivity. Play a known station, switch to another, move between Radio, Search and the reader | One station plays at a time. The compact and expanded player stay synchronized. Play/pause and volume work. |
| Switch apps, lock the phone for ten minutes, pause and resume from the lock screen and notification | The selected station continues without the WebView in the foreground. System controls update the same session. Note any vendor battery restriction encountered. |
| Disconnect wired headphones and a Bluetooth headset, then reconnect. Try a call or other app taking audio focus | Playback responds to route and focus changes. Check that audio does not unexpectedly blare through the speaker. Record whether resumption required an explicit tap. |
| Toggle airplane mode during a stream, reconnect, then retry | The app reports interruption or lack of connectivity. Retrying plays the selected station once. Reading and search stay available. |
| Open the native Share Sheet on a station, rotate, open/close the keyboard in search, use gesture and system Back | The share payload is a public Fathaker route. Navigation, player and search actions remain reachable around the keyboard and device insets. |
| Enable TalkBack on the authorized device, explore tabs, source controls, search results and notifications | RTL reading order, actionable names and state announcements are intelligible. Record any unlabeled control or inaccessible focus target. |
| Open More, inspect About and credits, stop playback and dismiss the player | Branding and actual configured links are present. The foreground playback notification and service are removed after stopping. |

The emulator automated run used Android 12/API 31, WebView 91, an isolated AVD, real Media3 playback and injected system inputs. The emulator’s swipe lock screen showed the media controls and paused and resumed the same session. The application targets API 35. Physical interruptions, secure lock-screen behavior on a real phone, TalkBack, current API 35+ edge-to-edge behavior and manufacturer-specific power management require separate device evidence.

## Rebuild privately on the review workstation

Run from the readiness worktree. The source and library used for the private site are already available on this workstation. The single-release build script stages an independent project in a private scratch directory. It accepts an already populated, dedicated Gradle dependency cache. The registry install has no host credentials and the CLI sync and Gradle tasks run in an unprivileged, offline container.

```bash
cd "$HOME/Documents/work/Fathaker-readiness"
R="$HOME/fathaker-readiness-private"
C="$HOME/fathaker-phase0-FO0IJBtD/C"
export FATHAKER_NODE="$HOME/fathaker-phase0-FO0IJBtD/B/runtime/bin/node"
export FATHAKER_NPM=/usr/local/lib/node_modules/npm
export FATHAKER_JDK="$R/builder/jdk"
export FATHAKER_SDK="$C/sdk"
export FATHAKER_GRADLE="$C/gradle-download/gradle-8.11.1"
frontend/android-toolchain/build-debug.sh "$R/qualified" "$R/builder"
```

The script prints the resulting APK path and digest. File-identical repeats require the same inputs, versions and isolated debug identity. A clean debug keystore legitimately changes the APK signature. The packaged Android app uses local assets with no remote server setting. The release variant remains disabled pending the security and rights review.

## Preview and replay

```bash
cd "$HOME/Documents/work/Fathaker-readiness/frontend"
R="$HOME/fathaker-readiness-private"
L="$HOME/fathaker-foundation-local.AKUHlBBH"
P="$HOME/fathaker-parity-local.EJvz6Ewz"
export PATH="$HOME/fathaker-phase0-FO0IJBtD/B/runtime/bin:$PATH"
npm ci && npm run check && npm test && npm run build
SLOW_INSTALL=1 npm run test:pwa && WEB_LOCKS=1 npm run test:pwa
npm run build -- "$L/library" "$P/media"
# Last line is a new private static build. The reviewed candidate is $R/qualified.
PREVIEW_ORIGIN=http://127.0.0.1:4185 EVIDENCE_DIR="$R" node tests/readiness.mjs
BUILD_DIR="$R/qualified" WEB_LOCKS=1 ORACLE_FILE="$P/oracle.json" npm run test:pwa
PREVIEW_ORIGIN=http://127.0.0.1:4185 ORACLE_FILE="$P/oracle.json" node tests/corpus-pages.mjs
PREVIEW_ORIGIN=http://127.0.0.1:4185 node tests/private-ui.mjs
BUILD_DIR="$R/qualified" EVIDENCE_DIR="$R" node tests/parity.mjs
```

The running services can be restarted with `systemctl --user restart fathaker-product-review fathaker-product-gallery`. If their transient units disappear after reboot, recreate them from the frontend directory.

```bash
R="$HOME/fathaker-readiness-private"
systemd-run --user --collect --unit=fathaker-product-review \
  "$HOME/fathaker-phase0-FO0IJBtD/B/runtime/bin/node" "$PWD/scripts/preview.mjs" "$R/candidate" 4185
systemd-run --user --collect --unit=fathaker-product-gallery \
  /usr/bin/python3 -m http.server 4189 --bind 127.0.0.1 --directory "$R/gallery"
```

For emulator-only replay install the debug APK in a disposable AVD. The optional `--fresh` argument clears only Fathaker's records in the selected emulator. `FOCUS_PROBE=1` requires the pre-existing Phase 0 test app in that emulator. `CHECK_PUBLIC_MEDIA=1` opts into the two sampled catalog stations. `LOCKSCREEN_CHECK=1` exercises the English-language emulator swipe lock screen and restores its prior lock-screen setting. The script rejects physical-device serials.

```bash
ANDROID_SERIAL=emulator-5594 EVIDENCE_DIR="$R" BUILD_DIR="$R/qualified" ORACLE_FILE="$P/oracle.json" \
  CHECK_PUBLIC_MEDIA=1 FOCUS_PROBE=1 LOCKSCREEN_CHECK=1 node tests/android.mjs --fresh
```

The workstation has a dedicated headless AVD in the private evidence directory. It uses API 31 and the host's installed emulator binary. From the frontend directory, restart it if needed, then install the qualified APK only on that emulator.

```bash
R="$HOME/fathaker-readiness-private"
systemd-run --user --collect --unit=fathaker-readiness-emulator \
  --setenv=ANDROID_SDK_ROOT="$HOME/Android/Sdk" --setenv=ANDROID_AVD_HOME="$R/avd" \
  --setenv=ANDROID_EMULATOR_HOME="$R/emulator" "$HOME/Android/Sdk/emulator/emulator" \
  -avd Fathaker -port 5594 -no-window -no-snapshot -no-boot-anim -no-audio -gpu swiftshader_indirect
adb -s emulator-5594 wait-for-device
adb -s emulator-5594 install -r "$R/Fathaker-qualified-debug.apk"
```
