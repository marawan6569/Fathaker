"""Management command to generate a development-only Ed25519 signing keypair strictly outside Git."""

from __future__ import annotations

import json
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError

from quran_core.exceptions import ContentPublishError, SignatureVerificationError
from quran_core.services.signing import generate_ed25519_keypair_files


class Command(BaseCommand):
    help = (
        "Generate a private_development Ed25519 signing keypair outside any Git repository "
        "(strictly refuses production keys and Git output paths)."
    )

    def add_arguments(self, parser):
        parser.add_argument(
            "--key-id",
            required=True,
            help="Key identifier (e.g. fathaker-dev-2026-k1).",
        )
        parser.add_argument(
            "--output-dir",
            required=True,
            type=Path,
            help="Private local directory strictly OUTSIDE any Git repository.",
        )
        parser.add_argument(
            "--overwrite",
            action="store_true",
            help="Allow overwriting an existing dev key file with the same key-id.",
        )

    def handle(self, *args, **options):
        try:
            meta = generate_ed25519_keypair_files(
                key_id=options["key_id"],
                trust_domain="private_development",
                output_dir=options["output_dir"],
                allow_production=False,
                overwrite=bool(options["overwrite"]),
            )
        except (ContentPublishError, SignatureVerificationError) as exc:
            raise CommandError(str(exc)) from exc

        self.stdout.write(json.dumps(meta, ensure_ascii=False, indent=2))
