# Private Android Acceptance — Phase 6D (Schema-V2 · Capacitor 8 · SDK 36)

The Phase 6D owner-review APK is:
- **Path:** `/home/marwanmohamed/fathaker-quran-core-discovery-private/phase6d_scratch/Fathaker-v2-phase6d-debug.apk`
- **Application ID:** `com.fathaker.app` (provisional)
- **Version:** `versionCode 2` · `versionName "2.0.0-dev"`
- **Target / Min SDK:** `compileSdk 36` / `targetSdk 36` (Android 16) / `minSdk 24` (Android 7.0)
- **Toolchain:** Capacitor `8.7.1`, AGP `8.13.0`, Gradle `8.14.3`, OpenJDK `21.0.13.1`, Media3 `1.5.1`
- **Size:** **`20,251,626` bytes (`19.31 MiB`)**
- **SHA-256:** **`4e62bb34f91525643e05cb1953d1849d788f5575b86fdbd66f425d0ea67089bc`**
- **Signing:** Dedicated local debug keystore (matches prior private APK `Fathaker-ui-final-debug.apk` for in-place `adb install -r` upgrades; APK Signature Scheme v2 verified; release variant disabled).
- **Isolation:** Contains the owner's private development signed schema-v2 content release (`2026-12-10-p5-r1`) verified against pinned dev trust roots (`fathaker-dev-2026-k1`, `fathaker-dev-2026-k2`). Keep strictly on authorized owner test devices; never distribute publicly.

> **Physical-Device Status:** **PENDING OWNER TESTING** on Samsung Galaxy S24 Ultra. Automated emulator verification passed `10 / 10` gates on Android 12 (`API 31`, WebView `91.0.4472.114`), which is explicitly distinct from physical-device acceptance.

---

## Install on Samsung Galaxy S24 Ultra (USB Debugging)

No local content server or `adb reverse` is required to use the bundled signed core Quran library — the APK bootstraps and cryptographically verifies all packs and fonts locally from `https://localhost/content-v2/`, even in airplane mode.

1. On the Samsung Galaxy S24 Ultra, enable **Developer Options -> USB Debugging**, connect via USB, and approve the workstation RSA prompt.
2. Verify the APK checksum and device serial, then install (`-r` preserves existing data when upgrading over the prior private debug APK):

```bash
APK="$HOME/fathaker-quran-core-discovery-private/phase6d_scratch/Fathaker-v2-phase6d-debug.apk"
sha256sum "$APK"
# Expected: 4e62bb34f91525643e05cb1953d1849d788f5575b86fdbd66f425d0ea67089bc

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
| 1 | **Airplane Mode Cold First Launch:** Enable airplane mode, clear/fresh-install or launch from app drawer (test both Light & Dark system themes) | Adaptive icon & splash mark render crisply without clipping; status bar & navigation bar match theme surface edge-to-edge with zero punch-hole/gesture-pill overlap; signed core library initializes locally offline (`المصحف والمكتبة جاهزان بالكامل دون اتصال`). |
| 2 | **1421H Printed Mushaf & Flexible Mode (Offline):** Open pages 1, 2, 187, 604; swipe left/right; switch to Flexible Mode; adjust font scale; save bookmark & reading position | Digital Khatt V2 & Uthmanic Hafs shaping crisp; Madani Surah cartouche symmetrical with zero clipping; touch swipe navigates smoothly; saved position & bookmark appear on Home & Settings. |
| 3 | **Unified Search, Diacritics, Highlighting & Keyboard IME (Offline):** Search `الرحمن`, `الْحَمْدُ لِلَّهِ`, `فأتوا بسورة من مثله`; check keyboard opening/closing; open Mutashabihat modal & press gesture/system Back | Sub-100ms search; exact sub-ligature highlighting (`CSS.highlights` on modern WebView); bottom nav/player hide cleanly while Samsung Keyboard is open; Back closes Mutashabihat modal first without leaving Search. |
| 4 | **Settings, Rotation & Persistence:** Switch Light/Dark/System themes, favorite a radio station and an ayah, rotate to landscape and back, force-close from Settings and reopen | Zero horizontal overflow in portrait and landscape; all personal records (favorites, bookmarks, reading position, font scale, theme) persist cleanly. |
| 5 | **Native Media3 Background & Lock-Screen Audio:** Restore network; play a live radio station (allow Notification permission if prompted on Android 13+); switch stations; press Home; lock screen for 5–10 min; pause/resume from One UI lock screen & notification shade; swipe app away from Recents while playing; tap notification to return; stop player | Audio continues smoothly in background, screen-off, and after swiping app from Recents; lock-screen media card shows Arabic title, artwork, and play/pause controls; tapping card returns to Fathaker; stopping removes notification and foreground service. Note any Samsung One UI battery optimization prompt. |
| 6 | **Audio Focus & Route Changes:** Disconnect Bluetooth/wired headphones; receive a call or play audio in another app; toggle airplane mode mid-stream, reconnect & retry | Playback pauses cleanly on headset disconnect (noisy route) and yields on focus loss; offline interruption reports clearly and retry resumes cleanly. |
| 7 | **TalkBack & Large Text:** Enable Samsung TalkBack & larger system font size; navigate Home, Mushaf, Search, Radio, and Settings | Arabic RTL focus order, actionable names, and status announcements are intelligible; zero horizontal overflow. Record any unlabeled control or navigation friction. |
| 8 | **Share Sheet & About/Sources:** Share a station via Android Share Sheet; inspect `/المصادر/` and `/المكتبة/` | Share sheet exports clean `https://fathaker.com/radio/...` URL; offline integrity check (`فحص السلامة`) passes. |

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
frontend/android-toolchain/build-debug.sh "$P6D/android_site_bundled" "$BUILDER"

# 3. Run 10-gate Android qualification suite on disposable API 31 emulator
ANDROID_SERIAL=emulator-5594 \
  BUNDLED_APK="$P6D/Fathaker-v2-phase6d-debug.apk" \
  REMOTE_APK="$P6D/Fathaker-v2-phase6d-remote-debug.apk" \
  PREV_APK="$HOME/fathaker-readiness-private/ui-final/Fathaker-ui-final-debug.apk" \
  PUBLISHED_REPO="$PRIV/phase6c_scratch/published_repo" \
  OUT_DIR="$P6D/android_evidence" \
  node frontend/tests/v2-phase6d-android.mjs
```
