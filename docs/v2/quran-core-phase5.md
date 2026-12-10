# Fathaker V2 — Quran Core Phase 5: Immutable Offline Content Delivery

**Status:** **COMPLETE — AWAITING OWNER REVIEW & ACCEPTANCE** (local commits on `v2` above `d369ffaef6235c139a893e238aedd966e965998a`; **NOT pushed to GitHub**, **NOT merged into `main`**, **NOT publicly deployed**, Phase 6 has NOT started).

---

## 1. Mission, Scope & Isolation Verification

Phase 5 implements immutable **`schema: 2`** content publishing, compact non-duplicated offline Quran packs, Web Crypto SHA-256 integrity verification, lossless `DigitalKhattV2.otf → WOFF2` font optimization, resilient versioned IndexedDB + Cache Storage persistence, automatic 17-state installation with cross-tab coordination, atomic updates with unchanged-pack reuse and safe rollback, the real offline `MushafDataProvider` (`kind: "offline-indexeddb"`), the schema-v2 offline search Web Worker, and an isolated private offline integration preview at `http://127.0.0.1:4197/`.

- **Zero new Django migrations:** All **34 `quran_core` models** from Phases 1–4 already support full immutable release pinning, coexisting `(code, version)` `AssetPack` and `RenderProfile` versions, and frozen Mutashabihat snapshots. All 34 prior migration files remain byte-identical (`makemigrations --check --dry-run` → `No changes detected`).
- **Existing production schema-v1 app untouched:** All 5 prerendered public routes under `frontend/src/routes/`, legacy `export_library.py` output (`SHA-256 441214733ec69d0d0ba23abca9d62f28d212ac79dc74bccbcc81eb45b3f99731`), and both existing PWA suites (`npm run test:pwa` + `WEB_LOCKS=1 npm run test:pwa`) pass unchanged.
- **Protected checksums verified unchanged:**
  - Original `db.sqlite3`: `2e2eb2d1392b9d3ac7b7b3cf889c0c22afd02865d06f6255fcf5b42f0a962523`
  - Original `qul-bundle.zip`: `1693551e0d338a783e0f8b1f01e8fd3b9c11b900e23f224b97ebec685980a9e3`
  - Final Phase 4 Review Archive (`Fathaker-V2-Quran-Core-Phase4-Review.zip`): `e5eef7e2966cfd7a49fd90cb425af4a4b8c61ef0e23ca1c64630c9331a3f317f`
  - Production `main`: `fc5c3b3aba3b5133faa396701731f66426c08c0b`
  - Remote `origin/v2`: `d369ffaef6235c139a893e238aedd966e965998a` (unpushed)

---

## 2. Audit of Existing Schema-V1 Offline Architecture & Reuse Plan

| Existing V1 Component | Reuse / Extension Disposition in Phase 5 |
|---|---|
| `shared/contracts/v1/*.schema.json` + `frontend/scripts/prepare.mjs` | **Extended cleanly:** v1 contracts & generated validators preserved verbatim; `shared/contracts/v2/` (10 Draft 2020-12 JSON schemas) added alongside, generating `contracts.v2.generated.ts`, `validate.v2.generated.js`, and `validate.v2.generated.d.ts`. |
| `backend/tools/export_library.py` | **Preserved unchanged** for schema-v1 compatibility; new immutable `backend/quran_core/services/publisher.py` + `publish_quran_content_release` management command handles schema-v2 publishing from frozen `ContentRelease` pins. |
| `frontend/src/lib/db.ts` (`fathaker-library-v1`: `content` + `personal`) | **Extended in `src/lib/v2/db.ts`** (`fathaker-library-v2`: `packs`, `releases`, `indexes`, `meta`, `personal`) preserving strict durability transactions, optimistic concurrency, and isolated user-owned `personal` store while adding content-addressed pack reuse, rollback pointers, and tab-lease-aware GC. |
| `frontend/src/lib/install.ts` + `offline.ts` | **Extended in `src/lib/v2/integrity.ts` & `installer.ts`:** replaces single monolithic JSON fetch with multi-pack content-addressed DAG installer, 17-state lifecycle, bounded retries, pack-level resume, actual-byte progress, atomic updates, and verified rollback, while retaining Web Locks + `BroadcastChannel` + IDB fallback. |
| `frontend/scripts/sw.js` | **Extended in `scripts/sw-v2.js`:** retains SHA-256 verified shell staging, `credentials: "omit"`, `redirect: "error"`, paused-policy check, and no unconditional `skipWaiting`, while adding verified immutable font serving from `fathaker-v2-assets` Cache Storage and offline navigation fallback for Arabic/Unicode routes (`/مصحف`, `/بحث`, `/إذاعات`, `/المصادر`, `/المكتبة`). |
| `frontend/src/lib/search.ts` + `search.worker.ts` | **Extended in `src/lib/v2/search.ts` & `search.worker.ts`:** pins one immutable `releaseId`, implements `norm-v1` (recommended default), opt-in `norm-v2`, `legacy_compat`, canonical 1421H page filters, structural divisions, and Mutashabihat phrase search. |
| `frontend/src/lib/mushaf/` (`MushafDataProvider` & Svelte 5 components) | **Reused directly without duplication:** `createOfflineMushafDataProvider` (`kind: "offline-indexeddb"`) plugs straight into the approved `MushafReader.svelte`. |
| Capacitor Android native storage/transport (`nativeAudio.ts`, `platform.ts`) | **Preserved untouched** for Phase 6 product integration; audio media downloads remain opt-in and separate from core library installation. |

---

## 3. Schema-V2 Content Pack Architecture & Exact Measurements

Ten independently content-addressed immutable packs (`13` artifacts total: `9` IndexedDB JSON packs + `4` Cache Storage WOFF2 fonts) eliminate per-page text duplication, per-mode script duplication, redundant token metadata, and duplicated Mutashabihat snippets. Canonical token identities (`83,668` tokens = `77,432` words + `6,236` end markers) reconstruct deterministically from `quran-core`'s `6,236` ayah spans with `0` mismatches (exhaustively verified before every publish).

```mermaid
flowchart TD
    M["releases/releaseId/manifest.json (schema: 2)"]
    M --> QC["quran-core (331 KB raw / 42 KB br)"]
    M --> FA["font-assets (4 WOFF2 = 409 KB)"]
    M --> RC["radio-catalog (48 KB raw / 5.3 KB br)"]
    M --> SA["source-attribution (14.7 KB raw / 2.2 KB br)"]
    QC --> SH["quran-script-qpc-hafs (1.53 MB raw / 193 KB br)"]
    QC --> SD["quran-script-digital-khatt-v2 (1.58 MB raw / 194 KB br)"]
    QC --> ML["mushaf-layout-1421h (198 KB raw / 35 KB br)"]
    QC --> QS["quran-search (4.29 MB raw / 395 KB br)"]
    SH --> QS
    QC --> MUT["mutashabihat (668 KB priv / 423 B approved-empty)"]
    SH --> MUT
    QC --> RP["render-profiles (2.2 KB raw / 849 B br)"]
    SH --> RP
    SD --> RP
    ML --> RP
    FA --> RP
```

### Complete Pack & Compression Inventory (`2026-12-10-p5-r1` — WOFF2, Private Dev Preview)

| Pack / Artifact | Storage | Required | Decoded Bytes | Gzip-9 Bytes | Brotli-11 Bytes | Actual HTTP Wire (`br`/WOFF2) | SHA-256 (prefix) |
|---|---|---|---:|---:|---:|---:|---|
| `quran-core` | IndexedDB | Yes | `331,191 B` | `70,688 B` | `42,367 B` | `42,670 B` | `4ad539479d1921c2…` |
| `quran-script-qpc-hafs` | IndexedDB | Yes | `1,532,452 B` | `289,135 B` | `192,683 B` | `192,987 B` | `1c9b91c9bba693f9…` |
| `quran-script-digital-khatt-v2` | IndexedDB | Yes | `1,583,588 B` | `292,424 B` | `194,225 B` | `194,529 B` | `cdbdab2ec24af9ac…` |
| `mushaf-layout-1421h` | IndexedDB | Yes | `197,553 B` | `61,940 B` | `35,053 B` | `35,356 B` | `fe3a3361caf051de…` |
| `quran-search` (`norm-v1` + `norm-v2` + `legacyCompat`) | IndexedDB | Yes | `4,292,056 B` | `992,844 B` | `394,716 B` | `395,020 B` | `18f51e95d443cb84…` |
| `mutashabihat` (`private_preview`: 814 phrases / 3,556 occs) | IndexedDB | Yes | `668,353 B` | `80,630 B` | `56,658 B` | `56,961 B` | `4c99540382f50cae…` |
| `render-profiles` (2 active Unicode profiles) | IndexedDB | Yes | `2,238 B` | `999 B` | `849 B` | `1,150 B` | `73ddde28fcf970b8…` |
| `radio-catalog` (163 stations, 9 cats, 21 tags, 8 nav) | IndexedDB | Yes | `48,112 B` | `7,697 B` | `5,326 B` | `5,628 B` | `eaf6cde126d29328…` |
| `source-attribution` (17 resources + WOFF2 disclosure) | IndexedDB | Yes | `14,656 B` | `2,621 B` | `2,221 B` | `2,523 B` | `84c5326ff30097bc…` |
| `font-assets:digitalKhattV2` (`DigitalKhattV2.woff2`) | Cache Storage | Yes | `218,604 B` | `218,667 B` | `218,609 B` | `218,842 B`* | `8ff7e27df0e6706a…` |
| `font-assets:uthmanicHafsV22` (`UthmanicHafs_V22.woff2`) | Cache Storage | Yes | `106,856 B` | `106,432 B` | `106,861 B` | `107,094 B`* | `d7ae6b285ca600cf…` |
| `font-assets:surahHeader` (`header-surah-name.woff2`) | Cache Storage | Yes | `62,672 B` | `62,690 B` | `62,676 B` | `62,910 B`* | `4d102c0f606a4a25…` |
| `font-assets:juzHeader` (`header-juz.woff2`) | Cache Storage | Yes | `21,320 B` | `21,348 B` | `21,321 B` | `21,556 B`* | `b9d636fa5d572395…` |
| **Total Core Content Library (WOFF2 + Private-Preview Mut)** | IDB + Cache | — | **`9,079,651 B`** | **`2,208,115 B`** | **`1,333,565 B`** | **`1,337,226 B` (1.28 MiB)** | Manifest: `7c104235…` |
| **Total Core Content Library (WOFF2 + Approved-Empty Mut)** | IDB + Cache | — | **`8,411,721 B`** | **`2,127,783 B`** | **`1,277,143 B`** | — | `mutashabihat`: `423 B` raw / `236 B` br |
| **Comparison: OTF Baseline (`DigitalKhattV2.otf`)** | IDB + Cache | — | **`9,382,405 B`** | **`2,267,530 B`** | **`1,333,513 B`** | — | Fonts: `712,680 B` (+303,228 B vs WOFF2) |
| **Offline Preview App Shell (45 assets incl. brand/UI fonts)** | Cache Storage | Yes | `1,155,359 B` | — | — | `462,627 B` | SW `fathaker-v2-shell-9a78ff59…` |
| **Measured Installed Browser Origin Storage** | Chromium Estimate | — | **`5,231,909 B` (`4.99 MiB`)** | — | — | — | Well below 8–10 MiB Phase 0 estimate |

*\*Font wire total across all 4 fonts measured by CDP = `410,402 B` (409,452 B font payload + ~950 B HTTP headers).*

**Why raw decoded bytes (`8.66 MiB`) differ from wire (`1.28 MiB`) and installed storage (`4.99 MiB`):**
- `quran-search` (`4.29 MiB` decoded) carries BOTH `norm-v1` and opt-in `norm-v2` folded arrays plus legacy `display`/`plain` arrays for 100% 340-query compatibility; Brotli compresses the repetitive Arabic strings by **10.9×** to `394.7 KB`.
- Chromium stores IndexedDB values in LevelDB with Snappy compression (~2× compaction on JSON packs) while fonts live ONCE in Cache Storage (`~410 KB`) with zero double-storage across storage engines, yielding **`4.99 MiB`** total measured browser footprint!

---

## 4. Font Asset Optimization (`DigitalKhattV2.otf` → `DigitalKhattV2.woff2`)

- **Decision:** **ADOPTED as new coexisting versioned pack (`font-digital-khatt-v2@2025.12.09-woff2`) and RenderProfile (`madani-1421h-dk-v2@2026.12.10-v2-woff2`)** while preserving the original immutable OTF pack (`2025.12.09`) and `v1` RenderProfile (`2026.12.10-v1`) completely untouched.
- **Tool & Checksums:**
  - Tool: `fontTools 4.69.1` (`fontTools.ttLib.woff2.compress`) + `brotli 1.2.1` (lossless SFNT repackage; WOFF2 extended metadata block omitted per SIL OFL 1.1 FAQ).
  - Source `DigitalKhattV2.otf`: `521,832 B`, SHA-256 `0935c48269a57c9808e52dfae47864c189396452901c689977156036a72dd217`.
  - Converted `DigitalKhattV2.woff2`: **`218,604 B`** (`-303,228 B`, **`-58.11%`**), SHA-256 `8ff7e27df0e6706a4ecfbbfc1bfe46d03340cc6f45459776f8f9ba29535c6b31`.
- **Binary & OpenType Verification (`convert_digital_khatt_otf_to_woff2`):**
  - **100% byte-identical decompressed SFNT tables:** `CFF2` (`299,834 B`), `GPOS` (`159,714 B`), `GSUB` (`29,106 B`), `GDEF` (`598 B`), `OS/2` (`100 B`), `cmap` (`148 B`, 90 codepoints), `hhea` (`36 B`), `hmtx` (`4,876 B`), `maxp` (`6 B`), `name` (`1,316 B`), `post` (`25,804 B`), `GlyphOrder` (`1,219` glyphs). Only the empty dummy `DSIG` table is dropped as mandated by the WOFF2 specification.
  - Required GSUB (`basm`, `jalt`, `ccmp`, `init`, `medi`, `fina`, `rlig`) and GPOS (`basm`, `curs`, `kern`, `mark`, `mkmk`) features verified present; `ScriptFontCompatibility` verified `0` missing codepoints against all `83,668` `digital_khatt_v2` tokens.
  - **License & RFN Analysis:** Embedded `nameID=0` (`Copyright (c) 2020-2024 Amine Anane, Copyright © 2024 Tarteel Inc.`) and `nameID=13/14` (`SIL Open Font License, Version 1.1`) preserved verbatim; no Reserved Font Name (RFN) is declared inside `DigitalKhattV2.otf` or `DigitalKhattV2.otf.zip`; lossless WOFF2 repackaging satisfies SIL OFL 1.1 FAQ conditions. Confirming upstream `OFL.txt` on GitHub alongside the QUL script/layout redistribution clearance remains recorded as a pre-public-rollout legal gate.
- **Visual & Rendering Geometry Qualification:**
  - Direct comparison of `DigitalKhattV2.otf` (port `4196`) vs `DigitalKhattV2.woff2` (port `4197`) across Pages `1, 2, 50, 262 (15:7), 604` (`61` lines): **`0.00 px` max word-width sum delta**, identical `basm` & `jalt` feature application (`diffs: []`).
  - Full **604/604-page real-offline qualification** passed using `DigitalKhattV2.woff2` served from Cache Storage (`9,046` lines, `114` Madani Cartouche Surah headings, `112` Basmallahs, `83,668` tokens, `0` overflows).
- `UthmanicHafs_V22.woff2` (`106,856 B`), `header-surah-name.woff2` (`62,672 B`), and `header-juz.woff2` (`21,320 B`) remain byte-unmodified; `QCF_SurahHeader_COLOR-Regular` remains permanently excluded (`HTTP 403`); QPC V2 604 page fonts remain excluded from core packs.

---

## 5. Deterministic Publisher, Public/Private Isolation & Trust Model

- **Command:** `python manage.py publish_quran_content_release --release-id <ID> --output-dir <PRIVATE_DIR> ...` (local only; refuses any path inside Git; enforces `assert_disposable_database()`).
- **Frozen Pin Resolution:** Reads strictly from `resolve_release_inputs(release)` and frozen `ContentRelease*` pin rows — mutating live `SourceVersion.rights_cleared` or `MutashabihatPhrase.review_status` after publish does NOT alter output.
- **Byte-Identical Reproducibility:** Publishing `2026-12-10-p5-r1` twice into independent directories produced 100% byte-identical canonical packs and `manifest.json` (`SHA-256 7c10423555b755e97e1f55edb6da1eb99cd85eed6adcdb3ae8b958784cbdae72`). Operational metadata is separated cleanly into `publish_report.json`. Immutable paths refuse silent overwrite if bytes differ.
- **Public vs Private Isolation:**
  - `public_eligible` (default) **FAILED CLOSED** on the real database (`16` gate violations: unresolved QUL `licence: null` script/layout/metadata rights) and in unit tests fails closed on missing attribution, restricted fonts/scripts (`qpc_v2_glyph`), private Mutashabihat inclusion, and zero approved Mutashabihat when required.
  - Synthetic cleared fixtures verify successful `public_eligible` publication distinguishing `"empty_pending_scholarly_approval"` from `"approved_complete"`.
  - Production-configured clients (`clientMode: "production"`) hard-reject `private_development` manifests and `containsPrivatePreviewData: true` with **zero query-parameter bypass**.
- **Integrity vs Authenticity Trust Boundary:**
  - Every artifact's `decodedSha256` & `decodedBytes` are hashed over **decoded (post-HTTP-decompression) bytes** via Web Crypto `crypto.subtle.digest("SHA-256", bytes)`, never conflated with `compression.gzip` / `compression.brotli` wire hashes.
  - Manifest authenticity in Phase 5 relies on trusted same-origin loopback/HTTPS delivery; detached **Ed25519 manifest signing** and key-rotation management are explicitly documented in `manifest.trustModel` as a mandatory pre-production security gate.

---

## 6. Real-Offline Browser Qualification, Performance & Regressions

### Real Browser Qualification Matrix (`frontend/tests/v2-offline-browser.mjs`)

| Gate | Isolation Mode | Result | Key Verified Evidence |
|---|---|---|---|
| Cold online automatic installation | Real online loopback (`:4197`) | **PASS** | `859.39 ms` cold boot + first page (`manifest 5.6 ms`, `download 97.4 ms`, `verify 60.7 ms`, `index 9.4 ms`, `activate 0.9 ms`), `0` console/page errors, `4.99 MiB` origin storage |
| Real network-disabled reload & unvisited Unicode routes | `context.setOffline(true)` | **PASS** | Reloaded `/` + navigated cold to unvisited `/مصحف`, `/بحث`, `/إذاعات`, `/المصادر`, `/المكتبة` offline; banner stays cleanly `ready_offline` |
| Full 604-page offline WOFF2 reading & interactions | `context.setOffline(true)` | **PASS** | `604/604` pages, `9,046` lines, `114` Madani Cartouche headings, `112` Basmallahs, `83,668` tokens, `0` overflows, warm nav **P50 `25.41 ms` / P95 `40.88 ms`**, Printed & Flexible modes, `15:7:1` word inspector & Unicode copy |
| Real offline Web Worker search | `context.setOffline(true)` | **PASS** | Warm search **P50 `1.6 ms` / P95 `9.0 ms`**; `norm-v1` default, `norm-v2` opt-in, 1421H Page 533 (`28`), Page 598 (`17`), Rub 106 (`15:49 @ p264`), Phrase #50 (`70` ayahs), 15 Sajdas |
| Atomic update (`R1 → R2`), changed-pack reuse & offline rollback (`R2 → R1`) | Real update + offline rollback | **PASS** | **8/10 unchanged packs (`9,016,883 B`) reused**, only 2 non-authoritative packs (`62,780 B` raw / `7.5 KB` br) downloaded; offline rollback completed in **`33.5 ms`**; user favorites, bookmarks & reading position 100% preserved |
| Controlled failure injection & recovery | Route/API fault injection | **PASS** | Tampered SHA-256, truncated payload, incompatible `schema: 99`, `QuotaExceededError`, Cache Storage font eviction (detected + repaired ONLY missing font pack reusing 9/10 packs), and failed rollback target — all preserved working `R1` |
| Throttled install & interrupted pack-level resume | CDP 450 KB/s + sustained drop | **PASS** | Throttled install completed in `5,462.43 ms` (no 15s timeout); interrupted install resumed reusing `5` already-verified packs |
| Multi-tab coordination | Dual tabs (Web Locks ON & OFF) | **PASS** | Both `locks=1` and `locks=0` (`navigator.locks = undefined`) reached `ready_offline` on `2026-12-10-p5-r1` without corruption |
| Abrupt `SIGKILL` & stopped-origin cold starts | Real `SIGKILL` + dead server | **PASS** | Survived `SIGKILL` + completely stopped server (`:4198`): 3 cold offline starts **`262.58 / 259.12 / 239.14 ms`** (median **`259.12 ms`**), Page 604 (`73` tokens), offline search for `112:1`, and user favorites preserved |

### Regression & Oracle Suites

- **Backend SQLite:** `manage.py check`, `makemigrations --check --dry-run`, `collectstatic`, `tools/test_export.py`, and **`126 / 126` Django tests PASS** (`28.70 s` — 119 prior + 7 Phase 5 tests).
- **Backend PostgreSQL 17 (disposable container):** **`126 / 126` Django tests PASS** (`35.50 s`).
- **Frontend Unit & Type Checks:** `npm run check` (`0` errors, `0` warnings), `npm test` (**`18 / 18` PASS** — 14 prior + 4 Phase 5 tests).
- **Full-Corpus Offline Search Oracles (`tests/v2-offline.mjs` against published packs):**
  - `604 / 604` canonical 1421H page mappings **PASS**
  - `296 / 296` canonical text search oracle cases **PASS**
  - `43 / 43` historical legacy page scenarios (`37` identical + exact `6` expected 1421H edition shifts: `533, 567, 576, 584, 590, 598`) **PASS**
  - `1 / 1` Mutashabihat Phrase #50 (`70` ayahs) in `private_preview` **PASS**; `0 / 1` fail-closed in `public_eligible` **PASS**
- **Existing Schema-V1 PWA Regressions:** `npm run build` (**PASS**, 5 unchanged public routes), `npm run test:pwa` (**PASS**), `WEB_LOCKS=1 npm run test:pwa` (**PASS**).
- **Android / Device Qualification Status:** Desktop Chromium **PASS**; Android emulator (`adb devices` had no active emulator attached during Phase 5 run), embedded Capacitor WebView APK, physical Android, and physical iOS Safari/WebKit remain **UNRUN** for Phase 5 offline schema-v2 packs and are tracked explicitly as Phase 6 / device gates.

---

## 7. Private Preview URL & Reboot Restart Command

- **Live Phase 5 Private Offline Integration Preview:** `http://127.0.0.1:4197/` (`fathaker-p5-offline-preview.service`)
- **Live Interactive Report (Phase 5 Section):** `http://127.0.0.1:4195/#p5`
- **Preserved Phase 4 Mushaf Reader Preview:** `http://127.0.0.1:4196/`

To restart the Phase 5 preview cleanly after a workstation reboot:

```bash
systemd-run --user --collect --unit=fathaker-p5-offline-preview \
  "$HOME/fathaker-phase0-FO0IJBtD/B/runtime/bin/node" \
  "$HOME/Documents/work/Fathaker/frontend/scripts/serve-offline-preview.mjs" \
  "$HOME/fathaker-quran-core-discovery-private/phase5_scratch/offline_preview_site" \
  "$HOME/fathaker-quran-core-discovery-private/phase5_scratch/published_repo" \
  4197
```

---

## 8. Local Git Commit Ledger (`v2` above `d369ffa`) & Remaining Blockers

| Local Commit | Description |
|---|---|
| `dc618af` | `feat(contracts,quran_core): add schema-v2 offline contracts, font WOFF2 optimizer, and deterministic content publisher` |
| `3d9727b` | `feat(frontend): implement schema-v2 integrity, IndexedDB storage, resilient installer, offline MushafDataProvider, and search worker` |
| `86ffdb8` | `feat(frontend): add isolated Phase 5 private offline preview harness, verified sw-v2, and real-offline qualification suite` |
| Closing docs commit | `docs(v2): document Quran Core Phase 5 offline delivery and update handoff` (resolve with `git rev-parse HEAD`) |

**Remaining Blockers Before Public Production Rollout (NOT Authorized):**
1. **Licensing / Rights:** Written QUL redistribution clearance for scripts/layout/metadata (`licence: null`); upstream `DigitalKhatt/madinafont` `OFL.txt` confirmation alongside WOFF2 repackaging; KFGQPC `UthmanicHafs_V22` attribution compliance; QPC V2 remains private-only; legacy audio recording rights.
2. **Editorial / Scholarly:** Independent Quranic scholarly approval for the `814` Mutashabihat phrase groups (currently `0` approved / `empty_pending_scholarly_approval` in public mode); optional `15:7` physical 1421H print inspection.
3. **Security & Operations:** Detached Ed25519 manifest signing & publisher key-rotation policy; Capacitor CLI `tar` build-dependency advisory; production Firebase Hosting / CDN immutable cache headers & rollout rehearsal.
4. **Phase 6 Integration & Device Qualification:** Public product route cutover, static Arabic SEO pages/sitemap/redirects coherence, Android emulator/WebView/Capacitor APK + physical Android + physical iOS Safari/WebKit + live screen-reader (TalkBack/VoiceOver/NVDA) qualification, and explicit owner review & approval.
