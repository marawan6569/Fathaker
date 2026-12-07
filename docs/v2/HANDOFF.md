# Fathaker V2 handoff

## Product Readiness and Mobile Integration

The dedicated review worktree is `~/Documents/work/Fathaker-readiness` on `feature/fathaker-v2-product-readiness`. Its base is `f5c16c6827c2065781eb3be0e0d2553c2e9c483f`. The older worktrees are preserved. Stop here for owner visual review and physical-device qualification. The scope freeze covers reciter and riwayat expansion, Azkar, Tasbeeh, accounts and cloud sync.

Open the [local preview](http://127.0.0.1:4185/), [comparison gallery](http://127.0.0.1:4189/), [product and verification report](product-readiness.md) and [APK installation, physical checklist and restart commands](android-acceptance.md). Private logs, snapshots of rendered interfaces and the debug APK are under `~/fathaker-readiness-private/`. The APK is `Fathaker-qualified-debug.apk`, 18,112,850 bytes, SHA-256 `12e01e014f5b91a97c96f4f4fb31f02edf805040b178ef63076e206f7230baf2`.

All 604 pages and 340 ordered search comparisons passed offline on web and Android API 31. Django passed 55 tests on each of SQLite and PostgreSQL. The original database SHA-256 is `2e2eb2d1392b9d3ac7b7b3cf889c0c22afd02865d06f6255fcf5b42f0a962523`. The Android release variant remains blocked by the build dependency audit. Physical locked-screen audio, TalkBack, modern device behavior, the provisional package identity and redistribution rights need review. The local build uses a dedicated debug signature.

| Local commit | Reviewed change |
|---|---|
| `485471c` | Arabic UI font delivery with preserved glyphs and shaping |
| `b673b46` | Homepage, restored Django footer, library notices, PWA installation and settings |
| `88dfd7c` | Isolated debug builder, Capacitor shell, private bundled storage and Media3 playback |
| `d6c23d7` | Cross-tab installation, theme synchronization and credits |
| `e353b19` | Shared exhaustive corpus checks and actual Android System UI playback controls |
| `580f33b` | Verified dark-mode settings screenshot timing |
| `98d5918` | Repeatable emulator swipe lock-screen play and pause with OS-session assertions |
| Closing review commit | Device guide, screenshots and evidence index, checksums, handoff and review disposition. Resolve with `git rev-parse feature/fathaker-v2-product-readiness`. |

**Previous review** — Functional Parity and Unified Audio. Use the [acceptance matrix, measurements and preview commands](functional-parity.md#review-result). The private preview runs on 127.0.0.1:4185 in the existing origin. Worktree `~/Documents/work/Fathaker-parity`, branch `feature/fathaker-v2-functional-parity`. Earlier checkpoint entries below are historical.

**Checkpoint:** Production Foundation review. Worktree `~/Documents/work/Fathaker-foundation`, local branch `feature/fathaker-v2-foundation`. Planning checkout `~/Documents/work/Fathaker` remains on `93176ce1f055f98baf94d59c24fdcfbef0a234e7`, descended from `fc5c3b3aba3b5133faa396701731f66426c08c0b`. There was one clean worktree at intake. The implementation is in the sibling worktree. No push, merge, publication or production change occurred.

The [verification report](foundation.md) contains the acceptance ledger, actual inventory, exact dependencies, reproduction commands, eligibility/update policy, measured results and Android disposition. The [desktop samples](evidence/desktop-local-corpus.json) contain counts and timings only. The [root instructions](../../AGENTS.md) identify application ownership and CI entries.

## Commit ledger

| Commit | Verified change |
|---|---|
| `98c7709c833236b379b1a38446895212c3ac3d7b` | Mechanical Django move, including Python packages, assets, 29 migration files, Docker context and backend scripts. 55 tests per database before and after. |
| `a96b2b5b6e7436edf9408a661bc78f4c37855cd5` | Shared v1 contracts, neutral CI fixture and private read-only exporter. Repeated real exports matched. |
| `93f7d536400fe900e73250bd3e43a17f80b645f7` | Static Arabic shell, local DB and policy, search worker, audio transport, browser harness and private station route generation. |
| `6fbe2bf931d0e10fab8da0287b8af17093211a47` | Content reference checks, immutable shell checksums, synchronized state, stable build identity, legacy categories and snapshot comparison tools. |
| `d84a8be479800ed2077107d80d942c33f978ff46` | Private exporter writes, development-mode search, 320-pixel RTL layout, actual transaction abort, mid-transfer pause and offline play/pause/reader fragment checks. |
| `73727eeaabc79d4ac06ebc82d4379be1cc2717dc` | Independent CI path filters, shared validations, container smoke, explicit disposable Compose mount and Python validator pin. |
| `57a3a1ee7ff1e7fee181b66800848f17e356d4b6` | Correlated CDP requests in the cache-exclusion test after a clean replay counted unrelated traffic. |
| Tip documentation commit | Foundation report, agent instructions, source links and portable aggregate evidence. Resolve the exact tip with `git rev-parse HEAD`. |

At closure the expected output of `git status --short --branch` is just the implementation branch header. The exact closing SHA, status of both worktrees and source checksums are also recorded in `final-git.txt` outside Git.

## Local evidence for the next agent

- **Primary source:** `~/Documents/work/Fathaker/db.sqlite3`, 5,959,680 bytes, SHA-256 `2e2eb2d1392b9d3ac7b7b3cf889c0c22afd02865d06f6255fcf5b42f0a962523`. Older sibling `db_backup.sqlite3` SHA-256 `39ab658d49c63b282e1bb4e1522687f789ff6e4fb1536c532f9a6ffb10b0368c`. The migration backup is `~/Documents/Fathaker-migration-backups/database-20261114T102004Z/source-untouched.sqlite3` (SHA-256 `148ce000005e2de2edcef8ef0bc5457c1cb22fc70de9b2ca113b712310b47e92`). Sibling backup directories hold media and private operational evidence. Checkout media occupies about 297 MiB. Keep all of these outside the frontend.
- **Private development scratch:** `~/fathaker-foundation-local.AKUHlBBH/`. `dev.sqlite3` is the identical disposable copy. `snapshot-upgrade.sqlite3` is the separate migrated rehearsal copy. `library/` has the private static content object and manifest. `oracle.json` contains private local query expectations. The last line of `build-private.log` gives the disposable static preview path. Serve only that site directory on loopback. Private previews under /tmp may disappear after restart and can be regenerated.
- **Django evidence:** `before-*.log`, `after-*.log`, `verify.sh`, `baseline-proof.txt`, `relocation-proof.txt`, `snapshot-rehearsal.diff`, `pg-schema-{before,after}.sql`, `rehearsal.log`, `admin.log`, `final-{sqlite,pg,contract}.log`, `docker-last.log`, `final-container-tests.log`, `final-content-smoke.log`. Final local image `fathaker:foundation-verified`, ID `sha256:09b58ea85f734565fef3e4506bf6bbe28a0471f5d968fe37fbdb990122cc84c4`. Test containers are disposable. Reproduction commands allocate fresh local ports.
- **Web evidence:** `check.log`, `front-unit.log`, `build.log`, `repro-build.log`, `dev-smoke.log`, `browser-{fixture,locks,real}.log`, `final-pwa-{neutral,locks,real}.log`. Both representations and all stable verse keys were compared against SQLite before recording measurements. The clean archive logs are `verified-clean-*.log`. The initial CDP test failure is in `clean-browser.log`. The original pause/recovery-label failure was fixed and reproduced with a missing cached route. Production UI parity and physical performance remain open.
- **Phase 0 scratch:** `~/fathaker-phase0-FO0IJBtD/`. Start with `HANDOFF.md`, `qualification/{results,reproduce,security,physical,foundation}.md`, `qualification/status.json` and `qualification/final-baseline.txt`. B and C contain the prototypes, toolchain reports and lockfiles. Read `B/evidence/{benchmark,sizes}.json`, `B/evidence/qualification/{browser,cold-launches}.json`, `C/evidence/qualification/{tar-sync.ndjson,activity-lifetime.log,focus-retry.json,normalized-hashes.txt}`. Compare `C/android/app/build/outputs/apk/debug/app-debug.apk`, `C/evidence/qualification/force-rebuild.apk` and `tested-device.apk` in the same evidence directory. The fresh metadata-only npm audits and registry responses are in the new private scratch as `android-{audit,runtime-audit,registry}.json`.
- **Restart:** use the report’s commands to rebuild from Git with the neutral fixture on any suitable host. For private real-content development on this host, reuse the verified copy and export. Check both worktrees before editing. Stop at review. The next proposed milestone is reader/search parity with source-aligned, editorially reviewed highlighting. Publication, privileged Android builds, physical Android testing and iOS each retain their own gate.

## UI migration checkpoint

The UI migration worktree is on `feature/fathaker-v2-ui-migration` from `a63e2cb`. The isolated browser reproduced the 15-second timeout and passed the same delayed installation after the lifecycle repair. See [local UI migration](ui-migration.md). The foundation worktree and its original localhost preview are separate.

The offline lifecycle repair is `6f2313f`. The private media adapter reuses the existing verified export, reads the disposable SQLite copy through an immutable read-only URI, and writes to a new private directory. The private build validated 163 stream references, 18,708 recitation references and 308 local image variants. The neutral build contains an empty media catalog. See the UI migration notes for reproduction.

Private build support is `bdc9a0a`. The migrated shell, reader, search, Mutashabihat and station surfaces passed the legacy comparison and local test commands documented in [UI migration](ui-migration.md). Runtime dependency versions and the core export checksum match the foundation. Review the new preview on port 4185 and the private gallery before rollout decisions. One out-of-bounds source range and the private media/provider release gates remain open.

Verified UI implementation commit `ab1a16dfaabeae04dba5d76f087358f9cfaec18e`. The preview serves the preserved private static build from `~/fathaker-foundation-local.AKUHlBBH/ui-evidence/site`. The comparison Django server was stopped after capture.

## Functional parity

New worktree `Fathaker-parity`, branch `feature/fathaker-v2-functional-parity`, baseline `5554c5470d599d2d84c0ead91e94b868db9a8b11`. See [functional review](functional-parity.md). Private evidence is in `~/fathaker-parity-local.EJvz6Ewz`. Both read-only snapshot copies matched the foundation SHA-256 before work. The existing 4185 service initially serves the UI milestone.

Reader/search checkpoint adds verified-display highlighting, explicit ayah targets, font preference and a full import-asset comparison. The local DRF oracle now has 340 cases. The original token source required by the asset guide is unavailable. Private editorial.json records each unresolved reference. Frontend checks, unit tests and neutral build passed at this checkpoint.

Functional parity checkpoint after reader commit a664123. AudioController now owns source selection, finite queues, interruption, retry, volume and Media Session. Run frontend npm test and npm run check on Node 24.13.0. Six tests passed with zero type diagnostics. Backend disposable SQLite/PostgreSQL each passed all 55 tests, exporter contract checks, migration rehearsal and container smoke passed. Logs are in ~/fathaker-parity-local.EJvz6Ewz. Browser/provider verification follows.

Audio checkpoint a59a485. The next private static candidate restores five configured external links, ranked categories, source availability and offline artwork fallback. Browser Back testing found two regressions: a deeply reactive restored query could not cross the worker structured-clone boundary, and same-document fragment history could leave the prior Mushaf page on screen. The fix uses a plain restored query and synchronizes the reader with browser hash and history events. Initial real-provider sample and CI results are in providers.jsonl, private-ui.log, private-pwa.log and backend-*.log in the private evidence directory. Both radio hosts played across search navigation. Each of the two sampled recording hosts failed before receiving media.

Browser checkpoint on e395404. The complete offline reader rendered every original verse in order across 604 pages and 114 surah headings. Private worker comparisons passed 340/340 online and 340/340 with networking disabled. Tests/parity.mjs covers route continuity, modal navigation, audio rejection and recovery, RTL player geometry, personal data, stopped origin and browser relaunch. The owner preview at 127.0.0.1:4185 serves the functional build. upgrade-gate.log records native worker activation after the last old client closed. Private QA files and photographs stay outside the repository.

## Functional parity commit ledger

| Commit | Checkpoint |
|---|---|
| `5554c5470d599d2d84c0ead91e94b868db9a8b11` | Provisionally accepted UI migration base |
| `a664123ebb48616ced937bc99d0de3998d339b75` | Reader targeting, search oracle, highlighting and editorial audit |
| `a59a4859a8c344c52a38f7f9615767e228295b91` | Typed persistent audio engine, native media transport and Media Session |
| `e395404af8972c739fa33161cd4010d02271dd38` | Reading/search history, local navigation, radio categories, offline notices and artwork |
| `e85ad6809f74a71926223330065278a8a566a48e` | Browser, provider and offline corpus acceptance programs and performance sampling |
| Final documentation commit | Functional matrix and review handoff. Use `git rev-parse HEAD` or `~/fathaker-parity-local.EJvz6Ewz/final-git.txt` for the resulting SHA. |

At review the four worktrees are clean. The new build retains the original UI preview origin. All checks and outstanding gates are indexed in functional-parity.md. Review the real recording failures and editorial report before choosing any subsequent media work.
