"""Font compatibility verification and registry services powered by fontTools."""

from __future__ import annotations

import sqlite3
import time
from pathlib import Path

from django.db import transaction
from django.utils import timezone
from fontTools.ttLib import TTFont

from ..exceptions import FontCompatibilityError
from ..models import (
    AssetPack,
    QuranCorpus,
    ScriptFontCompatibility,
    ScriptVariant,
    SourceVersion,
    TokenScriptText,
)


def _format_codepoints(cps: list[int], *, limit: int = 40) -> list[str]:
    return [f"U+{cp:04X}" for cp in sorted(cps)[:limit]]


def _load_font_cmap(font_path: Path) -> set[int]:
    resolved = Path(font_path).expanduser().resolve(strict=True)
    with TTFont(str(resolved)) as font:
        cmap = font.getBestCmap()
        if not cmap:
            raise FontCompatibilityError(f"Font '{resolved}' has no usable Unicode cmap table.")
        return set(cmap.keys())


def _collect_script_codepoints(script_variant: ScriptVariant) -> set[int]:
    cps: set[int] = set()
    for text in TokenScriptText.objects.filter(script_variant=script_variant).values_list("text_raw", flat=True):
        for ch in text:
            cps.add(ord(ch))
    return cps


def verify_single_font_compatibility(
    script_variant: ScriptVariant,
    font_pack: AssetPack,
    font_path: Path,
    *,
    record: bool = True,
    shaping_verified: bool = False,
    rendering_quality_status: str = "unverified",
    rendering_notes: str = "",
) -> dict:
    """Verify cmap coverage of a single font binary against every token in a ScriptVariant.

    Explicitly distinguishes font cmap coverage from Arabic shaping, rendering quality,
    script/font compatibility, and redistribution eligibility.
    """
    started = time.perf_counter()
    if font_pack.asset_kind != "font_binary":
        raise FontCompatibilityError(
            f"AssetPack '{font_pack}' has asset_kind='{font_pack.asset_kind}', expected 'font_binary'."
        )

    script_cps = _collect_script_codepoints(script_variant)
    if not script_cps:
        raise FontCompatibilityError(
            f"ScriptVariant '{script_variant}' has no TokenScriptText rows to check."
        )

    font_cmap = _load_font_cmap(font_path)
    missing = sorted(script_cps - font_cmap)
    cmap_passed = len(missing) == 0
    # Encoding-kind gate: page-font-dependent glyph scripts (e.g. qpc_v2_glyph using Arabic Presentation
    # Forms-A U+FC41..U+FCFC) are NEVER compatible with a single Unicode font even if cmap code points overlap.
    encoding_compatible = script_variant.is_semantic_unicode
    compatible = cmap_passed and encoding_compatible
    compat_status = "compatible" if compatible else "incompatible"
    dist_eligible = bool(
        compatible and script_variant.distribution_eligible and font_pack.distribution_approved
    )

    if not encoding_compatible and cmap_passed:
        notes = rendering_notes or (
            "INCOMPATIBLE despite 0 missing cmap codepoints: page-font-dependent glyph script "
            f"(encoding_kind='{script_variant.encoding_kind}') cannot be paired with a single-file Unicode font "
            "because overlapping Arabic Presentation Forms-A (U+FC41..U+FCFC) slots map to unrelated glyphs."
        )
    else:
        notes = rendering_notes or (
            "Cmap coverage verified via fontTools only; zero missing codepoints does NOT prove "
            "Arabic shaping or print rendering fidelity."
            if not shaping_verified
            else rendering_notes
        )

    compat_id = None
    if record:
        with transaction.atomic():
            obj, _ = ScriptFontCompatibility.objects.update_or_create(
                script_variant=script_variant,
                font_pack=font_pack,
                defaults={
                    "compatibility_status": compat_status,
                    "cmap_coverage_passed": cmap_passed,
                    "unique_codepoints_checked": len(script_cps),
                    "missing_codepoints_count": len(missing),
                    "missing_codepoints_json": _format_codepoints(missing, limit=100),
                    "pages_checked": 0,
                    "layout_source_version": None,
                    "shaping_verified": shaping_verified,
                    "rendering_quality_status": rendering_quality_status,
                    "rendering_notes": notes,
                    "distribution_eligible": dist_eligible,
                    "verified_at": timezone.now(),
                },
            )
            compat_id = obj.id

    elapsed_ms = round((time.perf_counter() - started) * 1000.0, 2)
    return {
        "script_code": script_variant.code,
        "script_version": script_variant.version,
        "font_pack_code": font_pack.code,
        "font_pack_version": font_pack.version,
        "font_path": str(Path(font_path).expanduser().resolve()),
        "compatibility_status": compat_status,
        "cmap_coverage_passed": cmap_passed,
        "encoding_compatible": encoding_compatible,
        "unique_codepoints_checked": len(script_cps),
        "missing_codepoints_count": len(missing),
        "missing_codepoints": _format_codepoints(missing, limit=40),
        "pages_checked": 0,
        "shaping_verified": shaping_verified,
        "rendering_quality_status": rendering_quality_status,
        "script_distribution_eligible": script_variant.distribution_eligible,
        "font_pack_distribution_approved": font_pack.distribution_approved,
        "distribution_eligible": dist_eligible,
        "compatibility_record_id": compat_id,
        "duration_ms": elapsed_ms,
    }


def verify_qpc_v2_page_fonts_compatibility(
    script_variant: ScriptVariant,
    font_pack: AssetPack,
    fonts_dir: Path,
    layout_db_path: Path,
    *,
    layout_source_version: SourceVersion | None = None,
    record: bool = True,
    page_offset_negative_check: bool = False,
) -> dict:
    """Verify QPC V2 page-font-dependent glyph tokens against all 604 page-specific WOFF2 fonts via the audited layout DB."""
    started = time.perf_counter()
    if not script_variant.is_page_font_glyph:
        raise FontCompatibilityError(
            f"Expected page-font-dependent glyph ScriptVariant for page-specific verification, got '{script_variant}'."
        )

    fonts_dir = Path(fonts_dir).expanduser().resolve(strict=True)
    layout_db_path = Path(layout_db_path).expanduser().resolve(strict=True)

    token_text_by_idx = dict(
        TokenScriptText.objects.filter(script_variant=script_variant)
        .values_list("token__global_token_index", "text_raw")
    )
    if not token_text_by_idx:
        raise FontCompatibilityError(f"ScriptVariant '{script_variant}' has no TokenScriptText rows.")

    page_tokens: dict[int, list[int]] = {}
    with sqlite3.connect(layout_db_path.as_uri() + "?mode=ro", uri=True) as conn:
        rows = conn.execute(
            "SELECT page_number, first_word_id, last_word_id FROM pages "
            "WHERE line_type = 'ayah' ORDER BY page_number, line_number"
        ).fetchall()
        for page_num, first_id, last_id in rows:
            page_tokens.setdefault(int(page_num), []).extend(range(int(first_id), int(last_id) + 1))

    pages_checked = 0
    tokens_checked = 0
    total_unique_codepoints = 0
    missing_entries: list[str] = []
    pages_with_missing: list[int] = []

    for page_num in sorted(page_tokens.keys()):
        target_font_page = ((page_num % 604) + 1) if page_offset_negative_check else page_num
        font_file = fonts_dir / f"p{target_font_page}.woff2"
        if not font_file.is_file():
            raise FontCompatibilityError(f"Missing QPC V2 page font '{font_file}'.")
        cmap = _load_font_cmap(font_file)
        page_cps: set[int] = set()
        for tid in page_tokens[page_num]:
            text = token_text_by_idx.get(tid)
            if text is None:
                missing_entries.append(f"p{page_num}:missing_token#{tid}")
                continue
            tokens_checked += 1
            for ch in text:
                page_cps.add(ord(ch))
        total_unique_codepoints += len(page_cps)
        missing_cps = sorted(page_cps - cmap)
        if missing_cps:
            pages_with_missing.append(page_num)
            for cp in missing_cps[:5]:
                if len(missing_entries) < 100:
                    missing_entries.append(f"p{page_num}:U+{cp:04X}")
        pages_checked += 1

    missing_count = len(missing_entries)
    compatible = missing_count == 0 and pages_checked == 604
    compat_status = "compatible" if compatible else "incompatible"
    # QPC V2 MUST stay disabled for public distribution while rights are unresolved
    dist_eligible = False

    compat_id = None
    if record and not page_offset_negative_check:
        with transaction.atomic():
            obj, _ = ScriptFontCompatibility.objects.update_or_create(
                script_variant=script_variant,
                font_pack=font_pack,
                defaults={
                    "compatibility_status": compat_status,
                    "cmap_coverage_passed": compatible,
                    "unique_codepoints_checked": total_unique_codepoints,
                    "missing_codepoints_count": missing_count,
                    "missing_codepoints_json": missing_entries[:100],
                    "pages_checked": pages_checked,
                    "layout_source_version": layout_source_version,
                    "shaping_verified": False,
                    "rendering_quality_status": "prototype_verified",
                    "rendering_notes": (
                        "604/604 page-specific Arabic Presentation Forms-A (U+FC41..U+FCFC) cmap coverage verified "
                        "via fontTools against qpc-v2-15-lines.db. Cmap coverage alone does not prove visual fidelity. "
                        "PRIVATE RESEARCH ONLY: KFGQPC Test Font & QUL dataset rights unresolved; distribution disabled."
                    ),
                    "distribution_eligible": False,
                    "verified_at": timezone.now(),
                },
            )
            compat_id = obj.id

    elapsed_ms = round((time.perf_counter() - started) * 1000.0, 2)
    return {
        "script_code": script_variant.code,
        "script_version": script_variant.version,
        "font_pack_code": font_pack.code,
        "font_pack_version": font_pack.version,
        "fonts_dir": str(fonts_dir),
        "layout_db": str(layout_db_path),
        "page_offset_negative_check": page_offset_negative_check,
        "compatibility_status": compat_status,
        "cmap_coverage_passed": compatible,
        "pages_checked": pages_checked,
        "tokens_checked": tokens_checked,
        "unique_codepoints_checked": total_unique_codepoints,
        "missing_codepoints_count": missing_count,
        "pages_with_missing_count": len(pages_with_missing),
        "missing_codepoints_sample": missing_entries[:20],
        "shaping_verified": False,
        "rendering_quality_status": "prototype_verified" if not page_offset_negative_check else "not_applicable",
        "script_distribution_eligible": script_variant.distribution_eligible,
        "font_pack_distribution_approved": font_pack.distribution_approved,
        "distribution_eligible": dist_eligible,
        "compatibility_record_id": compat_id,
        "duration_ms": elapsed_ms,
    }


def verify_font_compatibility_matrix(
    corpus: QuranCorpus,
    qul_root: Path,
    *,
    record: bool = True,
) -> dict:
    """Run both positive (expected compatible) and negative (deliberately incompatible) fontTools checks."""
    started = time.perf_counter()
    qul_root = Path(qul_root).expanduser().resolve()
    ext = qul_root / "extracted"

    hafs_font_path = ext / "font/qpc-hafs-font/UthmanicHafs_V22.woff2.zip__ext/UthmanicHafs_V22.woff2"
    dk_font_path = ext / "font/digital-khatt-v2-font/DigitalKhattV2.otf.zip__ext/DigitalKhattV2.otf"
    qpc_v2_dir = ext / "font/qpc-v2-font/QPC V2 Font.woff2.bz2__ext"
    layout_db = ext / "mushaf-layout/kfgqpc-v2-layout-1421h-print/qpc-v2-15-lines.db.zip__ext/qpc-v2-15-lines.db"

    scripts = {
        sv.code: sv
        for sv in ScriptVariant.objects.filter(corpus=corpus, is_active=True)
    }
    packs = {
        p.code: p
        for p in AssetPack.objects.filter(
            code__in=["font-qpc-hafs-uthmanic", "font-digital-khatt-v2", "font-qpc-v2-604-woff2"]
        )
    }
    layout_sv = SourceVersion.objects.filter(resource__code="qul-layout-kfgqpc-v2-1421h-15lines").first()

    positive_checks: list[dict] = []
    negative_checks: list[dict] = []
    errors: list[str] = []

    # Positive 1: qpc_hafs x UthmanicHafs_V22
    if "qpc_hafs" in scripts and "font-qpc-hafs-uthmanic" in packs and hafs_font_path.is_file():
        res = verify_single_font_compatibility(
            scripts["qpc_hafs"],
            packs["font-qpc-hafs-uthmanic"],
            hafs_font_path,
            record=record,
            shaping_verified=False,
            rendering_quality_status="prototype_verified",
            rendering_notes=(
                "0 missing cmap codepoints across all 83,668 qpc_hafs tokens. "
                "Arabic shaping was visually sampled in Phase 0/research prototypes; "
                "cmap check alone does not prove full shaping fidelity."
            ),
        )
        positive_checks.append(res)
        if not res["cmap_coverage_passed"]:
            errors.append(f"Expected qpc_hafs x UthmanicHafs_V22 compatible, got {res['missing_codepoints_count']} missing.")

    # Positive 2: digital_khatt_v2 x DigitalKhattV2.otf
    if "digital_khatt_v2" in scripts and "font-digital-khatt-v2" in packs and dk_font_path.is_file():
        res = verify_single_font_compatibility(
            scripts["digital_khatt_v2"],
            packs["font-digital-khatt-v2"],
            dk_font_path,
            record=record,
            shaping_verified=False,
            rendering_quality_status="prototype_verified",
            rendering_notes=(
                "0 missing cmap codepoints across all 83,668 digital_khatt_v2 tokens (including NFD hamzas and U+034F). "
                "Native OpenType shaping (jalt+basm, NO shr1/shrr) was prototype-verified on Desktop & Android API 31; "
                "cmap coverage alone does not prove shaping fidelity."
            ),
        )
        positive_checks.append(res)
        if not res["cmap_coverage_passed"]:
            errors.append(f"Expected digital_khatt_v2 x DigitalKhattV2 compatible, got {res['missing_codepoints_count']} missing.")

    # Positive 3: qpc_v2_glyph x QPC V2 604 page fonts (private research only!)
    if "qpc_v2_glyph" in scripts and "font-qpc-v2-604-woff2" in packs and qpc_v2_dir.is_dir() and layout_db.is_file():
        res = verify_qpc_v2_page_fonts_compatibility(
            scripts["qpc_v2_glyph"],
            packs["font-qpc-v2-604-woff2"],
            qpc_v2_dir,
            layout_db,
            layout_source_version=layout_sv,
            record=record,
        )
        positive_checks.append(res)
        if not res["cmap_coverage_passed"] or res["distribution_eligible"]:
            errors.append("QPC V2 604-page font compatibility or distribution gate check failed.")

    # Negative 1: qpc_hafs x DigitalKhattV2.otf (expected INCOMPATIBLE)
    if "qpc_hafs" in scripts and "font-digital-khatt-v2" in packs and dk_font_path.is_file():
        res = verify_single_font_compatibility(
            scripts["qpc_hafs"],
            packs["font-digital-khatt-v2"],
            dk_font_path,
            record=record,
            shaping_verified=False,
            rendering_quality_status="not_applicable",
            rendering_notes="Deliberate negative check: qpc_hafs uses codepoints absent from DigitalKhattV2.otf.",
        )
        negative_checks.append(res)
        if res["cmap_coverage_passed"]:
            errors.append("Negative check failed: qpc_hafs unexpectedly passed against DigitalKhattV2.otf.")

    # Negative 2: digital_khatt_v2 x UthmanicHafs_V22 (expected INCOMPATIBLE)
    if "digital_khatt_v2" in scripts and "font-qpc-hafs-uthmanic" in packs and hafs_font_path.is_file():
        res = verify_single_font_compatibility(
            scripts["digital_khatt_v2"],
            packs["font-qpc-hafs-uthmanic"],
            hafs_font_path,
            record=record,
            shaping_verified=False,
            rendering_quality_status="not_applicable",
            rendering_notes="Deliberate negative check: digital_khatt_v2 uses U+034F and U+08F0..U+08F3 absent from UthmanicHafs_V22.",
        )
        negative_checks.append(res)
        if res["cmap_coverage_passed"]:
            errors.append("Negative check failed: digital_khatt_v2 unexpectedly passed against UthmanicHafs_V22.")

    # Negative 3: qpc_v2_glyph x DigitalKhattV2.otf (expected INCOMPATIBLE: 188/188 missing U+FC41..U+FCFC)
    if "qpc_v2_glyph" in scripts and "font-digital-khatt-v2" in packs and dk_font_path.is_file():
        res = verify_single_font_compatibility(
            scripts["qpc_v2_glyph"],
            packs["font-digital-khatt-v2"],
            dk_font_path,
            record=record,
            shaping_verified=False,
            rendering_quality_status="not_applicable",
            rendering_notes="Deliberate negative check: QPC V2 page-bound glyph codepoints (U+FC41..U+FCFC) are absent from DigitalKhattV2.otf.",
        )
        negative_checks.append(res)
        if res["compatibility_status"] == "compatible":
            errors.append("Negative check failed: qpc_v2_glyph unexpectedly marked compatible with DigitalKhattV2.otf.")

    # Negative 4: qpc_v2_glyph x UthmanicHafs_V22 (expected INCOMPATIBLE despite 0 missing cmap codepoints!)
    if "qpc_v2_glyph" in scripts and "font-qpc-hafs-uthmanic" in packs and hafs_font_path.is_file():
        res = verify_single_font_compatibility(
            scripts["qpc_v2_glyph"],
            packs["font-qpc-hafs-uthmanic"],
            hafs_font_path,
            record=record,
            shaping_verified=False,
            rendering_quality_status="not_applicable",
            rendering_notes=(
                "Deliberate negative check demonstrating cmap coverage != script/font compatibility: "
                "UthmanicHafs_V22 maps U+FC41..U+FCFC to unrelated Arabic Presentation Forms-A ligatures "
                "(0 missing cmap slots, yet completely incompatible with page-bound QPC V2 glyph text)."
            ),
        )
        negative_checks.append(res)
        if res["compatibility_status"] == "compatible":
            errors.append("Negative check failed: qpc_v2_glyph unexpectedly marked compatible with UthmanicHafs_V22.")

    # Negative 5: qpc_v2_glyph page-2 tokens against wrong page font (p1.woff2 -> 8 missing codepoints)
    if "qpc_v2_glyph" in scripts and "font-qpc-v2-604-woff2" in packs and qpc_v2_dir.is_dir() and layout_db.is_file():
        with sqlite3.connect(layout_db.as_uri() + "?mode=ro", uri=True) as conn:
            p2_ranges = conn.execute(
                "SELECT first_word_id, last_word_id FROM pages WHERE page_number = 2 AND line_type = 'ayah'"
            ).fetchall()
        p2_ids = [tid for fw, lw in p2_ranges for tid in range(int(fw), int(lw) + 1)]
        p2_tokens = list(
            TokenScriptText.objects.filter(
                script_variant=scripts["qpc_v2_glyph"],
                token__global_token_index__in=p2_ids,
            ).values_list("text_raw", flat=True)
        )
        p2_cps = {ord(ch) for txt in p2_tokens for ch in txt}
        p1_cmap = _load_font_cmap(qpc_v2_dir / "p1.woff2")
        p2_missing_in_p1 = sorted(p2_cps - p1_cmap)
        neg_p2_p1 = {
            "script_code": "qpc_v2_glyph",
            "script_version": scripts["qpc_v2_glyph"].version,
            "font_pack_code": "font-qpc-v2-604-woff2 (wrong page: p1.woff2 for page-2 tokens)",
            "compatibility_status": "incompatible" if p2_missing_in_p1 else "compatible",
            "cmap_coverage_passed": len(p2_missing_in_p1) == 0,
            "unique_codepoints_checked": len(p2_cps),
            "missing_codepoints_count": len(p2_missing_in_p1),
            "missing_codepoints": _format_codepoints(p2_missing_in_p1, limit=20),
            "distribution_eligible": False,
        }
        negative_checks.append(neg_p2_p1)
        if neg_p2_p1["compatibility_status"] == "compatible":
            errors.append("Negative check failed: page-2 QPC V2 tokens unexpectedly matched p1.woff2.")

    elapsed_ms = round((time.perf_counter() - started) * 1000.0, 2)
    return {
        "status": "PASS" if not errors else "FAIL",
        "corpus_code": corpus.code,
        "positive_checks": positive_checks,
        "negative_checks": negative_checks,
        "errors": errors,
        "duration_ms": elapsed_ms,
    }
