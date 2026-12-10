"""Deterministically import the shared 1421H Madani 15-line Mushaf layout into disposable DB."""

from __future__ import annotations

import json
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError

from quran_core.models import QuranCorpus
from quran_core.safety import assert_disposable_database
from quran_core.services.mushaf_layout import import_mushaf_layout


class Command(BaseCommand):
    help = (
        "Import the shared 1421H Madani 15-line Mushaf layout (604 pages, 9,046 lines) after "
        "verifying row-identity between QUL Digital Khatt and QPC V2 layout SQLite databases."
    )

    def add_arguments(self, parser):
        parser.add_argument("--qul-root", type=Path, default=None, help="Private QUL workspace path.")
        parser.add_argument("--primary-db", type=Path, default=None, help="Explicit primary layout SQLite DB path.")
        parser.add_argument("--secondary-db", type=Path, default=None, help="Explicit secondary layout SQLite DB path.")
        parser.add_argument("--corpus", default="hafs-asim-kufi", help="Canonical QuranCorpus code.")
        parser.add_argument("--version-label", default=None, help="Immutable MushafLayoutVersion label.")
        parser.add_argument("--no-activate", action="store_true", help="Do not mark imported version active.")
        parser.add_argument("--json-out", type=Path, default=None, help="Optional JSON report output path.")

    def handle(self, *args, **options):
        assert_disposable_database()
        corpus = QuranCorpus.objects.filter(code=options["corpus"]).first()
        if corpus is None:
            raise CommandError(f"QuranCorpus '{options['corpus']}' not found. Run import_quran_foundation first.")

        result = import_mushaf_layout(
            corpus,
            qul_root=options["qul_root"],
            primary_db_path=options["primary_db"],
            secondary_db_path=options["secondary_db"],
            version_label=options["version_label"],
            activate=not options["no_activate"],
        )
        encoded = json.dumps(result, ensure_ascii=False, indent=2)
        if options["json_out"]:
            options["json_out"].parent.mkdir(parents=True, exist_ok=True)
            options["json_out"].write_text(encoded, encoding="utf-8")
        self.stdout.write(encoded)
