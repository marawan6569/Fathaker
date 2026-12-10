"""Django management command: import_quran_scripts."""

from __future__ import annotations

import json
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError

from quran_core.exceptions import QuranCoreError
from quran_core.models import QuranCorpus
from quran_core.safety import assert_disposable_database
from quran_core.services.fonts import verify_font_compatibility_matrix
from quran_core.services.registry import register_extended_rights_and_assets
from quran_core.services.scripts import import_default_scripts, import_script_variant


class Command(BaseCommand):
    help = (
        "Deterministically import Phase 2 Quran script representations (byte-faithful, no NFC/NFKC) "
        "from verified local QUL resources into a disposable database."
    )

    def add_arguments(self, parser):
        parser.add_argument(
            "--qul-root",
            default="",
            help="Path to the private directory containing extracted/ and raw/ QUL resources.",
        )
        parser.add_argument(
            "--corpus",
            default="hafs-asim-kufi",
            help="Target QuranCorpus code (default: hafs-asim-kufi).",
        )
        parser.add_argument(
            "--scripts",
            default="",
            help="Comma-separated script codes to import (default: qpc_hafs,digital_khatt_v2,qpc_v2_glyph).",
        )
        parser.add_argument(
            "--include-uthmani",
            action="store_true",
            help="Opt-in to also persist uthmani WBW tokens into TokenScriptText (deferred by default).",
        )
        parser.add_argument(
            "--source-file",
            default="",
            help="Optional explicit JSON source file when importing a single script version.",
        )
        parser.add_argument(
            "--version-label",
            default="",
            help="Optional explicit version label when importing a single script version.",
        )
        parser.add_argument(
            "--register-asset-catalog",
            action="store_true",
            help="Ensure Phase 2-4 font/layout AssetPacks & rights metadata are registered before font checks.",
        )
        parser.add_argument(
            "--verify-fonts",
            action="store_true",
            help="Run fontTools compatibility matrix (positive & negative checks) after importing scripts.",
        )
        parser.add_argument(
            "--imported-by",
            default="manage.py import_quran_scripts",
            help="Audit actor recorded on SourceImportBatch.",
        )
        parser.add_argument(
            "--report-out",
            default="",
            help="Optional path outside the repository to write the machine-readable JSON report.",
        )

    def handle(self, *args, **options):
        try:
            db_info = assert_disposable_database()
        except QuranCoreError as exc:
            raise CommandError(str(exc)) from exc

        qul_root = Path(options["qul_root"]).expanduser().resolve() if options["qul_root"] else None
        source_file = Path(options["source_file"]).expanduser().resolve() if options["source_file"] else None
        script_list = [s.strip() for s in options["scripts"].split(",") if s.strip()]

        if not qul_root and not source_file:
            raise CommandError("Provide --qul-root or --source-file.")

        try:
            if options["register_asset_catalog"] and qul_root is not None:
                asset_catalog = register_extended_rights_and_assets(qul_root)
            else:
                asset_catalog = None

            if source_file is not None:
                if len(script_list) != 1:
                    raise CommandError("--source-file requires exactly one script code via --scripts.")
                report = import_script_variant(
                    script_list[0],
                    source_file=source_file,
                    corpus_code=options["corpus"],
                    version_label=options["version_label"] or None,
                    imported_by=options["imported_by"],
                )
            else:
                report = import_default_scripts(
                    qul_root,
                    corpus_code=options["corpus"],
                    scripts=script_list or None,
                    include_uthmani=options["include_uthmani"],
                    imported_by=options["imported_by"],
                )

            report["database"] = db_info
            if asset_catalog is not None:
                report["asset_catalog"] = asset_catalog

            if options["verify_fonts"] and qul_root is not None:
                corpus = QuranCorpus.objects.get(code=options["corpus"])
                report["font_compatibility_matrix"] = verify_font_compatibility_matrix(
                    corpus,
                    qul_root,
                    record=True,
                )
        except QuranCoreError as exc:
            raise CommandError(str(exc)) from exc

        encoded = json.dumps(report, ensure_ascii=False, indent=2)
        if options["report_out"]:
            out_path = Path(options["report_out"]).expanduser().resolve()
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_text(encoded + "\n", encoding="utf-8")

        self.stdout.write(encoded)
        if report.get("status") != "PASS":
            raise CommandError("Quran script import FAILED.")
        if options["verify_fonts"] and report.get("font_compatibility_matrix", {}).get("status") != "PASS":
            raise CommandError("Font compatibility verification FAILED.")
