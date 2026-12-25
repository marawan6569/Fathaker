# Fathaker V2 — Final reference

**Status:** FATHAKER V2 — ARCHIVED ENGINEERING REFERENCE, by owner decision of 2026-12-25.

The unified Fathaker product will be built separately, from a new architecture with an independent backend, web frontend and mobile app. V2 stays as it is, with its whole history, so that the new work can look things up and reuse parts.

**This is a reference, not a release.** V2 was never deployed, merged into `main` or published in a store. Archiving it approves no production release, no legal question and no use of analytics. Known faults are listed in §7 and were not corrected for the archive.

| Marker | Commit | Meaning |
|---|---|---|
| Tag `v2-pre-analytics` | `a4abeb3d94927d7564268c18df3232a9880ec0aa` | Everything up to the accepted Phase 6E.1, before analytics |
| Qualified code of Phase 6E.2-R5 | `1f62474403b3caec83301d5b9fe09dcef544815c`, tree `949e840b8b7423c427f65f3a558d3f32e70f89b8` | The last code change that remains. Later commits change documentation only; one fix (`41c1873`) was taken back (`322808e`) |
| Tag `v2-final-reference` | the final documentation commit | The complete V2 |
| `main` | `fc5c3b3aba3b5133faa396701731f66426c08c0b` | V1, the production line. V2 never changed it |

**Where to look:** this page is the summary. Details are in the linked documents. The [handoff](../../HANDOFF.md) is the full log of milestones, audits and results, newest first. The older documents describe the state at their time; where they differ from this page, this page is newer.

## 1. Architecture

```mermaid
flowchart LR
  A[Django Admin and database] --> P[Publisher: validates, freezes, signs]
  P --> C[Signed content release: channel, manifest, 10 packs]
  C --> B[Build: verifies again, packages]
  B --> W[Static website and PWA]
  B --> D[Android app, Capacitor]
  C -. updates .-> W
  A <-. live stations and counters .-> W
  A <-. live stations and counters .-> D
```

Reading and searching never need the server. The client installs a signed library once and then works offline. Only radio streams, ayah audio and radio counters use the network.

| Part | Technology |
|---|---|
| Backend | Python 3.12, Django 5.2, Django REST Framework, PostgreSQL 17 or SQLite |
| Web | SvelteKit 3 with static output, Svelte 5, TypeScript, Vite 8, Node 24.13.0 |
| Local data | IndexedDB for packs and personal data, Cache Storage for fonts, search in a Web Worker, service worker |
| Contracts | JSON Schema in `shared/contracts/`. TypeScript types and validators are generated from it |
| Signatures | Ed25519: `cryptography` in Python, Web Crypto in the browser, `@noble/ed25519` where that is missing |
| Android | Capacitor 8.7.1, Java, Media3 1.5.1, minimum SDK 24, target SDK 36; tested down to WebView 91 |
| CI | GitHub Actions: tests only, no deployment |

## 2. Milestones

| Phase | Result | Status |
|---|---|---|
| Foundation, UI migration, functional parity, readiness | SvelteKit client beside the existing Django, with V1's look and features ([foundation](foundation.md), [parity](functional-parity.md), [readiness](product-readiness.md)) | Complete |
| [1 Foundation](quran-core-phase1.md) | Quran Core models, importer, validation, immutable releases | Accepted for private development |
| [2 Scripts and search](quran-core-phase2.md) | Scripts, font checks, search profiles | Accepted for private development |
| [3 Mutashabihat](quran-core-phase3.md) | Similar phrases on canonical words, editorial workflow | Accepted for private development |
| [4 Mushaf](quran-core-phase4.md) | 604-page layout and the reader | Accepted for private development |
| [5 Offline delivery](quran-core-phase5.md) | Content packs, publisher, installer | Accepted for private development |
| [6A–6B](quran-core-phase6.md) | Everything in one product, unified search, offline reliability | Owner accepted, closed |
| [6C Security](quran-core-phase6c-security.md) | Signatures, protection against replay, immutability in the database | Owner accepted, closed |
| [6D Mobile](quran-core-phase6d-mobile.md) | Android app, accepted on a physical Galaxy S24 Ultra (version code 5) | Owner accepted, closed for Android |
| 6E.0, [6E.0B](quran-core-phase6c-security.md) with R1–R3 | Morphology separated, licences reassessed, packaging hardened | Owner accepted, closed |
| [6E.1](phase6e1-live-radio.md) with R1–R2 | Live radio catalog and counters | Owner accepted, closed |
| [6E.2](phase6e2-unified-analytics.md) with R1–R5 | Optional analytics; correct search page | **Owner accepted for reference** (§6) |
| 6E.3 and later | Staging, recitation system, release candidate, stores, launch | Not started, superseded by future planning |

## 3. What was built

### Quran Core and content pipeline

`backend/quran_core/` stores the Quran as a corpus of 114 surahs, 6,236 ayahs and 83,668 tokens (77,432 words and 6,236 ayah markers). Scripts, layouts and phrases refer to these tokens and never to positions in a string.

- **Sources stay as delivered.** Every import records its source, version and raw records. Corrections are separate, attributed records. Nothing is repaired silently.
- **Releases are immutable.** A release freezes its exact inputs. Django guards this, and on PostgreSQL so do 32 triggers with 30 functions in a schema of their own (`migrations/0007`, `0008`). `check_pg_runtime_security` refuses a server whose guards or roles differ.
- **The publisher** (`services/publisher.py`) writes the same bytes for the same input: a channel, a manifest and ten packs, each named by its hash and signed. The core content is about 8.7 MiB unpacked and 1.3 MiB with Brotli.
- **Public or private.** A resource without cleared rights cannot enter a public release. The public mode is the default.

### Search

`frontend/src/lib/v2/search.ts`, in a worker (`search.worker.ts`), with `backend/quran_core/services/search.py` as its counterpart.

- One search covers the Uthmani text and the Imla'i text. Results are ayahs in Quran order, without duplicates.
- Profile `norm-v1` is the default. `norm-v2` ignores the standalone hamza and is experimental. `legacy_compat` answers exactly like V1.
- Diacritics in the query must match; missing ones match anything. The sukun and the silent-letter sign, which look alike in the source, are kept apart.
- Highlighting uses exact ranges. If a range cannot be proven, there is no highlight rather than a guessed one.
- **Correctness fix of Phase 6E.2-R4** (`frontend/src/lib/v2/search-session.ts` and the search page): heading, total, rows and "more results" belong to one search. Before, two quick searches could mix their results or end in an error page. **Earlier V2 builds, among them the accepted version code 5 and the tag `v2-pre-analytics`, still have that fault.** The fix does not depend on analytics and is worth reusing.

### Mushaf

`frontend/src/lib/mushaf/`: a reader of 604 pages after the 1421H Madani print, 15 lines each, set as real text with the Digital Khatt V2 font, and a flexible mode with adjustable size in KFGQPC Uthmanic Hafs. It has selection by ayah, immersive full-screen reading, right-to-left page turning by swipe, and a data provider that can be replaced (HTTP, memory, offline library).

### Mutashabihat

814 phrases with 3,558 occurrences were imported from QUL and mapped to canonical words. 3,556 are structurally valid; one is a duplicate and one is out of range. **None has scholarly approval**, so a public release contains no Mutashabihat. Approval is a separate permission in the Admin and records who decided and why.

### Offline library and updates

`frontend/src/lib/v2/{installer,runtime,db,integrity,signing}.ts`

- Install: check signature, hash and schema of each pack, resume after interruptions, then activate everything in one step.
- Update: only changed packs are loaded. Open tabs keep the release they started with. The previous release stays for an offline rollback.
- Repair: damaged packs and fonts are found by their hash and loaded again.
- Channels have rising sequence numbers, so an old signed release cannot be passed off as new.
- Personal data (favorites, bookmarks, reading position) is separate from content and survives updates.

### Android

- The app contains the site and the signed library, so the first start works in airplane mode.
- Media3 plays in a service of its own, with lock-screen controls. It holds the whole queue and does not depend on the page.
- The Back button follows one fixed order: dialog, selection, controls, leave the Mushaf, home (`frontend/src/lib/backNavigation.ts`, `MainActivity.java`).
- The builder works offline in unprivileged containers, checks the site before and the APK after packaging, and requires the expected signing certificate. The release variant is disabled.

### Live radio

`GET /radio/api/catalog/` and `POST /radio/api/events/` (`backend/radio/live_api.py`, `frontend/src/lib/v2/radio{Live,Queue,Sync}.ts`). The app shows its bundled stations at once and refreshes them in the background. Views and likes are counted offline and delivered later. Counters are approximate by decision: no identity is stored, and a lost answer may count twice. Off by default (`FATHAKER_RADIO_API`).

### Analytics and consent

`frontend/src/lib/analytics/` and `Analytics.java`, `FathakerAnalytics.java`, `ListeningMeter.java`, `FirebaseSink.java`.

- GA4 only, without a server or identifiers of our own: Google's tag in a hidden frame on the web, Firebase Analytics in the app. Off by default (`FATHAKER_ANALYTICS`).
- Nothing is loaded, stored or sent before the visitor agrees. The latest choice counts, in every tab. On Android the page and the app must both agree.
- Search terms pass a filter on the device that withholds likely personal data. It lowers the risk and guarantees nothing.
- **Never used for real.** No event was sent to Google, and no Google or Firebase resource was created. The privacy policy in the app is a draft.
- It is large for its purpose: about 2,800 lines. Consent between tabs is the hardest part and needed a correction in every round from R2 to R5.

## 4. Tests

| Suite | Command, from `backend/` or `frontend/` | Needs |
|---|---|---|
| Django | `python manage.py test --noinput` | SQLite in memory, or a disposable PostgreSQL 17 |
| Unit and contract tests | `npm run check`, `npm test` | – |
| First installation | `npm run test:first-install` | Chromium |
| Radio queue; against real Django | `npm run test:radio`, `npm run test:radio-e2e` | Chromium; also Python |
| Analytics; search page | `npm run test:analytics-e2e`, `npm run test:search-e2e` | Chromium |
| V1 PWA | `npm run test:pwa`, also with `WEB_LOCKS=1` | Chromium |
| Whole product, 6B reliability, 6C security, refusal of unsigned content | `tests/v2-product-integration.mjs`, `v2-phase6b-reliability.mjs`, `v2-phase6c-security.mjs`, `v2-public-failclosed.mjs` | Private content |
| Android | `tests/v2-phase6d-android.mjs` | Emulator and private content |

**Oracles** compare with an independent answer instead of with earlier output of the same code:

- V1's search: 340 recorded queries, 296 of them by text (`backend/tools/search_oracle.py`, `verify_quran_search_parity`).
- All 604 pages against the source layout (`verify_mushaf_page_search`).
- Consent: over a million sequences of clicks and faults, judged by the order of the clicks alone (`tests/v2-consent-order.mjs`).
- Search page: every row against the ayah expected from the content (`tests/support/search-corpus.mjs`).

CI runs what needs no private content. Recorded real-content results are in the handoff.

## 5. Build and run

Backend, from `backend/` in a virtual environment with Python 3.12:

```bash
python -m pip install -r requirements.txt
export DEBUG=1 SECRETKEY=local-only DEBLOYED=0 DATABASE_URL=''
SQLITE_PATH=:memory: python manage.py test --noinput
SQLITE_PATH=<disposable file> python manage.py migrate
SQLITE_PATH=<disposable file> python manage.py runserver
```

PostgreSQL tests need a server made for that run and declared in `FATHAKER_DISPOSABLE_PG_TARGET` ([rules](quran-core-phase6c-security.md), §11.3).

Frontend, from `frontend/` with Node 24.13.0:

```bash
npm ci && npm run check && npm test
npm run build && npm run preview     # V1-compatible site with neutral sample content
```

The V2 product needs a signed content release, which is not in Git. It is created with `publish_quran_content_release` from the licensed sources and a development key:

```bash
node scripts/build-v2-product.mjs <output> <content> [media] private_development
node scripts/serve-v2-product.mjs <output> <content> 4200 [http://127.0.0.1:8000]
```

Android: `android-toolchain/build-debug.sh <site> <builder>`. The script lists the tools it needs; [Android acceptance](android-acceptance.md) describes the process.

**Not in this repository, and needed for a complete rebuild:** the source datasets, fonts under restricted terms, content releases, station images, signing keys, the debug keystore, databases, APKs and the evidence of each audit. The owner keeps them privately.

## 6. How far Phase 6E.2-R5 was checked

| | |
|---|---|
| **Checked by the developer** | On `1f62474` in clean clones: 13 of 13 checks passed, among them 282 unit tests, 54 browser tests with a stand-in tag and the same 54 with Google's real tag, and an Android 12 emulator with the real Firebase SDK. A first run on an earlier commit had passed 12 of 13 and led to a further correction |
| **Checked independently** | Nothing of R5. The audits of R1 to R4 each found faults and blocked acceptance. R5 corrects the one finding of the last audit, and its independent check was called off when V2 was archived |
| **Accepted by the owner** | As a reference, with the limits in §7. This does not replace the independent check |
| **Never done** | Anything that reaches Google, analytics on a physical device, Safari, Firefox, iOS |

The owner tried the Android app before archiving V2. No itemized device results were recorded.

## 7. Known limitations and open points

**Analytics** (more in the [contract](phase6e2-unified-analytics.md), §20):

1. After a second attempt to agree fails because storage fails, the page can go on saying that statistics stayed off although the first consent counts again.
2. In rare cases with several tabs or failing storage, a later consent is lost. Nothing is sent, and the visitor has to agree again.
3. The warning that a refusal may not last can stay although it is no longer needed.
4. If storage, cookies and messages between tabs all fail, a refusal holds only in its own tab until that is closed. The tab says so.
5. A build with analytics off still contains most of the inactive code and the draft privacy policy, which describes Google Analytics. A comment in `frontend/scripts/analytics-config.mjs` that says otherwise is wrong.
6. On Android most page views are named `route_view`, so GA4's own "Views" shows too few.

A correction of the first two exists privately. It was not fully tested and is **not** part of V2.

**Radio:** anyone can raise the counters with a program; rate limits only slow that down. `TRUSTED_PROXY_COUNT` has to be measured on the real hosting. New stations need a Hosting rewrite to `/station-shell.html`. More in the [contract](phase6e1-live-radio.md), §8.

**Content and packaging:** licence placeholders are allowed during development, `local-media/` is not signed, and rules for attribution links, extra packs and direct manifests are open ([list](quran-core-phase6c-security.md), §11.4).

**Search:** highlighting uses live ranges, which slow down quick series of searches. `StaticRange` made them about three times as fast in a measurement; that was not built in.

**Tests:** one browser test depends on timing. "A debug build collects in memory and contacts nobody" (`frontend/tests/v2-analytics-e2e.mjs`) expects the search to be the last recorded event. On a slow computer `library_status` can come after it, and the test fails although the search was recorded. This happened in the first Frontend CI run of the archived code (`ec53872`: 53 of 54 passed), which then skipped the search page and PWA steps. The test was not changed.

**Never tested:** iOS, TalkBack and VoiceOver, Safari and Firefox, real ayah audio from outside, and the app against a live `https` API.

## 8. Licences and what a production release would need

Rights are recorded per resource in the [licence reassessment](phase6e0-licence-reassessment.md). In short:

| Resource | Finding | Open |
|---|---|---|
| Digital Khatt V2 font | OFL 1.1 | Include the licence and copyright text |
| KFGQPC Uthmanic Hafs font and text | KFGQPC terms, no modification | Include the terms; legal review of search indexes derived from the text |
| QUL layout, metadata, surah and juz fonts | CC BY 4.0 | Notices; the sajda data lacks its attribution |
| Imla'i text from V1 | Probably Tanzil, not proven | Prove the origin and the terms |
| Mutashabihat | CC BY 4.0 on QUL, CC0 upstream | Scholarly review: 0 of 814 approved |
| Station names, logos, streams, ayah audio | Belong to their providers | Permission |

The licence of a dataset is not the licence of this code, and this archive grants no rights to third-party material.

Also open before any public release: production signing keys (`PRODUCTION_TRUST_ROOTS` is empty, so production builds refuse all content), an update channel over `https`, provisioning and checking the production database, store signing, a reviewed privacy policy and store declarations, staging, and the untested platforms of §7.

## 9. Kept separately

The experimental work on Quran morphology and advanced search (QME, QQL) is **not part of V2**. It was not accepted, and its second audit is pending. It is kept in the owner's local branch `experimental/quran-morphology` (`3d15f5ffd86ebf7d11f632ce36a0a35dbcdb975c`) and in a private bundle. It is not on the remote, and nothing in V2 depends on it.

## 10. For the next architecture

### Worth reusing

| Asset | Where | Use |
|---|---|---|
| Content contracts and signing format | `shared/contracts/v2/`, [security document](quran-core-phase6c-security.md) §2–4 | Shared by backend, web and mobile. Independent of framework |
| Quran Core models, importers, validators, publisher | `backend/quran_core/` | Core of a new backend. Can also stay a separate publishing tool |
| Search engine and its recorded queries | `frontend/src/lib/v2/search.ts`, `backend/tools/search_oracle.py` | Plain TypeScript without Svelte. The recorded queries can check a rewrite in any language |
| Search session | `frontend/src/lib/v2/search-session.ts` | The rule "one state per search" applies in any client |
| Mushaf engine and layout data | `frontend/src/lib/mushaf/engine.ts`, `types.ts`, `provider.ts`, `mushaf.css` | Web reader. A native app can use the layout pack directly |
| Installer, integrity, rollback | `frontend/src/lib/v2/` | Web client; its order of steps also suits a native app |
| Media3 service | `PlaybackService.java`, `FathakerAudio.java`, `PlaybackArtwork.java` | Native Android playback |
| Radio API and counters | `backend/radio/live_api.py`, `radioQueue.ts`, `radioSync.ts` | Small, tested, stores nothing about persons |
| PostgreSQL guards and preflight | `migrations/0007`, `0008`, `services/pg_preflight.py` | Wherever published data must not change |
| Safe build output and test database rules | `frontend/scripts/output-dir.mjs`, `backend/quran_core/safety.py` | Prevents deleting or testing on the wrong target |

### Lessons

1. **Give words identities.** Highlighting, layout, phrases and audio became simple once all of them referred to the same tokens. V1 had missing links and shifted highlights.
2. **Keep content apart from the app.** Signed, immutable packs made offline use, updates and rollback one mechanism.
3. **Define contracts first and generate from them.** With separate repositories this matters more. Version the contracts and test producer and consumer together.
4. **Verify once and use exactly what was verified.** Reading a file again after the check opens a gap. This was found in both the client and the packaging.
5. **Audio belongs to the platform.** Playback became reliable only when the native service held the whole queue. Never prepare thousands of tracks on the main thread.
6. **Test with an independent answer.** Independent oracles and audits found faults that hundreds of passing tests had missed. Random courses hid the last consent fault because their rules excluded exactly that case.
7. **Decide what precision is worth.** Exactly-once radio counting was built, then replaced by approximate numbers that need far less code and no identity.
8. **Start analytics small.** A few events and one simple switch would have answered most questions. Search text, listening time and consent across tabs cost most of the effort.
9. **Clear rights and scholarly review early.** They block a release more surely than code does.
10. **Run CI on every push from the start.** Every frontend run of `v2` from the evening of 15 December to 23 December 2026 failed, at first because of a path that existed on one computer only, and the later steps did not run.
11. **Plan staging before more features.** Hosting rules, proxy headers and a physical device with a real API remain untested, because they came last.
