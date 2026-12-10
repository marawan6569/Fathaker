"""Django management command: rehearse_legacy_mapping."""

from __future__ import annotations

import json
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError

from quran_core.exceptions import QuranCoreError
from quran_core.models import QuranCorpus
from quran_core.safety import assert_disposable_database
from quran_core.services.legacy_compat import reconcile_legacy_mapping, rehearse_from_legacy_sqlite


class Command(BaseCommand):
    help = "Verify or synchronize deterministic legacy Verse/Surah/Audio mapping into canonical Quran Core."

    def add_arguments(self, parser):
        parser.add_argument("--corpus", default="hafs-asim-kufi")
        parser.add_argument(
            "--legacy-sqlite",
            default="",
            help="Optional read-only legacy SQLite copy path for cross-DB rehearsal.",
        )
        parser.add_argument(
            "--sync-audio",
            action="store_true",
            help="Link existing verses.Audio rows onto canonical Ayahs in the disposable DB.",
        )
        parser.add_argument(
            "--sync-surah-tashkeel",
            action="store_true",
            help="Copy legacy vocalized Surah names into Surah.name_arabic_tashkeel.",
        )

    def handle(self, *args, **options):
        try:
            assert_disposable_database(allow_read_only=not (options["sync_audio"] or options["sync_surah_tashkeel"]))
            corpus = QuranCorpus.objects.filter(code=options["corpus"]).first()
            if corpus is None:
                raise CommandError(f"QuranCorpus '{options['corpus']}' does not exist.")

            if options["legacy_sqlite"]:
                report = rehearse_from_legacy_sqlite(corpus, Path(options["legacy_sqlite"]))
            else:
                report = reconcile_legacy_mapping(
                    corpus,
                    sync_audio=options["sync_audio"],
                    sync_surah_tashkeel=options["sync_surah_tashkeel"],
                )
        except QuranCoreError as exc:
            raise CommandError(str(exc)) from exc

        self.stdout.write(json.dumps(report, ensure_ascii=False, indent=2))
        if report["status"] != "PASS":
            raise CommandError("Legacy mapping rehearsal FAILED.")
