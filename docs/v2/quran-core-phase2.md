# Fathaker V2 — Quran Core Phase 2: Quran Scripts & Search

**Status:** Phase 2 — Quran Scripts & Search **COMPLETE & CLOSED** — **Owner accepted for continued private development** (GitHub checkpoint on `origin/v2`).
**Branch:** `v2` (starting checkpoint `fc6e00162b78b8915454311e43e3924fd3bf9a81`).
**Next Phase (not started):** Phase 3 — **Mutashabihat Reconstruction** (awaiting separate authorization).
**Public release / deployment:** **NOT AUTHORIZED** (local disposable SQLite and PostgreSQL 17 verification only; production `main` untouched; QUL script/metadata & QPC V2 rights gates remain unresolved).

---

## 1. Implementation Summary & Scope Boundaries

Phase 2 extends the isolated `backend/quran_core/` Django application additively on top of Phase 1 (`quran_core.0001_initial`), introducing immutable Quran script representations, exact token-to-text mappings, fontTools-verified script/font compatibility records, versioned derived search profiles, ayah text assembly services, release input pinning for scripts and search profiles, four deterministic management commands, bounded-query Django Admin inspection, and comprehensive SQLite + PostgreSQL 17 tests.

- **Strictly additive isolation:** All 30 prior migration files (`core`, `radio`, `verses`, and `quran_core.0001_initial`) remain **byte-identical**. Two additive Phase 2 migrations are added: `0002_phase2_scripts_and_search.py` and `0003_qpc_v2_glyph_encoding_terminology.py`.
- **Legacy application untouched:** Existing `verses` models, public `/verses/` routes, DRF APIs, `backend/tools/export_library.py` output (`SHA-256 441214733ec69d0d0ba23abca9d62f28d212ac79dc74bccbcc81eb45b3f99731`), all `18,708` legacy audio links, and the existing SvelteKit frontend remain completely unchanged.
- **Deferred Phases 3–6 untouched:** Printed Mushaf layout models (`MushafEdition`, `MushafLayoutVersion`, `MushafPage`, `MushafLine`, `RenderProfile`), Mutashabihat reconstruction (`MutashabihatPhrase`, `MutashabihatOccurrence`), static `schema: 2` pack publisher, and frontend client integration remain deferred.

### Updated Package Layout (`backend/quran_core/`)

```text
backend/quran_core/
├── admin.py                          # Extended with Phase 2 models + side-by-side Ayah/Token script comparison
├── exceptions.py                     # Added ScriptImportError, ScriptIntegrityError, FontCompatibilityError, SearchProfileError
├── migrations/
│   ├── 0001_initial.py               # Unchanged byte-for-byte (17 Phase 1 models)
│   ├── 0002_phase2_scripts_and_search.py        # Additive Phase 2 migration (7 new models -> 24 total)
│   └── 0003_qpc_v2_glyph_encoding_terminology.py# Additive encoding_kind='page_font_glyph' semantics & constraint
├── models.py                         # 24 models total (25 DB tables incl. quran_core_ayah_audio)
├── safety.py                         # Reused across all Phase 2 mutating management commands
├── services/
│   ├── ayah_text.py                  # NEW: Canonical Ayah assembly, explicit glyph copy isolation, explicit fallback
│   ├── fonts.py                      # NEW: fontTools cmap verification (single-font + 604-page QPC V2 + negative matrix)
│   ├── importer.py                   # Phase 1 foundation importer (unchanged)
│   ├── legacy_compat.py              # Phase 1 legacy reconciliation (unchanged)
│   ├── registry.py                   # Extended with Phase 2 script specs, DK ayah-by-ayah & QPC V2 layout provenance
│   ├── releases.py                   # Extended with pin_script_variant, pin_search_profile, frozen resolve_release_inputs
│   ├── scripts.py                    # NEW: Byte-faithful script importer, exhaustive validator, DK ayah-by-ayah audit
│   ├── search.py                     # NEW: Versioned derived search profiles, explicit activation, 340-query oracle
│   └── validation.py                 # Extended release validation for pinned ScriptVariants & SearchProfileVersions
├── management/commands/
│   ├── import_quran_foundation.py    # Phase 1
│   ├── rehearse_legacy_mapping.py    # Phase 1
│   ├── validate_quran_core.py        # Phase 1
│   ├── import_quran_scripts.py       # NEW Phase 2
│   ├── build_quran_search_profiles.py# NEW Phase 2
│   ├── validate_quran_scripts.py     # NEW Phase 2
│   └── verify_quran_search_parity.py # NEW Phase 2
├── tests.py                          # 22 Phase 1 tests (unchanged)
└── test_phase2.py                    # NEW: 16 Phase 2 test methods (93 total backend tests)
```

---

## 2. Actual Implemented Models (24 Total: 17 Phase 1 + 7 Phase 2)

All 17 Phase 1 models remain intact. Phase 2 adds **7 new models** (bringing the app total to **24 models / 25 database tables** including `quran_core_ayah_audio`):

| Model | Table | Purpose & Key Fields | Constraints, Indexes & Safeguards |
|---|---|---|---|
| `ScriptVariant` | `quran_core_scriptvariant` | Logical script (`code`, NOT globally unique) + immutable `version`, `corpus` (PROTECT), `source_version` (PROTECT), `import_batch` (PROTECT nullable), `display_name`, `encoding_kind` (`unicode` \| `page_font_glyph` \| legacy alias `pua_glyph`), `unicode_policy` (`preserve_raw` \| `preserve_raw_dk_nfd` \| `page_font_bound_glyph`), `token_join_separator`, `end_marker_has_ornament`, `is_canonical_copy_text`, `is_searchable_text`, `validation_status`, `distribution_eligible`, `is_active`, `token_count`, `content_sha256`, `validation_report_json`, `compatible_font_packs` (M2M via `ScriptFontCompatibility`) | `uq_script_variant_corpus_code_version(corpus, code, version)`, `uq_script_variant_corpus_code_source(corpus, code, source_version)`, partial `uq_script_variant_single_active(corpus, code WHERE is_active=True)`; `ck_script_variant_pua_not_copy_or_search` (`encoding_kind='unicode'` OR both copy & search `False`); `ck_script_variant_validated_has_digest`; `distribution_eligible=True` requires `source_version.rights_cleared=True`; single-row & bulk ORM immutability once validated or release-pinned |
| `ScriptFontCompatibility` | `quran_core_scriptfontcompatibility` | Explicit versioned compatibility contract between `script_variant` (PROTECT) and `font_pack` (PROTECT): `compatibility_status`, `cmap_coverage_passed`, `unique_codepoints_checked`, `missing_codepoints_count`, `missing_codepoints_json`, `pages_checked`, `layout_source_version`, `shaping_verified`, `rendering_quality_status`, `rendering_notes`, `distribution_eligible`, `verified_at` | `uq_script_font_compat(script_variant, font_pack)`, `ck_script_font_compat_zero_missing`, `ck_script_font_dist_requires_compat`; explicitly separates cmap coverage from Arabic shaping, rendering quality, encoding compatibility, and redistribution eligibility; locked when pinned in a locked `ContentRelease` |
| `TokenScriptText` | `quran_core_tokenscripttext` | Exact source-backed string per canonical token & script version: `script_variant` (PROTECT), `token` (PROTECT), `text_raw` (`CharField(max_length=64)` — measured max across all 4 QUL WBW scripts is 22 chars / 43 bytes; zero truncation!) | `uq_token_script_variant_token(script_variant, token)`, `ck_token_script_text_nonempty`, composite indexes `idx_tst_script_token(script_variant, token)` & `idx_tst_token_script(token, script_variant)`; cross-corpus validation on save & post-import; immutable once `script_variant` is validated or pinned |
| `SearchProfileVersion` | `quran_core_searchprofileversion` | Immutable versioned build of derived search profiles: `corpus` (PROTECT), `code` (logical, NOT globally unique), `version`, `algorithm_version` (`norm-v1` / `norm-v2`), `source_script_variant` (PROTECT), `includes_legacy_compat`, `legacy_source_sha256`, `normalization_config_json`, `ayah_count`, `profile_sha256`, `validation_status`, `is_active` | `uq_search_profile_ver_corpus_code_ver(corpus, code, version)`, partial `uq_search_profile_single_active(corpus, code WHERE is_active=True)`, `ck_search_profile_validated_has_digest`; refuses non-searchable/PUA scripts; immutable once validated or pinned |
| `AyahSearchProfile` | `quran_core_ayahsearchprofile` | Derived search-only fields per `profile_version` (PROTECT) & `ayah` (PROTECT): `legacy_display_text`, `legacy_plain_text` (legacy compatibility ONLY), `uthmani_words_text`, `uthmani_no_tashkeel`, `uthmani_folded`, `derived_sha256` | `uq_ayah_search_profile_ver_ayah(profile_version, ayah)`, `idx_asp_ver_ayah`, `ck_ayah_search_profile_nonempty`; never authoritative for Quran display; immutable once `profile_version` is validated or pinned |
| `ContentReleaseScriptVariant` | `quran_core_contentreleasescriptvariant` | Frozen `ScriptVariant` release pin: `release` (PROTECT), `script_variant` (PROTECT), `script_code`, `pinned_script_version`, `pinned_content_sha256`, `pinned_source_archive_sha256`, `pinned_distribution_eligible`, `pinned_compatible_fonts_json` | `uq_release_one_version_per_script(release, script_code)`, `uq_release_script_variant_pin(release, script_variant)`; frozen compatible-font snapshot prevents live font-compatibility changes from altering prior releases; locked when release is locked |
| `ContentReleaseSearchProfile` | `quran_core_contentreleasesearchprofile` | Frozen `SearchProfileVersion` release pin: `release` (PROTECT), `search_profile_version` (PROTECT), `profile_code`, `pinned_version`, `pinned_algorithm_version`, `pinned_profile_sha256`, `pinned_script_content_sha256` | `uq_release_one_version_per_search_profile(release, profile_code)`, `uq_release_search_profile_pin(release, search_profile_version)`; locked when release is locked |

### Logical Identity vs. Immutable Version Identity Strategy

- **Scripts:** Logical identity is `(corpus, code)` (e.g. `("hafs-asim-kufi", "qpc_hafs")`). Immutable version identity is `(corpus, code, version)` plus `(corpus, code, source_version)`. Multiple immutable versions coexist indefinitely; at most one row per `(corpus, code)` carries `is_active=True` (enforced by partial unique index `uq_script_variant_single_active`).
- **Search Profiles:** Logical identity is `(corpus, code)` (e.g. `("hafs-asim-kufi", "default-quran-search")`). Immutable version identity is `(corpus, code, version)` binding `algorithm_version` + `source_script_variant` + optional `legacy_source_sha256`. Upgrading the script or changing normalization rules (`norm-v1` → `norm-v2`) produces a new coexisting `SearchProfileVersion` without overwriting earlier versions.

---

## 3. Updated Entity-Relationship Diagram (24 Models)

```mermaid
erDiagram
    SourceResource ||--o{ SourceVersion : "has versions"
    SourceVersion ||--o{ SourceImportBatch : "ingested by"
    SourceImportBatch ||--o{ RawSourceRecord : "append-only evidence"
    SourceResource ||--o{ EditorialCorrection : "scopes"
    SourceVersion ||--o{ EditorialCorrection : "targets"

    QuranCorpus ||--o{ Surah : "114 surahs"
    QuranCorpus ||--o{ Ayah : "6,236 ayahs"
    Surah ||--o{ Ayah : "contains"
    Ayah ||--o{ QuranToken : "83,668 tokens"
    QuranCorpus ||--o{ QuranDivision : "895 divisions"
    QuranDivision }o--|| Ayah : "first_ayah / last_ayah"
    Ayah }o--o{ LegacyAudio : "quran_core_ayah_audio (18,708)"

    QuranCorpus ||--o{ ScriptVariant : "versioned scripts"
    SourceVersion ||--o{ ScriptVariant : "provenance"
    ScriptVariant ||--o{ TokenScriptText : "83,668 per script"
    QuranToken ||--o{ TokenScriptText : "exact text per script"
    ScriptVariant ||--o{ ScriptFontCompatibility : "font checks"
    AssetPack ||--o{ ScriptFontCompatibility : "font pack"
    AssetPack ||--o{ AssetFile : "files"

    QuranCorpus ||--o{ SearchProfileVersion : "versioned search"
    ScriptVariant ||--o{ SearchProfileVersion : "derived from"
    SearchProfileVersion ||--o{ AyahSearchProfile : "6,236 per version"
    Ayah ||--o{ AyahSearchProfile : "derived search"

    QuranCorpus ||--o{ ContentRelease : "immutable releases"
    ContentRelease ||--o{ ContentReleaseSourceVersion : "pins sources"
    ContentRelease ||--o{ ContentReleaseCorrection : "pins corrections"
    ContentRelease ||--o{ ContentReleaseAssetPack : "pins asset packs"
    ContentRelease ||--o{ ContentReleaseScriptVariant : "pins scripts + fonts"
    ContentRelease ||--o{ ContentReleaseSearchProfile : "pins search profiles"
    ScriptVariant ||--o{ ContentReleaseScriptVariant : "pinned in"
    SearchProfileVersion ||--o{ ContentReleaseSearchProfile : "pinned in"
    QuranCorpus ||--o{ ReleaseChannel : "active / previous"
```

---

## 4. Script Ingestion Decisions & Exact Measurements

All four audited QUL WBW scripts plus the Digital Khatt V2 ayah-by-ayah dataset were inspected directly against the verified extracted files:

| Script / Resource | QUL Resource Code | Decision | Persisted Rows | Max Chars / UTF-8 Bytes | Content SHA-256 (SQLite == PG17) | Distribution Eligibility |
|---|---|---|---:|---:|---|---|
| **KFGQPC Hafs WBW** | `qul-kfgqpc-hafs-wbw` (`qpc_hafs`) | **Imported (Active Default)** — flexible reading, canonical copy text, Uthmani search source | `83,668` (`77,432` words + `6,236` end markers) | `22` / `43 B` (`10:53:1`) | `50ba56cc9e3d053e...` (`50ba56cc9e3d053e6049d5b6972461c719816bb747eb6290f3efba159d9dd3fc`) | `False` (`unresolved_gate`, QUL `licence: null`) |
| **Digital Khatt V2 WBW** | `qul-digital-khatt-v2-wbw` (`digital_khatt_v2`) | **Imported (Active Default)** — 1421H printed Mushaf script (Phase 4 target) | `83,668` (`77,432` words + `6,236` end markers) | `21` / `42 B` (`15:22:8`) | `e30fc024de5d0d98...` (`e30fc024de5d0d9816e9c0c14f2df6e4c04763ee4cf7ddd489a2fdd9c3343a9e`) | `False` (`unresolved_gate`, QUL `licence: null`) |
| **QPC V2 Glyph WBW** | `qul-qpc-v2-glyph-wbw` (`qpc_v2_glyph`) | **Imported (Private Research Only)** — 604-page fontTools audit; blocked from copy, search & public release | `83,668` (`77,432` words + `6,236` end markers) | `3` / `9 B` (`84:21:6`) | `92d02ba831ebaff5...` (`92d02ba831ebaff5fbebecb2ad59452ff6aef8e20980098c9a8c100109d83518`) | `False` (**DISABLED** — KFGQPC Test Font + `licence: null`) |
| **Uthmani WBW (`me_quran`)** | `qul-uthmani-wbw` (`uthmani`) | **Provenance Retained Only — NOT Duplicated** (`SourceResource`/`SourceVersion` + `RawSourceRecord` recorded; `0` `TokenScriptText` rows by default; opt-in supported) | `0` (deferred) | `22` / `43 B` (measured) | N/A (not duplicated) | `False` (`unresolved_gate`) |
| **Digital Khatt V2 Ayah-by-Ayah** | `qul-digital-khatt-v2-ayah` | **Provenance Retained — Independent Comparison Evidence** | `0` (audit dataset) | — | Audited across all `6,236` ayahs | `False` (`unresolved_gate`) |

**Why `uthmani` WBW is NOT duplicated into `TokenScriptText` by default:**
1. Tagged `me_quran` on QUL — targets an older `me_quran` font not present in the asset bundle.
2. Fails `fontTools` cmap coverage against **both** cleared fonts (`U+0622` missing in `UthmanicHafs_V22.woff2`; `U+06EA`, `U+06EB`, `U+200F` missing in `DigitalKhattV2.otf`).
3. Inserts `4,362` extra spaces before pause marks and `15` before Sajda marks (`4,577` internal-space tokens vs `209` in `qpc_hafs` and `1` in `digital_khatt_v2`).
4. Shares the exact same `83,668`-token lattice and adds no rendering, copy, or search capability beyond `qpc_hafs` + `digital_khatt_v2` + legacy compatibility strings, while avoiding ~8.5 MiB SQLite / ~19 MiB PostgreSQL redundant storage. Full QUL provenance is retained and `--include-uthmani` opt-in remains available if ever needed.

---

## 5. Exact Unicode Preservation & Digital Khatt Ayah-by-Ayah Audit

Every imported token string across all **251,004** persisted `TokenScriptText` rows (`83,668 × 3`) passed **100% byte-for-byte equality** against the decoded QUL JSON files with **zero** NFC/NFKC normalization, **zero** mark stripping, and **zero** truncation:

| Unicode Metric (Recalculated From Imported Rows) | `qpc_hafs` | `digital_khatt_v2` | `qpc_v2_glyph` |
|---|---:|---:|---:|
| Tokens differing from Unicode NFC (preserved verbatim!) | `23,878` | `35,177` | `0` |
| Tokens differing from Unicode NFKC (preserved verbatim!) | `23,878` | `35,177` | `83,668` |
| Tokens with internal space (`U+0020`) | `209` (`199` Rub + `9` Sajda + `1` lexical `37:130:3`) | `1` (`37:130:3` only) | `0` |
| Canonical token `37:130:3` exact stored string | `'إِلۡ يَاسِينَ'` (single token, `global_token_index=61958`) | `'إِلْ يَاسِينَ'` (single token, NFD hamza + space) | `U+FC51 U+FC52` |
| Combining Hamza Above (`U+0654`) / Below (`U+0655`) | `509` tokens (`509` occ.) | **`16,388`** occ. (`11,300` `U+0654` + `5,088` `U+0655`) across `16,016` tokens | `0` |
| NFD-style decomposed hamza sequences (`ا+ٔ`, `ا+ٕ`, `و+ٔ`, `ي+ٔ`, `ى+ٔ`) | `0` | **`15,615`** sequences across `15,274` tokens (vs `15,715` stripped base-letter diffs vs `qpc_hafs`) | `0` |
| Combining Grapheme Joiner (`U+034F`) occurrences | `0` | **`1`** (preserved verbatim) | `0` |
| Unique code points | `82` | `81` | `188` (`U+FC41..U+FCFC` Arabic Presentation Forms-A) |
| Ayah-end markers (`6,236`) containing `U+06DD` (`۝`) | `0` (`١`..`٢٨٦`) | `6,236` (`۝١`..`۝٢٨٦`) | `0` (page-bound glyph) |

### Digital Khatt V2 WBW Assembly vs. Ayah-by-Ayah Comparison (`6,236` Ayahs) & `15:7` Discrepancy Record

Joining `digital_khatt_v2` WBW tokens with `" "` does **not** reproduce every ayah-by-ayah string byte-for-byte — audited across all `6,236` ayahs (`118.02 ms`):
- **`3,874` ayahs:** Byte-for-byte identical.
- **`2,163` ayahs:** Differ strictly by upstream double spaces (`"  "`) in `digital-khatt-v2` ayah-by-ayah (line-break join artifacts).
- **`61` ayahs:** Differ strictly by Rub separator (`'۞ '` in ayah-by-ayah vs `'۞'` attached to word 1 in WBW).
- **`137` ayahs:** Differ by both Rub separator (`'۞ '` vs `'۞'`) and upstream double spaces.
- **`1` genuine token-spacing difference at `15:7` (BOTH sources preserved verbatim; zero silent mutation):**
  - **Ayah-by-ayah source:** `qul-digital-khatt-v2-ayah@qul-2025-05-27` (`digital-khatt-v2-script-ayah-by-ayah`, `id=1809`) encodes `'لَّوْمَا تَأْتِينَا ...'` without a space between `لَّوْ` and `مَا` (`U+0644 U+0651 U+064E U+0648 U+0652 U+0645 U+064E U+0627`). Preserved verbatim in append-only `RawSourceRecord(record_kind="script_ayah_comparison_discrepancy", external_key="15:7", anomaly_flags=["dk_ayah_vs_wbw_token_spacing_diff", "unresolved_editorial_review_phase4"])`.
  - **Authoritative WBW source used by token-based renderer & ayah assembly:** ALL four QUL WBW scripts (`qul-2025-05-28`: `qpc_hafs`, `uthmani`, `digital_khatt_v2`, and `qpc_v2_glyph`) encode two canonical tokens: `15:7:1` (`global_token_index=35343`, `'لَّوْ'` / `'لَّوۡ'` / `U+FC74`) and `15:7:2` (`global_token_index=35344`, `'مَا'` / `U+FC75`). Token-based assembly joins them via the WBW lattice (`'لَّوْ مَا'`) without silently merging or splitting either upstream source.
  - **Unresolved editorial question (deferred to Phase 4 visual review):** Whether the printed 1421H Madani Mushaf visually joins or narrows spacing between `لَّوْ` and `مَا` at `15:7` will be reviewed during Phase 4 printed-layout verification without mutating stored source tokens.

### QPC V2 Encoding Semantics Clarification (`U+FC41..U+FCFC` Arabic Presentation Forms-A)

QPC V2 glyph strings use **188 code points in `U+FC41..U+FCFC` (Arabic Presentation Forms-A)**, **NOT** the Unicode Private Use Area (`U+E000..U+F8FF`). Accordingly, `qpc_v2_glyph` is registered with explicit `encoding_kind="page_font_glyph"` and `unicode_policy="page_font_bound_glyph"` (a non-semantic, page-font-dependent glyph representation). Copy eligibility, search eligibility, and font compatibility are enforced strictly by `ScriptVariant.encoding_kind` (`is_semantic_unicode` / `is_page_font_glyph`), `is_canonical_copy_text`, and `is_searchable_text` — **never** merely by sniffing Unicode PUA code-point ranges. All 6,236 assembled canonical copy strings are additionally verified to contain zero BMP PUA (`U+E000..U+F8FF`) and zero Arabic Presentation Forms-A (`U+FB50..U+FDFF`) code points.

---

## 6. Font Compatibility Matrix (`fontTools` Verified)

Verified directly on the downloaded font binaries using `fontTools.ttLib.TTFont` (explicitly distinguishing cmap coverage, encoding-kind compatibility, shaping verification, rendering quality, and redistribution eligibility):

| Test Type | Script Variant | Font Pack / Binary | Cmap Coverage | Missing Codepoints | Script/Font Compatibility | Shaping Verified (Cmap != Shaping) | Redistribution Eligible |
|---|---|---|---|---:|---|---|---|
| **Positive** | `qpc_hafs@qul-2025-05-28` | `font-qpc-hafs-uthmanic@22.0.0` (`UthmanicHafs_V22.woff2`) | **PASS** (`82/82`) | **`0`** | **COMPATIBLE** | `False` (prototype sampled only) | `False` (font conditional-cleared; script `unresolved_gate`) |
| **Positive** | `digital_khatt_v2@qul-2025-05-28` | `font-digital-khatt-v2@2025.12.09` (`DigitalKhattV2.otf`) | **PASS** (`81/81`) | **`0`** | **COMPATIBLE** | `False` (prototype verified on Desktop & Android API 31) | `False` (font SIL OFL 1.1 cleared; script `unresolved_gate`) |
| **Positive (Research)** | `qpc_v2_glyph@qul-2025-05-28` | `font-qpc-v2-604-woff2@2024.10.15` (`p1..p604.woff2` via `qpc-v2-15-lines.db`) | **PASS** (`604/604` pages, `83,668` tokens) | **`0`** | **COMPATIBLE (Private Research Only)** | `False` | **`False` (BLOCKED — KFGQPC Test Font + QUL `licence: null`)** |
| **Negative** | `qpc_hafs@qul-2025-05-28` | `font-digital-khatt-v2@2025.12.09` (`DigitalKhattV2.otf`) | **FAIL** | **`5`** (`U+0656`, `U+0657`, `U+065E`, `U+06E4`, `U+06EA`) | **INCOMPATIBLE** | N/A | `False` |
| **Negative** | `digital_khatt_v2@qul-2025-05-28` | `font-qpc-hafs-uthmanic@22.0.0` (`UthmanicHafs_V22.woff2`) | **FAIL** | **`5`** (`U+034F`, `U+08F0`, `U+08F1`, `U+08F2`, `U+08F3`) | **INCOMPATIBLE** | N/A | `False` |
| **Negative** | `qpc_v2_glyph@qul-2025-05-28` | `font-digital-khatt-v2@2025.12.09` (`DigitalKhattV2.otf`) | **FAIL** | **`188`** (`U+FC41..U+FCFC`) | **INCOMPATIBLE** | N/A | `False` |
| **Negative (Cmap != Compat!)** | `qpc_v2_glyph@qul-2025-05-28` | `font-qpc-hafs-uthmanic@22.0.0` (`UthmanicHafs_V22.woff2`) | `PASS` (`188/188` slot collision!) | `0` | **INCOMPATIBLE** (page-bound glyph encoding vs single Unicode font!) | N/A | `False` |
| **Negative (Wrong Page)** | `qpc_v2_glyph` (page-2 tokens) | `p1.woff2` (page-1 font) | **FAIL** | **`8`** (`U+FC65..U+FC6C`) | **INCOMPATIBLE** | N/A | `False` |

> [!IMPORTANT]
> The `qpc_v2_glyph × UthmanicHafs_V22.woff2` negative check provides direct empirical proof that **0 missing cmap code points does NOT prove script/font compatibility or visual fidelity**: both map `U+FC41..U+FCFC`, yet `UthmanicHafs_V22` maps those slots to unrelated Arabic Presentation Forms-A ligatures rather than page-specific QPC V2 words. `ScriptFontCompatibility` enforces encoding-kind compatibility independently of cmap coverage.

---

## 7. Ayah Text Assembly Conventions (`services/ayah_text.py`)

- **Semantic-word-only text:** Joins `token_kind='word'` tokens in `position_in_ayah` order using `script_variant.token_join_separator` (`" "`), excluding `end_marker`.
- **Display text with ayah-end marker:** Appends `end_marker` after semantic words (`qpc_hafs` uses bare Arabic-Indic numerals `١`..`٢٨٦`; `digital_khatt_v2` preserves `U+06DD` ornament `۝١`..`۝٢٨٦`).
- **PUA glyph isolation:** `assemble_ayah_text()` returns `is_pua=True` and `canonical_copy_text=None` by default for `qpc_v2_glyph`. `get_canonical_copy_text()` raises `ScriptIntegrityError` if `allow_pua_fallback=False`, and resolves the corpus's canonical Unicode copy script (`qpc_hafs`) ONLY when `allow_pua_fallback=True`. Verified across all `6,236` ayahs (`0` PUA or presentation-form glyph leaks).
- **No silent mixing:** `resolve_script_variant()` raises `ScriptIntegrityError` by default if a requested script/version is unavailable; fallback occurs only when an explicit `fallback_script_code` is passed by the caller.

---

## 8. Search Profile Architecture & 340/340 Oracle Parity

### Documented Legacy Search Behavior (Preserved Verbatim)

Inspected across `backend/verses/models.py`, `backend/verses/api_views.py`, `backend/verses/querysets.py`, `backend/tools/export_library.py`, `backend/tools/search_oracle.py`, and `frontend/src/lib/search.ts`:
- Legacy stores two Imlaei columns (`verses_verse.verse` and `verses_verse.verse_without_tashkeel`) with **no** query-time Arabic letter folding (`أ`/`إ`/`ا` remain distinct!).
- Modes: `contains` (`icontains`), `prefix` (`startswith`), `suffix` (`endswith`), plus `surah` filter (`q.strip()` optional), `range` (`min..max` on `number_in_quran`), legacy 1405H `page` filter (`1..604`), and legacy `phrase` occurrence filter.
- Ordering: strictly `number_in_quran` ascending (`1..6236`), matching canonical `Ayah.number_in_corpus` ascending 1-to-1.

### Separated Search Profile Layers & Explicit Default Activation Policy

1. **Legacy-Compatible Profile (`search_ayahs_legacy_compat`):** Reads `AyahSearchProfile.legacy_display_text` and `legacy_plain_text` + canonical `Ayah` (`surah_number`, `number_in_corpus`). Preserves **exact** legacy non-folding behavior (`'اياك'` does NOT match `'إياك'`), remaining 100% invariant across algorithm versions (`0` differences across all 6,236 ayahs between `norm-v1` and `norm-v2`).
2. **Versioned Uthmani-Derived Profiles (`search_ayahs_uthmani`):** Derived deterministically from `qpc_hafs` semantic words only (never modifies `TokenScriptText`):
   - **`norm-v1` (Recommended Default — `stability="recommended_default"`):** Composes NFD hamza carriers on derived text only, strips `Mn` marks/ornaments/pause marks/tatweel/CGJ (`U+034F`) for `uthmani_no_tashkeel`, and folds Alef variants (`أ/إ/آ/ٱ→ا`), `ى→ي`, `ة→ه`, `ؤ→و`, `ئ→ي` while **preserving standalone `ء`** (avoids false conflations like `ماء`/`ما` or `سواء`/`سوا`). Auto-activates ONLY on initial build when no active profile exists yet.
   - **`norm-v2` (Experimental Opt-In — `stability="experimental"`):** Identical to `norm-v1` on `legacy_*` and `uthmani_no_tashkeel` (`0` diffs), and additionally strips standalone `ء` in `uthmani_folded` (**differs on `1,996 / 6,236` ayahs**, e.g. `2:6`, `2:8`, `2:9`, `2:13`, `2:14`). **Never silently activates as default:** `build_search_profile_version` defaults `is_active=False` for experimental algorithms and raises `SearchProfileError` if activation is attempted without explicit `allow_experimental_activation=True` (`--allow-experimental-activate`).
3. **Future Semantic / Morphological Search:** Intentionally out of scope for Phase 2.

### Accurate Search Parity Accounting (340-Query Original Oracle Preserved Intact)

> [!NOTE]
> The new Quran Core **does NOT** independently implement all 340 oracle cases, because 44 cases intentionally belong to deferred phases or retired legacy 1405H paging. Legacy 1405H page numbers are **not** imported into `quran_core.Ayah` per the owner's exclusive 1421H edition decision.

| Parity Layer | Scope & Phase Ownership | SQLite (Clean) | SQLite (Upgraded Live DB) | PostgreSQL 17 | Status |
|---|---|---:|---:|---:|---|
| **Canonical `AyahSearchProfile` cases** | **296 cases** (`contains` 120, `prefix` 40, `suffix` 40, `surah` 40, `range` 40, `boundary` 12, `whole surah` 3, `repeated word` 1) — **zero legacy table queries** | **296 / 296** | **296 / 296** (also **296/296** vs live DRF) | **296 / 296** | **PASS** |
| **Legacy-dependent structural cases** | **44 cases**: 43 legacy 1405H `page` cases (intentionally retired; replaced by exclusive 1421H `MushafPage` in **Phase 4** + **Phase 6** integration) + 1 legacy `phrase` case (assigned to **Phase 3** Mutashabihat) | **44 / 44** (via RO legacy copy) | **44 / 44** (via live `verses_*`) | **44 / 44** (via RO legacy copy) | **PASS (Legacy Compat)** |
| **Combined Compatibility Total** | All 340 original oracle cases preserved unchanged | **340 / 340** | **340 / 340** (live DRF **340/340**) | **340 / 340** | **PASS** |
| **Existing Client-Worker Mirror (`search.ts`)** | `frontend/src/lib/search.ts:find()` semantics over canonical profile data + legacy structural index | **340 / 340** | **340 / 340** | **340 / 340** | **PASS** |

---

## 9. Management Commands

All mutating commands enforce `assert_disposable_database()` (verified blocked against original `db.sqlite3` with `exit 1` and unchanged SHA-256):

```bash
cd backend

# 1. Import active Phase 2 scripts (qpc_hafs, digital_khatt_v2, qpc_v2_glyph) + fontTools matrix
DEBLOYED=0 DATABASE_URL='' SQLITE_PATH=/tmp/fathaker_phase2.sqlite3 \
  python manage.py import_quran_scripts \
    --qul-root /path/to/private-qul-workspace \
    --verify-fonts

# 2. Build versioned SearchProfileVersion (norm-v1) with legacy compatibility strings
DEBLOYED=0 DATABASE_URL='' SQLITE_PATH=/tmp/fathaker_phase2.sqlite3 \
  python manage.py build_quran_search_profiles \
    --legacy-sqlite /path/to/readonly_legacy_copy.sqlite3

# 3. Exhaustive token-by-token script validation + DK ayah-by-ayah audit + fontTools matrix
DEBLOYED=0 DATABASE_URL='' SQLITE_PATH=/tmp/fathaker_phase2.sqlite3 \
  python manage.py validate_quran_scripts \
    --qul-root /path/to/private-qul-workspace \
    --compare-dk-ayah \
    --verify-fonts

# 4. Run 340-query ordered search oracle parity check
DEBLOYED=0 DATABASE_URL='' SQLITE_PATH=/tmp/fathaker_phase2.sqlite3 \
  python manage.py verify_quran_search_parity \
    --oracle /path/to/private-oracle.json \
    --legacy-sqlite /path/to/readonly_legacy_copy.sqlite3
```

---

## 10. Verified Acceptance, Storage & Performance Benchmarks

*Methodology: 20 iterations per lookup/search query on local disposable SQLite and disposable Docker PostgreSQL 17 (`postgres:17`), reporting median and p95 latencies. Server database storage is strictly distinct from future client offline pack sizes (`Tier 1 + Tier 2 = 1.17 MiB` Brotli).*

| Verification / Benchmark Metric | Disposable SQLite | Disposable PostgreSQL 17 | Status |
|---|---:|---:|---|
| Full Django test suite (`55` legacy + `22` Phase 1 + `16` Phase 2) | **93 / 93 PASS** (`7.69 s`) | **93 / 93 PASS** (`9.62 s`) | **PASS** |
| Frontend compatibility smoke (`npm run check` & `npm test`) | `0` errors / `0` warnings; **9 / 9 PASS** | N/A | **PASS** |
| Legacy `tools/export_library.py` before vs after Phase 2 upgrade | Byte-identical SHA-256 (`441214733ec69d0d...`, `5,248,753` B) | N/A | **PASS** |
| Legacy `18,708` audio associations preserved | `18,708 / 18,708` (`0` duplicates) | Verified in Phase 1 & suite | **PASS** |
| Cross-DB content SHA-256 equivalence (all 3 scripts + search profile v1) | Identical | Identical (`100%` match) | **PASS** |
| First script import (`qpc_hafs` / `digital_khatt_v2` / `qpc_v2_glyph`, 83,668 rows each) | `3,828 ms` / `3,958 ms` / `3,591 ms` | `4,736 ms` / `4,848 ms` / `4,456 ms` | **PASS** |
| Idempotent repeat import (`noop_idempotent` + full source verification) | `2,343 ms` / `2,479 ms` / `2,088 ms` (`0` duplicates) | `2,489 ms` / `2,416 ms` / `2,217 ms` | **PASS** |
| Search profile build `norm-v1` (6,236 ayahs) / repeat (`noop`) | `699.36 ms` / `429.90 ms` | `774.84 ms` / `noop` | **PASS** |
| Assemble Ayah `2:255` (`qpc_hafs` / `digital_khatt_v2`) median / p95 | `4.77 / 6.97 ms` & `4.72 / 4.85 ms` | `6.14 / 9.40 ms` & `6.68 / 9.33 ms` | **PASS** |
| Assemble Ayah `37:130` (`qpc_hafs`) median / p95 | `1.80 / 1.87 ms` | `2.63 / 3.11 ms` | **PASS** |
| Token all-scripts lookup `2:255:1` median / p95 | `2.39 / 2.80 ms` | `3.09 / 4.03 ms` | **PASS** |
| Legacy-compat search `contains "الرحمن"` median / p95 | `14.71 / 16.41 ms` | `29.60 / 31.54 ms` | **PASS** |
| Uthmani folded search `"الرحمن"` / NFD `"إِيَّاكَ"` / `"ال ياسين"` median | `12.44` / `7.88` / `7.14 ms` | `12.10` / `7.89` / `7.65 ms` | **PASS** |
| Full-corpus 6,236-ayah assembly (`qpc_hafs` / `digital_khatt_v2`) | `1,981 ms` / `2,047 ms` | `2,071 ms` / `2,100 ms` | **PASS** |
| Django Admin `TokenScriptText` changelist (`251,004` rows) | `8` queries (`101.51 ms`) | `8` queries (`119.23 ms`) | **PASS** |
| Django Admin `Ayah 37:130` change view (3-script comparison + search preview) | `12` queries (`150.99 ms`) | `12` queries (`126.26 ms`) | **PASS** |
| Django Admin `QuranToken 37:130:3` change view (3-script codepoints) | `9` queries (`59.66 ms`) | `9` queries (`66.18 ms`) | **PASS** |
| Server DB storage (`quran_core_*`, Phase 1 + 3×83,668 scripts + 1 search profile) | `44.51 MiB` total (`+22.61 MiB` scripts, `+6.32 MiB` search v1) | `88.97 MiB` (`29.42 MiB` heap + `59.14 MiB` indexes; `TokenScriptText` = `54.05 MiB`, `AyahSearchProfile` = `6.15 MiB`) | **MEASURED** |
| Peak Python `tracemalloc` during full-corpus assembly & Admin benchmarks | `127.53 MiB` | `124.79 MiB` | **MEASURED** |

---

## 11. Immutability Boundary, Attribution & Remaining Blockers (Phase 3 Handoff)

- **Raw SQL Immutability Boundary:** As documented in Phase 1, all single-row and bulk ORM operations (`.save()`, `.delete()`, `.update()`, `.bulk_update()`) on validated/pinned `ScriptVariant`, `TokenScriptText`, `ScriptFontCompatibility`, `SearchProfileVersion`, `AyahSearchProfile`, `ContentReleaseScriptVariant`, and `ContentReleaseSearchProfile` are blocked by Django QuerySet/model guards, and raw SQL tampering is caught by `validate_script_variant_integrity()` and `verify_release_reproducibility()`. Engine-specific PostgreSQL `BEFORE UPDATE/DELETE` triggers and restricted DB role grants remain a documented pre-production hardening step.
- **Attribution & Rights Preserved:** Every QUL resource URL, author list, attribution string, copyright notice, and `upstream_licence_field="null"` evidence is persisted in `SourceResource`/`SourceVersion` ready for the future Sources & Credits page. `qpc_v2_glyph` and `font-qpc-v2-604-woff2` remain disabled for public distribution (`distribution_eligible=False` / `distribution_approved=False`); `QCF_SurahHeader_COLOR-Regular` remains `blocked_do_not_ship`.
- **Remaining Blockers (Public Release NOT Authorized):** QUL dataset & QPC V2 font licensing (`licence: null` / `Test Font, KFGQPC`), legacy audio provider rights, Phase 3 Mutashabihat scholarly review (13 discrepancy categories), Phase 4 1421H Mushaf layout/rendering, Phase 5 offline `schema: 2` publisher, Phase 6 product integration, Capacitor CLI `tar` audit, physical Android/iOS testing, and live screen-reader accessibility audits.
- **Readiness for Phase 3 (Mutashabihat Reconstruction — NOT started, awaiting separate authorization):** **READY.**
  - **Phase 3 Scope & Prerequisites:** Reconstruct the Mutashabihat engine on top of Phase 1's verified `83,668` canonical `QuranToken` identities (`77,432` semantic words + `6,236` end markers) and Phase 2's verified `qpc_hafs` & `digital_khatt_v2` `ScriptVariant` / `TokenScriptText` representations, preserving the complete 13-category upstream discrepancy ledger (`mutashabihat_discrepancy_ledger.json`) and all prior editorial decisions:
    1. Immutable Mutashabihat `SourceVersion` & `RawSourceRecord` preservation (`qul-mutashabihat-ul-quran@qul-2024-08-02`).
    2. Token-anchored `MutashabihatPhrase` and `MutashabihatOccurrence` (default `staged`, never auto-approved; `CheckConstraint` requiring non-null canonical tokens for approval).
    3. Exact semantic word-range validation (excluding ayah-end markers; flagging the 6 invalid semantic ranges incl. 4 end-marker hits, 65 source-range disagreements, Phrase 1782 omitted source, and 56 declared-count discrepancies).
    4. Multiple occurrences within a single ayah and overlapping phrase relationships (preserving all 439 overlapping-phrase ayahs with max overlap depth 5).
    5. Reversible `EditorialCorrection` review workflows without mutating `RawSourceRecord`.
    6. Deterministic publication eligibility (computed-only counts, `>= 2` approved distinct occurrences per phrase, exact-duplicate deduplication on publish such as Phrase 75 @ `16:28`).
    7. Source-backed token highlighting and legacy-versus-canonical comparison.
