"""Verify canonical 1421H 604-page search oracle and audit the 43 historical legacy page scenarios."""

from __future__ import annotations

import json
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError

from quran_core.models import QuranCorpus
from quran_core.safety import assert_disposable_database
from quran_core.services.mushaf_layout import MADANI_1421H_EDITION_CODE, resolve_layout_version
from quran_core.services.mushaf_search import build_1421h_page_search_oracle, verify_1421h_page_search


class Command(BaseCommand):
    help = "Verify all 604 canonical 1421H page mappings and separately audit the 43 legacy page scenarios."

    def add_arguments(self, parser):
        parser.add_argument("--corpus", default="hafs-asim-kufi")
        parser.add_argument("--edition", default=MADANI_1421H_EDITION_CODE)
        parser.add_argument("--layout-version", default=None)
        parser.add_argument("--legacy-oracle", type=Path, default=None, help="Path to original 340-case oracle.json.")
        parser.add_argument("--legacy-sqlite", type=Path, default=None, help="Optional read-only legacy SQLite copy for PG17 legacy parity.")
        parser.add_argument("--oracle-out", type=Path, default=None, help="Optional output path for 604-page 1421H oracle JSON.")
        parser.add_argument("--allow-private-preview", action="store_true")
        parser.add_argument("--json-out", type=Path, default=None)

    def handle(self, *args, **options):
        assert_disposable_database()
        corpus = QuranCorpus.objects.filter(code=options["corpus"]).first()
        if corpus is None:
            raise CommandError(f"QuranCorpus '{options['corpus']}' not found.")
        lv = resolve_layout_version(corpus, edition_code=options["edition"], version=options["layout_version"])
        if options["oracle_out"]:
            oracle = build_1421h_page_search_oracle(lv)
            options["oracle_out"].parent.mkdir(parents=True, exist_ok=True)
            options["oracle_out"].write_text(json.dumps(oracle, ensure_ascii=False, indent=2), encoding="utf-8")

        report = verify_1421h_page_search(
            corpus,
            layout_version=lv,
            legacy_oracle_path=options["legacy_oracle"],
            legacy_sqlite_path=options["legacy_sqlite"],
            allow_private_preview=options["allow_private_preview"],
        )
        encoded = json.dumps(report, ensure_ascii=False, indent=2)
        if options["json_out"]:
            options["json_out"].parent.mkdir(parents=True, exist_ok=True)
            options["json_out"].write_text(encoded, encoding="utf-8")
        self.stdout.write(encoded)
        if report["status"] != "PASS":
            raise CommandError("1421H canonical page search verification FAILED.")
