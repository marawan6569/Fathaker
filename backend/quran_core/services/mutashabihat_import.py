"""Deterministic, transactional, idempotent Mutashabihat source importer.

Architectural guarantees:
- Preserves verbatim upstream `phrases.json`, `phrase_verses.json`, and archive digests
  under an immutable `SourceVersion` and append-only `RawSourceRecord` rows.
- Validates every source and occurrence range strictly against verified canonical
  `QuranToken` rows (`token_kind='word'`, 1-based semantic positions, excluding end markers).
- Never splits strings on whitespace, never clamps or guesses out-of-bounds ranges,
  never fabricates omitted occurrences (e.g. Phrase 1782 @ 3:28), and never auto-approves
  imported records.
- Preserves raw duplicate occurrence records (e.g. Phrase 75 @ 16:28) while explicitly
  segregating duplicates and invalid ranges from normalized relationship indexes.
- Supports ingesting future official QUL exports under distinct immutable `SourceVersion`s
  without overwriting older source evidence or normalized versions.
"""

from __future__ import annotations

import datetime
import json
import re
import time
import unicodedata
from collections import defaultdict
from pathlib import Path

from django.db import transaction

from ..exceptions import MutashabihatImportError
from ..models import (
    Ayah,
    MutashabihatOccurrence,
    MutashabihatPhrase,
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
from .registry import EXTENDED_RIGHTS_CATALOG, sha256_file

_MUTASHABIHAT_REGISTRY_ENTRY = next(
    entry for entry in EXTENDED_RIGHTS_CATALOG if entry["code"] == "qul-mutashabihat-ul-quran"
)

_NORM_STRIP_RE = re.compile(r"[\u0640\u06d6-\u06ed\u0670\u0653-\u065f\u0610-\u061a]")
_NORM_ALEF_RE = re.compile(r"[أإآٱ]")
_WS_RE = re.compile(r"\s+")


def _strip_combining_marks(text: str) -> str:
    return "".join(ch for ch in text if not unicodedata.category(ch).startswith("M"))


def normalize_for_research_comparison(text: str) -> str:
    """Consonantal comparison normalizer strictly for research triage (NEVER scholarly approval)."""
    s = _strip_combining_marks(text)
    s = _NORM_STRIP_RE.sub("", s)
    s = _NORM_ALEF_RE.sub("ا", s)
    s = s.replace("ى", "ي").replace("ة", "ه").replace("ؤ", "و").replace("ئ", "ي")
    return _WS_RE.sub(" ", s).strip()


def classify_source_range_disagreement(
    source_from: int,
    source_to: int,
    source_valid: bool,
    ayah_ranges: list[list[int]],
    sem_count: int,
) -> str:
    """Classify the exact discrepancy between `source.from..to` and `ayah[source.key]`."""
    if not ayah_ranges:
        return ""
    if [source_from, source_to] in ayah_ranges:
        return ""
    first_from, first_to = ayah_ranges[0][0], ayah_ranges[0][1]
    ayah_valid = all(1 <= r[0] <= r[1] <= sem_count for r in ayah_ranges)
    if not source_valid and ayah_valid:
        return "source_oob_but_ayah_entry_valid"
    if first_from == source_from and first_to > source_to:
        return "ayah_entry_extends_right_beyond_source"
    if first_from < source_from and first_to == source_to:
        return "ayah_entry_starts_earlier_than_source"
    if first_from == source_from and first_to < source_to:
        return "source_extends_right_beyond_ayah_entry"
    if first_from > source_from and first_to == source_to:
        return "source_starts_earlier_than_ayah_entry"
    return "both_endpoints_differ"


def classify_occurrence_text_similarity(
    ref_text: str | None,
    occ_text: str | None,
) -> tuple[str, float | None, list[str]]:
    """Produce research-only match classification and Jaccard overlap (NEVER scholarly approval)."""
    if not ref_text or not occ_text:
        return "source_unvalidated", None, []
    if occ_text == ref_text:
        return "exact_uthmani", 1.0, []
    ref_norm = normalize_for_research_comparison(ref_text)
    occ_norm = normalize_for_research_comparison(occ_text)
    if occ_norm == ref_norm:
        return "exact_consonantal", 1.0, []

    ref_words = set(ref_norm.split())
    occ_words = set(occ_norm.split())
    jacc = len(ref_words & occ_words) / max(1, len(ref_words | occ_words))
    has_shared_stem = any(w in occ_norm for w in ref_words if len(w) >= 3)
    if jacc >= 0.4 or has_shared_stem:
        return "lexical_variation", round(jacc, 3), []

    shared_trigrams: set[str] = set()
    for sw in ref_words:
        for ow in occ_words:
            for i in range(len(sw) - 2):
                tri = sw[i : i + 3]
                if tri in ow:
                    shared_trigrams.add(tri)
    if shared_trigrams:
        return "morphological_variation", round(jacc, 3), sorted(shared_trigrams)[:6]
    return "ambiguous_zero_overlap", round(jacc, 3), []


def resolve_mutashabihat_source_files(
    *,
    qul_root: Path | None = None,
    phrases_path: Path | None = None,
    phrase_verses_path: Path | None = None,
    archive_path: Path | None = None,
) -> dict:
    """Resolve `phrases.json`, `phrase_verses.json`, and optional raw archive with exact SHA-256s."""
    if phrases_path is None:
        if qul_root is None:
            raise MutashabihatImportError(
                "Provide either --qul-root or explicit --phrases-json (and optional --phrase-verses-json)."
            )
        root = Path(qul_root).expanduser().resolve()
        candidate_ext = root / "extracted" / _MUTASHABIHAT_REGISTRY_ENTRY["extracted_relpath"]
        candidate_flat = root / "phrases.json"
        if candidate_ext.is_file():
            phrases_file = candidate_ext
        elif candidate_flat.is_file():
            phrases_file = candidate_flat
        else:
            raise MutashabihatImportError(
                f"Could not locate phrases.json under '{root}' (checked '{candidate_ext}' and '{candidate_flat}')."
            )
        if phrase_verses_path is None:
            pv_ext = root / "extracted" / _MUTASHABIHAT_REGISTRY_ENTRY["extracted_reverse_index_relpath"]
            pv_sib = phrases_file.parent / "phrase_verses.json"
            if pv_ext.is_file():
                phrase_verses_file = pv_ext
            elif pv_sib.is_file():
                phrase_verses_file = pv_sib
            else:
                phrase_verses_file = None
        else:
            phrase_verses_file = Path(phrase_verses_path).expanduser().resolve(strict=True)
        if archive_path is None:
            arc_cand = root / "raw" / _MUTASHABIHAT_REGISTRY_ENTRY["archive_relpath"]
            archive_file = arc_cand if arc_cand.is_file() else None
        else:
            archive_file = Path(archive_path).expanduser().resolve(strict=True)
    else:
        phrases_file = Path(phrases_path).expanduser().resolve(strict=True)
        if phrase_verses_path is not None:
            phrase_verses_file = Path(phrase_verses_path).expanduser().resolve(strict=True)
        else:
            sib = phrases_file.parent / "phrase_verses.json"
            phrase_verses_file = sib if sib.is_file() else None
        archive_file = (
            Path(archive_path).expanduser().resolve(strict=True) if archive_path is not None else None
        )

    phrases_sha = sha256_file(phrases_file)
    phrases_bytes = phrases_file.stat().st_size
    pv_sha = sha256_file(phrase_verses_file) if phrase_verses_file is not None else ""
    pv_bytes = phrase_verses_file.stat().st_size if phrase_verses_file is not None else 0

    extracted_manifest = {
        "phrases_filename": phrases_file.name,
        "phrases_sha256": phrases_sha,
        "phrases_bytes": phrases_bytes,
        "phrase_verses_filename": phrase_verses_file.name if phrase_verses_file else "",
        "phrase_verses_sha256": pv_sha,
        "phrase_verses_bytes": pv_bytes,
    }
    combined_extracted_sha = canonical_json_sha256(extracted_manifest)

    if archive_file is not None:
        archive_sha = sha256_file(archive_file)
        archive_name = (
            _MUTASHABIHAT_REGISTRY_ENTRY["archive_relpath"]
            if qul_root is not None
            else archive_file.name
        )
    else:
        archive_sha = combined_extracted_sha
        archive_name = phrases_file.name

    return {
        "phrases_file": phrases_file,
        "phrases_sha256": phrases_sha,
        "phrases_bytes": phrases_bytes,
        "phrase_verses_file": phrase_verses_file,
        "phrase_verses_sha256": pv_sha,
        "phrase_verses_bytes": pv_bytes,
        "archive_file": archive_file,
        "archive_filename": archive_name,
        "archive_sha256": archive_sha,
        "extracted_filename": phrases_file.name,
        "extracted_sha256": combined_extracted_sha,
        "extracted_manifest": extracted_manifest,
    }


def _parse_int_positive(val, field_name: str, context: str) -> int:
    if isinstance(val, bool) or not isinstance(val, int) or val < 1:
        raise MutashabihatImportError(
            f"Malformed upstream integer for '{field_name}' in {context}: {val!r} (must be integer >= 1)."
        )
    return val


def _parse_phrases_payload(phrases_file: Path) -> dict:
    try:
        data = json.loads(phrases_file.read_text(encoding="utf-8"))
    except Exception as exc:
        raise MutashabihatImportError(f"Failed to parse JSON from '{phrases_file}': {exc}") from exc
    if not isinstance(data, dict) or not data:
        raise MutashabihatImportError(f"Expected non-empty JSON object in '{phrases_file}'.")
    return data


def _parse_phrase_verses_payload(pv_file: Path | None) -> dict[str, list[int]]:
    if pv_file is None:
        return {}
    try:
        data = json.loads(pv_file.read_text(encoding="utf-8"))
    except Exception as exc:
        raise MutashabihatImportError(f"Failed to parse JSON from '{pv_file}': {exc}") from exc
    if not isinstance(data, dict):
        raise MutashabihatImportError(f"Expected JSON object in '{pv_file}'.")
    out: dict[str, list[int]] = {}
    for vk, pids in data.items():
        if not isinstance(pids, list):
            raise MutashabihatImportError(
                f"Malformed phrase_verses entry for ayah '{vk}': expected list, got {type(pids).__name__}."
            )
        parsed: list[int] = []
        for pid in pids:
            if isinstance(pid, bool) or not isinstance(pid, int):
                raise MutashabihatImportError(
                    f"Malformed phrase_id {pid!r} in phrase_verses['{vk}']."
                )
            parsed.append(pid)
        out[str(vk)] = parsed
    return out


def import_mutashabihat_dataset(
    corpus: QuranCorpus,
    *,
    qul_root: Path | None = None,
    phrases_path: Path | None = None,
    phrase_verses_path: Path | None = None,
    archive_path: Path | None = None,
    resource_code: str = "qul-mutashabihat-ul-quran",
    version_label: str | None = None,
    upstream_updated_on: datetime.date | None = None,
    imported_by: str = "import_mutashabihat_core",
    comparison_script_code: str = "qpc_hafs",
    run_id: str | None = None,
) -> dict:
    """Deterministically ingest a QUL Mutashabihat export into normalized canonical tables.

    All newly imported phrases and occurrences remain unapproved (`staged`, `needs_review`,
    or `blocked`). Never auto-approves records and never mutates prior `SourceVersion`s.
    """
    started = time.perf_counter()
    files = resolve_mutashabihat_source_files(
        qul_root=qul_root,
        phrases_path=phrases_path,
        phrase_verses_path=phrase_verses_path,
        archive_path=archive_path,
    )
    phrases_data = _parse_phrases_payload(files["phrases_file"])
    phrase_verses_data = _parse_phrase_verses_payload(files["phrase_verses_file"])

    eff_version_label = version_label or _MUTASHABIHAT_REGISTRY_ENTRY["version_label"]
    eff_updated_on = upstream_updated_on or _MUTASHABIHAT_REGISTRY_ENTRY["upstream_updated_on"]

    # Pre-load canonical corpus Ayahs and QuranTokens (semantic word map + end-marker check)
    ayah_by_key: dict[str, Ayah] = {
        a.verse_key: a
        for a in Ayah.objects.filter(corpus=corpus).select_related("surah").order_by("number_in_corpus")
    }
    if not ayah_by_key:
        raise MutashabihatImportError(
            f"Corpus '{corpus.code}' has no Ayah rows. Import Quran Core Phase 1 foundation first."
        )

    word_tokens_by_ayah_pos: dict[tuple[int, int], QuranToken] = {}
    end_marker_pos_by_ayah: dict[int, int] = {}
    for tok in QuranToken.objects.filter(corpus=corpus).order_by("global_token_index"):
        if tok.token_kind == "word":
            word_tokens_by_ayah_pos[(tok.ayah_id, tok.position_in_ayah)] = tok
        elif tok.token_kind == "end_marker":
            end_marker_pos_by_ayah[tok.ayah_id] = tok.position_in_ayah

    # Optional verified Unicode script texts for research triage classification (NEVER approval)
    script_variant = (
        ScriptVariant.objects.filter(
            corpus=corpus,
            code=comparison_script_code,
            encoding_kind="unicode",
            is_active=True,
        ).first()
        or ScriptVariant.objects.filter(
            corpus=corpus,
            code=comparison_script_code,
            encoding_kind="unicode",
            validation_status="validated",
        ).first()
    )
    text_by_token_id: dict[int, str] = {}
    if script_variant is not None:
        text_by_token_id = dict(
            TokenScriptText.objects.filter(script_variant=script_variant).values_list("token_id", "text_raw")
        )

    def extract_canonical_span_text(ayah_obj: Ayah, wf: int, wt: int) -> str | None:
        if not text_by_token_id:
            return None
        parts: list[str] = []
        for pos in range(wf, wt + 1):
            tok = word_tokens_by_ayah_pos.get((ayah_obj.id, pos))
            if tok is None or tok.id not in text_by_token_id:
                return None
            parts.append(text_by_token_id[tok.id])
        sep = script_variant.token_join_separator if script_variant else " "
        return sep.join(parts)

    # Validate raw JSON structure completely BEFORE writing anything so malformed payloads fail atomically
    parsed_phrases: list[tuple[int, dict]] = []
    for pid_str, pdata in sorted(phrases_data.items(), key=lambda kv: int(kv[0]) if str(kv[0]).isdigit() else str(kv[0])):
        try:
            ext_pid = int(pid_str)
            if ext_pid < 1:
                raise ValueError("phrase_id must be >= 1")
        except Exception as exc:
            raise MutashabihatImportError(f"Invalid external phrase_id key: {pid_str!r}") from exc
        if not isinstance(pdata, dict):
            raise MutashabihatImportError(f"Phrase {ext_pid} payload must be a JSON object.")
        src = pdata.get("source")
        ayah_map = pdata.get("ayah")
        if not isinstance(src, dict) or not isinstance(ayah_map, dict):
            raise MutashabihatImportError(
                f"Phrase {ext_pid} must contain 'source' object and 'ayah' object."
            )
        src_key = str(src.get("key", "")).strip()
        if src_key not in ayah_by_key:
            raise MutashabihatImportError(
                f"Phrase {ext_pid} references unknown canonical source ayah '{src_key}' in corpus '{corpus.code}'."
            )
        src_from = _parse_int_positive(src.get("from"), "source.from", f"phrase {ext_pid}")
        src_to = _parse_int_positive(src.get("to"), "source.to", f"phrase {ext_pid}")
        if src_from > src_to:
            raise MutashabihatImportError(
                f"Phrase {ext_pid} has inverted source range [{src_from}, {src_to}]."
            )
        for decl_field in ("surahs", "ayahs", "count"):
            if decl_field in pdata and pdata[decl_field] is not None:
                val = pdata[decl_field]
                if isinstance(val, bool) or not isinstance(val, int) or val < 0:
                    raise MutashabihatImportError(
                        f"Phrase {ext_pid} has invalid declared counter '{decl_field}': {val!r}."
                    )
        for occ_vk, rng_list in ayah_map.items():
            if str(occ_vk) not in ayah_by_key:
                raise MutashabihatImportError(
                    f"Phrase {ext_pid} occurrence references unknown canonical ayah '{occ_vk}'."
                )
            if not isinstance(rng_list, list):
                raise MutashabihatImportError(
                    f"Phrase {ext_pid} ayah '{occ_vk}' ranges must be a list."
                )
            for idx, rng in enumerate(rng_list):
                if not isinstance(rng, list) or len(rng) != 2:
                    raise MutashabihatImportError(
                        f"Phrase {ext_pid} ayah '{occ_vk}' range #{idx} must be [from, to], got {rng!r}."
                    )
                wf = _parse_int_positive(rng[0], "word_from", f"phrase {ext_pid} @ {occ_vk}")
                wt = _parse_int_positive(rng[1], "word_to", f"phrase {ext_pid} @ {occ_vk}")
                if wf > wt:
                    raise MutashabihatImportError(
                        f"Phrase {ext_pid} @ {occ_vk} has inverted occurrence range [{wf}, {wt}]."
                    )
        parsed_phrases.append((ext_pid, pdata))

    for pv_vk in phrase_verses_data:
        if pv_vk not in ayah_by_key:
            raise MutashabihatImportError(
                f"phrase_verses.json references unknown canonical ayah '{pv_vk}' in corpus '{corpus.code}'."
            )

    with transaction.atomic():
        resource, _ = SourceResource.objects.get_or_create(
            code=resource_code,
            defaults={
                "provider": _MUTASHABIHAT_REGISTRY_ENTRY["provider"],
                "display_name": _MUTASHABIHAT_REGISTRY_ENTRY["display_name"],
                "official_url": _MUTASHABIHAT_REGISTRY_ENTRY["official_url"],
                "resource_kind": "mutashabihat",
                "default_authors": _MUTASHABIHAT_REGISTRY_ENTRY["original_authors"],
            },
        )

        # Look up or create immutable SourceVersion (coexistence across versions supported!)
        existing_by_sha = SourceVersion.objects.filter(
            resource=resource,
            archive_sha256=files["archive_sha256"],
        ).first()
        existing_by_label = SourceVersion.objects.filter(
            resource=resource,
            version_label=eff_version_label,
        ).first()

        if existing_by_sha is not None and existing_by_label is not None and existing_by_sha.id != existing_by_label.id:
            raise MutashabihatImportError(
                f"Version label '{eff_version_label}' collides with a different archive SHA-256 on '{resource_code}'."
            )
        if existing_by_label is not None and existing_by_label.archive_sha256 != files["archive_sha256"]:
            raise MutashabihatImportError(
                f"SourceVersion '{resource_code}@{eff_version_label}' already exists with archive SHA-256 "
                f"'{existing_by_label.archive_sha256}' != '{files['archive_sha256']}'. "
                "Provide a distinct --version-label for a newer upstream export."
            )

        if existing_by_sha is not None:
            sv = existing_by_sha
        else:
            sv = SourceVersion.objects.create(
                resource=resource,
                version_label=eff_version_label,
                upstream_updated_on=eff_updated_on,
                archive_filename=files["archive_filename"],
                archive_sha256=files["archive_sha256"],
                extracted_filename=files["extracted_filename"],
                extracted_sha256=files["extracted_sha256"],
                original_authors=_MUTASHABIHAT_REGISTRY_ENTRY["original_authors"],
                required_attribution=_MUTASHABIHAT_REGISTRY_ENTRY["required_attribution"],
                copyright_notice=_MUTASHABIHAT_REGISTRY_ENTRY["copyright_notice"],
                license_name=_MUTASHABIHAT_REGISTRY_ENTRY["license_name"],
                license_url=_MUTASHABIHAT_REGISTRY_ENTRY["license_url"],
                upstream_licence_field=_MUTASHABIHAT_REGISTRY_ENTRY["upstream_licence_field"],
                license_evidence=_MUTASHABIHAT_REGISTRY_ENTRY["license_evidence"],
                rights_status=_MUTASHABIHAT_REGISTRY_ENTRY["rights_status"],
                rights_cleared=False,
            )

        # Idempotent repeat import check
        existing_phrase_count = MutashabihatPhrase.objects.filter(
            corpus=corpus, source_version=sv
        ).count()
        existing_occ_count = MutashabihatOccurrence.objects.filter(
            corpus=corpus, source_version=sv
        ).count()
        if existing_phrase_count > 0:
            expected_raw_occs = sum(
                len(rngs) for _, pdata in parsed_phrases for rngs in pdata["ayah"].values()
            )
            if existing_phrase_count != len(parsed_phrases) or existing_occ_count < expected_raw_occs:
                raise MutashabihatImportError(
                    f"Existing Mutashabihat import for '{sv}' has inconsistent counts "
                    f"(phrases={existing_phrase_count}/{len(parsed_phrases)}, "
                    f"occs={existing_occ_count}/{expected_raw_occs})."
                )
            existing_batch = (
                SourceImportBatch.objects.filter(
                    source_version=sv,
                    importer_name="import_mutashabihat_core",
                )
                .order_by("-id")
                .first()
            )
            elapsed_ms = round((time.perf_counter() - started) * 1000.0, 2)
            return {
                "status": "PASS",
                "action": "noop_idempotent",
                "corpus_code": corpus.code,
                "source_version": str(sv),
                "source_version_id": sv.id,
                "import_batch_slug": existing_batch.slug if existing_batch else "",
                "archive_sha256": sv.archive_sha256,
                "phrases_sha256": files["phrases_sha256"],
                "phrase_verses_sha256": files["phrase_verses_sha256"],
                "counts": existing_batch.summary_counts if existing_batch else {
                    "phrases_imported": existing_phrase_count,
                    "raw_occurrences_imported": existing_occ_count,
                },
                "duration_ms": elapsed_ms,
            }

        eff_run_id = run_id or f"mut-{corpus.code}-{sv.version_label}-{files['phrases_sha256'][:10]}"
        batch_slug = f"mutashabihat-{corpus.code}-{sv.version_label}-{files['phrases_sha256'][:8]}"[:100]
        if SourceImportBatch.objects.filter(slug=batch_slug).exists():
            batch_slug = f"{batch_slug[:88]}-{int(time.time()) % 1000000}"

        batch = SourceImportBatch.objects.create(
            slug=batch_slug,
            run_id=eff_run_id[:64],
            source_version=sv,
            importer_name="import_mutashabihat_core",
            status="staged",
            imported_by=imported_by,
        )

        # 1. Preserve source manifest & phrase_verses.json reverse index in RawSourceRecord
        RawSourceRecord.objects.create(
            import_batch=batch,
            record_kind="mutashabihat_source_manifest",
            external_key=f"{resource.code}@{sv.version_label}",
            payload_json={
                **files["extracted_manifest"],
                "archive_filename": files["archive_filename"],
                "archive_sha256": files["archive_sha256"],
                "phrases_count": len(parsed_phrases),
                "phrase_verses_ayah_count": len(phrase_verses_data),
                "comparison_script": str(script_variant) if script_variant else None,
            },
            anomaly_flags=[],
        )

        pv_raw_objs: list[RawSourceRecord] = []
        for pv_vk, pids in sorted(phrase_verses_data.items(), key=lambda kv: ayah_by_key[kv[0]].number_in_corpus):
            payload = {"ayah_key": pv_vk, "phrase_ids": pids}
            pv_raw_objs.append(
                RawSourceRecord(
                    import_batch=batch,
                    record_kind="mutashabihat_phrase_verses_entry",
                    external_key=pv_vk,
                    payload_json=payload,
                    raw_payload_sha256=canonical_json_sha256(payload),
                    anomaly_flags=[],
                )
            )
        if pv_raw_objs:
            RawSourceRecord.objects.bulk_create(pv_raw_objs, batch_size=1000)

        # 2. Ingest all phrases & occurrences preserving exact raw evidence and anomaly classifications
        stats = {
            "phrases_imported": 0,
            "raw_occurrences_imported": 0,
            "normalized_valid_distinct_occurrences": 0,
            "structurally_valid_phrases": 0,
            "oob_source_ranges": 0,
            "oob_source_hits_end_marker": 0,
            "oob_source_beyond_ayah": 0,
            "oob_occurrence_ranges": 0,
            "oob_occurrence_hits_end_marker": 0,
            "oob_occurrence_beyond_ayah": 0,
            "source_range_disagreements": 0,
            "omitted_source_relationships": 0,
            "declared_vs_exported_count_gaps_phrases": 0,
            "declared_vs_exported_total_occ_gap": 0,
            "total_declared_occurrences": 0,
            "exact_duplicate_occurrences": 0,
            "distinct_multi_occ_same_ayah_groups": 0,
            "low_overlap_morphological": 0,
            "low_overlap_ambiguous_zero": 0,
            "distinct_referenced_ayahs_in_phrases": 0,
            "distinct_referenced_ayahs_in_phrase_verses": len(phrase_verses_data),
            "approved_phrases": 0,
            "approved_occurrences": 0,
        }
        referenced_ayah_keys: set[str] = set()
        match_kind_counts: dict[str, int] = defaultdict(int)
        review_status_phrase_counts: dict[str, int] = defaultdict(int)
        review_status_occ_counts: dict[str, int] = defaultdict(int)

        # Stage RawSourceRecords for phrases first in bulk for high throughput
        phrase_raw_objs: list[RawSourceRecord] = []
        phrase_staging_meta: list[dict] = []

        for ext_pid, pdata in parsed_phrases:
            src = pdata["source"]
            src_key = str(src["key"])
            src_ayah = ayah_by_key[src_key]
            src_from = int(src["from"])
            src_to = int(src["to"])
            sem_count = src_ayah.semantic_words_count
            end_pos = end_marker_pos_by_ayah.get(src_ayah.id, sem_count + 1)

            ayah_map: dict[str, list[list[int]]] = pdata["ayah"]
            src_in_ayah = src_key in ayah_map
            src_in_pv = (
                (ext_pid in phrase_verses_data.get(src_key, []))
                if phrase_verses_data
                else src_in_ayah
            )

            src_valid = (1 <= src_from <= src_to <= sem_count)
            src_anomalies: list[str] = []
            if not src_valid:
                stats["oob_source_ranges"] += 1
                if src_to == end_pos:
                    stats["oob_source_hits_end_marker"] += 1
                    src_anomalies.append("source_oob_hits_end_marker")
                else:
                    stats["oob_source_beyond_ayah"] += 1
                    src_anomalies.append("source_oob_beyond_ayah")
            else:
                stats["structurally_valid_phrases"] += 1

            disagreement_kind = ""
            if src_in_ayah:
                disagreement_kind = classify_source_range_disagreement(
                    src_from, src_to, src_valid, ayah_map[src_key], sem_count
                )
                if disagreement_kind:
                    stats["source_range_disagreements"] += 1
                    src_anomalies.append("source_range_disagreement")
                    src_anomalies.append(f"disagreement:{disagreement_kind}")
            else:
                stats["omitted_source_relationships"] += 1
                src_anomalies.append("source_omitted_from_occurrences")
                if not src_in_pv:
                    src_anomalies.append("source_omitted_from_phrase_verses")

            raw_occ_total = sum(len(rngs) for rngs in ayah_map.values())
            decl_surahs = pdata.get("surahs")
            decl_ayahs = pdata.get("ayahs")
            decl_count = pdata.get("count")
            if decl_count is not None:
                stats["total_declared_occurrences"] += int(decl_count)
            gap = (int(decl_count) - raw_occ_total) if decl_count is not None else 0
            has_gap = (
                gap != 0
                or (decl_ayahs is not None and int(decl_ayahs) != len(ayah_map))
                or (
                    decl_surahs is not None
                    and int(decl_surahs) != len({ayah_by_key[k].surah_id for k in ayah_map})
                )
            )
            if has_gap:
                stats["declared_vs_exported_count_gaps_phrases"] += 1
                stats["declared_vs_exported_total_occ_gap"] += gap
                if gap > 0:
                    src_anomalies.append("declared_exceeds_exported_count")
                elif gap < 0:
                    src_anomalies.append("exported_exceeds_declared_count")
                else:
                    src_anomalies.append("declared_surah_or_ayah_count_mismatch")

            phrase_payload = {"phrase_id": ext_pid, **pdata}
            phrase_raw_objs.append(
                RawSourceRecord(
                    import_batch=batch,
                    record_kind="mutashabihat_phrase",
                    external_key=str(ext_pid),
                    payload_json=phrase_payload,
                    raw_payload_sha256=canonical_json_sha256(phrase_payload),
                    anomaly_flags=src_anomalies,
                )
            )
            phrase_staging_meta.append({
                "ext_pid": ext_pid,
                "pdata": pdata,
                "src_ayah": src_ayah,
                "src_from": src_from,
                "src_to": src_to,
                "src_valid": src_valid,
                "src_in_ayah": src_in_ayah,
                "src_in_pv": src_in_pv,
                "disagreement_kind": disagreement_kind,
                "decl_surahs": decl_surahs,
                "decl_ayahs": decl_ayahs,
                "decl_count": decl_count,
                "raw_occ_total": raw_occ_total,
                "has_gap": has_gap,
                "gap": gap,
                "anomalies": src_anomalies,
            })

        RawSourceRecord.objects.bulk_create(phrase_raw_objs, batch_size=1000)
        phrase_raw_by_ext = dict(
            RawSourceRecord.objects.filter(
                import_batch=batch,
                record_kind="mutashabihat_phrase",
            ).values_list("external_key", "id")
        )

        # Create MutashabihatPhrase rows
        phrase_objs: list[MutashabihatPhrase] = []
        for meta in phrase_staging_meta:
            src_ayah = meta["src_ayah"]
            src_from = meta["src_from"]
            src_to = meta["src_to"]
            src_valid = meta["src_valid"]
            st_tok = word_tokens_by_ayah_pos.get((src_ayah.id, src_from)) if src_valid else None
            et_tok = word_tokens_by_ayah_pos.get((src_ayah.id, src_to)) if src_valid else None
            if src_valid and (st_tok is None or et_tok is None):
                raise MutashabihatImportError(
                    f"Canonical word tokens missing for valid source range {src_ayah.verse_key} [{src_from}..{src_to}]."
                )

            if not src_valid:
                p_status = "blocked"
            elif meta["disagreement_kind"] or not meta["src_in_ayah"] or meta["has_gap"]:
                p_status = "needs_review"
            else:
                p_status = "staged"

            review_status_phrase_counts[p_status] += 1
            phrase_objs.append(
                MutashabihatPhrase(
                    corpus=corpus,
                    source_version=sv,
                    import_batch=batch,
                    raw_source_record_id=phrase_raw_by_ext[str(meta["ext_pid"])],
                    external_phrase_id=meta["ext_pid"],
                    source_ayah=src_ayah,
                    original_source_word_from=src_from,
                    original_source_word_to=src_to,
                    source_word_from=src_from,
                    source_word_to=src_to,
                    source_start_token=st_tok,
                    source_end_token=et_tok,
                    source_range_valid=src_valid,
                    upstream_declared_surahs=meta["decl_surahs"],
                    upstream_declared_ayahs=meta["decl_ayahs"],
                    upstream_declared_count=meta["decl_count"],
                    raw_occurrence_count=meta["raw_occ_total"],
                    source_in_exported_occurrences=meta["src_in_ayah"],
                    source_in_phrase_verses_index=meta["src_in_pv"],
                    has_source_range_disagreement=bool(meta["disagreement_kind"]),
                    source_range_disagreement_kind=meta["disagreement_kind"],
                    has_declared_count_gap=meta["has_gap"],
                    declared_count_gap=meta["gap"],
                    anomaly_flags=meta["anomalies"],
                    review_status=p_status,
                )
            )

        MutashabihatPhrase.objects.bulk_create(phrase_objs, batch_size=500)
        stats["phrases_imported"] = len(phrase_objs)
        phrase_by_ext: dict[int, MutashabihatPhrase] = {
            p.external_phrase_id: p
            for p in MutashabihatPhrase.objects.filter(corpus=corpus, source_version=sv)
            .select_related("source_ayah")
        }

        # Stage RawSourceRecords for all 3,558 occurrences
        occ_raw_objs: list[RawSourceRecord] = []
        occ_staging_meta: list[dict] = []

        for meta in phrase_staging_meta:
            ext_pid = meta["ext_pid"]
            phrase_obj = phrase_by_ext[ext_pid]
            src_ayah = meta["src_ayah"]
            ayah_map: dict[str, list[list[int]]] = meta["pdata"]["ayah"]

            # Reference text for research comparison only (if source OOB, fall back strictly for
            # triage text comparison to valid ayah[source.key] while flagging source OOB)
            ref_text = None
            ref_via_fallback = False
            if meta["src_valid"]:
                ref_text = extract_canonical_span_text(src_ayah, meta["src_from"], meta["src_to"])
            elif src_ayah.verse_key in ayah_map:
                cand_from, cand_to = int(ayah_map[src_ayah.verse_key][0][0]), int(ayah_map[src_ayah.verse_key][0][1])
                if 1 <= cand_from <= cand_to <= src_ayah.semantic_words_count:
                    ref_text = extract_canonical_span_text(src_ayah, cand_from, cand_to)
                    ref_via_fallback = True

            for occ_vk, rng_list in sorted(
                ayah_map.items(), key=lambda kv: ayah_by_key[kv[0]].number_in_corpus
            ):
                referenced_ayah_keys.add(occ_vk)
                occ_ayah = ayah_by_key[occ_vk]
                occ_sem_count = occ_ayah.semantic_words_count
                occ_end_pos = end_marker_pos_by_ayah.get(occ_ayah.id, occ_sem_count + 1)

                distinct_ranges_in_ayah = {(int(r[0]), int(r[1])) for r in rng_list}
                if len(distinct_ranges_in_ayah) > 1:
                    stats["distinct_multi_occ_same_ayah_groups"] += 1

                seen_ranges_in_ayah: dict[tuple[int, int], int] = {}
                for seq_idx, rng in enumerate(rng_list):
                    wf, wt = int(rng[0]), int(rng[1])
                    range_key = (wf, wt)
                    is_dup = range_key in seen_ranges_in_ayah
                    first_seq_idx = seen_ranges_in_ayah.get(range_key)
                    if not is_dup:
                        seen_ranges_in_ayah[range_key] = seq_idx

                    occ_valid = (1 <= wf <= wt <= occ_sem_count)
                    occ_anomalies: list[str] = []
                    if not meta["src_valid"]:
                        occ_anomalies.append("phrase_source_range_oob")
                    if ref_via_fallback:
                        occ_anomalies.append("compared_against_source_ayah_entry_due_to_source_oob")

                    if is_dup:
                        stats["exact_duplicate_occurrences"] += 1
                        occ_anomalies.append("exact_duplicate_occurrence")
                        match_kind = "exact_duplicate"
                        jacc = None
                        o_status = "duplicate_quarantined"
                    elif not occ_valid:
                        stats["oob_occurrence_ranges"] += 1
                        if wt == occ_end_pos:
                            stats["oob_occurrence_hits_end_marker"] += 1
                            occ_anomalies.append("occurrence_oob_hits_end_marker")
                        else:
                            stats["oob_occurrence_beyond_ayah"] += 1
                            occ_anomalies.append("occurrence_oob_beyond_ayah")
                        match_kind = "invalid_range"
                        jacc = None
                        o_status = "blocked"
                    else:
                        occ_text = extract_canonical_span_text(occ_ayah, wf, wt)
                        match_kind, jacc, shared_tri = classify_occurrence_text_similarity(ref_text, occ_text)
                        if match_kind == "morphological_variation":
                            stats["low_overlap_morphological"] += 1
                            occ_anomalies.append("low_overlap_likely_morphological")
                            o_status = "needs_review"
                        elif match_kind == "ambiguous_zero_overlap":
                            stats["low_overlap_ambiguous_zero"] += 1
                            occ_anomalies.append("low_overlap_ambiguous_zero_overlap")
                            o_status = "needs_review"
                        elif occ_ayah.id == src_ayah.id and meta["disagreement_kind"]:
                            occ_anomalies.append(f"source_range_disagreement:{meta['disagreement_kind']}")
                            o_status = "needs_review"
                        else:
                            o_status = "staged"

                    if len(distinct_ranges_in_ayah) > 1:
                        occ_anomalies.append("multiple_distinct_occurrences_in_ayah")

                    ext_key = f"{ext_pid}:{occ_vk}:{seq_idx}"
                    occ_payload = {
                        "phrase_id": ext_pid,
                        "ayah_key": occ_vk,
                        "word_from": wf,
                        "word_to": wt,
                        "raw_sequence_index": seq_idx,
                        "is_exact_duplicate": is_dup,
                    }
                    occ_raw_objs.append(
                        RawSourceRecord(
                            import_batch=batch,
                            record_kind="mutashabihat_occurrence",
                            external_key=ext_key,
                            payload_json=occ_payload,
                            raw_payload_sha256=canonical_json_sha256(occ_payload),
                            anomaly_flags=occ_anomalies,
                        )
                    )
                    occ_staging_meta.append({
                        "ext_key": ext_key,
                        "phrase": phrase_obj,
                        "ayah": occ_ayah,
                        "seq_idx": seq_idx,
                        "wf": wf,
                        "wt": wt,
                        "occ_valid": occ_valid,
                        "is_source_ayah": occ_ayah.id == src_ayah.id,
                        "matches_source_range": (
                            occ_ayah.id == src_ayah.id
                            and wf == meta["src_from"]
                            and wt == meta["src_to"]
                        ),
                        "is_dup": is_dup,
                        "first_seq_idx": first_seq_idx,
                        "match_kind": match_kind,
                        "jacc": jacc,
                        "anomalies": occ_anomalies,
                        "review_status": o_status,
                    })

        RawSourceRecord.objects.bulk_create(occ_raw_objs, batch_size=1000)
        occ_raw_by_ext = dict(
            RawSourceRecord.objects.filter(
                import_batch=batch,
                record_kind="mutashabihat_occurrence",
            ).values_list("external_key", "id")
        )

        # Create primary (non-duplicate) occurrences first, then link duplicate rows to duplicate_of
        primary_occ_objs: list[MutashabihatOccurrence] = []
        dup_staging: list[dict] = []

        for om in occ_staging_meta:
            match_kind_counts[om["match_kind"]] += 1
            review_status_occ_counts[om["review_status"]] += 1
            if om["is_dup"]:
                dup_staging.append(om)
                continue

            st_tok = word_tokens_by_ayah_pos.get((om["ayah"].id, om["wf"])) if om["occ_valid"] else None
            et_tok = word_tokens_by_ayah_pos.get((om["ayah"].id, om["wt"])) if om["occ_valid"] else None
            if om["occ_valid"] and (st_tok is None or et_tok is None):
                raise MutashabihatImportError(
                    f"Canonical word tokens missing for {om['ayah'].verse_key} [{om['wf']}..{om['wt']}]."
                )
            if om["occ_valid"]:
                stats["normalized_valid_distinct_occurrences"] += 1

            primary_occ_objs.append(
                MutashabihatOccurrence(
                    corpus=corpus,
                    source_version=sv,
                    phrase=om["phrase"],
                    ayah=om["ayah"],
                    raw_source_record_id=occ_raw_by_ext[om["ext_key"]],
                    raw_sequence_index=om["seq_idx"],
                    is_editorial_addition=False,
                    original_word_from=om["wf"],
                    original_word_to=om["wt"],
                    word_from=om["wf"],
                    word_to=om["wt"],
                    start_token=st_tok,
                    end_token=et_tok,
                    start_global_token_index=st_tok.global_token_index if st_tok else None,
                    end_global_token_index=et_tok.global_token_index if et_tok else None,
                    range_valid=om["occ_valid"],
                    is_source_ayah=om["is_source_ayah"],
                    matches_source_range=om["matches_source_range"],
                    is_exact_duplicate=False,
                    duplicate_of=None,
                    match_kind=om["match_kind"],
                    jaccard_word_overlap=om["jacc"],
                    anomaly_flags=om["anomalies"],
                    review_status=om["review_status"],
                )
            )

        MutashabihatOccurrence.objects.bulk_create(primary_occ_objs, batch_size=1000)

        if dup_staging:
            primary_lookup = {
                (o.phrase_id, o.ayah_id, o.raw_sequence_index): o
                for o in MutashabihatOccurrence.objects.filter(
                    corpus=corpus,
                    source_version=sv,
                    is_exact_duplicate=False,
                )
            }
            dup_occ_objs: list[MutashabihatOccurrence] = []
            phrases_with_dups: set[int] = set()
            for om in dup_staging:
                primary = primary_lookup[(om["phrase"].id, om["ayah"].id, om["first_seq_idx"])]
                phrases_with_dups.add(om["phrase"].id)
                st_tok = word_tokens_by_ayah_pos.get((om["ayah"].id, om["wf"])) if om["occ_valid"] else None
                et_tok = word_tokens_by_ayah_pos.get((om["ayah"].id, om["wt"])) if om["occ_valid"] else None
                dup_occ_objs.append(
                    MutashabihatOccurrence(
                        corpus=corpus,
                        source_version=sv,
                        phrase=om["phrase"],
                        ayah=om["ayah"],
                        raw_source_record_id=occ_raw_by_ext[om["ext_key"]],
                        raw_sequence_index=om["seq_idx"],
                        is_editorial_addition=False,
                        original_word_from=om["wf"],
                        original_word_to=om["wt"],
                        word_from=om["wf"],
                        word_to=om["wt"],
                        start_token=st_tok,
                        end_token=et_tok,
                        start_global_token_index=st_tok.global_token_index if st_tok else None,
                        end_global_token_index=et_tok.global_token_index if et_tok else None,
                        range_valid=om["occ_valid"],
                        is_source_ayah=om["is_source_ayah"],
                        matches_source_range=om["matches_source_range"],
                        is_exact_duplicate=True,
                        duplicate_of=primary,
                        match_kind="exact_duplicate",
                        jaccard_word_overlap=None,
                        anomaly_flags=om["anomalies"],
                        review_status=om["review_status"],
                    )
                )
            MutashabihatOccurrence.objects.bulk_create(dup_occ_objs, batch_size=500)
            for pid in phrases_with_dups:
                p_obj = MutashabihatPhrase.objects.get(pk=pid)
                flags = list(p_obj.anomaly_flags)
                if "has_exact_duplicate_occurrence" not in flags:
                    flags.append("has_exact_duplicate_occurrence")
                p_obj.has_duplicate_occurrences = True
                p_obj.anomaly_flags = flags
                if p_obj.review_status == "staged":
                    review_status_phrase_counts["staged"] -= 1
                    review_status_phrase_counts["needs_review"] += 1
                    p_obj.review_status = "needs_review"
                p_obj.save(update_fields=["has_duplicate_occurrences", "anomaly_flags", "review_status", "updated_at"])

        # Recompute exact derived counters on every imported MutashabihatPhrase
        occs_by_pid: dict[int, list[tuple]] = defaultdict(list)
        for pid, ayah_id, surah_id, r_valid, is_dup, r_status in (
            MutashabihatOccurrence.objects.filter(corpus=corpus, source_version=sv)
            .values_list(
                "phrase_id",
                "ayah_id",
                "ayah__surah_id",
                "range_valid",
                "is_exact_duplicate",
                "review_status",
            )
        ):
            occs_by_pid[pid].append((ayah_id, surah_id, r_valid, is_dup, r_status))

        phrases_to_update: list[MutashabihatPhrase] = []
        for p in MutashabihatPhrase.objects.filter(corpus=corpus, source_version=sv):
            rows = occs_by_pid.get(p.id, [])
            norm_rows = [
                r for r in rows
                if r[2] and not r[3] and r[4] not in {"rejected", "excluded", "duplicate_quarantined", "blocked", "superseded"}
            ]
            appr_rows = [r for r in rows if r[2] and not r[3] and r[4] == "approved"]
            p.raw_occurrence_count = len(rows)
            p.normalized_occurrence_count = len(norm_rows)
            p.normalized_ayah_count = len({r[0] for r in norm_rows})
            p.normalized_surah_count = len({r[1] for r in norm_rows})
            p.approved_occurrence_count = len(appr_rows)
            p.approved_ayah_count = len({r[0] for r in appr_rows})
            p.approved_surah_count = len({r[1] for r in appr_rows})
            phrases_to_update.append(p)

        MutashabihatPhrase.objects.bulk_update(
            phrases_to_update,
            [
                "raw_occurrence_count",
                "normalized_occurrence_count",
                "normalized_ayah_count",
                "normalized_surah_count",
                "approved_occurrence_count",
                "approved_ayah_count",
                "approved_surah_count",
            ],
            batch_size=500,
        )

        stats["raw_occurrences_imported"] = len(occ_staging_meta)
        stats["distinct_referenced_ayahs_in_phrases"] = len(referenced_ayah_keys)
        stats["valid_distinct_occurrences_on_valid_source_phrases"] = sum(
            1 for om in occ_staging_meta
            if om["occ_valid"] and not om["is_dup"] and om["phrase"].source_range_valid
        )
        stats["valid_distinct_occurrences_on_blocked_source_phrases"] = sum(
            1 for om in occ_staging_meta
            if om["occ_valid"] and not om["is_dup"] and not om["phrase"].source_range_valid
        )

        summary = {
            **stats,
            "match_kind_breakdown": dict(sorted(match_kind_counts.items())),
            "phrase_review_status_breakdown": dict(sorted(review_status_phrase_counts.items())),
            "occurrence_review_status_breakdown": dict(sorted(review_status_occ_counts.items())),
            "comparison_script": str(script_variant) if script_variant else None,
        }
        batch.summary_counts = summary
        batch.report_json = {
            "files": files["extracted_manifest"],
            "archive_sha256": sv.archive_sha256,
            "summary": summary,
        }
        batch.status = "validated"
        batch.save(update_fields=["summary_counts", "report_json", "status"])

    elapsed_ms = round((time.perf_counter() - started) * 1000.0, 2)
    return {
        "status": "PASS",
        "action": "imported",
        "corpus_code": corpus.code,
        "source_version": str(sv),
        "source_version_id": sv.id,
        "import_batch_slug": batch.slug,
        "archive_sha256": sv.archive_sha256,
        "phrases_sha256": files["phrases_sha256"],
        "phrase_verses_sha256": files["phrase_verses_sha256"],
        "counts": summary,
        "duration_ms": elapsed_ms,
    }
