# Fathaker V2 — Quran Core Phase 1 Foundation

**Status:** Phase 1 Foundation **COMPLETE** — **Owner accepted for continued private development** (GitHub checkpoint on `origin/v2`).
**Branch:** `v2` (starting checkpoint `6659a761a0f4ebd72f931e599b941926a911f5e5`).
**Next Phase (not started):** Phase 2 — **Quran Scripts and Search** (awaiting separate authorization).
**Public release / deployment:** **NOT AUTHORIZED** (local disposable SQLite and PostgreSQL 17 verification only; production `main` untouched).

---

## 1. Application Boundary and Rationale

Phase 1 introduces an isolated Django application `backend/quran_core/` registered in `backend/fathaker/settings.py` (`INSTALLED_APPS`) alongside the existing `verses`, `radio`, and `core` apps.

- **Additive isolation:** Existing `verses` models (`verses.Surah`, `verses.Verse`, `verses.Audio`, `verses.Phrase`, `verses.PhraseOccurrence`), all 29 prior migration files, public `/verses/` routes, DRF APIs, serializers, and `backend/tools/export_library.py` remain **100% untouched**.
- **Cross-app Audio reuse without duplication:** `quran_core.Ayah.audio` is a `ManyToManyField("verses.Audio", related_name="canonical_ayahs")` whose join table (`quran_core_ayah_audio`) is owned strictly by `quran_core`'s initial migration. Zero `verses` migrations are created or modified, and zero `verses.Audio` rows are duplicated.
- **No legacy 1405H page column:** Per approved owner decision, `quran_core.Ayah` deliberately omits any legacy 1405H `page` or redirect field. Printed Mushaf page numbers belong exclusively to the shared 1421H Madani layout architecture deferred to Phase 4.

### Actual Package Layout

```text
backend/quran_core/
├── __init__.py
├── admin.py                          # Read-only provenance, bounded-query changelists, locked-release guards
├── apps.py
├── exceptions.py                     # Domain & safety exceptions
├── migrations/
│   ├── __init__.py
│   └── 0001_initial.py               # Single additive initial migration (17 models, 18 tables incl. M2M)
├── models.py                         # 17 foundational models with DB constraints & immutability guards
├── safety.py                         # Hard blocks against repository db.sqlite3, PRODUCTION, non-local PG
├── services/
│   ├── __init__.py
│   ├── importer.py                   # Deterministic, transactional, idempotent foundation importer
│   ├── legacy_compat.py              # Read-only & live 1-to-1 legacy Verse/Surah/Audio reconciliation
│   ├── registry.py                   # QUL & asset attribution/rights metadata registry
│   ├── releases.py                   # Pinning, lifecycle transitions, reproducibility, channel/manifest rollback
│   └── validation.py                 # Exhaustive cross-table & cross-corpus invariant validator
├── management/commands/
│   ├── import_quran_foundation.py
│   ├── rehearse_legacy_mapping.py
│   └── validate_quran_core.py
└── tests.py                          # 22 new test methods across 6 test classes (77 total backend tests)
```

---

## 2. Implemented Models (17 Models, 18 Database Tables)

Every model uses an independent surrogate `BigAutoField` primary key (`id`). Natural Quran identifiers are scoped to `QuranCorpus` via composite unique constraints so future riwayat can coexist with zero schema changes.

### A. Source Provenance, Attribution & Editorial Ledger (5 Models)

| Model | Table | Key Fields | Constraints & Indexes | Immutability / Policy |
|---|---|---|---|---|
| `SourceResource` | `quran_core_sourceresource` | `code` (unique slug), `provider`, `display_name`, `official_url`, `resource_kind` (7 distinct licensing classes), `default_authors`, `description`, `created_at` | `UNIQUE(code)`, index on `resource_kind` | Logical upstream registry entry |
| `SourceVersion` | `quran_core_sourceversion` | `resource` (PROTECT), `version_label`, `upstream_updated_on`, `archive_filename`, `archive_sha256`, `extracted_filename`, `extracted_sha256`, `original_authors`, `required_attribution`, `copyright_notice`, `license_name`, `license_url`, `upstream_licence_field`, `license_evidence`, `rights_status`, `rights_cleared`, `created_at` | `uq_source_version_resource_label(resource, version_label)`, `uq_source_version_resource_sha(resource, archive_sha256)`, `ck_source_version_rights_clearance_evidence` (forbids `rights_cleared=True` unless status is clearable AND `license_evidence` is non-empty) | Multiple versions coexist; provenance fields immutable after creation |
| `SourceImportBatch` | `quran_core_sourceimportbatch` | `slug` (unique), `run_id` (indexed), `source_version` (PROTECT), `importer_name`, `status` (`staged`/`validated`/`blocked`/`retired`), `summary_counts` JSON, `validation_errors` JSON, `report_json` JSON, `imported_by`, `imported_at` | `UNIQUE(slug)`, indexes on `run_id`, `status` | `slug` & `source_version` immutable; read-only in Admin |
| `RawSourceRecord` | `quran_core_rawsourcerecord` | `import_batch` (PROTECT), `record_kind`, `external_key` (indexed), `payload_json` JSON, `raw_payload_sha256`, `anomaly_flags` JSON, `created_at` | `idx_raw_batch_kind_key(import_batch, record_kind, external_key)` | Strictly append-only: `save()` updates, `delete()`, and queryset bulk `.update()`/`.delete()` all raise `ImmutableRecordError` |
| `EditorialCorrection` | `quran_core_editorialcorrection` | `source_resource` (PROTECT), `source_version` (PROTECT), `target_entity`, `target_key`, `revision_number`, `original_value_json`, `action`, `replacement_value_json`, `reason`, `supporting_evidence`, `reviewer_id`, `review_status`, `reviewed_at`, `supersedes` (self PROTECT), `created_at` | `uq_correction_ver_target_rev(source_version, target_entity, target_key, revision_number)`, `ck_correction_rev_gte_1` | Never modifies `RawSourceRecord`; evidence fields immutable after creation (create revision via `supersedes`) |

### B. Canonical Quran Identity (5 Models)

| Model | Table | Key Fields | Constraints & Indexes | Notes |
|---|---|---|---|---|
| `QuranCorpus` | `quran_core_qurancorpus` | `code` (unique slug), `name_arabic`, `name_english`, `riwayah`, `counting_tradition`, `expected_surah_count`, `expected_ayah_count`, `expected_token_count`, `expected_semantic_word_count`, `is_default`, `created_at` | `uq_corpus_single_default` (partial unique `is_default=True`), count check constraints | Phase 1 populates ONLY `hafs-asim-kufi` |
| `Surah` | `quran_core_surah` | `corpus` (PROTECT), `surah_number`, `legacy_surah_id` (nullable), `name_arabic`, `name_arabic_tashkeel`, `name_without_tashkeel`, `name_simple`, `name_transliterated`, `revelation_place`, `revelation_order`, `verses_count`, `bismillah_pre`, `source_version` (PROTECT) | `uq_surah_corpus_num(corpus, surah_number)`, `uq_surah_corpus_rev_order(corpus, revelation_order)`, partial `uq_surah_legacy_id`, range & place `CheckConstraint`s | 114 rows for Hafs |
| `Ayah` | `quran_core_ayah` | `corpus` (PROTECT), `surah` (PROTECT), `number_in_surah`, `number_in_corpus`, `verse_key`, `legacy_verse_pk` (nullable), `legacy_verse_id` (nullable), `semantic_words_count`, `juz_number`, `hizb_number`, `rub_number`, `manzil_number`, `ruku_number`, `sajda_number` (nullable), `sajda_type`, `source_version` (PROTECT), `audio` M2M -> `verses.Audio` (`quran_core_ayah_audio`) | `uq_ayah_corpus_key(corpus, verse_key)`, `uq_ayah_corpus_seq(corpus, number_in_corpus)`, `uq_ayah_surah_num(surah, number_in_surah)`, partial uniques `uq_ayah_legacy_verse_pk`, `uq_ayah_legacy_verse_id`, `uq_ayah_corpus_sajda`; `ck_ayah_sajda_pair`; composite indexes `(corpus, surah, number_in_surah)`, `(corpus, juz_number)`, `(corpus, rub_number)` | 6,236 rows for Hafs; **no 1405H page column**; `15:49` has `rub_number=106` |
| `QuranToken` | `quran_core_qurantoken` | `corpus` (PROTECT), `ayah` (PROTECT), `global_token_index`, `position_in_ayah`, `location`, `token_kind` (`word` \| `end_marker`), `source_version` (PROTECT) | `uq_token_corpus_global_idx(corpus, global_token_index)`, `uq_token_corpus_loc(corpus, location)`, `uq_token_ayah_pos(ayah, position_in_ayah)`, partial `uq_token_one_end_marker_per_ayah(ayah WHERE token_kind='end_marker')`, `ck_token_kind_valid`, `idx_token_ayah_kind_pos` | 83,668 rows = 77,432 semantic words + 6,236 end markers |
| `QuranDivision` | `quran_core_qurandivision` | `corpus` (PROTECT), `division_type` (`juz`/`hizb`/`rub`/`manzil`/`ruku`), `number`, `surah_relative_number` (nullable), `first_ayah` (PROTECT), `last_ayah` (PROTECT), `verses_count`, `source_version` (PROTECT) | `uq_div_corpus_type_num(corpus, division_type, number)`, type & range `CheckConstraint`s | 895 rows (30 Juz, 60 Hizb, 240 Rub, 7 Manzil, 558 Ruku) |

### C. Asset Registry & Immutable Publication Foundation (7 Models)

| Model | Table | Key Fields | Constraints & Immutability |
|---|---|---|---|
| `AssetPack` | `quran_core_assetpack` | `code` (NOT globally unique!), `version`, `display_name`, `pack_tier`, `asset_kind`, `file_count`, `total_raw_bytes`, `total_transfer_bytes`, `manifest_sha256`, `source_version` (PROTECT), `distribution_approved`, `created_at` | `uq_asset_pack_code_version(code, version)` enables multi-version coexistence; `distribution_approved=True` requires `source_version.rights_cleared=True`; locked once pinned by a locked release |
| `AssetFile` | `quran_core_assetfile` | `pack` (CASCADE), `relative_path`, `media_type`, `byte_length`, `sha256` | `uq_asset_pack_path(pack, relative_path)`; mutations & deletes blocked when `pack` is pinned by a locked release |
| `ContentRelease` | `quran_core_contentrelease` | `release_id` (unique slug), `schema_version` (default `2`), `corpus` (PROTECT), `status` (`draft`/`validated`/`approved`/`published`/`superseded`/`rolled_back`), `input_manifest_json`, `manifest_sha256`, `validation_report_json`, `predecessor` (self PROTECT), `restored_from` (self PROTECT), `created_at`, `published_at` | Guarded lifecycle transitions; `ck_release_published_has_manifest`; once locked (`published`/`superseded`/`rolled_back`), fields & pins are strictly immutable and deletion raises `ImmutableRecordError` |
| `ContentReleaseSourceVersion` | `quran_core_contentreleasesourceversion` | `release` (PROTECT), `source_version` (PROTECT), `source_resource` (PROTECT), frozen `pinned_archive_sha256`, `pinned_extracted_sha256`, `pinned_rights_status`, `pinned_rights_cleared`, `pinned_at` | `uq_release_one_version_per_resource(release, source_resource)`, `uq_release_source_version_pin`; locked when release is locked |
| `ContentReleaseCorrection` | `quran_core_contentreleasecorrection` | `release` (PROTECT), `correction` (PROTECT), frozen `pinned_review_status`, `pinned_reviewer_id`, `pinned_payload_sha256`, `pinned_snapshot_json`, `pinned_at` | `uq_release_correction_pin(release, correction)`, `ck_release_correction_must_be_approved`; isolates published releases from subsequent `EditorialCorrection` status edits |
| `ContentReleaseAssetPack` | `quran_core_contentreleaseassetpack` | `release` (PROTECT), `asset_pack` (PROTECT), `pack_code`, frozen `pinned_pack_version`, `pinned_manifest_sha256`, `pinned_distribution_approved`, `pinned_at` | `uq_release_one_version_per_pack(release, pack_code)`, `uq_release_asset_pack_pin`; locked when release is locked |
| `ReleaseChannel` | `quran_core_releasechannel` | `code` (unique slug), `corpus` (PROTECT), `active_release` (PROTECT nullable), `previous_release` (PROTECT nullable), `updated_by`, `change_reason`, `updated_at` | Enables instant zero-reimport channel rollback without mutating published releases |

---

## 3. Actual Phase 1 Entity-Relationship Diagram (ERD)

```mermaid
erDiagram
    SourceResource ||--o{ SourceVersion : "has versions"
    SourceVersion ||--o{ SourceImportBatch : "ingested by"
    SourceImportBatch ||--o{ RawSourceRecord : "preserves raw evidence"
    SourceResource ||--o{ EditorialCorrection : "scopes overrides"
    SourceVersion ||--o{ EditorialCorrection : "targets snapshot"

    QuranCorpus ||--o{ Surah : "scopes (114)"
    QuranCorpus ||--o{ Ayah : "scopes (6,236)"
    Surah ||--o{ Ayah : "contains"
    Ayah ||--o{ QuranToken : "ordered tokens (83,668)"
    QuranCorpus ||--o{ QuranDivision : "divisions (895)"
    QuranDivision }o--|| Ayah : "first_ayah / last_ayah"
    Ayah }o--o{ LegacyAudio : "quran_core_ayah_audio -> verses.Audio (18,708)"

    SourceVersion ||--o{ Surah : "provenance"
    SourceVersion ||--o{ Ayah : "provenance"
    SourceVersion ||--o{ QuranToken : "provenance"
    SourceVersion ||--o{ QuranDivision : "provenance"
    SourceVersion ||--o{ AssetPack : "provenance"

    AssetPack ||--o{ AssetFile : "contains files"
    QuranCorpus ||--o{ ContentRelease : "publishes"
    ContentRelease ||--o{ ContentReleaseSourceVersion : "pins versions"
    SourceVersion ||--o{ ContentReleaseSourceVersion : "pinned in"
    ContentRelease ||--o{ ContentReleaseCorrection : "pins frozen snapshots"
    EditorialCorrection ||--o{ ContentReleaseCorrection : "pinned in"
    ContentRelease ||--o{ ContentReleaseAssetPack : "pins asset packs"
    AssetPack ||--o{ ContentReleaseAssetPack : "pinned in"
    QuranCorpus ||--o{ ReleaseChannel : "channels"
    ContentRelease ||--o{ ReleaseChannel : "active / previous"
```

---

## 4. Source Versioning, Validation & Database Safety

- **Logical + Version Identity Strategy:** Logical resources (`SourceResource.code`, `AssetPack.code`) never prevent version coexistence; immutable versions are keyed by `(resource, version_label)` + `(resource, archive_sha256)` on `SourceVersion` and `(code, version)` on `AssetPack`. Phases 2–4 will apply the same `(code, version)` convention to `ScriptVariant`, `RenderProfile`, and `MushafLayoutVersion`.
- **Database Safety Guards (`quran_core/safety.py`):** Every mutating management command calls `assert_disposable_database()` before touching the database. It hard-blocks `PRODUCTION=True`, `db.sqlite3`, `db_backup.sqlite3`, any SQLite file inside the Git checkout, read-only source copies matching the protected DB SHA-256, and any non-loopback PostgreSQL host.
- **Cross-Table Validation (`quran_core/services/validation.py`):** Runs inside the atomic import transaction and via `manage.py validate_quran_core`. Detects cross-corpus FK mismatches even after `bulk_create`, validates contiguous `1..N` sequences, exact `semantic_words_count` vs `word` token counts, exact single `end_marker` at `semantic_words_count + 1`, exact non-overlapping division partitions, Rub 106 at `15:49..15:99`, and 15 Sajdas.
- **No Silent Correction (`37:130` Anomaly Evidence):** In QUL `quran-metadata-ayah.json`, Ayah `37:130` (`سَلَٰمٌ عَلَىٰٓ إِلۡ يَاسِينَ ١٣٠`) declares `words_count: 4` while all 4 QUL WBW lattices encode `إِلۡ يَاسِينَ` as one canonical token (`37:130:3`, global index `61958`), giving `3` semantic words + `1` end marker (`77,432` total semantic words across the Quran). The importer derives `Ayah.semantic_words_count` strictly from the verified WBW lattice without whitespace splitting, rejects any unexplained mismatch, and preserves the verbatim upstream `37:130` JSON record in `RawSourceRecord` with `anomaly_flags=["upstream_ayah_words_count_mismatch_wbw"]`.
- **Resolved Release Input Reproducibility (`services/releases.py:resolve_release_inputs`):** Downstream consumers resolve a release's effective inputs (`sources`, `effective_corrections`, `asset_packs`) strictly from the frozen pin rows (`ContentReleaseSourceVersion`, `ContentReleaseCorrection.pinned_snapshot_json`, `ContentReleaseAssetPack`) rather than live mutable rows. Changing a live `EditorialCorrection.review_status` (e.g., `approved -> reverted`), `SourceVersion.rights_cleared`, or `AssetPack.distribution_approved` after publication cannot alter either the resolved input values or the manifest SHA-256 of an earlier published release.

### Immutability Enforcement Boundary: Database-Level vs. ORM/Service-Level Guarantees

| Protection Layer | Enforced Guarantees | Known Limitations |
|---|---|---|
| **Database DDL (SQLite & PostgreSQL 17)** | All `UNIQUE` and partial `UNIQUE` constraints (corpus-scoped natural keys, `(resource, version_label)`, `(resource, archive_sha256)`, `(code, version)` on `AssetPack`, single `end_marker` per Ayah, single version per resource/pack per release); all `CHECK` constraints (non-empty digests/versions, `rights_cleared=True` requires clearable `rights_status` + non-empty `license_evidence`, `pinned_review_status='approved'`, published release requires `manifest_sha256` + `published_at`, valid token kinds/positions/sajda pairs); `ON DELETE RESTRICT` / Django `PROTECT` FKs preventing cascading deletion of referenced provenance, pinned releases, or canonical Quran rows. | Ordinary SQLite/PostgreSQL DDL constraints do not enforce cross-table corpus equality or block raw SQL `UPDATE`/`DELETE` statements against append-only rows. |
| **Django ORM / Custom QuerySets / Services / Admin** | Custom `QuerySet`/manager guards on `RawSourceRecord`, `SourceVersion`, `SourceImportBatch`, `EditorialCorrection`, `AssetPack`, `AssetFile`, `ContentRelease`, `ContentReleaseSourceVersion`, `ContentReleaseCorrection`, and `ContentReleaseAssetPack` block single-row `.save()`/`.delete()`, bulk `.update()`/`.bulk_update()`/`.delete()`, M2M `.clear()`/`.remove()`, and pinned-pack cascading `AssetFile` deletion; `validate_corpus_integrity()` and `validate_release_integrity()` enforce all cross-table/cross-corpus invariants; Django Admin hides add/change/delete controls on immutable records and locked releases. | Bypassable by direct raw SQL (`cursor.execute()`, `psql`, or `sqlite3` CLI with write privileges). Phase 1 intentionally avoids engine-specific DB triggers to stay portable across SQLite and PostgreSQL; if defense-in-depth against raw SQL writes is required before production cutover, PostgreSQL `BEFORE UPDATE/DELETE` triggers and restricted DB role grants (`REVOKE UPDATE, DELETE`) can be added in a later hardening migration. |

---

## 5. Management Commands & Usage Examples

Always target an explicit disposable database outside the Git checkout:

```bash
cd backend

# 1. Clean disposable SQLite install + deterministic Phase 1 import + rights/asset catalog
DEBLOYED=0 DATABASE_URL='' SQLITE_PATH=/tmp/fathaker_phase1.sqlite3 \
  python manage.py migrate --noinput

DEBLOYED=0 DATABASE_URL='' SQLITE_PATH=/tmp/fathaker_phase1.sqlite3 \
  python manage.py import_quran_foundation \
    --qul-root /path/to/private-qul-workspace \
    --register-asset-catalog

# 2. Exhaustive canonical validation (plus optional legacy check)
DEBLOYED=0 DATABASE_URL='' SQLITE_PATH=/tmp/fathaker_phase1.sqlite3 \
  python manage.py validate_quran_core

# 3. Rehearse legacy mapping read-only (or --sync-audio on a disposable upgraded DB copy)
DEBLOYED=0 DATABASE_URL='' SQLITE_PATH=/tmp/fathaker_phase1.sqlite3 \
  python manage.py rehearse_legacy_mapping \
    --legacy-sqlite /path/to/readonly_legacy_copy.sqlite3
```

---

## 6. Verified Acceptance Results (SQLite & PostgreSQL 17)

| Verification Gate | Disposable SQLite | Disposable PostgreSQL 17 | Status |
|---|---|---|---|
| Full Django test suite (55 legacy + 22 new `quran_core`) | 77 / 77 PASS (`5.98 s`) | 77 / 77 PASS (`7.48 s`) | **PASS** |
| Additive migration onto legacy schema (`quran_core.0001_initial`) | Applied cleanly; 29 prior migrations byte-identical | Applied cleanly; 18,708 legacy links preserved | **PASS** |
| Canonical counts (`QuranCorpus` / `Surah` / `Ayah` / `QuranToken`) | `1` / `114` / `6,236` / `83,668` (`77,432` words + `6,236` end markers) | Identical (`sqlite_pg_equivalent = true`) | **PASS** |
| Structural divisions (`Juz` / `Hizb` / `Rub` / `Manzil` / `Ruku` / `Sajda`) | `30` / `60` / `240` / `7` / `558` (`895` rows) + `15` Sajdas | Identical (`Rub 106` at `15:49..15:99`) | **PASS** |
| Legacy Ayah & Audio compatibility (`verses_verse_audio` -> `quran_core_ayah_audio`) | `114/114` Surahs, `6,236/6,236` Ayahs, `18,708/18,708` Audio links (`0` duplicated `Audio` rows) | `114/114` Surahs, `6,236/6,236` Ayahs, `18,708/18,708` Audio links (`0` duplicated) | **PASS** |
| Legacy `15:49` untouched during Phase 1 | Legacy `S15V49.the_quarter = 105`; Canonical `15:49.rub_number = 106` | Identical | **PASS** |
| Legacy `tools/export_library.py` before vs after upgrade | Byte-identical SHA-256 `441214733ec69d0d0ba23abca9d62f28d212ac79dc74bccbcc81eb45b3f99731` (`5,248,753` B) | N/A (SQLite exporter) | **PASS** |
| DB Safety Guard against original `db.sqlite3` | Blocked (`exit 1`); SHA-256 unchanged (`2e2eb2d1...`) | Non-local host blocked in unit tests | **PASS** |

### Measured Storage & Performance (Server DB Only — Distinct From Client Offline Packs)

| Metric | Disposable SQLite | Disposable PostgreSQL 17 |
|---|---:|---:|
| First full foundation import (`83,668` tokens + `895` divisions + validation) | `2,947.87 ms` | `4,786.88 ms` |
| Idempotent repeat import (`noop_idempotent`) | `627.55 ms` | `645.61 ms` |
| Exhaustive post-import validation (`validate_quran_core`) | `252.40 ms` | `241.22 ms` |
| Lookup `Ayah` by `verse_key="2:255"` (median / p95) | `1.41 ms` / `3.54 ms` | `1.79 ms` / `4.30 ms` |
| Lookup `Ayah` by `legacy_verse_pk="S2V255"` (median) | `0.74 ms` | `0.98 ms` |
| Load all 51 tokens of `2:255` (median) | `11.17 ms` | `4.57 ms` |
| Lookup single token `2:255:1` (median) | `0.78 ms` | `1.16 ms` |
| Django Admin `QuranToken` changelist (`83,668` rows) | `5` queries (`152.37 ms`) | `5` queries (`127.20 ms`) |
| `quran_core_*` storage footprint (tables + indexes) | `14,159,872 B` (`13.50 MiB` delta) | `29,392,896 B` (`28.03 MiB`; tables `7.66 MiB` + indexes `20.16 MiB`) |
| Python `tracemalloc` peak during lookup/admin benchmark | `16.20 MiB` | `10.70 MiB` |

---

## 7. Deviations from Pre-Approval Spec & Rationale

1. **`AssetPack.code` uniqueness relaxed to `UNIQUE(code, version)`:** Per Phase 1 versioning requirements (Section 7), the pre-approval draft had `code = SlugField(unique=True)` which prevented version coexistence; corrected to composite `uq_asset_pack_code_version`.
2. **4 explicit release-pinning & channel models added (`ContentReleaseSourceVersion`, `ContentReleaseCorrection`, `ContentReleaseAssetPack`, `ReleaseChannel`):** Replaces bare `ManyToManyField`s from the conceptual draft so published releases store frozen checksums and frozen correction JSON snapshots, guaranteeing later `EditorialCorrection` status transitions cannot alter published releases and enabling instant zero-reimport rollback.
3. **`Ayah.sajda_type` includes `"required"` alongside `"optional"`, `"recommended"`, `"obligatory"`:** Preserves QUL `quran-metadata-sajda.json`'s verbatim `"required"` value without silent remapping.
4. **Deferred Phase 2–5 models intentionally omitted:** `ScriptVariant`, `TokenScriptText`, `AyahSearchProfile`, `MutashabihatPhrase`, `MutashabihatOccurrence`, `MushafEdition`, `MushafLayoutVersion`, `MushafPage`, `MushafLine`, and `RenderProfile` are NOT created in Phase 1 (zero broken placeholder foreign keys).

---

## 8. Remaining Blockers & Phase 2 Readiness

- **Phase 1 Closure & Phase 2 Readiness:** Phase 1 Foundation is **COMPLETE** and **owner-accepted for continued private development** (`origin/v2` checkpoint). **Phase 2 scope: Quran Scripts and Search** (`ScriptVariant`, `TokenScriptText`, `AyahSearchProfile`, byte-faithful script ingestion preserving Digital Khatt V2's 15,715 NFD-style hamzas, `fontTools` 0-missing-glyph matrix, and 340/340 DRF search oracle parity). Do **not** begin Phase 2 until separately authorized.
- **Licensing & Rights Blockers (Public Release NOT Authorized):** QUL datasets (`licence: null`) and QPC V2 604-page fonts (`Test Font, KFGQPC`) remain `rights_cleared=False` / `distribution_approved=False`. `QCF_SurahHeader_COLOR-Regular` remains `blocked_do_not_ship`. Legacy audio-provider redistribution rights remain open.
- **Editorial Blockers (Deferred to Phase 3):** All 13 Mutashabihat discrepancy categories (6 invalid semantic ranges including 4 end-marker hits, 65 source-range disagreements, Phrase 1782 omitted source, 56 declared-count discrepancies totaling 125 occurrences, 68 low-overlap cases, 66 likely morphological variations, 2 ambiguous zero-overlap cases, exact duplicates, 439 overlapping-phrase ayahs with max depth 5) remain preserved untouched for Phase 3 scholarly adjudication.
- **Security, Accessibility & Platform Release Blockers:** Capacitor CLI archive-extraction (`tar`) build dependency audit, physical Android & iOS device qualification, live screen-reader accessibility audits (TalkBack/VoiceOver/NVDA), raw-SQL DB-level immutability triggers (if required before production cutover), and production deployment authorization all remain **OPEN / BLOCKED**.
