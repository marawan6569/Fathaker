# Fathaker V2 — Phase 6D: Mobile & Platform Qualification

**Status:** **OWNER ACCEPTED — CLOSED (Implemented Android Scope, Checkpointed on `origin/v2`)** (`main` [`fc5c3b3aba3b5133faa396701731f66426c08c0b`] untouched; NOT merged into `main`; NOT publicly deployed; Phase 6E **READY — NOT STARTED**; planned new search feature awaiting separate owner instructions). The owner tested **`versionCode 5`** (`Fathaker-v2-phase6d-vc5-debug.apk`) on a physical **Samsung Galaxy S24 Ultra** and accepted the complete Android acceptance checklist (immersive Mushaf reading, reversed RTL page turns, action-panel mutual exclusion, radio navigation, reading-position persistence, Search restoration, in-place APK updates, and Android Back button/gesture behavior). Physical iOS/Xcode qualification, live TalkBack accessibility testing, and all other independent release gates remain explicitly **UNRUN / PENDING / DEFERRED** (never claimed passed).

- **Phase 6C Starting Baseline (`origin/v2`):** `e9b86584499d9c9643244b993ec44988b39b5cdc` (Phase 6C Closed)
- **Protected Production `main`:** `fc5c3b3aba3b5133faa396701731f66426c08c0b` (untouched)
- **Final Owner-Accepted Private Debug APK (Strategy A — Bundled Signed Core, `versionCode 5`):** `~/fathaker-quran-core-discovery-private/phase6d_scratch/Fathaker-v2-phase6d-vc5-debug.apk`
  - **Application ID:** `com.fathaker.app` (provisional)
  - **Version:** `versionCode 5`, `versionName "2.0.0-dev.4"` (in-place upgrade verified over `versionCode 4`)
  - **Size:** `20,261,499` bytes (`19.32 MiB`)
  - **APK SHA-256:** `80d2be542c34d3bf496e08298a39edcf5e4df52fa9ae6bcbe71aa92afcd12634` (bit-for-bit reproducible offline rebuild verified across two clean builds; `0` private keys / `0` excluded fonts)
  - **APK Signing Certificate Fingerprint (`apksigner` verified — preserved from installed `versionCode 2` / `3` / `4` APKs):**
    - **SHA-256:** `1d8a24ea72b30faabb0da0bf750d51be52dc2b991d7f70c97740ebd40064e5ec`
    - **SHA-1:** `cd17c17603b86ad87006e332ecbb73e4c8b33192`
    - Keystore securely pinned outside Git and portable review archives (`FATHAKER_DEBUG_KEYSTORE` + fail-closed `FATHAKER_EXPECTED_SIGNING_SHA256` check in `build-debug.sh`; separate from Quran content Ed25519 keys and future store signing).
- **Live Previews:**
  - Integrated Schema-V2 Product Web Preview: `http://127.0.0.1:4200/`
  - Interactive Architecture & Qualification Report: `http://127.0.0.1:4195/#p6d`

---

## 1. Android Toolchain Qualification (Capacitor 8 / SDK 36)

Phase 6D upgraded the Android builder and native shell cleanly from Capacitor `7.6.11` / AGP `8.7.2` / Gradle `8.11.1` / SDK `35` (which required a temporary scoped `tar@8.1.8` npm override) to **Capacitor 8.7.1 / AGP 8.13.0 / Gradle 8.14.3 / SDK 36** with **zero overrides** and **zero npm vulnerabilities**.

| Component | Phase 6C Baseline | Phase 6D Verified Toolchain | Notes |
|---|---|---|---|
| `@capacitor/core`, `@capacitor/android`, `@capacitor/cli` | `7.6.11` (scoped `tar@8.1.8` override) | **`8.7.1`** (**override removed**) | Resolves `tar@8.1.9` natively; `npm audit --audit-level=low` = **`0` vulnerabilities** |
| Android Gradle Plugin (AGP) | `8.7.2` | **`8.13.0`** | Official Capacitor 8.7.1 template version |
| Gradle | `8.11.1` | **`8.14.3`** | Checksum-pinned (`bd71102213493060956ec229d946beee57158dbd89d0e62b91bca0fa2c5f3531`) |
| JDK | `21.0.13.1` | **`21.0.13.1`** | Self-contained OpenJDK 21 |
| `compileSdk` / `targetSdk` | `35` / `35` | **`36` / `36`** (Android 16) | Official `platform-36_r02.zip` + `build-tools` `35.0.0` & `36.0.0` (SHA-1 verified) |
| `minSdk` | `23` | **`24`** (Android 7.0 Nougat) | Matches Capacitor 8.7.1 minimum supported Android version |
| AndroidX | Core `1.15.0`, Activity `1.9.2`, SplashScreen `1.0.1`, WebKit `1.12.1` | Core `1.17.0`, Activity `1.11.0`, AppCompat `1.7.1`, SplashScreen `1.2.0`, WebKit `1.14.0` | Official Capacitor 8.7.1 template alignment |
| Media3 (`media3-exoplayer`, `media3-session`) | `1.5.1` | **`1.5.1`** (preserved) | Verified compatible with AGP 8.13.0, SDK 36, minSdk 24, and existing `PlaybackService` |
| Isolated Docker Builder | `--cap-drop ALL --security-opt=no-new-privileges --network none` | **Preserved** (`build-debug.sh`) | Offline `:app:assembleDebug` = `BUILD SUCCESSFUL in 15s`; two clean builds matched byte-for-byte (`4e62bb34...`) |
| Release Build Variant | Disabled (`variant.enable = false`) | **Disabled** (preserved) | Blocked pending production signing keys, rights clearance, and owner release approval |

**Supported Android Versions:** Android 7.0 (`API 24`) through Android 16 (`API 36`), including Samsung Galaxy S24 Ultra (Android 14/15/16). Automated emulator qualification ran on Android 12 (`API 31`, x86_64, Android System WebView `91.0.4472.114`). No newer local emulator system image is installed on the host (`~/Android/Sdk/emulator` v31.2.8.0); Android 14/15/16 edge-to-edge behavior requires physical device verification on the owner's Galaxy S24 Ultra.

---

## 2. Integrated Schema-V2 Android Application

The Android APK packages the actual owner-approved schema-v2 SvelteKit product (`frontend/scripts/build-v2-product.mjs` in explicit `private_development` mode with compile-time pinned dev trust roots `fathaker-dev-2026-k1`, `fathaker-dev-2026-k2`) — NOT the legacy schema-v1 frontend or isolated preview harness.

Preserved end-to-end inside Capacitor WebView:
- Approved Fathaker Arabic RTL branding, adaptive vector launcher & AndroidX SplashScreen (`launch_mark.xml`), native 5-tab bottom navigation (`الرئيسية`, `الإذاعات`, `البحث`, `المصحف`, `المزيد`), no web footer or PWA install prompt.
- 1421H Printed Mushaf (all **604 pages**, **9,046 lines**, **83,668 tokens**, **6,236 ayahs**, **114 surahs**), **Digital Khatt V2** (`DigitalKhattV2.woff2`), **UthmanicHafs_V22** (`UthmanicHafs_V22.woff2`), Surah/Juz header ligatures, and Flexible Reading Mode.
- Unified Uthmani + Imla'i default search (`norm-v1`), partial-diacritic matching, shaping-safe highlighting (`CSS.highlights` on modern engines; verified `<mark data-match=...>` fallback on WebView 91).
- Mutashabihat modal & explorer with canonical word ranges (`كلمات X–Y`).
- Favorites (ayahs + stations), bookmarks, reading position, font scale, and light/dark/system theme consolidated in `fathaker-product-v2`'s `personal` IndexedDB store.
- Radio directory (163 stations with packaged WebP thumbnails/artwork) & persistent Media3 player.
- Full detached Ed25519 signature verification (`fathaker-sig-v1`), canonical SHA-256 verification, AJV schema validation, anti-replay `ChannelTrustState`, atomic activation, repair, and rollback.
- Production fail-closed build (`FATHAKER_CLIENT_MODE=production`) verified separately: `33` JS bundles audited with `0` dev hooks, `0` dev keys, `0` private keys.

---

## 3. Native Offline Bootstrap: Strategy A vs. Strategy B Evaluation

Two native initial-content delivery strategies were built, installed, and measured on `emulator-5594` (API 31, WebView 91.0.4472.114):

| Metric | Strategy A — Bundled Signed Core Release (Recommended) | Strategy B — Remote Download on First Launch |
|---|---|---|
| **Debug APK Size** | **`20,251,626` B (`19.31 MiB`)** (+`3.01 MiB` delta) | `17,096,653` B (`16.30 MiB`) |
| **Installed Footprint (APK + App Data)** | **`29.15 MiB`** (`19.31 MiB` APK + `9.84 MiB` IDB/Cache) | `17.08 MiB` before content (~`26.1 MiB` after download) |
| **Bundled Signed Files** | `17` exact signed files (`9.09 MiB` raw -> `3.01 MiB` ZIP-compressed in APK) | `0` |
| **Cold Launch (`am start -W`)** | `967 ms` (first launch); `626–706 ms` (steady state) | `922 ms` |
| **First Launch Completely Offline (Airplane Mode)** | **PASS (`readyOffline: true`)** — full Ed25519 + SHA-256 + schema + atomic activation in `1,566.6 ms` installer time (`6,801 ms` total wall from cold `pm clear`) | **FAIL (`interrupted`, `readyOffline: false`)** — unusable without network |
| **Origin / Security Model** | Strictly same-origin (`https://localhost/content-v2/...`), strict `connect-src 'self'`, `allowMixedContent: false`, zero CORS required | Crosses origin boundary (`https://localhost` -> remote host); rejected by `resolveSafeContentUrl` unless an explicit HTTPS + CORS origin allowlist is added |
| **Verification Pipeline** | 100% identical `V2OfflineInstaller` Ed25519 + SHA-256 + schema + compatibility + atomic-activation pipeline | Same pipeline over HTTPS |
| **Offline Font Loading Without SW** | `MushafFontManager` reads verified `ArrayBuffer` directly from Cache Storage (`V2_ASSET_CACHE`), supporting both bundled and future OTA-updated font hashes | Same Cache Storage loader after download |

**Recommendation:** **Strategy A (Bundled Signed Core Library)** is technically superior, compact (`+3.01 MiB` APK delta, `19.31 MiB` total APK), strictly same-origin, and guarantees immediate 100% offline first-launch readiness while preserving the exact cryptographic verification and content-addressed update architecture. For any future public store build, only a `public_eligible` signed release cleared through the independent rights/licensing and scholarly approval gates may be bundled (`build-v2-product.mjs` enforces this fail-closed check for `clientMode === "production"`).

**Embedded Capacitor WebView Capabilities Verified (API 31, WebView 91.0.4472.114):**
- `location.origin === "https://localhost"`, `window.isSecureContext === true`
- `indexedDB`: PASS (`fathaker-product-v2`, single-read verified pack consumption)
- `caches` (Cache Storage): PASS (all 4 WOFF2 fonts verified and loaded as `ArrayBuffer` via `FontFace`)
- `navigator.serviceWorker.controller`: `false` (intentionally disabled in Capacitor native shell; offline routing served by Capacitor local asset server + Cache Storage)
- `crypto.subtle` (SHA-256 / SHA-512): PASS; native Web Crypto Ed25519 unavailable (`NotSupportedError`) -> **strict RFC 8032 `@noble/ed25519@3.3.0` (`zip215: false`) fallback verified PASS**!
- `CSS.highlights`: `false` on WebView 91 -> **shaping-safe `<mark data-match=...>` fallback verified PASS** (while modern Chromium verified `CSS.highlights` PASS in Phase 6A regression).

---

## 4. Mobile UI/UX & Visual Verification

Hardened for Android 7–16 (`API 24–36`) and WebView 91–145+:
- **Edge-to-Edge & Safe Areas (`MainActivity.java`, `capacitor.config.json`):** Configured `SystemBars.insetsHandling = "disable"` to avoid listener collisions with Capacitor 8's built-in `SystemBars`, and implemented unified `WindowCompat.setDecorFitsSystemWindows(window, false)` + theme-matched decor background (`#ffffff` / `#16322d`) + transparent system bars + `WindowInsetsControllerCompat` light/dark bar icons + single `OnApplyWindowInsetsListener` applying `systemBars() | displayCutout() | ime()` padding cleanly on `android.R.id.content` (verified native WebView bounds `[0,48][720,1280]` on API 31).
- **WebView 91 CSS Fixes Caught by Visual Review:**
  1. `mushaf.css`: `.mushaf-v2-madani-cartouche` replaced `auto minmax(0, 1fr) auto` + `aspect-ratio` on `<svg>` with explicit `--cap-h` / `--cap-w: calc(var(--cap-h) * 64 / 46)` so Chrome 91's 300px intrinsic SVG grid bug cannot distort the Madani Surah header cartouche (verified pixel-symmetric on both Printed 1421H and Flexible modes).
  2. `shell.css` & `AudioPlayer.svelte`: added `html.has-player` class alongside `:has(#bottom-player)` and `100vh` fallback before `100dvh` for WebView 91 compatibility; added explicit `margin: auto` to `dialog.similar-sheet`; ensured `min-height: 44px` on mobile search/page inputs.
- **Navigation, Gestures, Rotation & IME:** Verified Android Back closes `dialog[open]` -> `details[open]` -> `.mushaf-v2-ayah-close` before `web.canGoBack()` / `moveTaskToBack(true)`; IME keyboard visibility sets `html.ime-open` to hide bottom nav & compact player; landscape rotation preserves theme with `0` horizontal overflow; OS `font_scale=1.3` survives Activity recreation with `0` horizontal overflow.

### 4.1 Owner Feedback Polish: Immersive Printed Mushaf & Reversed RTL Swipe (`versionCode 3`)

Following the owner's first physical-device test on Samsung Galaxy S24 Ultra, three targeted refinements were implemented and qualified:

1. **Immersive Printed Mushaf Reading Mode (`MushafReader.svelte`, `MushafPrintedPage.svelte`, `MushafNavBar.svelte`, `mushaf.css`, `shell.css`, `+layout.svelte`, `MainActivity.java`, `FathakerDevice.java`):**
   - Automatically enters full-viewport immersive reading on smartphones and native Android in **Printed 1421H Mode** (`variant="product" && mode="printed"`), while leaving **Flexible Mode** and **Desktop (`>= 768px` non-native)** completely unchanged.
   - Hides the global header, bottom navigation, intro header, reader toolbar, page stepper, offline notice banner, and persistent audio bar while reading, and calls `FathakerDevice.immersive({ enabled: true, dark })` to hide Android system bars via `WindowInsetsControllerCompat` (`BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE`) while respecting `displayCutout()` punch-hole insets. Normal system bars and chrome always restore when exiting immersive mode, switching to Flexible Mode, or leaving `/verses/mushaf/`.
   - **Zero-Reflow Floating Overlays & Auto-Hide:** Tapping any neutral reading area (or quick-tapping the page in immersive touch mode — with zero accidental verse selection) reveals controls as fixed overlays with **`0.0 px` geometry delta** across `.mushaf-v2-sheet` and every `.mushaf-v2-line-ayah`. Controls auto-hide after **3 seconds** of inactivity; interacting with controls resets the timer; auto-hide suspends automatically while the Ayah Action Bar, Settings popover, Surah menu, Division `<dialog>`, Mutashabihat modal, or active page input is open, and resumes once closed.
   - **Verse Selection, Accessibility & Reduced Motion:** Long-press (`>= 420 ms` stationary touch, `< 10 px` movement) selects any Quran word and opens the floating Ayah Action Bar (preserving keyboard `Enter`/`Space`, desktop mouse click, and TalkBack synthetic clicks). An accessible focus-reveal button (`إظهار أدوات التنقل في المصحف`) and toolbar exit toggle (`إظهار القوائم` / `ملء الشاشة`, `data-testid="mushaf-immersive-toggle"`) guarantee reliable exit/re-entry. Respects `@media (prefers-reduced-motion: reduce)` (`0s` transitions, `animation: none`).

   **Measured Before vs. After Printed Mushaf Viewport & Font Size (Page 50 — Canonical 1421H 15-Line Layout, Zero Distortion, Zero Overflow):**

   | Viewport | Usable Sheet Height (Before -> After) | Usable Lines Width (Before -> After) | Rendered Font Size Median [Min–Max] (Before -> After) | Single-Screen Fit |
   |---|---|---|---|---|
   | **Galaxy S24 Ultra (`412×915`)** | `652.8 px` (`71.3%`) -> **`915.0 px` (`100.0%`)** | `358 px` (`86.9%`) -> **`396 px` (`96.1%`)** | `17.72 px` -> **`22.04 px` (`+24.4%`)** [`21.77–22.04 px`] | **Yes** (`0 px` overflow) |
   | **Mobile (`390×844`)** | `581.8 px` (`68.9%`) -> **`844.0 px` (`100.0%`)** | `336 px` (`86.2%`) -> **`374 px` (`95.9%`)** | `16.77 px` -> **`20.86 px` (`+24.4%`)** [`20.53–20.86 px`] | **Yes** (`0 px` overflow) |
   | **Emulator (`360×640`)** | `377.8 px` (`59.0%`) -> **`640.0 px` (`100.0%`)** | `306 px` (`85.0%`) -> **`344 px` (`95.6%`)** | `15.48 px` -> **`19.26 px` (`+24.4%`)** [`18.62–19.26 px`] | **Yes** (`0 px` overflow) |
   | **Landscape (`915×412`)** | Centered `660 px` classic Mushaf sheet | `632 px` (`69.1%` balanced measure) | **`25.00 px`** [`25.00–25.00 px`] | Smooth vertical scroll (`0 px` overflow) |
   | **Desktop (`1280×800`)** | Preserved (`immersive: false`) | `714 px` | `28.50 px` (unchanged) | Unchanged |

   *Honest width-constrained note:* Canonical 1421H printed pages preserve fixed 15-line boundaries without stretching or distorting Arabic glyphs. Portrait screen width sets the natural ceiling; on the densest lines (e.g., Page 50 line 15), `fitDigitalKhattLine()` proportionally scales only those individual dense lines by `1.2%–3.3%` (`22.04 -> 21.77 px` on `412 px`, `19.26 -> 18.62 px` on `360 px`) with zero horizontal distortion. Users wanting larger text beyond portrait width constraints can switch to **Flexible Mode** (`85%–150%`) or rotate to **Landscape** (`25.0 px`).

2. **Owner-Verified Reversed RTL Mushaf Swipe Direction:**
   - **Finger LEFT -> RIGHT (`deltaX > 0`, physical Arabic Mushaf page turn):** advances to the **next page (`50 -> 51`)**, with direction-matched slide-in animation from the left (`-22px -> 0`).
   - **Finger RIGHT -> LEFT (`deltaX < 0`):** returns to the **previous page (`50 -> 49`)**, with direction-matched slide-in animation from the right (`+22px -> 0`).
   - Enforces `>= 56 px` horizontal threshold, `1.45x` axis ratio (rejecting diagonal drags and vertical scrolling), multi-touch rejection, strict clamping at Page `1` and Page `604`, and a `28 px` left/right screen-edge exclusion zone so Android system Back edge-swipes never conflict with page turns.

3. **Stable Private Android APK Signing (`build-debug.sh`, `build.gradle`):**
   - Located and preserved the exact signing keystore used for the owner's currently installed `versionCode 2` APK (SHA-256 `1d8a24ea72b30faabb0da0bf750d51be52dc2b991d7f70c97740ebd40064e5ec`) in private directory `~/fathaker-quran-core-discovery-private/phase6d_keystore/fathaker-private-debug.keystore` (`0700`/`0600`, strictly outside Git and portable archives).
   - Hardened `frontend/android-toolchain/build-debug.sh` with `FATHAKER_DEBUG_KEYSTORE` and fail-closed `FATHAKER_EXPECTED_SIGNING_SHA256` verification via `apksigner`.
   - Bumped `versionCode 2 -> 3` (`versionName "2.0.0-dev.2"`) and verified in-place `adb install -r` upgrade over the `versionCode 2` APK on `emulator-5594`.

### 4.2 Physical-Device Bug Fix (`versionCode 4`): Overlapping Surah & Ayah Action Panels After Radio Navigation

During physical testing of `versionCode 3` on the Samsung Galaxy S24 Ultra, the owner reported intermittent simultaneous display and overlap of the Surah action panel (`استماع للسورة`, `حفظ الموضع`) behind the Ayah action panel (`سورة البقرة · الآية ٢٠`), particularly after playing a radio station and returning to resume reading.

- **Verified Root Cause (4 Interlocking State/Lifecycle Defects):**
  1. **Unconditional DOM coexistence + `has-player` vertical offset collision:** `MushafReader.svelte` unconditionally rendered `.mushaf-v2-immersive-bottom` (Surah actions + page nav) alongside `.mushaf-v2-ayah-bar`, and `hasBlockingOverlayOpen()` froze `chromeVisible = true` whenever `selectedVerseKey !== null`. When a radio station was active, `AudioPlayer.svelte` added `html.has-player`, pushing `.mushaf-v2-immersive-bottom` up to `bottom: 136px` (`z-index: 32`) while `.mushaf-v2-ayah-bar` sat at `bottom: 70px` (`z-index: 36`) — causing `استماع للسورة` and `حفظ الموضع` to protrude interactively behind the Ayah panel.
  2. **Stale transient selection leaked into persisted `readingPosition` and URL hash:** `emitPosition()` persisted `selectedVerseKey` into `readingPosition` and `#page=N&ayah=...`, and Home's `resumeHref` (`routes/+page.svelte`) re-injected `&ayah=...`; returning from Radio/Home/Back caused `loadPage()` to re-select that verse and automatically open `.mushaf-v2-ayah-bar`.
  3. **Long-press / chrome reveal did not enforce mutual exclusion:** `handleLongPressToken` / `selectToken` did not close `chromeVisible`, and leaving `/verses/mushaf/` did not clear transient selection state on `beforeNavigate`.
  4. **Auto-follow mount/buffering edge cases:** `verses/mushaf/+page.svelte` initialized `lastV2Track = ""` and ran auto-follow without guarding `$playback.playing`, risking stale jumps on mount while needing to preserve intentional ayah transitions through transient `buffering` states.
- **Focused Fix (`MushafReader.svelte`, `MushafPrintedPage.svelte`, `verses/mushaf/+page.svelte`, `+page.svelte`, `mushaf.css`, `shell.css`):**
  - Separated transient `ayahActionsOpen` (explicit user interaction only; never auto-opened on mount/return/hash-focus) from visual `selectedVerseKey` highlight.
  - Enforced **strict DOM mutual exclusion**: `.mushaf-v2-immersive-bottom` is conditionally unmounted when `immersiveActive && (!chromeVisible || ayahActionsOpen)`, and `productActions` is conditionally unmounted whenever `ayahActionsOpen` is true even in non-immersive/desktop/flexible modes. Opening Ayah actions closes `chromeVisible`; revealing chrome closes `ayahActionsOpen`.
  - Cleared transient selection/overlay state on `beforeNavigate` and unmount (`clearTransientState()`), kept persisted `readingPosition` and Home `resumeHref` page+mode-only (preserving saved favorites and bookmarks intact), cancelled pending long-press timers on `blur`/`scroll`/`pagehide`/`visibilitychange`, added `visibility: hidden` on hidden overlays so they never intercept touches or focus, and gated auto-follow strictly on active playing `verse-v2-*` tracks without prematurely consuming buffering transitions.
  - Verified in embedded Android WebView (**Gate A11** across 3 Mushaf ↔ Radio cycles: active radio, paused radio, background/resume + Android Back + intentional Ayah auto-follow Page `2 -> 3`) and in-place **`versionCode 3 -> 4`** upgrade (**Gate A10**).

### 4.3 Final Android Back Navigation Fix (`versionCode 5`): 5-Level Back Hierarchy & Zero Mushaf Page Turns

During physical testing of `versionCode 4` on the Samsung Galaxy S24 Ultra, the owner confirmed the overlapping action-panel bug was resolved and reported one remaining Android navigation issue: navigating Mushaf page `5 -> 6`, revealing the immersive controls, and pressing Android Back returned to page `5` while keeping controls visible.

- **Verified Root Cause:**
  1. Internal Mushaf page updates in `MushafReader.svelte` (`navigateStep`, `onGoPage`, `handleGoSurah`, `handleGoAyah`, `handleGoDivision`, Prev/Next buttons) called `window.history.pushState(...)` (`pushHistory: variant === "product"`), polluting WebView/SvelteKit navigation history with every page turn.
  2. `MainActivity.java`'s `OnBackPressedCallback` checked `dialog[open]`, `details[open]`, and `.mushaf-v2-ayah-close`, but did **not** hide visible immersive reader controls (`chromeVisible`) before delegating to `web.goBack()`, and fell back to `moveTaskToBack(true)` instead of Home (`/`) on direct Mushaf entry.
  3. On Android API 31 emulator WebView `91.0.4472.114`, SvelteKit 2.50's `restore_navigation_snapshot()` calls `Object.hasOwn()` (Chrome 93+), causing Search snapshots to fail silently on Back navigation.
- **Focused Fix (`frontend/src/lib/backNavigation.ts`, `MainActivity.java`, `+layout.svelte`, `+layout.ts`, `MushafReader.svelte`, `verses/mushaf/+page.svelte`):**
  - Added single authoritative `handleAppBack(nativeCanGoBack, nonMushafBackSteps)` (`window.__FATHAKER_HANDLE_BACK__`), invoked solely from `MainActivity.java`'s `OnBackPressedCallback` (covering both the Android system Back button and Android gesture Back / `OnBackInvokedDispatcher` on Android 13–16 with zero duplicate handlers).
  - Enforced the exact 5-level priority order (strictly one operation per Back press; Android Back **never** turns Mushaf pages):
    1. Dismiss topmost open `<dialog>` or `<details>` menu/popover (Mutashabihat, Divisions, Settings, Surah selector).
    2. Dismiss Ayah action panel & clear transient selection.
    3. Hide visible immersive reader controls while remaining on the current Mushaf page (cancelling auto-hide timers so overlays never auto-reopen).
    4. Exit Mushaf to the actual previous application screen (Radio, Search, Library, Home, etc.) using `MainActivity`'s exact `WebBackForwardList` negative `nonMushafBackSteps` delta via `window.history.go(...)` (skipping any same-Mushaf hash entries while preserving SvelteKit Search snapshots, saved reading page/mode, active radio playback, and user data).
    5. Navigate to Home (`/`) via `goto("/", { replaceState: true })` when no previous application screen exists (direct Mushaf entry).
  - Switched all internal Mushaf reading-position hash updates in `variant === "product"` to `window.history.replaceState(...)` (preserving direct links, explicit Ayah focus, bookmarks, and Search-to-Mushaf navigation).
  - Added a CSP-compliant 6-line `Object.hasOwn` polyfill in `+layout.ts` so SvelteKit Search snapshots restore reliably on WebView 91 as well as modern WebViews.
  - Verified in embedded Android WebView (**Gate A12**: all 5 Back scenarios + Search snapshot preserve + gestural nav edge-exclusion & unified dispatcher + direct Mushaf entry -> Home) and in-place **`versionCode 4 -> 5`** upgrade (**Gate A10**).

---

## 5. Native Media3 Playback Qualification

Audited and hardened `PlaybackService.java`, `FathakerAudio.java`, `PlaybackArtwork.java`, `nativeAudio.ts`, and `playback.ts`:
- **Autonomous Native Queue Independence (Resolved 32-Track Limitation):** Increased `NATIVE_QUEUE_WINDOW` to `512` (covering every individual surah in the Quran — Al-Baqarah is 286 ayahs — in a single `select` call) and added immediate background chunk handoff (`drainQueueToNative`) so Media3 owns the entire finite queue natively inside `PlaybackService` (unit-tested with all `6,236` verses; emulator-verified with a `120`-track controlled fixture queue).
- **Playback Controls & Metadata:** Added native `seek`, `next`, `previous` actions, enriched `MediaMetadata` (`displayTitle`, `artist`, `albumTitle`, `isPlayable`, branded artwork), exposed `queueIndex`, `queueLength`, `hasNext`, `hasPrevious` in snapshots.
- **Lifecycle & Power:** Added `player.setWakeMode(C.WAKE_MODE_NETWORK)` (`WAKE_LOCK`), `sessionActivity` `PendingIntent` on `MediaSession.Builder`, explicit `onTaskRemoved` (stops service only when idle/paused; preserves active playback across recents removal), and `POST_NOTIFICATIONS` permission request on Android 13+ (`API 33+`) for lock-screen/shade notification visibility.
- **Emulator Verification (Controlled `/tone.wav` 120-Track Fixture — Gate A7):**
  - Background playback (`KEYCODE_HOME`): **PASS** (`MediaSession` state `3` PLAYING)
  - Screen-off playback (`KEYCODE_SLEEP`, 2.5s): **PASS** (`MediaSession` state `3` PLAYING)
  - Notification shade & media controls (`Previous`, `Pause`, `Next` + branded Fathaker artwork + Arabic metadata): **PASS** (`p6d_10_player_notification.png`)
  - OS media key dispatch (`KEYCODE_MEDIA_PAUSE`, `KEYCODE_MEDIA_PLAY`, `KEYCODE_MEDIA_NEXT`): **PASS**
  - Activity removal from recent tasks (`am stack remove`): **PASS** — `PlaybackService` kept playing and autonomously advanced from queue index `2 -> 11` across the `120`-track native queue while Activity/WebView was destroyed; reopening `MainActivity` restored exact `phase`, `queueIndex`, and `queueLength`!
  - Clean `stop`: **PASS** — foreground service stopped and MediaSession cleared.
  - **Force-Stop Boundary:** Explicit Android `am force-stop` (Settings -> Force Stop) terminates the app process and `PlaybackService` by OS design; playback is intentionally NOT promised after force-stop.
- **Scope Boundary:** Real external Quran ayah audio remains **DEFERRED BY OWNER** until the Dedicated Fathaker Recitation System. No external ayah audio URLs were audited, repaired, or replaced.

---

## 6. Offline Lifecycle, Security & Regressions

### Android Embedded WebView Qualification (`frontend/tests/v2-phase6d-android.mjs` — `emulator-5594`)

| Gate | Scope | Status | Key Measured Evidence |
|---|---|---|---|
| **A1** | Strategy B remote bootstrap & cross-origin security audit | **PASS** | APK `16.30 MiB`; fails offline (`interrupted`); `resolveSafeContentUrl` rejects cross-origin `127.0.0.1:4200 !== https://localhost` |
| **A2** | Strategy A bundled cold first launch completely offline | **PASS** | APK `19.31 MiB`; airplane mode `readyOffline: true`; `@noble/ed25519` fallback verified; `4/4` fonts in Cache Storage; `0` overflow |
| **A3** | Cold offline restarts (3x), warm resume & 7 unvisited routes offline | **PASS** | Cold `626–706 ms` (`am start -W`), `3.83–3.88 s` to `readyOffline`; warm `68 ms`; `0` overflow across all 7 routes |
| **A4** | All 604 Mushaf pages, immersive printed mode, Digital Khatt V2 offline fonts, reversed RTL swipe & P50/P95 | **PASS** | `604` pages / `9,046` lines / `83,668` tokens / `6,236` ayahs / `114` surahs (`139.4 ms` sweep); live nav P50 `72.1 ms`, P95 `96.7 ms`; immersive auto-entry (`sheetTop=0`, `19.26 px` median, `0` overflow), `0.0 px` shift on tap reveal, 3s auto-hide, exit/re-entry; reversed RTL swipe (`LEFT->RIGHT` `1->2`, `RIGHT->LEFT` `2->1`, Page `1` & `604` clamped) |
| **A5** | Unified Uthmani/Imla'i search, WebView 91 `<mark>` fallback, IME & Mutashabihat | **PASS** | `CSS.highlights === false` -> `inline-mark` fallback verified on 5 queries (`46.0–65.4 ms` warm); `ime-open` true; 71-occ Mutashabihat dialog + Back closes dialog first |
| **A6** | Dark theme, radio favorite, landscape rotation & persistence across force-stop | **PASS** | `0` overflow in landscape; dark theme, ayah favorite, bookmark, reading position, font scale (`115`), radio favorite all persisted |
| **A7** | Native Media3 120-track autonomous queue, background, screen-off, recents removal | **PASS** | `120`-track native queue; seek/next/prev/volume/media keys; notification card; screen-off PLAYING; task removal autonomous advance (`queueIndex -> 11`) & restore; clean stop |
| **A8** | Adversarial signing rejection, `r1 -> r2` update, kill & offline rollback in WebView | **PASS** | Strict CSP blocks external fetch; unsigned, tampered manifest & rogue key rejected; interrupted update preserves `r1`; `r1 -> r2` reused `8/10` packs; offline rollback restored `r1`; personal data preserved |
| **A9** | Accessibility, Arabic labels, touch targets, `font_scale=1.3` & WebView AX tree | **PASS** | `0` unlabeled controls across 5 routes; `0` overflow at `font_scale=1.3`; WebView AX tree exposes Arabic-named nodes + `main`/`navigation` landmarks |
| **A10** | In-place APK upgrade over installed Phase 6D `versionCode 4` build (`4 -> 5`) | **PASS** | `adb install -r` succeeded (`Success`, identical signing cert `1d8a24ea...`); dark theme, reading page `50`, favorite `2:255`, bookmark (p.42), and `fontScale=115` all preserved |
| **A11** | Mushaf ↔ Radio lifecycle, strict Surah/Ayah panel mutual exclusion & intentional Ayah auto-follow | **PASS** | Reproduced S24 Ultra sequence across 3 cycles (`active_radio`, `paused_radio`, `background_resume_radio`): exact Page `4` restored, `0` stale panels on return, Surah panel unmounted from DOM (`null`) when Ayah panel open even with active radio (`has-player`), Android Back closes Ayah panel cleanly, intentional Ayah playback auto-follows Page `2 -> 3` |
| **A12** | 5-level Android Back hierarchy, zero Mushaf page turns on Back, Search snapshot & gesture Back | **PASS** | Radio -> Mushaf p5 -> p6 -> p7 -> reveal controls -> Back #1 hides controls on p7 -> Back #2 returns to Radio (radio audio & p7 preserved); full priority dismissal (Surah menu -> Settings -> Mutashabihat -> Ayah actions); Search (`الرحمن`, 48 matches) -> Ayah -> Mushaf -> swipe -> Back restores Search query & results on WebView 91; gestural mode (`navigation_mode=2`) left/right edge-swipe exclusion + unified `OnBackPressedDispatcher` verified (`hasEdgeSwipeMonitor=false` on hardware-keys AVD — live S24 Ultra edge gesture in physical checklist); direct Mushaf entry -> Back navigates to `/` |

### Modern Chromium & Frontend Regressions (Host Workstation)
- `frontend/android-toolchain` `npm audit --audit-level=low`: **`0` vulnerabilities** (Capacitor 8.7.1, zero overrides)
- `frontend/` `npm audit --audit-level=low`: **`0` vulnerabilities**
- `npm run check`: **`0` errors, `0` warnings**
- `npm test` (with `P5_PUBLISHED_REPO`): **`24 / 24` PASS** (including eager `6,236`-track Media3 queue handoff + `seek`/`next`/`previous`, full-corpus oracles, RFC 8032 dual-engine, TOCTOU single-read)
- `npm run build` + `npm run test:pwa` + `WEB_LOCKS=1 npm run test:pwa`: **ALL PASS**
- Phase 6A (`v2-product-integration.mjs`, modern Chromium with `CSS.highlights`): **`7 / 7` PASS** (Mushaf P50 `23.2 ms`, offline reload `75.4 ms`, `0` overflows)
- Phase 6B (`v2-phase6b-reliability.mjs`, incl. POSIX `SIGKILL`): **`14 / 14` PASS**
- Phase 6C (`v2-phase6c-security.mjs`, incl. 33 production JS bundle audit): **`13 / 13` PASS**
- Backend Django files: **unchanged in Phase 6D** (Phase 6C verified `145/145` PASS on PG17 & SQLite).

---

## 7. Performance & Accessibility Summary (Emulator vs. Physical Distinction)

> **Important Distinction:** All numeric latency, memory (PSS), and storage measurements below were collected on the headless x86_64 Android API 31 emulator (`emulator-5594`, SwiftShader software GPU, WebView 91). On the physical **Samsung Galaxy S24 Ultra**, the owner functionally tested and accepted **`versionCode 5`** (`Fathaker-v2-phase6d-vc5-debug.apk`) across the complete Android acceptance checklist, while quantitative physical device profiling (ms/PSS/battery drain) and **live TalkBack accessibility testing** remain explicitly **UNRUN** and are not claimed passed.

| Metric | Emulator Measured Value (`emulator-5594`, API 31) | Physical Device (Galaxy S24 Ultra, `vc5`) |
|---|---|---|
| Debug APK Size (Strategy A, `vc5`) | `20,261,499` B (`19.32 MiB`) | Same APK (`OWNER ACCEPTED`) |
| Installed Storage (APK + IDB + Cache) | `29.15 MiB` (`19.31 MiB` + `9.84 MiB` measured on `vc2`) | Qualitative install/upgrade PASS; exact bytes UNRUN |
| Cold Launch (`am start -W`, steady state) | `626–706 ms` (first launch `967 ms`) | Functional PASS; exact ms UNRUN |
| Warm Launch (`am start -W`) | `68 ms` | Functional PASS; exact ms UNRUN |
| First-Launch Offline Bootstrap (Ed25519 + SHA-256 + Index + Activate) | `1,566.6 ms` installer (`6,801 ms` cold wall) | Functional PASS; exact ms UNRUN |
| Mushaf Page Navigation (Live UI) | P50 **`85.3 ms`**, P95 **`106.5 ms`** (604-page provider sweep `183.4 ms`) | Immersive & RTL swipe **OWNER ACCEPTED**; exact ms UNRUN |
| Offline Quran Search Latency | Cold worker `486.8 ms` (`الرحمن`); warm `48.4–66.0 ms` (`بسم الله الرحمن الرحيم`, `الْحَمْدُ`, `الم`, `الله`) | Search & Back snapshot restore **OWNER ACCEPTED**; exact ms UNRUN |
| Memory (PSS) | Mushaf `106.46 MiB` · Background Media3 `116.42 MiB` · Idle `104.97 MiB` | UNRUN |
| Battery / WiFi Stats | `0` network bytes during offline reading & local playback (`dumpsys batterystats`) | UNRUN (requires dedicated battery drain run) |
| Accessibility (AX Tree / Labels / Scaling) | `0` unlabeled controls (5 routes); `54` Arabic AX nodes; `0` overflow at `font_scale=1.3`; `1` compact `34x32` page-number input on Mushaf + radio title links inside full-card clickable wrappers noted | **Live TalkBack accessibility testing UNRUN / PENDING** |

---

## 8. Physical Owner Testing & Acceptance (Samsung Galaxy S24 Ultra)

See **[docs/v2/android-acceptance.md](android-acceptance.md)** for the complete installation commands, `adb` log collection, troubleshooting guide, and finalized owner acceptance checklist.

- **Local APK Path:** `/home/marwanmohamed/fathaker-quran-core-discovery-private/phase6d_scratch/Fathaker-v2-phase6d-vc5-debug.apk`
- **SHA-256:** `80d2be542c34d3bf496e08298a39edcf5e4df52fa9ae6bcbe71aa92afcd12634`
- **Signing Certificate SHA-256:** `1d8a24ea72b30faabb0da0bf750d51be52dc2b991d7f70c97740ebd40064e5ec` (`SHA-1: cd17c17603b86ad87006e332ecbb73e4c8b33192`)
- **Size:** `20,261,499` bytes (`19.32 MiB`)
- **Application ID & Version:** `com.fathaker.app` · `versionCode 5` · `versionName "2.0.0-dev.4"`
- **Local Server / `adb reverse` Requirement:** **NONE required** for Strategy A (the signed core Quran library and 163 radio station assets are bundled inside the APK and verified locally at `https://localhost/content-v2/`). Optional `adb reverse tcp:4200 tcp:4200` is needed only if inspecting the web preview in mobile Chrome.
- **Physical Acceptance Status (Implemented Android Scope):** **OWNER ACCEPTED — CLOSED** on Samsung Galaxy S24 Ultra (`versionCode 5`), confirming:
  - Immersive printed Mushaf reading (`+24.4%` font size, zero-reflow tap overlays, auto-hide, native system-bar hiding & restoration)
  - Reversed RTL physical Mushaf page turns (`LEFT -> RIGHT` next, `RIGHT -> LEFT` prev)
  - Action-panel mutual exclusion (no overlapping Surah/Ayah panels)
  - Radio navigation and persistent playback
  - Reading-position persistence across routes and upgrades
  - Search state restoration on Back
  - In-place APK upgrade (`vc4 -> vc5`) using the preserved pinned debug signing identity without data loss
  - Complete 5-level Android Back button and Android gesture Back behavior (never turning Mushaf pages)
- **Live TalkBack Accessibility Audit:** Explicitly retained as an **UNRUN / PENDING** independent gate (not claimed passed).

---

## 9. iOS Readiness Audit (Capacitor 8 / WKWebView)

Inspected on Linux workstation (`Linux 6.8.0`, `xcodebuild`/`xcrun` **UNAVAILABLE**). All macOS/Xcode/iOS simulator and physical iPhone execution items are explicitly reported as **UNRUN**.

| Area | Current Repository State | Missing Requirements / Risks | Verification Status |
|---|---|---|---|
| **Capacitor iOS Project (`frontend/ios/`)** | Not yet scaffolded (`@capacitor/ios` not installed; shared `capacitor.config.json` ready) | Add `@capacitor/ios@8.7.1` and run `npx cap add ios` on macOS with Xcode 16+ / iOS 18+ SDK (SPM default) | **UNRUN** (no macOS/Xcode) |
| **Platform Detection (`platform.ts`)** | `android()` checks `cap.getPlatform() === "android"` only | Generalize to `nativePlatform()` (`"android" | "ios"`) when iOS native plugins are added so `runtime.ts`, `playback.ts`, `+layout.svelte`, and `stations.ts` recognize iOS | Code audited (**READY TO EXTEND**) |
| **Offline Storage & Service Workers (`WKWebView`)** | `V2OfflineInstaller` supports `requireServiceWorkerShell: false` + `bundledLocalContent: true`; `MushafFontManager` loads verified fonts from Cache Storage `ArrayBuffer` without a Service Worker | Native `capacitor://localhost` is exempt from Safari's 7-day ITP eviction; Strategy A bundled signed core protects against OS low-disk cache eviction | Architecture compatible; live WKWebView **UNRUN** |
| **Web Crypto Ed25519 & `CSS.highlights`** | Dual-engine Ed25519 (native + `@noble/ed25519@3.3.0` RFC 8032 fallback) and dual highlight engine (`CSS.highlights` + `<mark>` fallback) | iOS 17+ supports native Ed25519 & iOS 17.2+ supports `CSS.highlights`; older iOS 15–16 falls back cleanly | Unit/Chromium/WV91 verified; live WebKit **UNRUN** |
| **Audio Session & Background Modes** | Android Media3 (`PlaybackService.java`, `FathakerAudio.java`) only | Implement `FathakerAudio.swift` (`AVQueuePlayer`, `AVAudioSession` `.playback`, `MPRemoteCommandCenter`, `MPNowPlayingInfoCenter`, interruption & route-change observers) + `Info.plist` `UIBackgroundModes: ["audio"]` | **UNRUN** (native Swift plugin not yet built) |
| **Native Share & Safe Areas** | `app.html` already includes `viewport-fit=cover`; `shell.css` uses `env(safe-area-inset-top/bottom)` | Implement `FathakerDevice.swift` (`UIActivityViewController` share sheet + bundled channel check); test Dynamic Island / notch / home indicator in portrait & landscape | CSS audited; live iOS **UNRUN** |
| **Quranic Font Shaping (CoreText)** | `DigitalKhattV2.woff2`, `UthmanicHafs_V22.woff2`, header ligatures | Verify OpenType `jalt`/kashida and Arabic diacritic positioning under Apple CoreText / WebKit | **UNRUN** (requires macOS/iOS) |
| **Signing & App Store Distribution** | Not provisioned (per policy) | Apple Developer account, distribution cert, provisioning profiles, privacy manifest (`PrivacyInfo.xcprivacy`) | **UNRUN / NOT AUTHORIZED** |

---

## 10. Open Independent Release Gates (Explicitly Retained — NOT Waived)

Closing Phase 6D for the implemented Android scope does **NOT** waive or claim pass on any independent release gate:
1. **Physical iOS and Xcode qualification** (macOS/Xcode build, WKWebView, CoreText shaping, Swift `AVAudioSession`/MediaPlayer background audio, physical iPhone testing) — **UNRUN**.
2. **Live TalkBack accessibility testing** (live TalkBack speech, touch exploration, and gesture verification on physical Android hardware; VoiceOver on iOS) — **UNRUN / PENDING**.
3. **Production mobile content-update channel** (production HTTPS signed content-update hosting/origin policy and OTA delivery verification) — **PENDING**.
4. **Production / store signing** (Google Play App Signing / release keystore and Apple distribution signing; release Gradle variant remains disabled) — **PENDING**.
5. **Live Neon PostgreSQL 18.7 (`fathaker_db`)** role provisioning, secret rotation, migration, and `check_pg_runtime_security` preflight — **PENDING**.
6. **Production Ed25519 signing keys** (offline production key ceremony; `PRODUCTION_TRUST_ROOTS = []`, fail-closed) — **PENDING**.
7. **Content rights and licensing clearance** (11 QUL `licence: null` datasets, Digital Khatt `OFL.txt`, Uthmanic Hafs KFGQPC terms) — **PENDING**.
8. **Mutashabihat scholarly approval** (`0 / 814` phrases approved) — **PENDING**.
9. **Real external Quran Ayah audio verification** — **DEFERRED BY OWNER** until the Dedicated Fathaker Recitation System.
