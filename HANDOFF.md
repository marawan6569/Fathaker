# Fathaker V2 Antigravity handoff

Start in this repository on `v2`. Prior consolidation baseline was `965630a1e8fadf5c3df959479d1b23a1d2ee7a48` (implementation base `3a0f8ab6993419c9fc0d6156ee8943dc630bab8c`). Run `git rev-parse HEAD` for the current tip. Planning, foundation, UI migration, parity, readiness and Android polish are all ancestors. Their branches remain recovery references.

## Priority 1 · Android Quran reader freeze — Fixed and physically accepted

**Owner report:** Opening the Quran reader and selecting any ayah caused the Android application to become unresponsive.

**Root cause (reproduced on API 31 emulator with `Fathaker-polish-debug.apk`):**
1. Selecting an ayah in `frontend/src/routes/verses/mushaf/+page.svelte` passes all remaining verses in the Quran (`number_in_quran >= v.number_in_quran`, up to 6,236 tracks from `#S1V1`) to `play(tracks)`.
2. `AndroidAudioController.select()` sent the entire array across the Capacitor bridge in a single `FathakerAudio.command("select")` call (even when offline).
3. `FathakerAudio.apply("select")` ran synchronously on the Android main thread and called `PlaybackArtwork.apply()` for every track. Because verse tracks have no catalog artwork, `PlaybackArtwork` allocated a 384×384 `Bitmap`, rendered `R.drawable.launch_mark`, compressed it to PNG, and embedded a fresh PNG `byte[]` via `setArtworkData()` **6,236 times** on the main thread, then sent all 6,236 `MediaItem`s over Media3 Binder IPC to `PlaybackService`.
4. Before fix on API 31: `#S1V1` selection blocked the Android main thread for **38.66 s** (`Choreographer: Skipped 2294 frames`), spiked heap to 152 MB / shmem to 1.10 GB, and triggered `lowmemorykiller` SIGKILL on `com.fathaker.app`. Desktop web, mobile web and installed PWA were unaffected because web `AudioController` holds the queue in JS memory and binds one `<audio>` source at a time.

**Fix:**
- `frontend/android/app/src/main/java/com/fathaker/app/PlaybackArtwork.java`: Cache the rendered 384×384 opaque fallback PNG once per OS day/night color palette in `context.getCacheDir()` and attach a lightweight `file://` URI (`setArtworkUri`), plus cache validated station asset paths. Eliminates per-track PNG re-encoding and embedded `byte[]` IPC bloat while preserving identical branded fallback and station covers.
- `frontend/android/app/src/main/java/com/fathaker/app/FathakerAudio.java`: Build `MediaItem` lists on the Capacitor plugin background thread instead of the Android main thread, add an `append` command (`player.addMediaItems`), and guard rapid `select`/`append`/`stop` bursts with an `AtomicLong` sequence counter so superseded calls do not thrash `ExoPlayer`.
- `frontend/src/lib/nativeAudio.ts` & `frontend/src/lib/platform.ts`: Window native queues (`NATIVE_QUEUE_WINDOW = 32`, sliding-window top-up via `append` when within 10 tracks of the loaded tail), ignore superseded rapid selections via a generation counter, and handle offline non-sample selections locally with `interrupted` / offline status and explicit retry on reconnect without spinning up native playback.
- Regression tests added in `frontend/tests/audio.mjs` (unit) and `frontend/tests/android.mjs` (emulator end-to-end).

**Verification (emulator + web + physical Android acceptance, commit `edb6c30157bc80442e442c804a6306714c18ca0d`):**
- Frontend: `npm run check` (0 errors/warnings), `npm test` (9/9 unit tests pass), `npm run build`, `npm run test:pwa`, `WEB_LOCKS=1 npm run test:pwa` — all PASS.
- Private real-content web build: `WEB_LOCKS=1 ORACLE_FILE=... npm run test:pwa` (340 search oracles, 163 station routes) and `tests/parity.mjs` — PASS.
- Private debug APK (built via isolated `frontend/android-toolchain/build-debug.sh`, APK signature v1/v2 verified): 18,055,329 bytes, SHA-256 `df6e3ea3294cc00cc44945225b3c91a50b15ef6669d8c8c84862556447fd685d` (path in gitignored `HANDOFF.local.md`).
- API 31 emulator (`emulator-5594`, WebView 91) full suite with `--fresh`, `ARTWORK_CHECK=1`, `CHECK_PUBLIC_MEDIA=1`, `FOCUS_PROBE=1`, `LOCKSCREEN_CHECK=1`, 604 pages + 340 oracles: **10/10 PASS**. `#S1V1` selection latency dropped from 38.66 s + SIGKILL to **215 ms** (repro harness, 0 dropped frames) / **349 ms** (UI suite); offline selection **66 ms**; 4 rapid taps **435 ms**; Surah Al-Baqarah (286 verses) **175 ms**; post-resume selection **182 ms**; live-radio-to-ayah switch **427 ms**.
- Backend tests UNRUN (no backend files changed). Original database SHA-256 unchanged (`2e2eb2d1392b9d3ac7b7b3cf889c0c22afd02865d06f6255fcf5b42f0a962523`).
- **Physical Android acceptance (owner confirmed):** The owner physically tested the reader-fix debug APK (`df6e3ea3294cc00cc44945225b3c91a50b15ef6669d8c8c84862556447fd685d`) and confirmed the application no longer freezes when selecting an ayah. The remaining legacy audio-provider availability issue is known and deferred until the future Quran audio redesign.
- **Previously accepted items:** The improved Android splash screen and Android notification/lock-screen media artwork remain approved (re-verified on API 31 with `ARTWORK_CHECK=1`).

## Priority 2 · Approved UI/UX Implementation & Live Audit Tracker (COMPLETE — checkpointed on `origin/v2`)

**Scope:** Implemented the initial 18 owner-approved UI/UX audit findings (`UI-001`, `UI-002`, `UI-003`, `UI-005`, `UI-007`, `UI-008`, `UI-009`, `UI-010`, `UI-011`, `UI-013`, `UI-014`, `UI-016`, `UI-017`, `UI-018`, `UI-019`, `UI-020`, `UI-021`, `UI-022`) and all 4 authorized functional defects (`BUG-001`, `BUG-002`, `BUG-003`, `BUG-004`) from audit baseline `30ca6f50db753296bcc7c672ea04603df5febd76`. The remaining four proposals (`UI-004`, `UI-006`, `UI-012`, `UI-015`) were subsequently approved with revised specifications and completed under Priority 3 below.

**Commit ledger on `v2` (Batches A–D+):**
- `41c0b2ad93bf21b9f7454bf39d7b698319b14d13` — Batch A: centralized popover dismissal (`BUG-001`), `#restore-reading` ID (`BUG-002`), legacy hardcoded CSS neutralization (`BUG-003`), Expanded Player favorite sync (`BUG-004`), Mutashabihat dark/light theme & Arabic heading (`UI-001`), Expanded Player contrast/sliders/landscape layout (`UI-002`).
- `f7c205ac27601e713599a5c61d8c4b9c55bdb3c2` — Batch B: compact flexible headers (`UI-010`), unified Settings & 3-option segmented theme selector (`UI-013`), `>=44px` web / `>=48dp` native touch targets (`UI-014`), Android status/navigation bar theme sync & high-contrast `currentColor` Home icon (`UI-017`), balanced footer omitting empty column (`UI-018`), dialog-level focus + opener restoration & rounded circular focus rings (`UI-021`).
- `6f754a9b349c105f995efa1c3a27ac89424da788` — Batch C: reduced mobile/landscape chrome (`UI-003`), centered 760px single-row Mushaf toolbar with viewport-bounded popovers (`UI-005`), 2+1 Mushaf saved-reading action grid (`UI-007`), OS `WindowInsetsCompat.Type.ime()` Android soft-keyboard hiding of bottom nav & compact player without interrupting playback (`UI-008`), uniform 44px Search segmented controls (`UI-009`), symmetrical RTL pagination & Arabic-Indic digits (`UI-016`), compact Search result cards (`UI-022`).
- `bb8b5b6e61ec7affef1911a0170f6289df4691f8` — Batch D: compact Radio Detail hero & 28px tag pills bringing Play/Volume/Like/Share above the fold (`UI-011`), single-line mobile Homepage hero CTA (`UI-019`), compact bordered inline Radio sort select (`UI-020`).
- `05735fc51b0e1bc47b272a0bb74867f98c1a381b` — Batch D+ hardening: immutable per-open sequence token guards on `Similar` and `ExpandedPlayer` modals preventing an async `dialog.close()` -> immediate reopen race exposed by Android Back testing.

**Verification (commit `05735fc51b0e1bc47b272a0bb74867f98c1a381b`):**
- Frontend neutral & unit: `npm run check` (0 errors/warnings), `npm test` (9/9 PASS), `npm run build`, `npm run test:pwa`, `WEB_LOCKS=1 npm run test:pwa` — all PASS.
- Private real-content web: `WEB_LOCKS=1 ORACLE_FILE=... npm run test:pwa` (340 oracles, 163 station routes), `tests/parity.mjs`, `tests/readiness.mjs`, `tests/private-ui.mjs` (0 overflows, 0 browser errors), and `tests/corpus-pages.mjs` (604 pages, 6,236 verses, 114 surah headings, 340 offline ordered comparisons) — all PASS.
- 10-viewport × 6-route × 2-theme steady-state web audit (120 runs) + interactive modal checks: 0 horizontal overflows, 0 genuine steady-state WCAG contrast failures, 0 undersized (`<44px`) touch targets on Home, Mushaf, Search, Radio Detail, Settings, and Mutashabihat; `BUG-001`..`BUG-004` all verified PASS.
- Private debug APK (built via isolated `frontend/android-toolchain/build-debug.sh`, APK signature v1/v2 verified): 18,067,749 bytes, SHA-256 `cfb4c06e06013c8645c7d1169700b616ebb482bd34b78ce445eb8c12a641098a` (path and preview/report URLs in gitignored `HANDOFF.local.md`).
- API 31 emulator (`emulator-5594`, WebView 91) full suite (`--fresh`, `ARTWORK_CHECK=1`, `CHECK_PUBLIC_MEDIA=1`, `FOCUS_PROBE=1`, `LOCKSCREEN_CHECK=1`, 604 pages + 340 oracles): **9/9 PASS** (`offlineFirstMs: 67`, `onlineFirstMs: 322`, `rapidMs: 384`, `surahMs: 199`, `resumeMs: 174`, `radioToAyahMs: 202`). Android UI audit verified Gboard IME hiding/restoring nav & player while playback stays active, synced light/dark status bars, high-contrast dark Home icon, +188dp Mushaf portrait reading space, and landscape Mushaf visibility.
- Backend tests UNRUN (no backend files modified). Original database SHA-256 unchanged (`2e2eb2d1392b9d3ac7b7b3cf889c0c22afd02865d06f6255fcf5b42f0a962523`).

## Priority 3 · Final Responsive UI/UX Polish (`UI-006`, `UI-012`, `UI-004`, `UI-015` — COMPLETE & Closed)

**Milestone closure status:**
- **UI/UX implementation milestone:** **COMPLETE** (all 22/22 audit findings implemented and all 4/4 authorized functional bugs resolved).
- **Owner approval:** **Accepted for milestone closure and continued development** (explicitly authorized for GitHub checkpoint push to `origin/v2` only).
- **Automated verification:** Preserved as recorded below (web/PWA + Android API 31 emulator PASS; backend tests UNRUN since no backend files changed).
- **Outstanding physical-device and accessibility qualification:** **OPEN** (physical Android OEM keyboards/notches/edge-to-edge/touch ergonomics, physical iOS Safari/PWA, and live TalkBack/VoiceOver/NVDA screen-reader audits remain untested).
- **Public-release qualification:** **NOT APPROVED** (do not merge into `main`, deploy, or create a production release).

**Scope:** Implemented all four remaining previously deferred findings according to the owner's revised approved specifications (superseding the original audit mockups where revised), preserving all 18 prior UI/UX improvements and 4 functional bug fixes.

**Additional commits on `v2` (Batches E–G+):**
- `db14ada04d7af99ef4a9fe08bf2fde94315f1e20` — Batch E (`UI-006`): compact persistent audio player (62px mobile/Android, 68px desktop, 58px landscape), station artwork / Quran book icon / theme-adaptive Fathaker brand fallback, clickable artwork+title expand area with chevron cue, direct 44×44px Play/Pause and Close/Stop buttons (removing 2-tap options popover), distinct live radio vs recorded recitation status with semantic error styling, desktop Volume & Expand buttons, `body:has(#bottom-player)` layout clearance for main content and footer/social links, visible on Radio Detail, and hidden during Android IME while playback continues.
- `e22fec60d9e3bd0a0929cf38120f5a16597bfcc5` — Batch F (`UI-012`, `UI-004`): natural-height denser radio station cards (172px desktop / 153px mobile web / 152dp Android, 52/48px artwork, full untruncated titles on desktop/tablet, 3-line readable wrap on constrained mobile including the 92-char longest station, 44×44px Share/Like/Play action row); responsive Radio Categories & Tags filter switching between a viewport-bounded scrollable desktop/tablet popover (`480×480px`) and native `<dialog class="category-sheet">` modal bottom sheet on mobile/PWA/landscape/Android with separated `التصنيفات` (9) & `الوسوم` (21), 44px chips, non-overlapping trigger chip, single-tap filtering, safe-area padding, and Escape/backdrop/Android Back dismissal with focus restoration.
- `e59ab79267dcddf17ae2ee22c1f25fc92428200e` — Batch G (`UI-015`): byte-faithful Quran text preserved untouched; post-verse `.mushaf-ayah-marker` and separate compact `.mushaf-similar-btn` grouped inside nowrap `.mushaf-verse-end-group` (preventing orphan line breaks); bulky 48×48px gray Mutashabihat button replaced with subtle 24×24px warm-terracotta badge inside a 34×34px non-overlapping inline hit area with `stopPropagation()` interaction isolation.
- `d3ef3489c68320fc237f294e0416bd31fdcbea27` — Batch G+ (visual-inspection polish): mathematically centered 8-pointed Islamic geometric SVG mask rosette for `.mushaf-ayah-marker` (eliminating `Amiri Quran` `۝` ascender offset so 1-, 2-, and 3-digit Arabic-Indic numbers center identically on Chromium and Android WebView 91); rounded pill `:focus-visible` ring extended to `.ds-chip`, `.ds-button`, `.mushaf-similar-btn`, and `.ds-player-main` (eliminating square focus outlines on WebView 91).

**Verification (commit `d3ef3489c68320fc237f294e0416bd31fdcbea27`):**
- Frontend neutral & unit: `npm run check` (0 errors/warnings), `npm test` (9/9 PASS), `npm run build`, `npm run test:pwa`, `WEB_LOCKS=1 npm run test:pwa` — all PASS.
- Private real-content web: `tests/private-ui.mjs` (`stations: 163, phraseGroups: 3, readerPage: 308, overflows: 0, browserErrors: []`), `tests/parity.mjs`, `tests/readiness.mjs`, plus `WEB_LOCKS=1 ORACLE_FILE=... npm run test:pwa` (340 oracles, 163 station routes) & `tests/corpus-pages.mjs` (604 pages, 6,236 verses, 114 surah headings, 340 offline ordered comparisons) — all PASS.
- 10-viewport × 6-route × 2-theme web audit (`web_after.json`, 120 runs) + interactive modal/sheet/player/Mushaf checks: **0 horizontal overflows**, **0 steady-state WCAG contrast failures**, **0 undersized (`<44px`) touch targets across ALL 6 routes** (`home`, `mushaf`, `search`, `radio`, `radio-detail`, `settings`); footer & all 5 social links clear both fixed mobile nav and active 62px compact player (`footerBottom=656 <= playerTop=670`); `UI-015` 0 overlaps on Page 2 & Page 604 with verified tap isolation (`similarDidNotTriggerAudio=true`, `verseDidNotOpenDialog=true`, `immediateReopenOk=true`).
- Private debug APK (built via isolated `frontend/android-toolchain/build-debug.sh`, APK signature v1/v2 verified): `18,073,564` bytes, SHA-256 `edaf69ce88c935d73b007942fe17b333f250b8d32cdbefac8ae111a4222501b0` (path and loopback preview/tracker URLs in gitignored `HANDOFF.local.md`; prior `polish/`, `reader-fix/`, and `ui-impl/` APKs preserved intact).
- API 31 emulator (`emulator-5594`, WebView 91) full suite (`--fresh`, `ARTWORK_CHECK=1`, `CHECK_PUBLIC_MEDIA=1`, `FOCUS_PROBE=1`, `LOCKSCREEN_CHECK=1`, 340 oracles): **9/9 PASS** (`offlineFirstMs: 222`, `onlineFirstMs: 350`, `rapidMs: 223`, `surahMs: 201`, `resumeMs: 190`, `radioToAyahMs: 444`). Android UI audit (`android_after.json`) verified 62dp compact player, 152dp compact cards, 360×578dp CategorySheet with Android Back dismissal + focus restoration, 34dp centered geometric ayah rosette + 24dp Mutashabihat pill with 0 overlaps, and Gboard IME hiding/restoring nav & compact player without interrupting Media3 playback.
- Live interactive implementation tracker updated for milestone closure (all 22/22 Three-Way Visual Comparisons preserved with Revised Approved Specs for `UI-004`, `UI-006`, `UI-012`, `UI-015`; automated partial verification and open physical/accessibility/public-release gates preserved accurately).
- Backend tests UNRUN (no backend files modified). Original database SHA-256 unchanged (`2e2eb2d1392b9d3ac7b7b3cf889c0c22afd02865d06f6255fcf5b42f0a962523`).

## Priority 4 · Quran Core Engine — Phase 1 Foundation (COMPLETE — awaiting owner review before Phase 2)

**Status:** **COMPLETE** locally on `v2` (do **not** push, merge into `main`, deploy, or begin Phase 2 without separate owner approval). All 17 foundational Django models, additive migration, safety guards, validation/immutability/release services, deterministic QUL importer, management commands, Django Admin, and 19 new automated tests are implemented and verified on disposable SQLite and disposable PostgreSQL 17. See [Quran Core Phase 1 Foundation](docs/v2/quran-core-phase1.md).

**Implemented in Phase 1 (`backend/quran_core/`):**
- **Models (17 models, 18 tables):** Source provenance & editorial (`SourceResource`, `SourceVersion`, `SourceImportBatch`, `RawSourceRecord`, `EditorialCorrection`), canonical corpus-scoped identity (`QuranCorpus`, `Surah`, `Ayah`, `QuranToken`, `QuranDivision`), asset & immutable publication foundation (`AssetPack`, `AssetFile`, `ContentRelease`, `ContentReleaseSourceVersion`, `ContentReleaseCorrection`, `ContentReleaseAssetPack`, `ReleaseChannel`). Independent surrogate `BigAutoField` PKs, composite corpus-scoped natural keys, `(code, version)` coexistence on `AssetPack`, zero legacy 1405H page column on `Ayah`, and `verses.Audio` reuse via `quran_core_ayah_audio` with zero edits to `verses` or any of the 29 prior migrations.
- **Services & Commands:** `safety.py` (blocks repository `db.sqlite3`, `PRODUCTION=True`, non-local PG), `services/validation.py` (exhaustive cross-table/cross-corpus validator), `services/releases.py` (frozen input manifests, post-publish correction isolation, channel & restorative rollback), `services/registry.py` (explicit attribution & 7-class licensing registry; `licence: null` never treated as cleared), `services/importer.py` (deterministic, transactional, idempotent QUL importer preserving `37:130` raw anomaly evidence), `services/legacy_compat.py` (deterministic 1-to-1 legacy mapping + 18,708 audio link preservation), and commands `import_quran_foundation`, `validate_quran_core`, `rehearse_legacy_mapping`.
- **Django Admin:** Registered all foundational models with bounded query counts (`5–7` queries on the 83,668-token corpus), `raw_id_fields`, read-only `RawSourceRecord` / `SourceImportBatch`, and immutability locks on published `ContentRelease` & pinned `AssetPack`s.

**Deferred to Phases 2–6 (NOT implemented in Phase 1):**
- Phase 2: `ScriptVariant`, `TokenScriptText`, `AyahSearchProfile`, byte-faithful script ingestion, search parity.
- Phase 3: `MutashabihatPhrase`, `MutashabihatOccurrence`, scholarly adjudication of all 13 preserved discrepancy categories.
- Phase 4: `MushafEdition` (exclusive 1421H), `MushafLayoutVersion`, `MushafPage`, `MushafLine`, `RenderProfile`, Advanced Digital Khatt V2 renderer.
- Phase 5–6: `shared/contracts/v2/`, production dataset publisher, frontend/offline pack integration, physical device & accessibility qualification.

**Local commits on `v2` (from base `6659a761a0f4ebd72f931e599b941926a911f5e5`):**
- `44f9cf8` — `feat(quran_core): implement Phase 1 foundation models, constraints, and migration`
- `6553b79` — `feat(quran_core): add validation, release immutability, importer, commands, admin, and tests`
- Closing docs commit — Phase 1 architecture documentation and handoff update (resolve with `git rev-parse HEAD`).

**Verification summary:**
- Django test suite: **74/74 PASS** on disposable SQLite (`5.89 s`) and **74/74 PASS** on disposable PostgreSQL 17 (`7.19 s`) — 55 existing legacy tests + 19 new `quran_core` tests.
- Full QUL foundation import (SQLite & PostgreSQL 17): **PASS** (`1` corpus, `114` Surahs, `6,236` Ayahs, `83,668` tokens = `77,432` semantic words + `6,236` end markers, `895` divisions = `30` Juz / `60` Hizb / `240` Rub with verified Rub 106 at `15:49` / `7` Manzil / `558` Ruku, `15` Sajdas; SQLite/PG 100% equivalent).
- Legacy upgrade rehearsal & compatibility: **PASS** (`114/114` Surahs, `6,236/6,236` Ayahs, `18,708/18,708` Audio associations preserved with `0` duplicated `verses.Audio` rows; legacy `S15V49.the_quarter=105` untouched; `backend/tools/export_library.py` output byte-identical SHA-256 `441214733ec69d0d0ba23abca9d62f28d212ac79dc74bccbcc81eb45b3f99731` before and after upgrade; `tools/test_export.py` PASS; `collectstatic` smoke PASS; frontend `npm run check` & `npm test` 9/9 PASS).
- Original `db.sqlite3` SHA-256 (`2e2eb2d1392b9d3ac7b7b3cf889c0c22afd02865d06f6255fcf5b42f0a962523`), original `qul-bundle.zip` SHA-256 (`1693551e0d338a783e0f8b1f01e8fd3b9c11b900e23f224b97ebec685980a9e3`), and all 29 prior migration files verified byte-identical. Private report (`http://127.0.0.1:4195/#p1`) and portable review archive indexed in gitignored `HANDOFF.local.md`.

## Historical Research Milestone · Quran Core Engine Discovery & Architecture Refinement (COMPLETE)

**Status:** Complete and owner-approved (Option C: Normalized Semantic Quran Core + Immutable Matched Rendering Packs). Private research evidence and interactive report live in the private research workspace (outside Git).

## Architecture and verification

- Django/DRF in `backend/` owns the existing Admin and APIs. `shared/contracts/v1/` defines the offline content contract.
- SvelteKit in `frontend/` builds a static Arabic RTL web/PWA with a service worker, transactional IndexedDB library, separate personal records and local search worker. Current scope is reader, search, Mutashabihat, radio, persistent playback, local favorites, bookmarks, themes and offline installation.
- Capacitor in `frontend/android/` packages the static site and corpus. Native initialization uses app-private assets and verified IndexedDB activation. Media3 owns background playback and the system MediaSession.
- Prior evidence covers 604 pages, 340 ordered search comparisons, 55 Django tests on each database, PWA recovery and Android API 31 offline and media checks. See [qualification](docs/v2/product-readiness.md), [Android debug build and device tests](docs/v2/android-acceptance.md) and [historical handoff](docs/v2/HANDOFF.md). Historical commands can name old worktrees. Use this primary checkout for source paths.

## Local commands

- From `frontend/`, use Node from `.nvmrc`, then `npm ci && npm run check && npm test && npm run build`. Browser checks are `npm run test:pwa` and `WEB_LOCKS=1 npm run test:pwa`.
- From `backend/`, install `requirements.txt` in the local virtualenv. Run `DEBLOYED=0 DATABASE_URL='' SQLITE_PATH=:memory: python manage.py test --noinput` for disposable SQLite. Use a disposable database for development and exports.
- See the ignored `HANDOFF.local.md` for private setup, artifact paths, APK checksum and preview commands. The review preview and gallery use loopback ports 4185 and 4189.

## Release gates

Public-release qualification remains **NOT APPROVED**. Preserved release gates: Capacitor CLI archive-extraction dependency audit, remaining physical Android qualification, live accessibility testing (TalkBack/VoiceOver/NVDA), iOS qualification, legacy Quran recitation provider availability, native queue independence from WebView lifecycle, Mutashabihat data integrity & alignment issues (missing relationships and shifted highlighting ranges), and applicable media and font redistribution rights. Use the existing isolated Android debug builder. Production `main` remains the production line.
