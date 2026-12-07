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
- **Next milestone:** Comprehensive UI/UX audit and interactive local design review (audit/proposal only; no product UI edits until owner approval).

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

Capacitor CLI archive-extraction dependency audit, remaining physical Android qualification, iOS qualification, legacy recitation provider failures, unresolved Mutashabihat alignment conventions, and applicable media and font redistribution rights. Use the existing isolated Android debug builder. Production main remains the production line.
