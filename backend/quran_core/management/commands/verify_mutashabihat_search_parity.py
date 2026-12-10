"""Verify 340-query search oracle parity with Phase 3 canonical Mutashabihat phrase search."""

from __future__ import annotations

import json
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError

from quran_core.models import QuranCorpus, SearchProfileVersion
from quran_core.services.mutashabihat_queries import verify_mutashabihat_search_parity


class Command(BaseCommand):
    help = (
        "Run the complete 340-query search oracle with Phase 3 canonical Mutashabihat phrase search, "
        "reporting canonical text (296), canonical phrase (1), deferred 1421H page (43), and combined parity."
    )

    def add_arguments(self, parser):
        parser.add_argument("--oracle", type=Path, required=True, help="Path to private 340-case oracle.json.")
        parser.add_argument("--corpus", default="hafs-asim-kufi")
        parser.add_argument("--profile-code", default="default-quran-search")
        parser.add_argument("--profile-version", default=None)
        parser.add_argument("--version-label", default=None, help="Mutashabihat SourceVersion label.")
        parser.add_argument(
            "--legacy-sqlite",
            type=Path,
            default=None,
            help="Read-only path to disposable legacy SQLite copy (for deferred page cases and phrase PK lookup).",
        )
        parser.add_argument("--json", action="store_true", dest="as_json")

    def handle(self, *args, **options):
        corpus = QuranCorpus.objects.filter(code=options["corpus"]).first()
        if corpus is None:
            raise CommandError(f"QuranCorpus '{options['corpus']}' not found.")

        qs = SearchProfileVersion.objects.filter(corpus=corpus, code=options["profile_code"])
        if options["profile_version"]:
            spv = qs.filter(version=options["profile_version"]).first()
        else:
            spv = qs.filter(is_active=True).first() or qs.filter(validation_status="validated").first()
        if spv is None:
            raise CommandError("No validated SearchProfileVersion found. Run build_quran_search_profiles first.")

        report = verify_mutashabihat_search_parity(
            corpus,
            spv,
            options["oracle"],
            version_label=options["version_label"],
            legacy_sqlite_path=options["legacy_sqlite"],
        )

        if options["as_json"]:
            self.stdout.write(json.dumps(report, ensure_ascii=False, indent=2))
        else:
            ct = report["canonical_text_search_cases"]
            cp = report["canonical_mutashabihat_phrase_cases"]
            dp = report["deferred_page_cases_legacy_compat"]
            cc = report["combined_legacy_compatibility"]
            cw = report["client_worker_mirror_parity"]
            self.stdout.write(
                f"[{report['status']}] canonical_text={ct['passed']}/{ct['total']}, "
                f"canonical_phrase(preview)={cp['passed_private_preview']}/{cp['total']}, "
                f"canonical_phrase(public)={cp['passed_public_eligible']}/{cp['total']}, "
                f"deferred_page_compat={dp['passed_legacy_compat']}/{dp['total']}, "
                f"combined={cc['passed']}/{cc['total']}, client_worker={cw['passed']}/{cw['total']} "
                f"({report['duration_ms']} ms)"
            )

        if report["status"] != "PASS":
            raise CommandError(f"Mutashabihat search parity verification FAILED ({report['mismatch_count']} mismatches).")
