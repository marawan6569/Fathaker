"""Deterministic, byte-faithful Quran script ingestion, validation, and comparison services."""

from __future__ import annotations

import hashlib
import json
import re
import time
import unicodedata
from collections import Counter, defaultdict
from dataclasses import dataclass
from pathlib import Path

from django.db import transaction

from ..exceptions import ScriptImportError, ScriptIntegrityError, SourceVersionConflictError
from ..models import (
    Ayah,
    QuranCorpus,
    QuranToken,
    RawSourceRecord,
    ScriptVariant,
    SourceImportBatch,
    SourceResource,
    SourceVersion,
    TokenScriptText,
    canonical_json_sha256,
)
from .importer import ResolvedSourceFile, _load_json_dict, _require_int, _resolve_resource_file
from .registry import (
    DIGITAL_KHATT_V2_AYAH_SPEC,
    PHASE2_SCRIPT_SPEC_MAP,
    PHASE2_SCRIPT_SPECS,
    ResourceSpec,
    ScriptResourceSpec,
    sha256_file,
)

COMBINING_HAMZA_ABOVE = "\u0654"
COMBINING_HAMZA_BELOW = "\u0655"
NFD_HAMZA_SEQUENCES = (
    "\u0627\u0654",  # ا + ٔ
    "\u0627\u0655",  # ا + ٕ
    "\u0648\u0654",  # و + ٔ
    "\u064a\u0654",  # ي + ٔ
    "\u0649\u0654",  # ى + ٔ
)
PUA_START = 0xE000
PUA_END = 0xF8FF
PRES_FORM_A_START = 0xFB50
PRES_FORM_A_END = 0xFDFF
PAUSE_MARKS = frozenset("\u06d6\u06d7\u06d8\u06d9\u06da\u06db\u06dc")


def _compute_ordered_script_digest(rows_iter) -> str:
    """Compute an independent deterministic SHA-256 over ordered token script tuples.

    Each item must be `(global_token_index: int, location: str, token_kind: str, text_raw: str)`.
    Preserves exact Unicode code points without normalization.
    """
    hasher = hashlib.sha256()
    for global_idx, location, token_kind, text_raw in rows_iter:
        line = json.dumps(
            [global_idx, location, token_kind, text_raw],
            ensure_ascii=False,
            separators=(",", ":"),
        )
        hasher.update(line.encode("utf-8"))
        hasher.update(b"\n")
    return hasher.hexdigest()


def _resolve_script_source(
    spec: ResourceSpec,
    *,
    qul_root: Path | None = None,
    source_file: Path | None = None,
    version_label: str | None = None,
) -> tuple[ResolvedSourceFile, str]:
    """Resolve script source file from either qul_root or an explicit override path."""
    effective_label = version_label or spec.version_label
    if source_file is not None:
        resolved_path = Path(source_file).expanduser().resolve(strict=True)
        extracted_sha = sha256_file(resolved_path)
        return (
            ResolvedSourceFile(
                spec=spec,
                extracted_path=resolved_path,
                extracted_sha256=extracted_sha,
                archive_path=None,
                archive_sha256=extracted_sha,
                archive_filename=resolved_path.name,
                extracted_filename=resolved_path.name,
            ),
            effective_label,
        )
    if qul_root is None:
        raise ScriptImportError("Either qul_root or source_file must be provided.")
    rf = _resolve_resource_file(qul_root, spec)
    return rf, effective_label


def _get_or_create_script_source_version(
    rf: ResolvedSourceFile,
    version_label: str,
) -> tuple[SourceResource, SourceVersion, bool]:
    spec = rf.spec
    resource, _ = SourceResource.objects.get_or_create(
        code=spec.code,
        defaults={
            "provider": spec.provider,
            "display_name": spec.display_name,
            "official_url": spec.official_url,
            "resource_kind": spec.resource_kind,
            "default_authors": spec.original_authors,
        },
    )

    existing_by_sha = SourceVersion.objects.filter(
        resource=resource,
        archive_sha256=rf.archive_sha256,
    ).first()
    if existing_by_sha is not None:
        return resource, existing_by_sha, False

    label_collision = SourceVersion.objects.filter(
        resource=resource,
        version_label=version_label,
    ).first()
    if label_collision is not None:
        raise SourceVersionConflictError(
            f"SourceResource '{resource.code}' already has version_label '{version_label}' "
            f"with different archive_sha256 ({label_collision.archive_sha256} != {rf.archive_sha256}). "
            "Pass a distinct --version-label for a genuinely new upstream snapshot."
        )

    sv = SourceVersion.objects.create(
        resource=resource,
        version_label=version_label,
        upstream_updated_on=spec.upstream_updated_on,
        archive_filename=rf.archive_filename,
        archive_sha256=rf.archive_sha256,
        extracted_filename=rf.extracted_filename,
        extracted_sha256=rf.extracted_sha256,
        original_authors=spec.original_authors,
        required_attribution=spec.required_attribution,
        copyright_notice=spec.copyright_notice,
        license_name=spec.license_name,
        license_url=spec.license_url,
        upstream_licence_field=spec.upstream_licence_field,
        license_evidence=spec.license_evidence,
        rights_status=spec.rights_status,
        rights_cleared=spec.rights_cleared,
    )
    return resource, sv, True


def _compute_unicode_diagnostics(
    ordered_rows: list[tuple[int, str, str, str]],
) -> dict:
    """Measure exact character lengths, internal spaces, decomposed hamzas, and PUA codepoints."""
    max_chars = 0
    max_bytes = 0
    longest_loc = ""
    nfc_diffs = 0
    nfkc_diffs = 0
    internal_space_total = 0
    internal_space_categories: Counter[str] = Counter()
    combining_hamza_above = 0
    combining_hamza_below = 0
    combining_hamza_tokens = 0
    nfd_hamza_seq_occurrences = 0
    nfd_hamza_tokens = 0
    cgj_occurrences = 0
    unique_codepoints: set[int] = set()
    pua_codepoints: set[int] = set()
    pres_form_glyph_codepoints: set[int] = set()
    token_37_130_3 = None
    end_marker_with_ornament = 0
    end_marker_total = 0

    for _, location, token_kind, text_raw in ordered_rows:
        clen = len(text_raw)
        blen = len(text_raw.encode("utf-8"))
        if clen > max_chars:
            max_chars = clen
            longest_loc = location
        if blen > max_bytes:
            max_bytes = blen
        if unicodedata.normalize("NFC", text_raw) != text_raw:
            nfc_diffs += 1
        if unicodedata.normalize("NFKC", text_raw) != text_raw:
            nfkc_diffs += 1
        if " " in text_raw:
            internal_space_total += 1
            if "\u06de" in text_raw:
                internal_space_categories["rub_mark_with_space"] += 1
            elif any(ch in PAUSE_MARKS for ch in text_raw):
                internal_space_categories["pause_sign_with_space"] += 1
            elif "\u06e9" in text_raw:
                internal_space_categories["sajda_mark_with_space"] += 1
            else:
                internal_space_categories["lexical_internal_space"] += 1

        c_above = text_raw.count(COMBINING_HAMZA_ABOVE)
        c_below = text_raw.count(COMBINING_HAMZA_BELOW)
        if c_above or c_below:
            combining_hamza_above += c_above
            combining_hamza_below += c_below
            combining_hamza_tokens += 1

        seq_hits = sum(text_raw.count(seq) for seq in NFD_HAMZA_SEQUENCES)
        if seq_hits:
            nfd_hamza_seq_occurrences += seq_hits
            nfd_hamza_tokens += 1

        if "\u034f" in text_raw:
            cgj_occurrences += text_raw.count("\u034f")

        if location == "37:130:3":
            token_37_130_3 = text_raw

        if token_kind == "end_marker":
            end_marker_total += 1
            if "\u06dd" in text_raw:
                end_marker_with_ornament += 1

        for ch in text_raw:
            cp = ord(ch)
            unique_codepoints.add(cp)
            if PUA_START <= cp <= PUA_END:
                pua_codepoints.add(cp)
            if PRES_FORM_A_START <= cp <= PRES_FORM_A_END:
                pres_form_glyph_codepoints.add(cp)

    return {
        "max_char_length": max_chars,
        "max_utf8_bytes": max_bytes,
        "longest_token_location": longest_loc,
        "nfc_diff_tokens": nfc_diffs,
        "nfkc_diff_tokens": nfkc_diffs,
        "internal_space_tokens": internal_space_total,
        "internal_space_categories": dict(internal_space_categories),
        "combining_hamza_above_count": combining_hamza_above,
        "combining_hamza_below_count": combining_hamza_below,
        "combining_hamza_total_occurrences": combining_hamza_above + combining_hamza_below,
        "combining_hamza_tokens": combining_hamza_tokens,
        "nfd_hamza_sequence_occurrences": nfd_hamza_seq_occurrences,
        "nfd_hamza_tokens": nfd_hamza_tokens,
        "cgj_u034f_occurrences": cgj_occurrences,
        "unique_codepoints_count": len(unique_codepoints),
        "pua_codepoints_count": len(pua_codepoints),
        "presentation_form_glyph_codepoints_count": len(pres_form_glyph_codepoints),
        "end_markers_total": end_marker_total,
        "end_markers_with_u06dd": end_marker_with_ornament,
        "token_37_130_3_text": token_37_130_3,
    }


def _parse_wbw_script_json(
    path: Path,
    script_code: str,
    corpus: QuranCorpus,
    *,
    strict_expected_counts: bool = True,
) -> dict:
    """Parse and exhaustively verify a WBW JSON dataset against canonical QuranTokens."""
    raw_data = _load_json_dict(path, script_code)

    canonical_tokens = list(
        QuranToken.objects.filter(corpus=corpus)
        .select_related("ayah")
        .order_by("global_token_index")
        .values(
            "id",
            "global_token_index",
            "location",
            "token_kind",
            "position_in_ayah",
            "ayah__verse_key",
            "ayah__surah__surah_number",
            "ayah__number_in_surah",
        )
    )
    if not canonical_tokens:
        raise ScriptImportError(
            f"Corpus '{corpus.code}' has no canonical QuranToken rows. Run import_quran_foundation first."
        )

    canonical_by_loc = {t["location"]: t for t in canonical_tokens}
    canonical_by_global_idx = {t["global_token_index"]: t for t in canonical_tokens}

    seen_locations: set[str] = set()
    seen_global_indices: set[int] = set()
    parsed_by_global_idx: dict[int, tuple[int, int, str, str, str]] = {}

    for key, row in raw_data.items():
        if not isinstance(row, dict):
            raise ScriptImportError(f"Malformed script entry '{key}' in '{script_code}'.")
        global_idx = _require_int(row, "id", f"{script_code}[{key}]")
        surah_num = _require_int(row, "surah", f"{script_code}[{key}]")
        ayah_num = _require_int(row, "ayah", f"{script_code}[{key}]")
        word_pos = _require_int(row, "word", f"{script_code}[{key}]")
        location = str(row.get("location", "")).strip()
        expected_loc = f"{surah_num}:{ayah_num}:{word_pos}"
        if location != expected_loc:
            raise ScriptImportError(
                f"Script '{script_code}' row id={global_idx} location '{location}' != '{expected_loc}'."
            )

        if "text" not in row or not isinstance(row["text"], str):
            raise ScriptImportError(
                f"Script '{script_code}' token '{location}' missing string 'text' field."
            )
        # Preserve EXACT source string: NO .strip(), NO NFC/NFKC, NO whitespace splitting!
        text_raw = row["text"]
        if not text_raw:
            raise ScriptImportError(f"Script '{script_code}' token '{location}' has empty text.")
        if len(text_raw) > TokenScriptText.MAX_TEXT_LENGTH:
            raise ScriptImportError(
                f"Script '{script_code}' token '{location}' length {len(text_raw)} exceeds "
                f"TokenScriptText.MAX_TEXT_LENGTH ({TokenScriptText.MAX_TEXT_LENGTH}); refusing to truncate."
            )

        if location in seen_locations or global_idx in seen_global_indices:
            raise ScriptImportError(
                f"Duplicate token identity in '{script_code}': location='{location}', id={global_idx}."
            )
        seen_locations.add(location)
        seen_global_indices.add(global_idx)

        canon = canonical_by_loc.get(location)
        if canon is None:
            raise ScriptImportError(
                f"Unexpected token identity in '{script_code}': location='{location}' not in corpus '{corpus.code}'."
            )
        if (
            canon["global_token_index"] != global_idx
            or canon["ayah__surah__surah_number"] != surah_num
            or canon["ayah__number_in_surah"] != ayah_num
            or canon["position_in_ayah"] != word_pos
        ):
            raise ScriptImportError(
                f"Canonical token identity mismatch in '{script_code}' at '{location}': "
                f"source id={global_idx} vs canonical id={canon['global_token_index']}."
            )
        parsed_by_global_idx[global_idx] = (
            canon["id"],
            global_idx,
            location,
            canon["token_kind"],
            text_raw,
        )

    missing_indices = set(canonical_by_global_idx.keys()) - seen_global_indices
    if missing_indices:
        sample = sorted(canonical_by_global_idx[idx]["location"] for idx in list(missing_indices)[:5])
        raise ScriptImportError(
            f"Script '{script_code}' is missing {len(missing_indices)} canonical token(s), e.g. {sample}."
        )

    ordered_entries = [parsed_by_global_idx[t["global_token_index"]] for t in canonical_tokens]
    ordered_tuples = [(idx, loc, kind, txt) for (_, idx, loc, kind, txt) in ordered_entries]

    if strict_expected_counts:
        if len(ordered_entries) != corpus.expected_token_count:
            raise ScriptImportError(
                f"Script '{script_code}' expected {corpus.expected_token_count} tokens, found {len(ordered_entries)}."
            )

    content_sha256 = _compute_ordered_script_digest(ordered_tuples)
    diagnostics = _compute_unicode_diagnostics(ordered_tuples)

    return {
        "ordered_entries": ordered_entries,
        "content_sha256": content_sha256,
        "diagnostics": diagnostics,
    }


def validate_script_variant_integrity(
    script_variant: ScriptVariant,
    *,
    source_json_path: Path | None = None,
    strict_expected_counts: bool = True,
) -> dict:
    """Exhaustively validate every TokenScriptText row of a ScriptVariant against canonical tokens and source."""
    started = time.perf_counter()
    errors: list[dict] = []

    def record_error(code: str, message: str, detail: dict | None = None) -> None:
        errors.append({"code": code, "message": message, "detail": detail or {}})

    corpus = script_variant.corpus
    canonical_tokens = list(
        QuranToken.objects.filter(corpus=corpus)
        .order_by("global_token_index")
        .values("id", "global_token_index", "location", "token_kind", "ayah_id", "ayah__surah_id")
    )
    canonical_by_id = {t["id"]: t for t in canonical_tokens}
    canonical_surah_ids = {t["ayah__surah_id"] for t in canonical_tokens}
    canonical_ayah_ids = {t["ayah_id"] for t in canonical_tokens}

    stored_rows = list(
        TokenScriptText.objects.filter(script_variant=script_variant)
        .select_related("token", "token__ayah")
        .order_by("token__global_token_index", "id")
        .values(
            "id",
            "token_id",
            "token__corpus_id",
            "token__ayah_id",
            "token__ayah__surah_id",
            "token__global_token_index",
            "token__location",
            "token__token_kind",
            "text_raw",
        )
    )

    stored_token_ids: set[int] = set()
    duplicate_token_ids: list[int] = []
    cross_corpus_rows: list[int] = []
    unexpected_token_ids: list[int] = []
    empty_text_rows: list[int] = []
    covered_surahs: set[int] = set()
    covered_ayahs: set[int] = set()
    semantic_count = 0
    end_marker_count = 0
    ordered_stored_tuples: list[tuple[int, str, str, str]] = []

    for row in stored_rows:
        tid = row["token_id"]
        if tid in stored_token_ids:
            duplicate_token_ids.append(tid)
        stored_token_ids.add(tid)

        if row["token__corpus_id"] != corpus.id:
            cross_corpus_rows.append(row["id"])
        if tid not in canonical_by_id:
            unexpected_token_ids.append(tid)
        if not row["text_raw"]:
            empty_text_rows.append(row["id"])

        covered_surahs.add(row["token__ayah__surah_id"])
        covered_ayahs.add(row["token__ayah_id"])
        if row["token__token_kind"] == "word":
            semantic_count += 1
        elif row["token__token_kind"] == "end_marker":
            end_marker_count += 1

        ordered_stored_tuples.append(
            (
                row["token__global_token_index"],
                row["token__location"],
                row["token__token_kind"],
                row["text_raw"],
            )
        )

    missing_token_ids = set(canonical_by_id.keys()) - stored_token_ids

    if duplicate_token_ids:
        record_error(
            "DUPLICATE_TOKEN_MAPPINGS",
            f"Found {len(duplicate_token_ids)} duplicate TokenScriptText mappings.",
            {"sample_token_ids": duplicate_token_ids[:10]},
        )
    if cross_corpus_rows:
        record_error(
            "CROSS_CORPUS_TOKEN_MAPPING",
            f"Found {len(cross_corpus_rows)} TokenScriptText row(s) linked to another corpus.",
            {"sample_row_ids": cross_corpus_rows[:10]},
        )
    if unexpected_token_ids:
        record_error(
            "UNEXPECTED_TOKEN_IDENTITIES",
            f"Found {len(unexpected_token_ids)} unexpected token ID(s) not belonging to corpus '{corpus.code}'.",
            {"sample_token_ids": unexpected_token_ids[:10]},
        )
    if missing_token_ids:
        sample_locs = [canonical_by_id[tid]["location"] for tid in list(missing_token_ids)[:10]]
        record_error(
            "MISSING_CANONICAL_TOKENS",
            f"Missing {len(missing_token_ids)} canonical token mapping(s) in '{script_variant}'.",
            {"sample_locations": sample_locs},
        )
    if empty_text_rows:
        record_error(
            "EMPTY_SCRIPT_TEXT",
            f"Found {len(empty_text_rows)} empty TokenScriptText.text_raw row(s).",
        )

    if strict_expected_counts:
        if len(covered_surahs) != corpus.expected_surah_count:
            record_error(
                "SURAH_COVERAGE_MISMATCH",
                f"Expected {corpus.expected_surah_count} covered surahs, found {len(covered_surahs)}.",
            )
        if len(covered_ayahs) != corpus.expected_ayah_count:
            record_error(
                "AYAH_COVERAGE_MISMATCH",
                f"Expected {corpus.expected_ayah_count} covered ayahs, found {len(covered_ayahs)}.",
            )
        if len(stored_rows) != corpus.expected_token_count:
            record_error(
                "TOKEN_REPRESENTATION_COUNT_MISMATCH",
                f"Expected {corpus.expected_token_count} token representations, found {len(stored_rows)}.",
            )
        if semantic_count != corpus.expected_semantic_word_count:
            record_error(
                "SEMANTIC_TOKEN_COUNT_MISMATCH",
                f"Expected {corpus.expected_semantic_word_count} semantic tokens, found {semantic_count}.",
            )
        if end_marker_count != corpus.expected_ayah_count:
            record_error(
                "END_MARKER_COUNT_MISMATCH",
                f"Expected {corpus.expected_ayah_count} end-marker representations, found {end_marker_count}.",
            )

    # Verify ordering matches canonical global_token_index 1..N
    expected_indices = [t["global_token_index"] for t in canonical_tokens]
    stored_indices = [item[0] for item in ordered_stored_tuples]
    if stored_indices != expected_indices:
        record_error(
            "TOKEN_ORDER_MISMATCH",
            "Stored TokenScriptText ordering does not match canonical global_token_index sequence.",
        )

    # Verify non-semantic page-font-dependent glyph isolation invariant (enforced by explicit encoding_kind!)
    if script_variant.is_page_font_glyph:
        if script_variant.is_canonical_copy_text or script_variant.is_searchable_text:
            record_error(
                "NON_SEMANTIC_GLYPH_EXPOSED_AS_COPY_OR_SEARCH",
                "Page-font-dependent glyph script cannot be marked copyable or searchable.",
            )
        if script_variant.distribution_eligible:
            record_error(
                "NON_SEMANTIC_GLYPH_DISTRIBUTION_GATE_VIOLATION",
                "Page-font-dependent glyph script must remain distribution_eligible=False while rights are unresolved.",
            )

    stored_content_sha256 = _compute_ordered_script_digest(ordered_stored_tuples)
    if script_variant.content_sha256 and script_variant.content_sha256 != stored_content_sha256:
        record_error(
            "CONTENT_DIGEST_MISMATCH",
            f"Stored content_sha256 ({script_variant.content_sha256}) != recomputed ({stored_content_sha256}).",
        )

    diagnostics = _compute_unicode_diagnostics(ordered_stored_tuples)

    # Independent byte-for-byte comparison against decoded source JSON file when supplied
    source_comparison = None
    if source_json_path is not None:
        parsed_source = _parse_wbw_script_json(
            Path(source_json_path),
            script_variant.code,
            corpus,
            strict_expected_counts=strict_expected_counts,
        )
        source_tuples = [
            (idx, loc, kind, txt)
            for (_, idx, loc, kind, txt) in parsed_source["ordered_entries"]
        ]
        source_sha = parsed_source["content_sha256"]
        mismatches = []
        for s_item, d_item in zip(source_tuples, ordered_stored_tuples):
            if s_item != d_item:
                if len(mismatches) < 25:
                    mismatches.append({
                        "source_location": s_item[1],
                        "stored_location": d_item[1],
                        "source_text": s_item[3],
                        "stored_text": d_item[3],
                    })
        exact_equal = (len(source_tuples) == len(ordered_stored_tuples)) and (len(mismatches) == 0)
        digest_match = source_sha == stored_content_sha256
        if not exact_equal or not digest_match:
            record_error(
                "SOURCE_VS_STORED_MISMATCH",
                f"Decoded source strings differ from stored DB rows ({len(mismatches)} sample mismatch(es)).",
                {"sample_mismatches": mismatches[:10]},
            )
        source_comparison = {
            "source_path": str(Path(source_json_path).expanduser().resolve()),
            "source_tokens_checked": len(source_tuples),
            "source_content_sha256": source_sha,
            "stored_content_sha256": stored_content_sha256,
            "exact_token_equality": exact_equal,
            "digest_match": digest_match,
            "mismatch_count": len(mismatches),
        }

    elapsed_ms = round((time.perf_counter() - started) * 1000.0, 2)
    return {
        "status": "PASS" if not errors else "FAIL",
        "script_code": script_variant.code,
        "script_version": script_variant.version,
        "script_variant_id": script_variant.id,
        "corpus_code": corpus.code,
        "encoding_kind": script_variant.encoding_kind,
        "unicode_policy": script_variant.unicode_policy,
        "distribution_eligible": script_variant.distribution_eligible,
        "duration_ms": elapsed_ms,
        "stored_content_sha256": stored_content_sha256,
        "counts": {
            "surahs_covered": len(covered_surahs),
            "surahs_expected": len(canonical_surah_ids),
            "ayahs_covered": len(covered_ayahs),
            "ayahs_expected": len(canonical_ayah_ids),
            "tokens_total": len(stored_rows),
            "semantic_words": semantic_count,
            "end_markers": end_marker_count,
            "missing_tokens": len(missing_token_ids),
            "unexpected_tokens": len(unexpected_token_ids),
            "duplicate_mappings": len(duplicate_token_ids),
            "cross_corpus_rows": len(cross_corpus_rows),
        },
        "unicode_diagnostics": diagnostics,
        "source_comparison": source_comparison,
        "error_count": len(errors),
        "errors": errors,
    }


def assert_script_variant_integrity(
    script_variant: ScriptVariant,
    *,
    source_json_path: Path | None = None,
    strict_expected_counts: bool = True,
) -> dict:
    report = validate_script_variant_integrity(
        script_variant,
        source_json_path=source_json_path,
        strict_expected_counts=strict_expected_counts,
    )
    if report["status"] != "PASS":
        preview = "; ".join(f"{e['code']}: {e['message']}" for e in report["errors"][:5])
        raise ScriptIntegrityError(
            f"ScriptVariant '{script_variant}' failed integrity validation "
            f"({report['error_count']} error(s)): {preview}"
        )
    return report


def import_script_variant(
    script_code: str,
    *,
    qul_root: Path | None = None,
    source_file: Path | None = None,
    corpus_code: str = "hafs-asim-kufi",
    version_label: str | None = None,
    imported_by: str = "cli",
    activate: bool = True,
    strict_expected_counts: bool = True,
) -> dict:
    """Deterministically import one immutable ScriptVariant version in an atomic transaction."""
    total_started = time.perf_counter()
    if script_code not in PHASE2_SCRIPT_SPEC_MAP:
        raise ScriptImportError(
            f"Unknown script code '{script_code}'. Expected one of: {', '.join(PHASE2_SCRIPT_SPEC_MAP)}."
        )
    script_spec: ScriptResourceSpec = PHASE2_SCRIPT_SPEC_MAP[script_code]
    corpus = QuranCorpus.objects.filter(code=corpus_code).first()
    if corpus is None:
        raise ScriptImportError(
            f"QuranCorpus '{corpus_code}' does not exist. Run import_quran_foundation first."
        )

    stage_started = time.perf_counter()
    rf, effective_version = _resolve_script_source(
        script_spec.resource_spec,
        qul_root=qul_root,
        source_file=source_file,
        version_label=version_label,
    )
    parsed = _parse_wbw_script_json(
        rf.extracted_path,
        script_code,
        corpus,
        strict_expected_counts=strict_expected_counts,
    )
    stage_ms = round((time.perf_counter() - stage_started) * 1000.0, 2)

    persist_started = time.perf_counter()
    with transaction.atomic():
        _, sv, sv_created = _get_or_create_script_source_version(rf, effective_version)

        # Idempotent repeat-import check: exact (corpus, code, source_version) already imported!
        existing = ScriptVariant.objects.filter(
            corpus=corpus,
            code=script_code,
            source_version=sv,
        ).first()
        if existing is not None:
            validation_report = assert_script_variant_integrity(
                existing,
                source_json_path=rf.extracted_path,
                strict_expected_counts=strict_expected_counts,
            )
            total_ms = round((time.perf_counter() - total_started) * 1000.0, 2)
            return {
                "status": "PASS",
                "action": "noop_idempotent",
                "script_code": existing.code,
                "script_version": existing.version,
                "script_variant_id": existing.id,
                "corpus_code": corpus.code,
                "source_version_created": sv_created,
                "content_sha256": existing.content_sha256,
                "stage_ms": stage_ms,
                "persist_ms": round((time.perf_counter() - persist_started) * 1000.0, 2),
                "total_ms": total_ms,
                "validation": validation_report,
            }

        # Version label collision with a different SourceVersion
        if ScriptVariant.objects.filter(corpus=corpus, code=script_code, version=effective_version).exists():
            raise SourceVersionConflictError(
                f"ScriptVariant '{script_code}@{effective_version}' already exists for corpus '{corpus.code}' "
                "with a different SourceVersion. Provide a distinct --version-label."
            )

        run_fingerprint = canonical_json_sha256({
            "corpus_code": corpus.code,
            "script_code": script_code,
            "version": effective_version,
            "archive_sha256": rf.archive_sha256,
            "extracted_sha256": rf.extracted_sha256,
        })[:16]
        run_id = f"script-{script_code}-{run_fingerprint}"
        batch_slug = f"{run_id}-batch"[:100]

        batch, _ = SourceImportBatch.objects.get_or_create(
            slug=batch_slug,
            defaults={
                "run_id": run_id,
                "source_version": sv,
                "importer_name": "import_quran_scripts",
                "status": "staged",
                "imported_by": imported_by,
            },
        )

        # Create ScriptVariant as staged first, insert all TokenScriptText rows, then validate and lock!
        if activate:
            ScriptVariant.objects.filter(corpus=corpus, code=script_code, is_active=True).update(
                is_active=False
            )

        variant = ScriptVariant.objects.create(
            corpus=corpus,
            code=script_code,
            version=effective_version,
            source_version=sv,
            import_batch=batch,
            display_name=script_spec.display_name,
            encoding_kind=script_spec.encoding_kind,
            unicode_policy=script_spec.unicode_policy,
            token_join_separator=script_spec.token_join_separator,
            end_marker_has_ornament=script_spec.end_marker_has_ornament,
            is_canonical_copy_text=script_spec.is_canonical_copy_text,
            is_searchable_text=script_spec.is_searchable_text,
            validation_status="staged",
            distribution_eligible=bool(sv.rights_cleared and not script_spec.private_research_only),
            is_active=activate,
            token_count=len(parsed["ordered_entries"]),
            content_sha256=parsed["content_sha256"],
        )

        # Bulk-insert all 83,668 exact token strings without touching or normalizing any code point
        tst_objs = [
            TokenScriptText(
                script_variant=variant,
                token_id=token_id,
                text_raw=text_raw,
            )
            for (token_id, _, _, _, text_raw) in parsed["ordered_entries"]
        ]
        TokenScriptText.objects.bulk_create(tst_objs, batch_size=5000)

        # Record immutable RawSourceRecord manifest + Unicode preservation audit evidence
        manifest_payload = {
            "script_code": script_code,
            "script_version": effective_version,
            "resource_code": rf.spec.code,
            "archive_filename": rf.archive_filename,
            "archive_sha256": rf.archive_sha256,
            "extracted_filename": rf.extracted_filename,
            "extracted_sha256": rf.extracted_sha256,
            "content_sha256": parsed["content_sha256"],
            "unicode_diagnostics": parsed["diagnostics"],
            "ingestion_decision": script_spec.ingestion_decision_note,
        }
        RawSourceRecord.objects.create(
            import_batch=batch,
            record_kind="script_source_manifest",
            external_key=f"{script_code}@{effective_version}",
            payload_json=manifest_payload,
            raw_payload_sha256=canonical_json_sha256(manifest_payload),
            anomaly_flags=[],
        )

        # Exhaustive validation INSIDE the atomic transaction — rolls back everything on failure!
        validation_report = assert_script_variant_integrity(
            variant,
            source_json_path=rf.extracted_path,
            strict_expected_counts=strict_expected_counts,
        )

        variant.validation_status = "validated"
        variant.validation_report_json = validation_report
        variant.save(update_fields=["validation_status", "validation_report_json"])

        batch.status = "validated"
        batch.summary_counts = validation_report["counts"]
        batch.validation_errors = []
        batch.report_json = {
            "script_code": variant.code,
            "script_version": variant.version,
            "content_sha256": variant.content_sha256,
            "unicode_diagnostics": parsed["diagnostics"],
        }
        batch.save(update_fields=["status", "summary_counts", "validation_errors", "report_json"])

    persist_ms = round((time.perf_counter() - persist_started) * 1000.0, 2)
    total_ms = round((time.perf_counter() - total_started) * 1000.0, 2)
    return {
        "status": "PASS",
        "action": "imported",
        "script_code": variant.code,
        "script_version": variant.version,
        "script_variant_id": variant.id,
        "corpus_code": corpus.code,
        "source_version_created": sv_created,
        "content_sha256": variant.content_sha256,
        "stage_ms": stage_ms,
        "persist_ms": persist_ms,
        "total_ms": total_ms,
        "validation": validation_report,
    }


@transaction.atomic
def register_deferred_script_provenance(
    qul_root: Path,
    *,
    imported_by: str = "cli",
) -> dict:
    """Retain full QUL provenance for deferred scripts (uthmani WBW & DK V2 ayah-by-ayah) without duplicating rows."""
    qul_root = Path(qul_root).expanduser().resolve()
    registered: list[dict] = []

    uth_spec = PHASE2_SCRIPT_SPEC_MAP["uthmani"]
    targets = [
        (uth_spec.resource_spec, "deferred_script_decision", uth_spec.ingestion_decision_note),
        (
            DIGITAL_KHATT_V2_AYAH_SPEC,
            "comparison_evidence_source",
            "Retained as independent ayah-level comparison evidence against digital_khatt_v2 WBW assembly.",
        ),
    ]
    for spec, record_kind, decision_note in targets:
        rf = _resolve_resource_file(qul_root, spec)
        _, sv, created = _get_or_create_script_source_version(rf, spec.version_label)
        batch_slug = f"prov-{spec.code}-{rf.archive_sha256[:12]}"[:100]
        batch, b_created = SourceImportBatch.objects.get_or_create(
            slug=batch_slug,
            defaults={
                "run_id": batch_slug,
                "source_version": sv,
                "importer_name": "register_deferred_script_provenance",
                "status": "validated",
                "imported_by": imported_by,
                "summary_counts": {"rows_duplicated_into_token_script_text": 0},
                "report_json": {"decision": decision_note},
            },
        )
        if b_created:
            payload = {
                "resource_code": spec.code,
                "version_label": spec.version_label,
                "archive_sha256": rf.archive_sha256,
                "extracted_sha256": rf.extracted_sha256,
                "persisted_token_rows": 0,
                "decision": decision_note,
            }
            RawSourceRecord.objects.create(
                import_batch=batch,
                record_kind=record_kind,
                external_key=spec.code,
                payload_json=payload,
                raw_payload_sha256=canonical_json_sha256(payload),
                anomaly_flags=["provenance_only_not_duplicated"],
            )
            # Preserve exact 15:7 Digital Khatt ayah-by-ayah vs WBW discrepancy verbatim without mutating either source
            if spec.code == DIGITAL_KHATT_V2_AYAH_SPEC.code:
                aba_data = _load_json_dict(rf.extracted_path, spec.key)
                if "15:7" in aba_data:
                    discrepancy_payload = {
                        "verse_key": "15:7",
                        "ayah_by_ayah_resource_code": DIGITAL_KHATT_V2_AYAH_SPEC.code,
                        "ayah_by_ayah_version_label": DIGITAL_KHATT_V2_AYAH_SPEC.version_label,
                        "ayah_by_ayah_record": aba_data["15:7"],
                        "wbw_authoritative_resource_code": PHASE2_SCRIPT_SPEC_MAP["digital_khatt_v2"].resource_spec.code,
                        "wbw_authoritative_version_label": PHASE2_SCRIPT_SPEC_MAP["digital_khatt_v2"].resource_spec.version_label,
                        "observed_difference": (
                            "digital-khatt-v2-script-ayah-by-ayah (27 May 2025) encodes 'لَّوْمَا' without space, "
                            "whereas all four WBW scripts (28 May 2025: qpc_hafs, uthmani, digital_khatt_v2, qpc_v2_glyph) "
                            "encode two canonical tokens 15:7:1 ('لَّوْ') and 15:7:2 ('مَا'). "
                            "Token-based renderer and ayah assembly use the verified WBW lattice; neither source is mutated."
                        ),
                        "editorial_status": "recorded_for_phase4_visual_review",
                    }
                    RawSourceRecord.objects.create(
                        import_batch=batch,
                        record_kind="script_ayah_comparison_discrepancy",
                        external_key="15:7",
                        payload_json=discrepancy_payload,
                        raw_payload_sha256=canonical_json_sha256(discrepancy_payload),
                        anomaly_flags=[
                            "dk_ayah_vs_wbw_token_spacing_diff",
                            "unresolved_editorial_review_phase4",
                        ],
                    )
        registered.append({
            "resource_code": spec.code,
            "version_label": sv.version_label,
            "archive_sha256": sv.archive_sha256,
            "extracted_sha256": sv.extracted_sha256,
            "source_version_created": created,
            "persisted_token_rows": 0,
            "decision": decision_note,
        })
    return {"status": "PASS", "retained_provenance": registered}


def compare_digital_khatt_ayah_by_ayah(
    script_variant: ScriptVariant,
    ayah_json_path: Path,
) -> dict:
    """Compare stored Digital Khatt V2 WBW assembly against QUL's Digital Khatt V2 ayah-by-ayah dataset."""
    started = time.perf_counter()
    if script_variant.code != "digital_khatt_v2":
        raise ScriptIntegrityError(
            f"Expected 'digital_khatt_v2' ScriptVariant, got '{script_variant.code}'."
        )
    aba_data = _load_json_dict(Path(ayah_json_path).expanduser().resolve(strict=True), "digital_khatt_v2_ayah")

    rows_by_vk: dict[str, list[tuple[int, str, str]]] = defaultdict(list)
    qs = (
        TokenScriptText.objects.filter(script_variant=script_variant)
        .select_related("token", "token__ayah")
        .order_by("token__global_token_index")
        .values_list("token__ayah__verse_key", "token__position_in_ayah", "token__token_kind", "text_raw")
    )
    for vk, pos, kind, text_raw in qs:
        rows_by_vk[vk].append((pos, kind, text_raw))

    exact_byte_match = 0
    double_space_only = 0
    rub_separator_only = 0
    rub_and_double_space = 0
    token_boundary_diffs: list[dict] = []
    missing_ayahs: list[str] = []

    for vk, aba_row in aba_data.items():
        toks = rows_by_vk.get(vk)
        if not toks:
            missing_ayahs.append(vk)
            continue
        joined_all = script_variant.token_join_separator.join(t[2] for t in toks)
        aba_text = str(aba_row["text"])

        if aba_text == joined_all:
            exact_byte_match += 1
            continue

        norm_ws = re.sub(r" {2,}", " ", aba_text).strip()
        if norm_ws == joined_all:
            double_space_only += 1
            continue

        norm_rub_only = aba_text.replace("۞ ", "۞")
        if norm_rub_only == joined_all:
            rub_separator_only += 1
            continue

        norm_both = norm_ws.replace("۞ ", "۞")
        if norm_both == joined_all:
            rub_and_double_space += 1
            continue

        token_boundary_diffs.append({
            "verse_key": vk,
            "ayah_by_ayah_text": aba_text,
            "wbw_joined_text": joined_all,
            "normalized_ayah_by_ayah": norm_both,
        })

    elapsed_ms = round((time.perf_counter() - started) * 1000.0, 2)
    return {
        "status": "PASS" if not missing_ayahs else "FAIL",
        "script_variant": str(script_variant),
        "ayah_by_ayah_source": str(Path(ayah_json_path).expanduser().resolve()),
        "total_ayahs_compared": len(aba_data),
        "exact_byte_identical": exact_byte_match,
        "extra_double_space_only": double_space_only,
        "rub_separator_only": rub_separator_only,
        "rub_separator_and_double_space": rub_and_double_space,
        "token_boundary_diffs_count": len(token_boundary_diffs),
        "token_boundary_diffs": token_boundary_diffs,
        "missing_ayahs": missing_ayahs,
        "duration_ms": elapsed_ms,
    }


def import_default_scripts(
    qul_root: Path,
    *,
    corpus_code: str = "hafs-asim-kufi",
    scripts: list[str] | None = None,
    include_uthmani: bool = False,
    imported_by: str = "cli",
    strict_expected_counts: bool = True,
) -> dict:
    """Import active Phase 2 script variants and retain deferred-script provenance."""
    qul_root = Path(qul_root).expanduser().resolve()
    if scripts:
        target_codes = list(scripts)
    else:
        target_codes = [s.script_code for s in PHASE2_SCRIPT_SPECS if s.import_by_default]
        if include_uthmani and "uthmani" not in target_codes:
            target_codes.append("uthmani")

    results: dict[str, dict] = {}
    for code in target_codes:
        results[code] = import_script_variant(
            code,
            qul_root=qul_root,
            corpus_code=corpus_code,
            imported_by=imported_by,
            activate=True,
            strict_expected_counts=strict_expected_counts,
        )

    provenance = None
    # Retain deferred provenance when full QUL workspace files are present
    uth_candidate = qul_root / "extracted" / PHASE2_SCRIPT_SPEC_MAP["uthmani"].resource_spec.extracted_relpath
    dk_aba_candidate = qul_root / "extracted" / DIGITAL_KHATT_V2_AYAH_SPEC.extracted_relpath
    if uth_candidate.is_file() and dk_aba_candidate.is_file():
        provenance = register_deferred_script_provenance(qul_root, imported_by=imported_by)

    dk_comparison = None
    if "digital_khatt_v2" in results and dk_aba_candidate.is_file():
        dk_variant = ScriptVariant.objects.get(pk=results["digital_khatt_v2"]["script_variant_id"])
        dk_comparison = compare_digital_khatt_ayah_by_ayah(dk_variant, dk_aba_candidate)

    return {
        "status": "PASS" if all(r["status"] == "PASS" for r in results.values()) else "FAIL",
        "corpus_code": corpus_code,
        "imported_scripts": results,
        "deferred_provenance": provenance,
        "digital_khatt_ayah_comparison": dk_comparison,
    }
