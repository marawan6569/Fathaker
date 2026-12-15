"""Additive PostgreSQL database-level immutability triggers for Fathaker V2 Phase 6C.

Enforces immutability directly inside PostgreSQL for:
- Published / superseded / rolled-back ContentRelease rows and status transitions.
- All 8 ContentRelease* pin / through tables (INSERT / UPDATE / DELETE blocked when release locked).
- Canonical Quran corpus & identities (QuranCorpus, Surah, Ayah, QuranToken, QuranDivision) once
  referenced by any locked ContentRelease.
- Append-only RawSourceRecord rows.
- Immutable SourceVersion & EditorialCorrection evidence fields and deletion of pinned rows.
- Validated or release-pinned ScriptVariant, TokenScriptText, ScriptFontCompatibility.
- Validated or release-pinned SearchProfileVersion, AyahSearchProfile.
- Validated or release-pinned MushafEdition, MushafLayoutVersion, MushafPage, MushafLine, and
  the M2M through-table quran_core_mushaflayoutversion_equivalent_source_versions.
- Release-pinned AssetPack, AssetFile (blocking cascading deletes), and RenderProfile.
- MutashabihatPhrase & MutashabihatOccurrence upstream provenance fields (while preserving valid
  live editorial review workflows for future releases; frozen snapshots live in
  ContentReleaseMutashabihat).

Concurrency guarantee:
- Triggers acquire `FOR SHARE` row locks on referenced `quran_core_contentrelease` rows (ordered
  by id) while `publish_release()` holds `SELECT ... FOR UPDATE` on `quran_core_contentrelease`,
  preventing concurrent publication + mutation races under PostgreSQL READ COMMITTED isolation.

SQLite behavior:
- Safely skips PostgreSQL PL/pgSQL trigger installation when `connection.vendor != "postgresql"`.
"""

from django.db import migrations

PG_FORWARD_SQL = r"""
-- ---------------------------------------------------------------------------
-- Shared helper functions for PostgreSQL DB-level immutability (Phase 6C)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION quran_core_is_locked_status(p_status TEXT)
RETURNS BOOLEAN
LANGUAGE SQL
IMMUTABLE
AS $$
    SELECT p_status IN ('published', 'superseded', 'rolled_back');
$$;

-- Lock a single ContentRelease row FOR SHARE and return TRUE if locked.
CREATE OR REPLACE FUNCTION quran_core_release_is_locked(p_release_id BIGINT)
RETURNS BOOLEAN
LANGUAGE plpgsql
AS $$
DECLARE
    v_status TEXT;
BEGIN
    IF p_release_id IS NULL THEN
        RETURN FALSE;
    END IF;
    SELECT status INTO v_status
    FROM quran_core_contentrelease
    WHERE id = p_release_id
    FOR SHARE;
    RETURN v_status IS NOT NULL AND quran_core_is_locked_status(v_status);
END;
$$;

-- Lock all ContentRelease rows for a corpus FOR SHARE (ordered by id) and return TRUE if any is locked.
CREATE OR REPLACE FUNCTION quran_core_corpus_has_locked_release(p_corpus_id BIGINT)
RETURNS BOOLEAN
LANGUAGE plpgsql
AS $$
DECLARE
    v_locked BOOLEAN := FALSE;
BEGIN
    IF p_corpus_id IS NULL THEN
        RETURN FALSE;
    END IF;
    PERFORM 1
    FROM quran_core_contentrelease
    WHERE corpus_id = p_corpus_id
    ORDER BY id
    FOR SHARE;

    SELECT EXISTS (
        SELECT 1
        FROM quran_core_contentrelease
        WHERE corpus_id = p_corpus_id
          AND status IN ('published', 'superseded', 'rolled_back')
    ) INTO v_locked;
    RETURN v_locked;
END;
$$;

-- Check if a ScriptVariant is validated or pinned to any locked ContentRelease (with FOR SHARE locks).
CREATE OR REPLACE FUNCTION quran_core_script_variant_is_frozen(p_sv_id BIGINT)
RETURNS BOOLEAN
LANGUAGE plpgsql
AS $$
DECLARE
    v_status TEXT;
    v_locked BOOLEAN := FALSE;
BEGIN
    IF p_sv_id IS NULL THEN
        RETURN FALSE;
    END IF;
    SELECT validation_status INTO v_status
    FROM quran_core_scriptvariant
    WHERE id = p_sv_id
    FOR SHARE;

    IF v_status = 'validated' THEN
        RETURN TRUE;
    END IF;

    PERFORM 1
    FROM quran_core_contentrelease r
    JOIN quran_core_contentreleasescriptvariant p ON p.release_id = r.id
    WHERE p.script_variant_id = p_sv_id
    ORDER BY r.id
    FOR SHARE OF r;

    SELECT EXISTS (
        SELECT 1
        FROM quran_core_contentrelease r
        JOIN quran_core_contentreleasescriptvariant p ON p.release_id = r.id
        WHERE p.script_variant_id = p_sv_id
          AND r.status IN ('published', 'superseded', 'rolled_back')
    ) INTO v_locked;
    RETURN v_locked;
END;
$$;

-- Check if a SearchProfileVersion is validated or pinned to any locked ContentRelease.
CREATE OR REPLACE FUNCTION quran_core_search_profile_is_frozen(p_sp_id BIGINT)
RETURNS BOOLEAN
LANGUAGE plpgsql
AS $$
DECLARE
    v_status TEXT;
    v_locked BOOLEAN := FALSE;
BEGIN
    IF p_sp_id IS NULL THEN
        RETURN FALSE;
    END IF;
    SELECT validation_status INTO v_status
    FROM quran_core_searchprofileversion
    WHERE id = p_sp_id
    FOR SHARE;

    IF v_status = 'validated' THEN
        RETURN TRUE;
    END IF;

    PERFORM 1
    FROM quran_core_contentrelease r
    JOIN quran_core_contentreleasesearchprofile p ON p.release_id = r.id
    WHERE p.search_profile_version_id = p_sp_id
    ORDER BY r.id
    FOR SHARE OF r;

    SELECT EXISTS (
        SELECT 1
        FROM quran_core_contentrelease r
        JOIN quran_core_contentreleasesearchprofile p ON p.release_id = r.id
        WHERE p.search_profile_version_id = p_sp_id
          AND r.status IN ('published', 'superseded', 'rolled_back')
    ) INTO v_locked;
    RETURN v_locked;
END;
$$;

-- Check if a MushafLayoutVersion is validated or pinned to any locked ContentRelease.
CREATE OR REPLACE FUNCTION quran_core_layout_version_is_frozen(p_lv_id BIGINT, p_require_locked_release BOOLEAN DEFAULT FALSE)
RETURNS BOOLEAN
LANGUAGE plpgsql
AS $$
DECLARE
    v_status TEXT;
    v_locked BOOLEAN := FALSE;
BEGIN
    IF p_lv_id IS NULL THEN
        RETURN FALSE;
    END IF;
    IF NOT p_require_locked_release THEN
        SELECT validation_status INTO v_status
        FROM quran_core_mushaflayoutversion
        WHERE id = p_lv_id
        FOR SHARE;
        IF v_status = 'validated' THEN
            RETURN TRUE;
        END IF;
    END IF;

    PERFORM 1
    FROM quran_core_contentrelease r
    JOIN quran_core_contentreleasemushaflayout p ON p.release_id = r.id
    WHERE p.layout_version_id = p_lv_id
    ORDER BY r.id
    FOR SHARE OF r;

    SELECT EXISTS (
        SELECT 1
        FROM quran_core_contentrelease r
        JOIN quran_core_contentreleasemushaflayout p ON p.release_id = r.id
        WHERE p.layout_version_id = p_lv_id
          AND r.status IN ('published', 'superseded', 'rolled_back')
    ) INTO v_locked;
    RETURN v_locked;
END;
$$;

-- Check if an AssetPack is pinned directly or via RenderProfile to any locked ContentRelease.
CREATE OR REPLACE FUNCTION quran_core_asset_pack_is_pinned_locked(p_pack_id BIGINT)
RETURNS BOOLEAN
LANGUAGE plpgsql
AS $$
DECLARE
    v_locked BOOLEAN := FALSE;
BEGIN
    IF p_pack_id IS NULL THEN
        RETURN FALSE;
    END IF;

    PERFORM 1
    FROM quran_core_contentrelease r
    WHERE r.id IN (
        SELECT release_id FROM quran_core_contentreleaseassetpack WHERE asset_pack_id = p_pack_id
        UNION
        SELECT rp_pin.release_id
        FROM quran_core_contentreleaserenderprofile rp_pin
        JOIN quran_core_renderprofile rp ON rp.id = rp_pin.render_profile_id
        WHERE rp.font_pack_id = p_pack_id
           OR rp.surah_header_pack_id = p_pack_id
           OR rp.juz_header_pack_id = p_pack_id
    )
    ORDER BY r.id
    FOR SHARE OF r;

    SELECT EXISTS (
        SELECT 1
        FROM quran_core_contentrelease r
        WHERE r.status IN ('published', 'superseded', 'rolled_back')
          AND r.id IN (
              SELECT release_id FROM quran_core_contentreleaseassetpack WHERE asset_pack_id = p_pack_id
              UNION
              SELECT rp_pin.release_id
              FROM quran_core_contentreleaserenderprofile rp_pin
              JOIN quran_core_renderprofile rp ON rp.id = rp_pin.render_profile_id
              WHERE rp.font_pack_id = p_pack_id
                 OR rp.surah_header_pack_id = p_pack_id
                 OR rp.juz_header_pack_id = p_pack_id
          )
    ) INTO v_locked;
    RETURN v_locked;
END;
$$;

-- Check if a RenderProfile is validated or pinned to any locked ContentRelease.
CREATE OR REPLACE FUNCTION quran_core_render_profile_is_frozen(p_rp_id BIGINT)
RETURNS BOOLEAN
LANGUAGE plpgsql
AS $$
DECLARE
    v_status TEXT;
    v_locked BOOLEAN := FALSE;
BEGIN
    IF p_rp_id IS NULL THEN
        RETURN FALSE;
    END IF;
    SELECT validation_status INTO v_status
    FROM quran_core_renderprofile
    WHERE id = p_rp_id
    FOR SHARE;
    IF v_status = 'validated' THEN
        RETURN TRUE;
    END IF;

    PERFORM 1
    FROM quran_core_contentrelease r
    JOIN quran_core_contentreleaserenderprofile p ON p.release_id = r.id
    WHERE p.render_profile_id = p_rp_id
    ORDER BY r.id
    FOR SHARE OF r;

    SELECT EXISTS (
        SELECT 1
        FROM quran_core_contentrelease r
        JOIN quran_core_contentreleaserenderprofile p ON p.release_id = r.id
        WHERE p.render_profile_id = p_rp_id
          AND r.status IN ('published', 'superseded', 'rolled_back')
    ) INTO v_locked;
    RETURN v_locked;
END;
$$;

-- ---------------------------------------------------------------------------
-- 1. ContentRelease guard (status machine + immutable locked columns + no delete)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION quran_core_guard_contentrelease()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF quran_core_is_locked_status(OLD.status) THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot delete locked ContentRelease "%" (status=%)',
                OLD.release_id, OLD.status
                USING ERRCODE = 'check_violation';
        END IF;
        RETURN OLD;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF OLD.status IS DISTINCT FROM NEW.status THEN
            IF NOT (
                (OLD.status = 'draft' AND NEW.status = 'validated')
                OR (OLD.status = 'validated' AND NEW.status IN ('draft', 'approved'))
                OR (OLD.status = 'approved' AND NEW.status IN ('validated', 'published'))
                OR (OLD.status = 'published' AND NEW.status IN ('superseded', 'rolled_back'))
            ) THEN
                RAISE EXCEPTION 'DB_IMMUTABLE: Invalid ContentRelease status transition % -> % on "%"',
                    OLD.status, NEW.status, OLD.release_id
                    USING ERRCODE = 'check_violation';
            END IF;
        END IF;

        IF quran_core_is_locked_status(OLD.status) THEN
            IF OLD.release_id IS DISTINCT FROM NEW.release_id
               OR OLD.schema_version IS DISTINCT FROM NEW.schema_version
               OR OLD.corpus_id IS DISTINCT FROM NEW.corpus_id
               OR OLD.input_manifest_json IS DISTINCT FROM NEW.input_manifest_json
               OR OLD.manifest_sha256 IS DISTINCT FROM NEW.manifest_sha256
               OR OLD.validation_report_json IS DISTINCT FROM NEW.validation_report_json
               OR OLD.predecessor_id IS DISTINCT FROM NEW.predecessor_id
               OR OLD.restored_from_id IS DISTINCT FROM NEW.restored_from_id
               OR OLD.published_at IS DISTINCT FROM NEW.published_at
            THEN
                RAISE EXCEPTION 'DB_IMMUTABLE: Locked ContentRelease "%" metadata is immutable (status=%)',
                    OLD.release_id, OLD.status
                    USING ERRCODE = 'check_violation';
            END IF;
        END IF;

        IF NEW.status = 'published' AND (COALESCE(NEW.manifest_sha256, '') = '' OR NEW.published_at IS NULL) THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Published ContentRelease "%" requires non-empty manifest_sha256 and published_at',
                NEW.release_id
                USING ERRCODE = 'check_violation';
        END IF;

        RETURN NEW;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_qc_guard_contentrelease ON quran_core_contentrelease;
CREATE TRIGGER trg_qc_guard_contentrelease
    BEFORE UPDATE OR DELETE ON quran_core_contentrelease
    FOR EACH ROW EXECUTE FUNCTION quran_core_guard_contentrelease();

-- ---------------------------------------------------------------------------
-- 2. All 8 ContentRelease* pin / through tables
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION quran_core_guard_release_pin()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_id1 BIGINT;
    v_id2 BIGINT;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF quran_core_release_is_locked(NEW.release_id) THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot INSERT into % for locked ContentRelease id=%',
                TG_TABLE_NAME, NEW.release_id
                USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    ELSIF TG_OP = 'DELETE' THEN
        IF quran_core_release_is_locked(OLD.release_id) THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot DELETE from % for locked ContentRelease id=%',
                TG_TABLE_NAME, OLD.release_id
                USING ERRCODE = 'check_violation';
        END IF;
        RETURN OLD;
    ELSIF TG_OP = 'UPDATE' THEN
        v_id1 := LEAST(OLD.release_id, NEW.release_id);
        v_id2 := GREATEST(OLD.release_id, NEW.release_id);
        IF quran_core_release_is_locked(v_id1) OR (v_id2 IS DISTINCT FROM v_id1 AND quran_core_release_is_locked(v_id2)) THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot UPDATE % for locked ContentRelease id=%',
                TG_TABLE_NAME, OLD.release_id
                USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_qc_guard_pin_sourceversion ON quran_core_contentreleasesourceversion;
CREATE TRIGGER trg_qc_guard_pin_sourceversion
    BEFORE INSERT OR UPDATE OR DELETE ON quran_core_contentreleasesourceversion
    FOR EACH ROW EXECUTE FUNCTION quran_core_guard_release_pin();

DROP TRIGGER IF EXISTS trg_qc_guard_pin_correction ON quran_core_contentreleasecorrection;
CREATE TRIGGER trg_qc_guard_pin_correction
    BEFORE INSERT OR UPDATE OR DELETE ON quran_core_contentreleasecorrection
    FOR EACH ROW EXECUTE FUNCTION quran_core_guard_release_pin();

DROP TRIGGER IF EXISTS trg_qc_guard_pin_assetpack ON quran_core_contentreleaseassetpack;
CREATE TRIGGER trg_qc_guard_pin_assetpack
    BEFORE INSERT OR UPDATE OR DELETE ON quran_core_contentreleaseassetpack
    FOR EACH ROW EXECUTE FUNCTION quran_core_guard_release_pin();

DROP TRIGGER IF EXISTS trg_qc_guard_pin_scriptvariant ON quran_core_contentreleasescriptvariant;
CREATE TRIGGER trg_qc_guard_pin_scriptvariant
    BEFORE INSERT OR UPDATE OR DELETE ON quran_core_contentreleasescriptvariant
    FOR EACH ROW EXECUTE FUNCTION quran_core_guard_release_pin();

DROP TRIGGER IF EXISTS trg_qc_guard_pin_searchprofile ON quran_core_contentreleasesearchprofile;
CREATE TRIGGER trg_qc_guard_pin_searchprofile
    BEFORE INSERT OR UPDATE OR DELETE ON quran_core_contentreleasesearchprofile
    FOR EACH ROW EXECUTE FUNCTION quran_core_guard_release_pin();

DROP TRIGGER IF EXISTS trg_qc_guard_pin_mutashabihat ON quran_core_contentreleasemutashabihat;
CREATE TRIGGER trg_qc_guard_pin_mutashabihat
    BEFORE INSERT OR UPDATE OR DELETE ON quran_core_contentreleasemutashabihat
    FOR EACH ROW EXECUTE FUNCTION quran_core_guard_release_pin();

DROP TRIGGER IF EXISTS trg_qc_guard_pin_mushaflayout ON quran_core_contentreleasemushaflayout;
CREATE TRIGGER trg_qc_guard_pin_mushaflayout
    BEFORE INSERT OR UPDATE OR DELETE ON quran_core_contentreleasemushaflayout
    FOR EACH ROW EXECUTE FUNCTION quran_core_guard_release_pin();

DROP TRIGGER IF EXISTS trg_qc_guard_pin_renderprofile ON quran_core_contentreleaserenderprofile;
CREATE TRIGGER trg_qc_guard_pin_renderprofile
    BEFORE INSERT OR UPDATE OR DELETE ON quran_core_contentreleaserenderprofile
    FOR EACH ROW EXECUTE FUNCTION quran_core_guard_release_pin();

-- ---------------------------------------------------------------------------
-- 3. Append-only RawSourceRecord
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION quran_core_guard_rawsourcerecord()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'DB_IMMUTABLE: RawSourceRecord is strictly append-only (% blocked on id=%)',
        TG_OP, OLD.id
        USING ERRCODE = 'check_violation';
END;
$$;

DROP TRIGGER IF EXISTS trg_qc_guard_rawsourcerecord ON quran_core_rawsourcerecord;
CREATE TRIGGER trg_qc_guard_rawsourcerecord
    BEFORE UPDATE OR DELETE ON quran_core_rawsourcerecord
    FOR EACH ROW EXECUTE FUNCTION quran_core_guard_rawsourcerecord();

-- ---------------------------------------------------------------------------
-- 4. Canonical Quran corpus & identities once corpus has a locked ContentRelease
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION quran_core_guard_qurancorpus()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF quran_core_corpus_has_locked_release(OLD.id) THEN
        IF TG_OP = 'DELETE' THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot delete QuranCorpus "%" referenced by a locked ContentRelease',
                OLD.code USING ERRCODE = 'check_violation';
        END IF;
        IF OLD.code IS DISTINCT FROM NEW.code
           OR OLD.riwayah IS DISTINCT FROM NEW.riwayah
           OR OLD.counting_tradition IS DISTINCT FROM NEW.counting_tradition
           OR OLD.expected_surah_count IS DISTINCT FROM NEW.expected_surah_count
           OR OLD.expected_ayah_count IS DISTINCT FROM NEW.expected_ayah_count
           OR OLD.expected_token_count IS DISTINCT FROM NEW.expected_token_count
           OR OLD.expected_semantic_word_count IS DISTINCT FROM NEW.expected_semantic_word_count
        THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Canonical QuranCorpus "%" identity columns are frozen after release publication',
                OLD.code USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

DROP TRIGGER IF EXISTS trg_qc_guard_qurancorpus ON quran_core_qurancorpus;
CREATE TRIGGER trg_qc_guard_qurancorpus
    BEFORE UPDATE OR DELETE ON quran_core_qurancorpus
    FOR EACH ROW EXECUTE FUNCTION quran_core_guard_qurancorpus();

CREATE OR REPLACE FUNCTION quran_core_guard_canonical_corpus_child()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_corpus_id BIGINT;
BEGIN
    v_corpus_id := CASE WHEN TG_OP = 'INSERT' THEN NEW.corpus_id ELSE OLD.corpus_id END;
    IF quran_core_corpus_has_locked_release(v_corpus_id) THEN
        RAISE EXCEPTION 'DB_IMMUTABLE: Cannot % canonical Quran identity row in % for corpus_id=% with a locked ContentRelease',
            TG_OP, TG_TABLE_NAME, v_corpus_id
            USING ERRCODE = 'check_violation';
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.corpus_id IS DISTINCT FROM OLD.corpus_id THEN
        IF quran_core_corpus_has_locked_release(NEW.corpus_id) THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot move canonical row in % into locked corpus_id=%',
                TG_TABLE_NAME, NEW.corpus_id
                USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

DROP TRIGGER IF EXISTS trg_qc_guard_surah ON quran_core_surah;
CREATE TRIGGER trg_qc_guard_surah
    BEFORE INSERT OR UPDATE OR DELETE ON quran_core_surah
    FOR EACH ROW EXECUTE FUNCTION quran_core_guard_canonical_corpus_child();

DROP TRIGGER IF EXISTS trg_qc_guard_ayah ON quran_core_ayah;
CREATE TRIGGER trg_qc_guard_ayah
    BEFORE INSERT OR UPDATE OR DELETE ON quran_core_ayah
    FOR EACH ROW EXECUTE FUNCTION quran_core_guard_canonical_corpus_child();

DROP TRIGGER IF EXISTS trg_qc_guard_qurantoken ON quran_core_qurantoken;
CREATE TRIGGER trg_qc_guard_qurantoken
    BEFORE INSERT OR UPDATE OR DELETE ON quran_core_qurantoken
    FOR EACH ROW EXECUTE FUNCTION quran_core_guard_canonical_corpus_child();

DROP TRIGGER IF EXISTS trg_qc_guard_qurandivision ON quran_core_qurandivision;
CREATE TRIGGER trg_qc_guard_qurandivision
    BEFORE INSERT OR UPDATE OR DELETE ON quran_core_qurandivision
    FOR EACH ROW EXECUTE FUNCTION quran_core_guard_canonical_corpus_child();

-- ---------------------------------------------------------------------------
-- 5. SourceVersion & EditorialCorrection
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION quran_core_guard_sourceversion()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_pinned BOOLEAN := FALSE;
BEGIN
    IF TG_OP = 'DELETE' THEN
        PERFORM 1
        FROM quran_core_contentrelease r
        JOIN quran_core_contentreleasesourceversion p ON p.release_id = r.id
        WHERE p.source_version_id = OLD.id
        ORDER BY r.id
        FOR SHARE OF r;

        SELECT EXISTS (
            SELECT 1
            FROM quran_core_contentrelease r
            JOIN quran_core_contentreleasesourceversion p ON p.release_id = r.id
            WHERE p.source_version_id = OLD.id
              AND r.status IN ('published', 'superseded', 'rolled_back')
        ) INTO v_pinned;

        IF v_pinned THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot delete SourceVersion id=% pinned to a locked ContentRelease',
                OLD.id USING ERRCODE = 'check_violation';
        END IF;
        RETURN OLD;
    END IF;

    IF OLD.resource_id IS DISTINCT FROM NEW.resource_id
       OR OLD.version_label IS DISTINCT FROM NEW.version_label
       OR OLD.archive_filename IS DISTINCT FROM NEW.archive_filename
       OR OLD.archive_sha256 IS DISTINCT FROM NEW.archive_sha256
       OR OLD.extracted_filename IS DISTINCT FROM NEW.extracted_filename
       OR OLD.extracted_sha256 IS DISTINCT FROM NEW.extracted_sha256
    THEN
        RAISE EXCEPTION 'DB_IMMUTABLE: SourceVersion provenance digest/version columns are immutable (id=%)',
            OLD.id USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_qc_guard_sourceversion ON quran_core_sourceversion;
CREATE TRIGGER trg_qc_guard_sourceversion
    BEFORE UPDATE OR DELETE ON quran_core_sourceversion
    FOR EACH ROW EXECUTE FUNCTION quran_core_guard_sourceversion();

CREATE OR REPLACE FUNCTION quran_core_guard_editorialcorrection()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_pinned BOOLEAN := FALSE;
BEGIN
    IF TG_OP = 'DELETE' THEN
        PERFORM 1
        FROM quran_core_contentrelease r
        JOIN quran_core_contentreleasecorrection p ON p.release_id = r.id
        WHERE p.correction_id = OLD.id
        ORDER BY r.id
        FOR SHARE OF r;

        SELECT EXISTS (
            SELECT 1
            FROM quran_core_contentrelease r
            JOIN quran_core_contentreleasecorrection p ON p.release_id = r.id
            WHERE p.correction_id = OLD.id
              AND r.status IN ('published', 'superseded', 'rolled_back')
        ) INTO v_pinned;

        IF v_pinned OR OLD.review_status = 'approved' THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot delete approved or release-pinned EditorialCorrection id=%',
                OLD.id USING ERRCODE = 'check_violation';
        END IF;
        RETURN OLD;
    END IF;

    IF OLD.source_resource_id IS DISTINCT FROM NEW.source_resource_id
       OR OLD.source_version_id IS DISTINCT FROM NEW.source_version_id
       OR OLD.target_entity IS DISTINCT FROM NEW.target_entity
       OR OLD.target_key IS DISTINCT FROM NEW.target_key
       OR OLD.revision_number IS DISTINCT FROM NEW.revision_number
       OR OLD.original_value_json IS DISTINCT FROM NEW.original_value_json
       OR OLD.action IS DISTINCT FROM NEW.action
       OR OLD.replacement_value_json IS DISTINCT FROM NEW.replacement_value_json
    THEN
        RAISE EXCEPTION 'DB_IMMUTABLE: EditorialCorrection evidence fields are immutable (id=%)',
            OLD.id USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_qc_guard_editorialcorrection ON quran_core_editorialcorrection;
CREATE TRIGGER trg_qc_guard_editorialcorrection
    BEFORE UPDATE OR DELETE ON quran_core_editorialcorrection
    FOR EACH ROW EXECUTE FUNCTION quran_core_guard_editorialcorrection();

-- ---------------------------------------------------------------------------
-- 6. ScriptVariant, TokenScriptText, ScriptFontCompatibility
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION quran_core_guard_scriptvariant()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF quran_core_script_variant_is_frozen(OLD.id) THEN
        IF TG_OP = 'DELETE' THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot delete validated or release-pinned ScriptVariant "%" (id=%)',
                OLD.code, OLD.id USING ERRCODE = 'check_violation';
        END IF;
        IF OLD.validation_status = 'validated' AND NEW.validation_status IS DISTINCT FROM 'validated' THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot un-validate ScriptVariant "%" (id=%)',
                OLD.code, OLD.id USING ERRCODE = 'check_violation';
        END IF;
        IF OLD.corpus_id IS DISTINCT FROM NEW.corpus_id
           OR OLD.code IS DISTINCT FROM NEW.code
           OR OLD.version IS DISTINCT FROM NEW.version
           OR OLD.source_version_id IS DISTINCT FROM NEW.source_version_id
           OR OLD.import_batch_id IS DISTINCT FROM NEW.import_batch_id
           OR OLD.encoding_kind IS DISTINCT FROM NEW.encoding_kind
           OR OLD.unicode_policy IS DISTINCT FROM NEW.unicode_policy
           OR OLD.token_join_separator IS DISTINCT FROM NEW.token_join_separator
           OR OLD.end_marker_has_ornament IS DISTINCT FROM NEW.end_marker_has_ornament
           OR OLD.token_count IS DISTINCT FROM NEW.token_count
           OR OLD.content_sha256 IS DISTINCT FROM NEW.content_sha256
        THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Frozen ScriptVariant "%" immutable columns cannot be modified (id=%)',
                OLD.code, OLD.id USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

DROP TRIGGER IF EXISTS trg_qc_guard_scriptvariant ON quran_core_scriptvariant;
CREATE TRIGGER trg_qc_guard_scriptvariant
    BEFORE UPDATE OR DELETE ON quran_core_scriptvariant
    FOR EACH ROW EXECUTE FUNCTION quran_core_guard_scriptvariant();

CREATE OR REPLACE FUNCTION quran_core_guard_tokenscripttext()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_sv_id BIGINT;
BEGIN
    v_sv_id := CASE WHEN TG_OP = 'INSERT' THEN NEW.script_variant_id ELSE OLD.script_variant_id END;
    IF quran_core_script_variant_is_frozen(v_sv_id) THEN
        RAISE EXCEPTION 'DB_IMMUTABLE: Cannot % TokenScriptText for frozen ScriptVariant id=%',
            TG_OP, v_sv_id USING ERRCODE = 'check_violation';
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.script_variant_id IS DISTINCT FROM OLD.script_variant_id THEN
        IF quran_core_script_variant_is_frozen(NEW.script_variant_id) THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot move TokenScriptText into frozen ScriptVariant id=%',
                NEW.script_variant_id USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

DROP TRIGGER IF EXISTS trg_qc_guard_tokenscripttext ON quran_core_tokenscripttext;
CREATE TRIGGER trg_qc_guard_tokenscripttext
    BEFORE INSERT OR UPDATE OR DELETE ON quran_core_tokenscripttext
    FOR EACH ROW EXECUTE FUNCTION quran_core_guard_tokenscripttext();

CREATE OR REPLACE FUNCTION quran_core_guard_scriptfontcompatibility()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_locked BOOLEAN := FALSE;
BEGIN
    PERFORM 1
    FROM quran_core_contentrelease r
    JOIN quran_core_contentreleasescriptvariant p ON p.release_id = r.id
    WHERE p.script_variant_id = OLD.script_variant_id
    ORDER BY r.id
    FOR SHARE OF r;

    SELECT EXISTS (
        SELECT 1
        FROM quran_core_contentrelease r
        JOIN quran_core_contentreleasescriptvariant p ON p.release_id = r.id
        WHERE p.script_variant_id = OLD.script_variant_id
          AND r.status IN ('published', 'superseded', 'rolled_back')
    ) INTO v_locked;

    IF v_locked OR quran_core_asset_pack_is_pinned_locked(OLD.font_pack_id) THEN
        RAISE EXCEPTION 'DB_IMMUTABLE: Cannot delete ScriptFontCompatibility id=% referenced by a locked ContentRelease',
            OLD.id USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_qc_guard_scriptfontcompatibility ON quran_core_scriptfontcompatibility;
CREATE TRIGGER trg_qc_guard_scriptfontcompatibility
    BEFORE DELETE ON quran_core_scriptfontcompatibility
    FOR EACH ROW EXECUTE FUNCTION quran_core_guard_scriptfontcompatibility();

-- ---------------------------------------------------------------------------
-- 7. SearchProfileVersion & AyahSearchProfile
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION quran_core_guard_searchprofileversion()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF quran_core_search_profile_is_frozen(OLD.id) THEN
        IF TG_OP = 'DELETE' THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot delete frozen SearchProfileVersion "%" (id=%)',
                OLD.code, OLD.id USING ERRCODE = 'check_violation';
        END IF;
        IF OLD.validation_status = 'validated' AND NEW.validation_status IS DISTINCT FROM 'validated' THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot un-validate SearchProfileVersion "%" (id=%)',
                OLD.code, OLD.id USING ERRCODE = 'check_violation';
        END IF;
        IF OLD.corpus_id IS DISTINCT FROM NEW.corpus_id
           OR OLD.code IS DISTINCT FROM NEW.code
           OR OLD.version IS DISTINCT FROM NEW.version
           OR OLD.algorithm_version IS DISTINCT FROM NEW.algorithm_version
           OR OLD.source_script_variant_id IS DISTINCT FROM NEW.source_script_variant_id
           OR OLD.includes_legacy_compat IS DISTINCT FROM NEW.includes_legacy_compat
           OR OLD.legacy_source_sha256 IS DISTINCT FROM NEW.legacy_source_sha256
           OR OLD.normalization_config_json IS DISTINCT FROM NEW.normalization_config_json
           OR OLD.ayah_count IS DISTINCT FROM NEW.ayah_count
           OR OLD.profile_sha256 IS DISTINCT FROM NEW.profile_sha256
        THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Frozen SearchProfileVersion "%" immutable columns cannot be modified (id=%)',
                OLD.code, OLD.id USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

DROP TRIGGER IF EXISTS trg_qc_guard_searchprofileversion ON quran_core_searchprofileversion;
CREATE TRIGGER trg_qc_guard_searchprofileversion
    BEFORE UPDATE OR DELETE ON quran_core_searchprofileversion
    FOR EACH ROW EXECUTE FUNCTION quran_core_guard_searchprofileversion();

CREATE OR REPLACE FUNCTION quran_core_guard_ayahsearchprofile()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_sp_id BIGINT;
BEGIN
    v_sp_id := CASE WHEN TG_OP = 'INSERT' THEN NEW.profile_version_id ELSE OLD.profile_version_id END;
    IF quran_core_search_profile_is_frozen(v_sp_id) THEN
        RAISE EXCEPTION 'DB_IMMUTABLE: Cannot % AyahSearchProfile for frozen SearchProfileVersion id=%',
            TG_OP, v_sp_id USING ERRCODE = 'check_violation';
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.profile_version_id IS DISTINCT FROM OLD.profile_version_id THEN
        IF quran_core_search_profile_is_frozen(NEW.profile_version_id) THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot move AyahSearchProfile into frozen SearchProfileVersion id=%',
                NEW.profile_version_id USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

DROP TRIGGER IF EXISTS trg_qc_guard_ayahsearchprofile ON quran_core_ayahsearchprofile;
CREATE TRIGGER trg_qc_guard_ayahsearchprofile
    BEFORE INSERT OR UPDATE OR DELETE ON quran_core_ayahsearchprofile
    FOR EACH ROW EXECUTE FUNCTION quran_core_guard_ayahsearchprofile();

-- ---------------------------------------------------------------------------
-- 8. MushafEdition, MushafLayoutVersion, MushafPage, MushafLine & M2M through-table
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION quran_core_guard_mushafedition()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_locked BOOLEAN := FALSE;
BEGIN
    PERFORM 1
    FROM quran_core_contentrelease r
    JOIN quran_core_contentreleasemushaflayout p ON p.release_id = r.id
    JOIN quran_core_mushaflayoutversion lv ON lv.id = p.layout_version_id
    WHERE lv.edition_id = OLD.id
    ORDER BY r.id
    FOR SHARE OF r;

    SELECT EXISTS (
        SELECT 1
        FROM quran_core_contentrelease r
        JOIN quran_core_contentreleasemushaflayout p ON p.release_id = r.id
        JOIN quran_core_mushaflayoutversion lv ON lv.id = p.layout_version_id
        WHERE lv.edition_id = OLD.id
          AND r.status IN ('published', 'superseded', 'rolled_back')
    ) INTO v_locked;

    IF v_locked THEN
        IF TG_OP = 'DELETE' THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot delete MushafEdition "%" referenced by a locked ContentRelease',
                OLD.code USING ERRCODE = 'check_violation';
        END IF;
        IF OLD.corpus_id IS DISTINCT FROM NEW.corpus_id
           OR OLD.code IS DISTINCT FROM NEW.code
           OR OLD.expected_page_count IS DISTINCT FROM NEW.expected_page_count
           OR OLD.nominal_lines_per_page IS DISTINCT FROM NEW.nominal_lines_per_page
        THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Frozen MushafEdition "%" identity columns cannot be modified',
                OLD.code USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

DROP TRIGGER IF EXISTS trg_qc_guard_mushafedition ON quran_core_mushafedition;
CREATE TRIGGER trg_qc_guard_mushafedition
    BEFORE UPDATE OR DELETE ON quran_core_mushafedition
    FOR EACH ROW EXECUTE FUNCTION quran_core_guard_mushafedition();

CREATE OR REPLACE FUNCTION quran_core_guard_mushaflayoutversion()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF quran_core_layout_version_is_frozen(OLD.id, FALSE) THEN
        IF TG_OP = 'DELETE' THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot delete frozen MushafLayoutVersion id=%',
                OLD.id USING ERRCODE = 'check_violation';
        END IF;
        IF OLD.validation_status = 'validated' AND NEW.validation_status IS DISTINCT FROM 'validated' THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot un-validate MushafLayoutVersion id=%',
                OLD.id USING ERRCODE = 'check_violation';
        END IF;
        IF OLD.edition_id IS DISTINCT FROM NEW.edition_id
           OR OLD.version IS DISTINCT FROM NEW.version
           OR OLD.source_version_id IS DISTINCT FROM NEW.source_version_id
           OR OLD.import_batch_id IS DISTINCT FROM NEW.import_batch_id
           OR OLD.layout_source_sha256 IS DISTINCT FROM NEW.layout_source_sha256
           OR OLD.content_sha256 IS DISTINCT FROM NEW.content_sha256
           OR OLD.page_count IS DISTINCT FROM NEW.page_count
           OR OLD.line_count IS DISTINCT FROM NEW.line_count
           OR OLD.ayah_line_count IS DISTINCT FROM NEW.ayah_line_count
           OR OLD.surah_heading_count IS DISTINCT FROM NEW.surah_heading_count
           OR OLD.basmallah_line_count IS DISTINCT FROM NEW.basmallah_line_count
           OR OLD.covered_token_count IS DISTINCT FROM NEW.covered_token_count
        THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Frozen MushafLayoutVersion id=% immutable columns cannot be modified',
                OLD.id USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

DROP TRIGGER IF EXISTS trg_qc_guard_mushaflayoutversion ON quran_core_mushaflayoutversion;
CREATE TRIGGER trg_qc_guard_mushaflayoutversion
    BEFORE UPDATE OR DELETE ON quran_core_mushaflayoutversion
    FOR EACH ROW EXECUTE FUNCTION quran_core_guard_mushaflayoutversion();

CREATE OR REPLACE FUNCTION quran_core_guard_mushaf_layout_child()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_lv_id BIGINT;
BEGIN
    v_lv_id := CASE WHEN TG_OP = 'INSERT' THEN NEW.layout_version_id ELSE OLD.layout_version_id END;
    IF quran_core_layout_version_is_frozen(v_lv_id, FALSE) THEN
        RAISE EXCEPTION 'DB_IMMUTABLE: Cannot % % for frozen MushafLayoutVersion id=%',
            TG_OP, TG_TABLE_NAME, v_lv_id USING ERRCODE = 'check_violation';
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.layout_version_id IS DISTINCT FROM OLD.layout_version_id THEN
        IF quran_core_layout_version_is_frozen(NEW.layout_version_id, FALSE) THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot move % into frozen MushafLayoutVersion id=%',
                TG_TABLE_NAME, NEW.layout_version_id USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

DROP TRIGGER IF EXISTS trg_qc_guard_mushafpage ON quran_core_mushafpage;
CREATE TRIGGER trg_qc_guard_mushafpage
    BEFORE INSERT OR UPDATE OR DELETE ON quran_core_mushafpage
    FOR EACH ROW EXECUTE FUNCTION quran_core_guard_mushaf_layout_child();

DROP TRIGGER IF EXISTS trg_qc_guard_mushafline ON quran_core_mushafline;
CREATE TRIGGER trg_qc_guard_mushafline
    BEFORE INSERT OR UPDATE OR DELETE ON quran_core_mushafline
    FOR EACH ROW EXECUTE FUNCTION quran_core_guard_mushaf_layout_child();

CREATE OR REPLACE FUNCTION quran_core_guard_layout_equiv_sources()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_lv_id BIGINT;
BEGIN
    v_lv_id := CASE WHEN TG_OP = 'INSERT' THEN NEW.mushaflayoutversion_id ELSE OLD.mushaflayoutversion_id END;
    IF quran_core_layout_version_is_frozen(v_lv_id, TRUE) THEN
        RAISE EXCEPTION 'DB_IMMUTABLE: Cannot % equivalent_source_versions for release-pinned MushafLayoutVersion id=%',
            TG_OP, v_lv_id USING ERRCODE = 'check_violation';
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.mushaflayoutversion_id IS DISTINCT FROM OLD.mushaflayoutversion_id THEN
        IF quran_core_layout_version_is_frozen(NEW.mushaflayoutversion_id, TRUE) THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot move equivalent_source_versions into release-pinned MushafLayoutVersion id=%',
                NEW.mushaflayoutversion_id USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

DROP TRIGGER IF EXISTS trg_qc_guard_layout_equiv_sources ON quran_core_mushaflayoutversion_equivalent_source_versions;
CREATE TRIGGER trg_qc_guard_layout_equiv_sources
    BEFORE INSERT OR UPDATE OR DELETE ON quran_core_mushaflayoutversion_equivalent_source_versions
    FOR EACH ROW EXECUTE FUNCTION quran_core_guard_layout_equiv_sources();

-- ---------------------------------------------------------------------------
-- 9. AssetPack, AssetFile (blocks CASCADE delete!), and RenderProfile
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION quran_core_guard_assetpack()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF quran_core_asset_pack_is_pinned_locked(OLD.id) THEN
        IF TG_OP = 'DELETE' THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot delete AssetPack "%" pinned to a locked ContentRelease',
                OLD.code USING ERRCODE = 'check_violation';
        END IF;
        IF OLD.code IS DISTINCT FROM NEW.code
           OR OLD.version IS DISTINCT FROM NEW.version
           OR OLD.pack_tier IS DISTINCT FROM NEW.pack_tier
           OR OLD.asset_kind IS DISTINCT FROM NEW.asset_kind
           OR OLD.file_count IS DISTINCT FROM NEW.file_count
           OR OLD.total_raw_bytes IS DISTINCT FROM NEW.total_raw_bytes
           OR OLD.total_transfer_bytes IS DISTINCT FROM NEW.total_transfer_bytes
           OR OLD.manifest_sha256 IS DISTINCT FROM NEW.manifest_sha256
           OR OLD.source_version_id IS DISTINCT FROM NEW.source_version_id
        THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Release-pinned AssetPack "%" immutable columns cannot be modified',
                OLD.code USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

DROP TRIGGER IF EXISTS trg_qc_guard_assetpack ON quran_core_assetpack;
CREATE TRIGGER trg_qc_guard_assetpack
    BEFORE UPDATE OR DELETE ON quran_core_assetpack
    FOR EACH ROW EXECUTE FUNCTION quran_core_guard_assetpack();

CREATE OR REPLACE FUNCTION quran_core_guard_assetfile()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_pack_id BIGINT;
BEGIN
    v_pack_id := CASE WHEN TG_OP = 'INSERT' THEN NEW.pack_id ELSE OLD.pack_id END;
    IF quran_core_asset_pack_is_pinned_locked(v_pack_id) THEN
        RAISE EXCEPTION 'DB_IMMUTABLE: Cannot % AssetFile belonging to release-pinned AssetPack id=%',
            TG_OP, v_pack_id USING ERRCODE = 'check_violation';
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.pack_id IS DISTINCT FROM OLD.pack_id THEN
        IF quran_core_asset_pack_is_pinned_locked(NEW.pack_id) THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot move AssetFile into release-pinned AssetPack id=%',
                NEW.pack_id USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

DROP TRIGGER IF EXISTS trg_qc_guard_assetfile ON quran_core_assetfile;
CREATE TRIGGER trg_qc_guard_assetfile
    BEFORE INSERT OR UPDATE OR DELETE ON quran_core_assetfile
    FOR EACH ROW EXECUTE FUNCTION quran_core_guard_assetfile();

CREATE OR REPLACE FUNCTION quran_core_guard_renderprofile()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF quran_core_render_profile_is_frozen(OLD.id) THEN
        IF TG_OP = 'DELETE' THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot delete frozen RenderProfile "%" (id=%)',
                OLD.code, OLD.id USING ERRCODE = 'check_violation';
        END IF;
        IF OLD.validation_status = 'validated' AND NEW.validation_status IS DISTINCT FROM 'validated' THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot un-validate RenderProfile "%" (id=%)',
                OLD.code, OLD.id USING ERRCODE = 'check_violation';
        END IF;
        IF OLD.code IS DISTINCT FROM NEW.code
           OR OLD.version IS DISTINCT FROM NEW.version
           OR OLD.corpus_id IS DISTINCT FROM NEW.corpus_id
           OR OLD.reading_mode IS DISTINCT FROM NEW.reading_mode
           OR OLD.script_variant_id IS DISTINCT FROM NEW.script_variant_id
           OR OLD.layout_version_id IS DISTINCT FROM NEW.layout_version_id
           OR OLD.font_pack_id IS DISTINCT FROM NEW.font_pack_id
           OR OLD.surah_header_pack_id IS DISTINCT FROM NEW.surah_header_pack_id
           OR OLD.juz_header_pack_id IS DISTINCT FROM NEW.juz_header_pack_id
           OR OLD.rendering_engine IS DISTINCT FROM NEW.rendering_engine
           OR OLD.algorithm_version IS DISTINCT FROM NEW.algorithm_version
           OR OLD.required_assets_json IS DISTINCT FROM NEW.required_assets_json
           OR OLD.renderer_config_json IS DISTINCT FROM NEW.renderer_config_json
           OR OLD.is_private_research_only IS DISTINCT FROM NEW.is_private_research_only
           OR OLD.profile_sha256 IS DISTINCT FROM NEW.profile_sha256
        THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Frozen RenderProfile "%" immutable columns cannot be modified (id=%)',
                OLD.code, OLD.id USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

DROP TRIGGER IF EXISTS trg_qc_guard_renderprofile ON quran_core_renderprofile;
CREATE TRIGGER trg_qc_guard_renderprofile
    BEFORE UPDATE OR DELETE ON quran_core_renderprofile
    FOR EACH ROW EXECUTE FUNCTION quran_core_guard_renderprofile();

-- ---------------------------------------------------------------------------
-- 10. MutashabihatPhrase & MutashabihatOccurrence (provenance frozen; live editorial preserved)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION quran_core_mutashabihat_source_is_pinned_locked(p_sv_id BIGINT)
RETURNS BOOLEAN
LANGUAGE plpgsql
AS $$
DECLARE
    v_locked BOOLEAN := FALSE;
BEGIN
    IF p_sv_id IS NULL THEN
        RETURN FALSE;
    END IF;
    PERFORM 1
    FROM quran_core_contentrelease r
    JOIN quran_core_contentreleasemutashabihat p ON p.release_id = r.id
    WHERE p.source_version_id = p_sv_id
    ORDER BY r.id
    FOR SHARE OF r;

    SELECT EXISTS (
        SELECT 1
        FROM quran_core_contentrelease r
        JOIN quran_core_contentreleasemutashabihat p ON p.release_id = r.id
        WHERE p.source_version_id = p_sv_id
          AND r.status IN ('published', 'superseded', 'rolled_back')
    ) INTO v_locked;
    RETURN v_locked;
END;
$$;

CREATE OR REPLACE FUNCTION quran_core_guard_mutashabihatphrase()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF quran_core_mutashabihat_source_is_pinned_locked(OLD.source_version_id) THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot delete MutashabihatPhrase id=% whose source_version is pinned to a locked ContentRelease',
                OLD.id USING ERRCODE = 'check_violation';
        END IF;
        RETURN OLD;
    END IF;

    IF OLD.corpus_id IS DISTINCT FROM NEW.corpus_id
       OR OLD.source_version_id IS DISTINCT FROM NEW.source_version_id
       OR OLD.import_batch_id IS DISTINCT FROM NEW.import_batch_id
       OR OLD.raw_source_record_id IS DISTINCT FROM NEW.raw_source_record_id
       OR OLD.external_phrase_id IS DISTINCT FROM NEW.external_phrase_id
       OR OLD.source_ayah_id IS DISTINCT FROM NEW.source_ayah_id
       OR OLD.original_source_word_from IS DISTINCT FROM NEW.original_source_word_from
       OR OLD.original_source_word_to IS DISTINCT FROM NEW.original_source_word_to
       OR OLD.upstream_declared_surahs IS DISTINCT FROM NEW.upstream_declared_surahs
       OR OLD.upstream_declared_ayahs IS DISTINCT FROM NEW.upstream_declared_ayahs
       OR OLD.upstream_declared_count IS DISTINCT FROM NEW.upstream_declared_count
    THEN
        RAISE EXCEPTION 'DB_IMMUTABLE: MutashabihatPhrase id=% upstream provenance fields are immutable',
            OLD.id USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_qc_guard_mutashabihatphrase ON quran_core_mutashabihatphrase;
CREATE TRIGGER trg_qc_guard_mutashabihatphrase
    BEFORE UPDATE OR DELETE ON quran_core_mutashabihatphrase
    FOR EACH ROW EXECUTE FUNCTION quran_core_guard_mutashabihatphrase();

CREATE OR REPLACE FUNCTION quran_core_guard_mutashabihatoccurrence()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF quran_core_mutashabihat_source_is_pinned_locked(OLD.source_version_id) THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot delete MutashabihatOccurrence id=% whose source_version is pinned to a locked ContentRelease',
                OLD.id USING ERRCODE = 'check_violation';
        END IF;
        RETURN OLD;
    END IF;

    IF OLD.corpus_id IS DISTINCT FROM NEW.corpus_id
       OR OLD.source_version_id IS DISTINCT FROM NEW.source_version_id
       OR OLD.phrase_id IS DISTINCT FROM NEW.phrase_id
       OR OLD.ayah_id IS DISTINCT FROM NEW.ayah_id
       OR OLD.raw_source_record_id IS DISTINCT FROM NEW.raw_source_record_id
       OR OLD.raw_sequence_index IS DISTINCT FROM NEW.raw_sequence_index
       OR OLD.is_editorial_addition IS DISTINCT FROM NEW.is_editorial_addition
       OR OLD.original_word_from IS DISTINCT FROM NEW.original_word_from
       OR OLD.original_word_to IS DISTINCT FROM NEW.original_word_to
    THEN
        RAISE EXCEPTION 'DB_IMMUTABLE: MutashabihatOccurrence id=% upstream provenance fields are immutable',
            OLD.id USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_qc_guard_mutashabihatoccurrence ON quran_core_mutashabihatoccurrence;
CREATE TRIGGER trg_qc_guard_mutashabihatoccurrence
    BEFORE UPDATE OR DELETE ON quran_core_mutashabihatoccurrence
    FOR EACH ROW EXECUTE FUNCTION quran_core_guard_mutashabihatoccurrence();
"""

PG_REVERSE_SQL = r"""
DROP TRIGGER IF EXISTS trg_qc_guard_mutashabihatoccurrence ON quran_core_mutashabihatoccurrence;
DROP TRIGGER IF EXISTS trg_qc_guard_mutashabihatphrase ON quran_core_mutashabihatphrase;
DROP TRIGGER IF EXISTS trg_qc_guard_renderprofile ON quran_core_renderprofile;
DROP TRIGGER IF EXISTS trg_qc_guard_assetfile ON quran_core_assetfile;
DROP TRIGGER IF EXISTS trg_qc_guard_assetpack ON quran_core_assetpack;
DROP TRIGGER IF EXISTS trg_qc_guard_layout_equiv_sources ON quran_core_mushaflayoutversion_equivalent_source_versions;
DROP TRIGGER IF EXISTS trg_qc_guard_mushafline ON quran_core_mushafline;
DROP TRIGGER IF EXISTS trg_qc_guard_mushafpage ON quran_core_mushafpage;
DROP TRIGGER IF EXISTS trg_qc_guard_mushaflayoutversion ON quran_core_mushaflayoutversion;
DROP TRIGGER IF EXISTS trg_qc_guard_mushafedition ON quran_core_mushafedition;
DROP TRIGGER IF EXISTS trg_qc_guard_ayahsearchprofile ON quran_core_ayahsearchprofile;
DROP TRIGGER IF EXISTS trg_qc_guard_searchprofileversion ON quran_core_searchprofileversion;
DROP TRIGGER IF EXISTS trg_qc_guard_scriptfontcompatibility ON quran_core_scriptfontcompatibility;
DROP TRIGGER IF EXISTS trg_qc_guard_tokenscripttext ON quran_core_tokenscripttext;
DROP TRIGGER IF EXISTS trg_qc_guard_scriptvariant ON quran_core_scriptvariant;
DROP TRIGGER IF EXISTS trg_qc_guard_editorialcorrection ON quran_core_editorialcorrection;
DROP TRIGGER IF EXISTS trg_qc_guard_sourceversion ON quran_core_sourceversion;
DROP TRIGGER IF EXISTS trg_qc_guard_qurandivision ON quran_core_qurandivision;
DROP TRIGGER IF EXISTS trg_qc_guard_qurantoken ON quran_core_qurantoken;
DROP TRIGGER IF EXISTS trg_qc_guard_ayah ON quran_core_ayah;
DROP TRIGGER IF EXISTS trg_qc_guard_surah ON quran_core_surah;
DROP TRIGGER IF EXISTS trg_qc_guard_qurancorpus ON quran_core_qurancorpus;
DROP TRIGGER IF EXISTS trg_qc_guard_rawsourcerecord ON quran_core_rawsourcerecord;
DROP TRIGGER IF EXISTS trg_qc_guard_pin_renderprofile ON quran_core_contentreleaserenderprofile;
DROP TRIGGER IF EXISTS trg_qc_guard_pin_mushaflayout ON quran_core_contentreleasemushaflayout;
DROP TRIGGER IF EXISTS trg_qc_guard_pin_mutashabihat ON quran_core_contentreleasemutashabihat;
DROP TRIGGER IF EXISTS trg_qc_guard_pin_searchprofile ON quran_core_contentreleasesearchprofile;
DROP TRIGGER IF EXISTS trg_qc_guard_pin_scriptvariant ON quran_core_contentreleasescriptvariant;
DROP TRIGGER IF EXISTS trg_qc_guard_pin_assetpack ON quran_core_contentreleaseassetpack;
DROP TRIGGER IF EXISTS trg_qc_guard_pin_correction ON quran_core_contentreleasecorrection;
DROP TRIGGER IF EXISTS trg_qc_guard_pin_sourceversion ON quran_core_contentreleasesourceversion;
DROP TRIGGER IF EXISTS trg_qc_guard_contentrelease ON quran_core_contentrelease;

DROP FUNCTION IF EXISTS quran_core_guard_mutashabihatoccurrence();
DROP FUNCTION IF EXISTS quran_core_guard_mutashabihatphrase();
DROP FUNCTION IF EXISTS quran_core_mutashabihat_source_is_pinned_locked(BIGINT);
DROP FUNCTION IF EXISTS quran_core_guard_renderprofile();
DROP FUNCTION IF EXISTS quran_core_guard_assetfile();
DROP FUNCTION IF EXISTS quran_core_guard_assetpack();
DROP FUNCTION IF EXISTS quran_core_guard_layout_equiv_sources();
DROP FUNCTION IF EXISTS quran_core_guard_mushaf_layout_child();
DROP FUNCTION IF EXISTS quran_core_guard_mushaflayoutversion();
DROP FUNCTION IF EXISTS quran_core_guard_mushafedition();
DROP FUNCTION IF EXISTS quran_core_guard_ayahsearchprofile();
DROP FUNCTION IF EXISTS quran_core_guard_searchprofileversion();
DROP FUNCTION IF EXISTS quran_core_guard_scriptfontcompatibility();
DROP FUNCTION IF EXISTS quran_core_guard_tokenscripttext();
DROP FUNCTION IF EXISTS quran_core_guard_scriptvariant();
DROP FUNCTION IF EXISTS quran_core_guard_editorialcorrection();
DROP FUNCTION IF EXISTS quran_core_guard_sourceversion();
DROP FUNCTION IF EXISTS quran_core_guard_canonical_corpus_child();
DROP FUNCTION IF EXISTS quran_core_guard_qurancorpus();
DROP FUNCTION IF EXISTS quran_core_guard_rawsourcerecord();
DROP FUNCTION IF EXISTS quran_core_guard_release_pin();
DROP FUNCTION IF EXISTS quran_core_guard_contentrelease();
DROP FUNCTION IF EXISTS quran_core_render_profile_is_frozen(BIGINT);
DROP FUNCTION IF EXISTS quran_core_asset_pack_is_pinned_locked(BIGINT);
DROP FUNCTION IF EXISTS quran_core_layout_version_is_frozen(BIGINT, BOOLEAN);
DROP FUNCTION IF EXISTS quran_core_search_profile_is_frozen(BIGINT);
DROP FUNCTION IF EXISTS quran_core_script_variant_is_frozen(BIGINT);
DROP FUNCTION IF EXISTS quran_core_corpus_has_locked_release(BIGINT);
DROP FUNCTION IF EXISTS quran_core_release_is_locked(BIGINT);
DROP FUNCTION IF EXISTS quran_core_is_locked_status(TEXT);
"""


def install_pg_immutability_triggers(apps, schema_editor):
    if schema_editor.connection.vendor != "postgresql":
        return
    with schema_editor.connection.cursor() as cursor:
        cursor.execute(PG_FORWARD_SQL)


def remove_pg_immutability_triggers(apps, schema_editor):
    if schema_editor.connection.vendor != "postgresql":
        return
    with schema_editor.connection.cursor() as cursor:
        cursor.execute(PG_REVERSE_SQL)


class Migration(migrations.Migration):
    dependencies = [
        ("quran_core", "0006_phase4_mushaf_layout_and_profiles"),
    ]

    operations = [
        migrations.RunPython(
            install_pg_immutability_triggers,
            remove_pg_immutability_triggers,
        ),
    ]
