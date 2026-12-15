"""Management command to deterministically publish an immutable schema-v2 Quran content release."""

from __future__ import annotations

import json
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError

from quran_core.exceptions import ContentPublishError, QuranCoreError, SignatureVerificationError
from quran_core.models import ContentRelease, QuranCorpus
from quran_core.safety import assert_disposable_database
from quran_core.services.publisher import (
    compose_standard_content_release,
    publish_content_release,
)
from quran_core.services.signing import (
    load_signing_key_file,
    publication_mode_to_trust_domain,
)


class Command(BaseCommand):
    help = (
        "Publish an immutable schema-v2 offline Quran content release with SHA-256 integrity "
        "manifests and strict public_eligible vs private_development isolation (local only)."
    )

    def add_arguments(self, parser):
        parser.add_argument(
            "--release-id",
            required=True,
            help="Exact ContentRelease.release_id to publish (or create when --compose-release is set).",
        )
        parser.add_argument(
            "--output-dir",
            required=True,
            type=Path,
            help="Isolated local output directory OUTSIDE the Git repository.",
        )
        parser.add_argument(
            "--corpus",
            default="hafs-asim-kufi",
            help="QuranCorpus.code (used with --compose-release). Default: hafs-asim-kufi.",
        )
        parser.add_argument(
            "--compose-release",
            action="store_true",
            help="Compose, pin, validate, approve, and lock the ContentRelease from verified DB state if absent.",
        )
        parser.add_argument(
            "--dk-profile-version",
            default=None,
            help="Explicit RenderProfile version for madani-1421h-dk-v2 when composing a release.",
        )
        parser.add_argument(
            "--publication-mode",
            choices=["public_eligible", "private_development"],
            default="public_eligible",
            help="Publication gate mode. Defaults fail-closed to 'public_eligible'.",
        )
        parser.add_argument(
            "--allow-private-development",
            action="store_true",
            help="Explicit acknowledgement required when --publication-mode=private_development.",
        )
        parser.add_argument(
            "--include-private-preview-mutashabihat",
            action="store_true",
            help="Include authorized unapproved private_preview Mutashabihat (private_development ONLY).",
        )
        parser.add_argument(
            "--require-approved-mutashabihat",
            action="store_true",
            help="Fail closed in public_eligible mode if approved Mutashabihat count is 0.",
        )
        parser.add_argument(
            "--font-dir",
            action="append",
            default=[],
            help="Directory to search for verified font binaries matching AssetFile.sha256 (repeatable).",
        )
        parser.add_argument(
            "--qul-root",
            type=Path,
            default=None,
            help="Private QUL extracted root for header ligatures and verified font binaries.",
        )
        parser.add_argument(
            "--legacy-sqlite",
            type=Path,
            default=None,
            help="Read-only disposable legacy SQLite copy for radio catalog export.",
        )
        parser.add_argument(
            "--radio-catalog-revision",
            default="radio-v1",
            help="Non-authoritative radio catalog revision label (useful for safe update rehearsal).",
        )
        parser.add_argument(
            "--channel",
            default=None,
            help="Release channel pointer name (e.g. private-dev, public-staging).",
        )
        parser.add_argument(
            "--no-sidecars",
            action="store_true",
            help="Skip writing .gz/.br precompressed sidecars alongside canonical artifacts.",
        )
        parser.add_argument(
            "--signing-key",
            action="append",
            required=True,
            help=(
                "Detached Ed25519 signing key spec in '<keyId>:<privatePemPath>' format "
                "(repeatable up to 4 keys for dual-signed key rotation; path must be outside Git)."
            ),
        )
        parser.add_argument(
            "--release-sequence",
            type=int,
            default=1,
            help="Monotonic positive integer releaseSequence for the manifest (default: 1).",
        )
        parser.add_argument(
            "--channel-sequence",
            type=int,
            default=None,
            help="Explicit strictly monotonic channelSequence (defaults to prior+1).",
        )
        parser.add_argument(
            "--published-at",
            default=None,
            help="Optional ISO-8601 UTC audit timestamp recorded in channel metadata.",
        )

    def handle(self, *args, **options):
        assert_disposable_database()

        release_id = options["release_id"]
        pub_mode = options["publication_mode"]
        allow_priv = bool(options["allow_private_development"])

        try:
            release = ContentRelease.objects.filter(release_id=release_id).select_related("corpus").first()
            if release is None:
                if not options["compose_release"]:
                    raise CommandError(
                        f"ContentRelease '{release_id}' does not exist. Pass --compose-release to create & pin it."
                    )
                corpus = QuranCorpus.objects.filter(code=options["corpus"]).first()
                if corpus is None:
                    raise CommandError(f"QuranCorpus '{options['corpus']}' not found.")
                release = compose_standard_content_release(
                    corpus,
                    release_id,
                    dk_profile_version=options["dk_profile_version"],
                    require_public_rights=(pub_mode == "public_eligible"),
                )

            trust_domain = publication_mode_to_trust_domain(pub_mode)
            signing_keys = []
            for raw_spec in options["signing_key"]:
                if ":" not in raw_spec:
                    raise CommandError(
                        f"Invalid --signing-key format '{raw_spec}'. Expected '<keyId>:<privatePemPath>'."
                    )
                kid, pem_path = raw_spec.split(":", 1)
                signing_keys.append(load_signing_key_file(kid.strip(), trust_domain, Path(pem_path.strip())))

            font_dirs = [Path(p) for p in options["font_dir"]]
            report = publish_content_release(
                release,
                options["output_dir"],
                publication_mode=pub_mode,
                allow_private_development=allow_priv,
                signing_keys=signing_keys,
                release_sequence=options["release_sequence"],
                channel_sequence=options["channel_sequence"],
                published_at=options["published_at"],
                font_search_dirs=font_dirs,
                qul_root=options["qul_root"],
                include_private_preview_mutashabihat=bool(options["include_private_preview_mutashabihat"]),
                require_approved_mutashabihat=bool(options["require_approved_mutashabihat"]),
                legacy_sqlite_path=options["legacy_sqlite"],
                radio_catalog_revision=options["radio_catalog_revision"],
                channel_name=options["channel"],
                write_compressed_sidecars=not bool(options["no_sidecars"]),
            )
        except (ContentPublishError, SignatureVerificationError, QuranCoreError) as exc:
            raise CommandError(str(exc)) from exc

        self.stdout.write(json.dumps(report, ensure_ascii=False, indent=2))
