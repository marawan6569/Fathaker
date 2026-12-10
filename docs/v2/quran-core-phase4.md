# Fathaker V2 — Quran Core Phase 4: New Mushaf Reader & Rendering Engine

**Status:** **COMPLETE — PENDING OWNER REVIEW** (local commits on branch `v2`; not pushed, not merged into `main`, not deployed; **public release NOT authorized**; Phase 5 has NOT started).

**Starting Checkpoint:** `8b9e69af4cb37fe413402677ec3c9ad883024277` (`origin/v2` Phase 3 closed).

---

## 1. Mission & Hard Isolation Guarantees

Phase 4 delivers the production-quality **exclusive 1421H Madani 15-line Mushaf** layout backend, reusable Svelte 5 / TypeScript rendering engine (`frontend/src/lib/mushaf/`), Advanced Digital Khatt V2 printed renderer, Flexible Unicode responsive reading mode, private QPC V2 comparison renderer, canonical word/ayah interactions, Phase 3 Mutashabihat overlap highlighting, canonical 1421H page search, and an isolated private preview harness (`http://127.0.0.1:4196/`).

- **Existing public product routes untouched:** `frontend/src/routes/verses/mushaf/+page.svelte` and all 5 prerendered public routes remain unchanged. The private harness lives under `frontend/private-harness/` with a Vite guard refusing to emit inside the Git repository.
- **Zero legacy 1405H page compatibility:** No legacy 1405H page mappings, redirects, or compatibility tables were added to `quran_core`. Page numbers live exclusively on `MushafPage` / `MushafLine` scoped to `MushafLayoutVersion`.
- **Protected checksums verified unchanged:**
  - Repository `db.sqlite3` SHA-256: `2e2eb2d1392b9d3ac7b7b3cf889c0c22afd02865d06f6255fcf5b42f0a962523`
  - Original `qul-bundle.zip` SHA-256: `1693551e0d338a783e0f8b1f01e8fd3b9c11b900e23f224b97ebec685980a9e3`
  - Legacy `export_library.py` output SHA-256: `441214733ec69d0d0ba23abca9d62f28d212ac79dc74bccbcc81eb45b3f99731` (byte-identical before & after upgrade)
  - All 33 prior migration files byte-identical; additive migration `quran_core.0006_phase4_mushaf_layout_and_profiles` only.

---

## 2. Data Model Architecture (34 `quran_core` Models; +7 in Phase 4)

Additive migration `backend/quran_core/migrations/0006_phase4_mushaf_layout_and_profiles.py` adds 7 models (totaling **34 `quran_core` models**):

| Model | Role | Key Constraints & Immutability |
|---|---|---|
| `MushafEdition` | Logical Mushaf edition (`madani-1421h-15lines`, 604 pages, 15 nominal lines) | Scoped to `QuranCorpus`; stable `code`; partial unique `is_default` |
| `MushafLayoutVersion` | Immutable versioned page/line layout (`qul-1703837716-2023-12-29`) | Unique `(edition, version)`; M2M `equivalent_source_versions` proving DK == QPC V2 deduplication; bulk/delete/save locked when pinned in a published `ContentRelease` |
| `MushafPage` | 604 pages per layout version | Unique `(layout_version, page_number)`; canonical `first_token`/`last_token` + `first_global_token_index`/`last_global_token_index` + `first_ayah`/`last_ayah` + division metadata |
| `MushafLine` | 9,046 exact source line records | Unique `(page, line_number)`; `line_type` (`ayah` / `surah_name` / `basmallah`); `is_centered`; canonical token span; `surah` FK for headings; verbatim `raw_source_json` |
| `RenderProfile` | Immutable compatibility binding across Corpus + ScriptVariant + optional LayoutVersion + Font/Header Packs + Engine | Unique `(code, version)`; flexible profiles forbid `layout_version`; printed profiles require `layout_version` + verified `ScriptFontCompatibility`; `QCF_SurahHeader_COLOR` rejected; `profile_sha256` frozen |
| `ContentReleaseMushafLayout` | Freezes exact `MushafLayoutVersion` & `layout_content_sha256` inside `ContentRelease` | Protected by locked-release ORM/queryset guards; included in `compute_input_manifest()` |
| `ContentReleaseRenderProfile` | Freezes exact `RenderProfile` + font/header packs & `profile_sha256` inside `ContentRelease` | Protected by locked-release ORM/queryset guards; `AssetPack`/`AssetFile` cascade protection extended to packs used by pinned `RenderProfile`s |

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

- **Shared Layout Deduplication:** `digital-khatt-15-lines.db` (`SHA-256 bca39e61...29728`) and `qpc-v2-15-lines.db` (`SHA-256 e4df98f3...28dd8c`) are **100% row-identical** across all `9,046` rows (`0` diffs), differing only in metadata `info`. The layout is stored once and linked to both `SourceVersion`s.
- **Exact Counts & Nominal vs Stored Explanation:**
  - `604` contiguous pages (`1..604`).
  - Nominal `604 × 15 = 9,060` lines vs **`9,046` stored lines (`-14`)**: Pages 1 (Al-Fatiha) and 2 (Al-Baqarah opening) use 8-line ornamental frames (7 fewer lines each = `-14`), while Pages `3..604` each store 15 lines (`2 × 8 + 602 × 15 = 9,046`).
  - Line breakdown: **`8,820`** `ayah` lines (`8,790` justified + `30` centered), **`114`** `surah_name` heading lines (all centered), **`112`** `basmallah` lines (all centered; Surah 1 Al-Fatiha has `1:1` as Basmallah and Surah 9 At-Tawbah has no introductory Basmallah).
  - Upstream SQLite empty-string (`""`) normalizations in integer-affinity columns: `226` `first_word_id`, `226` `last_word_id`, `8,932` `surah_number` — explicitly normalized while preserving verbatim upstream rows in `MushafLine.raw_source_json` and `RawSourceRecord`.
- **Full-Corpus Integrity (`0` errors):**
  - Complete, contiguous, non-overlapping coverage of all **`83,668 / 83,668`** canonical `QuranToken`s and all **`6,236 / 6,236`** canonical `Ayah`s (`0` missing, `0` duplicated, `0` cross-page split ayahs in this 1421H edition).
  - Verified **Rub 106** boundary preserved at **`15:49`** (`15:49:1`, global token `#35693`, 1421H Page **264**).
  - Idempotent repeat import: `status=ALREADY_IMPORTED`, `0` duplicates (`106.65 ms` SQLite / `130.17 ms` PG17).
- **Registered Render Profiles (3):**
  1. `madani-1421h-dk-v2@2026.12.10-v1` — `printed_fixed_page`, `dk_opentype_jalt_basm` (`dk-ot-v2.0`), `digital_khatt_v2` + `font-digital-khatt-v2@2025.12.09` + CC BY 4.0 Surah/Juz headers.
  2. `flexible-unicode-qpc-hafs@2026.12.10-v1` — `flexible_reflow`, `flexible_unicode_flow` (`flex-unicode-v1.0`), `qpc_hafs` + `font-qpc-hafs-uthmanic@22.0.0`, **`layout_version = NULL`**.
  3. `madani-1421h-qpc-v2-research@2026.12.10-v1` — `printed_fixed_page`, `qpc_v2_page_font_research` (`qpc-v2-research-v1.0`), `qpc_v2_glyph` + `font-qpc-v2-604-woff2@2024.10.15`, **`is_private_research_only = True`**, **`distribution_eligible = False`**.

---

## 4. Reusable Svelte 5 / TypeScript Reader Architecture

Located in `frontend/src/lib/mushaf/` (consumed by the isolated private harness `frontend/private-harness/` and ready for Phase 5 offline provider injection without production Django API dependencies):

- `types.ts` — Typed Reader Data Contract (`ReaderManifest`, `ReaderNavigationIndex`, `ReaderPagePayload`, `ReaderToken`, `ReaderMutashabihatPhrase`, `ReaderPosition`, `MushafDataProvider`, `MushafIntegrationAdapters`).
- `engine.ts` — Pure canonical helpers: semantic Unicode extraction (`qpc_hafs` only, excluding end markers and QPC V2 glyph codes), token Mutashabihat lookup & overlap depth calculation, QPC V2 page-font validation, RTL division/surah/ayah navigation, URL hash serialization (`#page=N&ayah=S:A&token=S:A:W&mode=...`), and flexible-block assembly preserving Al-Fatiha & At-Tawbah rules.
- `fonts.ts` — Explicit `FontFace` lifecycle manager (`idle | loading | ready | error`) for `DigitalKhattV2.otf`, `UthmanicHafs_V22.woff2`, CC BY 4.0 Surah/Juz headers, and strict page-locked QPC V2 fonts (rejecting mismatched page URLs and never silently falling back to system fonts).
- `provider.ts` — `HttpMushafDataProvider` (dev loopback provider) + `MemoryMushafDataProvider` (zero-network preloaded fixture provider proving `0` per-token/per-line network requests).
- `components/MushafPrintedPage.svelte` — Advanced Digital Khatt V2 (`basm=1`, safe `jalt` with proportional `scale-fit`, **zero `shr1`/`shr2`/`shrr`**, **zero WASM**), plus private QPC V2 comparison renderer with strict page-font matching and Unicode `copy` event interception, CC BY 4.0 Surah/Juz ligature headers, approved Surah 1 Unicode fallback banner, and safe font-failure banner offering one-click switch to Flexible Unicode.
- `components/MushafFlexibleReader.svelte` — Responsive semantic Unicode flow (`qpc_hafs` + `UthmanicHafs_V22.woff2`), adjustable scale (`85%–160%`), canonical word/ayah selection, Mutashabihat highlighting, Sajda markers, and authentic Unicode copy.
- `components/MushafNavBar.svelte` — RTL page stepper (`1..604`), Surah selector, native `<dialog>` Division Navigator (Juz, Hizb, Rub, Manzil, Ruku, Sajda, direct Ayah jump), mode/theme/jalt/Mutashabihat controls.
- `components/MushafInspectorPanel.svelte` — Canonical token coordinates (`S:A:W`, global `#idx`), side-by-side `QPC Hafs` + `Digital Khatt V2` + optional QPC V2 hex codepoints, Copy Ayah & Copy Contiguous Word Range as Unicode, overlapping Mutashabihat phrase chips & related-ayah jumps, quarantined-anomaly badges, and Phase 6 adapter callbacks (`onPlayAyah`, `onSaveBookmark`, `onToggleFavorite`).
- `components/MushafReader.svelte` — Main orchestrator preserving active canonical `ayah`/`token` across Printed ↔ Flexible mode switches, RTL keyboard arrows, touch swipe, and `aria-live="polite"` announcements.

---

## 5. Digital Khatt `15:7` Visual Review Disposition

Investigated Surah Al-Hijr **`15:7`** (Page **262**, Line **8**) across all 4 representations (`DigitalKhattV2.otf` WBW 2 tokens `لَّوْ` + `مَا`, `DigitalKhattV2.otf` ayah-by-ayah joined `لَّوْمَا`, `QPC V2 p262.woff2` 1421H print glyph font `U+FC74` + `U+FC75`, and `UthmanicHafs_V22.woff2`):

- **Orthographic & Measured Facts (62 px):** Arabic `و` (waw, end of `15:7:1`) is strictly right-joining and never forms a cursive connection to `م` (`15:7:2`). In `DigitalKhattV2.otf`, joined `لَّوْمَا` measures **`81 px`** (`-13 px` OpenType GPOS kerning vs `94 px` unspaced token sum / `107.63 px` spaced), closely matching `QPC V2 p262.woff2`'s two separate glyphs (`U+FC74` + `U+FC75` = **`80 px`** total).
- **Disposition (`PRESERVED_BOTH_SOURCES_AND_CANONICAL_WBW_IDENTITY`):** Both upstream source representations and canonical 2-token WBW identity (`15:7:1` + `15:7:2`) are preserved verbatim with zero Quran text mutation. Whether to apply a pure CSS zero-gap visual hint between `15:7:1` and `15:7:2` on Page 262 Line 8 is recorded as an optional editorial visual check against a licensed physical 1421H Madani Mushaf scan.

---

## 6. Canonical 1421H Page Search & Separated Search Suites

Independently derived 604-page 1421H oracle (`oracle_sha256 = c23721a9c85a8bea61690d4edb2b669e4c4e82b22e2d4868b62ece93a20760d9`, identical on SQLite & PostgreSQL 17):

| Search Suite | Result | Status | Notes |
|---|---|---|---|
| **Canonical 1421H Page Search (New)** | **`604 / 604`** pages | **PASS** | `0` mismatches, `54` Surah-transition pages, `0` split ayahs; structural filters (Page 1, Page 604 Surah 113, Page 187 Surah 9, Rub 106 @ `15:49` Page 264) PASS |
| **Canonical Text Search** | **`296 / 296`** | **PASS** | Zero legacy table queries |
| **Legacy 340-Query Oracle Compatibility** | **`340 / 340`** | **PASS** | Preserved untouched; client-worker mirror **`340 / 340`** |
| **Mutashabihat Private-Preview Search** | **`1 / 1`** | **PASS** | Phrase #50 (70 distinct ayahs, authorized preview only) |
| **Mutashabihat Public-Eligible Search** | **`0 / 1`** | **FAIL_CLOSED_EXPECTED** | Strictly fail-closed until independent scholarly review |

**43 Historical Legacy Page Scenarios Re-Evaluated Against 1421H:** **`37 / 43`** identical to legacy 1405H (including out-of-range `page=605 -> []`) and **`6 / 43`** expected 1405H → 1421H pagination shifts:

| Page | Legacy 1405H Count | Madani 1421H Count | Added in 1421H | Removed from 1405H | Explanation |
|---|---:|---:|---|---|---|
| Page 533 | 27 | 28 | `55:68, 55:69` | `55:41` | Expected 1405H-vs-1421H Madani page boundary shift (both start/end ayahs shifted between editions). |
| Page 567 | 26 | 27 | `69:35` | `—` | 1421H Madani page includes additional ayah(s) (often boundary/split ayah tokens overlapping this page) compared to single-page legacy 1405H assignment. |
| Page 576 | 30 | 29 | `—` | `74:18` | 1421H Madani pagination moved boundary ayah(s) onto an adjacent page compared to legacy 1405H. |
| Page 584 | 31 | 30 | `—` | `79:16` | 1421H Madani pagination moved boundary ayah(s) onto an adjacent page compared to legacy 1405H. |
| Page 590 | 22 | 23 | `84:25` | `—` | 1421H Madani page includes additional ayah(s) (often boundary/split ayah tokens overlapping this page) compared to single-page legacy 1405H assignment. |
| Page 598 | 12 | 17 | `96:13, 96:14, 96:15, 96:16, 96:17, 96:18, 96:19` | `98:6, 98:7` | Expected 1405H-vs-1421H Madani page boundary shift (both start/end ayahs shifted between editions). |

---

## 7. Verification, Benchmarks & Storage Summary

- **Backend (`119 / 119 PASS`):** Disposable SQLite (`30741 ms`) & Disposable PostgreSQL 17 (`35734 ms`), `manage.py check`, `makemigrations --check --dry-run`, `tools/test_export.py` — all **PASS**.
- **Frontend (`0` errors, `14 / 14` unit tests, PWA + `WEB_LOCKS=1` PWA):** All **PASS**.
- **Full-Corpus 604-Page Desktop Chromium Qualification (`mushaf-preview.mjs --full-604`):** **PASS** — `604/604` pages, `9,046/9,046` lines, `83,668/83,668` tokens, `0` console/page/request errors, `0` overflows, `0` wrapped lines, `0` overlapping word pairs, **`16.76%`** measured average `jalt` inter-word gap reduction (`26.67 px → 22.2 px` across `8790` justified lines: `8,637` `jalt`, `153` `normal`, `30` `centered`, `0` `shr`), **`0.000 px`** highlight/selection geometry drift, all 6 required Mutashabihat cases (`64:4` depth 5, `29:17`, `33:50`, `48:10`, `3:28`, `16:28`), all 7 viewports (`320px`–`1280px`) × Light/Dark, zero-network memory fixture (`0` fetches), font-failure safe fallback, QPC V2 mismatch rejection & Unicode copy isolation, and automated a11y checks — all **PASS**.
- **Android API 31 Emulator Qualification (`Chrome/91.0.4472.114`, sharing Chromium 91 engine with `com.google.android.webview 91.0.4472.114`):** **7 / 7 PASS** on actual Svelte 5 components (Pages `1`, `50` light/dark/landscape/flexible, `556` `64:4` depth-5 overlap switch, font-failure safe fallback, `0.000 px` select drift, `0` overflows/wraps/overlaps). Embedded Android System WebView APK, production Capacitor APK, physical Android devices, iOS Safari/WebKit, and live TalkBack/VoiceOver/NVDA audits remain explicitly marked **UNRUN**.
- **Performance & Storage:**
  - Layout import: `5852 ms` SQLite / `6082 ms` PG17; repeat import: `107 ms` / `130 ms`; validation: `2667 ms` / `2840 ms`.
  - Backend query latencies (median / p95): `get_mushaf_page(50)` `1.536/1.738 ms` SQLite (`4.994/5.468 ms` PG17); `search_page(50)` `7.935/8.544 ms` SQLite (`16.077/22.356 ms` PG17).
  - Browser rendering latencies (Svelte 5): cold first page `610 ms`, warm page nav median `81.17 ms` (p95 `97.87 ms`), line fit pass median `14.7 ms` (p95 `17.3 ms`), highlight toggle `110 ms`.
  - Storage & transfer: Phase 4 DB tables `3,420,160 B` SQLite / `6,774,784 B` PG17; compressed 604-page layout payload `307,679 B` raw / `73,032 B` gzip / `32,446 B` brotli; font transfer sizes: `DigitalKhattV2.otf` `521,832 B`, `UthmanicHafs_V22.woff2` `106,856 B`, `header-surah-name.woff2` `62,672 B`, `header-juz.woff2` `21,320 B`; full private 604-page contract `2,781,793 B` gzipped pages + `46,530 B` gzipped navigation (`public_eligible` Mutashabihat `96 B`, strictly fail-closed).

---

## 8. Remaining Blockers & Phase 5 Readiness

Phase 4 provides the complete verified layout models, render profiles, release-pinning contract, and reusable Svelte 5 reader components needed for **Phase 5 — Offline Content Delivery** (not started). Public publication remains **BLOCKED** pending: QUL script/layout/Digital Khatt redistribution rights, QPC V2 private-only status, Mutashabihat scholarly review, optional `15:7` physical-print check, live screen-reader audits, embedded WebView/Capacitor/physical Android & iOS qualification, Capacitor CLI `tar` audit, legacy audio rights, and explicit owner approval.
