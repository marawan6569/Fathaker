# Functional parity review

The comparison starts at `5554c54`. Django paths below are relative to `backend/`, and Svelte paths to `frontend/src/`.

| Surface | Legacy source | V2 source | Baseline finding and required correction | Acceptance |
|---|---|---|---|---|
| Mushaf | verses/templates/verses/quran_mushaf.html, static/verses/js/mushaf.js, MushafPageAPI | routes/verses/mushaf, lib/reader.ts | Page jumps, gestures, surah headings, markers and bookmark exist. Search links identify only the page. Add stable ayah targets and persisted font size requested in this milestone. | First/last, boundaries, history, reload, swipe, local bookmark, targeted verse |
| Search | verses/api_views.py, static/verses/js/quran_search.js | routes/verses/search, lib/search.ts, search.worker.ts | Six modes and ordered IDs already work. Display splitting can cut a grapheme and misses aligned unmarked text. Retain form state on back navigation. | DRF oracle, repeated/unalignable matches, original text and broad-query rendering |
| Similar verses | verses/mutashabihat.py, assets/phrases.json, import_mutashabihat.py, static/verses/js/mutashabihat_modal.js | lib/ui/Similar.svelte, lib/reader.ts | Source and occurrence rows exist. Investigate tokenization and record all uncertain alignments. Preserve inclusive ranges and selected ayah links. | Full corpus join and range audit, keyboard dialog, overlapping phrases, offline |
| Radio | radio/models.py, views.py, radios_list.html, radio_detail.html and static/radio/js | lib/ui/RadioDirectory.svelte, routes/radio, lib/stations.ts | Ranked directory, tags, shares, reversible favorites and direct streams exist. Ranked legacy categories are exported but absent from filters. Counter readability and failure/retry need work. | 163 routes, filters, snapshot counters, selected station across views |
| Playback | static/radio/js and static/verses/js per-page players | lib/playback.ts, AudioPlayer.svelte, ExpandedPlayer.svelte | One element survives navigation. Boolean state loses loading/interruption/ended, and late play promises can fail a newer source. Add source-scoped lifecycle and Media Session. | Deterministic switch/failure/offline tests plus separately bounded real-provider test |
| Navigation | core/models.py, core/context_processors.py, templates/base/base.html | routes/+layout.svelte, lib/catalog.ts | Active link labels exist without destinations. Restore allowlisted existing links in the private preview. | URL policy, real menu/footer, theme and RTL at phone width |
| Offline | V2 approved change from online Django | lib/offline.ts, scripts/sw.js | Verified shell plus IndexedDB, 16-second CI regression, last-good library already implemented. Preserve existing behavior, exercise release replacement and network-required audio. | Stopped origin, persistent profile, previous UI worker upgrades, untouched personal data |

Historical counters are read-only. Favorites remain local. Native release, new reciter models, account sync and audio downloads have separate authorization gates.

## Review result

The private owner preview is running at `http://127.0.0.1:4185/`. The approved UI baseline is `5554c5470d599d2d84c0ead91e94b868db9a8b11`. The earlier matrix records the intake audit. The following results are from this milestone on desktop Linux Chromium. Phone-size screenshots use desktop Chromium at 390 × 844.

| Surface | Result | Evidence and remaining difference |
|---|---|---|
| Mushaf | PASS | Compared every rendered verse, stable ID, page and surah heading against the export while offline. Totals were 6,236 verses, 604 pages and 114 surah headings. Compared both text representations in the export to SQLite. Exercised page 1, 604, out-of-range input, keyboard, injected swipe, history, reload, explicit bookmark, font size, ayah deep links and related-verse navigation. |
| Search | PASS for tested semantics | All 340 ordered comparisons with the local Django oracle passed online and offline. Six modes, diacritics, repeated words, page/range/surah criteria, result expansion and restored search history are covered. Whole-word highlights are escaped text segments. Normalized highlights require a verified mark-stripping map for the entire display string. An unalignable match still returns the verse. |
| Mutashabihat | PASS references; editorial review OPEN | Grouping, related/current references, keyboard dismissal, offline modal and unaltered text passed. A separate ayah action exposes all groups including overlapping ranges. See the editorial findings below. |
| Radio and navigation | PASS on tested controls | 163 Unicode-capable station routes, nine categories, 21 tags, rank/likes/views/name sorting, local favorites, volume, sharing controls, five configured external links and three configured internal links. Historical counters are read-only. Reviewed artwork is local. An offline detail uses its installed thumbnail. The app allocates zero additional persistent cache for large detail artwork or audio. The browser may maintain its own HTTP cache. The OS share sheet and destination websites have not been qualified. |
| Audio and Media Session | PASS in Chromium | One root element, typed live/recording/sample sources and eight lifecycle states. Tests exercised stale play rejection and events, rapid switching, buffering, pause/resume, mute, finite queue advancement, missing associations, interruption, deliberate retry and stop. Live tracks have no finite duration or seeking. Chromium reported the selected station title and playback state after navigation. Hardware and lock-screen actions remain unqualified. |
| Automatic installation and updates | PASS | Before installation a fresh navigation had a heading and Ready=false. Verified integrity, pause/resume, interrupted/corrupt updates, missing cached route, personal data, transaction fallback and Web Locks. After a stopped-origin browser restart an unvisited station, reading, all six search modes, modal, preferences and favorites worked. Live playback reported offline and could be retried after reconnect. |
| Backend and shared contract | PASS | Existing Django suite on SQLite and disposable PostgreSQL, 55 tests each. System and drift checks, collectstatic, exporter contract tests, migration rehearsal, Docker build and local static/admin smoke passed. |
| UX and performance | PASS measured RTL geometry; FAIL landing transfer target | No horizontal overflow in the exercised views. At 390 px width the active player ended at y=752, above navigation at y=763. The inherited Arabic UI font alone exceeds the 400 KB landing target under gzip. See measurements below. |

### Actual media sample

Chromium made a user-initiated direct HTTPS media request to each selected radio host. It received HTTP 200, HTTP/2 and audio/mpeg from both. The playback clock advanced and the same element continued on the search page. No redirects were observed. The 161 other stations were unprobed. The private sidecar already carried the radio sources at intake. The new navigation extension leaves the core content object unchanged.

| Sample | Outcome |
|---|---|
| Station 4 on qurango.net | PASS, 223,593 observed body bytes |
| Station 8 on backup.qurango.net | PASS, 245,303 observed body bytes |
| Recording 1 on cdn.alquran.cloud | FAIL, Chromium reported ERR_NAME_NOT_RESOLVED before a media response |
| Recording 2 on cdn.islamic.network | FAIL, Chromium reported ERR_NETWORK_CHANGED before a media response |

These two recording failures describe this browser run. The other 18,706 associations were unprobed. The deterministic journey intercepts media with a test tone, including its recovery case. Actual connectivity restoration on a real provider remains unverified. Rendering and offline installation require zero provider requests. Streaming uses the native media element directly, without credentialed fetch, Web Audio decoding or an application proxy.

### Editorial discrepancy record

The importer and source assets agree with the local database for all 814 phrases and all 3,558 occurrence references and inclusive ranges. Each occurrence was also checked against the inverse verse index. Under the local display's space-delimited tokens and combining-mark removal, 1,365 occurrence slices matched their source, 2,190 differed, and three had an unusable source range. The latter groups retain the original text without an unsupported occurrence highlight. The audit found 1,629 word positions covered by multiple ranges. A differing string can itself be a legitimate similar phrase. Technical matching alone cannot establish the intended editorial alignment.

Phrase 7138 has source S48V24, words 17–21. The source asset explicitly declares that range and separately lists 15–19 as an occurrence in the same verse. The stored display has 20 space-delimited words. The upstream guide calls for word-by-word script data. There is no authoritative alignment table in this export that establishes the intended source span or proves a particular edition or indexing error. Source data is preserved. For 56 phrases the declared occurrence count differs from the enumerated count; 55 ayah-count and 46 surah-count fields also differ. The private `editorial.json` identifies every unresolved occurrence and discrepancy by stable reference. Recreate it with the audit command below.

### Measured footprint

| Metric | Result |
|---|---:|
| Static site, including optional images | 18,126,435 B |
| Core content | 5,248,753 B raw; 848,448 B gzip |
| Integrity-checked shell | 549 resources; 4,905,359 B raw; 1,789,745 B gzip |
| Shell, core, content manifest and worker script | 10,297,076 B uncompressed |
| Two-tab installation with Web Locks | 1,485 ms, one core object fetch |
| Initial root JavaScript | 181,044 B body, 186,444 B browser transfer on the uncompressed local server; 59,923 B estimated gzip |
| Initial page bodies including HTML | 1,254,351 B; 555,100 B estimated gzip. Target 400 KB |
| Fresh page through Ready | 627 observed requests, 552 distinct paths, all loopback |
| Worker cold open / first query round trip | 16.9 ms / 31.1 ms |
| Worker warm P95 / sampled JS heap | 1.2 ms / 8,096,132 B |
| Broadest oracle query | 5,732 IDs in 0.5 ms |
| Search-to-render, first / warm P95 | 52.9 ms / 33.5 ms over 313 rendering samples including the first. Previous UI warm P95 was 33.4 ms |
| Cold usable reader with origin stopped | 380.8 ms P95 across 30 desktop browser launches |

The search rendering clock spans input dispatch, worker reply and DOM result sequence, followed by an animation frame. This is a browser rendering proxy. Cold launch includes starting Chromium, opening the reader and observing Ready and its first verse. Heap is one worker sample, not peak process memory. Gzip figures compress each body separately. The local HTTP server served uncompressed bodies. The 844,676-byte UI font is byte-identical to the previous private build and contributes 453,570 B even under gzip. Chromium's sampled storage estimate for caches, IndexedDB and service-worker registrations was 5,469,440 B, 1,652,679 B and 142,820 B respectively. Request counts include browser and worker requests for overlapping paths.

### Evidence and reproduction

The private evidence directory on the owner's host is `~/fathaker-parity-local.EJvz6Ewz/`. Use `final-journey.log`, `journey.json`, `full-corpus.log`, `final-real.log`, `providers.jsonl`, `footprint.json`, `landing.json`, `editorial.json`, `integrity.json`, `final-{unit,check,locks,slow,private-ui}.log`, `backend-{sqlite,pg}.log` and `docker-{build,smoke}.log`. Screenshots are `reader-player-{1365-light,390-light,390-dark}.png`, `station-playing-desktop.png`, `expanded-player-desktop.png` and `radio-provider-failure-mobile-dark.png`.

The previous shell was seeded on the same origin in a dedicated browser profile. A replay first reopened that profile offline, started the existing audio, restored connectivity, staged the replacement and kept playback alive while it waited. Closing the last old client allowed the native worker to activate and retire its predecessor. A fresh Chromium process then verified the new footer, cache, original core digest and saved favorite. See `upgrade-gate.log` and `upgrade-gate.cjs`. Earlier replay attempts sampled caches before activation finished. Owners with existing tabs can close all preview tabs and reopen the same URL after the update stages.

Run the following from the implementation worktree on this workstation. Use a fresh private directory for new exports, screenshots or test profiles. The checked-in tests default to neutral content for CI. The private commands below explicitly select the local export.

```bash
cd ~/Documents/work/Fathaker-parity
export PATH="$HOME/fathaker-phase0-FO0IJBtD/B/runtime/bin:$PATH"
L="$HOME/fathaker-foundation-local.AKUHlBBH"
D="$HOME/fathaker-parity-local.EJvz6Ewz"
R=$(mktemp -d "$HOME/fathaker-review.XXXXXXXX")
"$L/venv/bin/python" backend/tools/audit_phrases.py "$L/library" > "$R/editorial.json"
"$L/venv/bin/python" backend/tools/preview_media.py "$L/dev.sqlite3" "$L/library" ../Fathaker/media "$R/media"
cp "$L/dev.sqlite3" "$R/oracle-copy.sqlite3"
(cd backend && DEBLOYED=0 DATABASE_URL='' K_SERVICE='' SQLITE_PATH="$R/oracle-copy.sqlite3" ORACLE_OUTPUT="$R/oracle.json" "$L/venv/bin/python" manage.py shell < tools/search_oracle.py)
cd frontend
npm ci && npm run check && npm test && npm run build
SLOW_INSTALL=1 npm run test:pwa && WEB_LOCKS=1 npm run test:pwa
npm run build -- "$L/library" "$R/media" > "$R/build.log"
SITE=$(tail -1 "$R/build.log")
BUILD_DIR="$SITE" WEB_LOCKS=1 ORACLE_FILE="$R/oracle.json" npm run test:pwa
BUILD_DIR="$SITE" EVIDENCE_DIR="$R" node tests/parity.mjs
PREVIEW_ORIGIN=http://127.0.0.1:4185 node tests/private-ui.mjs
PREVIEW_ORIGIN=http://127.0.0.1:4185 ORACLE_FILE="$R/oracle.json" node tests/corpus-pages.mjs
```

The opt-in public provider command is `CHECK_PUBLIC_MEDIA=1 PREVIEW_ORIGIN=http://127.0.0.1:4185 node tests/provider-sample.mjs` from frontend. Previous results are already recorded. Backend test settings and disposable PostgreSQL, rehearsal and Docker commands are in [the foundation report](foundation.md). The implementation uses the committed lockfile and Node 24.13.0.

The owner's installed preview can be restarted with `systemctl --user restart fathaker-ui-review`. To stop it use `systemctl --user stop fathaker-ui-review`. After stopping, rebooting or losing the transient unit, start it with the following command.

```bash
systemd-run --user --collect --unit=fathaker-ui-review /usr/bin/python3 -m http.server 4185 --bind 127.0.0.1 --directory "$HOME/fathaker-parity-local.EJvz6Ewz/preview"
```

The original 5,959,680-byte SQLite snapshot has SHA-256 `2e2eb2d1392b9d3ac7b7b3cf889c0c22afd02865d06f6255fcf5b42f0a962523` before and after. All generated datasets, screenshots, provider logs and databases remain private. The Android archive-extraction, physical Android performance/background/interruption, iOS build/device, religious source verification, redistribution/media rights, editorial alignment and recitation catalog gates remain open. Owner review, mobile/device qualification and a measurement of typeface-preserving font delivery are the recommended next steps. A reciter catalog needs separate authorization.
