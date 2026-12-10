"""Compare raw QUL, legacy DB, legacy frontend highlighting, and canonical Mutashabihat engine."""

from __future__ import annotations

import json
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError

from quran_core.models import QuranCorpus
from quran_core.services.mutashabihat_queries import compare_mutashabihat_against_legacy


class Command(BaseCommand):
    help = "Run exhaustive 4-way legacy-versus-canonical Mutashabihat comparison."

    def add_arguments(self, parser):
        parser.add_argument("--corpus", default="hafs-asim-kufi")
        parser.add_argument("--version-label", default=None)
        parser.add_argument(
            "--legacy-sqlite",
            type=Path,
            default=None,
            help="Read-only path to a disposable legacy SQLite copy (when running against a clean DB).",
        )
        parser.add_argument("--output", type=Path, default=None, help="Optional JSON output file.")
        parser.add_argument("--json", action="store_true", dest="as_json")

    def handle(self, *args, **options):
        corpus = QuranCorpus.objects.filter(code=options["corpus"]).first()
        if corpus is None:
            raise CommandError(f"QuranCorpus '{options['corpus']}' not found.")

        report = compare_mutashabihat_against_legacy(
            corpus,
            version_label=options["version_label"],
            legacy_sqlite_path=options["legacy_sqlite"],
        )

        if options["output"] is not None:
            out_path = Path(options["output"]).expanduser().resolve()
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")

        if options["as_json"]:
            self.stdout.write(json.dumps(report, ensure_ascii=False, indent=2))
            return

        lf = report["legacy_frontend_highlighting_reproduction"]
        el = report["separated_eligibility_metrics"]
        self.stdout.write(
            self.style.SUCCESS(
                f"Comparison {report['source_version']}: "
                f"legacy_frontend={lf['confirmed_highlighted']} highlighted / "
                f"{lf['suppressed_by_confirmed_filter']} suppressed / "
                f"{lf['invalid_legacy_source_bounds_occurrences']} invalid-src | "
                f"canonical_highlightable={el['structurally_highlightable_distinct_occurrences']} distinct | "
                f"private_preview={el['private_preview_eligible_occurrences']} | "
                f"public_eligible={el['public_eligible_occurrences']} ({report['duration_ms']} ms)"
            )
        )
