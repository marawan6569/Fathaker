# Private Android Acceptance — Phase 6D (Schema-V2 · Capacitor 8 · SDK 36)

The Phase 6D owner-review APK (`versionCode 4` — fixes overlapping Surah/Ayah action panels on Mushaf ↔ Radio return while preserving immersive printed Mushaf, reversed RTL swipe, and pinned private signing identity) is:
- **Path:** `/home/marwanmohamed/fathaker-quran-core-discovery-private/phase6d_scratch/Fathaker-v2-phase6d-vc4-debug.apk`
- **Application ID:** `com.fathaker.app` (provisional)
- **Version:** `versionCode 4` · `versionName "2.0.0-dev.3"` (upgrades in place over the installed `versionCode 3` Phase 6D APK)
- **Target / Min SDK:** `compileSdk 36` / `targetSdk 36` (Android 16) / `minSdk 24` (Android 7.0)
- **Toolchain:** Capacitor `8.7.1`, AGP `8.13.0`, Gradle `8.14.3`, OpenJDK `21.0.13.1`, Media3 `1.5.1`
- **Size:** **`20,257,522` bytes (`19.32 MiB`)**
- **APK SHA-256:** **`59a7168e7987bd0e4fa3b58b27b5eb3841cec65eb189bf36a646e246b67dc36c`** (bit-for-bit reproducible across two clean offline builds)
- **Signing Certificate Fingerprint (`apksigner verify --print-certs`):**
  - **DN:** `C=US, O=Android, CN=Android Debug`
  - **SHA-256:** **`1d8a24ea72b30faabb0da0bf750d51be52dc2b991d7f70c97740ebd40064e5ec`** (exact match with installed Phase 6D `versionCode 2` / `versionCode 3` APKs; pinned outside Git via `FATHAKER_DEBUG_KEYSTORE`; release variant disabled)
  - **SHA-1:** `cd17c17603b86ad87006e332ecbb73e4c8b33192`
- **Isolation:** Contains the owner's private development signed schema-v2 content release (`2026-12-10-p5-r1`) verified against pinned dev trust roots (`fathaker-dev-2026-k1`, `fathaker-dev-2026-k2`). Keep strictly on authorized owner test devices; never distribute publicly.

> **Physical-Device Status:** **PENDING FINAL OWNER ACCEPTANCE** on Samsung Galaxy S24 Ultra (`versionCode 4`). Automated emulator verification passed all gates (`A2–A11` + unchanged `A1` = `11/11`) on Android 12 (`API 31`, WebView `91.0.4472.114`), including in-place `versionCode 3 -> 4` upgrade and the 3-cycle Mushaf ↔ Radio lifecycle regression, which is explicitly distinct from physical-device acceptance.

---

## Install on Samsung Galaxy S24 Ultra (USB Debugging)

No local content server or `adb reverse` is required to use the bundled signed core Quran library — the APK bootstraps and cryptographically verifies all packs and fonts locally from `https://localhost/content-v2/`, even in airplane mode.

1. On the Samsung Galaxy S24 Ultra, enable **Developer Options -> USB Debugging**, connect via USB, and approve the workstation RSA prompt.
2. Verify the APK checksum and device serial, then install (`-r` preserves existing data when upgrading over the prior private debug APK):

```bash
APK="$HOME/fathaker-quran-core-discovery-private/phase6d_scratch/Fathaker-v2-phase6d-vc4-debug.apk"
sha256sum "$APK"
# Expected: 59a7168e7987bd0e4fa3b58b27b5eb3841cec65eb189bf36a646e246b67dc36c

adb devices -l
DEVICE_SERIAL='<your-s24-ultra-serial>'

# Record device metadata for the acceptance ledger:
adb -s "$DEVICE_SERIAL" shell getprop ro.product.model
adb -s "$DEVICE_SERIAL" shell getprop ro.build.version.release
adb -s "$DEVICE_SERIAL" shell dumpsys package com.google.android.webview | grep versionName | head -n 2

# Install (in-place upgrade preserving prior private build data):
adb -s "$DEVICE_SERIAL" install -r "$APK"
adb -s "$DEVICE_SERIAL" shell am start -n com.fathaker.app/.MainActivity
```

3. If Android reports `INSTALL_FAILED_UPDATE_INCOMPATIBLE` (signing mismatch against a different unknown build), stop and record it rather than uninstalling blindly so existing user records are not lost.
4. *(Optional)* Only if you also want to browse the standalone web preview in mobile Chrome on the phone:
   `adb -s "$DEVICE_SERIAL" reverse tcp:4200 tcp:4200` and open `http://127.0.0.1:4200/`.

---

## Concise Physical-Device Acceptance Checklist (Galaxy S24 Ultra)

Record **PASS**, **FAIL**, or **UNRUN** for each row with Android version, One UI version, WebView version, and screenshots for any mismatch.

| # | Exercise | Expected Result |
|---|---|---|
| 1 | **In-Place Upgrade Over Installed Phase 6D APK (`vc3 -> vc4`):** Run `adb install -r` directly over the currently installed `versionCode 3` APK (do NOT uninstall) | Installs cleanly with `Success` (zero `INSTALL_FAILED_UPDATE_INCOMPATIBLE`); existing theme, reading position, favorites, and bookmarks remain intact. |
| 2 | **Mushaf ↔ Radio Lifecycle & Single Action Panel (Bug Fix Verification):** Open Page 4 (Al-Baqarah), long-press Ayah 20, close (and also test leaving while open), navigate to Radio and start a live radio station, return to Mushaf via bottom nav and via Home "متابعة القراءة"; repeat while playing, paused, and after Home/resume; quick-tap to reveal controls, then long-press Ayah 20 | Exact Page 4 is restored with **zero** stale action panels; radio playback never jumps the Mushaf; quick tap shows Surah/nav controls only; long-press shows **only** the Ayah action panel (no Surah buttons behind or overlapping). |
| 2 | **Immersive Printed Mushaf & Geometry Stability:** Open `/verses/mushaf/` (pages 1, 50, 282) in Light and Dark themes; tap center of page to reveal overlays; wait ~3 seconds; interact with toolbar controls; open Settings/Surah/Division/Mutashabihat dialogs; tap `إظهار القوائم` to exit immersive mode and leave Mushaf | Printed Mushaf fills the screen edge-to-edge (~`+24%` larger font, `100%` usable height, Android system bars hidden without punch-hole overlap); quick tap reveals floating overlays with **zero** shift/reflow and **no** accidental verse selection; controls auto-hide after ~3s, reset on interaction, and stay open while menus/dialogs are open; exiting or leaving Mushaf restores normal system bars & nav. |
| 3 | **Reversed RTL Physical Mushaf Swipe & Long-Press Verse Actions:** On page 50, slide finger **LEFT -> RIGHT** (50 -> 51) and **RIGHT -> LEFT** (51 -> 50); verify clamps at pages 1 & 604; verify Android edge-swipe Back still works cleanly; **long-press** (~0.5s) any Quran word | Finger **LEFT -> RIGHT** advances next page (`50 -> 51`); **RIGHT -> LEFT** returns previous page (`50 -> 49`) with matching slide animation; diagonal/edge swipes do not misfire; long-press opens the floating Ayah Action Bar (Play, Mutashabihat, Copy, Favorite, Bookmark) cleanly. |
| 4 | **Flexible Mode, Landscape Rotation & Offline Reading:** Switch to Flexible Mode (`85%–150%`), rotate to landscape & back, toggle airplane mode and reopen | Flexible mode and landscape (`660px` centered sheet, `25px` text) work smoothly with zero overflow; offline reading works cleanly in airplane mode. |
| 5 | **Unified Search, Diacritics, Highlighting & Keyboard IME (Offline):** Search `الرحمن`, `الْحَمْدُ لِلَّهِ`, `فأتوا بسورة من مثله`; open Mutashabihat modal & press gesture Back | Sub-100ms search; exact sub-ligature highlighting (`CSS.highlights` on modern WebView); bottom nav/player hide while Samsung Keyboard is open; Back closes Mutashabihat modal first without leaving Search. |
| 6 | **Native Media3 Background & Lock-Screen Audio:** Restore network; play a live radio station; press Home; lock screen; pause/resume from lock screen & notification shade; swipe app from Recents while playing; tap card to return; stop | Audio continues smoothly in background, screen-off, and after Recents removal; lock-screen card shows Arabic title & artwork; stopping removes notification and foreground service. |
| 7 | **TalkBack & Large Text:** Enable Samsung TalkBack & larger system font size; verify accessible reveal/exit controls in Mushaf and RTL focus order across routes | Arabic RTL focus order, actionable names, and immersive exit controls are accessible with zero horizontal overflow. |

---

## Log Collection & Troubleshooting

Capture clean diagnostic logs over USB if any issue occurs:

```bash
DEVICE_SERIAL='<your-s24-ultra-serial>'
OUT="$HOME/fathaker-quran-core-discovery-private/phase6d_scratch/s24_ultra_logs"
mkdir -p "$OUT"

# 1. Live app + Media3 + WebView console logcat
adb -s "$DEVICE_SERIAL" logcat -d -v threadtime \
  Chromium:V Capacitor:V FathakerAudio:V PlaybackService:V ExoPlayerImpl:V MediaSession:V AndroidRuntime:E *:S \
  > "$OUT/logcat.txt"

# 2. MediaSession & Notification state snapshot
adb -s "$DEVICE_SERIAL" shell dumpsys media_session > "$OUT/media_session.txt"
adb -s "$DEVICE_SERIAL" shell dumpsys notification --noredact > "$OUT/notification.txt"

# 3. Screenshot capture
adb -s "$DEVICE_SERIAL" exec-out screencap -p > "$OUT/screen_$(date +%H%M%S).png"
```

- **No media notification on Android 13–16:** Check *Settings -> Apps -> فذكر -> Notifications* (must be enabled; the app requests `POST_NOTIFICATIONS` on first playback start).
- **Background audio pauses after several minutes on Samsung One UI:** Check *Settings -> Apps -> فذكر -> Battery* (set from *Restricted* to *Unrestricted* or *Optimized* and note the default behavior in the checklist).
- **Chrome DevTools live WebView inspection on S24 Ultra:** Connect USB, open `chrome://inspect/#devices` on desktop Chrome, and inspect `com.fathaker.app` (`https://localhost`).

---

## Reproducible Offline Rebuild (Workstation)

```bash
export PATH="$HOME/fathaker-phase0-FO0IJBtD/B/runtime/bin:$PATH"
PRIV="$HOME/fathaker-quran-core-discovery-private"
P6D="$PRIV/phase6d_scratch"
BUILDER="$PRIV/phase6d_builder"

# 1. Build integrated schema-v2 site with bundled signed core release (Strategy A)
FATHAKER_BUNDLE_V2_CONTENT=1 node frontend/scripts/build-v2-product.mjs \
  "$P6D/android_site_bundled" \
  "$PRIV/phase6c_scratch/published_repo" \
  "$HOME/fathaker-parity-local.EJvz6Ewz/media" \
  private_development \
  channels/private-dev.json

# 2. Build offline debug APK inside isolated unprivileged container
export FATHAKER_JDK="$HOME/fathaker-readiness-private/builder/jdk"
export FATHAKER_SDK="$BUILDER/sdk"
export FATHAKER_GRADLE="$BUILDER/gradle-dist/gradle-8.14.3"
export FATHAKER_NODE="$HOME/fathaker-phase0-FO0IJBtD/B/runtime/bin/node"
export FATHAKER_NPM="/usr/local/lib/node_modules/npm"
export FATHAKER_DEBUG_KEYSTORE="$PRIV/phase6d_keystore/fathaker-private-debug.keystore"
export FATHAKER_EXPECTED_SIGNING_SHA256="1d8a24ea72b30faabb0da0bf750d51be52dc2b991d7f70c97740ebd40064e5ec"
frontend/android-toolchain/build-debug.sh "$P6D/site_strategy_a" "$BUILDER"

# 3. Run Android qualification suite on disposable API 31 emulator (including vc2 -> vc3 upgrade)
ANDROID_SERIAL=emulator-5594 \
  BUNDLED_APK="$P6D/Fathaker-v2-phase6d-debug.apk" \
  PREV_APK="$P6D/Fathaker-v2-phase6d-vc2-prev.apk" \
  PUBLISHED_REPO="$PRIV/phase6c_scratch/published_repo" \
  OUT_DIR="$P6D/emulator_evidence_vc3" \
  node frontend/tests/v2-phase6d-android.mjs
```
