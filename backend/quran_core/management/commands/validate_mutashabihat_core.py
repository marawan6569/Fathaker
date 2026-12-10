"""Exhaustively validate canonical Mutashabihat ranges, tokens, quarantine, and counters."""

from __future__ import annotations

import json

from django.core.management.base import BaseCommand, CommandError

from quran_core.models import QuranCorpus
from quran_core.services.mutashabihat_validation import validate_mutashabihat_integrity


class Command(BaseCommand):
    help = "Run exhaustive cross-table canonical validation over MutashabihatPhrase and MutashabihatOccurrence."

    def add_arguments(self, parser):
        parser.add_argument("--corpus", default="hafs-asim-kufi")
        parser.add_argument("--version-label", default=None)
        parser.add_argument("--json", action="store_true", dest="as_json")

    def handle(self, *args, **options):
        corpus = QuranCorpus.objects.filter(code=options["corpus"]).first()
        if corpus is None:
            raise CommandError(f"QuranCorpus '{options['corpus']}' not found.")

        report = validate_mutashabihat_integrity(
            corpus,
            version_label=options["version_label"],
        )

        if options["as_json"]:
            self.stdout.write(json.dumps(report, ensure_ascii=False, indent=2))
        else:
            c = report["counts"]
            self.stdout.write(
                f"[{report['status']}] {report['source_version']} — "
                f"phrases={c['phrases_total']} (valid={c['phrases_source_valid']}, "
                f"quarantined={c['phrases_source_invalid_quarantined']}, public={c['phrases_public_eligible']}), "
                f"occs={c['occurrences_total']} (valid_distinct={c['occurrences_valid_distinct']}, "
                f"quarantined={c['occurrences_invalid_quarantined']}, dups={c['occurrences_exact_duplicates']}, "
                f"public={c['occurrences_public_eligible']}), errors={report['error_count']} "
                f"({report['duration_ms']} ms)"
            )

        if report["status"] != "PASS":
            raise CommandError(
                f"Mutashabihat canonical validation FAILED with {report['error_count']} error(s)."
            )
