"""Exhaustively validate all 604 pages, 9,046 lines, and 83,668 canonical tokens of a MushafLayoutVersion."""

from __future__ import annotations

import json
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError

from quran_core.models import QuranCorpus
from quran_core.safety import assert_disposable_database
from quran_core.services.mushaf_layout import (
    MADANI_1421H_EDITION_CODE,
    resolve_layout_version,
    validate_mushaf_layout,
)


class Command(BaseCommand):
    help = "Run exhaustive 604-page / 9,046-line / 83,668-token validation on an imported MushafLayoutVersion."

    def add_arguments(self, parser):
        parser.add_argument("--corpus", default="hafs-asim-kufi")
        parser.add_argument("--edition", default=MADANI_1421H_EDITION_CODE)
        parser.add_argument("--layout-version", default=None)
        parser.add_argument("--non-strict", action="store_true")
        parser.add_argument("--json-out", type=Path, default=None)

    def handle(self, *args, **options):
        assert_disposable_database()
        corpus = QuranCorpus.objects.filter(code=options["corpus"]).first()
        if corpus is None:
            raise CommandError(f"QuranCorpus '{options['corpus']}' not found.")
        lv = resolve_layout_version(corpus, edition_code=options["edition"], version=options["layout_version"])
        report = validate_mushaf_layout(lv, strict_1421h=not options["non_strict"])
        encoded = json.dumps(report, ensure_ascii=False, indent=2)
        if options["json_out"]:
            options["json_out"].parent.mkdir(parents=True, exist_ok=True)
            options["json_out"].write_text(encoded, encoding="utf-8")
        self.stdout.write(encoded)
        if report["status"] != "PASS":
            raise CommandError(f"Layout validation FAILED with {report['error_count']} error(s).")
