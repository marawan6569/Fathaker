"""Django management command: verify_quran_search_parity."""

from __future__ import annotations

import json
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError

from quran_core.exceptions import QuranCoreError
from quran_core.models import QuranCorpus, SearchProfileVersion
from quran_core.services.search import verify_search_oracle_parity


class Command(BaseCommand):
    help = (
        "Run the complete 340-query ordered search oracle against canonical SearchProfileVersion "
        "and emit a machine-readable parity report."
    )

    def add_arguments(self, parser):
        parser.add_argument(
            "--oracle",
            required=True,
            help="Path to the private 340-query oracle.json file.",
        )
        parser.add_argument(
            "--corpus",
            default="hafs-asim-kufi",
            help="QuranCorpus code (default: hafs-asim-kufi).",
        )
        parser.add_argument(
            "--profile-code",
            default="default-quran-search",
            help="Logical SearchProfileVersion code (default: default-quran-search).",
        )
        parser.add_argument(
            "--profile-version",
            default="",
            help="Optional explicit SearchProfileVersion version label (default: active version).",
        )
        parser.add_argument(
            "--legacy-sqlite",
            default="",
            help="Optional read-only legacy SQLite copy for legacy structural (page/phrase) oracle checks.",
        )
        parser.add_argument(
            "--report-out",
            default="",
            help="Optional path outside the repository to write the JSON parity report.",
        )

    def handle(self, *args, **options):
        corpus = QuranCorpus.objects.filter(code=options["corpus"]).first()
        if corpus is None:
            raise CommandError(f"QuranCorpus '{options['corpus']}' does not exist.")

        qs = SearchProfileVersion.objects.filter(corpus=corpus, code=options["profile_code"])
        if options["profile_version"]:
            spv = qs.filter(version=options["profile_version"]).first()
        else:
            spv = qs.filter(is_active=True).first() or qs.filter(validation_status="validated").first()
        if spv is None:
            raise CommandError(
                f"No SearchProfileVersion found for corpus='{corpus.code}', code='{options['profile_code']}'."
            )

        legacy_sqlite = Path(options["legacy_sqlite"]).expanduser().resolve() if options["legacy_sqlite"] else None

        try:
            report = verify_search_oracle_parity(
                spv,
                Path(options["oracle"]),
                legacy_sqlite_path=legacy_sqlite,
            )
        except QuranCoreError as exc:
            raise CommandError(str(exc)) from exc

        encoded = json.dumps(report, ensure_ascii=False, indent=2)
        if options["report_out"]:
            out_path = Path(options["report_out"]).expanduser().resolve()
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_text(encoded + "\n", encoding="utf-8")

        self.stdout.write(encoded)
        if report["status"] != "PASS":
            raise CommandError(
                f"Search oracle parity FAILED ({report['total_passed']}/{report['total_cases']})."
            )
