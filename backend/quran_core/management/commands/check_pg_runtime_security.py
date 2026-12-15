"""Deployment preflight command verifying PostgreSQL least-privilege runtime security (Phase 6C)."""

from __future__ import annotations

import json

from django.core.management.base import BaseCommand, CommandError
from django.db import connections

from quran_core.services.pg_preflight import run_pg_runtime_security_preflight


class Command(BaseCommand):
    help = (
        "Fail-closed deployment preflight verifying PostgreSQL runtime role separation, "
        "least-privilege database/schema/table grants, and quran_core_guard immutability catalog integrity."
    )

    def add_arguments(self, parser):
        parser.add_argument(
            "--database",
            default="default",
            help="Django database alias to inspect (default: 'default').",
        )
        parser.add_argument(
            "--role",
            default=None,
            help=(
                "PostgreSQL runtime role name to verify. Defaults to current_user "
                "(recommended when running against the runtime DATABASE_URL)."
            ),
        )
        parser.add_argument(
            "--schema",
            default="public",
            help="Application data schema containing quran_core_* tables (default: 'public').",
        )
        parser.add_argument(
            "--json",
            action="store_true",
            dest="as_json",
            help="Emit machine-readable JSON output.",
        )
        parser.add_argument(
            "--skip-dml-check",
            action="store_true",
            help="Skip checking SELECT/INSERT/UPDATE/DELETE and sequence grants on quran_core_* objects.",
        )

    def handle(self, *args, **options):
        conn = connections[options["database"]]
        report = run_pg_runtime_security_preflight(
            db_connection=conn,
            runtime_role=options["role"],
            data_schema=options["schema"],
            require_dml_privileges=not options["skip_dml_check"],
        )
        payload = report.to_dict()

        if options["as_json"]:
            self.stdout.write(json.dumps(payload, indent=2, sort_keys=True))
        else:
            self.stdout.write(
                f"PostgreSQL Runtime Security Preflight: {payload['status']} "
                f"(db={payload['database']}, schema={payload['dataSchema']}, "
                f"runtimeRole={payload['runtimeRole']}, inspectedBy={payload['inspectedByRole']})"
            )
            if payload["catalogCounts"]:
                counts = payload["catalogCounts"]
                self.stdout.write(
                    f"  Catalog: triggers={counts.get('guardTriggersEnabled', 0)}/{counts.get('guardTriggersTotal', 0)}, "
                    f"triggerFunctions={counts.get('guardTriggerFunctions', 0)}, "
                    f"helperFunctions={counts.get('guardHelperFunctions', 0)}, "
                    f"totalGuardFunctions={counts.get('guardFunctionsTotal', 0)}, "
                    f"legacyPublicFunctions={counts.get('legacyPublicFunctions', 0)}"
                )
            for item in payload["findings"]:
                self.stderr.write(f"  [{item['severity']}] {item['code']}: {item['message']}")
                self.stderr.write(f"    Remediation: {item['remediation']}")

        if not report.passed:
            raise CommandError(
                f"PostgreSQL runtime security preflight FAILED with {payload['errorCount']} error(s)."
            )
