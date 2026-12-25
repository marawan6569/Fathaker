# Fathaker V2 — Phase 6E Master Release Roadmap (Post-Separation Reset)

**Status:** **FATHAKER V2 — ARCHIVED ENGINEERING REFERENCE** (owner decision of 2026-12-25) · **PHASE 6E.0 — OWNER ACCEPTED — CLOSED · PHASE 6E.0B — OWNER ACCEPTED — CLOSED · PHASE 6E.1 — OWNER ACCEPTED — CLOSED · PHASE 6E.2-R5 — OWNER ACCEPTED FOR REFERENCE · PHASE 6E.3 AND LATER — NOT STARTED — SUPERSEDED BY FUTURE PLANNING**

> **This roadmap has ended.** The unified Fathaker product is planned anew. The scopes below stay as a record of what was intended; none of 6E.3 to 6F will be carried out for V2. Summary, limitations and reusable parts: [V2 final reference](V2_FINAL_REFERENCE.md).

**Active Release Baseline:** `v2` above pushed Phase 6E.0 closure commit `3dec490c394d42c0783bf2462061057c86fc1c92` (`origin/v2` @ `3dec490c394d42c0783bf2462061057c86fc1c92`; the accepted Phase 6E.0B commits follow it, up to the closure commit that contains this line; production `main` & `origin/main` untouched @ `fc5c3b3aba3b5133faa396701731f66426c08c0b`).
**Archived Experiment (Separated):** `experimental/quran-morphology` @ `3d15f5ffd86ebf7d11f632ce36a0a35dbcdb975c` (offline bundle SHA-256 `3d813b577d1a7f88928347c66f087fcd8d55d70264abfb84234635fd3900449a`).
**Companion Specifications:** [Primary-Source Licence Reassessment & Attribution Strategy](phase6e0-licence-reassessment.md) · [Phase 6 Ledger](quran-core-phase6.md) · [Phase 6C Security Architecture](quran-core-phase6c-security.md) · [Phase 6D Mobile Qualification](quran-core-phase6d-mobile.md)

---

## 1. Strategic Separation Decision (`2026-12-22`)

To prioritize completing and publicly releasing Fathaker V2:

- **Officially removed from the active Fathaker V2 release roadmap:** Advanced Quran Search (**QQL**), Quran Morphology Engine (**QME**), linguistic search (`root:`/`lemma:`/`stem:`), and morphological reconciliation.
- **Completely preserved and intact in Fathaker V2:** Ordinary Quran search (unified Uthmani + Imla'i default `norm-v1`, partial diacritics, shaping-safe `CSS.highlights` + WebView 91 `<mark>` fallback, `legacy_compat`, `uthmani_no_tashkeel`, opt-in `norm-v2`, offline Web Worker search), 604-page 1421H Printed & Flexible Mushaf, Digital Khatt V2 & UthmanicHafs V22, Mutashabihat architecture, 163 Radio stations & Media3 background audio, favorites/bookmarks/settings, and signed offline-first content architecture.
- **Permanently archived outside `v2`:** Branch `experimental/quran-morphology` (containing `planning/phase6e0-master-plan`, `v2@2b00341`, `fix/phase6e1a-audit-remediation@4a9c1b9`, `EXPERIMENTAL_MORPHOLOGY_HANDOFF.md`, and `FUTURE_QQL_QME_SPECIFICATION.md`), backed up to a verified standalone offline Git bundle outside Git.
- **Zero dependency rule:** Neither QQL, QME, advanced search, nor morphology is a dependency or blocker for any phase from `6E.0B` through `6F`.

---

## 2. Standalone Portability Assessment of Reusable General-Purpose Corrections

Evaluated directly against the restored accepted Phase 6D baseline (`d2693bffe84c16fc50d23584d256aaa5681cce70`) — zero application code has been modified on `v2` during Phase 6E.0.

| Candidate | Exists on Phase 6D (`d2693bf`)? | Caused by Morphology? | Affects Release / Security Boundary? | Independently Reusable? | Exact Required Changes & Dependencies | Regression Risk | Targeted Verification | Disposition |
|---|---|---|---|---|---|---|---|---|
| **`H6` — Production Content Packaging & Optional-Pack Eligibility Verification** | **YES** (`build-v2-product.mjs:159-214`, `build-debug.sh`, `integrity.ts:296-308`) | **No** (pre-existing gap) | **Yes — HIGH** (production web/APK bundle boundary) | **YES (100% morphology-free)** | Clean morphology-free `frontend/scripts/verify-v2-bundle.mjs` (Ed25519 channel+manifest auth, SHA-256 & byte verification, AJV schema validation of all required & optional packs against mode trust roots); atomic `stageDir` swap in `build-v2-product.mjs`; 5-line check hook in `build-debug.sh`; 7-line optional-pack `distributionEligible === true` check in `integrity.ts` (keep `PRODUCTION_TRUST_ROOTS = []` fail-closed). | **Low** | Sentinel packaging test (expect fail + `0` emitted files), empty `PRODUCTION_TRUST_ROOTS` fail-closed test, synthetic signed prod root rejecting ineligible optional pack, Android `build-debug.sh` static check, full `v2-public-failclosed` + `6C` suites. | **Schedule in Phase 6E.0B** (recommended immediate next checkpoint) |
| **`M6` — Exact PostgreSQL Security Preflight Inventory Validation** | **YES** (`backend/quran_core/services/pg_preflight.py` checks aggregate counts `32`/`21`/`9` instead of exact object map) | **No** (pre-existing gap) | **Yes — MEDIUM** (staging & live Neon PG18 cutover boundary) | **YES (100% morphology-free)** | Exact `EXPECTED_GUARD_TRIGGERS` (**32** Phase 6C entries: `(table, trigger_name) -> (function_name, timing, events, row_level, enabled)`) and `EXPECTED_GUARD_FUNCTIONS` (**30** Phase 6C entries: `21` trigger + `9` helper: signature, return type, `SECURITY DEFINER`, `search_path`, owner, `REVOKE ALL FROM PUBLIC`) in `pg_preflight.py` + `deployment/PROVISIONING.md`. | **Very Low** | Owner-DDL trigger-substitution negative test on isolated PG17 (must fail naming missing & unexpected triggers), disabled-trigger test, clean PG17 preflight pass (`32/32`, `30/30`). | **Schedule in Phase 6E.0B** |
| **`L2` — Explicit Isolated PG Test Connection Resolution & Server Identity Check** | **YES** (`backend/quran_core/test_phase6c_security.py:1690` falls back to `127.0.0.1:5432` when `HOST`/`PORT` empty; `safety.py:122` rejects Unix socket dirs) | **No** (pre-existing gap) | **Yes — LOW/MEDIUM** (developer/CI database safety boundary) | **YES (100% morphology-free)** | Add `resolve_effective_pg_connection_params()` + `_is_local_pg_socket_dir()` in `safety.py` (without weakening remote-host rejection); update `test_phase6c_security.py` secondary connections (`app_conn`, `hijack_conn`) to use resolved kwargs and assert live `(current_database(), pg_postmaster_start_time())`. | **Very Low** | Socket-via-`OPTIONS` isolated PG17 test, remote host rejection tests (`neon.tech`, public IP), single-invocation `145/145` PG17 suite. | **Schedule in Phase 6E.0B** |
| **`sajda` & `legacyCompat` Attribution Completeness** *(found in Phase 6E.0 licence audit)* | **YES** (`quran-core` omits `qul-quran-metadata-sajda`; `source-attribution` omits Tanzil `verses_verse`) | **No** | **Yes** (attribution compliance before public release) | **YES** | Add `qul-quran-metadata-sajda` to `quran-core` `attributionRefs` & `SourceResource`; verify `verses_verse` against official `tanzil.net` export and add attribution record. | **Low** | Contract validation + `/المصادر/` offline rendering check. | **Schedule in Phase 6E.6** *(or earlier if authorized)* |
| **`M4` Bounded PG Concurrency Retry** | **No deadlock on `d2693bf`** (the `40P01` upward lock was introduced in experimental `0010`) | Yes (for deadlock) | Low (optional defense-in-depth) | Optional | Small bounded retry helper in `releases.py` (`40P01`/`40001`). | Low | Concurrent PG publish test. | **Defer / Optional** |
| **`H1`, `H2`, `H3`, `H4`, `H5`, `H7`, `M1`, `M2`, `M3`, `M5`** | **No** (all specific to morphology models/migrations `0009`–`0012` & `quran-morphology` pack) | **Yes (100%)** | N/A on `d2693bf` | **No** | Preserved solely on `experimental/quran-morphology`. | N/A | N/A | **DO NOT PORT** |

*Outcome:* `H6`, `M6` and `L2` were implemented in Phase 6E.0B (independent audit: `H6` BLOCKED, `M6` PASS, `L2` BLOCKED) and remediated in Phase 6E.0B-R1. The second audit passed that work except for `H6.3` and `L2.2`, which Phase 6E.0B-R2 corrects. The third audit passed both and blocked one filesystem issue, which Phase 6E.0B-R3 corrects. The final review passed (`PASS — READY FOR OWNER ACCEPTANCE`), and the owner accepted Phase 6E.0B with R1, R2 and R3 on 2026-12-23.

---

## 3. Official Fathaker V2 Release Roadmap (`Phase 6E.0` – `Phase 6F`)

| Phase | Title | Status | Core Scope & Exit Criteria |
|---|---|---|---|
| **6E.0** | **Project Separation & Release Planning** | **OWNER ACCEPTED — CLOSED** | Archive `experimental/quran-morphology` + offline bundle; restore local `v2` to `d2693bf`; audit `H6`/`M6`/`L2` portability; primary-source QUL licence reassessment (`2026-12-22`); qualify restored baseline; update roadmap, report & portable archive. QQL & QME formally separated as future independent projects. |
| **6E.0B** | **Focused Release Integrity Hardening** | **OWNER ACCEPTED — CLOSED** together with R1 to R3 *(first independent audit: `H6` BLOCKED, `M6` PASS, `L2` BLOCKED)* | Clean, morphology-free implementation of **`H6`** (authenticated build-time packaging, `verify-v2-bundle.mjs`, optional-pack eligibility, source-attribution closure, atomic staging, Android `build-debug.sh` gate), **`M6`** (exact 32-trigger / 30-function Phase 6D `0008` PG preflight inventory), and **`L2`** (effective PG `HOST`/`PORT`/`OPTIONS` resolution + advisory-lock cluster-identity proof). Zero new deps, zero new migrations, zero ordinary search changes. |
| **6E.0B-R1** | **Independent Audit Remediation & Release Integrity Qualification** | **OWNER ACCEPTED — CLOSED** *(second independent audit: `H6.3` and `L2.2` BLOCKED, all other findings PASS)* | Corrects the audited `H6` and `L2` defects and adds the two `M6` follow-ups. |
| **6E.0B-R2** | **Final Focused Remediation** | **OWNER ACCEPTED — CLOSED** *(independent audit: `H6.3` and `L2.2` PASS, deletion of replaced web outputs BLOCKED)* | Canonical word ranges for approved Mutashabihat (`H6.3`), one validated PostgreSQL endpoint for every Django connection (`L2.2`), and safe replacement of web build outputs. Exit criteria: focused independent verification of the exact qualified commit, then owner acceptance. Guarantees and limits are in the [security document, §11](quran-core-phase6c-security.md). |
| **6E.0B-R3** | **Focused Filesystem Remediation** | **OWNER ACCEPTED — CLOSED** *(final independent review of `feec984`: PASS, no material blocker)* | The web builder keeps a replaced output and reports where it is, instead of deleting it. Exit criteria: focused independent verification of `feec984`, then owner acceptance. |
| **6E.1** | **Live Radio Services** | **OWNER ACCEPTED — CLOSED** *(with R1 and R2; final independent review of `8e20f30`: PASS, no material blocker)* | `GET /radio/api/catalog/` and `POST /radio/api/events/`, pending views and likes that survive being offline, approximate cumulative counters on the station itself (owner's decision in R1), and stations that change without a new build. All production counters and V1 URLs are kept. [Contract and limits](phase6e1-live-radio.md). |
| **6E.2** | **Unified Analytics** | **OWNER ACCEPTED FOR REFERENCE** *(R5; checked by the developer, not independently)* | Optional statistics, off by default and only after consent: GA4 for the website, native Firebase Analytics for Android, one source per platform. Live property `G-6NHQ4PT7XH` only in production builds of the public website. No pages, reading position or saved places. No Google resource created and no event sent; Realtime and DebugView belong to 6E.3. [Contract, limits and staging checklist](phase6e2-unified-analytics.md). R1 adds Surahs and opened Ayahs. R2 corrects the eight findings of the independent audit and reports search terms through a privacy filter on the device, with a [GA4 blueprint](phase6e2-ga4-blueprint.md) and a [Ramadan guide](phase6e2-ramadan-reporting.md). R3 corrects the five findings of the second audit: the order of consent, withdrawal, the start of Firebase, the search filter and restored searches. R4 corrects the three findings of the third: a refusal in a tab that cannot read everything, names, addresses and codes in other spellings, and a search page that mixed the results of two searches. R5 corrects the only finding of the fourth: a repeated refusal in tabs that cannot read the storage, after the clock was set back. |
| **6E.3** | **Isolated Staging & End-to-End Qualification** *(MUST precede 6E.4)* | **NOT STARTED — SUPERSEDED** | Isolated GCP/Firebase project, Cloud Run backend, Firebase Hosting frontend, separate PostgreSQL with synthetic data, zero prod credentials/DB, separate GA4 property, Android `com.fathaker.app.staging`, access restrictions + `noindex`, cost controls, cleanup runbook, Web + physical Samsung Galaxy S24 Ultra E2E acceptance (incl. offline radio sync & analytics realtime). |
| **6E.4** | **Dedicated Fathaker Recitation System** | **NOT STARTED — SUPERSEDED** *(after 6E.3 accepted)* | Independent recitation-source management, verified audio rights, reciter/riwayah metadata, surah/ayah/range playback, memorization & repetition, Media3 background/lock-screen controls, verse highlighting & auto page-follow, offline downloads & storage management, resume playback, CDN delivery, SHA-256 integrity, availability monitoring, cost modeling. |
| **6E.5** | **Integrated Release Qualification** | **NOT STARTED — SUPERSEDED** | Security, performance, reliability, accessibility (incl. live TalkBack), offline behavior, browser matrix, Android device matrix, public content eligibility, upgrade/rollback, end-to-end acceptance. |
| **6E.6** | **Release Candidate** | **NOT STARTED — SUPERSEDED** | Production config, offline Ed25519 production trust-root ceremony (after approval), Android release signing / Play App Signing strategy, full licence & attribution compliance (`OFL-1.1`, KFGQPC EULA, CC BY 4.0, Tanzil, `sajda`), privacy policy, Google Play Data Safety, GitHub Release eligibility rules, deployment/rollback runbooks. |
| **6E.7** | **Google Play Testing** | **NOT STARTED — SUPERSEDED** | Internal testing -> Closed testing (where applicable), Play Console targetSdk 36 & policy verification, physical-device qualification, crash/ANR monitoring, owner acceptance. |
| **6E.8** | **Production Launch** | **NOT STARTED — SUPERSEDED** | Controlled deployment, production Neon PG18 provisioning & exact preflight (`M6`), production content signing, Web launch, Android launch, monitoring, rollback readiness, temporary staging cleanup after explicit acceptance. |
| **6F** | **Post-Launch** | **NOT STARTED — SUPERSEDED** | Usage monitoring, performance tuning, user feedback, bug fixes, future optional integration of standalone open-source projects (only once mature, independently verified & licence-cleared). |

---

## 4. Detailed Design Specifications for Upcoming Phases (`6E.1` – `6E.3`)

### 4.1 Phase 6E.1 — Live Radio Services

Implemented. [The contract](phase6e1-live-radio.md) replaces the design that stood here. It differs from that design in these points:

| Planned | Built | Why |
|---|---|---|
| `GET /radio/api/stats/` | `GET /radio/api/catalog/` | One request refreshes stations and counters. |
| A view is a visit or a playback start, with a 30-second pause per station | Every opening of a station page is one view | Owner's definition: five openings are five views. |
| At most 250 waiting events, each with an ID and a time | One record of numbers per device | Owner's decision in R1: counters are approximate, so events need no identity. |
| Receipts kept for 90 days, one like per installation in the database | Neither | The same. No table grows with views or likes. |
| 32 KiB per batch | 4 KiB | 50 entries need less than 2 KiB. |
| `capacitor://localhost` allowed | Only `https://localhost` | That is the origin of the Android app. There is no iOS app yet. |

**For 6E.3 (staging):** measure `TRUSTED_PROXY_COUNT`, add the Hosting rewrite for new stations, and test the Android app against an `https` API.

### 4.2 Phase 6E.2 — Unified Analytics

Implemented locally, with the findings of three independent audits corrected in R2, R3 and R4, pending verification. [The contract](phase6e2-unified-analytics.md) replaces the design that stood here. It differs from that design in these points:

| Planned | Built | Why |
|---|---|---|
| `gtag.js` in the website | `gtag.js` in a hidden page of its own | Tested on the app's page, the real tag sent search text and verse addresses, whatever it was told. |
| Offline queueing | None on the website; the SDK's own on Android | Google documents none for the tag, and an own queue would be a second record of what someone did. |
| No search text | Search terms after a privacy filter, with GA4's own `search` event | Owner decision in R2. The filter lowers the risk of personal data and is no guarantee. |
| Own analytics later | GA4 only, no own server, dashboard or warehouse | Owner decision in R1. |
| Analytics with a privacy notice | Nothing before the visitor agrees | Use of a Quran app can reveal religious belief. |

### 4.3 Phase 6E.3 — Isolated Staging & End-to-End Qualification

- **Must precede Phase 6E.4 (Recitation System).**
- Completely isolated GCP/Firebase project, separate Cloud Run backend service, separate Firebase Hosting site, separate PostgreSQL instance/branch populated strictly with synthetic/cleared fixture data, zero production credentials or production DB connections, separate GA4 property, and independent Android staging application ID **`com.fathaker.app.staging`**.
- Enforce real access restrictions (not merely unlisted URLs) plus `X-Robots-Tag: noindex, nofollow`, budget alerts / scale-to-zero cost controls, reversible provisioning, and documented cleanup runbook.
- Full Web + physical Samsung Galaxy S24 Ultra end-to-end qualification (offline radio sync, retry/idempotency, Analytics DebugView/Realtime) prior to owner acceptance.

---

## 5. Preserved Independent Release Gates & Early Licence Follow-Up Schedule (`Phase 6E.0B` Status)

### Early Licence Follow-Up Items (Scheduled Before Phase 6E.3 Staging Qualification Where Feasible)

> Documentation and scheduling only during Phase 6E.0B — zero licences silently assigned, zero eligibility flags edited, and zero Quran text, normalization, source archive, or published content changes made.

1. **`quran-search.legacyCompat` (`verses_verse`) Original Source & Redistribution Evidence:** Establish byte-level provenance and exact redistribution terms (e.g., comparison against official `tanzil.net` export) before Phase 6E.3 staging qualification where feasible, and before Phase 6E.6 release candidate.
2. **`qul-quran-metadata-sajda` Attribution Coverage:** Complete missing `sajda` attribution reference coverage inside the `source-attribution` contract (and `quran-core` `attributionRefs`) before Phase 6E.3 staging qualification where feasible.
3. **KFGQPC Derived-Search-Index Licensing Review (Retained):** Complete legal/licensing review covering derived search indexes built from `qpc-hafs-wbw` / KFGQPC text alongside verbatim `OFL-1.1` (`DigitalKhattV2`) and KFGQPC EULA notice bundling.

### Owner Decisions of 2026-12-23 (recorded in Phase 6E.0B-R2, not implemented there)

| | Decision | Due |
|---|---|---|
| **A. Licence placeholders** | Honest placeholders for missing licence metadata stay supported during development and do not block Phase 6E.0B. They do not authorize redistribution. | Rights clearance and complete attribution evidence are separate gates before a production release. |
| **B. Attribution URLs** | Publisher and packager get one shared policy for attribution references. | Before public-mode content is staged (6E.3) |
| **C. Additional content packs** | Production gets a versioned inventory of supported packs that can still be extended. | Before staging (6E.3) |
| **D. Direct manifests** | For controlled development fixtures and fixed private snapshots only. Signed channels are preferred for normal production installation and updates, and their freshness guarantees must not be weakened. | Production enforcement and downgrade policy are documented before staging clients that update (6E.3) |

### All Independent Release Gates

1. **QUL Resource Licences & Attribution Compliance (`#1239`):** Improved via primary-source reassessment (`2026-12-22`), **still conditional/open** — early follow-ups above (`quran-search.legacyCompat`, `qul-quran-metadata-sajda`, KFGQPC derived-search-index review) plus verbatim `OFL-1.1` & KFGQPC EULA files required before Phase 6E.6.
2. **Mutashabihat Scholarly Approval (`#1238`):** **OPEN** (`0 / 814` phrases approved; `#1238` open with `0` comments).
3. **Production Ed25519 Trust Roots (`PRODUCTION_TRUST_ROOTS = []`):** **OPEN** (fail-closed; no production keys generated; enforced at runtime AND build time via `H6`).
4. **Production HTTPS Signed OTA Content-Update Channel:** **OPEN**.
5. **Live Neon PG18 Provisioning, Secret Rotation & Exact Preflight (`M6`):** **OPEN** (exact 32-trigger / 30-function preflight ready locally; live Neon untouched).
6. **Production / Store Signing (Play App Signing / Release Variant Enabled):** **OPEN**.
7. **Physical iOS / Xcode Qualification:** **UNRUN** (Linux host; no macOS/Xcode).
8. **Live TalkBack / VoiceOver Accessibility Qualification:** **UNRUN**.
9. **Dedicated Fathaker Recitation System / Real External Ayah Audio Verification:** **DEFERRED** to Phase 6E.4 (after Phase 6E.3 staging acceptance).
