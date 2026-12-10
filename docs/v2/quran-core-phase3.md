# Fathaker V2 — Quran Core Phase 3: Mutashabihat Reconstruction

**Status:** Phase 3 — Mutashabihat Reconstruction **IMPLEMENTED (Awaiting Owner Review)** — local private development on branch `v2` (starting checkpoint `bc010c0ee7982ae9e5c3591ccc9a74ea82546cba`).
**Next Phase (NOT started):** Phase 4 — **New Mushaf Reader (Exclusive 1421H)** (awaiting separate owner authorization).
**Public release / deployment:** **NOT AUTHORIZED** (0 approved/public-eligible Mutashabihat relationships pending scholarly review; QUL dataset licensing `licence: null` remains unresolved; production `main` untouched).

---

## 1. Implementation Summary & Scope Boundaries

Phase 3 reconstructs the Mutashabihat engine additively inside `backend/quran_core/` on top of Phase 1's verified canonical `QuranToken` lattice (`83,668` tokens = `77,432` semantic words + `6,236` ayah-end markers) and Phase 2's verified byte-faithful `ScriptVariant` / `TokenScriptText` representations (`251,004` rows).

- **Strictly additive isolation:** All 32 prior migration files (`core`, `radio`, `verses`, and `quran_core.0001..0003`) remain **byte-identical**. One additive Phase 3 migration is added: `0004_phase3_mutashabihat.py` (`24` -> **`27` models / `28` database tables** including `quran_core_ayah_audio`).
- **Legacy application preserved:** Existing `verses` models (`verses.Phrase`, `verses.PhraseOccurrence`), public `/verses/` routes, DRF APIs, `backend/tools/export_library.py` output (`SHA-256 441214733ec69d0d0ba23abca9d62f28d212ac79dc74bccbcc81eb45b3f99731`), all `18,708` legacy audio links, and the production SvelteKit frontend remain untouched.
- **No silent mutations or auto-approvals:** Newly imported Mutashabihat rows default to `staged` (`693` phrases / `3,424` occurrences), `needs_review` (`116` phrases / `133` occurrences), or `blocked` (`5` OOB phrases / `1` OOB occurrence) — **`0` phrases and `0` occurrences are auto-approved**.
- **Deferred Phases 4–6 untouched:** Printed 1421H Mushaf layout (`MushafEdition`, `MushafLayoutVersion`, `MushafPage`, `MushafLine`, `RenderProfile`), static `schema: 2` publisher, and frontend reader integration remain deferred.

### Updated Package Layout (`backend/quran_core/`)

```text
backend/quran_core/
├── admin.py                                        # Extended with MutashabihatPhrase/Occurrence review workflow & confirmation actions
├── exceptions.py                                   # Added MutashabihatImportError, MutashabihatIntegrityError, EditorialWorkflowError
├── migrations/
│   ├── 0001_initial.py                             # Unchanged byte-for-byte
│   ├── 0002_phase2_scripts_and_search.py           # Unchanged byte-for-byte
│   ├── 0003_qpc_v2_glyph_encoding_terminology.py   # Unchanged byte-for-byte
│   └── 0004_phase3_mutashabihat.py                 # NEW additive Phase 3 migration (+3 models -> 27 total)
├── models.py                                       # 27 models total (28 DB tables)
├── services/
│   ├── ayah_text.py                                # Optimized token-ID index-seek assembly
│   ├── mutashabihat_import.py                      # NEW: Transactional, idempotent QUL Mutashabihat importer
│   ├── mutashabihat_validation.py                  # NEW: Cross-table validator & auditable discrepancy reconciliation ledger
│   ├── mutashabihat_editorial.py                   # NEW: Explicit scholarly workflow, EditorialCorrection revisions & supersession
│   ├── mutashabihat_queries.py                     # NEW: Canonical queries, reverse index, highlighting contract, legacy comparison & phrase search
│   ├── registry.py                                 # Updated qul-mutashabihat-ul-quran provenance paths & rights notes
│   ├── releases.py                                 # Extended with build_public_mutashabihat_snapshot, pin_mutashabihat_snapshot, frozen resolution
│   └── validation.py                               # Extended validate_release_integrity for pinned Mutashabihat snapshots
├── templates/admin/quran_core/
│   └── mutashabihat_action_confirm.html            # NEW: Confirmation-gated Django Admin editorial action form
├── management/commands/
│   ├── import_mutashabihat_core.py                 # NEW Phase 3
│   ├── validate_mutashabihat_core.py               # NEW Phase 3
│   ├── audit_mutashabihat_core.py                  # NEW Phase 3
│   ├── compare_mutashabihat_legacy.py              # NEW Phase 3
│   └── verify_mutashabihat_search_parity.py        # NEW Phase 3
└── test_phase3.py                                  # NEW: 10 comprehensive Phase 3 tests (103 total backend tests)
```

---

## 2. Actual Implemented Models (27 Total: 17 Phase 1 + 7 Phase 2 + 3 Phase 3)

| Model | Table | Key Fields & Public Identity | Constraints, Indexes & Immutability Guards |
|---|---|---|---|
| `MutashabihatPhrase` | `quran_core_mutashabihatphrase` | `corpus` (PROTECT), `source_version` (PROTECT), `import_batch` (PROTECT), `raw_source_record` (PROTECT nullable), `external_phrase_id`, `source_ayah` (PROTECT), immutable `original_source_word_from/to`, effective `source_word_from/to`, `source_start_token` / `source_end_token` (PROTECT nullable), `source_range_valid`, upstream declared counters (`upstream_declared_*`), derived counters (`raw_*`, `normalized_*`, `approved_*`), discrepancy flags (`source_in_exported_occurrences`, `source_in_phrase_verses_index`, `has_source_range_disagreement`, `source_range_disagreement_kind`, `has_declared_count_gap`, `declared_count_gap`, `has_duplicate_occurrences`, `anomaly_flags`), `review_status`, `reviewed_by`, `reviewed_at`, `review_notes`, `applied_correction` (PROTECT nullable). Public ID: `{corpus}:{version}:phrase:{ext_id}`. | `uq_mut_phrase_corpus_ver_ext(corpus, source_version, external_phrase_id)` (multi-version coexistence!); `ck_mut_phrase_orig_range`, `ck_mut_phrase_eff_range`, `ck_mut_phrase_valid_requires_tokens`, `ck_mut_phrase_approved_requires_valid_tokens` (requires valid tokens + non-empty `reviewed_by`); `MutashabihatPhraseQuerySet` blocks bulk provenance `.update()`/`.bulk_update()`, unguarded bulk approvals, and `.delete()`. |
| `MutashabihatOccurrence` | `quran_core_mutashabihatoccurrence` | `corpus` (PROTECT), `source_version` (PROTECT), `phrase` (PROTECT), `ayah` (PROTECT), `raw_source_record` (PROTECT nullable), `raw_sequence_index`, `is_editorial_addition`, immutable `original_word_from/to`, effective `word_from/to`, `start_token` / `end_token` (PROTECT nullable), `start_global_token_index` / `end_global_token_index`, `range_valid`, `is_source_ayah`, `matches_source_range`, `is_exact_duplicate`, `duplicate_of` (self PROTECT nullable), `match_kind`, `jaccard_word_overlap`, `anomaly_flags`, `review_status`, `reviewed_by`, `reviewed_at`, `review_notes`, `applied_correction` (PROTECT nullable). Public ID: `{corpus}:{version}:phrase:{ext_id}:occ:{ayah}:{from}-{to}`. | `uq_mut_occ_raw_entry(phrase, ayah, raw_sequence_index WHERE is_editorial_addition=False)`; `uq_mut_occ_active_distinct_range(phrase, ayah, word_from, word_to WHERE is_exact_duplicate=False AND review_status NOT IN ('rejected','excluded','superseded'))`; `ck_mut_occ_orig_range`, `ck_mut_occ_eff_range`, `ck_mut_occ_valid_requires_tokens`, `ck_mut_occ_approved_requires_valid_tokens` (forbids approving OOB or exact duplicate rows or without reviewer); composite indexes `(corpus, source_version, ayah, review_status)`, `(phrase, review_status, ayah)`, `(corpus, source_version, start_global_token_index, end_global_token_index)`, `(ayah, word_from, word_to)`; `MutashabihatOccurrenceQuerySet` blocks bulk provenance mutation, unguarded approvals, and `.delete()`. |
| `ContentReleaseMutashabihat` | `quran_core_contentreleasemutashabihat` | `release` (PROTECT), `source_version` (PROTECT), `import_batch` (PROTECT nullable), `dataset_code`, `pinned_source_archive_sha256`, `pinned_approved_phrase_count`, `pinned_approved_occurrence_count`, `pinned_distinct_ayah_count`, `pinned_relationship_sha256`, `pinned_relationships_json` (frozen exact approved phrases, occurrence token locations/global indices, computed counters, and correction IDs). | `uq_release_one_mutashabihat_dataset(release, dataset_code)`, `uq_release_mutashabihat_source_pin(release, source_version)`, `ck_release_mut_has_digest`; `LockedReleasePinQuerySet` + `_LockedReleasePinMixin` block all mutations and deletes once `release` is locked (`published`/`superseded`/`rolled_back`). |

`EditorialCorrection` (reused from Phase 1 without duplication) was extended additively in `0004_phase3_mutashabihat.py` with explicit Phase 3 action choices (`confirm_source_relationship`, `confirm_source_range`, `defer_review`, `reject_relationship`, `supersede_decision`) and `"superseded"` review state.

---

## 3. Updated Entity-Relationship Diagram (27 Models)

```mermaid
erDiagram
    SourceResource ||--o{ SourceVersion : "has versions"
    SourceVersion ||--o{ SourceImportBatch : "ingested by"
    SourceImportBatch ||--o{ RawSourceRecord : "append-only evidence"
    SourceResource ||--o{ EditorialCorrection : "scopes"
    SourceVersion ||--o{ EditorialCorrection : "targets"
    EditorialCorrection ||--o{ EditorialCorrection : "supersedes"

    QuranCorpus ||--o{ Surah : "114 surahs"
    QuranCorpus ||--o{ Ayah : "6,236 ayahs"
    Surah ||--o{ Ayah : "contains"
    Ayah ||--o{ QuranToken : "83,668 tokens"
    QuranCorpus ||--o{ QuranDivision : "895 divisions"
    Ayah }o--o{ LegacyAudio : "quran_core_ayah_audio (18,708)"

    QuranCorpus ||--o{ ScriptVariant : "versioned scripts"
    ScriptVariant ||--o{ TokenScriptText : "251,004 rows"
    QuranToken ||--o{ TokenScriptText : "exact text"
    ScriptVariant ||--o{ ScriptFontCompatibility : "font checks"
    AssetPack ||--o{ ScriptFontCompatibility : "font pack"
    QuranCorpus ||--o{ SearchProfileVersion : "versioned search"
    SearchProfileVersion ||--o{ AyahSearchProfile : "6,236 per version"

    QuranCorpus ||--o{ MutashabihatPhrase : "814 groups / version"
    SourceVersion ||--o{ MutashabihatPhrase : "immutable source"
    SourceImportBatch ||--o{ MutashabihatPhrase : "import batch"
    RawSourceRecord ||--o{ MutashabihatPhrase : "raw phrase evidence"
    Ayah ||--o{ MutashabihatPhrase : "source_ayah"
    QuranToken ||--o{ MutashabihatPhrase : "source_start / source_end"
    EditorialCorrection ||--o{ MutashabihatPhrase : "applied_correction"

    MutashabihatPhrase ||--o{ MutashabihatOccurrence : "3,558 raw / version"
    Ayah ||--o{ MutashabihatOccurrence : "occurs_in"
    QuranToken ||--o{ MutashabihatOccurrence : "start / end semantic tokens"
    RawSourceRecord ||--o{ MutashabihatOccurrence : "raw occurrence evidence"
    MutashabihatOccurrence ||--o{ MutashabihatOccurrence : "duplicate_of"
    EditorialCorrection ||--o{ MutashabihatOccurrence : "applied_correction"

    ContentRelease ||--o{ ContentReleaseSourceVersion : "pins sources"
    ContentRelease ||--o{ ContentReleaseCorrection : "pins corrections"
    ContentRelease ||--o{ ContentReleaseAssetPack : "pins asset packs"
    ContentRelease ||--o{ ContentReleaseScriptVariant : "pins scripts"
    ContentRelease ||--o{ ContentReleaseSearchProfile : "pins search"
    ContentRelease ||--o{ ContentReleaseMutashabihat : "pins frozen relationships"
    SourceVersion ||--o{ ContentReleaseMutashabihat : "pinned dataset"
    QuranCorpus ||--o{ ReleaseChannel : "active / previous"
```

---

## 4. Exact Source Ingestion & Discrepancy Reconciliation

Ingested from the audited August 2, 2024 QUL Mutashabihat export (`qul-mutashabihat-ul-quran@qul-2024-08-02`, archive `Mutashabihat ul Quran.json.bz2` SHA-256 `2ac8d84e90cf885980ee91756e77240c6bb69b701b4b202d3df282bd2a9181c1`, `phrases.json` SHA-256 `179e8ae3affdd42db9eb82e0748a6c8d7a9ff9e1e170a6c58a9146c21c0e94c6`, `phrase_verses.json` SHA-256 `10a82f12653fff106994408d89c6a6ca5c31bef4af9fd20fd9327452711fe02c`):

| Metric / Discrepancy Category | Recalculated Canonical Value | Prior Research Reference & Methodology Explanation | Disposition in Phase 3 |
|---|---:|---|---|
| Source phrase groups (`phrases.json`) | **814** | 814 (exact match) | `693` staged, `116` needs_review, `5` blocked, **`0` approved** |
| Distinct referenced ayahs (`phrases.json` & `phrase_verses.json`) | **2,232** | 2,232 (exact match) | Preserved verbatim in `RawSourceRecord` (`2,232` reverse-index entries + `814` phrases + `3,558` occurrences + `1` manifest = `6,605` raw rows) |
| Raw occurrences (`phrases.json`) | **3,558** | 3,558 (exact match) | `3,556` structurally valid distinct + `1` exact duplicate (`75 @ 16:28`) + `1` OOB occurrence (`4970 @ 48:10`) |
| Declared upstream occurrences / gap | **3,683** (`+125` gap across **56** phrases) | 3,683 (`+125` across 56 phrases) | Declared counters preserved strictly as provenance; actual counters recomputed from DB rows; zero fabricated records |
| Invalid OOB ranges | **6** (`5` sources + `1` occ; `4` end-marker hits + `2` beyond all tokens) | 6 (`4970`, `7138`, `12210`, `12280`, `12370`, `13065`) | Quarantined (`range_valid=False`, token FKs `NULL`, `review_status='blocked'`); excluded from normalized/preview/public indexes; never clamped |
| Source range disagreements | **65** (`20` ayah starts earlier, `15` ayah extends right, `11` src extends right, `7` src starts earlier, `7` both differ, `5` src OOB / ayah valid) | 65 (identical 6 subclasses) | Both original source range and occurrence range preserved independently; flagged `needs_review` |
| Omitted source relationship | **1** (`Phrase 1782`, source `3:28 [5..7]`) | 1 (`Phrase 1782 @ 3:28`) | Absent from exported occurrences and `phrase_verses.json`; never fabricated; explicit editorial `include_source_occ` action available |
| Exact duplicate occurrence | **1** (`Phrase 75 @ 16:28 [[17,19],[17,19]]`) | 1 (`Phrase 75 @ 16:28`) | Both raw entries preserved; second row linked via `duplicate_of` + `is_exact_duplicate=True`, excluded from normalized/public indexes and blocked from approval |
| Distinct multiple occurrences in same ayah | **2** (`Phrase 50 @ 29:17`, `Phrase 787 @ 33:50`) | 2 (`29:17`, `33:50`) | Both distinct ranges preserved independently per ayah |
| Low-overlap relationships (research triage ONLY) | **67 distinct** (`65` morphological + `2` ambiguous zero-overlap: `876`, `15490`) / **68 raw** incl. dup `75 @ 16:28` | Prior 68 (`66 + 2`) counted exact duplicate `75 @ 16:28` twice! | Queued as `needs_review`; never auto-rejected or auto-approved |
| Overlapping phrase ayahs / word positions / max depth | **438 ayahs / 1,623 positions / depth 5** (valid distinct) · **439 / 1,626** incl. quarantined OOB `4970 @ 48:10` · **1,629** raw incl. dup `75 @ 16:28` | Prior `439 / 1,626` included quarantined OOB `4970 @ 48:10 [23..27]` overlapping `14102 [23..25]` (3 positions on `48:10`); audit `1,629` also counted duplicate `75 @ 16:28 [17..19]` (+3 positions) | All overlapping phrases preserved per canonical token; never collapsed to 1 |
| Non-mutual exclusivity accounting | **840** raw occurrences belong to `>= 1` discrepancy category | Categories overlap (e.g. Phrase `75` has duplicate + low-overlap + count gap; Phrase `12210` has OOB source + source disagreement) | Each raw occurrence carries exact independent flags |

---

## 5. Legacy-versus-Canonical Comparison & Separated Eligibility Metrics

| Layer / Metric | Count | Notes |
|---|---:|---|
| Raw QUL export (`phrases.json`) | `814` phrases / `3,558` raw occurrences | `3,683` declared (`125` genuine upstream missing; NOT fabricated) |
| Legacy DB (`verses_phrase` / `verses_phraseoccurrence`) | `814` phrases / `3,558` occurrences | 100% raw row count match with QUL August 2024 export |
| Legacy frontend highlighting reproduction (`Catalog.confirmed`) | **`1,365`** highlighted + **`2,190`** suppressed + **`3`** invalid legacy source bounds (`Phrase 7138`) = `3,558` | Exact reproduction of historical baseline |
| Canonical engine dispositions (all `3,558` raw occurrences) | `3,545` canonically mapped valid distinct (valid phrase + valid occ) + `11` valid occs on 5 blocked OOB-source phrases + `1` exact duplicate quarantined + `1` OOB occurrence quarantined = `3,558` | `2,223` occurrences on whitespace-shifted ayahs now anchored to canonical tokens; `829` suppressed exact/consonantal matches & `1,295` suppressed lexical variations now highlightable; `67` distinct low-overlap queued for review |
| **Structurally highlightable distinct occurrences** | **`3,556`** (`3,545` with valid source phrase) | Technical structural validity only — **NOT** scholarly correctness |
| **Private-preview eligible occurrences** | **`3,556`** | Explicit `visibility="private_preview"` staging inspection mode only |
| **Public publication-eligible phrases / occurrences** | **`0` / `0`** | Strict gate: `review_status='approved'` + valid tokens + `>= 2` approved distinct occurrences per phrase + cleared rights |

---

## 6. Search Parity Accounting (340-Query Oracle Preserved Intact)

| Parity Category | Scope | SQLite Clean | SQLite Upgraded | PostgreSQL 17 | Status |
|---|---|---:|---:|---:|---|
| **Canonical text search (`AyahSearchProfile`)** | 296 cases (`contains`, `prefix`, `suffix`, `surah`, `range`, `boundary`, `whole surah`, `repeated word`) | **296 / 296** | **296 / 296** | **296 / 296** | **PASS** |
| **Canonical Mutashabihat phrase search (`Phrase #50`, legacy `id=1`)** | 1 case (`70` distinct ayahs in reading order, incl. `29:17` with 2 occurrences) — `private_preview`: **1/1** (`70/70` exact); `public_eligible`: **0/1** (`0` approved pending scholarly review) | **1 / 1** (preview) / **0 / 1** (public) | **1 / 1** (preview) / **0 / 1** (public) | **1 / 1** (preview) / **0 / 1** (public) | **PASS (Preview) / GATED (Public)** |
| **Canonical independent total (Phase 2 + Phase 3)** | 297 cases (zero legacy table queries) | **297 / 297** (preview) | **297 / 297** (preview) | **297 / 297** (preview) | **PASS** |
| **Deferred page-number queries** | 43 legacy page cases (deferred to approved 1421H Mushaf layout in Phase 4 & integration in Phase 6; no legacy 1405H page column on `Ayah`) | **43 / 43** (legacy compat) | **43 / 43** (live legacy) | **43 / 43** (legacy compat) | **PASS (Deferred Compat)** |
| **Combined legacy compatibility & client worker (`search.ts`)** | All 340 original oracle cases untouched | **340 / 340** | **340 / 340** | **340 / 340** | **PASS** |

---

## 7. Management Commands

All mutating commands enforce `assert_disposable_database()` (verified blocked against `db.sqlite3` with `exit 1` and unchanged SHA-256). No auto-approve command exists.

```bash
cd backend

# 1. Deterministic, idempotent staged import (never auto-approves)
DEBLOYED=0 DATABASE_URL='' SQLITE_PATH=/tmp/fathaker_phase3.sqlite3 \
  python manage.py import_mutashabihat_core --qul-root /path/to/private-qul-workspace --json

# 2. Exhaustive cross-table canonical validation
DEBLOYED=0 DATABASE_URL='' SQLITE_PATH=/tmp/fathaker_phase3.sqlite3 \
  python manage.py validate_mutashabihat_core --json

# 3. Complete discrepancy reconciliation ledger & review queue report
DEBLOYED=0 DATABASE_URL='' SQLITE_PATH=/tmp/fathaker_phase3.sqlite3 \
  python manage.py audit_mutashabihat_core --json

# 4. 4-way legacy-versus-canonical comparison
DEBLOYED=0 DATABASE_URL='' SQLITE_PATH=/tmp/fathaker_phase3.sqlite3 \
  python manage.py compare_mutashabihat_legacy --legacy-sqlite /path/to/readonly_legacy_copy.sqlite3 --json

# 5. 340-query search oracle parity with canonical Phase 3 phrase search
DEBLOYED=0 DATABASE_URL='' SQLITE_PATH=/tmp/fathaker_phase3.sqlite3 \
  python manage.py verify_mutashabihat_search_parity \
    --oracle /path/to/private-oracle.json \
    --legacy-sqlite /path/to/readonly_legacy_copy.sqlite3 --json
```

---

## 8. Verified Acceptance, Performance & Storage Measurements

*Measured directly on disposable SQLite and disposable Docker PostgreSQL 17 (`postgres:17`), 20 iterations per lookup after warmup.*

| Metric | Disposable SQLite | Disposable PostgreSQL 17 | Status |
|---|---:|---:|---|
| Full Django test suite (`55` legacy + `22` P1 + `16` P2 + `10` P3) | **103 / 103 PASS** (`8.68 s`) | **103 / 103 PASS** (`11.72 s`) | **PASS** |
| Legacy exporter invariance (`tools/export_library.py` & `test_export.py`) | Byte-identical (`441214733ec69d0d...`, `5,248,753` B) | N/A | **PASS** |
| Canonical & legacy counts preserved (`Ayah` / `QuranToken` / `TokenScriptText` / `Audio`) | `6,236` / `83,668` / `251,004` / `18,708` | `6,236` / `83,668` / `251,004` | **PASS** |
| Cross-DB equivalence (audit ledger, validation, reverse index SHA-256 `731e1245...`, search parity) | Identical | Identical (`100%`) | **PASS** |
| Frontend compatibility (`npm run check` & `npm test`) | `0` errors / `0` warnings; **9 / 9 PASS** | N/A | **PASS** |
| First full Mutashabihat import (`814` phrases, `3,558` raw occs, `6,605` raw records) | `2,198.14 ms` | `2,504.88 ms` | **MEASURED** |
| Repeat idempotent import (`noop_idempotent`, `0` duplicates) | `659.37 ms` | `682.01 ms` | **MEASURED** |
| Full canonical validation (`validate_mutashabihat_core`) | `327.36 ms` | `340.07 ms` | **MEASURED** |
| Ayah -> phrases (`2:23` / `64:4` / `29:17`) median | `39.24` / `45.20` / `38.55 ms` | `39.18` / `49.09` / `46.79 ms` | **MEASURED** |
| Phrase -> occurrences (`Phrase #50` [71] / `Phrase #75` [56]) median | `95.57` / `83.78 ms` | `118.29` / `101.52 ms` | **MEASURED** |
| Word -> overlapping relationships (`64:4` depth-5 / `2:23:15`) median | `31.05` / `28.35 ms` | `33.16` / `29.25 ms` | **MEASURED** |
| 3-script highlight contract (`64:4`, `qpc_hafs` + `dk_v2` + `qpc_v2_glyph`) median | `34.23 ms` | `43.76 ms` | **MEASURED** |
| Review queue queries (`needs_review`/`blocked` phrases / occurrences) median | `9.89` / `15.73 ms` | `13.55` / `20.51 ms` | **MEASURED** |
| Django Admin query counts (phrase list / occ list / phrase 7060 detail / occ 4970 OOB detail) | `30` / `29` / `19` / `18` queries | `30` / `29` / `19` / `18` queries | **MEASURED** |
| Server DB storage (Phase 3 tables + raw evidence delta) | `+4,431,872 B` (`+4.23 MiB`; `52.16 -> 56.59 MB`) | Phase 3 tables: `4,677,632 B` (`4.46 MiB`: `0.96 MiB` heap + `3.41 MiB` indexes); total `quran_core_*` `97.25 MiB` | **MEASURED** |
| Full private-preview reverse index (`814` phrases / `3,556` valid occs / `12,172` tokens) | JSON `3,246,862 B` (`3.10 MiB`) · gzip-9 `220,564 B` (`215.4 KiB`) · brotli-11 `155,487 B` (`151.8 KiB`) | Identical (`SHA-256 731e124536f8a7a6...`) | **MEASURED** |
| Compact client relationship index (`by_phrase` + compact `by_ayah`) | JSON `561,187 B` (`548.0 KiB`) · gzip-9 `75,293 B` (`73.5 KiB`) · brotli-11 `55,827 B` (`54.5 KiB`) | Identical | **MEASURED (Estimate for future Phase 5 client pack depends on approved subset)** |
| Immutable release reproducibility rehearsal (`R1` publish -> post-publish approve & reject -> `R1` invariant + `R2` + rollback + restorative `R3 == R1`) | **PASS** (`relationship_sha256 35d04b30...` identical) | **PASS** (`relationship_sha256 35d04b30...` identical) | **PASS** |

---

## 9. Immutability Boundary, Attribution & Remaining Blockers

- **Immutability Boundary:** Database `UNIQUE`/`CHECK`/`PROTECT` constraints plus custom QuerySet/model/Admin guards block `.save()`, `.delete()`, `.update()`, and `.bulk_update()` against immutable provenance fields, unguarded approvals, and locked `ContentReleaseMutashabihat` pins. Direct raw-SQL superuser writes (`cursor.execute()`, `psql`, `sqlite3`) remain outside Django ORM guards and are caught by `validate_mutashabihat_core` and `verify_release_reproducibility()`; PostgreSQL `BEFORE UPDATE/DELETE` triggers and restricted DB roles remain a documented pre-production hardening step.
- **Attribution & Rights:** QUL attribution, authors, official URLs, `upstream_licence_field="null"`, and `rights_status="unresolved_gate"` / `rights_cleared=False` are preserved verbatim in `SourceResource`/`SourceVersion`. Upstream inquiry draft remains unsubmitted; dataset is NOT publicly distributed.
- **Remaining Blockers (Public Release NOT Authorized):**
  1. **Editorial / Scholarly:** All `814` phrase groups and `3,558` raw occurrences remain unapproved (`0` public-eligible); requires scholarly adjudication of `6` OOB ranges, `65` source-range disagreements, Phrase `1782` omitted source (`3:28`), `67` distinct low-overlap variations (esp. `876` and `15490`), exact duplicate `75 @ 16:28`, and `56` declared-count gaps (or ingesting a newer approved official QUL export).
  2. **Licensing / Rights:** QUL datasets (`licence: null`), QPC V2 604-page fonts (`Test Font, KFGQPC`), and legacy audio provider rights remain unresolved.
  3. **Technical / Platform (Deferred Phases 4–6):** Phase 4 exclusive 1421H Mushaf reader, Phase 5 offline `schema: 2` pack publisher, Phase 6 product integration, Capacitor CLI `tar` build audit, physical Android/iOS testing, and live TalkBack/VoiceOver/NVDA accessibility audits.
- **Readiness for Phase 4 — New Mushaf Reader:** **READY** (pending owner review & authorization of Phase 3; do NOT begin Phase 4 until authorized).
