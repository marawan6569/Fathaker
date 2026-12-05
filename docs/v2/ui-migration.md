# Local UI migration

Branch `feature/fathaker-v2-ui-migration` starts at foundation `a63e2cb`. Private evidence lives under `~/fathaker-foundation-local.AKUHlBBH/ui-evidence/`.

## Installation

The old page abandoned the first install after 15 seconds. Chromium on the original production static build with 65 ms added to each local station request still had 269 shell assets staged after 16 seconds. At 32 seconds the worker had activated with 364 assets. IndexedDB had no active dataset. The same delay after the repair produced an active revision and offline-ready UI automatically. The console recorded no errors and both runs returned exclusively HTTP 200. See `installation-before.json` and `installation-after.json`. These runs reproduce one cause of the owner's message. The owner's original browser profile was not used.

The page observes the worker state, reports staging and can abort on pause. An already active worker can claim an uncontrolled tab again. Browser-managed waiting continues to protect playback across replacement.

## Legacy audit and port

The reference was Django running on loopback with the disposable snapshot opened using SQLite `mode=ro&immutable=1`. The local rendering harness suppressed the detail view's GET-time view counter increment. Both renderers used local station artwork derived from the matching source hashes. Browser screenshot contexts blocked off-origin assets, including analytics and external icon CSS. The comparison covers the actual application responses and rendered text.

| Surface | Django reference under backend/ | Svelte implementation under frontend/src/ |
| --- | --- | --- |
| Shell and appearance | templates/base, static/base/css/bootstrap.rtl.min.css, static/brand | routes/+layout.svelte, lib/ui/NavLinks.svelte, lib/ui/Intro.svelte |
| Reader | verses/templates/verses/quran_mushaf.html, static/verses/js/mushaf.js | routes/verses/mushaf, lib/reader.ts |
| Search and similar verses | quran_search.html, quran_search.js, mutashabihat_modal.js | routes/verses/search, existing search.worker.ts, lib/ui/Similar.svelte |
| Directory and station | radio/templates/radio, static/radio/css and js | lib/ui/RadioDirectory.svelte, routes/radio, lib/stations.ts |
| Playback | page-specific Django media handlers | lib/playback.ts, existing AudioController, AudioPlayer.svelte, ui/ExpandedPlayer.svelte |

The static frontend carries the legacy RTL Bootstrap stylesheet, page CSS, brand controls, local geometry, font files, OFL notices and themed logos. A local comparison verified 31 assets byte-for-byte. Svelte owns navigation, dialogs and event handling. No Bootstrap JS, external icon font or new UI dependency is required. Both the root and `/radio/` show the directory. All 163 legacy station slugs prerender.

The reader uses authoritative display strings, original pagination, surah and juz metadata, page hash navigation, keyboard and swipe controls, saved position, linked phrases and recitation queues. Search retains the worker, ordered IDs and stale-response guard. Result cards expose six-result batches, the original text, verse reference, audio, Mutashabihat and a page link. Matching in the displayed search text remains literal. The shared native dialog uses source and occurrence word ranges and restores keyboard focus. The station views support filter, tag, sort, local favorite, share, volume, playback and expanded controls.

## Preview and evidence

The private served root is `~/fathaker-foundation-local.AKUHlBBH/ui-evidence/site`. Open `http://127.0.0.1:4185/`. The earlier foundation preview has its own origin on port 4173. Browser storage belongs to each origin.

```sh
# Start after a stop
E="$HOME/fathaker-foundation-local.AKUHlBBH/ui-evidence"
systemd-run --user --collect --unit=fathaker-ui-review /usr/bin/python3 -m http.server 4185 --bind 127.0.0.1 --directory "$E/site"
# Restart a running preview
systemctl --user restart fathaker-ui-review
# Stop the origin for an offline check
systemctl --user stop fathaker-ui-review
```

Wait for **جاهزة دون اتصال** in the footer. Stop the origin and open the reader, search or an unvisited Unicode station route in the same browser profile. Use a normal navigation or reload. Stream and recitation playback requires provider connectivity; the offline checks use the separate local test tone.

Open `$E/comparison.html` for 15 full-resolution side-by-side pairs. The five views use desktop 1440×1000, phone 390×844 and dark phone 390×844 Chromium viewports. The comparison puts Django on the left. The tests also checked reader overflow at 320, 390, 768 and 1440 CSS pixels. Images and real-content output remain in the private evidence directory.

**Intentional differences and review limits**

- The V2 Library link, local readiness controls and diagnostic tone remain available. Playback follows the user between pages through one audio element. The expanded player and footer are observable differences. Additional legacy external/social footer destinations are absent from this export.
- Favorites are reversible, device-local preferences. The directory can recover same-origin legacy liked slugs, appearance and reading position. The UI keeps historical view and like totals from the snapshot. Browsing and favoriting never increment server counters.
- Private media metadata is a separate preview-only projection tied to the exact core digest. Its allowlist contains station description, public playback URLs from four approved-in-code hostnames, station IDs, audio IDs and artwork variants from verified local originals. There are 163 streams, 18,708 recitation references and 154 matched station images in two sizes. Core data remains byte-identical. Thumbnails are in the offline shell. Full-size artwork falls back to the local thumbnail offline.
- Provider audio was intercepted and answered with the local test WAV during transport tests. Actual provider availability, legacy URL repair, mobile background playback and content redistribution remain open.
- All 3,558 occurrence word ranges fit the legacy space-delimited display text. One of 814 source ranges extends past the final word. Phrase 7138 references words 17 through 21 of S48V24, whose display string has 20 positions under the legacy tokenizer. The dialog shows the original text without that highlight. Editorial review remains open.

## Local verification

The PWA regressions passed on both the transaction fallback and Web Locks paths. The private build passed 58 ordered search oracles, 163 prerendered station route checks, and three fresh browser launches with the HTTP origin stopped. The private UI test exercised all six search modes, result paging, a three-phrase Mutashabihat result, exact source-word text, favorite and bookmark recovery, sort/search, expanded playback, seamless navigation, real queue advancement with test media, and theme persistence. It reported zero page errors. The frontend type check returned zero warnings and errors, both unit tests passed, and Django returned clean system checks and 55 passing tests on a disposable test DB. Local CI-equivalent checks ran without a push.

The delayed install was also repeated with the private dataset already present, matching the symptom of readable verses alongside an error. See `$E/existing-install-before.json` and `$E/existing-install-after.json` for browser, worker, request and IndexedDB samples. See `$E/checks/` for logs, the capture helpers and the read-only local Django harness. The current branch adds a 16-second delayed-shell regression to frontend CI. The source and disposable SQLite files still have SHA-256 `2e2eb2d1392b9d3ac7b7b3cf889c0c22afd02865d06f6255fcf5b42f0a962523`.

Run from the UI worktree root in this environment. The media helper expects a fresh destination when regenerating variants.

```sh
L="$HOME/fathaker-foundation-local.AKUHlBBH"
export PATH="$HOME/fathaker-phase0-FO0IJBtD/B/runtime/bin:$PATH"
# Optional regeneration into a new directory
"$L/venv/bin/python" backend/tools/preview_media.py "$L/dev.sqlite3" "$L/library" ../Fathaker/media "$L/ui-evidence/media-new"

(cd backend && DEBLOYED=0 K_SERVICE='' DATABASE_URL='' SQLITE_PATH=:memory: "$L/venv/bin/python" manage.py test --noinput)
cd frontend
npm ci
npm run check && npm test && npm run build
SLOW_INSTALL=1 npm run test:pwa
WEB_LOCKS=1 npm run test:pwa
npm run build -- "$L/library" "$L/ui-evidence/media-reviewed"
# Use the private site path printed by the preceding build, or this preserved verified copy
BUILD_DIR="$L/ui-evidence/site" ORACLE_FILE="$L/oracle.json" WEB_LOCKS=1 npm run test:pwa
PREVIEW_ORIGIN=http://127.0.0.1:4185 node tests/private-ui.mjs
```
