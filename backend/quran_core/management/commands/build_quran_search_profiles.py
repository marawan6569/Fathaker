"""Django management command: build_quran_search_profiles."""

from __future__ import annotations

import json
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError

from quran_core.exceptions import QuranCoreError
from quran_core.models import QuranCorpus, ScriptVariant
from quran_core.safety import assert_disposable_database
from quran_core.services.search import build_search_profile_version


class Command(BaseCommand):
    help = (
        "Deterministically build a versioned SearchProfileVersion and derived AyahSearchProfile rows "
        "from a validated canonical ScriptVariant (plus optional legacy compatibility strings)."
    )

    def add_arguments(self, parser):
        parser.add_argument(
            "--corpus",
            default="hafs-asim-kufi",
            help="Target QuranCorpus code (default: hafs-asim-kufi).",
        )
        parser.add_argument(
            "--script",
            default="qpc_hafs",
            help="Logical ScriptVariant code used to derive Uthmani search fields (default: qpc_hafs).",
        )
        parser.add_argument(
            "--script-version",
            default="",
            help="Optional specific ScriptVariant version (defaults to active version).",
        )
        parser.add_argument(
            "--profile-code",
            default="default-quran-search",
            help="Logical SearchProfileVersion code (default: default-quran-search).",
        )
        parser.add_argument(
            "--version-label",
            default="",
            help="Optional explicit immutable version label.",
        )
        parser.add_argument(
            "--algorithm",
            default="norm-v1",
            help="Normalization algorithm version (default: norm-v1).",
        )
        parser.add_argument(
            "--legacy-sqlite",
            default="",
            help="Optional read-only legacy SQLite copy for legacy parity strings when verses_verse is empty.",
        )
        parser.add_argument(
            "--no-legacy-compat",
            action="store_true",
            help="Build Uthmani-only search profiles without legacy compatibility strings.",
        )
        parser.add_argument(
            "--activate",
            action="store_true",
            help="Explicitly set this SearchProfileVersion as the active default for (corpus, profile_code).",
        )
        parser.add_argument(
            "--no-activate",
            action="store_true",
            help="Build without changing the current active SearchProfileVersion.",
        )
        parser.add_argument(
            "--allow-experimental-activate",
            action="store_true",
            help="Required alongside --activate when activating an experimental algorithm (e.g. norm-v2).",
        )
        parser.add_argument(
            "--report-out",
            default="",
            help="Optional path outside the repository to write the machine-readable JSON report.",
        )

    def handle(self, *args, **options):
        if options["activate"] and options["no_activate"]:
            raise CommandError("Cannot specify both --activate and --no-activate.")
        try:
            db_info = assert_disposable_database()
        except QuranCoreError as exc:
            raise CommandError(str(exc)) from exc

        corpus = QuranCorpus.objects.filter(code=options["corpus"]).first()
        if corpus is None:
            raise CommandError(f"QuranCorpus '{options['corpus']}' does not exist.")

        script_variant = None
        if options["script_version"]:
            script_variant = ScriptVariant.objects.filter(
                corpus=corpus,
                code=options["script"],
                version=options["script_version"],
            ).first()
            if script_variant is None:
                raise CommandError(
                    f"ScriptVariant '{options['script']}@{options['script_version']}' not found."
                )

        legacy_sqlite = Path(options["legacy_sqlite"]).expanduser().resolve() if options["legacy_sqlite"] else None
        activate_opt: bool | None = True if options["activate"] else (False if options["no_activate"] else None)

        try:
            report = build_search_profile_version(
                corpus,
                script_variant=script_variant,
                script_code=options["script"],
                profile_code=options["profile_code"],
                version_label=options["version_label"] or None,
                algorithm_version=options["algorithm"],
                include_legacy_compat=not options["no_legacy_compat"],
                legacy_sqlite_path=legacy_sqlite,
                activate=activate_opt,
                allow_experimental_activation=options["allow_experimental_activate"],
            )
            report["database"] = db_info
        except QuranCoreError as exc:
            raise CommandError(str(exc)) from exc

        encoded = json.dumps(report, ensure_ascii=False, indent=2)
        if options["report_out"]:
            out_path = Path(options["report_out"]).expanduser().resolve()
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_text(encoded + "\n", encoding="utf-8")

        self.stdout.write(encoded)
        if report.get("status") != "PASS":
            raise CommandError("Search profile build FAILED.")
