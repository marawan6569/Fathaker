"""Exhaustive canonical integrity validation services for Quran Core.

Database constraints enforce local uniqueness and range checks; this module
enforces cross-table, cross-corpus, contiguity, partition, and release
invariants even when records are written via bulk operations.
"""

from __future__ import annotations

import time
from collections import defaultdict

from django.db.models import Count

from ..exceptions import CorpusIntegrityError
from ..models import (
    Ayah,
    ContentRelease,
    QuranCorpus,
    QuranDivision,
    QuranToken,
    Surah,
    canonical_json_sha256,
)

HAFS_EXPECTED_DIVISIONS = {
    "juz": 30,
    "hizb": 60,
    "rub": 240,
    "manzil": 7,
    "ruku": 558,
}
HAFS_EXPECTED_SAJDA_COUNT = 15


def validate_corpus_integrity(
    corpus: QuranCorpus,
    *,
    strict_expected_counts: bool = True,
) -> dict:
    """Validate all canonical invariants for a QuranCorpus and return a structured report."""
    started = time.perf_counter()
    errors: list[dict] = []
    checks: dict[str, str] = {}

    def record_error(code: str, message: str, detail: dict | None = None) -> None:
        errors.append({"code": code, "message": message, "detail": detail or {}})

    # 1. Load Surahs
    surahs = list(
        Surah.objects.filter(corpus=corpus)
        .order_by("surah_number")
        .values(
            "id",
            "corpus_id",
            "surah_number",
            "legacy_surah_id",
            "revelation_order",
            "verses_count",
            "source_version_id",
        )
    )
    surah_by_id = {s["id"]: s for s in surahs}
    surah_count = len(surahs)

    if strict_expected_counts and surah_count != corpus.expected_surah_count:
        record_error(
            "SURAH_COUNT_MISMATCH",
            f"Expected {corpus.expected_surah_count} surahs, found {surah_count}.",
        )
    surah_nums = [s["surah_number"] for s in surahs]
    if surah_nums != list(range(1, surah_count + 1)):
        record_error("SURAH_NUMBERING_GAP", "Surah numbers are not contiguous 1..N.")
    rev_orders = sorted(s["revelation_order"] for s in surahs)
    if rev_orders != list(range(1, surah_count + 1)):
        record_error("SURAH_REVELATION_ORDER_GAP", "Surah revelation orders are not contiguous 1..N.")
    checks["surahs"] = "PASS" if not errors else "FAIL"

    # 2. Load Ayahs (including checking for cross-corpus Surah mismatches)
    ayah_err_start = len(errors)
    ayahs = list(
        Ayah.objects.filter(corpus=corpus)
        .order_by("number_in_corpus")
        .values(
            "id",
            "corpus_id",
            "surah_id",
            "surah__corpus_id",
            "surah__surah_number",
            "number_in_surah",
            "number_in_corpus",
            "verse_key",
            "legacy_verse_pk",
            "legacy_verse_id",
            "semantic_words_count",
            "juz_number",
            "hizb_number",
            "rub_number",
            "manzil_number",
            "ruku_number",
            "sajda_number",
            "sajda_type",
        )
    )
    ayah_count = len(ayahs)
    if strict_expected_counts and ayah_count != corpus.expected_ayah_count:
        record_error(
            "AYAH_COUNT_MISMATCH",
            f"Expected {corpus.expected_ayah_count} ayahs, found {ayah_count}.",
        )

    ayah_by_id: dict[int, dict] = {}
    ayah_by_seq: dict[int, dict] = {}
    ayah_by_key: dict[str, dict] = {}
    ayahs_per_surah: dict[int, list[int]] = defaultdict(list)
    total_declared_semantic_words = 0
    sajda_numbers: list[int] = []

    for expected_seq, a in enumerate(ayahs, start=1):
        ayah_by_id[a["id"]] = a
        ayah_by_seq[a["number_in_corpus"]] = a
        ayah_by_key[a["verse_key"]] = a
        total_declared_semantic_words += a["semantic_words_count"]

        if a["surah__corpus_id"] != corpus.id:
            record_error(
                "AYAH_CROSS_CORPUS_SURAH",
                f"Ayah {a['verse_key']} (id={a['id']}) references Surah from corpus {a['surah__corpus_id']}.",
                {"ayah_id": a["id"], "surah_id": a["surah_id"]},
            )
        if a["number_in_corpus"] != expected_seq:
            record_error(
                "AYAH_SEQUENCE_GAP",
                f"Expected number_in_corpus={expected_seq}, got {a['number_in_corpus']} at {a['verse_key']}.",
                {"ayah_id": a["id"]},
            )
        expected_vk = f"{a['surah__surah_number']}:{a['number_in_surah']}"
        if a["verse_key"] != expected_vk:
            record_error(
                "AYAH_KEY_MISMATCH",
                f"Ayah id={a['id']} verse_key='{a['verse_key']}' != '{expected_vk}'.",
                {"ayah_id": a["id"]},
            )
        if a["legacy_verse_pk"] is not None:
            expected_legacy = f"S{a['surah__surah_number']}V{a['number_in_surah']}"
            if a["legacy_verse_pk"] != expected_legacy:
                record_error(
                    "AYAH_LEGACY_PK_MISMATCH",
                    f"Ayah {a['verse_key']} legacy_verse_pk='{a['legacy_verse_pk']}' != '{expected_legacy}'.",
                )
        if a["sajda_number"] is not None:
            sajda_numbers.append(a["sajda_number"])
            if not a["sajda_type"]:
                record_error(
                    "AYAH_SAJDA_TYPE_MISSING",
                    f"Ayah {a['verse_key']} has sajda_number={a['sajda_number']} with empty sajda_type.",
                )
        ayahs_per_surah[a["surah_id"]].append(a["number_in_surah"])

    for s in surahs:
        nums = sorted(ayahs_per_surah.get(s["id"], []))
        if len(nums) != s["verses_count"] or nums != list(range(1, s["verses_count"] + 1)):
            record_error(
                "SURAH_AYAH_COUNT_OR_SEQUENCE_MISMATCH",
                f"Surah {s['surah_number']} declares {s['verses_count']} ayahs, found {len(nums)}.",
                {"surah_number": s["surah_number"]},
            )

    if strict_expected_counts and total_declared_semantic_words != corpus.expected_semantic_word_count:
        record_error(
            "SEMANTIC_WORD_SUM_MISMATCH",
            f"Sum of Ayah.semantic_words_count={total_declared_semantic_words} != {corpus.expected_semantic_word_count}.",
        )

    if corpus.code == "hafs-asim-kufi" and strict_expected_counts:
        if sorted(sajda_numbers) != list(range(1, HAFS_EXPECTED_SAJDA_COUNT + 1)):
            record_error(
                "SAJDA_COUNT_MISMATCH",
                f"Expected 15 contiguous Sajda numbers 1..15, found {sorted(sajda_numbers)}.",
            )
        legacy_mapped = sum(
            1 for a in ayahs if a["legacy_verse_pk"] is not None and a["legacy_verse_id"] is not None
        )
        if legacy_mapped != corpus.expected_ayah_count:
            record_error(
                "LEGACY_MAPPING_INCOMPLETE",
                f"Expected {corpus.expected_ayah_count} legacy-mapped Hafs ayahs, found {legacy_mapped}.",
            )

    checks["ayahs"] = "PASS" if len(errors) == ayah_err_start else "FAIL"

    # 3. Validate Tokens exhaustively (cross-corpus, global index, positions, kinds, end markers)
    token_err_start = len(errors)
    tokens = list(
        QuranToken.objects.filter(corpus=corpus)
        .order_by("global_token_index")
        .values(
            "id",
            "corpus_id",
            "ayah_id",
            "ayah__corpus_id",
            "ayah__number_in_corpus",
            "ayah__verse_key",
            "ayah__semantic_words_count",
            "global_token_index",
            "position_in_ayah",
            "location",
            "token_kind",
        )
    )
    # Also detect orphan tokens whose ayah belongs to this corpus but token.corpus_id differs
    foreign_corpus_tokens = (
        QuranToken.objects.filter(ayah__corpus=corpus).exclude(corpus=corpus).count()
    )
    if foreign_corpus_tokens:
        record_error(
            "TOKEN_FOREIGN_CORPUS_ON_CORPUS_AYAH",
            f"Found {foreign_corpus_tokens} token(s) on corpus ayahs with mismatched token.corpus_id.",
        )

    token_count = len(tokens)
    word_count = 0
    end_marker_count = 0
    per_ayah_words: dict[int, int] = defaultdict(int)
    per_ayah_ends: dict[int, list[int]] = defaultdict(list)
    per_ayah_positions: dict[int, list[int]] = defaultdict(list)

    if strict_expected_counts and token_count != corpus.expected_token_count:
        record_error(
            "TOKEN_COUNT_MISMATCH",
            f"Expected {corpus.expected_token_count} tokens, found {token_count}.",
        )

    prev_ayah_seq = 0
    prev_pos = 0
    for expected_idx, t in enumerate(tokens, start=1):
        if t["ayah__corpus_id"] != corpus.id:
            record_error(
                "TOKEN_CROSS_CORPUS_AYAH",
                f"Token id={t['id']} references Ayah from corpus {t['ayah__corpus_id']}.",
            )
        if t["global_token_index"] != expected_idx:
            record_error(
                "TOKEN_GLOBAL_INDEX_GAP",
                f"Expected global_token_index={expected_idx}, got {t['global_token_index']} at {t['location']}.",
            )
            break
        expected_loc = f"{t['ayah__verse_key']}:{t['position_in_ayah']}"
        if t["location"] != expected_loc:
            record_error(
                "TOKEN_LOCATION_MISMATCH",
                f"Token id={t['id']} location='{t['location']}' != '{expected_loc}'.",
            )
        ayah_seq = t["ayah__number_in_corpus"]
        pos = t["position_in_ayah"]
        if ayah_seq < prev_ayah_seq or (ayah_seq == prev_ayah_seq and pos <= prev_pos):
            record_error(
                "TOKEN_GLOBAL_ORDER_VIOLATION",
                f"Token {t['location']} (#{t['global_token_index']}) out of canonical ayah/position order.",
            )
        prev_ayah_seq = ayah_seq
        prev_pos = pos

        per_ayah_positions[t["ayah_id"]].append(pos)
        if t["token_kind"] == "word":
            word_count += 1
            per_ayah_words[t["ayah_id"]] += 1
            if pos > t["ayah__semantic_words_count"]:
                record_error(
                    "TOKEN_WORD_POS_EXCEEDS_COUNT",
                    f"Word token {t['location']} pos={pos} > semantic_words_count={t['ayah__semantic_words_count']}.",
                )
        elif t["token_kind"] == "end_marker":
            end_marker_count += 1
            per_ayah_ends[t["ayah_id"]].append(pos)
            expected_end_pos = t["ayah__semantic_words_count"] + 1
            if pos != expected_end_pos:
                record_error(
                    "TOKEN_END_MARKER_WRONG_POS",
                    f"End marker {t['location']} at pos={pos}, expected {expected_end_pos}.",
                )
        else:
            record_error(
                "TOKEN_INVALID_KIND",
                f"Token {t['location']} has invalid token_kind='{t['token_kind']}'.",
            )

    if strict_expected_counts:
        if word_count != corpus.expected_semantic_word_count:
            record_error(
                "TOKEN_WORD_COUNT_MISMATCH",
                f"Expected {corpus.expected_semantic_word_count} semantic word tokens, found {word_count}.",
            )
        if end_marker_count != corpus.expected_ayah_count:
            record_error(
                "TOKEN_END_MARKER_COUNT_MISMATCH",
                f"Expected {corpus.expected_ayah_count} end markers, found {end_marker_count}.",
            )

    for a in ayahs:
        aid = a["id"]
        wc = per_ayah_words.get(aid, 0)
        ends = per_ayah_ends.get(aid, [])
        positions = sorted(per_ayah_positions.get(aid, []))
        expected_positions = list(range(1, a["semantic_words_count"] + 2))
        if wc != a["semantic_words_count"]:
            record_error(
                "AYAH_WORD_TOKEN_COUNT_MISMATCH",
                f"Ayah {a['verse_key']} semantic_words_count={a['semantic_words_count']}, found {wc} word tokens.",
            )
        if len(ends) != 1:
            record_error(
                "AYAH_END_MARKER_CARDINALITY",
                f"Ayah {a['verse_key']} has {len(ends)} end markers (expected 1).",
            )
        elif ends[0] != a["semantic_words_count"] + 1:
            record_error(
                "AYAH_END_MARKER_POSITION",
                f"Ayah {a['verse_key']} end marker at {ends[0]}, expected {a['semantic_words_count'] + 1}.",
            )
        if positions != expected_positions:
            record_error(
                "AYAH_TOKEN_POSITION_CONTIGUITY",
                f"Ayah {a['verse_key']} positions {positions[:5]}..{positions[-2:]} != 1..{a['semantic_words_count'] + 1}.",
            )

    checks["tokens"] = "PASS" if len(errors) == token_err_start else "FAIL"

    # 4. Validate QuranDivisions (exact partition of 1..ayah_count per division type)
    div_err_start = len(errors)
    divisions = list(
        QuranDivision.objects.filter(corpus=corpus)
        .order_by("division_type", "number")
        .values(
            "id",
            "corpus_id",
            "division_type",
            "number",
            "first_ayah_id",
            "first_ayah__corpus_id",
            "first_ayah__number_in_corpus",
            "first_ayah__verse_key",
            "last_ayah_id",
            "last_ayah__corpus_id",
            "last_ayah__number_in_corpus",
            "last_ayah__verse_key",
            "verses_count",
        )
    )
    divs_by_type: dict[str, list[dict]] = defaultdict(list)
    for d in divisions:
        divs_by_type[d["division_type"]].append(d)

    ayah_field_map = {
        "juz": "juz_number",
        "hizb": "hizb_number",
        "rub": "rub_number",
        "manzil": "manzil_number",
        "ruku": "ruku_number",
    }
    division_counts: dict[str, int] = {}

    for div_type, ayah_field in ayah_field_map.items():
        rows = divs_by_type.get(div_type, [])
        division_counts[div_type] = len(rows)
        if corpus.code == "hafs-asim-kufi" and strict_expected_counts:
            expected_n = HAFS_EXPECTED_DIVISIONS[div_type]
            if len(rows) != expected_n:
                record_error(
                    "DIVISION_COUNT_MISMATCH",
                    f"Expected {expected_n} {div_type} records, found {len(rows)}.",
                )
        if not rows:
            if strict_expected_counts:
                record_error("DIVISION_MISSING", f"No QuranDivision rows for type '{div_type}'.")
            continue

        expected_next_seq = 1
        sum_verses = 0
        for expected_num, d in enumerate(rows, start=1):
            if d["first_ayah__corpus_id"] != corpus.id or d["last_ayah__corpus_id"] != corpus.id:
                record_error(
                    "DIVISION_CROSS_CORPUS_AYAH",
                    f"Division {div_type} #{d['number']} references Ayah from another corpus.",
                )
            if d["number"] != expected_num:
                record_error(
                    "DIVISION_NUMBERING_GAP",
                    f"Division {div_type} expected number {expected_num}, got {d['number']}.",
                )
            start_seq = d["first_ayah__number_in_corpus"]
            end_seq = d["last_ayah__number_in_corpus"]
            if start_seq > end_seq:
                record_error(
                    "DIVISION_INVERTED_RANGE",
                    f"Division {div_type} #{d['number']} starts at {start_seq} > ends at {end_seq}.",
                )
            if start_seq != expected_next_seq:
                record_error(
                    "DIVISION_PARTITION_GAP_OR_OVERLAP",
                    f"Division {div_type} #{d['number']} starts at seq {start_seq}, expected {expected_next_seq}.",
                )
            expected_span = end_seq - start_seq + 1
            if d["verses_count"] != expected_span:
                record_error(
                    "DIVISION_VERSES_COUNT_MISMATCH",
                    f"Division {div_type} #{d['number']} declares {d['verses_count']} verses, span is {expected_span}.",
                )
            # Verify every Ayah in [start_seq..end_seq] carries this division number
            for seq in range(start_seq, end_seq + 1):
                ayah_row = ayah_by_seq.get(seq)
                if ayah_row is not None and ayah_row[ayah_field] != d["number"]:
                    record_error(
                        "AYAH_DIVISION_FIELD_MISMATCH",
                        f"Ayah {ayah_row['verse_key']} has {ayah_field}={ayah_row[ayah_field]}, "
                        f"expected {d['number']} from {div_type} division.",
                    )
                    break
            sum_verses += d["verses_count"]
            expected_next_seq = end_seq + 1

        if expected_next_seq - 1 != ayah_count or sum_verses != ayah_count:
            record_error(
                "DIVISION_INCOMPLETE_COVERAGE",
                f"Division '{div_type}' covers {expected_next_seq - 1} ayahs (sum={sum_verses}), expected {ayah_count}.",
            )

    # Explicit verified Rub 106 boundary check for Hafs
    rub_106_verified = None
    if corpus.code == "hafs-asim-kufi" and strict_expected_counts:
        rub_rows = {d["number"]: d for d in divs_by_type.get("rub", [])}
        rub106 = rub_rows.get(106)
        a_15_48 = ayah_by_key.get("15:48")
        a_15_49 = ayah_by_key.get("15:49")
        a_15_50 = ayah_by_key.get("15:50")
        if (
            rub106 is None
            or rub106["first_ayah__verse_key"] != "15:49"
            or rub106["last_ayah__verse_key"] != "15:99"
            or rub106["verses_count"] != 51
            or not a_15_48
            or a_15_48["rub_number"] != 105
            or not a_15_49
            or a_15_49["rub_number"] != 106
            or not a_15_50
            or a_15_50["rub_number"] != 106
        ):
            rub_106_verified = False
            record_error(
                "RUB_106_BOUNDARY_MISMATCH",
                "Verified Rub 106 boundary at 15:49..15:99 (51 ayahs) failed verification.",
            )
        else:
            rub_106_verified = True

    checks["divisions"] = "PASS" if len(errors) == div_err_start else "FAIL"

    elapsed_ms = round((time.perf_counter() - started) * 1000.0, 2)
    return {
        "status": "PASS" if not errors else "FAIL",
        "corpus_code": corpus.code,
        "strict_expected_counts": strict_expected_counts,
        "duration_ms": elapsed_ms,
        "checks": checks,
        "rub_106_at_15_49_verified": rub_106_verified,
        "counts": {
            "corpora": 1,
            "surahs": surah_count,
            "ayahs": ayah_count,
            "tokens_total": token_count,
            "semantic_words": word_count,
            "end_markers": end_marker_count,
            "divisions_total": len(divisions),
            "divisions_by_type": division_counts,
            "sajdas": len(sajda_numbers),
        },
        "error_count": len(errors),
        "errors": errors,
    }


def assert_corpus_integrity(corpus: QuranCorpus, *, strict_expected_counts: bool = True) -> dict:
    """Validate corpus and raise CorpusIntegrityError on any failure."""
    report = validate_corpus_integrity(corpus, strict_expected_counts=strict_expected_counts)
    if report["status"] != "PASS":
        preview = "; ".join(f"{e['code']}: {e['message']}" for e in report["errors"][:5])
        raise CorpusIntegrityError(
            f"Corpus '{corpus.code}' failed integrity validation ({report['error_count']} error(s)): {preview}"
        )
    return report


def validate_release_integrity(
    release: ContentRelease,
    *,
    require_public_rights: bool = False,
    validate_corpus: bool = True,
    strict_corpus_counts: bool = True,
) -> dict:
    """Validate pinned inputs, rights gates, and manifest integrity of a ContentRelease."""
    errors: list[dict] = []

    def add_err(code: str, message: str) -> None:
        errors.append({"code": code, "message": message})

    source_pins = list(release.source_pins.select_related("source_resource", "source_version"))
    if not source_pins:
        add_err("RELEASE_NO_SOURCE_PINS", "ContentRelease must pin at least one SourceVersion.")

    for pin in source_pins:
        if pin.source_resource_id != pin.source_version.resource_id:
            add_err(
                "RELEASE_SOURCE_RESOURCE_MISMATCH",
                f"Pin {pin.pk} source_resource does not match source_version.resource.",
            )
        if pin.pinned_archive_sha256 != pin.source_version.archive_sha256:
            add_err(
                "RELEASE_SOURCE_DIGEST_MISMATCH",
                f"Pin {pin.pk} archived SHA-256 differs from SourceVersion.",
            )
        if require_public_rights and not pin.pinned_rights_cleared:
            add_err(
                "RELEASE_SOURCE_RIGHTS_UNRESOLVED",
                f"SourceVersion {pin.source_version} is not cleared for public release "
                f"(status={pin.pinned_rights_status}).",
            )

    correction_pins = list(release.correction_pins.select_related("correction"))
    for cpin in correction_pins:
        if cpin.pinned_review_status != "approved":
            add_err(
                "RELEASE_UNAPPROVED_CORRECTION",
                f"Correction pin {cpin.pk} was not approved at pin time ({cpin.pinned_review_status}).",
            )
        recomputed_sha = canonical_json_sha256(cpin.pinned_snapshot_json)
        if recomputed_sha != cpin.pinned_payload_sha256:
            add_err(
                "RELEASE_CORRECTION_SNAPSHOT_TAMPERED",
                f"Correction pin {cpin.pk} snapshot digest mismatch.",
            )

    pack_pins = list(release.asset_pack_pins.select_related("asset_pack", "asset_pack__source_version"))
    for ppin in pack_pins:
        pack = ppin.asset_pack
        if ppin.pack_code != pack.code:
            add_err("RELEASE_PACK_CODE_MISMATCH", f"AssetPack pin {ppin.pk} pack_code mismatch.")
        actual_file_count = pack.files.count()
        if pack.file_count != actual_file_count:
            add_err(
                "ASSET_PACK_FILE_COUNT_MISMATCH",
                f"AssetPack {pack} declares {pack.file_count} files, found {actual_file_count}.",
            )
        if require_public_rights and (
            not ppin.pinned_distribution_approved or not pack.source_version.rights_cleared
        ):
            add_err(
                "RELEASE_ASSET_PACK_NOT_APPROVED",
                f"AssetPack {pack} is not approved for public distribution.",
            )

    script_pins = list(
        release.script_variant_pins.select_related("script_variant", "script_variant__source_version")
    )
    for spin in script_pins:
        sv_obj = spin.script_variant
        if sv_obj.corpus_id != release.corpus_id:
            add_err(
                "RELEASE_SCRIPT_CORPUS_MISMATCH",
                f"ScriptVariant {sv_obj} belongs to a different corpus than release '{release.release_id}'.",
            )
        if sv_obj.validation_status != "validated":
            add_err(
                "RELEASE_SCRIPT_NOT_VALIDATED",
                f"ScriptVariant {sv_obj} is not in 'validated' state ({sv_obj.validation_status}).",
            )
        if spin.pinned_content_sha256 != sv_obj.content_sha256:
            add_err(
                "RELEASE_SCRIPT_DIGEST_MISMATCH",
                f"ScriptVariant pin {spin.pk} content digest differs from ScriptVariant.",
            )
        if require_public_rights and (
            not spin.pinned_distribution_eligible or not sv_obj.source_version.rights_cleared
        ):
            add_err(
                "RELEASE_SCRIPT_RIGHTS_UNRESOLVED",
                f"ScriptVariant {sv_obj} is not eligible for public distribution.",
            )

    search_pins = list(
        release.search_profile_pins.select_related(
            "search_profile_version", "search_profile_version__source_script_variant"
        )
    )
    for sppin in search_pins:
        spv = sppin.search_profile_version
        if spv.corpus_id != release.corpus_id:
            add_err(
                "RELEASE_SEARCH_PROFILE_CORPUS_MISMATCH",
                f"SearchProfileVersion {spv} belongs to a different corpus than release '{release.release_id}'.",
            )
        if spv.validation_status != "validated":
            add_err(
                "RELEASE_SEARCH_PROFILE_NOT_VALIDATED",
                f"SearchProfileVersion {spv} is not in 'validated' state ({spv.validation_status}).",
            )
        if sppin.pinned_profile_sha256 != spv.profile_sha256:
            add_err(
                "RELEASE_SEARCH_PROFILE_DIGEST_MISMATCH",
                f"SearchProfileVersion pin {sppin.pk} digest differs from SearchProfileVersion.",
            )

    mutashabihat_pins = list(
        release.mutashabihat_pins.select_related("source_version", "source_version__resource", "import_batch")
    )
    for mpin in mutashabihat_pins:
        sv = mpin.source_version
        if mpin.pinned_source_archive_sha256 != sv.archive_sha256:
            add_err(
                "RELEASE_MUTASHABIHAT_SOURCE_DIGEST_MISMATCH",
                f"Mutashabihat pin {mpin.pk} archived SHA-256 differs from SourceVersion.",
            )
        recomputed_rel_sha = canonical_json_sha256(mpin.pinned_relationships_json)
        if recomputed_rel_sha != mpin.pinned_relationship_sha256:
            add_err(
                "RELEASE_MUTASHABIHAT_SNAPSHOT_TAMPERED",
                f"Mutashabihat pin {mpin.pk} frozen relationship digest mismatch.",
            )
        if require_public_rights and not sv.rights_cleared:
            add_err(
                "RELEASE_MUTASHABIHAT_RIGHTS_UNRESOLVED",
                f"Mutashabihat SourceVersion '{sv}' is not cleared for public release "
                f"(status={sv.rights_status}).",
            )
        # Verify frozen relationship invariants (at least 2 occurrences per phrase, valid token bounds,
        # explicit approval provenance, and stable occurrence identities)
        valid_sources = {"verified_upstream", "local_editorial"}
        for p_entry in mpin.pinned_relationships_json:
            occs = p_entry.get("occurrences", [])
            if len(occs) < 2:
                add_err(
                    "RELEASE_MUTASHABIHAT_PHRASE_UNDER_MIN_OCCURRENCES",
                    f"Pinned phrase {p_entry.get('external_phrase_id')} has fewer than 2 approved occurrences.",
                )
                break
            if p_entry.get("approval_source") not in valid_sources:
                add_err(
                    "RELEASE_MUTASHABIHAT_PHRASE_UNVERIFIED_PROVENANCE",
                    f"Pinned phrase {p_entry.get('external_phrase_id')} lacks verified approval_source.",
                )
                break
            if (
                not p_entry.get("source_start_location")
                or not p_entry.get("source_end_location")
                or p_entry.get("occurrences_count") != len(occs)
            ):
                add_err(
                    "RELEASE_MUTASHABIHAT_PHRASE_COUNTERS_OR_TOKENS_INVALID",
                    f"Pinned phrase {p_entry.get('external_phrase_id')} has invalid tokens or counters.",
                )
                break
            if any(
                o.get("approval_source") not in valid_sources
                or not o.get("stable_occurrence_id")
                or not o.get("published_occurrence_id")
                for o in occs
            ):
                add_err(
                    "RELEASE_MUTASHABIHAT_OCC_PROVENANCE_OR_IDENTITY_INVALID",
                    f"Pinned phrase {p_entry.get('external_phrase_id')} contains an occurrence without "
                    "verified approval_source or stable/published identity.",
                )
                break

    layout_pins = list(
        release.mushaf_layout_pins.select_related(
            "layout_version", "layout_version__edition", "layout_version__source_version"
        )
    )
    for lpin in layout_pins:
        lv = lpin.layout_version
        if lv.edition.corpus_id != release.corpus_id:
            add_err(
                "RELEASE_MUSHAF_LAYOUT_CORPUS_MISMATCH",
                f"MushafLayoutVersion {lv} belongs to a different corpus than release '{release.release_id}'.",
            )
        if lv.validation_status != "validated":
            add_err(
                "RELEASE_MUSHAF_LAYOUT_NOT_VALIDATED",
                f"MushafLayoutVersion {lv} is not validated ({lv.validation_status}).",
            )
        if lpin.pinned_content_sha256 != lv.content_sha256:
            add_err(
                "RELEASE_MUSHAF_LAYOUT_DIGEST_MISMATCH",
                f"MushafLayoutVersion pin {lpin.pk} content digest differs from MushafLayoutVersion.",
            )
        if require_public_rights and (
            not lpin.pinned_distribution_eligible or not lv.source_version.rights_cleared
        ):
            add_err(
                "RELEASE_MUSHAF_LAYOUT_RIGHTS_UNRESOLVED",
                f"MushafLayoutVersion {lv} is not cleared for public distribution.",
            )

    render_profile_pins = list(
        release.render_profile_pins.select_related(
            "render_profile",
            "render_profile__script_variant",
            "render_profile__font_pack",
            "render_profile__layout_version",
        )
    )
    for rpin in render_profile_pins:
        rp = rpin.render_profile
        if rp.corpus_id != release.corpus_id:
            add_err(
                "RELEASE_RENDER_PROFILE_CORPUS_MISMATCH",
                f"RenderProfile {rp} belongs to a different corpus than release '{release.release_id}'.",
            )
        if rp.validation_status != "validated":
            add_err(
                "RELEASE_RENDER_PROFILE_NOT_VALIDATED",
                f"RenderProfile {rp} is not validated ({rp.validation_status}).",
            )
        if rpin.pinned_profile_sha256 != rp.profile_sha256:
            add_err(
                "RELEASE_RENDER_PROFILE_DIGEST_MISMATCH",
                f"RenderProfile pin {rpin.pk} profile digest differs from RenderProfile.",
            )
        if require_public_rights and (rp.is_private_research_only or not rpin.pinned_distribution_eligible):
            add_err(
                "RELEASE_RENDER_PROFILE_NOT_PUBLIC_ELIGIBLE",
                f"RenderProfile {rp} is restricted/private or lacks public distribution clearance.",
            )

    corpus_report = None
    if validate_corpus:
        corpus_report = validate_corpus_integrity(
            release.corpus,
            strict_expected_counts=strict_corpus_counts,
        )
        if corpus_report["status"] != "PASS":
            add_err(
                "RELEASE_CORPUS_VALIDATION_FAILED",
                f"Corpus '{release.corpus.code}' failed validation with {corpus_report['error_count']} errors.",
            )

    manifest = release.compute_input_manifest()
    computed_sha = canonical_json_sha256(manifest)
    if release.is_locked and release.manifest_sha256 != computed_sha:
        add_err(
            "RELEASE_MANIFEST_DRIFT",
            f"Published release '{release.release_id}' manifest SHA drifted: "
            f"stored={release.manifest_sha256} != computed={computed_sha}.",
        )

    return {
        "status": "PASS" if not errors else "FAIL",
        "release_id": release.release_id,
        "release_status": release.status,
        "require_public_rights": require_public_rights,
        "computed_manifest_sha256": computed_sha,
        "pinned_counts": {
            "source_versions": len(source_pins),
            "corrections": len(correction_pins),
            "asset_packs": len(pack_pins),
            "script_variants": len(script_pins),
            "search_profiles": len(search_pins),
            "mutashabihat_datasets": len(mutashabihat_pins),
            "mushaf_layouts": len(layout_pins),
            "render_profiles": len(render_profile_pins),
        },
        "corpus_validation": corpus_report,
        "error_count": len(errors),
        "errors": errors,
    }
