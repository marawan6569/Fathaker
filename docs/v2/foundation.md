# Production Foundation verification

The implementation branch is `feature/fathaker-v2-foundation`. The private desktop preview uses the existing Fathaker snapshot. Ordinary builds and GitHub Actions use a two-record neutral fixture. Deployments, production reads, external audio requests and physical installations were outside this run. See the [handoff](HANDOFF.md) for the commit ledger and locations.

## Verification ledger

| Gate | Result | Evidence |
|---|---|---|
| Mechanical move | PASS | Existing Python imports and app labels retained. All 29 files in migration directories, including old migrations, matched their Git blobs. Firebase rewrite and Cloud Run runtime settings retained. |
| SQLite and PostgreSQL | PASS | 55 existing tests per engine before and after. Python 3.12.3, Django 5.2.19, DRF 3.16.1, PostgreSQL 17. System checks, dependency check, migration drift check and static collection passed. |
| Migrations and schema | PASS | Identical Django graph, dependencies and applied plan. Clean SQLite databases had the same 59 schema objects. Clean PostgreSQL schema-only dumps matched after excluding pg_dump's random session marker. SHA-256 `8dc3a5eaaf8eb94e17f5b1fe4e43d27c34dc07e69c7232b4f6fb007c10a83b86`. |
| Snapshot compatibility | PASS | Read-only comparison matched schema, ordered full-row hashes and counts for every app table, all 163 Unicode radio route resolutions, Admin redirect, list/reader/search status and four populated API responses. The snapshot had 52 applied migrations. Rehearsing taggit.0007 on a further copy changed only its migration ledger. |
| Permissions, media and cache | PASS locally | Synthetic staff login, admin permission denial/grant and relative upload key verified. Existing suite covers image fallback/manifest rendering, public cache behavior and security settings. Local PostgreSQL rehearsal round-tripped 14 fixture records in 12 models including M2M, permissions and sequences. Live GCS and production credentials were outside the test. |
| Container | PASS | Credential-free build, 55 tests inside the image and HTTP smoke. With disposable data mounted read-only, root returned 302, radio 200, admin 302, static brand CSS 200 and verse detail 200. A freshly migrated empty database returned 404 for the radio list before loading any stations. |
| Frontend | PASS | Node 24.13.0, Kit 3.5.0, Svelte 5.60.2, static adapter 4.0.1, Vite 8.4.1, plugin 7.3.3, TypeScript 6.0.3, svelte-check 4.7.9, Playwright 1.65.1, AJV 8.20.0, Node types 24.10.2. Lockfile install, type check, unit tests, static build and desktop browser checks ran without Django. Two neutral builds matched all 41 output hashes. |
| Routing and audio | PASS on desktop Chromium | Arabic RTL HTML and canonical links, proper unknown-route 404, Unicode library route, legacy search/reader/radio paths, private SSG for 163 station slugs. The same playing HTMLAudioElement survived client navigation and staging a waiting worker. Stopped-origin play and pause passed on the local tone. The real reader reopened page 2 via its historical fragment and displayed the exact source text. |
| Content and policy | PASS on desktop Chromium | Automatic install, interrupted and corrupt candidate, abort at transaction commit, resume from a paused transfer, valid replacement, personal preference preservation, Web Locks and concurrent fallback, pause during SW update, stopped-origin restart and partially evicted shell. Three nonpublic/write requests bypassed the worker. Neutral fixture exercises fault injection. |
| Shared contracts | PASS | Draft 2020-12 schemas drive the public SQL projection, generated TS types and compiled browser validators. Both ends check the relation map, distinct IDs and verse ordering. Clean migration plus neutral export reproduces the fixture exactly and excludes a synthetic account. |
| CI | PASS local equivalents | Independent path-filtered Django and frontend workflows. Shared contracts and workflow changes run both. Hosted Actions UNRUN on this local branch. |
| Publication | OPEN | Rights, edition and editorial review, signed release/distribution and rollback policy, complete legacy search/highlighting parity and mobile qualification remain future gates. |

## Phase 0 review

The seven approved planning documents are the historical design record. The separate scratch workspace contains initial and final versions. The final B lockfile and peer metadata support Kit 3 and Node 24. The older Kit 2/Node 22 notes and initial benchmarks describe an earlier checkpoint. B used `measure.mjs` to time input dispatch through a result-sequence DOM change and a subsequent animation frame. The number includes scheduling and rendering opportunity. It cannot measure physical display completion.

The original fixture worker indexed previews by `id - 1`, stripped a small set of marks and assumed contiguous IDs and exactly 6,236 rows. The foundation reads the two stored text representations, uses the actual stable row ID and verifies ordered results with independent API responses. The Phase 0 B worker tests were rerun on the locked runtime. The original raw desktop samples reported first/warm P95 31.6/32.1 ms, 299 ms stopped-origin cold-launch P95 over 30 process starts, and about 3.23 MB sampled worker heap. The Android Chrome emulator reported 76.3/33.1 ms. The earlier compressed shell JS, core data and complete install were 45,159, 90,434 and 530,070 bytes. Those figures apply to the Phase 0 synthetic build.

Review of the B installer, service-worker source and two-tab/eviction reports confirmed that the old active pointer survived failed updates. Replacement shell staging previously bypassed pause and the lockless path could duplicate work. The new implementation records policy in IndexedDB, verifies each shell response and commits a verified complete library and revision in one transaction. Personal data occupies a separate store. A competing writer can commit only against the revision it saw before downloading. Without Web Locks both tabs may transfer bytes. Conflicting candidates cannot interleave their records. The two-tab neutral runs recorded two transfers without locks and one with locks.

In C, PlaybackService creates the ExoPlayer and owns its MediaSession. The WebView bridge reconnects a MediaController. The saved API 31 emulator timeline records two queue advances over 600,554 ms screen-off, Activity destruction, native playback while detached, reattachment and paused service destruction. Earlier evidence covers abrupt process death, competing audio focus, injected noisy callback and five queue JVM tests. Fresh APK hashing and verification matched the repeat-build digest `a38e96a114b67b06885e442f10a683cc40a79922facd31dc007149be2a516f15` (18,810,430 bytes). The original ten-minute APK has digest `dddaa63eab57f565809b8582c240bf3c00abedfeb4a4a34510f23529ce360583`. Its 541 unpacked entries match. The differing ZIP byte layouts explain the earlier incremental repeat-hash failure. apksigner exited successfully with META-INF entry warnings. The matching artifact was produced with forced Gradle task reruns and the same debug key. Fresh native builds and lifecycle runs were UNRUN for this unchanged prototype.

### Android release security

**FAIL** for a privileged build or release. The prototype locks Capacitor CLI/core/android 7.6.11 and tar 7.5.24. The archived normal `cap sync android` trace identifies extraction of the bundled Cordova plugin template. Node 22.15.1, JDK 21, Gradle 8.11.1, AGP 8.7.2, SDK 35 and Media3 1.5.1 describe that prototype. The fresh lockfile audit reports one affected package with 20 advisory records (19 high, one moderate), up from 19 in Phase 0. The runtime-only npm audit reports zero. Reachability concerns the builder; individual advisory exploitability on that fixed template was not tested.

Registry inspection found CLI 7.6.11, 8.6.3 and 9.1.0 all require `tar ^7.5.3`. The published fixes needed include tar 8.0.2. No supported fix was found in those ranges. A future retest needs a supported upstream range, a clean lockfile audit, an isolated unsigned rebuild and native lifecycle checks. Until then limit experiments to a disposable unprivileged builder with pinned trusted inputs, no host home/socket mounts, signing material or deployment credentials. [Capacitor releases](https://github.com/ionic-team/capacitor/releases) · [CLI 9.1 manifest](https://raw.githubusercontent.com/ionic-team/capacitor/9.1.0/cli/package.json) · [8.0.2 advisory](https://github.com/advisories/GHSA-7c32-79xj-j3jp) · [additional advisory](https://github.com/advisories/GHSA-9239-v992-p74f)

Physical Android Chrome/PWA performance, audible background playback, lock-screen controls, real headset/Bluetooth disconnect, call interruption and OEM battery policies remain **UNRUN**. iOS simulator, AVPlayer and physical iPhone gates are **UNRUN**.

## Local data and search

The owner-identified source is the ignored SQLite file in the planning checkout. Both it and its older db_backup.sqlite3 are 5,959,680 bytes, passed integrity_check and reported zero foreign-key violations. The separate 0400 migration snapshot and local media backup are identified in deployment/PROVISIONING.md. Only private disposable copies were used by Django. The primary and copy SHA-256 matched before and after the verification run. The source schema fingerprint is `03d8584013a372c5d0afd5d58fa8690102a810167da43eed2e405d1206669382`. Sensitive rows were compared locally by digest and counts. Private fixtures, credentials, raw database contents and media stayed outside source control.

The exact field allowlist is in [library.schema.json](../../shared/contracts/v1/library.schema.json). The private export includes the original display and unmarked text, verse IDs/numbers, Surah IDs/names, page, juz, quarter, sajda, phrase ranges/relationships, radio names/slugs/ranks/counters/image keys, categories/tags, audio IDs/names/associations and active navigation labels/types. Provider URLs and external navigation destinations stay in Django. The development player uses one neutral tone. No account, email, password hash, session, permission, admin log, token or private file is part of the release object.

| Local inventory | Count |
|---|---:|
| Surahs / verses / Mushaf pages | 114 / 6,236 / 604 |
| Phrases / occurrences | 814 / 3,558 |
| Audio records / verse–audio associations | 18,708 / 18,708 |
| Stations / ranked categories / station–category associations | 163 / 9 / 101 |
| Radio tags / station–tag associations | 21 / 419 |
| Active navigation entries | 8 |

The snapshot contains ranked legacy category tables outside the active Django graph. Fresh databases lack those tables. The exporter handles either representation and rejects a partially present legacy pair. All 6,236 display/search string pairs and stable keys matched the source. All 3,558 occurrence ranges fit the stored verse's whitespace-token bounds. Editorial alignment and visible highlight offsets remain unverified. Legacy recording identities, availability and redistribution rights are unresolved.

The private object is 5,248,753 bytes (848,448 gzip) with SHA-256 `441214733ec69d0d0ba23abca9d62f28d212ac79dc74bccbcc81eb45b3f99731`. Two independent exports matched. The 58 cases compare ordered database IDs returned by the worker with the local DRF endpoints for keyword/substring, marked and unmarked words, repeated word, multiword, prefix/suffix, surah, page, reversed inclusive range and occurrence membership for a real phrase. Full by-ayah and phrase-union UI parity, every possible query, religious correctness and a reviewed highlighter remain open.

| Actual-content benchmark, desktop Chromium 159 | Measurement |
|---|---:|
| Input dispatch to result DOM update plus one animation frame, first / warm P50 / P95 | 52.7 / 33.3 / 33.5 ms |
| Worker library read, including IndexedDB structured clone | 19.6 ms |
| Worker construction through first query response | 26.9 ms |
| Warm worker round-trip P50 / P95 | 0.4 / 1.1 ms |
| Sampled worker JS heap | 5,873,408 bytes |
| Browser estimate, IndexedDB / total origin | 1,652,201 / 4,040,394 bytes |
| Fresh install including opening two tabs and both reaching Ready | 1,419 ms |
| Offline browser launch through Ready, three stopped-origin samples | 300.2 / 300.1 / 304.0 ms |

Search-to-render used 100 warm queries after the first. Worker round-trips came from the separate API oracle run. Heap is one CDP sample and storage is Chromium's estimate. Three cold starts show observed latency with this build and hardware. [Raw desktop samples and counts](evidence/desktop-local-corpus.json)

## Installation and update boundaries

A local development release has a schema version, content digest, byte count, verse count and source classification. A single object is downloaded into bounded memory, hashed, validated and committed atomically. Resume retries that object from its beginning. The old active library remains readable during a failed download or transaction. User pause aborts the foreground fetch and the activation transaction checks the persisted policy. Personal preferences survive content replacement. Origin eviction or explicit browser clearing can remove both stores.

Only the explicit static route and asset inventory receives cache handling. Staging uses anonymous GETs and rejects redirects, private shell responses and hash mismatches. Both the current page and a replacement SW read the persisted pause policy. One in-flight shell asset may finish after pause. A replacement stages fully before the browser permits activation. The browser can check its worker script independently and can activate a fully staged waiting worker when all old clients close. The app never calls skipWaiting. Readiness is checked on launch and install/recovery against the active content and the controlled shell. An incomplete shell suppresses Ready. Signing, downgrade governance, deployed cache header policy and large media transfers require a publishing milestone.

## Reproduction

Run from the implementation worktree. Install Python 3.12 and the version of Node in frontend/.nvmrc. Use a private output directory and a copy of the source. This creates a fresh copy of the current local snapshot and serves only the generated preview.

```bash
umask 077
evidence=$(mktemp -d)
cp ../Fathaker/db.sqlite3 "$evidence/dev.sqlite3"
cmp ../Fathaker/db.sqlite3 "$evidence/dev.sqlite3"
python3 -m venv "$evidence/venv"
source "$evidence/venv/bin/activate"
pip install -r backend/requirements.txt
python backend/tools/compare_snapshot.py ../Fathaker "$evidence/dev.sqlite3" > "$evidence/before.txt"
python backend/tools/compare_snapshot.py backend "$evidence/dev.sqlite3" > "$evidence/after.txt"
cmp "$evidence/before.txt" "$evidence/after.txt"
python backend/tools/export_library.py "$evidence/dev.sqlite3" "$evidence/library"
cd backend
export DEBLOYED=0 K_SERVICE='' DATABASE_URL='' SQLITE_PATH="$evidence/dev.sqlite3"
python manage.py check
python manage.py makemigrations --check --dry-run
python manage.py collectstatic --noinput
python manage.py test --noinput
python tools/test_export.py
ORACLE_OUTPUT="$evidence/oracle.json" python manage.py shell < tools/search_oracle.py
cd ../frontend
npm ci && npm run check && npm test && npm run build
npx --no-install playwright install chromium
npm run test:pwa
WEB_LOCKS=1 npm run test:pwa
npm run build -- "$evidence/library" > "$evidence/private-build.log"
preview=$(tail -1 "$evidence/private-build.log")
BUILD_DIR="$preview" ORACLE_FILE="$evidence/oracle.json" WEB_LOCKS=1 npm run test:pwa
python3 -m http.server 4173 --bind 127.0.0.1 --directory "$preview"
```

For a disposable PostgreSQL rehearsal, from `backend/` in that virtual environment, use the following. The rehearsal requires an empty loopback database. Use a fresh container for each run. The rehearsal and the test runner refuse a server that is not declared disposable, so set `FATHAKER_DISPOSABLE_PG_TARGET` only to a server you just created for this. The accepted configurations are in [the security document, §11.3](quran-core-phase6c-security.md).

```bash
pg=$(docker run -d --rm -p 127.0.0.1::5432 -e POSTGRES_PASSWORD=fixture -e POSTGRES_DB=fathaker_rehearsal postgres:17)
until docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres >/dev/null; do sleep 1; done
port=$(docker port "$pg" 5432/tcp | cut -d: -f2)
export DATABASE_URL="postgresql://postgres:fixture@127.0.0.1:$port/fathaker_rehearsal"
export FATHAKER_DISPOSABLE_PG_TARGET="127.0.0.1:$port"
REHEARSAL_DATABASE_URL="$DATABASE_URL" python deployment/rehearse_migration.py
python manage.py test --noinput
docker stop "$pg"
docker build -t fathaker:local .
```

The Django workflow includes the container smoke commands. Run future signing, hardware and rights work only in separately authorized milestones. The next application milestone is a reviewed reader/search slice with verified verse anchors and original-text highlighting.

A clean Git-archive replay exposed an intermittent test harness failure: the CDP listener counted a fourth, unrelated network response during its three-request cache-exclusion check. The revised harness tags the three requests, waits for their bodies and asserts their exact paths and service-worker flags. The 320-pixel RTL development smoke also found an overflowing search field. The responsive form now fits that viewport. Comparison output, test logs and the initial harness failure are retained in the private evidence directory.
