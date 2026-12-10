"""Deterministic, idempotent, transactional Phase 1 Quran Core foundation importer."""

from __future__ import annotations

import json
import re
import time
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path

from django.db import transaction

from ..exceptions import FoundationImportError, SourceVersionConflictError
from ..models import (
    Ayah,
    QuranCorpus,
    QuranDivision,
    QuranToken,
    RawSourceRecord,
    SourceImportBatch,
    SourceResource,
    SourceVersion,
    Surah,
    canonical_json_sha256,
)
from .registry import PHASE1_FOUNDATION_RESOURCES, ResourceSpec, sha256_file
from .validation import HAFS_EXPECTED_DIVISIONS, HAFS_EXPECTED_SAJDA_COUNT, assert_corpus_integrity

ARABIC_INDIC_DIGITS_RE = re.compile(r"^[٠-٩]+$")
VALID_SAJDA_TYPES = frozenset({"optional", "required", "recommended", "obligatory"})
VALID_REVELATION_PLACES = frozenset({"makkah", "madinah"})

# Documented upstream QUL anomaly: 37:130 token 3 is "إِلۡ يَاسِينَ" (contains internal space).
# quran-metadata-ayah.json reports words_count=4 while all 4 QUL WBW lattices have 3 semantic words + 1 end marker.
KNOWN_UPSTREAM_AYAH_WORD_COUNT_ANOMALIES = {
    "37:130": {
        "upstream_words_count": 4,
        "verified_wbw_semantic_words_count": 3,
        "reason": "Single canonical WBW token 37:130:3 ('إِلۡ يَاسِينَ') contains an internal space.",
    }
}


@dataclass(frozen=True)
class ResolvedSourceFile:
    spec: ResourceSpec
    extracted_path: Path
    extracted_sha256: str
    archive_path: Path | None
    archive_sha256: str
    archive_filename: str
    extracted_filename: str


def _resolve_resource_file(qul_root: Path, spec: ResourceSpec) -> ResolvedSourceFile:
    qul_root = qul_root.expanduser().resolve()
    extracted_candidates = [
        qul_root / "extracted" / spec.extracted_relpath,
        qul_root / spec.extracted_relpath,
        qul_root / spec.flat_filename,
    ]
    extracted_path = next((p for p in extracted_candidates if p.is_file()), None)
    if extracted_path is None:
        raise FoundationImportError(
            f"Missing required QUL resource '{spec.key}' ({spec.flat_filename}) under {qul_root}."
        )
    extracted_sha = sha256_file(extracted_path)

    archive_candidates = [
        qul_root / "raw" / spec.archive_relpath,
        qul_root / spec.archive_relpath,
    ]
    archive_path = next((p for p in archive_candidates if p.is_file()), None)
    if archive_path is not None:
        archive_sha = sha256_file(archive_path)
        archive_filename = spec.archive_relpath
    else:
        # In fixture-mode tests without outer zip archives, archive digest falls back cleanly to extracted digest.
        archive_sha = extracted_sha
        archive_filename = extracted_path.name

    return ResolvedSourceFile(
        spec=spec,
        extracted_path=extracted_path,
        extracted_sha256=extracted_sha,
        archive_path=archive_path,
        archive_sha256=archive_sha,
        archive_filename=archive_filename,
        extracted_filename=str(extracted_path.relative_to(qul_root)),
    )


def _load_json_dict(path: Path, resource_key: str) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:
        raise FoundationImportError(f"Failed to parse JSON for '{resource_key}' ({path}): {exc}") from exc
    if not isinstance(data, dict) or not data:
        raise FoundationImportError(f"Resource '{resource_key}' ({path}) must be a non-empty JSON object.")
    return data


def _require_int(obj: dict, field: str, context: str) -> int:
    if field not in obj:
        raise FoundationImportError(f"Missing required integer field '{field}' in {context}.")
    raw = obj[field]
    if isinstance(raw, bool):
        raise FoundationImportError(f"Field '{field}' in {context} cannot be boolean.")
    try:
        return int(raw)
    except (TypeError, ValueError) as exc:
        raise FoundationImportError(f"Invalid integer '{raw}' for '{field}' in {context}.") from exc


def stage_foundation_payload(
    qul_root: Path,
    *,
    strict_expected_counts: bool = True,
    corpus_code: str = "hafs-asim-kufi",
) -> dict:
    """Load and exhaustively validate all 9 QUL foundation datasets in memory before any DB write."""
    stage_started = time.perf_counter()

    resolved: dict[str, ResolvedSourceFile] = {
        spec.key: _resolve_resource_file(qul_root, spec)
        for spec in PHASE1_FOUNDATION_RESOURCES
    }
    raw_data: dict[str, dict] = {
        key: _load_json_dict(rf.extracted_path, key)
        for key, rf in resolved.items()
    }

    # 1. Stage Surahs
    surah_rows: list[dict] = []
    surah_by_num: dict[int, dict] = {}
    for k, row in raw_data["surah_names"].items():
        if not isinstance(row, dict):
            raise FoundationImportError(f"Malformed surah entry for key '{k}'.")
        num = _require_int(row, "id", f"surah[{k}]")
        rev_order = _require_int(row, "revelation_order", f"surah[{num}]")
        verses_count = _require_int(row, "verses_count", f"surah[{num}]")
        rev_place = str(row.get("revelation_place", "")).strip().lower()
        if rev_place not in VALID_REVELATION_PLACES:
            raise FoundationImportError(f"Invalid revelation_place '{rev_place}' on surah {num}.")
        if not isinstance(row.get("bismillah_pre"), bool):
            raise FoundationImportError(f"Invalid bismillah_pre on surah {num}.")
        name_arabic = str(row.get("name_arabic", "")).strip()
        name_simple = str(row.get("name_simple", "")).strip()
        name_translit = str(row.get("name", "")).strip()
        if not name_arabic or not name_simple or not name_translit:
            raise FoundationImportError(f"Empty surah name field on surah {num}.")
        if num in surah_by_num:
            raise FoundationImportError(f"Duplicate surah_number {num}.")
        staged = {
            "surah_number": num,
            "legacy_surah_id": num if corpus_code == "hafs-asim-kufi" else None,
            "name_arabic": name_arabic,
            "name_without_tashkeel": name_arabic,
            "name_simple": name_simple,
            "name_transliterated": name_translit,
            "revelation_place": rev_place,
            "revelation_order": rev_order,
            "verses_count": verses_count,
            "bismillah_pre": row["bismillah_pre"],
        }
        surah_by_num[num] = staged
        surah_rows.append(staged)

    surah_rows.sort(key=lambda r: r["surah_number"])
    if [r["surah_number"] for r in surah_rows] != list(range(1, len(surah_rows) + 1)):
        raise FoundationImportError("Surah numbers are not contiguous 1..N.")
    if sorted(r["revelation_order"] for r in surah_rows) != list(range(1, len(surah_rows) + 1)):
        raise FoundationImportError("Surah revelation_order values are not contiguous 1..N.")
    if strict_expected_counts and len(surah_rows) != 114:
        raise FoundationImportError(f"Expected 114 surahs, found {len(surah_rows)}.")

    # 2. Stage Ayahs (metadata)
    ayah_rows: list[dict] = []
    ayah_by_key: dict[str, dict] = {}
    ayah_by_seq: dict[int, dict] = {}
    surah_ayah_counts: dict[int, int] = defaultdict(int)

    for k, row in raw_data["ayah"].items():
        if not isinstance(row, dict):
            raise FoundationImportError(f"Malformed ayah entry for key '{k}'.")
        seq = _require_int(row, "id", f"ayah[{k}]")
        surah_num = _require_int(row, "surah_number", f"ayah[{seq}]")
        num_in_surah = _require_int(row, "ayah_number", f"ayah[{seq}]")
        upstream_wc = _require_int(row, "words_count", f"ayah[{seq}]")
        verse_key = str(row.get("verse_key", "")).strip()
        expected_vk = f"{surah_num}:{num_in_surah}"
        if verse_key != expected_vk:
            raise FoundationImportError(
                f"Ayah id={seq} verse_key '{verse_key}' does not match '{expected_vk}'."
            )
        if surah_num not in surah_by_num:
            raise FoundationImportError(f"Ayah '{verse_key}' references unknown surah {surah_num}.")
        if verse_key in ayah_by_key or seq in ayah_by_seq:
            raise FoundationImportError(f"Duplicate ayah '{verse_key}' or seq {seq}.")
        staged = {
            "number_in_corpus": seq,
            "surah_number": surah_num,
            "number_in_surah": num_in_surah,
            "verse_key": verse_key,
            "legacy_verse_pk": f"S{surah_num}V{num_in_surah}" if corpus_code == "hafs-asim-kufi" else None,
            "legacy_verse_id": seq if corpus_code == "hafs-asim-kufi" else None,
            "upstream_words_count": upstream_wc,
            "raw_ayah_record": row,
        }
        ayah_by_key[verse_key] = staged
        ayah_by_seq[seq] = staged
        ayah_rows.append(staged)
        surah_ayah_counts[surah_num] += 1

    ayah_rows.sort(key=lambda r: r["number_in_corpus"])
    if [r["number_in_corpus"] for r in ayah_rows] != list(range(1, len(ayah_rows) + 1)):
        raise FoundationImportError("Ayah number_in_corpus sequence is not contiguous 1..N.")
    for s in surah_rows:
        actual = surah_ayah_counts.get(s["surah_number"], 0)
        if actual != s["verses_count"]:
            raise FoundationImportError(
                f"Surah {s['surah_number']} declares verses_count={s['verses_count']}, found {actual} ayahs."
            )
    if strict_expected_counts and len(ayah_rows) != 6236:
        raise FoundationImportError(f"Expected 6,236 ayahs, found {len(ayah_rows)}.")

    # 3. Stage WBW Canonical Tokens (NO whitespace splitting!)
    tokens_by_ayah: dict[str, list[dict]] = defaultdict(list)
    seen_global_indices: set[int] = set()
    seen_locations: set[str] = set()

    for loc_key, row in raw_data["wbw_tokens"].items():
        if not isinstance(row, dict):
            raise FoundationImportError(f"Malformed WBW token entry for '{loc_key}'.")
        global_idx = _require_int(row, "id", f"wbw[{loc_key}]")
        surah_num = _require_int(row, "surah", f"wbw[{loc_key}]")
        ayah_num = _require_int(row, "ayah", f"wbw[{loc_key}]")
        pos = _require_int(row, "word", f"wbw[{loc_key}]")
        location = str(row.get("location", "")).strip()
        text = str(row.get("text", ""))
        vk = f"{surah_num}:{ayah_num}"
        expected_loc = f"{vk}:{pos}"
        if location != expected_loc:
            raise FoundationImportError(
                f"WBW token id={global_idx} location '{location}' != '{expected_loc}'."
            )
        if vk not in ayah_by_key:
            raise FoundationImportError(f"WBW token '{location}' references unknown ayah '{vk}'.")
        if global_idx in seen_global_indices:
            raise FoundationImportError(f"Duplicate global_token_index {global_idx}.")
        if location in seen_locations:
            raise FoundationImportError(f"Duplicate token location '{location}'.")
        seen_global_indices.add(global_idx)
        seen_locations.add(location)
        tokens_by_ayah[vk].append({
            "global_token_index": global_idx,
            "verse_key": vk,
            "position_in_ayah": pos,
            "location": location,
            "raw_text": text,
        })

    token_rows: list[dict] = []
    anomalies: list[dict] = []
    semantic_words_total = 0
    end_markers_total = 0
    expected_global_idx = 1

    for ayah in ayah_rows:
        vk = ayah["verse_key"]
        toks = tokens_by_ayah.get(vk)
        if not toks or len(toks) < 2:
            raise FoundationImportError(
                f"Ayah '{vk}' has {len(toks or [])} WBW tokens; expected >= 1 semantic word + 1 end marker."
            )
        toks.sort(key=lambda t: t["position_in_ayah"])
        positions = [t["position_in_ayah"] for t in toks]
        if positions != list(range(1, len(toks) + 1)):
            raise FoundationImportError(
                f"Ayah '{vk}' WBW token positions are not contiguous 1..{len(toks)}."
            )

        last_pos = len(toks)
        for t in toks:
            if t["global_token_index"] != expected_global_idx:
                raise FoundationImportError(
                    f"Non-contiguous global_token_index at '{t['location']}': "
                    f"expected {expected_global_idx}, got {t['global_token_index']}."
                )
            expected_global_idx += 1

            is_last = t["position_in_ayah"] == last_pos
            is_end_digits = bool(ARABIC_INDIC_DIGITS_RE.match(t["raw_text"]))
            if is_last:
                if not is_end_digits:
                    raise FoundationImportError(
                        f"Final token '{t['location']}' of ayah '{vk}' is not an Arabic-Indic end marker "
                        f"(raw text: {t['raw_text']!r})."
                    )
                t["token_kind"] = "end_marker"
                end_markers_total += 1
            else:
                if is_end_digits:
                    raise FoundationImportError(
                        f"Non-final token '{t['location']}' looks like an end marker ({t['raw_text']!r})."
                    )
                t["token_kind"] = "word"
                semantic_words_total += 1
            token_rows.append(t)

        wbw_semantic_count = last_pos - 1
        ayah["semantic_words_count"] = wbw_semantic_count
        if ayah["upstream_words_count"] != wbw_semantic_count:
            known = KNOWN_UPSTREAM_AYAH_WORD_COUNT_ANOMALIES.get(vk)
            if (
                known
                and known["upstream_words_count"] == ayah["upstream_words_count"]
                and known["verified_wbw_semantic_words_count"] == wbw_semantic_count
            ):
                anomalies.append({
                    "resource_key": "ayah",
                    "record_kind": "ayah_metadata_anomaly",
                    "external_key": vk,
                    "flag": "upstream_ayah_words_count_mismatch_wbw",
                    "upstream_words_count": ayah["upstream_words_count"],
                    "verified_wbw_semantic_words_count": wbw_semantic_count,
                    "reason": known["reason"],
                    "raw_payload": ayah["raw_ayah_record"],
                })
            else:
                raise FoundationImportError(
                    f"Unexplained words_count mismatch at '{vk}': "
                    f"ayah metadata={ayah['upstream_words_count']}, WBW lattice={wbw_semantic_count}."
                )

    if strict_expected_counts:
        if len(token_rows) != 83668:
            raise FoundationImportError(f"Expected 83,668 canonical tokens, found {len(token_rows)}.")
        if semantic_words_total != 77432:
            raise FoundationImportError(f"Expected 77,432 semantic words, found {semantic_words_total}.")
        if end_markers_total != 6236:
            raise FoundationImportError(f"Expected 6,236 end markers, found {end_markers_total}.")

    # 4. Stage 5 Structural Divisions (juz, hizb, rub, manzil, ruku)
    division_rows: list[dict] = []
    ayah_division_maps: dict[str, dict[int, int]] = {}
    div_field_names = {
        "juz": "juz_number",
        "hizb": "hizb_number",
        "rub": "rub_number",
        "manzil": "manzil_number",
        "ruku": "ruku_number",
    }

    for div_type, num_field in div_field_names.items():
        raw_div = raw_data[div_type]
        staged_type: list[dict] = []
        for k, row in raw_div.items():
            if not isinstance(row, dict):
                raise FoundationImportError(f"Malformed {div_type} entry '{k}'.")
            number = _require_int(row, num_field, f"{div_type}[{k}]")
            verses_count = _require_int(row, "verses_count", f"{div_type}[{number}]")
            first_vk = str(row.get("first_verse_key", "")).strip()
            last_vk = str(row.get("last_verse_key", "")).strip()
            if first_vk not in ayah_by_key or last_vk not in ayah_by_key:
                raise FoundationImportError(
                    f"{div_type} #{number} has invalid boundary keys '{first_vk}'..'{last_vk}'."
                )
            first_seq = ayah_by_key[first_vk]["number_in_corpus"]
            last_seq = ayah_by_key[last_vk]["number_in_corpus"]
            if first_seq > last_seq:
                raise FoundationImportError(f"{div_type} #{number} has inverted boundaries {first_vk}..{last_vk}.")
            span = last_seq - first_seq + 1
            if verses_count != span:
                raise FoundationImportError(
                    f"{div_type} #{number} verses_count={verses_count} != span {span} ({first_vk}..{last_vk})."
                )
            surah_rel = None
            if div_type == "ruku" and "surah_ruku_number" in row and row["surah_ruku_number"] is not None:
                surah_rel = _require_int(row, "surah_ruku_number", f"ruku[{number}]")
            staged_type.append({
                "division_type": div_type,
                "number": number,
                "surah_relative_number": surah_rel,
                "first_verse_key": first_vk,
                "last_verse_key": last_vk,
                "first_seq": first_seq,
                "last_seq": last_seq,
                "verses_count": verses_count,
                "raw_record": row,
            })

        staged_type.sort(key=lambda d: d["number"])
        if [d["number"] for d in staged_type] != list(range(1, len(staged_type) + 1)):
            raise FoundationImportError(f"Division '{div_type}' numbers are not contiguous 1..N.")
        if strict_expected_counts and len(staged_type) != HAFS_EXPECTED_DIVISIONS[div_type]:
            raise FoundationImportError(
                f"Expected {HAFS_EXPECTED_DIVISIONS[div_type]} '{div_type}' divisions, found {len(staged_type)}."
            )

        expected_seq = 1
        seq_to_div: dict[int, int] = {}
        for d in staged_type:
            if d["first_seq"] != expected_seq:
                raise FoundationImportError(
                    f"Division '{div_type}' #{d['number']} starts at seq {d['first_seq']}, expected {expected_seq}."
                )
            for seq in range(d["first_seq"], d["last_seq"] + 1):
                seq_to_div[seq] = d["number"]
            expected_seq = d["last_seq"] + 1
        if expected_seq - 1 != len(ayah_rows):
            raise FoundationImportError(
                f"Division '{div_type}' ends at seq {expected_seq - 1}, expected {len(ayah_rows)}."
            )
        ayah_division_maps[div_type] = seq_to_div
        division_rows.extend(staged_type)

    # Verify Rub 106 == 15:49..15:99 in strict Hafs mode
    if strict_expected_counts and corpus_code == "hafs-asim-kufi":
        rub106 = next((d for d in division_rows if d["division_type"] == "rub" and d["number"] == 106), None)
        if not rub106 or rub106["first_verse_key"] != "15:49" or rub106["last_verse_key"] != "15:99":
            raise FoundationImportError(
                f"Expected verified Rub 106 at 15:49..15:99, got {rub106}."
            )

    # 5. Stage Sajda metadata
    sajda_by_vk: dict[str, dict] = {}
    seen_sajda_nums: set[int] = set()
    raw_sajdas: list[dict] = []
    for k, row in raw_data["sajda"].items():
        if not isinstance(row, dict):
            raise FoundationImportError(f"Malformed sajda entry '{k}'.")
        snum = _require_int(row, "sajdah_number", f"sajda[{k}]")
        vk = str(row.get("verse_key", "")).strip()
        stype = str(row.get("sajdah_type", "")).strip().lower()
        if vk not in ayah_by_key:
            raise FoundationImportError(f"Sajda #{snum} references unknown verse_key '{vk}'.")
        if stype not in VALID_SAJDA_TYPES:
            raise FoundationImportError(f"Sajda #{snum} has unsupported sajdah_type '{stype}'.")
        if snum in seen_sajda_nums or vk in sajda_by_vk:
            raise FoundationImportError(f"Duplicate sajda #{snum} or verse_key '{vk}'.")
        seen_sajda_nums.add(snum)
        sajda_by_vk[vk] = {"sajda_number": snum, "sajda_type": stype, "raw_record": row}
        raw_sajdas.append(row)

    if strict_expected_counts and sorted(seen_sajda_nums) != list(range(1, HAFS_EXPECTED_SAJDA_COUNT + 1)):
        raise FoundationImportError(
            f"Expected 15 contiguous sajda numbers 1..15, got {sorted(seen_sajda_nums)}."
        )

    # Attach resolved divisions + sajda onto each staged Ayah
    for ayah in ayah_rows:
        seq = ayah["number_in_corpus"]
        ayah["juz_number"] = ayah_division_maps["juz"][seq]
        ayah["hizb_number"] = ayah_division_maps["hizb"][seq]
        ayah["rub_number"] = ayah_division_maps["rub"][seq]
        ayah["manzil_number"] = ayah_division_maps["manzil"][seq]
        ayah["ruku_number"] = ayah_division_maps["ruku"][seq]
        sj = sajda_by_vk.get(ayah["verse_key"])
        ayah["sajda_number"] = sj["sajda_number"] if sj else None
        ayah["sajda_type"] = sj["sajda_type"] if sj else ""

    stage_ms = round((time.perf_counter() - stage_started) * 1000.0, 2)
    return {
        "resolved": resolved,
        "surahs": surah_rows,
        "ayahs": ayah_rows,
        "tokens": token_rows,
        "divisions": division_rows,
        "sajdas": sajda_by_vk,
        "anomalies": anomalies,
        "counts": {
            "surahs": len(surah_rows),
            "ayahs": len(ayah_rows),
            "tokens_total": len(token_rows),
            "semantic_words": semantic_words_total,
            "end_markers": end_markers_total,
            "divisions_total": len(division_rows),
            "sajdas": len(sajda_by_vk),
        },
        "stage_ms": stage_ms,
    }


def _get_or_create_source_version(rf: ResolvedSourceFile) -> tuple[SourceResource, SourceVersion, bool]:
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
        version_label=spec.version_label,
    ).first()
    if label_collision is not None:
        raise SourceVersionConflictError(
            f"SourceResource '{resource.code}' already has version_label '{spec.version_label}' "
            f"with different archive_sha256 ({label_collision.archive_sha256} != {rf.archive_sha256}). "
            "Provide a distinct version_label for the new upstream snapshot."
        )

    sv = SourceVersion.objects.create(
        resource=resource,
        version_label=spec.version_label,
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


def import_hafs_foundation(
    qul_root: Path,
    *,
    corpus_code: str = "hafs-asim-kufi",
    imported_by: str = "cli",
    strict_expected_counts: bool = True,
) -> dict:
    """Deterministically import the Phase 1 canonical Quran foundation in one atomic transaction."""
    total_started = time.perf_counter()

    # Step 1: Pure in-memory staging & pre-import validation
    staged = stage_foundation_payload(
        qul_root,
        strict_expected_counts=strict_expected_counts,
        corpus_code=corpus_code,
    )

    run_fingerprint = canonical_json_sha256({
        "corpus_code": corpus_code,
        "sources": {
            key: {
                "archive_sha256": rf.archive_sha256,
                "extracted_sha256": rf.extracted_sha256,
            }
            for key, rf in sorted(staged["resolved"].items())
        },
    })[:16]
    run_id = f"{corpus_code}-{run_fingerprint}"

    persist_started = time.perf_counter()
    with transaction.atomic():
        source_versions: dict[str, SourceVersion] = {}
        created_versions = 0
        for key, rf in staged["resolved"].items():
            _, sv, created = _get_or_create_source_version(rf)
            source_versions[key] = sv
            if created:
                created_versions += 1

        corpus, corpus_created = QuranCorpus.objects.get_or_create(
            code=corpus_code,
            defaults={
                "name_arabic": "رواية حفص عن عاصم (العد الكوفي)",
                "name_english": "Hafs 'an 'Asim (Kufic verse numbering)",
                "riwayah": "hafs-an-asim",
                "counting_tradition": "kufi",
                "expected_surah_count": staged["counts"]["surahs"],
                "expected_ayah_count": staged["counts"]["ayahs"],
                "expected_token_count": staged["counts"]["tokens_total"],
                "expected_semantic_word_count": staged["counts"]["semantic_words"],
                "is_default": (corpus_code == "hafs-asim-kufi"),
            },
        )

        # Idempotent repeat-import path: corpus already populated with matching counts & sources
        existing_surahs = Surah.objects.filter(corpus=corpus).count()
        if existing_surahs > 0:
            validation_report = assert_corpus_integrity(
                corpus,
                strict_expected_counts=strict_expected_counts,
            )
            # Verify existing corpus was imported from the exact same SourceVersions
            existing_surah_sv = set(
                Surah.objects.filter(corpus=corpus).values_list("source_version_id", flat=True)
            )
            existing_ayah_sv = set(
                Ayah.objects.filter(corpus=corpus).values_list("source_version_id", flat=True)
            )
            existing_token_sv = set(
                QuranToken.objects.filter(corpus=corpus).values_list("source_version_id", flat=True)
            )
            if (
                existing_surah_sv != {source_versions["surah_names"].id}
                or existing_ayah_sv != {source_versions["ayah"].id}
                or existing_token_sv != {source_versions["wbw_tokens"].id}
            ):
                raise FoundationImportError(
                    f"Corpus '{corpus_code}' is already populated from different SourceVersions. "
                    "Refusing to overwrite canonical rows in place."
                )
            total_ms = round((time.perf_counter() - total_started) * 1000.0, 2)
            return {
                "status": "PASS",
                "action": "noop_idempotent",
                "corpus_code": corpus.code,
                "corpus_id": corpus.id,
                "run_id": run_id,
                "created_source_versions": created_versions,
                "stage_ms": staged["stage_ms"],
                "persist_ms": round((time.perf_counter() - persist_started) * 1000.0, 2),
                "total_ms": total_ms,
                "anomalies": [
                    {k: v for k, v in a.items() if k != "raw_payload"}
                    for a in staged["anomalies"]
                ],
                "validation": validation_report,
            }

        # Fresh import path: create staged import batches
        batches: dict[str, SourceImportBatch] = {}
        for key, sv in source_versions.items():
            slug = f"{run_id}-{key.replace('_', '-')}"[:100]
            batch, _ = SourceImportBatch.objects.get_or_create(
                slug=slug,
                defaults={
                    "run_id": run_id,
                    "source_version": sv,
                    "importer_name": "import_quran_foundation",
                    "status": "staged",
                    "imported_by": imported_by,
                },
            )
            batches[key] = batch

        # Insert Surahs
        surah_objs = [
            Surah(
                corpus=corpus,
                surah_number=r["surah_number"],
                legacy_surah_id=r["legacy_surah_id"],
                name_arabic=r["name_arabic"],
                name_without_tashkeel=r["name_without_tashkeel"],
                name_simple=r["name_simple"],
                name_transliterated=r["name_transliterated"],
                revelation_place=r["revelation_place"],
                revelation_order=r["revelation_order"],
                verses_count=r["verses_count"],
                bismillah_pre=r["bismillah_pre"],
                source_version=source_versions["surah_names"],
            )
            for r in staged["surahs"]
        ]
        Surah.objects.bulk_create(surah_objs, batch_size=200)
        surah_id_by_num = dict(
            Surah.objects.filter(corpus=corpus).values_list("surah_number", "id")
        )

        # Insert Ayahs
        ayah_objs = [
            Ayah(
                corpus=corpus,
                surah_id=surah_id_by_num[r["surah_number"]],
                number_in_surah=r["number_in_surah"],
                number_in_corpus=r["number_in_corpus"],
                verse_key=r["verse_key"],
                legacy_verse_pk=r["legacy_verse_pk"],
                legacy_verse_id=r["legacy_verse_id"],
                semantic_words_count=r["semantic_words_count"],
                juz_number=r["juz_number"],
                hizb_number=r["hizb_number"],
                rub_number=r["rub_number"],
                manzil_number=r["manzil_number"],
                ruku_number=r["ruku_number"],
                sajda_number=r["sajda_number"],
                sajda_type=r["sajda_type"],
                source_version=source_versions["ayah"],
            )
            for r in staged["ayahs"]
        ]
        Ayah.objects.bulk_create(ayah_objs, batch_size=1000)
        ayah_id_by_vk = dict(
            Ayah.objects.filter(corpus=corpus).values_list("verse_key", "id")
        )

        # Insert Canonical Tokens (83,668 rows for Hafs)
        wbw_sv_id = source_versions["wbw_tokens"].id
        token_objs = [
            QuranToken(
                corpus=corpus,
                ayah_id=ayah_id_by_vk[t["verse_key"]],
                global_token_index=t["global_token_index"],
                position_in_ayah=t["position_in_ayah"],
                location=t["location"],
                token_kind=t["token_kind"],
                source_version_id=wbw_sv_id,
            )
            for t in staged["tokens"]
        ]
        QuranToken.objects.bulk_create(token_objs, batch_size=5000)

        # Insert Structural Divisions (895 rows for Hafs)
        div_objs = [
            QuranDivision(
                corpus=corpus,
                division_type=d["division_type"],
                number=d["number"],
                surah_relative_number=d["surah_relative_number"],
                first_ayah_id=ayah_id_by_vk[d["first_verse_key"]],
                last_ayah_id=ayah_id_by_vk[d["last_verse_key"]],
                verses_count=d["verses_count"],
                source_version=source_versions[d["division_type"]],
            )
            for d in staged["divisions"]
        ]
        QuranDivision.objects.bulk_create(div_objs, batch_size=500)

        # Record immutable RawSourceRecord evidence (manifests, anomalies, Rub 106, Sajdas)
        raw_records: list[RawSourceRecord] = []
        for key, rf in staged["resolved"].items():
            manifest_payload = {
                "resource_code": rf.spec.code,
                "version_label": rf.spec.version_label,
                "archive_filename": rf.archive_filename,
                "archive_sha256": rf.archive_sha256,
                "extracted_filename": rf.extracted_filename,
                "extracted_sha256": rf.extracted_sha256,
            }
            raw_records.append(
                RawSourceRecord(
                    import_batch=batches[key],
                    record_kind="source_file_manifest",
                    external_key=rf.spec.code,
                    payload_json=manifest_payload,
                    raw_payload_sha256=canonical_json_sha256(manifest_payload),
                    anomaly_flags=[],
                )
            )
        for anom in staged["anomalies"]:
            raw_records.append(
                RawSourceRecord(
                    import_batch=batches[anom["resource_key"]],
                    record_kind=anom["record_kind"],
                    external_key=anom["external_key"],
                    payload_json=anom["raw_payload"],
                    raw_payload_sha256=canonical_json_sha256(anom["raw_payload"]),
                    anomaly_flags=[anom["flag"]],
                )
            )
        # Preserve raw Rub 106 (15:49..15:99) evidence
        rub106 = next((d for d in staged["divisions"] if d["division_type"] == "rub" and d["number"] == 106), None)
        if rub106 is not None:
            raw_records.append(
                RawSourceRecord(
                    import_batch=batches["rub"],
                    record_kind="verified_boundary_evidence",
                    external_key="rub:106",
                    payload_json=rub106["raw_record"],
                    raw_payload_sha256=canonical_json_sha256(rub106["raw_record"]),
                    anomaly_flags=["adopted_15_49_correcting_legacy_15_50"],
                )
            )
        # Preserve raw Sajda metadata records verbatim
        for vk, sj in sorted(staged["sajdas"].items(), key=lambda item: item[1]["sajda_number"]):
            raw_records.append(
                RawSourceRecord(
                    import_batch=batches["sajda"],
                    record_kind="sajda_metadata",
                    external_key=f"sajda:{sj['sajda_number']}:{vk}",
                    payload_json=sj["raw_record"],
                    raw_payload_sha256=canonical_json_sha256(sj["raw_record"]),
                    anomaly_flags=[],
                )
            )
        RawSourceRecord.objects.bulk_create(raw_records, batch_size=200)

        # Post-import exhaustive validation inside the atomic transaction (rolls back on ANY failure!)
        validation_report = assert_corpus_integrity(
            corpus,
            strict_expected_counts=strict_expected_counts,
        )

        # Transition batches staged -> validated
        for key, batch in batches.items():
            batch.status = "validated"
            batch.summary_counts = validation_report["counts"]
            batch.validation_errors = []
            batch.report_json = {
                "run_id": run_id,
                "resource_key": key,
                "validation_status": validation_report["status"],
                "anomalies_count": len(staged["anomalies"]),
            }
            batch.save(update_fields=["status", "summary_counts", "validation_errors", "report_json"])

    persist_ms = round((time.perf_counter() - persist_started) * 1000.0, 2)
    total_ms = round((time.perf_counter() - total_started) * 1000.0, 2)

    return {
        "status": "PASS",
        "action": "imported",
        "corpus_code": corpus.code,
        "corpus_id": corpus.id,
        "corpus_created": corpus_created,
        "run_id": run_id,
        "created_source_versions": created_versions,
        "raw_source_records_created": len(raw_records),
        "stage_ms": staged["stage_ms"],
        "persist_ms": persist_ms,
        "total_ms": total_ms,
        "anomalies": [
            {k: v for k, v in a.items() if k != "raw_payload"}
            for a in staged["anomalies"]
        ],
        "validation": validation_report,
    }
