"""Generate the complete auditable Mutashabihat discrepancy reconciliation ledger and review queue."""

from __future__ import annotations

import json
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError

from quran_core.models import MutashabihatOccurrence, MutashabihatPhrase, QuranCorpus
from quran_core.services.mutashabihat_validation import (
    build_discrepancy_reconciliation_ledger,
    resolve_mutashabihat_source_version,
)


class Command(BaseCommand):
    help = (
        "Audit all Mutashabihat discrepancy categories, review queue counts, and publication eligibility "
        "directly from the database."
    )

    def add_arguments(self, parser):
        parser.add_argument("--corpus", default="hafs-asim-kufi")
        parser.add_argument("--version-label", default=None)
        parser.add_argument("--script", default="qpc_hafs")
        parser.add_argument("--output", type=Path, default=None, help="Optional path to write full JSON ledger.")
        parser.add_argument("--json", action="store_true", dest="as_json")

    def handle(self, *args, **options):
        corpus = QuranCorpus.objects.filter(code=options["corpus"]).first()
        if corpus is None:
            raise CommandError(f"QuranCorpus '{options['corpus']}' not found.")

        sv = resolve_mutashabihat_source_version(corpus, version_label=options["version_label"])
        ledger = build_discrepancy_reconciliation_ledger(
            corpus,
            source_version=sv,
            script_code=options["script"],
        )

        # Attach live review queue & publication eligibility summary
        p_qs = MutashabihatPhrase.objects.filter(corpus=corpus, source_version=sv)
        o_qs = MutashabihatOccurrence.objects.filter(corpus=corpus, source_version=sv)
        ledger["review_queue"] = {
            "phrases_by_status": {
                st: p_qs.filter(review_status=st).count()
                for st, _ in MutashabihatPhrase.REVIEW_STATES
            },
            "occurrences_by_status": {
                st: o_qs.filter(review_status=st).count()
                for st, _ in MutashabihatOccurrence.REVIEW_STATES
            },
            "phrases_public_eligible": p_qs.filter(
                review_status="approved",
                source_range_valid=True,
                approved_occurrence_count__gte=2,
            ).count(),
            "occurrences_public_eligible": o_qs.filter(
                review_status="approved",
                range_valid=True,
                is_exact_duplicate=False,
                phrase__review_status="approved",
                phrase__source_range_valid=True,
                phrase__approved_occurrence_count__gte=2,
            ).count(),
            "release_ready_for_public_publication": False,
        }

        if options["output"] is not None:
            out_path = Path(options["output"]).expanduser().resolve()
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_text(json.dumps(ledger, ensure_ascii=False, indent=2), encoding="utf-8")

        if options["as_json"]:
            self.stdout.write(json.dumps(ledger, ensure_ascii=False, indent=2))
            return

        s = ledger["summary"]
        self.stdout.write(
            self.style.SUCCESS(
                f"Audit {ledger['source_version']}: phrases={s['total_phrases']}, raw_occs={s['total_raw_occurrences']}, "
                f"valid_distinct={s['valid_distinct_occurrences']}, oob={s['oob_ranges_total']} "
                f"({s['oob_sources']} src + {s['oob_occurrences']} occ; {s['oob_hits_end_marker']} end-marker), "
                f"disagreements={s['source_range_disagreements_total']}, omitted_src={s['omitted_sources_total']}, "
                f"count_gaps={s['declared_vs_exported_count_gaps_phrases']} (delta={s['declared_vs_exported_total_occ_gap']}), "
                f"dups={s['exact_duplicates_total']}, multi_same_ayah={s['distinct_multi_occ_same_ayah_total']}, "
                f"low_overlap={s['low_overlap_total']} ({s['low_overlap_morphological']} morph + {s['low_overlap_ambiguous_zero']} ambig), "
                f"overlaps={s['overlapping_phrase_ayahs_total']} ayahs / {s['overlapping_word_positions_dedup_distinct_phrases']} words (max depth {s['max_phrase_overlap_depth']})"
            )
        )
