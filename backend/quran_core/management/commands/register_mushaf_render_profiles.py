"""Register immutable validated Phase 4 RenderProfiles (Advanced DK V2, Flexible Unicode, QPC V2 Research)."""

from __future__ import annotations

import json
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError

from quran_core.models import QuranCorpus
from quran_core.safety import assert_disposable_database
from quran_core.services.mushaf_layout import (
    MADANI_1421H_EDITION_CODE,
    register_default_render_profiles,
    resolve_layout_version,
)


class Command(BaseCommand):
    help = "Register validated RenderProfile compatibility contracts for the 1421H Mushaf and Flexible Unicode modes."

    def add_arguments(self, parser):
        parser.add_argument("--corpus", default="hafs-asim-kufi")
        parser.add_argument("--edition", default=MADANI_1421H_EDITION_CODE)
        parser.add_argument("--layout-version", default=None)
        parser.add_argument("--profile-version", default="2026.12.10-v1")
        parser.add_argument("--no-activate", action="store_true")
        parser.add_argument("--json-out", type=Path, default=None)

    def handle(self, *args, **options):
        assert_disposable_database()
        corpus = QuranCorpus.objects.filter(code=options["corpus"]).first()
        if corpus is None:
            raise CommandError(f"QuranCorpus '{options['corpus']}' not found.")
        lv = resolve_layout_version(corpus, edition_code=options["edition"], version=options["layout_version"])
        result = register_default_render_profiles(
            corpus,
            layout_version=lv,
            profile_version=options["profile_version"],
            activate=not options["no_activate"],
        )
        encoded = json.dumps(result, ensure_ascii=False, indent=2)
        if options["json_out"]:
            options["json_out"].parent.mkdir(parents=True, exist_ok=True)
            options["json_out"].write_text(encoded, encoding="utf-8")
        self.stdout.write(encoded)
