"""Emit the reusable typed Reader Data Contract for private preview and fixture-based testing."""

from __future__ import annotations

import json
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError

from quran_core.models import QuranCorpus
from quran_core.safety import assert_disposable_database
from quran_core.services.mushaf_layout import MADANI_1421H_EDITION_CODE, resolve_layout_version
from quran_core.services.mushaf_preview_data import build_reader_contract_dataset


class Command(BaseCommand):
    help = "Build reusable typed Reader Data Contract JSON chunks into a private output directory outside Git."

    def add_arguments(self, parser):
        parser.add_argument("--output-dir", type=Path, required=True)
        parser.add_argument("--qul-root", type=Path, default=None)
        parser.add_argument("--corpus", default="hafs-asim-kufi")
        parser.add_argument("--edition", default=MADANI_1421H_EDITION_CODE)
        parser.add_argument("--layout-version", default=None)
        parser.add_argument(
            "--visibility",
            default="public_eligible",
            choices=["public_eligible", "private_preview"],
        )
        parser.add_argument("--allow-private-preview", action="store_true")
        parser.add_argument("--include-qpc-v2-research", action="store_true")
        parser.add_argument("--pages", default=None, help="Optional comma-separated page subset (e.g. 1,2,50).")

    def handle(self, *args, **options):
        assert_disposable_database()
        corpus = QuranCorpus.objects.filter(code=options["corpus"]).first()
        if corpus is None:
            raise CommandError(f"QuranCorpus '{options['corpus']}' not found.")
        lv = resolve_layout_version(corpus, edition_code=options["edition"], version=options["layout_version"])
        pages_subset = (
            [int(p.strip()) for p in options["pages"].split(",") if p.strip()]
            if options["pages"]
            else None
        )
        result = build_reader_contract_dataset(
            corpus,
            options["output_dir"],
            layout_version=lv,
            qul_root=options["qul_root"],
            visibility=options["visibility"],
            allow_private_preview=options["allow_private_preview"],
            include_qpc_v2_research=options["include_qpc_v2_research"],
            pages_subset=pages_subset,
        )
        self.stdout.write(json.dumps(result, ensure_ascii=False, indent=2))
