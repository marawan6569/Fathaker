"""Django management command: import_quran_foundation."""

from __future__ import annotations

import json
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError

from quran_core.exceptions import QuranCoreError
from quran_core.models import QuranCorpus
from quran_core.safety import assert_disposable_database
from quran_core.services.importer import import_hafs_foundation
from quran_core.services.legacy_compat import reconcile_legacy_mapping
from quran_core.services.registry import register_extended_rights_and_assets


class Command(BaseCommand):
    help = (
        "Deterministically import Phase 1 canonical Quran Core foundation (Hafs 'an 'Asim Kufic) "
        "from verified local QUL resources into a disposable database."
    )

    def add_arguments(self, parser):
        parser.add_argument(
            "--qul-root",
            required=True,
            help="Path to the private directory containing extracted/ and raw/ QUL resources.",
        )
        parser.add_argument(
            "--corpus",
            default="hafs-asim-kufi",
            help="Target QuranCorpus code (default: hafs-asim-kufi).",
        )
        parser.add_argument(
            "--imported-by",
            default="manage.py import_quran_foundation",
            help="Audit actor recorded on SourceImportBatch.",
        )
        parser.add_argument(
            "--register-asset-catalog",
            action="store_true",
            help="Also register Phase 2-4 rights/attribution and AssetPack metadata (no binaries copied).",
        )
        parser.add_argument(
            "--sync-legacy-audio",
            action="store_true",
            help="Also map and link legacy verses.Audio associations onto canonical Ayahs (reusing verses.Audio).",
        )
        parser.add_argument(
            "--sync-legacy-surah-tashkeel",
            action="store_true",
            help="Preserve legacy vocalized Surah names on canonical Surah.name_arabic_tashkeel.",
        )
        parser.add_argument(
            "--report-out",
            default="",
            help="Optional path outside the repository to write the machine-readable JSON report.",
        )

    def handle(self, *args, **options):
        try:
            db_info = assert_disposable_database()
            qul_root = Path(options["qul_root"]).expanduser().resolve()
            report = import_hafs_foundation(
                qul_root,
                corpus_code=options["corpus"],
                imported_by=options["imported_by"],
                strict_expected_counts=True,
            )
            report["database"] = db_info

            if options["register_asset_catalog"]:
                report["asset_catalog"] = register_extended_rights_and_assets(qul_root)

            if options["sync_legacy_audio"] or options["sync_legacy_surah_tashkeel"]:
                corpus = QuranCorpus.objects.get(code=options["corpus"])
                report["legacy_reconciliation"] = reconcile_legacy_mapping(
                    corpus,
                    sync_audio=options["sync_legacy_audio"],
                    sync_surah_tashkeel=options["sync_legacy_surah_tashkeel"],
                )
        except QuranCoreError as exc:
            raise CommandError(str(exc)) from exc

        encoded = json.dumps(report, ensure_ascii=False, indent=2)
        if options["report_out"]:
            out_path = Path(options["report_out"]).expanduser().resolve()
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_text(encoded + "\n", encoding="utf-8")

        self.stdout.write(encoded)
