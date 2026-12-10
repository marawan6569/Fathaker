"""Deterministic 1421H Mushaf layout ingestion, exhaustive validation, navigation queries, and RenderProfiles.

Design guarantees:
- Exclusive 1421H Madani 15-line edition (`madani-1421h-15lines`); zero legacy 1405H page mappings.
- Verifies that QUL's Digital Khatt 15-line DB and QPC V2 15-line DB are 100% row-identical and stores
  the shared layout only once, linking the secondary source via `equivalent_source_versions`.
- Explicitly normalizes upstream SQLite empty-string values (`""`) in integer-affinity columns while
  preserving raw source rows verbatim on `MushafLine.raw_source_json` and in `RawSourceRecord`.
- Orders all query results deterministically by canonical identifiers (`page_number`, `line_number`,
  `global_token_index`, `number_in_corpus`) rather than internal database PKs.
- Preserves the verified Rub 106 boundary at `15:49`.
"""

from __future__ import annotations

import sqlite3
import time
from collections import Counter, defaultdict
from pathlib import Path

from django.core.exceptions import ValidationError
from django.db import transaction

from ..exceptions import (
    MushafLayoutImportError,
    MushafLayoutIntegrityError,
    RenderProfileError,
)
from ..models import (
    AssetPack,
    Ayah,
    MushafEdition,
    MushafLayoutVersion,
    MushafLine,
    MushafPage,
    QuranCorpus,
    QuranDivision,
    QuranToken,
    RawSourceRecord,
    RenderProfile,
    ScriptFontCompatibility,
    ScriptVariant,
    SourceImportBatch,
    SourceResource,
    SourceVersion,
    Surah,
    TokenScriptText,
    canonical_json_sha256,
)
from .registry import register_extended_rights_and_assets, sha256_file

MADANI_1421H_EDITION_CODE = "madani-1421h-15lines"
MADANI_1421H_NAME_ARABIC = "مصحف المدينة النبوية (طبعة ١٤٢١هـ — ١٥ سطراً)"
MADANI_1421H_NAME_ENGLISH = "Madani Mushaf (1421H Print, 15-Line)"
MADANI_1421H_DESCRIPTION = (
    "Exclusive 1421H King Fahd Glorious Quran Printing Complex (KFGQPC) Madani 15-line Mushaf "
    "layout for Hafs 'an 'Asim with Kufic verse numbering (604 pages, 9,046 stored lines: "
    "8 lines on each of the two ornamental opening pages 1-2, and 15 lines on pages 3-604). "
    "Stored once and shared across compatible fixed-page renderers (Digital Khatt V2 and QPC V2)."
)

DK_LAYOUT_RESOURCE_CODE = "qul-layout-madani-1421h-15lines"
QPC_LAYOUT_RESOURCE_CODE = "qul-layout-kfgqpc-v2-1421h-15lines"

DK_LAYOUT_RELPATH = (
    "mushaf-layout/digital-khatt-kfgqpc-v2-1421h-print-layout/"
    "digital-khatt-15-lines.db.zip__ext/digital-khatt-15-lines.db"
)
QPC_LAYOUT_RELPATH = (
    "mushaf-layout/kfgqpc-v2-layout-1421h-print/"
    "qpc-v2-15-lines.db.zip__ext/qpc-v2-15-lines.db"
)

EXPECTED_1421H_PAGES = 604
EXPECTED_1421H_NOMINAL_LINES = 604 * 15  # 9,060
EXPECTED_1421H_STORED_LINES = 9046  # 9,060 - 14 (Pages 1 and 2 have 8 lines each instead of 15)
EXPECTED_1421H_AYAH_LINES = 8820
EXPECTED_1421H_SURAH_HEADINGS = 114
EXPECTED_1421H_BASMALLAH_LINES = 112
EXPECTED_1421H_CENTERED_AYAH_LINES = 30
EXPECTED_1421H_TOKENS = 83668


def _parse_optional_int(value, *, field_name: str, row_ctx: str) -> tuple[int | None, bool]:
    """Explicitly normalize upstream SQLite empty-string values in integer-like columns.

    Returns `(normalized_int_or_none, was_empty_string)`.
    """
    if value is None:
        return None, False
    if value == "":
        return None, True
    if isinstance(value, bool):
        raise MushafLayoutImportError(f"Unexpected boolean in {field_name} at {row_ctx}: {value!r}")
    if isinstance(value, int):
        return value, False
    if isinstance(value, str):
        stripped = value.strip()
        if stripped == "":
            return None, True
        if stripped.isdigit():
            return int(stripped), False
    raise MushafLayoutImportError(f"Invalid integer value in {field_name} at {row_ctx}: {value!r}")


def _read_layout_sqlite(db_path: Path) -> dict:
    """Read info and ordered pages rows from a QUL 15-line layout SQLite database."""
    resolved = Path(db_path).expanduser().resolve(strict=True)
    db_sha = sha256_file(resolved)
    with sqlite3.connect(resolved.as_uri() + "?mode=ro", uri=True) as conn:
        info_rows = conn.execute(
            "SELECT name, number_of_pages, lines_per_page, font_name FROM info"
        ).fetchall()
        page_rows = conn.execute(
            "SELECT page_number, line_number, line_type, is_centered, "
            "first_word_id, last_word_id, surah_number "
            "FROM pages ORDER BY page_number, line_number"
        ).fetchall()

    info = {}
    if info_rows:
        r0 = info_rows[0]
        info = {
            "name": r0[0],
            "number_of_pages": r0[1],
            "lines_per_page": r0[2],
            "font_name": r0[3],
        }
    return {
        "path": str(resolved),
        "sha256": db_sha,
        "byte_size": resolved.stat().st_size,
        "info": info,
        "rows": page_rows,
    }


def verify_layout_sources_row_identical(
    primary_db_path: Path,
    secondary_db_path: Path,
) -> dict:
    """Verify row-for-row identity between Digital Khatt and QPC V2 1421H layout SQLite DBs."""
    primary = _read_layout_sqlite(primary_db_path)
    secondary = _read_layout_sqlite(secondary_db_path)

    rows_equal = primary["rows"] == secondary["rows"]
    diff_samples = []
    if not rows_equal:
        max_len = max(len(primary["rows"]), len(secondary["rows"]))
        for idx in range(max_len):
            a = primary["rows"][idx] if idx < len(primary["rows"]) else None
            b = secondary["rows"][idx] if idx < len(secondary["rows"]) else None
            if a != b:
                diff_samples.append({"index": idx, "primary": a, "secondary": b})
                if len(diff_samples) >= 10:
                    break

    return {
        "row_identical": rows_equal,
        "primary_row_count": len(primary["rows"]),
        "secondary_row_count": len(secondary["rows"]),
        "primary_sha256": primary["sha256"],
        "secondary_sha256": secondary["sha256"],
        "primary_info": primary["info"],
        "secondary_info": secondary["info"],
        "diff_count_sampled": len(diff_samples),
        "diff_samples": diff_samples,
    }


def ensure_madani_1421h_edition(corpus: QuranCorpus) -> MushafEdition:
    """Create or retrieve the exclusive 1421H Madani 15-line MushafEdition for a corpus."""
    edition, _ = MushafEdition.objects.get_or_create(
        code=MADANI_1421H_EDITION_CODE,
        defaults={
            "corpus": corpus,
            "name_arabic": MADANI_1421H_NAME_ARABIC,
            "name_english": MADANI_1421H_NAME_ENGLISH,
            "description": MADANI_1421H_DESCRIPTION,
            "expected_page_count": EXPECTED_1421H_PAGES,
            "nominal_lines_per_page": 15,
            "printing_metadata_json": {
                "hijri_edition": "1421H",
                "printer": "King Fahd Glorious Quran Printing Complex (KFGQPC)",
                "style": "Madani 15-line",
                "riwayah": corpus.riwayah,
                "counting_tradition": corpus.counting_tradition,
                "opening_pages_line_count": {"1": 8, "2": 8},
                "nominal_lines_formula": "604 * 15 = 9,060",
                "actual_stored_lines_formula": "2 * 8 + 602 * 15 = 9,046 (14 fewer lines on ornamental opening pages 1-2)",
                "legacy_1405h_compatibility_tables": False,
            },
            "source_attribution": (
                "Digital Khatt(KFGQPC V2 1421H print) layout & KFGQPC V2 layout (1421H print), "
                "via Quranic Universal Library (QUL): "
                "https://qul.tarteel.ai/resources/mushaf-layout/digital-khatt-kfgqpc-v2-1421h-print-layout?tab=licence"
            ),
            "is_default": True,
        },
    )
    if edition.corpus_id != corpus.id:
        raise MushafLayoutImportError(
            f"MushafEdition '{edition.code}' belongs to corpus '{edition.corpus.code}', not '{corpus.code}'."
        )
    return edition


def _compute_layout_content_sha256(pages_payload: list[dict], lines_payload: list[dict]) -> str:
    return canonical_json_sha256({
        "pages": pages_payload,
        "lines": lines_payload,
    })


@transaction.atomic
def import_mushaf_layout(
    corpus: QuranCorpus,
    qul_root: Path | None = None,
    *,
    primary_db_path: Path | None = None,
    secondary_db_path: Path | None = None,
    version_label: str | None = None,
    edition: MushafEdition | None = None,
    source_version: SourceVersion | None = None,
    secondary_source_version: SourceVersion | None = None,
    activate: bool = True,
    strict_1421h: bool = True,
    actor: str = "import_mushaf_layout",
) -> dict:
    """Deterministically, idempotently, and transactionally import the shared 1421H Mushaf layout."""
    started = time.perf_counter()

    if qul_root is not None:
        qul_root_resolved = Path(qul_root).expanduser().resolve()
        register_extended_rights_and_assets(qul_root_resolved)
        if primary_db_path is None:
            primary_db_path = qul_root_resolved / "extracted" / DK_LAYOUT_RELPATH
        if secondary_db_path is None:
            candidate_sec = qul_root_resolved / "extracted" / QPC_LAYOUT_RELPATH
            if candidate_sec.is_file():
                secondary_db_path = candidate_sec

    if primary_db_path is None:
        raise MushafLayoutImportError("Either qul_root or primary_db_path must be supplied.")
    primary_db_path = Path(primary_db_path).expanduser().resolve(strict=True)

    primary_data = _read_layout_sqlite(primary_db_path)
    dedup_proof = None
    if secondary_db_path is not None:
        secondary_db_path = Path(secondary_db_path).expanduser().resolve(strict=True)
        dedup_proof = verify_layout_sources_row_identical(primary_db_path, secondary_db_path)
        if not dedup_proof["row_identical"]:
            raise MushafLayoutImportError(
                "Primary and secondary 1421H layout SQLite databases are NOT row-identical; "
                f"refusing deduplicated shared layout import (sample diffs: {dedup_proof['diff_samples'][:2]})."
            )

    if edition is None:
        edition = ensure_madani_1421h_edition(corpus)
    elif edition.corpus_id != corpus.id:
        raise MushafLayoutImportError("Supplied MushafEdition does not match corpus.")

    if source_version is None:
        source_version = (
            SourceVersion.objects.filter(resource__code=DK_LAYOUT_RESOURCE_CODE).order_by("-id").first()
        )
        if source_version is None:
            res, _ = SourceResource.objects.get_or_create(
                code=DK_LAYOUT_RESOURCE_CODE,
                defaults={
                    "provider": "QUL (Tarteel AI)",
                    "display_name": "Digital Khatt / KFGQPC V2 1421H 15-Line Mushaf Layout",
                    "resource_kind": "mushaf_layout",
                },
            )
            source_version, _ = SourceVersion.objects.get_or_create(
                resource=res,
                archive_sha256=primary_data["sha256"],
                defaults={
                    "version_label": version_label or "local-layout",
                    "archive_filename": primary_db_path.name,
                    "extracted_filename": primary_db_path.name,
                    "extracted_sha256": primary_data["sha256"],
                    "rights_status": "unresolved_gate",
                    "rights_cleared": False,
                },
            )

    if secondary_source_version is None and secondary_db_path is not None:
        secondary_source_version = (
            SourceVersion.objects.filter(resource__code=QPC_LAYOUT_RESOURCE_CODE).order_by("-id").first()
        )

    effective_version = version_label or source_version.version_label

    existing = MushafLayoutVersion.objects.filter(edition=edition, version=effective_version).first()
    if existing is not None:
        if existing.layout_source_sha256 != primary_data["sha256"]:
            raise MushafLayoutImportError(
                f"MushafLayoutVersion '{existing}' already exists with layout_source_sha256="
                f"{existing.layout_source_sha256} != {primary_data['sha256']}."
            )
        if secondary_source_version is not None:
            existing.equivalent_source_versions.add(secondary_source_version)
        if activate and not existing.is_active and existing.validation_status == "validated":
            MushafLayoutVersion.objects.filter(edition=edition, is_active=True).exclude(pk=existing.pk).update(
                is_active=False
            )
            existing.is_active = True
            existing.save(update_fields=["is_active"])
        return {
            "status": "ALREADY_IMPORTED",
            "idempotent_noop": True,
            "edition_code": edition.code,
            "layout_version_id": existing.id,
            "version": existing.version,
            "layout_source_sha256": existing.layout_source_sha256,
            "content_sha256": existing.content_sha256,
            "page_count": existing.page_count,
            "line_count": existing.line_count,
            "ayah_line_count": existing.ayah_line_count,
            "surah_heading_count": existing.surah_heading_count,
            "basmallah_line_count": existing.basmallah_line_count,
            "covered_token_count": existing.covered_token_count,
            "deduplication": dedup_proof,
            "elapsed_ms": round((time.perf_counter() - started) * 1000.0, 2),
        }

    # Build deterministic canonical lookup maps scoped strictly to corpus
    tokens_by_global_idx: dict[int, QuranToken] = {
        tok.global_token_index: tok
        for tok in QuranToken.objects.filter(corpus=corpus)
        .select_related("ayah", "ayah__surah")
        .order_by("global_token_index")
    }
    if not tokens_by_global_idx:
        raise MushafLayoutImportError(f"Corpus '{corpus.code}' has no canonical QuranToken rows imported.")
    surahs_by_num: dict[int, Surah] = {
        s.surah_number: s
        for s in Surah.objects.filter(corpus=corpus).order_by("surah_number")
    }
    if not surahs_by_num:
        raise MushafLayoutImportError(f"Corpus '{corpus.code}' has no canonical Surah rows imported.")

    batch_slug = f"mushaf-layout-{edition.code}-{effective_version}-{primary_data['sha256'][:10]}"[:100]
    import_batch, _ = SourceImportBatch.objects.get_or_create(
        slug=batch_slug,
        defaults={
            "run_id": f"mushaf-layout-{int(time.time())}",
            "source_version": source_version,
            "importer_name": "import_mushaf_layout",
            "status": "staged",
            "imported_by": actor,
        },
    )

    # Parse all rows explicitly, preserving empty-string audit counts and raw rows
    empty_string_counts = {
        "first_word_id": 0,
        "last_word_id": 0,
        "surah_number": 0,
    }
    rows_by_page: dict[int, list[dict]] = defaultdict(list)
    seen_page_lines: set[tuple[int, int]] = set()

    for raw_row in primary_data["rows"]:
        p_raw, l_raw, ltype_raw, centered_raw, fw_raw, lw_raw, snum_raw = raw_row
        ctx = f"page={p_raw!r}, line={l_raw!r}"
        page_num, _ = _parse_optional_int(p_raw, field_name="page_number", row_ctx=ctx)
        line_num, _ = _parse_optional_int(l_raw, field_name="line_number", row_ctx=ctx)
        if page_num is None or page_num < 1 or line_num is None or line_num < 1:
            raise MushafLayoutImportError(f"Invalid page/line number at {ctx}")
        if (page_num, line_num) in seen_page_lines:
            raise MushafLayoutImportError(f"Duplicate (page_number, line_number) at {ctx}")
        seen_page_lines.add((page_num, line_num))

        line_type = str(ltype_raw).strip()
        if line_type not in {"ayah", "surah_name", "basmallah"}:
            raise MushafLayoutImportError(f"Unsupported line_type={line_type!r} at {ctx}")

        is_centered = bool(int(centered_raw)) if centered_raw != "" else False
        first_word_id, fw_empty = _parse_optional_int(fw_raw, field_name="first_word_id", row_ctx=ctx)
        last_word_id, lw_empty = _parse_optional_int(lw_raw, field_name="last_word_id", row_ctx=ctx)
        surah_num, sn_empty = _parse_optional_int(snum_raw, field_name="surah_number", row_ctx=ctx)
        if fw_empty:
            empty_string_counts["first_word_id"] += 1
        if lw_empty:
            empty_string_counts["last_word_id"] += 1
        if sn_empty:
            empty_string_counts["surah_number"] += 1

        raw_dict = {
            "page_number": p_raw,
            "line_number": l_raw,
            "line_type": ltype_raw,
            "is_centered": centered_raw,
            "first_word_id": fw_raw,
            "last_word_id": lw_raw,
            "surah_number": snum_raw,
        }

        first_tok = None
        last_tok = None
        surah_obj = None
        if line_type == "ayah":
            if first_word_id is None or last_word_id is None or surah_num is not None:
                raise MushafLayoutImportError(f"Invalid ayah line columns at {ctx}: {raw_dict}")
            first_tok = tokens_by_global_idx.get(first_word_id)
            last_tok = tokens_by_global_idx.get(last_word_id)
            if first_tok is None or last_tok is None:
                raise MushafLayoutImportError(
                    f"Line {ctx} references unknown canonical token range [{first_word_id}..{last_word_id}] "
                    f"in corpus '{corpus.code}'."
                )
            if first_tok.global_token_index > last_tok.global_token_index:
                raise MushafLayoutImportError(
                    f"Line {ctx} has inverted token range [{first_word_id}..{last_word_id}]."
                )
        elif line_type == "surah_name":
            if surah_num is None or first_word_id is not None or last_word_id is not None:
                raise MushafLayoutImportError(f"Invalid surah_name line columns at {ctx}: {raw_dict}")
            surah_obj = surahs_by_num.get(surah_num)
            if surah_obj is None:
                raise MushafLayoutImportError(f"Line {ctx} references unknown Surah #{surah_num}.")
        elif line_type == "basmallah":
            if surah_num is not None or first_word_id is not None or last_word_id is not None:
                raise MushafLayoutImportError(f"Invalid basmallah line columns at {ctx}: {raw_dict}")

        rows_by_page[page_num].append({
            "page_number": page_num,
            "line_number": line_num,
            "line_type": line_type,
            "is_centered": is_centered,
            "first_token": first_tok,
            "last_token": last_tok,
            "surah": surah_obj,
            "raw_source_json": raw_dict,
        })

    if not rows_by_page:
        raise MushafLayoutImportError("Layout SQLite database contains 0 lines.")

    layout_version = MushafLayoutVersion.objects.create(
        edition=edition,
        version=effective_version,
        source_version=source_version,
        import_batch=import_batch,
        layout_source_sha256=primary_data["sha256"],
        validation_status="staged",
        distribution_eligible=False,
        is_active=False,
        source_info_json={
            "primary_info": primary_data["info"],
            "primary_byte_size": primary_data["byte_size"],
            "empty_string_normalization_counts": empty_string_counts,
            "deduplication_proof": dedup_proof,
        },
    )
    if secondary_source_version is not None:
        layout_version.equivalent_source_versions.add(secondary_source_version)

    # Create MushafPage objects deterministically
    sorted_page_nums = sorted(rows_by_page.keys())
    page_objs: list[MushafPage] = []
    pages_hash_payload: list[dict] = []
    lines_hash_payload: list[dict] = []

    ayah_line_count = 0
    surah_heading_count = 0
    basmallah_line_count = 0
    covered_tokens = 0

    for pnum in sorted_page_nums:
        p_lines = sorted(rows_by_page[pnum], key=lambda x: x["line_number"])
        ayah_lines = [ln for ln in p_lines if ln["line_type"] == "ayah"]
        first_tok = ayah_lines[0]["first_token"] if ayah_lines else None
        last_tok = ayah_lines[-1]["last_token"] if ayah_lines else None
        first_ayah = first_tok.ayah if first_tok else None
        last_ayah = last_tok.ayah if last_tok else None

        surah_nums_on_page: list[int] = []
        for ln in p_lines:
            if ln["line_type"] == "surah_name":
                sn = ln["surah"].surah_number
                if sn not in surah_nums_on_page:
                    surah_nums_on_page.append(sn)
            elif ln["line_type"] == "ayah":
                for idx in range(ln["first_token"].global_token_index, ln["last_token"].global_token_index + 1):
                    sn = tokens_by_global_idx[idx].ayah.surah.surah_number
                    if sn not in surah_nums_on_page:
                        surah_nums_on_page.append(sn)

        tok_span_count = (
            (last_tok.global_token_index - first_tok.global_token_index + 1)
            if (first_tok and last_tok)
            else 0
        )
        page_meta = {
            "surah_numbers": surah_nums_on_page,
            "is_opening_ornamental_page": pnum in (1, 2) and len(p_lines) == 8,
            "centered_line_count": sum(1 for ln in p_lines if ln["is_centered"]),
            "ayah_line_count": len(ayah_lines),
            "surah_heading_count": sum(1 for ln in p_lines if ln["line_type"] == "surah_name"),
            "basmallah_line_count": sum(1 for ln in p_lines if ln["line_type"] == "basmallah"),
            "token_count": tok_span_count,
        }
        page_objs.append(
            MushafPage(
                layout_version=layout_version,
                page_number=pnum,
                line_count=len(p_lines),
                first_token=first_tok,
                last_token=last_tok,
                first_global_token_index=first_tok.global_token_index if first_tok else None,
                last_global_token_index=last_tok.global_token_index if last_tok else None,
                first_ayah=first_ayah,
                last_ayah=last_ayah,
                primary_juz=first_ayah.juz_number if first_ayah else None,
                primary_hizb=first_ayah.hizb_number if first_ayah else None,
                primary_rub=first_ayah.rub_number if first_ayah else None,
                source_metadata_json=page_meta,
            )
        )
        pages_hash_payload.append({
            "p": pnum,
            "lc": len(p_lines),
            "ft": first_tok.global_token_index if first_tok else None,
            "lt": last_tok.global_token_index if last_tok else None,
            "fa": first_ayah.verse_key if first_ayah else None,
            "la": last_ayah.verse_key if last_ayah else None,
        })

    MushafPage.objects.bulk_create(page_objs, batch_size=250)
    pages_by_num = {
        p.page_number: p
        for p in MushafPage.objects.filter(layout_version=layout_version).order_by("page_number")
    }

    line_objs: list[MushafLine] = []
    for pnum in sorted_page_nums:
        page_obj = pages_by_num[pnum]
        for ln in sorted(rows_by_page[pnum], key=lambda x: x["line_number"]):
            ltype = ln["line_type"]
            if ltype == "ayah":
                ayah_line_count += 1
                covered_tokens += ln["last_token"].global_token_index - ln["first_token"].global_token_index + 1
            elif ltype == "surah_name":
                surah_heading_count += 1
            elif ltype == "basmallah":
                basmallah_line_count += 1

            line_objs.append(
                MushafLine(
                    layout_version=layout_version,
                    page=page_obj,
                    line_number=ln["line_number"],
                    line_type=ltype,
                    is_centered=ln["is_centered"],
                    first_token=ln["first_token"],
                    last_token=ln["last_token"],
                    first_global_token_index=ln["first_token"].global_token_index if ln["first_token"] else None,
                    last_global_token_index=ln["last_token"].global_token_index if ln["last_token"] else None,
                    surah=ln["surah"],
                    raw_source_json=ln["raw_source_json"],
                )
            )
            lines_hash_payload.append({
                "p": pnum,
                "l": ln["line_number"],
                "t": ltype,
                "c": ln["is_centered"],
                "ft": ln["first_token"].global_token_index if ln["first_token"] else None,
                "lt": ln["last_token"].global_token_index if ln["last_token"] else None,
                "s": ln["surah"].surah_number if ln["surah"] else None,
            })

    MushafLine.objects.bulk_create(line_objs, batch_size=1000)

    # Record structured RawSourceRecord provenance summaries (immutable)
    RawSourceRecord.objects.create(
        import_batch=import_batch,
        record_kind="mushaf_layout_info",
        external_key=f"{edition.code}:{effective_version}:info",
        payload_json={
            "primary_info": primary_data["info"],
            "primary_sha256": primary_data["sha256"],
            "empty_string_normalization_counts": empty_string_counts,
            "deduplication_proof": dedup_proof,
        },
        anomaly_flags=["upstream_empty_strings_in_int_cols"] if any(empty_string_counts.values()) else [],
    )
    # Preserve raw opening pages (Pages 1 & 2) & closing page (Page 604) lines as raw evidence
    for special_page in (1, 2, 187, 604):
        if special_page in rows_by_page:
            RawSourceRecord.objects.create(
                import_batch=import_batch,
                record_kind="mushaf_layout_special_page",
                external_key=f"{edition.code}:{effective_version}:page:{special_page}",
                payload_json=[ln["raw_source_json"] for ln in rows_by_page[special_page]],
                anomaly_flags=["opening_8_line_page"] if special_page in (1, 2) else [],
            )

    content_sha = _compute_layout_content_sha256(pages_hash_payload, lines_hash_payload)
    layout_version.page_count = len(page_objs)
    layout_version.line_count = len(line_objs)
    layout_version.ayah_line_count = ayah_line_count
    layout_version.surah_heading_count = surah_heading_count
    layout_version.basmallah_line_count = basmallah_line_count
    layout_version.covered_token_count = covered_tokens
    layout_version.content_sha256 = content_sha
    layout_version.save()

    # Run exhaustive integrity validation inside transaction (rollback if FAIL!)
    val_report = validate_mushaf_layout(layout_version, strict_1421h=strict_1421h)
    layout_version.validation_report_json = val_report
    if val_report["status"] != "PASS":
        raise MushafLayoutImportError(
            f"MushafLayoutVersion '{layout_version}' failed exhaustive integrity validation "
            f"({val_report['error_count']} error(s)): "
            + "; ".join(e["code"] for e in val_report["errors"][:5])
        )

    layout_version.validation_status = "validated"
    if activate:
        MushafLayoutVersion.objects.filter(edition=edition, is_active=True).exclude(pk=layout_version.pk).update(
            is_active=False
        )
        layout_version.is_active = True
    layout_version.save()

    import_batch.status = "validated"
    import_batch.summary_counts = {
        "page_count": layout_version.page_count,
        "line_count": layout_version.line_count,
        "ayah_line_count": layout_version.ayah_line_count,
        "surah_heading_count": layout_version.surah_heading_count,
        "basmallah_line_count": layout_version.basmallah_line_count,
        "covered_token_count": layout_version.covered_token_count,
        "empty_string_normalization_counts": empty_string_counts,
        "row_identical_deduplicated": bool(dedup_proof and dedup_proof["row_identical"]),
    }
    import_batch.report_json = val_report
    import_batch.save()

    return {
        "status": "IMPORTED",
        "idempotent_noop": False,
        "edition_code": edition.code,
        "layout_version_id": layout_version.id,
        "version": layout_version.version,
        "layout_source_sha256": layout_version.layout_source_sha256,
        "content_sha256": layout_version.content_sha256,
        "page_count": layout_version.page_count,
        "line_count": layout_version.line_count,
        "ayah_line_count": layout_version.ayah_line_count,
        "surah_heading_count": layout_version.surah_heading_count,
        "basmallah_line_count": layout_version.basmallah_line_count,
        "covered_token_count": layout_version.covered_token_count,
        "empty_string_normalization_counts": empty_string_counts,
        "deduplication": dedup_proof,
        "validation": val_report,
        "elapsed_ms": round((time.perf_counter() - started) * 1000.0, 2),
    }


def validate_mushaf_layout(
    layout_version: MushafLayoutVersion,
    *,
    strict_1421h: bool = True,
) -> dict:
    """Exhaustively validate every page, line, token endpoint, heading, Basmallah, and division boundary."""
    started = time.perf_counter()
    corpus = layout_version.edition.corpus
    errors: list[dict] = []
    checks: dict[str, str] = {}

    def record_error(code: str, message: str) -> None:
        errors.append({"code": code, "message": message})

    pages = list(
        MushafPage.objects.filter(layout_version=layout_version)
        .select_related("first_token", "last_token", "first_ayah", "last_ayah")
        .order_by("page_number")
    )
    lines = list(
        MushafLine.objects.filter(layout_version=layout_version)
        .select_related(
            "page",
            "first_token",
            "first_token__ayah",
            "first_token__ayah__surah",
            "last_token",
            "last_token__ayah",
            "last_token__ayah__surah",
            "surah",
        )
        .order_by("page__page_number", "line_number")
    )
    all_tokens = list(
        QuranToken.objects.filter(corpus=corpus)
        .select_related("ayah", "ayah__surah")
        .order_by("global_token_index")
    )
    tok_by_idx = {t.global_token_index: t for t in all_tokens}
    expected_total_tokens = len(all_tokens)

    # 1. Page contiguity and counts
    p_err_start = len(errors)
    page_nums = [p.page_number for p in pages]
    expected_pages = list(range(1, len(pages) + 1))
    if page_nums != expected_pages:
        record_error(
            "PAGE_NUMBERING_NOT_CONTIGUOUS",
            f"Pages are not contiguous 1..{len(pages)} (found min={min(page_nums, default=0)}, max={max(page_nums, default=0)}).",
        )
    if strict_1421h and len(pages) != EXPECTED_1421H_PAGES:
        record_error(
            "PAGE_COUNT_MISMATCH",
            f"Expected {EXPECTED_1421H_PAGES} pages for 1421H Madani edition, found {len(pages)}.",
        )
    checks["page_contiguity"] = "PASS" if len(errors) == p_err_start else "FAIL"

    # 2. Line ordering, counts, and nominal vs actual explanation
    l_err_start = len(errors)
    lines_by_page: dict[int, list[MushafLine]] = defaultdict(list)
    line_type_counts: Counter[str] = Counter()
    centered_by_type: Counter[str] = Counter()
    for ln in lines:
        if ln.page.layout_version_id != layout_version.id:
            record_error("LINE_LAYOUT_MISMATCH", f"Line {ln.id} page belongs to different layout_version.")
        lines_by_page[ln.page.page_number].append(ln)
        line_type_counts[ln.line_type] += 1
        if ln.is_centered:
            centered_by_type[ln.line_type] += 1

    non_15_pages = []
    for p in pages:
        pl = lines_by_page.get(p.page_number, [])
        lnums = [x.line_number for x in pl]
        if lnums != list(range(1, len(pl) + 1)):
            record_error(
                "LINE_NUMBERING_NOT_CONTIGUOUS",
                f"Page {p.page_number} lines {lnums} are not contiguous 1..{len(pl)}.",
            )
        if p.line_count != len(pl):
            record_error(
                "PAGE_LINE_COUNT_FIELD_MISMATCH",
                f"Page {p.page_number} stores line_count={p.line_count}, actual={len(pl)}.",
            )
        if len(pl) != layout_version.edition.nominal_lines_per_page:
            non_15_pages.append({"page_number": p.page_number, "line_count": len(pl)})

    if strict_1421h:
        if len(lines) != EXPECTED_1421H_STORED_LINES:
            record_error(
                "TOTAL_LINE_COUNT_MISMATCH",
                f"Expected {EXPECTED_1421H_STORED_LINES} lines, found {len(lines)}.",
            )
        if line_type_counts["ayah"] != EXPECTED_1421H_AYAH_LINES:
            record_error(
                "AYAH_LINE_COUNT_MISMATCH",
                f"Expected {EXPECTED_1421H_AYAH_LINES} ayah lines, found {line_type_counts['ayah']}.",
            )
        if line_type_counts["surah_name"] != EXPECTED_1421H_SURAH_HEADINGS:
            record_error(
                "SURAH_HEADING_COUNT_MISMATCH",
                f"Expected {EXPECTED_1421H_SURAH_HEADINGS} surah headings, found {line_type_counts['surah_name']}.",
            )
        if line_type_counts["basmallah"] != EXPECTED_1421H_BASMALLAH_LINES:
            record_error(
                "BASMALLAH_LINE_COUNT_MISMATCH",
                f"Expected {EXPECTED_1421H_BASMALLAH_LINES} basmallah lines, found {line_type_counts['basmallah']}.",
            )
        if non_15_pages != [{"page_number": 1, "line_count": 8}, {"page_number": 2, "line_count": 8}]:
            record_error(
                "OPENING_PAGES_LINE_STRUCTURE_MISMATCH",
                f"Expected only pages 1 and 2 to have 8 lines, found: {non_15_pages}.",
            )
    checks["line_structure"] = "PASS" if len(errors) == l_err_start else "FAIL"

    # 3. Exhaustive token coverage, non-overlap, ordering, and cross-page non-duplication
    t_err_start = len(errors)
    expected_next_global_idx = 1
    seen_token_pages: dict[int, int] = {}
    ayah_pages_map: dict[int, list[int]] = defaultdict(list)
    page_ayah_counts: dict[int, int] = {}
    cross_page_split_ayahs: list[dict] = []

    for p in pages:
        pl = lines_by_page.get(p.page_number, [])
        ayah_lines = [x for x in pl if x.line_type == "ayah"]
        if not ayah_lines:
            record_error("PAGE_HAS_NO_AYAH_LINES", f"Page {p.page_number} has no Quran text lines.")
            continue

        page_first = ayah_lines[0].first_token
        page_last = ayah_lines[-1].last_token
        if p.first_token_id != page_first.id or p.last_token_id != page_last.id:
            record_error(
                "PAGE_TOKEN_ENDPOINTS_MISMATCH",
                f"Page {p.page_number} endpoints do not match first/last ayah lines.",
            )
        if page_first.corpus_id != corpus.id or page_last.corpus_id != corpus.id:
            record_error("PAGE_CROSS_CORPUS_TOKEN", f"Page {p.page_number} references foreign corpus token.")

        page_ayah_ids: set[int] = set()
        for ln in ayah_lines:
            ft = ln.first_token
            lt = ln.last_token
            if ft is None or lt is None:
                record_error("AYAH_LINE_MISSING_TOKENS", f"Line p.{p.page_number}:L{ln.line_number} missing tokens.")
                continue
            if ft.corpus_id != corpus.id or lt.corpus_id != corpus.id:
                record_error(
                    "LINE_CROSS_CORPUS_TOKEN",
                    f"Line p.{p.page_number}:L{ln.line_number} references foreign corpus token.",
                )
            if ft.global_token_index > lt.global_token_index:
                record_error(
                    "LINE_INVERTED_TOKEN_RANGE",
                    f"Line p.{p.page_number}:L{ln.line_number} has inverted token range.",
                )
            if ft.global_token_index != expected_next_global_idx:
                if ft.global_token_index < expected_next_global_idx:
                    record_error(
                        "TOKEN_OVERLAP_OR_DUPLICATION",
                        f"Line p.{p.page_number}:L{ln.line_number} starts at #{ft.global_token_index}, "
                        f"overlapping previous coverage ending at #{expected_next_global_idx - 1}.",
                    )
                else:
                    record_error(
                        "TOKEN_COVERAGE_GAP",
                        f"Line p.{p.page_number}:L{ln.line_number} starts at #{ft.global_token_index}, "
                        f"skipping tokens #{expected_next_global_idx}..#{ft.global_token_index - 1}.",
                    )
            for gidx in range(ft.global_token_index, lt.global_token_index + 1):
                if gidx in seen_token_pages:
                    record_error(
                        "TOKEN_DUPLICATED_ACROSS_LINES_OR_PAGES",
                        f"Token #{gidx} already covered on page {seen_token_pages[gidx]}, duplicated on page {p.page_number}.",
                    )
                    break
                seen_token_pages[gidx] = p.page_number
                tok_obj = tok_by_idx.get(gidx)
                if tok_obj is None:
                    record_error("TOKEN_MISSING_FROM_CORPUS", f"Token #{gidx} not found in corpus.")
                    break
                aid = tok_obj.ayah_id
                page_ayah_ids.add(aid)
                if not ayah_pages_map[aid] or ayah_pages_map[aid][-1] != p.page_number:
                    ayah_pages_map[aid].append(p.page_number)
            expected_next_global_idx = lt.global_token_index + 1
        page_ayah_counts[p.page_number] = len(page_ayah_ids)

    if len(seen_token_pages) != expected_total_tokens:
        record_error(
            "INCOMPLETE_CORPUS_TOKEN_COVERAGE",
            f"Covered {len(seen_token_pages)} of {expected_total_tokens} canonical corpus tokens.",
        )
    if strict_1421h and len(seen_token_pages) != EXPECTED_1421H_TOKENS:
        record_error(
            "EXACT_1421H_TOKEN_COVERAGE_MISMATCH",
            f"Expected {EXPECTED_1421H_TOKENS} covered tokens, got {len(seen_token_pages)}.",
        )
    checks["token_coverage"] = "PASS" if len(errors) == t_err_start else "FAIL"

    # 4. Ayah-end marker placement and page<->ayah split tracking
    em_err_start = len(errors)
    ayah_by_id = {
        a.id: a
        for a in Ayah.objects.filter(corpus=corpus).select_related("surah").order_by("number_in_corpus")
    }
    for tok in all_tokens:
        if tok.token_kind == "end_marker":
            em_page = seen_token_pages.get(tok.global_token_index)
            prev_word_page = seen_token_pages.get(tok.global_token_index - 1)
            if em_page is None:
                record_error("END_MARKER_UNCOVERED", f"End marker {tok.location} uncovered.")
            elif prev_word_page is not None and em_page < prev_word_page:
                record_error(
                    "END_MARKER_PRECEDES_WORD",
                    f"End marker {tok.location} on page {em_page} precedes its last word on page {prev_word_page}.",
                )
    for aid, plist in ayah_pages_map.items():
        if len(plist) > 1:
            a = ayah_by_id[aid]
            cross_page_split_ayahs.append({
                "verse_key": a.verse_key,
                "legacy_verse_pk": a.legacy_verse_pk,
                "pages": plist,
            })
    checks["ayah_end_markers_and_mapping"] = "PASS" if len(errors) == em_err_start else "FAIL"

    # 5. Surah headings & Basmallah placement (including Al-Fatiha & At-Tawbah)
    sb_err_start = len(errors)
    seen_headings: list[int] = []
    basmallah_for_surahs: list[int] = []
    for idx_ln, ln in enumerate(lines):
        if ln.line_type == "surah_name":
            if ln.surah is None or ln.surah.corpus_id != corpus.id:
                record_error("SURAH_HEADING_INVALID", f"Invalid surah heading at p.{ln.page.page_number}:L{ln.line_number}.")
                continue
            snum = ln.surah.surah_number
            seen_headings.append(snum)
            # Check next line for Basmallah rule
            next_ln = lines[idx_ln + 1] if idx_ln + 1 < len(lines) else None
            if snum in (1, 9):
                if next_ln and next_ln.line_type == "basmallah":
                    record_error(
                        "UNEXPECTED_BASMALLAH_FOR_SURAH",
                        f"Surah {snum} must NOT have a separate decorative basmallah line.",
                    )
            else:
                if not next_ln or next_ln.line_type != "basmallah":
                    record_error(
                        "MISSING_BASMALLAH_FOR_SURAH",
                        f"Surah {snum} heading at p.{ln.page.page_number}:L{ln.line_number} is not followed by basmallah.",
                    )
            # Verify first ayah line after heading/basmallah starts at Surah's first token (snum:1:1)
            probe_idx = idx_ln + 1
            while probe_idx < len(lines) and lines[probe_idx].line_type != "ayah":
                probe_idx += 1
            if probe_idx < len(lines):
                first_tok_after = lines[probe_idx].first_token
                if first_tok_after.ayah.surah.surah_number != snum or first_tok_after.ayah.number_in_surah != 1:
                    record_error(
                        "SURAH_HEADING_TOKEN_MISALIGNMENT",
                        f"Surah {snum} heading followed by token {first_tok_after.location} instead of {snum}:1:1.",
                    )
        elif ln.line_type == "basmallah":
            prev_ln = lines[idx_ln - 1] if idx_ln > 0 else None
            if not prev_ln or prev_ln.line_type != "surah_name":
                record_error(
                    "ORPHAN_BASMALLAH_LINE",
                    f"Basmallah at p.{ln.page.page_number}:L{ln.line_number} does not follow a surah_name line.",
                )
            else:
                basmallah_for_surahs.append(prev_ln.surah.surah_number)

    if strict_1421h:
        if seen_headings != list(range(1, 115)):
            record_error("SURAH_HEADINGS_SEQUENCE_MISMATCH", f"Surah headings count={len(seen_headings)} != 1..114.")
        expected_basm_surahs = [s for s in range(1, 115) if s not in (1, 9)]
        if basmallah_for_surahs != expected_basm_surahs:
            record_error(
                "BASMALLAH_SURAH_SET_MISMATCH",
                f"Basmallah surah list mismatch (count={len(basmallah_for_surahs)}).",
            )
    checks["surah_headings_and_basmallah"] = "PASS" if len(errors) == sb_err_start else "FAIL"

    # 6. Opening/Closing pages & Rub 106 @ 15:49 boundary check
    oc_err_start = len(errors)
    rub_106_info = None
    if strict_1421h and len(pages) == EXPECTED_1421H_PAGES:
        p1 = pages[0]
        p2 = pages[1]
        p604 = pages[-1]
        if p1.first_ayah.verse_key != "1:1" or p1.last_ayah.verse_key != "1:7":
            record_error("OPENING_PAGE_1_MISMATCH", f"Page 1 spans {p1.first_ayah.verse_key}..{p1.last_ayah.verse_key}.")
        if p2.first_ayah.verse_key != "2:1" or p2.last_ayah.verse_key != "2:5":
            record_error("OPENING_PAGE_2_MISMATCH", f"Page 2 spans {p2.first_ayah.verse_key}..{p2.last_ayah.verse_key}.")
        if p604.first_ayah.verse_key != "112:1" or p604.last_ayah.verse_key != "114:6":
            record_error(
                "CLOSING_PAGE_604_MISMATCH",
                f"Page 604 spans {p604.first_ayah.verse_key}..{p604.last_ayah.verse_key}.",
            )
        rub106 = QuranDivision.objects.filter(corpus=corpus, division_type="rub", number=106).select_related(
            "first_ayah"
        ).first()
        if rub106 is None or rub106.first_ayah.verse_key != "15:49":
            record_error("RUB_106_BOUNDARY_VIOLATION", "Verified Rub 106 must start at canonical ayah 15:49.")
        else:
            r106_first_tok = QuranToken.objects.filter(ayah=rub106.first_ayah, position_in_ayah=1).first()
            r106_page = seen_token_pages.get(r106_first_tok.global_token_index) if r106_first_tok else None
            rub_106_info = {
                "division": "rub:106",
                "first_ayah": rub106.first_ayah.verse_key,
                "first_token_location": r106_first_tok.location if r106_first_tok else None,
                "first_global_token_index": r106_first_tok.global_token_index if r106_first_tok else None,
                "mushaf_1421h_page": r106_page,
            }
            if r106_page is None:
                record_error("RUB_106_PAGE_UNRESOLVED", "Could not resolve Rub 106 (15:49) to a 1421H page.")
    checks["opening_closing_and_divisions"] = "PASS" if len(errors) == oc_err_start else "FAIL"

    nominal_lines = len(pages) * layout_version.edition.nominal_lines_per_page
    return {
        "status": "PASS" if not errors else "FAIL",
        "edition_code": layout_version.edition.code,
        "layout_version": layout_version.version,
        "corpus_code": corpus.code,
        "counts": {
            "pages": len(pages),
            "nominal_lines": nominal_lines,
            "stored_lines": len(lines),
            "nominal_minus_stored_lines": nominal_lines - len(lines),
            "nominal_vs_stored_explanation": (
                "604 pages x 15 nominal lines = 9,060; Pages 1 (Al-Fatiha) and 2 (Al-Baqarah opening) "
                "use ornamental 8-line frames (7 fewer lines each = -14), yielding exactly 9,046 stored lines."
            ),
            "ayah_lines": line_type_counts["ayah"],
            "surah_heading_lines": line_type_counts["surah_name"],
            "basmallah_lines": line_type_counts["basmallah"],
            "centered_ayah_lines": centered_by_type["ayah"],
            "centered_surah_heading_lines": centered_by_type["surah_name"],
            "centered_basmallah_lines": centered_by_type["basmallah"],
            "covered_tokens": len(seen_token_pages),
            "expected_corpus_tokens": expected_total_tokens,
            "distinct_ayahs_mapped": len(ayah_pages_map),
            "cross_page_split_ayah_count": len(cross_page_split_ayahs),
        },
        "non_15_line_pages": non_15_pages,
        "rub_106_boundary": rub_106_info,
        "cross_page_split_ayahs_sample": cross_page_split_ayahs[:15],
        "checks": checks,
        "error_count": len(errors),
        "errors": errors,
        "elapsed_ms": round((time.perf_counter() - started) * 1000.0, 2),
    }


# =====================================================================
# DETERMINISTIC REUSABLE LAYOUT QUERY & NAVIGATION SERVICES
# =====================================================================


def resolve_layout_version(
    corpus: QuranCorpus,
    *,
    edition_code: str = MADANI_1421H_EDITION_CODE,
    version: str | None = None,
) -> MushafLayoutVersion:
    qs = MushafLayoutVersion.objects.select_related("edition", "edition__corpus", "source_version").filter(
        edition__corpus=corpus,
        edition__code=edition_code,
    )
    if version:
        lv = qs.filter(version=version).first()
    else:
        lv = qs.filter(is_active=True).first() or qs.filter(validation_status="validated").order_by("-id").first()
    if lv is None:
        raise MushafLayoutIntegrityError(
            f"No MushafLayoutVersion found for corpus='{corpus.code}', edition='{edition_code}', version={version!r}."
        )
    return lv


def get_adjacent_pages(layout_version: MushafLayoutVersion, page_number: int) -> dict:
    total = layout_version.page_count or MushafPage.objects.filter(layout_version=layout_version).count()
    if page_number < 1 or page_number > total:
        raise MushafLayoutIntegrityError(
            f"Page {page_number} is out of bounds for '{layout_version}' (1..{total})."
        )
    return {
        "edition_code": layout_version.edition.code,
        "layout_version": layout_version.version,
        "page_number": page_number,
        "total_pages": total,
        "previous_page": page_number - 1 if page_number > 1 else None,
        "next_page": page_number + 1 if page_number < total else None,
    }


def get_mushaf_page(
    layout_version: MushafLayoutVersion,
    page_number: int,
) -> MushafPage:
    page = (
        MushafPage.objects.select_related(
            "layout_version",
            "layout_version__edition",
            "first_token",
            "last_token",
            "first_ayah",
            "first_ayah__surah",
            "last_ayah",
            "last_ayah__surah",
        )
        .filter(layout_version=layout_version, page_number=page_number)
        .first()
    )
    if page is None:
        raise MushafLayoutIntegrityError(
            f"Page {page_number} not found in MushafLayoutVersion '{layout_version}'."
        )
    return page


def get_mushaf_page_lines(
    layout_version: MushafLayoutVersion,
    page_number: int,
) -> list[MushafLine]:
    page = get_mushaf_page(layout_version, page_number)
    return list(
        MushafLine.objects.filter(page=page)
        .select_related("page", "first_token", "last_token", "surah")
        .order_by("line_number")
    )


def get_tokens_for_line(
    line: MushafLine,
    *,
    script_codes: list[str] | None = None,
) -> list[dict]:
    """Retrieve ordered canonical tokens for a MushafLine with optional script texts."""
    if line.line_type != "ayah" or not line.first_global_token_index or not line.last_global_token_index:
        return []
    corpus = line.layout_version.edition.corpus
    tokens = list(
        QuranToken.objects.filter(
            corpus=corpus,
            global_token_index__gte=line.first_global_token_index,
            global_token_index__lte=line.last_global_token_index,
        )
        .select_related("ayah", "ayah__surah")
        .order_by("global_token_index")
    )
    texts_by_tok: dict[int, dict[str, str]] = defaultdict(dict)
    if script_codes:
        variants = list(
            ScriptVariant.objects.filter(corpus=corpus, code__in=script_codes, is_active=True)
            .order_by("code")
        )
        tok_ids = [t.id for t in tokens]
        for tid, scode, raw in TokenScriptText.objects.filter(
            script_variant__in=variants,
            token_id__in=tok_ids,
        ).values_list("token_id", "script_variant__code", "text_raw"):
            texts_by_tok[tid][scode] = raw

    out = []
    for t in tokens:
        entry = {
            "global_token_index": t.global_token_index,
            "location": t.location,
            "verse_key": t.ayah.verse_key,
            "legacy_verse_pk": t.ayah.legacy_verse_pk,
            "surah_number": t.ayah.surah.surah_number,
            "number_in_surah": t.ayah.number_in_surah,
            "position_in_ayah": t.position_in_ayah,
            "token_kind": t.token_kind,
        }
        if script_codes:
            entry["scripts"] = dict(texts_by_tok.get(t.id, {}))
        out.append(entry)
    return out


def get_ayahs_on_page(
    layout_version: MushafLayoutVersion,
    page_number: int,
) -> list[dict]:
    """Retrieve all canonical Ayahs represented on a page in canonical corpus order."""
    page = get_mushaf_page(layout_version, page_number)
    if not page.first_global_token_index or not page.last_global_token_index:
        return []
    corpus = layout_version.edition.corpus
    tokens = list(
        QuranToken.objects.filter(
            corpus=corpus,
            global_token_index__gte=page.first_global_token_index,
            global_token_index__lte=page.last_global_token_index,
        )
        .select_related("ayah", "ayah__surah")
        .order_by("global_token_index")
    )
    by_ayah: dict[int, list[QuranToken]] = defaultdict(list)
    ordered_ayahs: list[Ayah] = []
    seen_aids: set[int] = set()
    for t in tokens:
        if t.ayah_id not in seen_aids:
            seen_aids.add(t.ayah_id)
            ordered_ayahs.append(t.ayah)
        by_ayah[t.ayah_id].append(t)

    result = []
    for a in ordered_ayahs:
        atoks = by_ayah[a.id]
        expected_total = a.semantic_words_count + 1
        starts_on_page = atoks[0].position_in_ayah == 1
        ends_on_page = atoks[-1].position_in_ayah == expected_total
        result.append({
            "verse_key": a.verse_key,
            "legacy_verse_pk": a.legacy_verse_pk,
            "number_in_corpus": a.number_in_corpus,
            "surah_number": a.surah.surah_number,
            "surah_name_arabic": a.surah.name_arabic,
            "number_in_surah": a.number_in_surah,
            "semantic_words_count": a.semantic_words_count,
            "juz_number": a.juz_number,
            "hizb_number": a.hizb_number,
            "rub_number": a.rub_number,
            "manzil_number": a.manzil_number,
            "ruku_number": a.ruku_number,
            "sajda_number": a.sajda_number,
            "sajda_type": a.sajda_type,
            "starts_on_page": starts_on_page,
            "ends_on_page": ends_on_page,
            "is_split_across_pages": not (starts_on_page and ends_on_page),
            "page_first_token_index": atoks[0].global_token_index,
            "page_last_token_index": atoks[-1].global_token_index,
        })
    return result


def resolve_token_to_page_and_line(
    layout_version: MushafLayoutVersion,
    token_or_location: QuranToken | str | int,
) -> dict:
    """Resolve any canonical QuranToken (by object, location '2:23:15', or global_token_index) to page & line."""
    corpus = layout_version.edition.corpus
    if isinstance(token_or_location, QuranToken):
        tok = token_or_location
        if tok.corpus_id != corpus.id:
            raise MushafLayoutIntegrityError("Token belongs to a different QuranCorpus.")
    elif isinstance(token_or_location, int):
        tok = QuranToken.objects.select_related("ayah", "ayah__surah").filter(
            corpus=corpus, global_token_index=token_or_location
        ).first()
    else:
        tok = QuranToken.objects.select_related("ayah", "ayah__surah").filter(
            corpus=corpus, location=str(token_or_location).strip()
        ).first()

    if tok is None:
        raise MushafLayoutIntegrityError(f"Canonical token '{token_or_location}' not found in corpus '{corpus.code}'.")

    line = (
        MushafLine.objects.select_related("page")
        .filter(
            layout_version=layout_version,
            line_type="ayah",
            first_global_token_index__lte=tok.global_token_index,
            last_global_token_index__gte=tok.global_token_index,
        )
        .first()
    )
    if line is None:
        raise MushafLayoutIntegrityError(
            f"Token {tok.location} (#{tok.global_token_index}) is not mapped in '{layout_version}'."
        )
    return {
        "edition_code": layout_version.edition.code,
        "layout_version": layout_version.version,
        "page_number": line.page.page_number,
        "line_number": line.line_number,
        "location": tok.location,
        "global_token_index": tok.global_token_index,
        "verse_key": tok.ayah.verse_key,
        "legacy_verse_pk": tok.ayah.legacy_verse_pk,
        "surah_number": tok.ayah.surah.surah_number,
        "number_in_surah": tok.ayah.number_in_surah,
        "position_in_ayah": tok.position_in_ayah,
        "token_kind": tok.token_kind,
    }


def resolve_ayah_to_page_and_line(
    layout_version: MushafLayoutVersion,
    ayah_or_key: Ayah | str,
) -> dict:
    """Resolve a canonical Ayah (by object, verse_key '2:23', or legacy_verse_pk 'S2V23') to page(s) & line(s)."""
    corpus = layout_version.edition.corpus
    if isinstance(ayah_or_key, Ayah):
        ayah = ayah_or_key
        if ayah.corpus_id != corpus.id:
            raise MushafLayoutIntegrityError("Ayah belongs to a different QuranCorpus.")
    else:
        key = str(ayah_or_key).strip()
        if key.upper().startswith("S") and "V" in key.upper():
            ayah = Ayah.objects.select_related("surah").filter(corpus=corpus, legacy_verse_pk=key.upper()).first()
        else:
            ayah = Ayah.objects.select_related("surah").filter(corpus=corpus, verse_key=key).first()
    if ayah is None:
        raise MushafLayoutIntegrityError(f"Canonical ayah '{ayah_or_key}' not found in corpus '{corpus.code}'.")

    first_tok = QuranToken.objects.filter(ayah=ayah).order_by("position_in_ayah").first()
    last_tok = QuranToken.objects.filter(ayah=ayah).order_by("-position_in_ayah").first()
    if not first_tok or not last_tok:
        raise MushafLayoutIntegrityError(f"Ayah '{ayah.verse_key}' has no canonical tokens.")

    start_loc = resolve_token_to_page_and_line(layout_version, first_tok)
    end_loc = resolve_token_to_page_and_line(layout_version, last_tok)
    pages_spanned = list(range(start_loc["page_number"], end_loc["page_number"] + 1))

    return {
        "edition_code": layout_version.edition.code,
        "layout_version": layout_version.version,
        "verse_key": ayah.verse_key,
        "legacy_verse_pk": ayah.legacy_verse_pk,
        "surah_number": ayah.surah.surah_number,
        "number_in_surah": ayah.number_in_surah,
        "number_in_corpus": ayah.number_in_corpus,
        "start_page": start_loc["page_number"],
        "start_line": start_loc["line_number"],
        "end_page": end_loc["page_number"],
        "end_line": end_loc["line_number"],
        "pages_spanned": pages_spanned,
        "is_split_across_pages": len(pages_spanned) > 1,
        "first_token_location": first_tok.location,
        "first_global_token_index": first_tok.global_token_index,
        "last_token_location": last_tok.location,
        "last_global_token_index": last_tok.global_token_index,
    }


def resolve_division_to_page_and_token(
    layout_version: MushafLayoutVersion,
    division_type: str,
    number: int,
) -> dict:
    """Resolve a QuranDivision (juz/hizb/rub/manzil/ruku) or sajda to its starting 1421H page, line, and token."""
    corpus = layout_version.edition.corpus
    dtype = division_type.strip().lower()
    if dtype == "sajda":
        ayah = Ayah.objects.select_related("surah").filter(corpus=corpus, sajda_number=number).first()
        if ayah is None:
            raise MushafLayoutIntegrityError(f"Sajda #{number} not found in corpus '{corpus.code}'.")
        resolved = resolve_ayah_to_page_and_line(layout_version, ayah)
        return {
            "division_type": "sajda",
            "number": number,
            "sajda_type": ayah.sajda_type,
            "first_ayah": ayah.verse_key,
            "last_ayah": ayah.verse_key,
            "start_page": resolved["start_page"],
            "start_line": resolved["start_line"],
            "end_page": resolved["end_page"],
            "first_token_location": resolved["first_token_location"],
            "first_global_token_index": resolved["first_global_token_index"],
            "verses_count": 1,
        }

    div = (
        QuranDivision.objects.select_related("first_ayah", "last_ayah")
        .filter(corpus=corpus, division_type=dtype, number=number)
        .first()
    )
    if div is None:
        raise MushafLayoutIntegrityError(
            f"QuranDivision ({dtype}, {number}) not found in corpus '{corpus.code}'."
        )
    start_res = resolve_ayah_to_page_and_line(layout_version, div.first_ayah)
    end_res = resolve_ayah_to_page_and_line(layout_version, div.last_ayah)
    return {
        "division_type": dtype,
        "number": number,
        "surah_relative_number": div.surah_relative_number,
        "first_ayah": div.first_ayah.verse_key,
        "first_legacy_verse_pk": div.first_ayah.legacy_verse_pk,
        "last_ayah": div.last_ayah.verse_key,
        "verses_count": div.verses_count,
        "start_page": start_res["start_page"],
        "start_line": start_res["start_line"],
        "end_page": end_res["end_page"],
        "first_token_location": start_res["first_token_location"],
        "first_global_token_index": start_res["first_global_token_index"],
    }


# =====================================================================
# RENDER PROFILE REGISTRATION & COMPATIBILITY ENFORCEMENT
# =====================================================================


@transaction.atomic
def register_render_profile(
    *,
    corpus: QuranCorpus,
    code: str,
    version: str,
    display_name: str,
    reading_mode: str,
    script_variant: ScriptVariant,
    font_pack: AssetPack,
    rendering_engine: str,
    algorithm_version: str,
    layout_version: MushafLayoutVersion | None = None,
    surah_header_pack: AssetPack | None = None,
    juz_header_pack: AssetPack | None = None,
    renderer_config: dict | None = None,
    is_private_research_only: bool = False,
    activate: bool = True,
) -> RenderProfile:
    """Create or fetch an immutable validated RenderProfile with strict compatibility checks."""
    existing = RenderProfile.objects.filter(corpus=corpus, code=code, version=version).first()
    if existing is not None:
        return existing

    # Verify compatibility before constructing
    if not ScriptFontCompatibility.objects.filter(
        script_variant=script_variant,
        font_pack=font_pack,
        compatibility_status="compatible",
        cmap_coverage_passed=True,
        missing_codepoints_count=0,
    ).exists():
        raise RenderProfileError(
            f"Refusing RenderProfile '{code}@{version}': font pack '{font_pack}' is not verified "
            f"compatible (0 missing codepoints) with ScriptVariant '{script_variant}'."
        )

    if reading_mode == "printed_fixed_page":
        if layout_version is None or layout_version.validation_status != "validated":
            raise RenderProfileError(
                f"Printed RenderProfile '{code}@{version}' requires a validated MushafLayoutVersion."
            )
    elif layout_version is not None:
        raise RenderProfileError(
            f"Flexible RenderProfile '{code}@{version}' must NOT bind a fixed MushafLayoutVersion."
        )

    required_assets = [
        {"role": "primary_font", "pack_code": font_pack.code, "version": font_pack.version, "manifest_sha256": font_pack.manifest_sha256}
    ]
    if surah_header_pack is not None:
        required_assets.append({
            "role": "surah_header_font",
            "pack_code": surah_header_pack.code,
            "version": surah_header_pack.version,
            "manifest_sha256": surah_header_pack.manifest_sha256,
        })
    if juz_header_pack is not None:
        required_assets.append({
            "role": "juz_header_font",
            "pack_code": juz_header_pack.code,
            "version": juz_header_pack.version,
            "manifest_sha256": juz_header_pack.manifest_sha256,
        })

    dist_eligible = (
        not is_private_research_only
        and script_variant.distribution_eligible
        and font_pack.distribution_approved
        and (layout_version is None or layout_version.distribution_eligible)
        and (surah_header_pack is None or surah_header_pack.distribution_approved)
        and (juz_header_pack is None or juz_header_pack.distribution_approved)
    )

    try:
        profile = RenderProfile(
            corpus=corpus,
            code=code,
            version=version,
            display_name=display_name,
            reading_mode=reading_mode,
            script_variant=script_variant,
            layout_version=layout_version,
            font_pack=font_pack,
            surah_header_pack=surah_header_pack,
            juz_header_pack=juz_header_pack,
            rendering_engine=rendering_engine,
            algorithm_version=algorithm_version,
            required_assets_json=required_assets,
            renderer_config_json=renderer_config or {},
            is_private_research_only=is_private_research_only,
            distribution_eligible=dist_eligible,
            validation_status="staged",
            is_active=False,
        )
        profile.save()
    except ValidationError as exc:
        raise RenderProfileError(str(exc)) from exc

    snapshot = profile.build_inputs_snapshot()
    profile.profile_sha256 = canonical_json_sha256(snapshot)
    profile.validation_status = "validated"
    if activate:
        RenderProfile.objects.filter(corpus=corpus, code=code, is_active=True).exclude(pk=profile.pk).update(
            is_active=False
        )
        profile.is_active = True
    profile.save()
    return profile


@transaction.atomic
def register_default_render_profiles(
    corpus: QuranCorpus,
    layout_version: MushafLayoutVersion | None = None,
    *,
    profile_version: str = "2026.12.10-v1",
    activate: bool = True,
) -> dict:
    """Register the three authoritative Phase 4 RenderProfiles (Advanced DK V2, Flexible Unicode, QPC V2 Research)."""
    if layout_version is None:
        layout_version = resolve_layout_version(corpus)

    sv_dk = ScriptVariant.objects.filter(corpus=corpus, code="digital_khatt_v2", is_active=True).first()
    sv_hafs = ScriptVariant.objects.filter(corpus=corpus, code="qpc_hafs", is_active=True).first()
    sv_qpc = ScriptVariant.objects.filter(corpus=corpus, code="qpc_v2_glyph", is_active=True).first()

    fp_dk = AssetPack.objects.filter(code="font-digital-khatt-v2").order_by("-id").first()
    fp_hafs = AssetPack.objects.filter(code="font-qpc-hafs-uthmanic").order_by("-id").first()
    fp_qpc = AssetPack.objects.filter(code="font-qpc-v2-604-woff2").order_by("-id").first()
    hp_surah = AssetPack.objects.filter(code="header-surah-name-ccby").order_by("-id").first()
    hp_juz = AssetPack.objects.filter(code="header-juz-name-ccby").order_by("-id").first()

    missing = []
    for name, obj in (
        ("ScriptVariant:digital_khatt_v2", sv_dk),
        ("ScriptVariant:qpc_hafs", sv_hafs),
        ("AssetPack:font-digital-khatt-v2", fp_dk),
        ("AssetPack:font-qpc-hafs-uthmanic", fp_hafs),
    ):
        if obj is None:
            missing.append(name)
    if missing:
        raise RenderProfileError(f"Cannot register default RenderProfiles; missing prerequisites: {', '.join(missing)}")

    created_or_found = []

    p_dk = register_render_profile(
        corpus=corpus,
        code="madani-1421h-dk-v2",
        version=profile_version,
        display_name="Advanced Digital Khatt V2 (1421H 15-Line Printed Mushaf)",
        reading_mode="printed_fixed_page",
        script_variant=sv_dk,
        layout_version=layout_version,
        font_pack=fp_dk,
        surah_header_pack=hp_surah,
        juz_header_pack=hp_juz,
        rendering_engine="dk_opentype_jalt_basm",
        algorithm_version="dk-ot-v2.0",
        renderer_config={
            "opentype_features": {
                "basmallah": ["basm"],
                "safe_expansion": ["jalt"],
                "forbidden_in_stock_harfbuzz": ["shr1", "shr2", "shrr"],
            },
            "dense_line_strategy": "proportional_scale_fit",
            "wasm_required": False,
            "surah_1_header_fallback": "styled_unicode_banner",
            "excluded_assets": ["QCF_SurahHeader_COLOR-Regular"],
            "canonical_copy_script": "qpc_hafs",
            "fallback_reading_profile": "flexible-unicode-qpc-hafs",
        },
        is_private_research_only=False,
        activate=activate,
    )
    created_or_found.append(p_dk)

    p_flex = register_render_profile(
        corpus=corpus,
        code="flexible-unicode-qpc-hafs",
        version=profile_version,
        display_name="Flexible Unicode Reader (KFGQPC Hafs Responsive Flow)",
        reading_mode="flexible_reflow",
        script_variant=sv_hafs,
        layout_version=None,
        font_pack=fp_hafs,
        surah_header_pack=hp_surah,
        juz_header_pack=hp_juz,
        rendering_engine="flexible_unicode_flow",
        algorithm_version="flex-unicode-v1.0",
        renderer_config={
            "natural_arabic_flow": True,
            "adjustable_font_scale": [85, 100, 115, 130, 150],
            "surah_1_header_fallback": "styled_unicode_banner",
            "excluded_assets": ["QCF_SurahHeader_COLOR-Regular"],
            "canonical_copy_script": "qpc_hafs",
        },
        is_private_research_only=False,
        activate=activate,
    )
    created_or_found.append(p_flex)

    if sv_qpc is not None and fp_qpc is not None and ScriptFontCompatibility.objects.filter(
        script_variant=sv_qpc,
        font_pack=fp_qpc,
        compatibility_status="compatible",
        missing_codepoints_count=0,
    ).exists():
        p_qpc = register_render_profile(
            corpus=corpus,
            code="madani-1421h-qpc-v2-research",
            version=profile_version,
            display_name="QPC V2 Page-Font Glyph Renderer (Private Research Comparison Only)",
            reading_mode="printed_fixed_page",
            script_variant=sv_qpc,
            layout_version=layout_version,
            font_pack=fp_qpc,
            surah_header_pack=hp_surah,
            juz_header_pack=hp_juz,
            rendering_engine="qpc_v2_page_font_research",
            algorithm_version="qpc-v2-research-v1.0",
            renderer_config={
                "page_specific_font_strict_match": True,
                "reject_mismatched_page_font": True,
                "canonical_copy_script": "qpc_hafs",
                "never_expose_glyph_codes_as_copy_or_search": True,
                "surah_1_header_fallback": "styled_unicode_banner",
                "excluded_assets": ["QCF_SurahHeader_COLOR-Regular"],
                "distribution_gate": "BLOCKED_PENDING_KFGQPC_CLEARANCE",
            },
            is_private_research_only=True,
            activate=activate,
        )
        created_or_found.append(p_qpc)

    return {
        "status": "PASS",
        "registered_count": len(created_or_found),
        "profiles": [
            {
                "code": p.code,
                "version": p.version,
                "reading_mode": p.reading_mode,
                "rendering_engine": p.rendering_engine,
                "algorithm_version": p.algorithm_version,
                "script_code": p.script_variant.code,
                "layout_version": p.layout_version.version if p.layout_version_id else None,
                "font_pack": str(p.font_pack),
                "is_private_research_only": p.is_private_research_only,
                "distribution_eligible": p.distribution_eligible,
                "profile_sha256": p.profile_sha256,
            }
            for p in created_or_found
        ],
    }
