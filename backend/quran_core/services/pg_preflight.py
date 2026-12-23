"""PostgreSQL runtime least-privilege and immutability-guard preflight checks (Phase 6C).

Verifies that a PostgreSQL deployment satisfies the Phase 6C security model before cutover:
- The runtime application role is NOT a superuser, NOT a role/DB creator, NOT BYPASSRLS, and
  NOT an owner (directly or via role membership) of the database, data schema, `quran_core_guard`
  schema, any `quran_core_*` table, or any guard function.
- The runtime role lacks `CREATE` and `TEMP` on the database, lacks `CREATE` on the data schema,
  lacks `USAGE`/`CREATE`/`EXECUTE` on `quran_core_guard`, and lacks `TRUNCATE`/`TRIGGER`/`REFERENCES`
  on `quran_core_*` tables while retaining the DML/sequence privileges needed for Django workflows.
- Migration `0008_phase6c_pg_immutability_hardening` is intact in the PostgreSQL catalog:
  32 enabled triggers invoking 21 trigger functions + 9 helper functions (30 total functions in
  `quran_core_guard`), all `SECURITY DEFINER SET search_path = pg_catalog, pg_temp`, zero `PUBLIC`
  grants on `quran_core_guard`, and zero residual legacy `public.quran_core_*` functions.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

from django.db import connection as default_connection

GUARD_SCHEMA = "quran_core_guard"
EXPECTED_MIGRATION_HEAD = "0008_phase6c_pg_immutability_hardening"
EXPECTED_GUARD_TRIGGER_COUNT = 32
EXPECTED_GUARD_TRIGGER_FUNCTION_COUNT = 21
EXPECTED_GUARD_HELPER_FUNCTION_COUNT = 9
EXPECTED_GUARD_TOTAL_FUNCTION_COUNT = (
    EXPECTED_GUARD_TRIGGER_FUNCTION_COUNT + EXPECTED_GUARD_HELPER_FUNCTION_COUNT
)
REQUIRED_SEARCH_PATH_CONFIG = "search_path=pg_catalog, pg_temp"

# Exact active Phase 6D (migration 0008) guard inventory:
# 32 BEFORE ... FOR EACH ROW triggers (no WHEN condition, no column-subset UPDATE OF filter).
EXPECTED_GUARD_TRIGGERS: dict[tuple[str, str], tuple[str, str, tuple[str, ...]]] = {
    ("quran_core_assetfile", "trg_qc_guard_assetfile"): ("guard_assetfile", "BEFORE", ("DELETE", "INSERT", "UPDATE")),
    ("quran_core_assetpack", "trg_qc_guard_assetpack"): ("guard_assetpack", "BEFORE", ("DELETE", "UPDATE")),
    ("quran_core_ayah", "trg_qc_guard_ayah"): ("guard_canonical_corpus_child", "BEFORE", ("DELETE", "INSERT", "UPDATE")),
    ("quran_core_ayahsearchprofile", "trg_qc_guard_ayahsearchprofile"): ("guard_ayahsearchprofile", "BEFORE", ("DELETE", "INSERT", "UPDATE")),
    ("quran_core_contentrelease", "trg_qc_guard_contentrelease"): ("guard_contentrelease", "BEFORE", ("DELETE", "INSERT", "UPDATE")),
    ("quran_core_contentreleaseassetpack", "trg_qc_guard_pin_assetpack"): ("guard_release_pin", "BEFORE", ("DELETE", "INSERT", "UPDATE")),
    ("quran_core_contentreleasecorrection", "trg_qc_guard_pin_correction"): ("guard_release_pin", "BEFORE", ("DELETE", "INSERT", "UPDATE")),
    ("quran_core_contentreleasemushaflayout", "trg_qc_guard_pin_mushaflayout"): ("guard_release_pin", "BEFORE", ("DELETE", "INSERT", "UPDATE")),
    ("quran_core_contentreleasemutashabihat", "trg_qc_guard_pin_mutashabihat"): ("guard_release_pin", "BEFORE", ("DELETE", "INSERT", "UPDATE")),
    ("quran_core_contentreleaserenderprofile", "trg_qc_guard_pin_renderprofile"): ("guard_release_pin", "BEFORE", ("DELETE", "INSERT", "UPDATE")),
    ("quran_core_contentreleasescriptvariant", "trg_qc_guard_pin_scriptvariant"): ("guard_release_pin", "BEFORE", ("DELETE", "INSERT", "UPDATE")),
    ("quran_core_contentreleasesearchprofile", "trg_qc_guard_pin_searchprofile"): ("guard_release_pin", "BEFORE", ("DELETE", "INSERT", "UPDATE")),
    ("quran_core_contentreleasesourceversion", "trg_qc_guard_pin_sourceversion"): ("guard_release_pin", "BEFORE", ("DELETE", "INSERT", "UPDATE")),
    ("quran_core_editorialcorrection", "trg_qc_guard_editorialcorrection"): ("guard_editorialcorrection", "BEFORE", ("DELETE", "UPDATE")),
    ("quran_core_mushafedition", "trg_qc_guard_mushafedition"): ("guard_mushafedition", "BEFORE", ("DELETE", "UPDATE")),
    ("quran_core_mushaflayoutversion", "trg_qc_guard_mushaflayoutversion"): ("guard_mushaflayoutversion", "BEFORE", ("DELETE", "UPDATE")),
    ("quran_core_mushaflayoutversion_equivalent_source_versions", "trg_qc_guard_layout_equiv_sources"): ("guard_layout_equiv_sources", "BEFORE", ("DELETE", "INSERT", "UPDATE")),
    ("quran_core_mushafline", "trg_qc_guard_mushafline"): ("guard_mushaf_layout_child", "BEFORE", ("DELETE", "INSERT", "UPDATE")),
    ("quran_core_mushafpage", "trg_qc_guard_mushafpage"): ("guard_mushaf_layout_child", "BEFORE", ("DELETE", "INSERT", "UPDATE")),
    ("quran_core_mutashabihatoccurrence", "trg_qc_guard_mutashabihatoccurrence"): ("guard_mutashabihatoccurrence", "BEFORE", ("DELETE", "UPDATE")),
    ("quran_core_mutashabihatphrase", "trg_qc_guard_mutashabihatphrase"): ("guard_mutashabihatphrase", "BEFORE", ("DELETE", "UPDATE")),
    ("quran_core_qurancorpus", "trg_qc_guard_qurancorpus"): ("guard_qurancorpus", "BEFORE", ("DELETE", "UPDATE")),
    ("quran_core_qurandivision", "trg_qc_guard_qurandivision"): ("guard_canonical_corpus_child", "BEFORE", ("DELETE", "INSERT", "UPDATE")),
    ("quran_core_qurantoken", "trg_qc_guard_qurantoken"): ("guard_canonical_corpus_child", "BEFORE", ("DELETE", "INSERT", "UPDATE")),
    ("quran_core_rawsourcerecord", "trg_qc_guard_rawsourcerecord"): ("guard_rawsourcerecord", "BEFORE", ("DELETE", "UPDATE")),
    ("quran_core_renderprofile", "trg_qc_guard_renderprofile"): ("guard_renderprofile", "BEFORE", ("DELETE", "UPDATE")),
    ("quran_core_scriptfontcompatibility", "trg_qc_guard_scriptfontcompatibility"): ("guard_scriptfontcompatibility", "BEFORE", ("DELETE",)),
    ("quran_core_scriptvariant", "trg_qc_guard_scriptvariant"): ("guard_scriptvariant", "BEFORE", ("DELETE", "UPDATE")),
    ("quran_core_searchprofileversion", "trg_qc_guard_searchprofileversion"): ("guard_searchprofileversion", "BEFORE", ("DELETE", "UPDATE")),
    ("quran_core_sourceversion", "trg_qc_guard_sourceversion"): ("guard_sourceversion", "BEFORE", ("DELETE", "UPDATE")),
    ("quran_core_surah", "trg_qc_guard_surah"): ("guard_canonical_corpus_child", "BEFORE", ("DELETE", "INSERT", "UPDATE")),
    ("quran_core_tokenscripttext", "trg_qc_guard_tokenscripttext"): ("guard_tokenscripttext", "BEFORE", ("DELETE", "INSERT", "UPDATE")),
}

# 30 SECURITY DEFINER functions in quran_core_guard (21 trigger + 9 helper).
EXPECTED_GUARD_FUNCTIONS: dict[str, tuple[str, str]] = {
    # 9 helpers
    "asset_pack_is_pinned_locked": ("p_pack_id bigint", "boolean"),
    "corpus_has_locked_release": ("p_corpus_id bigint", "boolean"),
    "is_locked_status": ("p_status text", "boolean"),
    "layout_version_is_frozen": ("p_lv_id bigint, p_require_locked_release boolean", "boolean"),
    "mutashabihat_source_is_pinned_locked": ("p_sv_id bigint", "boolean"),
    "release_is_locked": ("p_release_id bigint", "boolean"),
    "render_profile_is_frozen": ("p_rp_id bigint", "boolean"),
    "script_variant_is_frozen": ("p_sv_id bigint", "boolean"),
    "search_profile_is_frozen": ("p_sp_id bigint", "boolean"),
    # 21 trigger functions
    "guard_assetfile": ("", "trigger"),
    "guard_assetpack": ("", "trigger"),
    "guard_ayahsearchprofile": ("", "trigger"),
    "guard_canonical_corpus_child": ("", "trigger"),
    "guard_contentrelease": ("", "trigger"),
    "guard_editorialcorrection": ("", "trigger"),
    "guard_layout_equiv_sources": ("", "trigger"),
    "guard_mushaf_layout_child": ("", "trigger"),
    "guard_mushafedition": ("", "trigger"),
    "guard_mushaflayoutversion": ("", "trigger"),
    "guard_mutashabihatoccurrence": ("", "trigger"),
    "guard_mutashabihatphrase": ("", "trigger"),
    "guard_qurancorpus": ("", "trigger"),
    "guard_rawsourcerecord": ("", "trigger"),
    "guard_release_pin": ("", "trigger"),
    "guard_renderprofile": ("", "trigger"),
    "guard_scriptfontcompatibility": ("", "trigger"),
    "guard_scriptvariant": ("", "trigger"),
    "guard_searchprofileversion": ("", "trigger"),
    "guard_sourceversion": ("", "trigger"),
    "guard_tokenscripttext": ("", "trigger"),
}


def _decode_tgtype(tgtype: int) -> tuple[str, bool, tuple[str, ...]]:
    """Decode PostgreSQL pg_trigger.tgtype bitmask into (timing, is_row, sorted_events)."""
    if tgtype & 2:
        timing = "BEFORE"
    elif tgtype & 64:
        timing = "INSTEAD OF"
    else:
        timing = "AFTER"
    is_row = bool(tgtype & 1)
    events: list[str] = []
    if tgtype & 4:
        events.append("INSERT")
    if tgtype & 8:
        events.append("DELETE")
    if tgtype & 16:
        events.append("UPDATE")
    if tgtype & 32:
        events.append("TRUNCATE")
    return timing, is_row, tuple(sorted(events))

_IDENT_RE = re.compile(r"^[a-zA-Z_][a-zA-Z0-9_$]*$")


@dataclass(frozen=True)
class PreflightFinding:
    code: str
    severity: str
    message: str
    remediation: str

    def to_dict(self) -> dict[str, str]:
        return {
            "code": self.code,
            "severity": self.severity,
            "message": self.message,
            "remediation": self.remediation,
        }


@dataclass
class PgRuntimeSecurityReport:
    passed: bool
    vendor: str
    database: str | None
    data_schema: str
    runtime_role: str | None
    inspected_by_role: str | None
    catalog_counts: dict[str, int] = field(default_factory=dict)
    findings: list[PreflightFinding] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "status": "PASS" if self.passed else "FAIL",
            "vendor": self.vendor,
            "database": self.database,
            "dataSchema": self.data_schema,
            "runtimeRole": self.runtime_role,
            "inspectedByRole": self.inspected_by_role,
            "catalogCounts": dict(self.catalog_counts),
            "errorCount": sum(1 for f in self.findings if f.severity == "ERROR"),
            "findings": [f.to_dict() for f in self.findings],
        }


def _validate_ident(value: str, label: str) -> str:
    if not isinstance(value, str) or not _IDENT_RE.match(value):
        raise ValueError(f"Invalid PostgreSQL {label}: {value!r}")
    return value


def run_pg_runtime_security_preflight(
    *,
    db_connection=None,
    runtime_role: str | None = None,
    data_schema: str = "public",
    require_dml_privileges: bool = True,
) -> PgRuntimeSecurityReport:
    """Inspect a live PostgreSQL connection against the Phase 6C least-privilege security model."""
    conn = db_connection if db_connection is not None else default_connection
    _validate_ident(data_schema, "schema name")
    if runtime_role is not None:
        _validate_ident(runtime_role, "role name")

    if conn.vendor != "postgresql":
        return PgRuntimeSecurityReport(
            passed=False,
            vendor=conn.vendor,
            database=None,
            data_schema=data_schema,
            runtime_role=runtime_role,
            inspected_by_role=None,
            findings=[
                PreflightFinding(
                    code="NON_POSTGRESQL_BACKEND",
                    severity="ERROR",
                    message=(
                        f"Deployment preflight requires a PostgreSQL connection, got vendor='{conn.vendor}'."
                    ),
                    remediation=(
                        "Point DATABASE_URL at the target PostgreSQL database (never SQLite) when "
                        "running deployment security preflight."
                    ),
                )
            ],
        )

    findings: list[PreflightFinding] = []
    catalog_counts: dict[str, int] = {}

    with conn.cursor() as cursor:
        cursor.execute("SELECT current_database(), current_user")
        db_name, inspected_by_role = cursor.fetchone()
        target_role = runtime_role or inspected_by_role

        # 1. Verify target role exists and inspect direct role attributes
        cursor.execute(
            """
            SELECT oid, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolcanlogin
            FROM pg_catalog.pg_roles
            WHERE rolname = %s
            """,
            [target_role],
        )
        role_row = cursor.fetchone()
        if role_row is None:
            findings.append(
                PreflightFinding(
                    code="RUNTIME_ROLE_NOT_FOUND",
                    severity="ERROR",
                    message=f"Runtime role '{target_role}' does not exist in PostgreSQL.",
                    remediation="Provision the dedicated least-privilege runtime role before running preflight.",
                )
            )
            return PgRuntimeSecurityReport(
                passed=False,
                vendor=conn.vendor,
                database=db_name,
                data_schema=data_schema,
                runtime_role=target_role,
                inspected_by_role=inspected_by_role,
                catalog_counts=catalog_counts,
                findings=findings,
            )

        _role_oid, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolcanlogin = role_row
        if not rolcanlogin:
            findings.append(
                PreflightFinding(
                    code="RUNTIME_ROLE_NO_LOGIN",
                    severity="ERROR",
                    message=f"Runtime role '{target_role}' does not have LOGIN attribute.",
                    remediation=f"Grant LOGIN to runtime role '{target_role}' or specify the actual runtime login role.",
                )
            )

        forbidden_attrs = []
        if rolsuper:
            forbidden_attrs.append("SUPERUSER")
        if rolbypassrls:
            forbidden_attrs.append("BYPASSRLS")
        if rolcreaterole:
            forbidden_attrs.append("CREATEROLE")
        if rolcreatedb:
            forbidden_attrs.append("CREATEDB")
        if forbidden_attrs:
            findings.append(
                PreflightFinding(
                    code="RUNTIME_ROLE_EXCESSIVE_ATTRIBUTES",
                    severity="ERROR",
                    message=(
                        f"Runtime role '{target_role}' has forbidden elevated attributes: "
                        f"{', '.join(forbidden_attrs)}."
                    ),
                    remediation=(
                        "Create a dedicated runtime role with NOSUPERUSER NOCREATEDB NOCREATEROLE "
                        "NOBYPASSRLS NOINHERIT (do not use postgres, neon_superuser, or *_owner for runtime)."
                    ),
                )
            )

        # 2. Check inherited membership in elevated roles (including pg_database_owner / neon_superuser)
        cursor.execute(
            """
            SELECT r.rolname
            FROM pg_catalog.pg_roles r
            WHERE r.rolname <> %s
              AND (
                  r.rolsuper
                  OR r.rolbypassrls
                  OR r.rolcreaterole
                  OR r.rolcreatedb
                  OR r.rolname = 'pg_database_owner'
              )
              AND pg_catalog.pg_has_role(%s, r.oid, 'MEMBER')
            ORDER BY r.rolname
            """,
            [target_role, target_role],
        )
        elevated_groups = [row[0] for row in cursor.fetchall()]
        if elevated_groups:
            findings.append(
                PreflightFinding(
                    code="RUNTIME_ROLE_INHERITED_ELEVATED_MEMBERSHIP",
                    severity="ERROR",
                    message=(
                        f"Runtime role '{target_role}' is a member of elevated/owner role(s): "
                        f"{', '.join(elevated_groups)}."
                    ),
                    remediation=(
                        "Remove the runtime role from all owner/admin group roles and create an isolated "
                        "non-owner runtime role."
                    ),
                )
            )

        # 3. Ownership checks (direct OR via role membership) on DB, schemas, quran_core tables, guard functions
        cursor.execute(
            """
            SELECT pg_catalog.pg_get_userbyid(datdba), pg_catalog.pg_has_role(%s, datdba, 'MEMBER')
            FROM pg_catalog.pg_database
            WHERE datname = %s
            """,
            [target_role, db_name],
        )
        db_owner, owns_db = cursor.fetchone()
        if owns_db:
            findings.append(
                PreflightFinding(
                    code="RUNTIME_ROLE_OWNS_DATABASE",
                    severity="ERROR",
                    message=(
                        f"Runtime role '{target_role}' owns (or inherits ownership from '{db_owner}' of) "
                        f"database '{db_name}'."
                    ),
                    remediation=(
                        "Separate the migration/owner role from the runtime application role; run Django "
                        "under a non-owner runtime role."
                    ),
                )
            )

        cursor.execute(
            """
            SELECT nspname, pg_catalog.pg_get_userbyid(nspowner),
                   pg_catalog.pg_has_role(%s, nspowner, 'MEMBER')
            FROM pg_catalog.pg_namespace
            WHERE nspname IN (%s, %s)
            ORDER BY nspname
            """,
            [target_role, data_schema, GUARD_SCHEMA],
        )
        schema_rows = {row[0]: (row[1], row[2]) for row in cursor.fetchall()}
        if data_schema not in schema_rows:
            findings.append(
                PreflightFinding(
                    code="DATA_SCHEMA_MISSING",
                    severity="ERROR",
                    message=f"Expected data schema '{data_schema}' does not exist.",
                    remediation="Verify schema configuration and run Django migrations before preflight.",
                )
            )
        elif schema_rows[data_schema][1]:
            findings.append(
                PreflightFinding(
                    code="RUNTIME_ROLE_OWNS_DATA_SCHEMA",
                    severity="ERROR",
                    message=(
                        f"Runtime role '{target_role}' owns (or inherits ownership from "
                        f"'{schema_rows[data_schema][0]}' of) data schema '{data_schema}'."
                    ),
                    remediation=f"Keep '{data_schema}' owned by the migration/owner role, not '{target_role}'.",
                )
            )

        guard_schema_exists = GUARD_SCHEMA in schema_rows
        if not guard_schema_exists:
            findings.append(
                PreflightFinding(
                    code="GUARD_SCHEMA_MISSING",
                    severity="ERROR",
                    message=f"Isolated immutability schema '{GUARD_SCHEMA}' is missing.",
                    remediation="Apply migration quran_core.0008_phase6c_pg_immutability_hardening as the migration/owner role.",
                )
            )
        elif schema_rows[GUARD_SCHEMA][1]:
            findings.append(
                PreflightFinding(
                    code="RUNTIME_ROLE_OWNS_GUARD_SCHEMA",
                    severity="ERROR",
                    message=(
                        f"Runtime role '{target_role}' owns (or inherits ownership from "
                        f"'{schema_rows[GUARD_SCHEMA][0]}' of) guard schema '{GUARD_SCHEMA}'."
                    ),
                    remediation=(
                        f"Run migrations as the dedicated migration/owner role so '{GUARD_SCHEMA}' is "
                        f"not owned by '{target_role}'."
                    ),
                )
            )

        # Check ownership of quran_core_* tables
        cursor.execute(
            """
            SELECT c.relname, pg_catalog.pg_get_userbyid(c.relowner)
            FROM pg_catalog.pg_class c
            JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = %s
              AND c.relkind IN ('r', 'p')
              AND pg_catalog.starts_with(c.relname::text, 'quran_core_')
              AND pg_catalog.pg_has_role(%s, c.relowner, 'MEMBER')
            ORDER BY c.relname
            """,
            [data_schema, target_role],
        )
        owned_tables = [f"{row[0]} (owner={row[1]})" for row in cursor.fetchall()]
        if owned_tables:
            findings.append(
                PreflightFinding(
                    code="RUNTIME_ROLE_OWNS_QURAN_TABLES",
                    severity="ERROR",
                    message=(
                        f"Runtime role '{target_role}' owns (or inherits ownership of) "
                        f"{len(owned_tables)} quran_core table(s) (e.g. {', '.join(owned_tables[:5])}); "
                        "table owners can execute ALTER TABLE ... DISABLE TRIGGER."
                    ),
                    remediation=(
                        "Ensure all quran_core_* tables are owned by the migration/owner role and connect "
                        "the Django runtime using a separate non-owner role."
                    ),
                )
            )

        # 4. Database-level and schema-level privilege checks
        cursor.execute(
            """
            SELECT
                pg_catalog.has_database_privilege(%s, %s, 'CONNECT'),
                pg_catalog.has_database_privilege(%s, %s, 'CREATE'),
                pg_catalog.has_database_privilege(%s, %s, 'TEMP'),
                pg_catalog.has_database_privilege('public', %s, 'TEMP')
            """,
            [target_role, db_name, target_role, db_name, target_role, db_name, db_name],
        )
        can_connect, can_create_db, has_temp, public_has_temp = cursor.fetchone()
        if not can_connect:
            findings.append(
                PreflightFinding(
                    code="RUNTIME_ROLE_MISSING_DB_CONNECT",
                    severity="ERROR",
                    message=f"Runtime role '{target_role}' lacks CONNECT on database '{db_name}'.",
                    remediation=f'Run: GRANT CONNECT ON DATABASE "{db_name}" TO "{target_role}";',
                )
            )
        if can_create_db:
            findings.append(
                PreflightFinding(
                    code="RUNTIME_ROLE_HAS_DB_CREATE",
                    severity="ERROR",
                    message=f"Runtime role '{target_role}' has CREATE privilege on database '{db_name}'.",
                    remediation=(
                        f'Run as DB owner: REVOKE CREATE ON DATABASE "{db_name}" FROM PUBLIC, "{target_role}";'
                    ),
                )
            )
        if has_temp:
            via_public = " (inherited from PUBLIC)" if public_has_temp else ""
            findings.append(
                PreflightFinding(
                    code="RUNTIME_ROLE_HAS_DB_TEMP",
                    severity="ERROR",
                    message=(
                        f"Runtime role '{target_role}' has TEMP privilege on database '{db_name}'{via_public}."
                    ),
                    remediation=(
                        f'Run as DB owner: REVOKE TEMP ON DATABASE "{db_name}" FROM PUBLIC, "{target_role}"; '
                        "(explicitly GRANT TEMP to any separate maintenance/reporting roles that require temp tables)."
                    ),
                )
            )

        if data_schema in schema_rows:
            cursor.execute(
                """
                SELECT
                    pg_catalog.has_schema_privilege(%s, %s, 'USAGE'),
                    pg_catalog.has_schema_privilege(%s, %s, 'CREATE'),
                    pg_catalog.has_schema_privilege('public', %s, 'CREATE')
                """,
                [target_role, data_schema, target_role, data_schema, data_schema],
            )
            has_data_usage, has_data_create, public_data_create = cursor.fetchone()
            if not has_data_usage:
                findings.append(
                    PreflightFinding(
                        code="RUNTIME_ROLE_MISSING_SCHEMA_USAGE",
                        severity="ERROR",
                        message=f"Runtime role '{target_role}' lacks USAGE on schema '{data_schema}'.",
                        remediation=f'Run as schema owner: GRANT USAGE ON SCHEMA "{data_schema}" TO "{target_role}";',
                    )
                )
            if has_data_create:
                via_public = " (inherited from PUBLIC)" if public_data_create else ""
                findings.append(
                    PreflightFinding(
                        code="RUNTIME_ROLE_HAS_SCHEMA_CREATE",
                        severity="ERROR",
                        message=(
                            f"Runtime role '{target_role}' has CREATE on schema '{data_schema}'{via_public}."
                        ),
                        remediation=(
                            f'Run as schema owner: REVOKE CREATE ON SCHEMA "{data_schema}" FROM PUBLIC, "{target_role}";'
                        ),
                    )
                )

        if guard_schema_exists:
            cursor.execute(
                """
                SELECT
                    pg_catalog.has_schema_privilege(%s, %s, 'USAGE'),
                    pg_catalog.has_schema_privilege(%s, %s, 'CREATE'),
                    pg_catalog.has_schema_privilege('public', %s, 'USAGE'),
                    pg_catalog.has_schema_privilege('public', %s, 'CREATE')
                """,
                [target_role, GUARD_SCHEMA, target_role, GUARD_SCHEMA, GUARD_SCHEMA, GUARD_SCHEMA],
            )
            rt_g_usage, rt_g_create, pub_g_usage, pub_g_create = cursor.fetchone()
            if rt_g_usage or rt_g_create:
                findings.append(
                    PreflightFinding(
                        code="RUNTIME_ROLE_HAS_GUARD_SCHEMA_ACCESS",
                        severity="ERROR",
                        message=(
                            f"Runtime role '{target_role}' has privileges on '{GUARD_SCHEMA}' "
                            f"(USAGE={rt_g_usage}, CREATE={rt_g_create})."
                        ),
                        remediation=f'Run as guard owner: REVOKE ALL ON SCHEMA "{GUARD_SCHEMA}" FROM PUBLIC, "{target_role}";',
                    )
                )
            if pub_g_usage or pub_g_create:
                findings.append(
                    PreflightFinding(
                        code="PUBLIC_HAS_GUARD_SCHEMA_ACCESS",
                        severity="ERROR",
                        message=f"PUBLIC has privileges on '{GUARD_SCHEMA}' (USAGE={pub_g_usage}, CREATE={pub_g_create}).",
                        remediation=f'Run as guard owner: REVOKE ALL ON SCHEMA "{GUARD_SCHEMA}" FROM PUBLIC;',
                    )
                )

        # 5. Table & sequence privilege checks on quran_core_*
        cursor.execute(
            """
            SELECT
                c.relname,
                pg_catalog.has_table_privilege(%s, c.oid, 'SELECT'),
                pg_catalog.has_table_privilege(%s, c.oid, 'INSERT'),
                pg_catalog.has_table_privilege(%s, c.oid, 'UPDATE'),
                pg_catalog.has_table_privilege(%s, c.oid, 'DELETE'),
                pg_catalog.has_table_privilege(%s, c.oid, 'TRUNCATE'),
                pg_catalog.has_table_privilege(%s, c.oid, 'TRIGGER'),
                pg_catalog.has_table_privilege(%s, c.oid, 'REFERENCES')
            FROM pg_catalog.pg_class c
            JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = %s
              AND c.relkind IN ('r', 'p')
              AND pg_catalog.starts_with(c.relname::text, 'quran_core_')
            ORDER BY c.relname
            """,
            [target_role] * 7 + [data_schema],
        )
        table_priv_rows = cursor.fetchall()
        catalog_counts["quranCoreTables"] = len(table_priv_rows)
        if not table_priv_rows:
            findings.append(
                PreflightFinding(
                    code="QURAN_CORE_TABLES_MISSING",
                    severity="ERROR",
                    message=f"No quran_core_* tables found in schema '{data_schema}'.",
                    remediation="Run Django migrations as the migration/owner role before preflight.",
                )
            )
        else:
            forbidden_table_privs: list[str] = []
            missing_dml_tables: list[str] = []
            for relname, p_sel, p_ins, p_upd, p_del, p_trunc, p_trig, p_ref in table_priv_rows:
                bad = [
                    name
                    for name, val in (("TRUNCATE", p_trunc), ("TRIGGER", p_trig), ("REFERENCES", p_ref))
                    if val
                ]
                if bad:
                    forbidden_table_privs.append(f"{relname}({','.join(bad)})")
                if require_dml_privileges and not (p_sel and p_ins and p_upd and p_del):
                    missing = [
                        name
                        for name, val in (("SELECT", p_sel), ("INSERT", p_ins), ("UPDATE", p_upd), ("DELETE", p_del))
                        if not val
                    ]
                    missing_dml_tables.append(f"{relname}(missing {','.join(missing)})")
            if forbidden_table_privs:
                findings.append(
                    PreflightFinding(
                        code="RUNTIME_ROLE_FORBIDDEN_TABLE_PRIVILEGES",
                        severity="ERROR",
                        message=(
                            f"Runtime role '{target_role}' holds forbidden table privilege(s) on "
                            f"{len(forbidden_table_privs)} quran_core table(s) "
                            f"(e.g. {', '.join(forbidden_table_privs[:5])})."
                        ),
                        remediation=(
                            f'Run as table owner: REVOKE TRUNCATE, TRIGGER, REFERENCES ON ALL TABLES IN SCHEMA '
                            f'"{data_schema}" FROM PUBLIC, "{target_role}";'
                        ),
                    )
                )
            if missing_dml_tables:
                findings.append(
                    PreflightFinding(
                        code="RUNTIME_ROLE_MISSING_DML_PRIVILEGES",
                        severity="ERROR",
                        message=(
                            f"Runtime role '{target_role}' is missing required DML privilege(s) on "
                            f"{len(missing_dml_tables)} quran_core table(s) "
                            f"(e.g. {', '.join(missing_dml_tables[:5])})."
                        ),
                        remediation=(
                            f'Run as table owner: GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA '
                            f'"{data_schema}" TO "{target_role}";'
                        ),
                    )
                )

        if require_dml_privileges:
            cursor.execute(
                """
                SELECT
                    c.relname,
                    pg_catalog.has_sequence_privilege(%s, c.oid, 'USAGE'),
                    pg_catalog.has_sequence_privilege(%s, c.oid, 'SELECT')
                FROM pg_catalog.pg_class c
                JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname = %s
                  AND c.relkind = 'S'
                  AND pg_catalog.starts_with(c.relname::text, 'quran_core_')
                ORDER BY c.relname
                """,
                [target_role, target_role, data_schema],
            )
            missing_seqs = [
                row[0] for row in cursor.fetchall() if not (row[1] and row[2])
            ]
            if missing_seqs:
                findings.append(
                    PreflightFinding(
                        code="RUNTIME_ROLE_MISSING_SEQUENCE_PRIVILEGES",
                        severity="ERROR",
                        message=(
                            f"Runtime role '{target_role}' is missing USAGE/SELECT on "
                            f"{len(missing_seqs)} quran_core sequence(s) (e.g. {', '.join(missing_seqs[:5])})."
                        ),
                        remediation=(
                            f'Run as owner: GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA '
                            f'"{data_schema}" TO "{target_role}";'
                        ),
                    )
                )

        # 6. Catalog & function hardening verification (migration 0008 integrity)
        cursor.execute(
            """
            SELECT COUNT(*)
            FROM pg_catalog.pg_proc p
            JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = %s
              AND pg_catalog.starts_with(p.proname::text, 'quran_core_')
            """,
            [data_schema],
        )
        legacy_fn_count = int(cursor.fetchone()[0])
        catalog_counts["legacyPublicFunctions"] = legacy_fn_count
        if legacy_fn_count > 0:
            findings.append(
                PreflightFinding(
                    code="LEGACY_UNQUALIFIED_GUARD_FUNCTIONS_PRESENT",
                    severity="ERROR",
                    message=(
                        f"Found {legacy_fn_count} legacy quran_core_* function(s) in schema '{data_schema}'."
                    ),
                    remediation="Re-apply migration quran_core.0008_phase6c_pg_immutability_hardening.",
                )
            )

        if guard_schema_exists:
            cursor.execute(
                """
                SELECT
                    p.proname,
                    pg_catalog.pg_get_function_identity_arguments(p.oid) AS fn_args,
                    pg_catalog.pg_get_function_result(p.oid) AS fn_result,
                    (p.prorettype = 'trigger'::regtype) AS is_trigger_fn,
                    p.prosecdef,
                    COALESCE(%s = ANY(p.proconfig), FALSE) AS has_pinned_search_path,
                    pg_catalog.has_function_privilege(%s, p.oid, 'EXECUTE') AS rt_exec,
                    pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') AS pub_exec,
                    pg_catalog.pg_has_role(%s, p.proowner, 'MEMBER') AS rt_owns_fn,
                    pg_catalog.pg_get_userbyid(p.proowner) AS fn_owner
                FROM pg_catalog.pg_proc p
                JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
                WHERE n.nspname = %s
                ORDER BY p.proname, fn_args
                """,
                [REQUIRED_SEARCH_PATH_CONFIG, target_role, target_role, GUARD_SCHEMA],
            )
            fn_rows = cursor.fetchall()
            trig_fn_count = sum(1 for r in fn_rows if r[3])
            helper_fn_count = sum(1 for r in fn_rows if not r[3])
            catalog_counts["guardFunctionsTotal"] = len(fn_rows)
            catalog_counts["guardTriggerFunctions"] = trig_fn_count
            catalog_counts["guardHelperFunctions"] = helper_fn_count

            observed_fns_by_name: dict[str, list[tuple[Any, ...]]] = {}
            for r in fn_rows:
                observed_fns_by_name.setdefault(r[0], []).append(r)

            missing_fns = sorted(set(EXPECTED_GUARD_FUNCTIONS) - set(observed_fns_by_name))
            unexpected_fns = sorted(set(observed_fns_by_name) - set(EXPECTED_GUARD_FUNCTIONS))
            sig_mismatches: list[str] = []
            for fn_name, (exp_args, exp_ret) in sorted(EXPECTED_GUARD_FUNCTIONS.items()):
                matches = observed_fns_by_name.get(fn_name, [])
                if not matches:
                    continue
                if len(matches) != 1:
                    sig_mismatches.append(f"{fn_name}(overloaded x{len(matches)})")
                    continue
                _name, obs_args, obs_ret = matches[0][0], matches[0][1], matches[0][2]
                if obs_args != exp_args or obs_ret != exp_ret:
                    sig_mismatches.append(
                        f"{fn_name}(got ({obs_args})->{obs_ret}, expected ({exp_args})->{exp_ret})"
                    )

            if (
                len(fn_rows) != EXPECTED_GUARD_TOTAL_FUNCTION_COUNT
                or trig_fn_count != EXPECTED_GUARD_TRIGGER_FUNCTION_COUNT
                or helper_fn_count != EXPECTED_GUARD_HELPER_FUNCTION_COUNT
            ):
                findings.append(
                    PreflightFinding(
                        code="GUARD_FUNCTION_COUNT_MISMATCH",
                        severity="ERROR",
                        message=(
                            f"Expected {EXPECTED_GUARD_TOTAL_FUNCTION_COUNT} functions in '{GUARD_SCHEMA}' "
                            f"({EXPECTED_GUARD_TRIGGER_FUNCTION_COUNT} trigger + "
                            f"{EXPECTED_GUARD_HELPER_FUNCTION_COUNT} helper), found {len(fn_rows)} "
                            f"({trig_fn_count} trigger + {helper_fn_count} helper)."
                        ),
                        remediation=f"Verify migration quran_core.{EXPECTED_MIGRATION_HEAD} is applied cleanly.",
                    )
                )

            if missing_fns or unexpected_fns or sig_mismatches:
                parts = []
                if missing_fns:
                    parts.append(f"missing={','.join(missing_fns[:5])}")
                if unexpected_fns:
                    parts.append(f"unexpected={','.join(unexpected_fns[:5])}")
                if sig_mismatches:
                    parts.append(f"signature_mismatch={'; '.join(sig_mismatches[:5])}")
                findings.append(
                    PreflightFinding(
                        code="GUARD_FUNCTION_INVENTORY_MISMATCH",
                        severity="ERROR",
                        message=(
                            f"Exact function inventory mismatch in '{GUARD_SCHEMA}': {' | '.join(parts)}."
                        ),
                        remediation=f"Reconcile '{GUARD_SCHEMA}' strictly against migration quran_core.{EXPECTED_MIGRATION_HEAD}.",
                    )
                )

            unhardened = [r[0] for r in fn_rows if not (r[4] and r[5])]
            if unhardened:
                findings.append(
                    PreflightFinding(
                        code="GUARD_FUNCTION_CONFIG_INVALID",
                        severity="ERROR",
                        message=(
                            f"{len(unhardened)} function(s) in '{GUARD_SCHEMA}' lack SECURITY DEFINER "
                            f"or pinned '{REQUIRED_SEARCH_PATH_CONFIG}': {', '.join(unhardened[:5])}."
                        ),
                        remediation=f"Re-apply migration quran_core.{EXPECTED_MIGRATION_HEAD}.",
                    )
                )

            rt_exec_fns = [r[0] for r in fn_rows if r[6]]
            if rt_exec_fns:
                findings.append(
                    PreflightFinding(
                        code="RUNTIME_ROLE_CAN_EXECUTE_GUARD_FUNCTIONS",
                        severity="ERROR",
                        message=(
                            f"Runtime role '{target_role}' holds EXECUTE on {len(rt_exec_fns)} function(s) "
                            f"in '{GUARD_SCHEMA}' (e.g. {', '.join(rt_exec_fns[:5])})."
                        ),
                        remediation=(
                            f'Run as guard owner: REVOKE ALL ON ALL FUNCTIONS IN SCHEMA "{GUARD_SCHEMA}" '
                            f'FROM PUBLIC, "{target_role}";'
                        ),
                    )
                )

            pub_exec_fns = [r[0] for r in fn_rows if r[7]]
            if pub_exec_fns:
                findings.append(
                    PreflightFinding(
                        code="PUBLIC_CAN_EXECUTE_GUARD_FUNCTIONS",
                        severity="ERROR",
                        message=(
                            f"PUBLIC holds EXECUTE on {len(pub_exec_fns)} function(s) in '{GUARD_SCHEMA}'."
                        ),
                        remediation=f'Run as guard owner: REVOKE ALL ON ALL FUNCTIONS IN SCHEMA "{GUARD_SCHEMA}" FROM PUBLIC;',
                    )
                )

            rt_owned_fns = [f"{r[0]}(owner={r[9]})" for r in fn_rows if r[8]]
            if rt_owned_fns:
                findings.append(
                    PreflightFinding(
                        code="RUNTIME_ROLE_OWNS_GUARD_FUNCTIONS",
                        severity="ERROR",
                        message=(
                            f"Runtime role '{target_role}' owns (or inherits ownership of) {len(rt_owned_fns)} "
                            f"function(s) in '{GUARD_SCHEMA}': {', '.join(rt_owned_fns[:5])}."
                        ),
                        remediation=f"Ensure all functions in '{GUARD_SCHEMA}' are owned by the migration/owner role.",
                    )
                )

        # Verify exact 32 immutability triggers: schema, table, trigger name, function, signature,
        # timing, event set, FOR EACH ROW, enabled state, no WHEN filter, no column-scoped filter.
        cursor.execute(
            """
            SELECT
                c.relname,
                t.tgname,
                t.tgenabled,
                fn_ns.nspname,
                p.proname,
                pg_catalog.pg_get_function_identity_arguments(p.oid) AS fn_args,
                pg_catalog.pg_get_function_result(p.oid) AS fn_result,
                t.tgtype,
                (t.tgqual IS NOT NULL) AS has_when_clause,
                COALESCE(pg_catalog.cardinality(t.tgattr), 0) AS scoped_col_count
            FROM pg_catalog.pg_trigger t
            JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
            JOIN pg_catalog.pg_namespace tbl_ns ON tbl_ns.oid = c.relnamespace
            JOIN pg_catalog.pg_proc p ON p.oid = t.tgfoid
            JOIN pg_catalog.pg_namespace fn_ns ON fn_ns.oid = p.pronamespace
            WHERE NOT t.tgisinternal
              AND tbl_ns.nspname = %s
              AND pg_catalog.starts_with(t.tgname::text, 'trg_qc_guard_')
            ORDER BY c.relname, t.tgname
            """,
            [data_schema],
        )
        trigger_rows = cursor.fetchall()
        catalog_counts["guardTriggersTotal"] = len(trigger_rows)
        observed_triggers = {(r[0], r[1]): r for r in trigger_rows}

        exact_valid_triggers = 0
        disabled_or_misplaced: list[str] = []
        trigger_config_mismatches: list[str] = []
        for key, row in sorted(observed_triggers.items()):
            tbl_name, trg_name, enabled, fn_schema, fn_name, fn_args, fn_ret, tgtype, has_when, scoped_cols = row
            timing, is_row, events = _decode_tgtype(int(tgtype))
            if enabled not in ("O", "A") or fn_schema != GUARD_SCHEMA:
                disabled_or_misplaced.append(f"{trg_name}@{tbl_name}(enabled={enabled},schema={fn_schema})")
                continue
            spec = EXPECTED_GUARD_TRIGGERS.get(key)
            if spec is None:
                continue
            exp_fn, exp_timing, exp_events = spec
            reasons: list[str] = []
            if fn_name != exp_fn:
                reasons.append(f"fn={fn_name}!={exp_fn}")
            if fn_args != "" or fn_ret != "trigger":
                reasons.append(f"sig=({fn_args})->{fn_ret}")
            if timing != exp_timing:
                reasons.append(f"timing={timing}!={exp_timing}")
            if events != exp_events:
                reasons.append(f"events={','.join(events)}!={','.join(exp_events)}")
            if not is_row:
                reasons.append("orientation=STATEMENT!=ROW")
            if has_when:
                reasons.append("has_when_clause=True")
            if int(scoped_cols) > 0:
                reasons.append(f"column_scoped_cols={scoped_cols}")
            if reasons:
                trigger_config_mismatches.append(f"{trg_name}@{tbl_name}({';'.join(reasons)})")
            else:
                exact_valid_triggers += 1

        catalog_counts["guardTriggersEnabled"] = exact_valid_triggers

        missing_triggers = [
            f"{t}@{tbl}"
            for (tbl, t) in sorted(set(EXPECTED_GUARD_TRIGGERS) - set(observed_triggers))
        ]
        unexpected_triggers = [
            f"{t}@{tbl}"
            for (tbl, t) in sorted(set(observed_triggers) - set(EXPECTED_GUARD_TRIGGERS))
        ]

        if len(trigger_rows) != EXPECTED_GUARD_TRIGGER_COUNT:
            findings.append(
                PreflightFinding(
                    code="GUARD_TRIGGER_COUNT_MISMATCH",
                    severity="ERROR",
                    message=(
                        f"Expected {EXPECTED_GUARD_TRIGGER_COUNT} immutability triggers in schema '{data_schema}', "
                        f"found {len(trigger_rows)}."
                    ),
                    remediation=f"Apply migration quran_core.{EXPECTED_MIGRATION_HEAD} as the migration/owner role.",
                )
            )

        if missing_triggers or unexpected_triggers:
            parts = []
            if missing_triggers:
                parts.append(f"missing={','.join(missing_triggers[:5])}")
            if unexpected_triggers:
                parts.append(f"unexpected={','.join(unexpected_triggers[:5])}")
            findings.append(
                PreflightFinding(
                    code="GUARD_TRIGGER_INVENTORY_MISMATCH",
                    severity="ERROR",
                    message=(
                        f"Exact trigger inventory mismatch in schema '{data_schema}': {' | '.join(parts)}."
                    ),
                    remediation=f"Reconcile triggers strictly against migration quran_core.{EXPECTED_MIGRATION_HEAD}.",
                )
            )

        if disabled_or_misplaced:
            findings.append(
                PreflightFinding(
                    code="GUARD_TRIGGER_DISABLED_OR_WRONG_SCHEMA",
                    severity="ERROR",
                    message=(
                        f"{len(disabled_or_misplaced)} immutability trigger(s) are disabled or not bound to "
                        f"'{GUARD_SCHEMA}': {', '.join(disabled_or_misplaced[:5])}."
                    ),
                    remediation=f"Re-enable all trg_qc_guard_* triggers and ensure migration {EXPECTED_MIGRATION_HEAD} is cleanly applied.",
                )
            )

        if trigger_config_mismatches:
            findings.append(
                PreflightFinding(
                    code="GUARD_TRIGGER_CONFIG_MISMATCH",
                    severity="ERROR",
                    message=(
                        f"{len(trigger_config_mismatches)} immutability trigger(s) have invalid definitions: "
                        f"{', '.join(trigger_config_mismatches[:5])}."
                    ),
                    remediation=f"Recreate mismatched triggers per migration quran_core.{EXPECTED_MIGRATION_HEAD}.",
                )
            )

    return PgRuntimeSecurityReport(
        passed=not any(f.severity == "ERROR" for f in findings),
        vendor=conn.vendor,
        database=db_name,
        data_schema=data_schema,
        runtime_role=target_role,
        inspected_by_role=inspected_by_role,
        catalog_counts=catalog_counts,
        findings=findings,
    )
