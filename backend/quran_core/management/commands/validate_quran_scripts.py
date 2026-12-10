"""Django management command: validate_quran_scripts."""

from __future__ import annotations

import json
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError

from quran_core.exceptions import QuranCoreError
from quran_core.models import QuranCorpus, ScriptVariant
from quran_core.services.fonts import verify_font_compatibility_matrix
from quran_core.services.registry import DIGITAL_KHATT_V2_AYAH_SPEC, PHASE2_SCRIPT_SPEC_MAP
from quran_core.services.scripts import (
    compare_digital_khatt_ayah_by_ayah,
    validate_script_variant_integrity,
)


class Command(BaseCommand):
    help = (
        "Run exhaustive token-by-token integrity validation across imported Quran ScriptVariants, "
        "optional source file byte-equality comparison, Digital Khatt ayah-by-ayah audit, and fontTools checks."
    )

    def add_arguments(self, parser):
        parser.add_argument(
            "--corpus",
            default="hafs-asim-kufi",
            help="QuranCorpus code (default: hafs-asim-kufi).",
        )
        parser.add_argument(
            "--script",
            default="",
            help="Optional single logical script code to validate (default: all active variants).",
        )
        parser.add_argument(
            "--qul-root",
            default="",
            help="Optional private QUL root to cross-check every stored token string against decoded source JSONs.",
        )
        parser.add_argument(
            "--compare-dk-ayah",
            action="store_true",
            help="Compare digital_khatt_v2 WBW assembly against Digital Khatt V2 ayah-by-ayah evidence.",
        )
        parser.add_argument(
            "--verify-fonts",
            action="store_true",
            help="Run fontTools positive & negative compatibility checks (read-only unless --record-fonts).",
        )
        parser.add_argument(
            "--report-out",
            default="",
            help="Optional path outside the repository to write the JSON report.",
        )

    def handle(self, *args, **options):
        corpus = QuranCorpus.objects.filter(code=options["corpus"]).first()
        if corpus is None:
            raise CommandError(f"QuranCorpus '{options['corpus']}' does not exist.")

        qs = ScriptVariant.objects.filter(corpus=corpus).order_by("code", "-created_at")
        if options["script"]:
            qs = qs.filter(code=options["script"])
        variants = list(qs)
        if not variants:
            raise CommandError(f"No ScriptVariant rows found for corpus '{corpus.code}'.")

        qul_root = Path(options["qul_root"]).expanduser().resolve() if options["qul_root"] else None

        script_reports: list[dict] = []
        all_ok = True
        for sv in variants:
            source_path = None
            if qul_root is not None and sv.code in PHASE2_SCRIPT_SPEC_MAP:
                spec = PHASE2_SCRIPT_SPEC_MAP[sv.code].resource_spec
                candidate = qul_root / "extracted" / spec.extracted_relpath
                if candidate.is_file():
                    source_path = candidate
            rep = validate_script_variant_integrity(
                sv,
                source_json_path=source_path,
                strict_expected_counts=True,
            )
            script_reports.append(rep)
            if rep["status"] != "PASS":
                all_ok = False

        report: dict = {
            "status": "PASS" if all_ok else "FAIL",
            "corpus_code": corpus.code,
            "scripts_validated": len(script_reports),
            "script_reports": script_reports,
        }

        if options["compare_dk_ayah"]:
            if qul_root is None:
                raise CommandError("--compare-dk-ayah requires --qul-root.")
            dk_sv = ScriptVariant.objects.filter(
                corpus=corpus, code="digital_khatt_v2", is_active=True
            ).first()
            if dk_sv is None:
                raise CommandError("Active digital_khatt_v2 ScriptVariant not found.")
            dk_aba_path = qul_root / "extracted" / DIGITAL_KHATT_V2_AYAH_SPEC.extracted_relpath
            comp = compare_digital_khatt_ayah_by_ayah(dk_sv, dk_aba_path)
            report["digital_khatt_ayah_comparison"] = comp
            if comp["status"] != "PASS":
                all_ok = False

        if options["verify_fonts"]:
            if qul_root is None:
                raise CommandError("--verify-fonts requires --qul-root.")
            try:
                matrix = verify_font_compatibility_matrix(corpus, qul_root, record=False)
            except QuranCoreError as exc:
                raise CommandError(str(exc)) from exc
            report["font_compatibility_matrix"] = matrix
            if matrix["status"] != "PASS":
                all_ok = False

        report["status"] = "PASS" if all_ok else "FAIL"
        encoded = json.dumps(report, ensure_ascii=False, indent=2)
        if options["report_out"]:
            out_path = Path(options["report_out"]).expanduser().resolve()
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_text(encoded + "\n", encoding="utf-8")

        self.stdout.write(encoded)
        if not all_ok:
            raise CommandError("Quran script validation FAILED.")
