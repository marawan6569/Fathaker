"""Django management command: validate_quran_core."""

from __future__ import annotations

import json
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError

from quran_core.models import QuranCorpus
from quran_core.services.legacy_compat import reconcile_legacy_mapping
from quran_core.services.validation import validate_corpus_integrity


class Command(BaseCommand):
    help = "Run exhaustive canonical Quran Core integrity validation and emit a machine-readable report."

    def add_arguments(self, parser):
        parser.add_argument(
            "--corpus",
            default="hafs-asim-kufi",
            help="QuranCorpus code to validate (default: hafs-asim-kufi).",
        )
        parser.add_argument(
            "--check-legacy",
            action="store_true",
            help="Also verify 1-to-1 legacy Surah/Verse/Audio mapping against verses_* tables.",
        )
        parser.add_argument(
            "--report-out",
            default="",
            help="Optional path to write the JSON validation report.",
        )

    def handle(self, *args, **options):
        corpus = QuranCorpus.objects.filter(code=options["corpus"]).first()
        if corpus is None:
            raise CommandError(f"QuranCorpus '{options['corpus']}' does not exist.")

        report = validate_corpus_integrity(corpus, strict_expected_counts=True)
        if options["check_legacy"]:
            report["legacy_reconciliation"] = reconcile_legacy_mapping(corpus, sync_audio=False)

        encoded = json.dumps(report, ensure_ascii=False, indent=2)
        if options["report_out"]:
            out_path = Path(options["report_out"]).expanduser().resolve()
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_text(encoded + "\n", encoding="utf-8")

        self.stdout.write(encoded)
        if report["status"] != "PASS" or (
            options["check_legacy"] and report["legacy_reconciliation"]["status"] != "PASS"
        ):
            raise CommandError("Quran Core validation FAILED.")
