# Fathaker V2 — Quran Core Phase 4: New Mushaf Reader & Rendering Engine

**Status:** **COMPLETE & CLOSED — OWNER-ACCEPTED FOR CONTINUED PRIVATE DEVELOPMENT** (checkpointed on `origin/v2` above `8b9e69af4cb37fe413402677ec3c9ad883024277`; **NOT publicly deployed**, **NOT merged into `main`**, **public release NOT authorized**; Phase 5 has NOT started).

---

## 1. Mission, Scope & Isolation Guarantees

Phase 4 delivers the exclusive **1421H Madani 15-line Mushaf** backend layout schema, deterministic deduplicated importer, exhaustive 604-page validator, canonical 1421H page search, frozen release pinning, reusable Svelte 5 / TypeScript rendering engine (`frontend/src/lib/mushaf/`), owner-approved 1421H Madani geometric cartouche Surah headings (`madani_cartouche_font`), Flexible Unicode responsive reading mode, private QPC V2 comparison renderer, canonical word/ayah interactions, Phase 3 Mutashabihat overlap highlighting, and an isolated private preview harness (`http://127.0.0.1:4196/`).

- **Existing public routes untouched:** `frontend/src/routes/verses/mushaf/+page.svelte` and all 5 prerendered public routes remain unchanged. The private harness under `frontend/private-harness/` refuses to emit inside Git.
- **Zero legacy 1405H page compatibility:** No legacy 1405H page mappings, redirects, or compatibility tables were added to `quran_core`. Page numbers live exclusively on `MushafPage` / `MushafLine` scoped to `MushafLayoutVersion`.
- **Protected checksums verified unchanged:**
  - Repository `db.sqlite3` SHA-256: `2e2eb2d1392b9d3ac7b7b3cf889c0c22afd02865d06f6255fcf5b42f0a962523`
  - Original `qul-bundle.zip` SHA-256: `1693551e0d338a783e0f8b1f01e8fd3b9c11b900e23f224b97ebec685980a9e3`
  - Legacy `export_library.py` output SHA-256: `441214733ec69d0d0ba23abca9d62f28d212ac79dc74bccbcc81eb45b3f99731` (byte-identical)
  - All 33 prior migration files byte-identical; additive migration `quran_core.0006_phase4_mushaf_layout_and_profiles` only.

---

## 2. Data Model Architecture (34 `quran_core` Models; +7 in Phase 4)

Additive migration `backend/quran_core/migrations/0006_phase4_mushaf_layout_and_profiles.py` adds 7 models (`MushafEdition`, `MushafLayoutVersion`, `MushafPage`, `MushafLine`, `RenderProfile`, `ContentReleaseMushafLayout`, `ContentReleaseRenderProfile`) totaling **34 `quran_core` models** (17 Phase 1 + 7 Phase 2 + 3 Phase 3 + 7 Phase 4), with locked-release bulk ORM/queryset immutability guards and extended `AssetPack`/`AssetFile` cascade protection.

```mermaid
erDiagram
    QuranCorpus ||--o{ MushafEdition : defines
    MushafEdition ||--o{ MushafLayoutVersion : versions
    SourceVersion ||--o{ MushafLayoutVersion : primary_source
    MushafLayoutVersion }o--o{ SourceVersion : equivalent_source_versions
    MushafLayoutVersion ||--o{ MushafPage : contains_604
    MushafPage ||--o{ MushafLine : contains_9046
    MushafPage }o--o| QuranToken : first_last_token
    MushafLine }o--o| QuranToken : first_last_token
    MushafLine }o--o| Surah : heading_surah
    QuranCorpus ||--o{ RenderProfile : scopes
    ScriptVariant ||--o{ RenderProfile : renders
    MushafLayoutVersion |o--o{ RenderProfile : printed_layout_optional
    AssetPack ||--o{ RenderProfile : font_and_header_packs
    ContentRelease ||--o{ ContentReleaseMushafLayout : pins_layout
    MushafLayoutVersion ||--o{ ContentReleaseMushafLayout : pinned_in
    ContentRelease ||--o{ ContentReleaseRenderProfile : pins_profile
    RenderProfile ||--o{ ContentReleaseRenderProfile : pinned_in
```

---

## 3. Deterministic 1421H Layout Import & Exhaustive Validation

Verified identically on disposable SQLite and disposable PostgreSQL 17 (`layout_content_sha256 = 151b31e960bc27c5b012a295d982d96ba421a727dcd6f8862c090ec23ce7cd2f`):

- **Shared Layout Deduplication:** `digital-khatt-15-lines.db` (`bca39e61...29728`) and `qpc-v2-15-lines.db` (`e4df98f3...28dd8c`) are **100% row-identical** across all `9,046` rows (`0` diffs); stored once and linked via `equivalent_source_versions`.
- **Exact Counts:** `604` contiguous pages; **`9,046`** stored lines vs `9,060` nominal (`604 × 15`; `-14` because Pages 1 and 2 use 8-line ornamental frames: `2×8 + 602×15 = 9,046`); `8,820` `ayah` lines (`8,790` justified + `30` centered), **`114`** `surah_name` headings, **`112`** `basmallah` lines (absent on Surah 1 where `1:1` is Basmallah and Surah 9 At-Tawbah).
- **Upstream Empty-String Normalization:** `226` `first_word_id`, `226` `last_word_id`, `8,932` `surah_number` explicitly normalized while preserving verbatim upstream rows in `MushafLine.raw_source_json` and `RawSourceRecord`.
- **Full Coverage (`0` errors):** All **`83,668 / 83,668`** canonical `QuranToken`s and **`6,236 / 6,236`** canonical `Ayah`s covered contiguously (`0` missing, `0` duplicated, `0` cross-page split ayahs). **Rub 106** boundary preserved at **`15:49`** (`15:49:1`, token `#35693`, 1421H Page **264**).
- **Registered Render Profiles (3):** `madani-1421h-dk-v2@2026.12.10-v1`, `flexible-unicode-qpc-hafs@2026.12.10-v1` (`layout_version = NULL`), and `madani-1421h-qpc-v2-research@2026.12.10-v1` (`is_private_research_only = True`, `distribution_eligible = False`).

---

## 4. Reusable Svelte 5 Reader Architecture & Owner-Approved Surah Heading Refinement

Production components live in `frontend/src/lib/mushaf/` (`types.ts`, `engine.ts`, `fonts.ts`, `provider.ts`, `mushaf.css`, `MushafSurahHeader.svelte`, `MushafPrintedPage.svelte`, `MushafFlexibleReader.svelte`, `MushafNavBar.svelte`, `MushafInspectorPanel.svelte`, `MushafReader.svelte`), driven by an abstract `MushafDataProvider` (zero production Django API runtime dependency; verified at `0` network requests with `MemoryMushafDataProvider`).

### Owner-Approved Surah Heading Finalization (`madani_cartouche_font`)
- Following side-by-side live in-reader comparisons across Surahs Al-Fatiha (1), Al-Baqarah (2), At-Tawbah (9), Ar-Rahman (55), Al-Ikhlas (112), and An-Nas (114) in Light, Dark, and 360px Mobile viewports, the owner approved **Option A (`madani_cartouche_font`)**, which is now promoted as the production default:
  - **Surahs 2–114:** Monochrome **CC BY 4.0** `header-surah-name.woff2` (`62,672 B`) framed inside Fathaker's original lightweight inline geometric 1421H Madani cartouche (`MushafSurahHeader.svelte`), fully theme-adaptive across Light and Dark modes.
  - **Surah 1 (Al-Fatiha):** Vocalized calligraphic **`سُورَةُ الفَاتِحَةِ`** rendered in already-loaded `UthmanicHafs_V22.woff2` (`+0 B` extra transfer), since neither CC BY 4.0 QUL header pack contains Surah 1.
  - **Cleanup & Isolation:** Temporary dev-only comparison selector and unused 113-file SVG dependencies were removed from the production reader; historical comparison evidence remains preserved in the private research workspace. `QCF_SurahHeader_COLOR-Regular` remains permanently excluded (`HTTP 403`).
  - **Fidelity boundary:** Without a matching licensed physical 1421H Madani print scan, no claim of exact printed pixel fidelity is made.

---

## 5. Reconciled Font & Header Asset Inventory

> **Reconciliation Note:** All files on disk, discovery report (architecture_v2_final.md), phase4_implementation_summary.json, docs/v2/quran-core-phase4.md, and report/index.html agree byte-for-byte: DigitalKhattV2.otf = 521,832 B, UthmanicHafs_V22.woff2 = 106,856 B, header-surah-name.woff2 = 62,672 B, header-juz.woff2 = 21,320 B, and QPC V2 604 WOFF2 fonts = 97,748,500 B (93.22 MiB). Earlier chat-response figures (719,356 B / 175,900 B / 106,576 B / 24,256 B / 60,827,760 B) were a chat-summary transcription error and are superseded by this SHA-256-verified on-disk inventory.

| Asset Filename | Source Version | Format | Exact Size | SHA-256 (prefix) | Actual Reader Dependency | Distribution Eligibility |
|---|---|---|---:|---|---|---|
| `DigitalKhattV2.otf` | QUL Digital Khatt V2 (2025.12.09) | OpenType (.otf) | `521,832 B` | `0935c48269a57c9808e5…` | REQUIRED (Primary Printed 1421H Mushaf renderer) | CLEARED_WITH_ATTRIBUTION (Embedded SIL OFL 1.1; verify RFN rules if converting OTF->WOFF2 in Phase 5; paired QUL script/layout rights gate remains open) |
| `UthmanicHafs_V22.woff2` | QUL KFGQPC Hafs Font (v22.0.0) | WOFF2 (.woff2) | `106,856 B` | `d7ae6b285ca600cffb83…` | REQUIRED (Flexible Unicode reader, Inspector QPC Hafs samples, Related Mutashabihat snippets, and approved Surah 1 Al-Fatiha calligraphic heading) | CONDITIONAL_UNMODIFIED_NON_SALE (Embedded KFGQPC EULA: ship byte-unmodified with KFGQPC attribution; paired QUL script rights gate remains open) |
| `header-surah-name.woff2` | QUL Surah Name Header Font (v1.000, updated 2026-10-12) | WOFF2 (.woff2) | `62,672 B` | `4d102c0f606a4a251c6c…` | REQUIRED (Surahs 2..114 headings inside approved Madani geometric cartouche) | CLEARED_WITH_ATTRIBUTION (Embedded CC BY 4.0 — Naveed Ahmad, Muath Ahmed Ibn-Hassan, QUL) |
| `header-juz.woff2` | QUL Juz Name Header Font (v1.000, updated 2026-10-12) | WOFF2 (.woff2) | `21,320 B` | `b9d636fa5d5723958674…` | REQUIRED (Page-header Juz calligraphic ligatures) | CLEARED_WITH_ATTRIBUTION (Embedded CC BY 4.0 — QUL) |
| `MushafSurahHeader.svelte (inline SVG cartouche)` | Fathaker Phase 4 original component (2026-12-10) | Inline Svelte SVG + CSS tokens | `4,843 B` | `a369606c13f189052004…` | REQUIRED (Frames all 114 Surah headings in Light & Dark themes) | CLEARED (Original Fathaker source code) |
| `p1.woff2 .. p604.woff2 (QPC V2 604 page fonts)` | QUL QPC V2 Font (2024.10.15) | WOFF2 (.woff2, 604 files) | `97,748,500 B` | `manifest:b2517cdb689…` | PRIVATE_RESEARCH_ONLY (Optional comparison renderer; excluded from public bundles & portable archive) | BLOCKED_UNRESOLVED_RIGHTS (Embedded 'Test Font, KFGQPC' — no redistribution/web-embedding license) |
| `QCF_SurahHeader_COLOR-Regular.woff2` | QUL Surah Header Font (2024-10-09 / updated 2025-06-02) | COLR v0 / CPAL WOFF2 (.woff2) | `118,424 B` | `46bd0a3672870743bbfe…` | EXCLUDED (Never loaded, never served, never shipped) | BLOCKED_EXCLUDED (Embedded 'King Fahad Complex, All rights reserved.' + Dar Al-Marifa + Freepik restrictions + fixed light CPAL palette) |
| `header-surah-svg.zip (113 SVGs: surah-002.svg..surah-114.svg)` | QUL Surah Name Header Images (updated 2026-10-12) | ZIP of 113 SVGs (.svg) | `368,527 B` | `98e2b41c4e367b49415c…` | NONE (Removed from production reader; retained in private research workspace as comparison evidence) | CLEARED_WITH_ATTRIBUTION (CC BY 4.0 — unused to avoid 3x–13.7x offline bloat) |

**Total required production reader fonts (4 files, unmodified):** **`712,680 B`** (`712.7 KB`: `521,832 + 106,856 + 62,672 + 21,320 B`). No assets were unnecessarily converted during Phase 4 closure.

---

## 6. Digital Khatt `15:7` Visual Review & Canonical 1421H Page Search

- **`15:7` Disposition (`PRESERVED_BOTH_SOURCES_AND_CANONICAL_WBW_IDENTITY`):** Arabic `و` (`15:7:1`) is right-joining only (no cursive join to `م` in `15:7:2`). At 62 px, joined Digital Khatt `لَّوْمَا` measures **`81 px`** (`-13 px` GPOS kerning vs `94 px` unspaced / `107.63 px` spaced), closely matching `QPC V2 p262.woff2` (`U+FC74` + `U+FC75` = **`80 px`**). Both upstream representations and canonical 2-token WBW identity (`15:7:1` + `15:7:2`) remain verbatim without Quran text mutation; optional CSS kerning check remains recorded for licensed 1421H physical print review.
- **Separated Search Verification Suites (Never Conflated):**
  - Canonical 1421H Page Search: **`604 / 604` PASS** (`oracle_sha256 = c23721a9c85a8bea61690d4edb2b669e4c4e82b22e2d4868b62ece93a20760d9`, `54` Surah-transition pages, `0` split ayahs; Page 1, Page 604 Surah 113, Page 187 Surah 9, and Rub 106 @ `15:49` Page 264 PASS).
  - Canonical Text Search: **`296 / 296` PASS**.
  - Legacy 340-Query Oracle Compatibility (unchanged): **`340 / 340` PASS** (client-worker mirror `340/340`).
  - Mutashabihat Private-Preview Search: **`1 / 1` PASS** (Phrase #50, 70 ayahs).
  - Mutashabihat Public-Eligible Search: **`0 / 1` `FAIL_CLOSED_EXPECTED`** (pending scholarly approval).
  - 43 Historical Legacy Page Scenarios on 1421H: **`37 / 43` identical** (incl. out-of-range `page=605`) and **`6 / 43` expected 1405H → 1421H shifts**:

| Page | Legacy 1405H | Madani 1421H | Added in 1421H | Removed from 1405H | Explanation |
|---|---:|---:|---|---|---|
| Page 533 | 27 | 28 | `55:68, 55:69` | `55:41` | Expected 1405H-vs-1421H Madani page boundary shift (both start/end ayahs shifted between editions). |
| Page 567 | 26 | 27 | `69:35` | `—` | 1421H Madani page includes additional ayah(s) (often boundary/split ayah tokens overlapping this page) compared to single-page legacy 1405H assignment. |
| Page 576 | 30 | 29 | `—` | `74:18` | 1421H Madani pagination moved boundary ayah(s) onto an adjacent page compared to legacy 1405H. |
| Page 584 | 31 | 30 | `—` | `79:16` | 1421H Madani pagination moved boundary ayah(s) onto an adjacent page compared to legacy 1405H. |
| Page 590 | 22 | 23 | `84:25` | `—` | 1421H Madani page includes additional ayah(s) (often boundary/split ayah tokens overlapping this page) compared to single-page legacy 1405H assignment. |
| Page 598 | 12 | 17 | `96:13, 96:14, 96:15, 96:16, 96:17, 96:18, 96:19` | `98:6, 98:7` | Expected 1405H-vs-1421H Madani page boundary shift (both start/end ayahs shifted between editions). |

---

## 7. Final Closure Verification, Benchmarks & Storage

- **Backend:** `manage.py check`, `makemigrations --check --dry-run`, `tools/test_export.py` **PASS**; **`119 / 119` PASS** on disposable SQLite (final closure run `28.44 s`) and **`119 / 119` PASS** on disposable PostgreSQL 17 (`35.73 s`; SQLite == PG17 `layout_content_sha256`, `oracle_sha256`, `profile_sha256` identical); `6,236` ayahs, `83,668` tokens, `251,004` scripts, `18,708` audio links, and legacy exporter SHA-256 preserved; release rehearsal `R1`/`R2`/rollback **PASS**.
- **Frontend:** `npm run check` (`0` errors/warnings), `npm test` (**`14 / 14` PASS**), `npm run build` (**PASS**, 5 existing public routes unchanged), `npm run test:pwa` & `WEB_LOCKS=1 npm run test:pwa` (**PASS**).
- **Full 604-Page Automated Browser Qualification (Post-Default Promotion):** **PASS** — **`604 / 604`** pages, **`9,046 / 9,046`** lines, **`114 / 114`** Madani cartouche Surah headings, **`112 / 112`** Basmallahs, **`83,668 / 83,668`** canonical tokens, `0` console/page/request errors, `0` overflows/wraps/overlaps, **`16.76%`** measured `jalt` gap reduction (`26.67 px → 22.2 px` across `8,790` justified lines), **`0.000 px`** highlight/selection drift, all 6 required Mutashabihat cases (`64:4` depth 5, `29:17`, `33:50`, `48:10`, `3:28`, `16:28`), 7 viewports × Light/Dark, zero-network fixture, font-failure safe fallback, QPC V2 mismatch rejection & Unicode copy isolation, and automated a11y checks — all **PASS**.
- **Device & Browser Qualification Matrix:**
  - Desktop Chromium (Playwright): **PASS** (full 604 pages + interactions + a11y).
  - Android API 31 Emulator (`Chrome/91.0.4472.114`, sharing Chromium 91 engine with `com.google.android.webview 91.0.4472.114`): **7 / 7 PASS** on actual Svelte 5 components.
  - Embedded Android System WebView APK / Production Capacitor APK / Physical Android / iOS Safari-WebKit / Live Screen Readers (TalkBack, VoiceOver, NVDA): **UNRUN** (explicit remaining gates).
- **Performance & Storage:**
  - Import/Validation: `5,852 ms` / `107 ms` (repeat) / `2,667 ms` (SQLite); `6,082 ms` / `130 ms` / `2,840 ms` (PG17).
  - Svelte 5 Renderer: Cold first page `605 ms`, warm page nav median `81.07 ms` (p95 `97.78 ms`), fit pass median `14.6 ms` (p95 `17.6 ms`), highlight toggle `107 ms`.
  - Storage: Phase 4 DB tables `3,420,160 B` SQLite / `6,774,784 B` PG17; shared 604-page layout `307,679 B` raw / `73,032 B` gzip / `32,446 B` brotli; required production fonts `712,680 B` (4 unmodified files); private 604-page contract `2,781,793 B` gzipped pages + `46,530 B` gzipped nav (`public_eligible` Mutashabihat `96 B`).

---

## 8. Remaining Blockers & Phase 5 Handoff (NOT Started)

**Public deployment / production rollout remains NOT AUTHORIZED** pending QUL script/layout/metadata redistribution rights (`licence: null`), Digital Khatt V2 RFN check if converted to WOFF2, QPC V2 private-only status, Mutashabihat scholarly review (`0/814` approved), optional `15:7` physical-print check, live screen-reader audits, embedded WebView/Capacitor/physical Android & iOS qualification, Capacitor CLI `tar` audit, legacy audio rights, and explicit owner approval.

**Next Milestone — Phase 5: Offline Content Delivery (READY, NOT STARTED):**
Implement immutable `schema: 2` content packs, compact deduplicated Quran datasets, versioned script/layout/font packs with attribution metadata, cryptographic release manifests, IndexedDB installation & storage, Service Worker caching, offline `MushafDataProvider`, atomic content activation, interrupted-installation recovery, content updates & rollback, and strict public vs private dataset isolation.
