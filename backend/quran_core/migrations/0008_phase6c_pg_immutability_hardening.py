"""Hardened PostgreSQL immutability triggers and isolated guard schema (Phase 6C).

Addresses security review findings on PostgreSQL immutability:
- Isolates all 30 immutability functions (21 trigger functions + 9 helper functions backing 32
  triggers) in a dedicated schema (`quran_core_guard`) owned by the migration role with
  `REVOKE ALL ON SCHEMA quran_core_guard FROM PUBLIC` and `REVOKE ALL ON FUNCTION ... FROM PUBLIC`.
- Declares every guard and helper function `SECURITY DEFINER SET search_path = pg_catalog, pg_temp`
  with explicit schema-qualified table and helper function references, defeating `pg_temp`
  temp-table shadowing, temp-function shadowing, and custom-schema `search_path` hijacking even if
  an ordinary role holds `TEMP` or `CREATE` on another schema.
- Removes legacy unqualified `public.quran_core_*` functions while keeping database-wide (`TEMP`)
  and shared-schema (`CREATE ON SCHEMA public`) privilege provisioning strictly outside application
  migrations (documented in `deployment/PROVISIONING.md` and `deployment/MIGRATION.md`, and
  enforced by `python manage.py check_pg_runtime_security`) so reversing this migration never
  broadens pre-existing database privileges.
- Extends `ContentRelease` guard to `BEFORE INSERT OR UPDATE OR DELETE` (blocking direct INSERT
  into locked statuses and freezing `created_at` on locked rows).
- Enforces a strict deadlock-free row-lock hierarchy across triggers and `publish_release()`:
  1. `QuranCorpus` -> 2. `SourceVersion` / `EditorialCorrection` / `AssetPack` -> 3. `ContentRelease`
  serializing even single-transaction release creation + publication against concurrent mutations.

SQLite behavior:
- Safely no-ops when `connection.vendor != "postgresql"`.
"""

from __future__ import annotations

import importlib
import re

from django.db import migrations

_IDENT_RE = re.compile(r"^[a-zA-Z_][a-zA-Z0-9_$]*$")
GUARD_SCHEMA = "quran_core_guard"


def _quote_ident(name: str) -> str:
    if not _IDENT_RE.match(name):
        raise ValueError(f"Unsafe PostgreSQL identifier: {name!r}")
    return f'"{name}"'


def _build_forward_sql(data_schema: str) -> str:
    s = _quote_ident(data_schema)
    g = _quote_ident(GUARD_SCHEMA)

    return f"""
-- ---------------------------------------------------------------------------
-- 0. Remove legacy unqualified triggers & functions from migration 0007 and
--    create the isolated `quran_core_guard` schema (DB-wide TEMP/public ACLs
--    are managed by DBA provisioning & verified by check_pg_runtime_security).
-- ---------------------------------------------------------------------------
DROP TRIGGER IF EXISTS trg_qc_guard_mutashabihatoccurrence ON {s}."quran_core_mutashabihatoccurrence";
DROP TRIGGER IF EXISTS trg_qc_guard_mutashabihatphrase ON {s}."quran_core_mutashabihatphrase";
DROP TRIGGER IF EXISTS trg_qc_guard_renderprofile ON {s}."quran_core_renderprofile";
DROP TRIGGER IF EXISTS trg_qc_guard_assetfile ON {s}."quran_core_assetfile";
DROP TRIGGER IF EXISTS trg_qc_guard_assetpack ON {s}."quran_core_assetpack";
DROP TRIGGER IF EXISTS trg_qc_guard_layout_equiv_sources ON {s}."quran_core_mushaflayoutversion_equivalent_source_versions";
DROP TRIGGER IF EXISTS trg_qc_guard_mushafline ON {s}."quran_core_mushafline";
DROP TRIGGER IF EXISTS trg_qc_guard_mushafpage ON {s}."quran_core_mushafpage";
DROP TRIGGER IF EXISTS trg_qc_guard_mushaflayoutversion ON {s}."quran_core_mushaflayoutversion";
DROP TRIGGER IF EXISTS trg_qc_guard_mushafedition ON {s}."quran_core_mushafedition";
DROP TRIGGER IF EXISTS trg_qc_guard_ayahsearchprofile ON {s}."quran_core_ayahsearchprofile";
DROP TRIGGER IF EXISTS trg_qc_guard_searchprofileversion ON {s}."quran_core_searchprofileversion";
DROP TRIGGER IF EXISTS trg_qc_guard_scriptfontcompatibility ON {s}."quran_core_scriptfontcompatibility";
DROP TRIGGER IF EXISTS trg_qc_guard_tokenscripttext ON {s}."quran_core_tokenscripttext";
DROP TRIGGER IF EXISTS trg_qc_guard_scriptvariant ON {s}."quran_core_scriptvariant";
DROP TRIGGER IF EXISTS trg_qc_guard_editorialcorrection ON {s}."quran_core_editorialcorrection";
DROP TRIGGER IF EXISTS trg_qc_guard_sourceversion ON {s}."quran_core_sourceversion";
DROP TRIGGER IF EXISTS trg_qc_guard_qurandivision ON {s}."quran_core_qurandivision";
DROP TRIGGER IF EXISTS trg_qc_guard_qurantoken ON {s}."quran_core_qurantoken";
DROP TRIGGER IF EXISTS trg_qc_guard_ayah ON {s}."quran_core_ayah";
DROP TRIGGER IF EXISTS trg_qc_guard_surah ON {s}."quran_core_surah";
DROP TRIGGER IF EXISTS trg_qc_guard_qurancorpus ON {s}."quran_core_qurancorpus";
DROP TRIGGER IF EXISTS trg_qc_guard_rawsourcerecord ON {s}."quran_core_rawsourcerecord";
DROP TRIGGER IF EXISTS trg_qc_guard_pin_renderprofile ON {s}."quran_core_contentreleaserenderprofile";
DROP TRIGGER IF EXISTS trg_qc_guard_pin_mushaflayout ON {s}."quran_core_contentreleasemushaflayout";
DROP TRIGGER IF EXISTS trg_qc_guard_pin_mutashabihat ON {s}."quran_core_contentreleasemutashabihat";
DROP TRIGGER IF EXISTS trg_qc_guard_pin_searchprofile ON {s}."quran_core_contentreleasesearchprofile";
DROP TRIGGER IF EXISTS trg_qc_guard_pin_scriptvariant ON {s}."quran_core_contentreleasescriptvariant";
DROP TRIGGER IF EXISTS trg_qc_guard_pin_assetpack ON {s}."quran_core_contentreleaseassetpack";
DROP TRIGGER IF EXISTS trg_qc_guard_pin_correction ON {s}."quran_core_contentreleasecorrection";
DROP TRIGGER IF EXISTS trg_qc_guard_pin_sourceversion ON {s}."quran_core_contentreleasesourceversion";
DROP TRIGGER IF EXISTS trg_qc_guard_contentrelease ON {s}."quran_core_contentrelease";

DROP FUNCTION IF EXISTS {s}."quran_core_guard_mutashabihatoccurrence"();
DROP FUNCTION IF EXISTS {s}."quran_core_guard_mutashabihatphrase"();
DROP FUNCTION IF EXISTS {s}."quran_core_mutashabihat_source_is_pinned_locked"(BIGINT);
DROP FUNCTION IF EXISTS {s}."quran_core_guard_renderprofile"();
DROP FUNCTION IF EXISTS {s}."quran_core_guard_assetfile"();
DROP FUNCTION IF EXISTS {s}."quran_core_guard_assetpack"();
DROP FUNCTION IF EXISTS {s}."quran_core_guard_layout_equiv_sources"();
DROP FUNCTION IF EXISTS {s}."quran_core_guard_mushaf_layout_child"();
DROP FUNCTION IF EXISTS {s}."quran_core_guard_mushaflayoutversion"();
DROP FUNCTION IF EXISTS {s}."quran_core_guard_mushafedition"();
DROP FUNCTION IF EXISTS {s}."quran_core_guard_ayahsearchprofile"();
DROP FUNCTION IF EXISTS {s}."quran_core_guard_searchprofileversion"();
DROP FUNCTION IF EXISTS {s}."quran_core_guard_scriptfontcompatibility"();
DROP FUNCTION IF EXISTS {s}."quran_core_guard_tokenscripttext"();
DROP FUNCTION IF EXISTS {s}."quran_core_guard_scriptvariant"();
DROP FUNCTION IF EXISTS {s}."quran_core_guard_editorialcorrection"();
DROP FUNCTION IF EXISTS {s}."quran_core_guard_sourceversion"();
DROP FUNCTION IF EXISTS {s}."quran_core_guard_canonical_corpus_child"();
DROP FUNCTION IF EXISTS {s}."quran_core_guard_qurancorpus"();
DROP FUNCTION IF EXISTS {s}."quran_core_guard_rawsourcerecord"();
DROP FUNCTION IF EXISTS {s}."quran_core_guard_release_pin"();
DROP FUNCTION IF EXISTS {s}."quran_core_guard_contentrelease"();
DROP FUNCTION IF EXISTS {s}."quran_core_render_profile_is_frozen"(BIGINT);
DROP FUNCTION IF EXISTS {s}."quran_core_asset_pack_is_pinned_locked"(BIGINT);
DROP FUNCTION IF EXISTS {s}."quran_core_layout_version_is_frozen"(BIGINT, BOOLEAN);
DROP FUNCTION IF EXISTS {s}."quran_core_search_profile_is_frozen"(BIGINT);
DROP FUNCTION IF EXISTS {s}."quran_core_script_variant_is_frozen"(BIGINT);
DROP FUNCTION IF EXISTS {s}."quran_core_corpus_has_locked_release"(BIGINT);
DROP FUNCTION IF EXISTS {s}."quran_core_release_is_locked"(BIGINT);
DROP FUNCTION IF EXISTS {s}."quran_core_is_locked_status"(TEXT);

CREATE SCHEMA IF NOT EXISTS {g};
REVOKE ALL ON SCHEMA {g} FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- Shared SECURITY DEFINER helper functions in isolated schema {g}
-- Every function pins `SET search_path = pg_catalog, pg_temp` and explicitly
-- schema-qualifies all table and function references.
--
-- Canonical row-lock order (deadlock-free across triggers and publish_release):
--   1. {s}.quran_core_qurancorpus
--   2. {s}.quran_core_sourceversion / editorialcorrection / assetpack
--   3. {s}.quran_core_contentrelease (ordered by id)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION {g}."is_locked_status"(p_status TEXT)
RETURNS BOOLEAN
LANGUAGE SQL
IMMUTABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
    SELECT p_status IN ('published', 'superseded', 'rolled_back');
$$;
REVOKE ALL ON FUNCTION {g}."is_locked_status"(TEXT) FROM PUBLIC;

-- Lock parent QuranCorpus FOR SHARE, then ContentRelease FOR SHARE, and return TRUE if locked.
CREATE OR REPLACE FUNCTION {g}."release_is_locked"(p_release_id BIGINT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_corpus_id BIGINT;
    v_status TEXT;
BEGIN
    IF p_release_id IS NULL THEN
        RETURN FALSE;
    END IF;

    SELECT corpus_id INTO v_corpus_id
    FROM {s}."quran_core_contentrelease"
    WHERE id = p_release_id;

    IF v_corpus_id IS NOT NULL THEN
        PERFORM 1
        FROM {s}."quran_core_qurancorpus"
        WHERE id = v_corpus_id
        FOR SHARE;
    END IF;

    SELECT status INTO v_status
    FROM {s}."quran_core_contentrelease"
    WHERE id = p_release_id
    FOR SHARE;

    RETURN v_status IS NOT NULL AND {g}."is_locked_status"(v_status);
END;
$$;
REVOKE ALL ON FUNCTION {g}."release_is_locked"(BIGINT) FROM PUBLIC;

-- Lock QuranCorpus FOR SHARE, then all ContentRelease rows for that corpus FOR SHARE.
CREATE OR REPLACE FUNCTION {g}."corpus_has_locked_release"(p_corpus_id BIGINT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_locked BOOLEAN := FALSE;
BEGIN
    IF p_corpus_id IS NULL THEN
        RETURN FALSE;
    END IF;

    PERFORM 1
    FROM {s}."quran_core_qurancorpus"
    WHERE id = p_corpus_id
    FOR SHARE;

    PERFORM 1
    FROM {s}."quran_core_contentrelease"
    WHERE corpus_id = p_corpus_id
    ORDER BY id
    FOR SHARE;

    SELECT EXISTS (
        SELECT 1
        FROM {s}."quran_core_contentrelease"
        WHERE corpus_id = p_corpus_id
          AND status IN ('published', 'superseded', 'rolled_back')
    ) INTO v_locked;
    RETURN v_locked;
END;
$$;
REVOKE ALL ON FUNCTION {g}."corpus_has_locked_release"(BIGINT) FROM PUBLIC;

-- Check if a ScriptVariant is validated or pinned (directly or via RenderProfile) to a locked release.
CREATE OR REPLACE FUNCTION {g}."script_variant_is_frozen"(p_sv_id BIGINT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_corpus_id BIGINT;
    v_status TEXT;
    v_locked BOOLEAN := FALSE;
BEGIN
    IF p_sv_id IS NULL THEN
        RETURN FALSE;
    END IF;

    SELECT corpus_id INTO v_corpus_id
    FROM {s}."quran_core_scriptvariant"
    WHERE id = p_sv_id;

    IF v_corpus_id IS NOT NULL THEN
        PERFORM 1
        FROM {s}."quran_core_qurancorpus"
        WHERE id = v_corpus_id
        FOR SHARE;
    END IF;

    SELECT validation_status INTO v_status
    FROM {s}."quran_core_scriptvariant"
    WHERE id = p_sv_id
    FOR SHARE;

    IF v_status = 'validated' THEN
        RETURN TRUE;
    END IF;

    PERFORM 1
    FROM {s}."quran_core_contentrelease" r
    WHERE r.id IN (
        SELECT p.release_id
        FROM {s}."quran_core_contentreleasescriptvariant" p
        WHERE p.script_variant_id = p_sv_id
        UNION
        SELECT rp_pin.release_id
        FROM {s}."quran_core_contentreleaserenderprofile" rp_pin
        JOIN {s}."quran_core_renderprofile" rp ON rp.id = rp_pin.render_profile_id
        WHERE rp.script_variant_id = p_sv_id
    )
    ORDER BY r.id
    FOR SHARE OF r;

    SELECT EXISTS (
        SELECT 1
        FROM {s}."quran_core_contentrelease" r
        WHERE r.status IN ('published', 'superseded', 'rolled_back')
          AND r.id IN (
              SELECT p.release_id
              FROM {s}."quran_core_contentreleasescriptvariant" p
              WHERE p.script_variant_id = p_sv_id
              UNION
              SELECT rp_pin.release_id
              FROM {s}."quran_core_contentreleaserenderprofile" rp_pin
              JOIN {s}."quran_core_renderprofile" rp ON rp.id = rp_pin.render_profile_id
              WHERE rp.script_variant_id = p_sv_id
          )
    ) INTO v_locked;
    RETURN v_locked;
END;
$$;
REVOKE ALL ON FUNCTION {g}."script_variant_is_frozen"(BIGINT) FROM PUBLIC;

-- Check if a SearchProfileVersion is validated or pinned to any locked ContentRelease.
CREATE OR REPLACE FUNCTION {g}."search_profile_is_frozen"(p_sp_id BIGINT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_corpus_id BIGINT;
    v_status TEXT;
    v_locked BOOLEAN := FALSE;
BEGIN
    IF p_sp_id IS NULL THEN
        RETURN FALSE;
    END IF;

    SELECT corpus_id INTO v_corpus_id
    FROM {s}."quran_core_searchprofileversion"
    WHERE id = p_sp_id;

    IF v_corpus_id IS NOT NULL THEN
        PERFORM 1
        FROM {s}."quran_core_qurancorpus"
        WHERE id = v_corpus_id
        FOR SHARE;
    END IF;

    SELECT validation_status INTO v_status
    FROM {s}."quran_core_searchprofileversion"
    WHERE id = p_sp_id
    FOR SHARE;

    IF v_status = 'validated' THEN
        RETURN TRUE;
    END IF;

    PERFORM 1
    FROM {s}."quran_core_contentrelease" r
    JOIN {s}."quran_core_contentreleasesearchprofile" p ON p.release_id = r.id
    WHERE p.search_profile_version_id = p_sp_id
    ORDER BY r.id
    FOR SHARE OF r;

    SELECT EXISTS (
        SELECT 1
        FROM {s}."quran_core_contentrelease" r
        JOIN {s}."quran_core_contentreleasesearchprofile" p ON p.release_id = r.id
        WHERE p.search_profile_version_id = p_sp_id
          AND r.status IN ('published', 'superseded', 'rolled_back')
    ) INTO v_locked;
    RETURN v_locked;
END;
$$;
REVOKE ALL ON FUNCTION {g}."search_profile_is_frozen"(BIGINT) FROM PUBLIC;

-- Check if a MushafLayoutVersion is validated or pinned (directly or via RenderProfile) to a locked release.
CREATE OR REPLACE FUNCTION {g}."layout_version_is_frozen"(p_lv_id BIGINT, p_require_locked_release BOOLEAN DEFAULT FALSE)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_corpus_id BIGINT;
    v_status TEXT;
    v_locked BOOLEAN := FALSE;
BEGIN
    IF p_lv_id IS NULL THEN
        RETURN FALSE;
    END IF;

    SELECT ed.corpus_id INTO v_corpus_id
    FROM {s}."quran_core_mushaflayoutversion" lv
    JOIN {s}."quran_core_mushafedition" ed ON ed.id = lv.edition_id
    WHERE lv.id = p_lv_id;

    IF v_corpus_id IS NOT NULL THEN
        PERFORM 1
        FROM {s}."quran_core_qurancorpus"
        WHERE id = v_corpus_id
        FOR SHARE;
    END IF;

    SELECT validation_status INTO v_status
    FROM {s}."quran_core_mushaflayoutversion"
    WHERE id = p_lv_id
    FOR SHARE;

    IF NOT p_require_locked_release AND v_status = 'validated' THEN
        RETURN TRUE;
    END IF;

    PERFORM 1
    FROM {s}."quran_core_contentrelease" r
    WHERE r.id IN (
        SELECT p.release_id
        FROM {s}."quran_core_contentreleasemushaflayout" p
        WHERE p.layout_version_id = p_lv_id
        UNION
        SELECT rp_pin.release_id
        FROM {s}."quran_core_contentreleaserenderprofile" rp_pin
        JOIN {s}."quran_core_renderprofile" rp ON rp.id = rp_pin.render_profile_id
        WHERE rp.layout_version_id = p_lv_id
    )
    ORDER BY r.id
    FOR SHARE OF r;

    SELECT EXISTS (
        SELECT 1
        FROM {s}."quran_core_contentrelease" r
        WHERE r.status IN ('published', 'superseded', 'rolled_back')
          AND r.id IN (
              SELECT p.release_id
              FROM {s}."quran_core_contentreleasemushaflayout" p
              WHERE p.layout_version_id = p_lv_id
              UNION
              SELECT rp_pin.release_id
              FROM {s}."quran_core_contentreleaserenderprofile" rp_pin
              JOIN {s}."quran_core_renderprofile" rp ON rp.id = rp_pin.render_profile_id
              WHERE rp.layout_version_id = p_lv_id
          )
    ) INTO v_locked;
    RETURN v_locked;
END;
$$;
REVOKE ALL ON FUNCTION {g}."layout_version_is_frozen"(BIGINT, BOOLEAN) FROM PUBLIC;

-- Check if an AssetPack is pinned directly or via RenderProfile to any locked ContentRelease.
CREATE OR REPLACE FUNCTION {g}."asset_pack_is_pinned_locked"(p_pack_id BIGINT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_locked BOOLEAN := FALSE;
BEGIN
    IF p_pack_id IS NULL THEN
        RETURN FALSE;
    END IF;

    PERFORM 1
    FROM {s}."quran_core_assetpack"
    WHERE id = p_pack_id
    FOR SHARE;

    PERFORM 1
    FROM {s}."quran_core_contentrelease" r
    WHERE r.id IN (
        SELECT release_id FROM {s}."quran_core_contentreleaseassetpack" WHERE asset_pack_id = p_pack_id
        UNION
        SELECT rp_pin.release_id
        FROM {s}."quran_core_contentreleaserenderprofile" rp_pin
        JOIN {s}."quran_core_renderprofile" rp ON rp.id = rp_pin.render_profile_id
        WHERE rp.font_pack_id = p_pack_id
           OR rp.surah_header_pack_id = p_pack_id
           OR rp.juz_header_pack_id = p_pack_id
    )
    ORDER BY r.id
    FOR SHARE OF r;

    SELECT EXISTS (
        SELECT 1
        FROM {s}."quran_core_contentrelease" r
        WHERE r.status IN ('published', 'superseded', 'rolled_back')
          AND r.id IN (
              SELECT release_id FROM {s}."quran_core_contentreleaseassetpack" WHERE asset_pack_id = p_pack_id
              UNION
              SELECT rp_pin.release_id
              FROM {s}."quran_core_contentreleaserenderprofile" rp_pin
              JOIN {s}."quran_core_renderprofile" rp ON rp.id = rp_pin.render_profile_id
              WHERE rp.font_pack_id = p_pack_id
                 OR rp.surah_header_pack_id = p_pack_id
                 OR rp.juz_header_pack_id = p_pack_id
          )
    ) INTO v_locked;
    RETURN v_locked;
END;
$$;
REVOKE ALL ON FUNCTION {g}."asset_pack_is_pinned_locked"(BIGINT) FROM PUBLIC;

-- Check if a RenderProfile is validated or pinned to any locked ContentRelease.
CREATE OR REPLACE FUNCTION {g}."render_profile_is_frozen"(p_rp_id BIGINT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_corpus_id BIGINT;
    v_status TEXT;
    v_locked BOOLEAN := FALSE;
BEGIN
    IF p_rp_id IS NULL THEN
        RETURN FALSE;
    END IF;

    SELECT corpus_id INTO v_corpus_id
    FROM {s}."quran_core_renderprofile"
    WHERE id = p_rp_id;

    IF v_corpus_id IS NOT NULL THEN
        PERFORM 1
        FROM {s}."quran_core_qurancorpus"
        WHERE id = v_corpus_id
        FOR SHARE;
    END IF;

    SELECT validation_status INTO v_status
    FROM {s}."quran_core_renderprofile"
    WHERE id = p_rp_id
    FOR SHARE;

    IF v_status = 'validated' THEN
        RETURN TRUE;
    END IF;

    PERFORM 1
    FROM {s}."quran_core_contentrelease" r
    JOIN {s}."quran_core_contentreleaserenderprofile" p ON p.release_id = r.id
    WHERE p.render_profile_id = p_rp_id
    ORDER BY r.id
    FOR SHARE OF r;

    SELECT EXISTS (
        SELECT 1
        FROM {s}."quran_core_contentrelease" r
        JOIN {s}."quran_core_contentreleaserenderprofile" p ON p.release_id = r.id
        WHERE p.render_profile_id = p_rp_id
          AND r.status IN ('published', 'superseded', 'rolled_back')
    ) INTO v_locked;
    RETURN v_locked;
END;
$$;
REVOKE ALL ON FUNCTION {g}."render_profile_is_frozen"(BIGINT) FROM PUBLIC;

-- Check if a Mutashabihat SourceVersion is pinned to any locked ContentRelease.
CREATE OR REPLACE FUNCTION {g}."mutashabihat_source_is_pinned_locked"(p_sv_id BIGINT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_locked BOOLEAN := FALSE;
BEGIN
    IF p_sv_id IS NULL THEN
        RETURN FALSE;
    END IF;

    PERFORM 1
    FROM {s}."quran_core_sourceversion"
    WHERE id = p_sv_id
    FOR SHARE;

    PERFORM 1
    FROM {s}."quran_core_contentrelease" r
    JOIN {s}."quran_core_contentreleasemutashabihat" p ON p.release_id = r.id
    WHERE p.source_version_id = p_sv_id
    ORDER BY r.id
    FOR SHARE OF r;

    SELECT EXISTS (
        SELECT 1
        FROM {s}."quran_core_contentrelease" r
        JOIN {s}."quran_core_contentreleasemutashabihat" p ON p.release_id = r.id
        WHERE p.source_version_id = p_sv_id
          AND r.status IN ('published', 'superseded', 'rolled_back')
    ) INTO v_locked;
    RETURN v_locked;
END;
$$;
REVOKE ALL ON FUNCTION {g}."mutashabihat_source_is_pinned_locked"(BIGINT) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- 1. ContentRelease guard (INSERT + UPDATE + DELETE)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION {g}."guard_contentrelease"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF {g}."is_locked_status"(NEW.status) THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot directly INSERT locked ContentRelease "%" (status=%)',
                NEW.release_id, NEW.status
                USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;

    IF TG_OP = 'DELETE' THEN
        IF {g}."is_locked_status"(OLD.status) THEN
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

        IF {g}."is_locked_status"(OLD.status) THEN
            IF OLD.release_id IS DISTINCT FROM NEW.release_id
               OR OLD.schema_version IS DISTINCT FROM NEW.schema_version
               OR OLD.corpus_id IS DISTINCT FROM NEW.corpus_id
               OR OLD.input_manifest_json IS DISTINCT FROM NEW.input_manifest_json
               OR OLD.manifest_sha256 IS DISTINCT FROM NEW.manifest_sha256
               OR OLD.validation_report_json IS DISTINCT FROM NEW.validation_report_json
               OR OLD.predecessor_id IS DISTINCT FROM NEW.predecessor_id
               OR OLD.restored_from_id IS DISTINCT FROM NEW.restored_from_id
               OR OLD.created_at IS DISTINCT FROM NEW.created_at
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
REVOKE ALL ON FUNCTION {g}."guard_contentrelease"() FROM PUBLIC;

CREATE TRIGGER trg_qc_guard_contentrelease
    BEFORE INSERT OR UPDATE OR DELETE ON {s}."quran_core_contentrelease"
    FOR EACH ROW EXECUTE FUNCTION {g}."guard_contentrelease"();

-- ---------------------------------------------------------------------------
-- 2. All 8 ContentRelease* pin / through tables
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION {g}."guard_release_pin"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_id1 BIGINT;
    v_id2 BIGINT;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF {g}."release_is_locked"(NEW.release_id) THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot INSERT into % for locked ContentRelease id=%',
                TG_TABLE_NAME, NEW.release_id
                USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    ELSIF TG_OP = 'DELETE' THEN
        IF {g}."release_is_locked"(OLD.release_id) THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot DELETE from % for locked ContentRelease id=%',
                TG_TABLE_NAME, OLD.release_id
                USING ERRCODE = 'check_violation';
        END IF;
        RETURN OLD;
    ELSIF TG_OP = 'UPDATE' THEN
        v_id1 := LEAST(OLD.release_id, NEW.release_id);
        v_id2 := GREATEST(OLD.release_id, NEW.release_id);
        IF {g}."release_is_locked"(v_id1) OR (v_id2 IS DISTINCT FROM v_id1 AND {g}."release_is_locked"(v_id2)) THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot UPDATE % for locked ContentRelease id=%',
                TG_TABLE_NAME, OLD.release_id
                USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION {g}."guard_release_pin"() FROM PUBLIC;

CREATE TRIGGER trg_qc_guard_pin_sourceversion
    BEFORE INSERT OR UPDATE OR DELETE ON {s}."quran_core_contentreleasesourceversion"
    FOR EACH ROW EXECUTE FUNCTION {g}."guard_release_pin"();

CREATE TRIGGER trg_qc_guard_pin_correction
    BEFORE INSERT OR UPDATE OR DELETE ON {s}."quran_core_contentreleasecorrection"
    FOR EACH ROW EXECUTE FUNCTION {g}."guard_release_pin"();

CREATE TRIGGER trg_qc_guard_pin_assetpack
    BEFORE INSERT OR UPDATE OR DELETE ON {s}."quran_core_contentreleaseassetpack"
    FOR EACH ROW EXECUTE FUNCTION {g}."guard_release_pin"();

CREATE TRIGGER trg_qc_guard_pin_scriptvariant
    BEFORE INSERT OR UPDATE OR DELETE ON {s}."quran_core_contentreleasescriptvariant"
    FOR EACH ROW EXECUTE FUNCTION {g}."guard_release_pin"();

CREATE TRIGGER trg_qc_guard_pin_searchprofile
    BEFORE INSERT OR UPDATE OR DELETE ON {s}."quran_core_contentreleasesearchprofile"
    FOR EACH ROW EXECUTE FUNCTION {g}."guard_release_pin"();

CREATE TRIGGER trg_qc_guard_pin_mutashabihat
    BEFORE INSERT OR UPDATE OR DELETE ON {s}."quran_core_contentreleasemutashabihat"
    FOR EACH ROW EXECUTE FUNCTION {g}."guard_release_pin"();

CREATE TRIGGER trg_qc_guard_pin_mushaflayout
    BEFORE INSERT OR UPDATE OR DELETE ON {s}."quran_core_contentreleasemushaflayout"
    FOR EACH ROW EXECUTE FUNCTION {g}."guard_release_pin"();

CREATE TRIGGER trg_qc_guard_pin_renderprofile
    BEFORE INSERT OR UPDATE OR DELETE ON {s}."quran_core_contentreleaserenderprofile"
    FOR EACH ROW EXECUTE FUNCTION {g}."guard_release_pin"();

-- ---------------------------------------------------------------------------
-- 3. Append-only RawSourceRecord
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION {g}."guard_rawsourcerecord"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    RAISE EXCEPTION 'DB_IMMUTABLE: RawSourceRecord is strictly append-only (% blocked on id=%)',
        TG_OP, OLD.id
        USING ERRCODE = 'check_violation';
END;
$$;
REVOKE ALL ON FUNCTION {g}."guard_rawsourcerecord"() FROM PUBLIC;

CREATE TRIGGER trg_qc_guard_rawsourcerecord
    BEFORE UPDATE OR DELETE ON {s}."quran_core_rawsourcerecord"
    FOR EACH ROW EXECUTE FUNCTION {g}."guard_rawsourcerecord"();

-- ---------------------------------------------------------------------------
-- 4. Canonical Quran corpus & identities once corpus has a locked ContentRelease
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION {g}."guard_qurancorpus"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    IF {g}."corpus_has_locked_release"(OLD.id) THEN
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
REVOKE ALL ON FUNCTION {g}."guard_qurancorpus"() FROM PUBLIC;

CREATE TRIGGER trg_qc_guard_qurancorpus
    BEFORE UPDATE OR DELETE ON {s}."quran_core_qurancorpus"
    FOR EACH ROW EXECUTE FUNCTION {g}."guard_qurancorpus"();

CREATE OR REPLACE FUNCTION {g}."guard_canonical_corpus_child"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_id1 BIGINT;
    v_id2 BIGINT;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF {g}."corpus_has_locked_release"(NEW.corpus_id) THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot INSERT canonical Quran identity row in % for corpus_id=% with a locked ContentRelease',
                TG_TABLE_NAME, NEW.corpus_id
                USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    ELSIF TG_OP = 'DELETE' THEN
        IF {g}."corpus_has_locked_release"(OLD.corpus_id) THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot DELETE canonical Quran identity row in % for corpus_id=% with a locked ContentRelease',
                TG_TABLE_NAME, OLD.corpus_id
                USING ERRCODE = 'check_violation';
        END IF;
        RETURN OLD;
    ELSE
        v_id1 := LEAST(OLD.corpus_id, NEW.corpus_id);
        v_id2 := GREATEST(OLD.corpus_id, NEW.corpus_id);
        IF {g}."corpus_has_locked_release"(v_id1) OR (v_id2 IS DISTINCT FROM v_id1 AND {g}."corpus_has_locked_release"(v_id2)) THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot UPDATE canonical Quran identity row in % for locked corpus_id=%',
                TG_TABLE_NAME, OLD.corpus_id
                USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;
END;
$$;
REVOKE ALL ON FUNCTION {g}."guard_canonical_corpus_child"() FROM PUBLIC;

CREATE TRIGGER trg_qc_guard_surah
    BEFORE INSERT OR UPDATE OR DELETE ON {s}."quran_core_surah"
    FOR EACH ROW EXECUTE FUNCTION {g}."guard_canonical_corpus_child"();

CREATE TRIGGER trg_qc_guard_ayah
    BEFORE INSERT OR UPDATE OR DELETE ON {s}."quran_core_ayah"
    FOR EACH ROW EXECUTE FUNCTION {g}."guard_canonical_corpus_child"();

CREATE TRIGGER trg_qc_guard_qurantoken
    BEFORE INSERT OR UPDATE OR DELETE ON {s}."quran_core_qurantoken"
    FOR EACH ROW EXECUTE FUNCTION {g}."guard_canonical_corpus_child"();

CREATE TRIGGER trg_qc_guard_qurandivision
    BEFORE INSERT OR UPDATE OR DELETE ON {s}."quran_core_qurandivision"
    FOR EACH ROW EXECUTE FUNCTION {g}."guard_canonical_corpus_child"();

-- ---------------------------------------------------------------------------
-- 5. SourceVersion & EditorialCorrection
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION {g}."guard_sourceversion"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_pinned BOOLEAN := FALSE;
BEGIN
    IF TG_OP = 'DELETE' THEN
        PERFORM 1
        FROM {s}."quran_core_sourceversion"
        WHERE id = OLD.id
        FOR SHARE;

        PERFORM 1
        FROM {s}."quran_core_contentrelease" r
        WHERE r.id IN (
            SELECT p.release_id FROM {s}."quran_core_contentreleasesourceversion" p WHERE p.source_version_id = OLD.id
            UNION
            SELECT p.release_id FROM {s}."quran_core_contentreleasemutashabihat" p WHERE p.source_version_id = OLD.id
        )
        ORDER BY r.id
        FOR SHARE OF r;

        SELECT EXISTS (
            SELECT 1
            FROM {s}."quran_core_contentrelease" r
            WHERE r.status IN ('published', 'superseded', 'rolled_back')
              AND r.id IN (
                  SELECT p.release_id FROM {s}."quran_core_contentreleasesourceversion" p WHERE p.source_version_id = OLD.id
                  UNION
                  SELECT p.release_id FROM {s}."quran_core_contentreleasemutashabihat" p WHERE p.source_version_id = OLD.id
              )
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
REVOKE ALL ON FUNCTION {g}."guard_sourceversion"() FROM PUBLIC;

CREATE TRIGGER trg_qc_guard_sourceversion
    BEFORE UPDATE OR DELETE ON {s}."quran_core_sourceversion"
    FOR EACH ROW EXECUTE FUNCTION {g}."guard_sourceversion"();

CREATE OR REPLACE FUNCTION {g}."guard_editorialcorrection"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_pinned BOOLEAN := FALSE;
BEGIN
    IF TG_OP = 'DELETE' THEN
        PERFORM 1
        FROM {s}."quran_core_editorialcorrection"
        WHERE id = OLD.id
        FOR SHARE;

        PERFORM 1
        FROM {s}."quran_core_contentrelease" r
        JOIN {s}."quran_core_contentreleasecorrection" p ON p.release_id = r.id
        WHERE p.correction_id = OLD.id
        ORDER BY r.id
        FOR SHARE OF r;

        SELECT EXISTS (
            SELECT 1
            FROM {s}."quran_core_contentrelease" r
            JOIN {s}."quran_core_contentreleasecorrection" p ON p.release_id = r.id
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
REVOKE ALL ON FUNCTION {g}."guard_editorialcorrection"() FROM PUBLIC;

CREATE TRIGGER trg_qc_guard_editorialcorrection
    BEFORE UPDATE OR DELETE ON {s}."quran_core_editorialcorrection"
    FOR EACH ROW EXECUTE FUNCTION {g}."guard_editorialcorrection"();

-- ---------------------------------------------------------------------------
-- 6. ScriptVariant, TokenScriptText, ScriptFontCompatibility
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION {g}."guard_scriptvariant"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    IF {g}."script_variant_is_frozen"(OLD.id) THEN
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
REVOKE ALL ON FUNCTION {g}."guard_scriptvariant"() FROM PUBLIC;

CREATE TRIGGER trg_qc_guard_scriptvariant
    BEFORE UPDATE OR DELETE ON {s}."quran_core_scriptvariant"
    FOR EACH ROW EXECUTE FUNCTION {g}."guard_scriptvariant"();

CREATE OR REPLACE FUNCTION {g}."guard_tokenscripttext"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_id1 BIGINT;
    v_id2 BIGINT;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF {g}."script_variant_is_frozen"(NEW.script_variant_id) THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot INSERT TokenScriptText for frozen ScriptVariant id=%',
                NEW.script_variant_id USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    ELSIF TG_OP = 'DELETE' THEN
        IF {g}."script_variant_is_frozen"(OLD.script_variant_id) THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot DELETE TokenScriptText for frozen ScriptVariant id=%',
                OLD.script_variant_id USING ERRCODE = 'check_violation';
        END IF;
        RETURN OLD;
    ELSE
        v_id1 := LEAST(OLD.script_variant_id, NEW.script_variant_id);
        v_id2 := GREATEST(OLD.script_variant_id, NEW.script_variant_id);
        IF {g}."script_variant_is_frozen"(v_id1) OR (v_id2 IS DISTINCT FROM v_id1 AND {g}."script_variant_is_frozen"(v_id2)) THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot UPDATE TokenScriptText for frozen ScriptVariant id=%',
                OLD.script_variant_id USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;
END;
$$;
REVOKE ALL ON FUNCTION {g}."guard_tokenscripttext"() FROM PUBLIC;

CREATE TRIGGER trg_qc_guard_tokenscripttext
    BEFORE INSERT OR UPDATE OR DELETE ON {s}."quran_core_tokenscripttext"
    FOR EACH ROW EXECUTE FUNCTION {g}."guard_tokenscripttext"();

CREATE OR REPLACE FUNCTION {g}."guard_scriptfontcompatibility"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_corpus_id BIGINT;
    v_locked BOOLEAN := FALSE;
BEGIN
    SELECT corpus_id INTO v_corpus_id
    FROM {s}."quran_core_scriptvariant"
    WHERE id = OLD.script_variant_id;

    IF v_corpus_id IS NOT NULL THEN
        PERFORM 1
        FROM {s}."quran_core_qurancorpus"
        WHERE id = v_corpus_id
        FOR SHARE;
    END IF;

    IF OLD.font_pack_id IS NOT NULL THEN
        PERFORM 1
        FROM {s}."quran_core_assetpack"
        WHERE id = OLD.font_pack_id
        FOR SHARE;
    END IF;

    PERFORM 1
    FROM {s}."quran_core_contentrelease" r
    WHERE r.id IN (
        SELECT p.release_id
        FROM {s}."quran_core_contentreleasescriptvariant" p
        WHERE p.script_variant_id = OLD.script_variant_id
        UNION
        SELECT p.release_id
        FROM {s}."quran_core_contentreleaseassetpack" p
        WHERE p.asset_pack_id = OLD.font_pack_id
        UNION
        SELECT rp_pin.release_id
        FROM {s}."quran_core_contentreleaserenderprofile" rp_pin
        JOIN {s}."quran_core_renderprofile" rp ON rp.id = rp_pin.render_profile_id
        WHERE rp.script_variant_id = OLD.script_variant_id
           OR rp.font_pack_id = OLD.font_pack_id
           OR rp.surah_header_pack_id = OLD.font_pack_id
           OR rp.juz_header_pack_id = OLD.font_pack_id
    )
    ORDER BY r.id
    FOR SHARE OF r;

    SELECT EXISTS (
        SELECT 1
        FROM {s}."quran_core_contentrelease" r
        WHERE r.status IN ('published', 'superseded', 'rolled_back')
          AND r.id IN (
              SELECT p.release_id
              FROM {s}."quran_core_contentreleasescriptvariant" p
              WHERE p.script_variant_id = OLD.script_variant_id
              UNION
              SELECT p.release_id
              FROM {s}."quran_core_contentreleaseassetpack" p
              WHERE p.asset_pack_id = OLD.font_pack_id
              UNION
              SELECT rp_pin.release_id
              FROM {s}."quran_core_contentreleaserenderprofile" rp_pin
              JOIN {s}."quran_core_renderprofile" rp ON rp.id = rp_pin.render_profile_id
              WHERE rp.script_variant_id = OLD.script_variant_id
                 OR rp.font_pack_id = OLD.font_pack_id
                 OR rp.surah_header_pack_id = OLD.font_pack_id
                 OR rp.juz_header_pack_id = OLD.font_pack_id
          )
    ) INTO v_locked;

    IF v_locked THEN
        RAISE EXCEPTION 'DB_IMMUTABLE: Cannot delete ScriptFontCompatibility id=% referenced by a locked ContentRelease',
            OLD.id USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
END;
$$;
REVOKE ALL ON FUNCTION {g}."guard_scriptfontcompatibility"() FROM PUBLIC;

CREATE TRIGGER trg_qc_guard_scriptfontcompatibility
    BEFORE DELETE ON {s}."quran_core_scriptfontcompatibility"
    FOR EACH ROW EXECUTE FUNCTION {g}."guard_scriptfontcompatibility"();

-- ---------------------------------------------------------------------------
-- 7. SearchProfileVersion & AyahSearchProfile
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION {g}."guard_searchprofileversion"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    IF {g}."search_profile_is_frozen"(OLD.id) THEN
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
REVOKE ALL ON FUNCTION {g}."guard_searchprofileversion"() FROM PUBLIC;

CREATE TRIGGER trg_qc_guard_searchprofileversion
    BEFORE UPDATE OR DELETE ON {s}."quran_core_searchprofileversion"
    FOR EACH ROW EXECUTE FUNCTION {g}."guard_searchprofileversion"();

CREATE OR REPLACE FUNCTION {g}."guard_ayahsearchprofile"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_id1 BIGINT;
    v_id2 BIGINT;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF {g}."search_profile_is_frozen"(NEW.profile_version_id) THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot INSERT AyahSearchProfile for frozen SearchProfileVersion id=%',
                NEW.profile_version_id USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    ELSIF TG_OP = 'DELETE' THEN
        IF {g}."search_profile_is_frozen"(OLD.profile_version_id) THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot DELETE AyahSearchProfile for frozen SearchProfileVersion id=%',
                OLD.profile_version_id USING ERRCODE = 'check_violation';
        END IF;
        RETURN OLD;
    ELSE
        v_id1 := LEAST(OLD.profile_version_id, NEW.profile_version_id);
        v_id2 := GREATEST(OLD.profile_version_id, NEW.profile_version_id);
        IF {g}."search_profile_is_frozen"(v_id1) OR (v_id2 IS DISTINCT FROM v_id1 AND {g}."search_profile_is_frozen"(v_id2)) THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot UPDATE AyahSearchProfile for frozen SearchProfileVersion id=%',
                OLD.profile_version_id USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;
END;
$$;
REVOKE ALL ON FUNCTION {g}."guard_ayahsearchprofile"() FROM PUBLIC;

CREATE TRIGGER trg_qc_guard_ayahsearchprofile
    BEFORE INSERT OR UPDATE OR DELETE ON {s}."quran_core_ayahsearchprofile"
    FOR EACH ROW EXECUTE FUNCTION {g}."guard_ayahsearchprofile"();

-- ---------------------------------------------------------------------------
-- 8. MushafEdition, MushafLayoutVersion, MushafPage, MushafLine & M2M through-table
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION {g}."guard_mushafedition"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_locked BOOLEAN := FALSE;
BEGIN
    PERFORM 1
    FROM {s}."quran_core_qurancorpus"
    WHERE id = OLD.corpus_id
    FOR SHARE;

    PERFORM 1
    FROM {s}."quran_core_contentrelease" r
    JOIN {s}."quran_core_contentreleasemushaflayout" p ON p.release_id = r.id
    JOIN {s}."quran_core_mushaflayoutversion" lv ON lv.id = p.layout_version_id
    WHERE lv.edition_id = OLD.id
    ORDER BY r.id
    FOR SHARE OF r;

    SELECT EXISTS (
        SELECT 1
        FROM {s}."quran_core_contentrelease" r
        JOIN {s}."quran_core_contentreleasemushaflayout" p ON p.release_id = r.id
        JOIN {s}."quran_core_mushaflayoutversion" lv ON lv.id = p.layout_version_id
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
REVOKE ALL ON FUNCTION {g}."guard_mushafedition"() FROM PUBLIC;

CREATE TRIGGER trg_qc_guard_mushafedition
    BEFORE UPDATE OR DELETE ON {s}."quran_core_mushafedition"
    FOR EACH ROW EXECUTE FUNCTION {g}."guard_mushafedition"();

CREATE OR REPLACE FUNCTION {g}."guard_mushaflayoutversion"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    IF {g}."layout_version_is_frozen"(OLD.id, FALSE) THEN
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
REVOKE ALL ON FUNCTION {g}."guard_mushaflayoutversion"() FROM PUBLIC;

CREATE TRIGGER trg_qc_guard_mushaflayoutversion
    BEFORE UPDATE OR DELETE ON {s}."quran_core_mushaflayoutversion"
    FOR EACH ROW EXECUTE FUNCTION {g}."guard_mushaflayoutversion"();

CREATE OR REPLACE FUNCTION {g}."guard_mushaf_layout_child"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_id1 BIGINT;
    v_id2 BIGINT;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF {g}."layout_version_is_frozen"(NEW.layout_version_id, FALSE) THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot INSERT % for frozen MushafLayoutVersion id=%',
                TG_TABLE_NAME, NEW.layout_version_id USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    ELSIF TG_OP = 'DELETE' THEN
        IF {g}."layout_version_is_frozen"(OLD.layout_version_id, FALSE) THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot DELETE % for frozen MushafLayoutVersion id=%',
                TG_TABLE_NAME, OLD.layout_version_id USING ERRCODE = 'check_violation';
        END IF;
        RETURN OLD;
    ELSE
        v_id1 := LEAST(OLD.layout_version_id, NEW.layout_version_id);
        v_id2 := GREATEST(OLD.layout_version_id, NEW.layout_version_id);
        IF {g}."layout_version_is_frozen"(v_id1, FALSE) OR (v_id2 IS DISTINCT FROM v_id1 AND {g}."layout_version_is_frozen"(v_id2, FALSE)) THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot UPDATE % for frozen MushafLayoutVersion id=%',
                TG_TABLE_NAME, OLD.layout_version_id USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;
END;
$$;
REVOKE ALL ON FUNCTION {g}."guard_mushaf_layout_child"() FROM PUBLIC;

CREATE TRIGGER trg_qc_guard_mushafpage
    BEFORE INSERT OR UPDATE OR DELETE ON {s}."quran_core_mushafpage"
    FOR EACH ROW EXECUTE FUNCTION {g}."guard_mushaf_layout_child"();

CREATE TRIGGER trg_qc_guard_mushafline
    BEFORE INSERT OR UPDATE OR DELETE ON {s}."quran_core_mushafline"
    FOR EACH ROW EXECUTE FUNCTION {g}."guard_mushaf_layout_child"();

CREATE OR REPLACE FUNCTION {g}."guard_layout_equiv_sources"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_id1 BIGINT;
    v_id2 BIGINT;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF {g}."layout_version_is_frozen"(NEW.mushaflayoutversion_id, TRUE) THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot INSERT equivalent_source_versions for release-pinned MushafLayoutVersion id=%',
                NEW.mushaflayoutversion_id USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    ELSIF TG_OP = 'DELETE' THEN
        IF {g}."layout_version_is_frozen"(OLD.mushaflayoutversion_id, TRUE) THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot DELETE equivalent_source_versions for release-pinned MushafLayoutVersion id=%',
                OLD.mushaflayoutversion_id USING ERRCODE = 'check_violation';
        END IF;
        RETURN OLD;
    ELSE
        v_id1 := LEAST(OLD.mushaflayoutversion_id, NEW.mushaflayoutversion_id);
        v_id2 := GREATEST(OLD.mushaflayoutversion_id, NEW.mushaflayoutversion_id);
        IF {g}."layout_version_is_frozen"(v_id1, TRUE) OR (v_id2 IS DISTINCT FROM v_id1 AND {g}."layout_version_is_frozen"(v_id2, TRUE)) THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot UPDATE equivalent_source_versions for release-pinned MushafLayoutVersion id=%',
                OLD.mushaflayoutversion_id USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;
END;
$$;
REVOKE ALL ON FUNCTION {g}."guard_layout_equiv_sources"() FROM PUBLIC;

CREATE TRIGGER trg_qc_guard_layout_equiv_sources
    BEFORE INSERT OR UPDATE OR DELETE ON {s}."quran_core_mushaflayoutversion_equivalent_source_versions"
    FOR EACH ROW EXECUTE FUNCTION {g}."guard_layout_equiv_sources"();

-- ---------------------------------------------------------------------------
-- 9. AssetPack, AssetFile (blocks CASCADE delete!), and RenderProfile
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION {g}."guard_assetpack"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    IF {g}."asset_pack_is_pinned_locked"(OLD.id) THEN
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
REVOKE ALL ON FUNCTION {g}."guard_assetpack"() FROM PUBLIC;

CREATE TRIGGER trg_qc_guard_assetpack
    BEFORE UPDATE OR DELETE ON {s}."quran_core_assetpack"
    FOR EACH ROW EXECUTE FUNCTION {g}."guard_assetpack"();

CREATE OR REPLACE FUNCTION {g}."guard_assetfile"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_id1 BIGINT;
    v_id2 BIGINT;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF {g}."asset_pack_is_pinned_locked"(NEW.pack_id) THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot INSERT AssetFile belonging to release-pinned AssetPack id=%',
                NEW.pack_id USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    ELSIF TG_OP = 'DELETE' THEN
        IF {g}."asset_pack_is_pinned_locked"(OLD.pack_id) THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot DELETE AssetFile belonging to release-pinned AssetPack id=%',
                OLD.pack_id USING ERRCODE = 'check_violation';
        END IF;
        RETURN OLD;
    ELSE
        v_id1 := LEAST(OLD.pack_id, NEW.pack_id);
        v_id2 := GREATEST(OLD.pack_id, NEW.pack_id);
        IF {g}."asset_pack_is_pinned_locked"(v_id1) OR (v_id2 IS DISTINCT FROM v_id1 AND {g}."asset_pack_is_pinned_locked"(v_id2)) THEN
            RAISE EXCEPTION 'DB_IMMUTABLE: Cannot UPDATE AssetFile belonging to release-pinned AssetPack id=%',
                OLD.pack_id USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;
END;
$$;
REVOKE ALL ON FUNCTION {g}."guard_assetfile"() FROM PUBLIC;

CREATE TRIGGER trg_qc_guard_assetfile
    BEFORE INSERT OR UPDATE OR DELETE ON {s}."quran_core_assetfile"
    FOR EACH ROW EXECUTE FUNCTION {g}."guard_assetfile"();

CREATE OR REPLACE FUNCTION {g}."guard_renderprofile"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    IF {g}."render_profile_is_frozen"(OLD.id) THEN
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
REVOKE ALL ON FUNCTION {g}."guard_renderprofile"() FROM PUBLIC;

CREATE TRIGGER trg_qc_guard_renderprofile
    BEFORE UPDATE OR DELETE ON {s}."quran_core_renderprofile"
    FOR EACH ROW EXECUTE FUNCTION {g}."guard_renderprofile"();

-- ---------------------------------------------------------------------------
-- 10. MutashabihatPhrase & MutashabihatOccurrence (provenance frozen; live editorial preserved)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION {g}."guard_mutashabihatphrase"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF {g}."mutashabihat_source_is_pinned_locked"(OLD.source_version_id) THEN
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
REVOKE ALL ON FUNCTION {g}."guard_mutashabihatphrase"() FROM PUBLIC;

CREATE TRIGGER trg_qc_guard_mutashabihatphrase
    BEFORE UPDATE OR DELETE ON {s}."quran_core_mutashabihatphrase"
    FOR EACH ROW EXECUTE FUNCTION {g}."guard_mutashabihatphrase"();

CREATE OR REPLACE FUNCTION {g}."guard_mutashabihatoccurrence"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF {g}."mutashabihat_source_is_pinned_locked"(OLD.source_version_id) THEN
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
REVOKE ALL ON FUNCTION {g}."guard_mutashabihatoccurrence"() FROM PUBLIC;

CREATE TRIGGER trg_qc_guard_mutashabihatoccurrence
    BEFORE UPDATE OR DELETE ON {s}."quran_core_mutashabihatoccurrence"
    FOR EACH ROW EXECUTE FUNCTION {g}."guard_mutashabihatoccurrence"();
"""


def _build_reverse_sql(data_schema: str) -> str:
    s = _quote_ident(data_schema)
    g = _quote_ident(GUARD_SCHEMA)
    m0007 = importlib.import_module("quran_core.migrations.0007_phase6c_pg_immutability_triggers")
    return (
        f"""
DROP TRIGGER IF EXISTS trg_qc_guard_mutashabihatoccurrence ON {s}."quran_core_mutashabihatoccurrence";
DROP TRIGGER IF EXISTS trg_qc_guard_mutashabihatphrase ON {s}."quran_core_mutashabihatphrase";
DROP TRIGGER IF EXISTS trg_qc_guard_renderprofile ON {s}."quran_core_renderprofile";
DROP TRIGGER IF EXISTS trg_qc_guard_assetfile ON {s}."quran_core_assetfile";
DROP TRIGGER IF EXISTS trg_qc_guard_assetpack ON {s}."quran_core_assetpack";
DROP TRIGGER IF EXISTS trg_qc_guard_layout_equiv_sources ON {s}."quran_core_mushaflayoutversion_equivalent_source_versions";
DROP TRIGGER IF EXISTS trg_qc_guard_mushafline ON {s}."quran_core_mushafline";
DROP TRIGGER IF EXISTS trg_qc_guard_mushafpage ON {s}."quran_core_mushafpage";
DROP TRIGGER IF EXISTS trg_qc_guard_mushaflayoutversion ON {s}."quran_core_mushaflayoutversion";
DROP TRIGGER IF EXISTS trg_qc_guard_mushafedition ON {s}."quran_core_mushafedition";
DROP TRIGGER IF EXISTS trg_qc_guard_ayahsearchprofile ON {s}."quran_core_ayahsearchprofile";
DROP TRIGGER IF EXISTS trg_qc_guard_searchprofileversion ON {s}."quran_core_searchprofileversion";
DROP TRIGGER IF EXISTS trg_qc_guard_scriptfontcompatibility ON {s}."quran_core_scriptfontcompatibility";
DROP TRIGGER IF EXISTS trg_qc_guard_tokenscripttext ON {s}."quran_core_tokenscripttext";
DROP TRIGGER IF EXISTS trg_qc_guard_scriptvariant ON {s}."quran_core_scriptvariant";
DROP TRIGGER IF EXISTS trg_qc_guard_editorialcorrection ON {s}."quran_core_editorialcorrection";
DROP TRIGGER IF EXISTS trg_qc_guard_sourceversion ON {s}."quran_core_sourceversion";
DROP TRIGGER IF EXISTS trg_qc_guard_qurandivision ON {s}."quran_core_qurandivision";
DROP TRIGGER IF EXISTS trg_qc_guard_qurantoken ON {s}."quran_core_qurantoken";
DROP TRIGGER IF EXISTS trg_qc_guard_ayah ON {s}."quran_core_ayah";
DROP TRIGGER IF EXISTS trg_qc_guard_surah ON {s}."quran_core_surah";
DROP TRIGGER IF EXISTS trg_qc_guard_qurancorpus ON {s}."quran_core_qurancorpus";
DROP TRIGGER IF EXISTS trg_qc_guard_rawsourcerecord ON {s}."quran_core_rawsourcerecord";
DROP TRIGGER IF EXISTS trg_qc_guard_pin_renderprofile ON {s}."quran_core_contentreleaserenderprofile";
DROP TRIGGER IF EXISTS trg_qc_guard_pin_mushaflayout ON {s}."quran_core_contentreleasemushaflayout";
DROP TRIGGER IF EXISTS trg_qc_guard_pin_mutashabihat ON {s}."quran_core_contentreleasemutashabihat";
DROP TRIGGER IF EXISTS trg_qc_guard_pin_searchprofile ON {s}."quran_core_contentreleasesearchprofile";
DROP TRIGGER IF EXISTS trg_qc_guard_pin_scriptvariant ON {s}."quran_core_contentreleasescriptvariant";
DROP TRIGGER IF EXISTS trg_qc_guard_pin_assetpack ON {s}."quran_core_contentreleaseassetpack";
DROP TRIGGER IF EXISTS trg_qc_guard_pin_correction ON {s}."quran_core_contentreleasecorrection";
DROP TRIGGER IF EXISTS trg_qc_guard_pin_sourceversion ON {s}."quran_core_contentreleasesourceversion";
DROP TRIGGER IF EXISTS trg_qc_guard_contentrelease ON {s}."quran_core_contentrelease";

DROP SCHEMA IF EXISTS {g} CASCADE;
"""
        + m0007.PG_FORWARD_SQL
    )


def install_pg_immutability_hardening(apps, schema_editor):
    if schema_editor.connection.vendor != "postgresql":
        return
    with schema_editor.connection.cursor() as cursor:
        cursor.execute("SELECT current_schema()")
        (data_schema,) = cursor.fetchone()
        data_schema = data_schema or "public"
        cursor.execute(_build_forward_sql(data_schema))


def remove_pg_immutability_hardening(apps, schema_editor):
    if schema_editor.connection.vendor != "postgresql":
        return
    with schema_editor.connection.cursor() as cursor:
        cursor.execute("SELECT current_schema()")
        (data_schema,) = cursor.fetchone()
        data_schema = data_schema or "public"
        cursor.execute(_build_reverse_sql(data_schema))


class Migration(migrations.Migration):
    dependencies = [
        ("quran_core", "0007_phase6c_pg_immutability_triggers"),
    ]

    operations = [
        migrations.RunPython(
            install_pg_immutability_hardening,
            remove_pg_immutability_hardening,
        ),
    ]
