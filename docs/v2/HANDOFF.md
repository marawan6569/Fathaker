# Foundation handoff

Branch `feature/fathaker-v2-foundation` starts at `93176ce1f055f98baf94d59c24fdcfbef0a234e7`. The sibling worktree Fathaker-foundation contains implementation. Fathaker remains the clean planning checkout. Use `git rev-parse HEAD` and `git status --short --branch` at each restart.

## Baseline

Private local evidence and disposable DB live under `~/fathaker-foundation-local.AKUHlBBH/`. The untouched checkout database has SHA-256 `2e2eb2d1392b9d3ac7b7b3cf889c0c22afd02865d06f6255fcf5b42f0a962523`. Its byte-for-byte copy is dev.sqlite3. The separately preserved migration backup is documented in deployment/PROVISIONING.md. Never serve either database from a web root.

PASS before move on Python 3.12 with backend requirements, SQLite and loopback PostgreSQL 17, 55 existing tests per engine. Baseline schema, per-table digests, graph and sampled API hashes in before-data.txt. Commands in verify.sh and compare.py beside the disposable DB. Read-only comparison found 52 applied migrations and pending taggit.0007 before relocation. Clean initialization succeeded.

Phase 0 source and evidence are external at `~/fathaker-phase0-FO0IJBtD/`, indexed by HANDOFF.md and qualification/results.md. Android physical and iOS gates remain open. Next checkpoint verifies relocated backend including container and migration rehearsal.

Relocation checks PASS. Both full suites also passed after the move (55 each), 29 migration files are byte-identical, all 59 clean SQLite schema objects match. Snapshot table hashes, graph, applied plan and response comparison matched exactly, including legacy redirects and error responses. Disposable PostgreSQL transfer verified 14 synthetic records across 12 models and sequences. See after-*.log, before/after-data.txt and rehearsal.log in the private directory above.

Mechanical commit `98c7709c833236b379b1a38446895212c3ac3d7b`. Docker build and local container HTTP/static smoke passed. Synthetic staff permission denial/grant, session and local upload key passed (admin.log). The v1 development exporter validates the two shared schemas and reads only the explicit public projection from SQLite. Source and output are separate private paths. Two runs produced identical manifests and libraries. Provider URLs, private records, administrative identities and private media are excluded. Continue with the independent frontend consumer.

Content contract and private exporter commit `a96b2b5b6e7436edf9408a661bc78f4c37855cd5`. Frontend foundation now passes type checking, the ordered-search unit test, static builds and the desktop Chromium integration suite, including the 58 real-data oracle comparisons. Private preview includes 163 station entries in addition to the ordinary five static pages. Raw real and neutral logs are browser-real.log and browser-fixture.log in the private evidence directory. The private preview location is the last line of build-private.log. Only the neutral fixture is embedded in the normal static output. Test-only zero-station catalog explains its empty dynamic route enumeration. Next checkpoint adds independent CI and completes operational documentation.
