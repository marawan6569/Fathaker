"""Deterministically import a QUL Mutashabihat export into normalized canonical tables.

Never auto-approves imported records. Enforces disposable-database safety checks.
"""

from __future__ import annotations

import datetime
import json
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError

from quran_core.models import QuranCorpus
from quran_core.safety import assert_disposable_database
from quran_core.services.mutashabihat_import import import_mutashabihat_dataset


class Command(BaseCommand):
    help = (
        "Import an official QUL Mutashabihat export (phrases.json + phrase_verses.json) into "
        "staged canonical MutashabihatPhrase / MutashabihatOccurrence records without auto-approving."
    )

    def add_arguments(self, parser):
        parser.add_argument(
            "--qul-root",
            type=Path,
            default=None,
            help="Path to private QUL workspace containing raw/ and extracted/ subdirectories.",
        )
        parser.add_argument(
            "--phrases-json",
            type=Path,
            default=None,
            help="Explicit path to phrases.json (overrides --qul-root lookup).",
        )
        parser.add_argument(
            "--phrase-verses-json",
            type=Path,
            default=None,
            help="Explicit path to phrase_verses.json (optional; auto-detected as sibling if omitted).",
        )
        parser.add_argument(
            "--archive-path",
            type=Path,
            default=None,
            help="Optional path to original upstream archive (for exact archive SHA-256 provenance).",
        )
        parser.add_argument(
            "--corpus",
            default="hafs-asim-kufi",
            help="Canonical QuranCorpus code (default: hafs-asim-kufi).",
        )
        parser.add_argument(
            "--version-label",
            default=None,
            help="Immutable SourceVersion label (default: qul-2024-08-02 for the audited Aug 2024 export).",
        )
        parser.add_argument(
            "--upstream-updated-on",
            default=None,
            help="Optional upstream export date (YYYY-MM-DD).",
        )
        parser.add_argument(
            "--comparison-script",
            default="qpc_hafs",
            help="Verified Unicode script code used for research match triage (default: qpc_hafs).",
        )
        parser.add_argument(
            "--imported-by",
            default="import_mutashabihat_core",
            help="Audit actor recorded on SourceImportBatch.",
        )
        parser.add_argument(
            "--json",
            action="store_true",
            dest="as_json",
            help="Emit machine-readable JSON output.",
        )

    def handle(self, *args, **options):
        assert_disposable_database()

        corpus = QuranCorpus.objects.filter(code=options["corpus"]).first()
        if corpus is None:
            raise CommandError(
                f"QuranCorpus '{options['corpus']}' not found. Run import_quran_foundation first."
            )

        updated_on = None
        if options["upstream_updated_on"]:
            try:
                updated_on = datetime.date.fromisoformat(options["upstream_updated_on"])
            except ValueError as exc:
                raise CommandError(f"Invalid --upstream-updated-on date: {exc}") from exc

        result = import_mutashabihat_dataset(
            corpus,
            qul_root=options["qul_root"],
            phrases_path=options["phrases_json"],
            phrase_verses_path=options["phrase_verses_json"],
            archive_path=options["archive_path"],
            version_label=options["version_label"],
            upstream_updated_on=updated_on,
            imported_by=options["imported_by"],
            comparison_script_code=options["comparison_script"],
        )

        if options["as_json"]:
            self.stdout.write(json.dumps(result, ensure_ascii=False, indent=2))
            return

        c = result["counts"]
        self.stdout.write(
            self.style.SUCCESS(
                f"[{result['action']}] {result['source_version']} "
                f"({c.get('phrases_imported', 0)} phrases, {c.get('raw_occurrences_imported', 0)} raw occs, "
                f"{c.get('approved_phrases', 0)} approved) in {result['duration_ms']} ms"
            )
        )
