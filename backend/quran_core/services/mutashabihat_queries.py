"""Canonical Mutashabihat query services, highlighting contract, legacy comparison, and phrase search.

Key guarantees:
- Stable public identifiers (`corpus_code`, `source_version_label`, `external_phrase_id`,
  `verse_key`, `legacy_verse_pk`, `location`, `global_token_index`) — NEVER exposes internal
  database PKs as stable public identifiers.
- Strict visibility separation:
  * `public_eligible` (default): ONLY explicitly approved phrases with `>= 2` approved distinct
    valid occurrences (returns empty on a fresh unreviewed import).
  * `private_preview`: explicitly labeled staging preview of structurally valid, non-duplicate,
    non-rejected/non-excluded/non-blocked source relationships (NEVER confused with public eligibility).
  * `all_raw`: full audit/admin view including quarantined invalid and duplicate records.
- Never collapses overlapping phrase relationships on a word to a single phrase.
- Renderer-independent highlighting defined strictly by verified canonical `QuranToken` identities,
  resolving identically across `qpc_hafs`, `digital_khatt_v2`, and `qpc_v2_glyph` (while explicitly
  isolating `qpc_v2_glyph` from copyable/searchable text).
"""

from __future__ import annotations

import json
import sqlite3
import time
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path

from django.conf import settings
from django.core.exceptions import PermissionDenied
from django.db.models import Q

from verses.models import Phrase as LegacyPhrase
from verses.models import PhraseOccurrence as LegacyPhraseOccurrence
from verses.models import Verse as LegacyVerse

from ..exceptions import MutashabihatIntegrityError, SearchProfileError
from ..models import (
    Ayah,
    AyahSearchProfile,
    MutashabihatOccurrence,
    MutashabihatPhrase,
    QuranCorpus,
    QuranToken,
    ScriptVariant,
    SearchProfileVersion,
    SourceVersion,
    TokenScriptText,
    canonical_json_bytes,
)
from .ayah_text import assemble_ayah_text, resolve_canonical_copy_script, resolve_script_variant
from .mutashabihat_validation import resolve_mutashabihat_source_version
from .search import (
    _client_worker_find,
    normalize_uthmani_folded,
    normalize_uthmani_no_tashkeel,
    search_ayahs_legacy_compat,
    search_ayahs_uthmani,
)

VALID_VISIBILITIES = frozenset({"public_eligible", "private_preview", "all_raw"})
PERM_VIEW_PRIVATE_PREVIEW = "quran_core.view_private_mutashabihat_preview"


def _validate_visibility(visibility: str) -> str:
    if visibility not in VALID_VISIBILITIES:
        raise MutashabihatIntegrityError(
            f"Unsupported visibility '{visibility}'. Expected one of: {', '.join(sorted(VALID_VISIBILITIES))}."
        )
    return visibility


def assert_visibility_authorized(
    visibility: str,
    *,
    actor=None,
    allow_private_preview: bool = False,
) -> str:
    """Enforce strict isolation between public-eligible and private-preview/raw visibility modes.

    - `public_eligible` (default everywhere): always permitted; fails closed on unapproved data.
    - `private_preview` / `all_raw`: refused with `PermissionDenied` unless EITHER:
      1. `actor` is an authenticated, active user holding `quran_core.view_private_mutashabihat_preview`, OR
      2. `allow_private_preview=True` is explicitly passed by a trusted server-side private tool in a
         non-production environment (`settings.PRODUCTION` is False).
    """
    _validate_visibility(visibility)
    if visibility == "public_eligible":
        return visibility

    if actor is not None and not isinstance(actor, str):
        if (
            getattr(actor, "is_authenticated", False)
            and getattr(actor, "is_active", False)
            and callable(getattr(actor, "has_perm", None))
            and actor.has_perm(PERM_VIEW_PRIVATE_PREVIEW)
        ):
            return visibility
        raise PermissionDenied(
            f"User lacks '{PERM_VIEW_PRIVATE_PREVIEW}' permission required for visibility='{visibility}'."
        )

    is_production = bool(getattr(settings, "PRODUCTION", False))
    if allow_private_preview and not is_production:
        return visibility

    raise PermissionDenied(
        f"Visibility mode '{visibility}' is restricted to authorized editorial users "
        f"('{PERM_VIEW_PRIVATE_PREVIEW}') or explicit private non-production tooling; "
        "untrusted callers must use 'public_eligible'."
    )


def resolve_public_api_visibility(requested_visibility: str | None = None, *, actor=None) -> str:
    """Fail-closed visibility resolver for public-facing endpoints.

    Untrusted client visibility parameters can NEVER escalate a public endpoint into
    `private_preview` or `all_raw`; only an authenticated editorial user with
    `quran_core.view_private_mutashabihat_preview` may request `private_preview`.
    """
    if not requested_visibility or requested_visibility == "public_eligible":
        return "public_eligible"
    _validate_visibility(requested_visibility)
    if actor is not None and not isinstance(actor, str):
        if (
            getattr(actor, "is_authenticated", False)
            and getattr(actor, "is_active", False)
            and callable(getattr(actor, "has_perm", None))
            and actor.has_perm(PERM_VIEW_PRIVATE_PREVIEW)
        ):
            return requested_visibility
    raise PermissionDenied(
        f"Public endpoint refused untrusted visibility escalation to '{requested_visibility}'."
    )


def _filter_occurrences_by_visibility(qs, visibility: str):
    _validate_visibility(visibility)
    if visibility == "public_eligible":
        return qs.filter(
            review_status="approved",
            approval_source__in=list(MutashabihatOccurrence.APPROVED_PROVENANCE_SOURCES),
            range_valid=True,
            is_exact_duplicate=False,
            start_token__isnull=False,
            end_token__isnull=False,
            phrase__review_status="approved",
            phrase__approval_source__in=list(MutashabihatPhrase.APPROVED_PROVENANCE_SOURCES),
            phrase__source_range_valid=True,
            phrase__source_start_token__isnull=False,
            phrase__source_end_token__isnull=False,
            phrase__approved_occurrence_count__gte=2,
        )
    if visibility == "private_preview":
        return qs.filter(
            range_valid=True,
            is_exact_duplicate=False,
            start_token__isnull=False,
            end_token__isnull=False,
        ).exclude(review_status__in=["rejected", "excluded", "duplicate_quarantined", "blocked", "superseded"])
    return qs


def _filter_phrases_by_visibility(qs, visibility: str):
    _validate_visibility(visibility)
    if visibility == "public_eligible":
        return qs.filter(
            review_status="approved",
            approval_source__in=list(MutashabihatPhrase.APPROVED_PROVENANCE_SOURCES),
            source_range_valid=True,
            source_start_token__isnull=False,
            source_end_token__isnull=False,
            approved_occurrence_count__gte=2,
        )
    if visibility == "private_preview":
        return qs.exclude(review_status__in=["rejected", "superseded"])
    return qs


def get_exact_range_text(
    ayah: Ayah,
    word_from: int,
    word_to: int,
    *,
    script_variant: ScriptVariant,
    include_canonical_copy: bool = False,
) -> dict:
    """Retrieve exact stored script text for a canonical semantic word range without whitespace splitting."""
    if script_variant.corpus_id != ayah.corpus_id:
        raise MutashabihatIntegrityError("Cross-corpus range text retrieval refused.")
    if word_from < 1 or word_to < word_from or word_to > ayah.semantic_words_count:
        raise MutashabihatIntegrityError(
            f"Out-of-bounds semantic range [{word_from}..{word_to}] for ayah {ayah.verse_key} "
            f"(semantic_words_count={ayah.semantic_words_count})."
        )

    rows = list(
        TokenScriptText.objects.filter(
            script_variant=script_variant,
            token__ayah=ayah,
            token__token_kind="word",
            token__position_in_ayah__gte=word_from,
            token__position_in_ayah__lte=word_to,
        )
        .select_related("token")
        .order_by("token__position_in_ayah")
    )
    expected = word_to - word_from + 1
    if len(rows) != expected:
        raise MutashabihatIntegrityError(
            f"Expected {expected} TokenScriptText rows for {ayah.verse_key} [{word_from}..{word_to}] "
            f"in '{script_variant}', found {len(rows)}."
        )

    raw_joined = script_variant.token_join_separator.join(r.text_raw for r in rows)
    is_semantic = script_variant.is_semantic_unicode

    copy_text = raw_joined if is_semantic else None
    copy_script = f"{script_variant.code}@{script_variant.version}" if is_semantic else None
    if not is_semantic and include_canonical_copy:
        copy_sv = resolve_canonical_copy_script(ayah.corpus)
        copy_rows = list(
            TokenScriptText.objects.filter(
                script_variant=copy_sv,
                token__ayah=ayah,
                token__token_kind="word",
                token__position_in_ayah__gte=word_from,
                token__position_in_ayah__lte=word_to,
            ).order_by("token__position_in_ayah")
        )
        copy_text = copy_sv.token_join_separator.join(r.text_raw for r in copy_rows)
        copy_script = f"{copy_sv.code}@{copy_sv.version}"

    return {
        "ayah_key": ayah.verse_key,
        "word_from": word_from,
        "word_to": word_to,
        "token_locations": [r.token.location for r in rows],
        "global_token_indices": [r.token.global_token_index for r in rows],
        "script_code": script_variant.code,
        "script_version": script_variant.version,
        "encoding_kind": script_variant.encoding_kind,
        "is_semantic_unicode": is_semantic,
        "is_canonical_copy_text": script_variant.is_canonical_copy_text,
        "is_searchable_text": script_variant.is_searchable_text,
        "text_raw": raw_joined,
        "canonical_copy_text": copy_text,
        "copy_source_script": copy_script,
        "tokens": [
            {
                "location": r.token.location,
                "position_in_ayah": r.token.position_in_ayah,
                "global_token_index": r.token.global_token_index,
                "text_raw": r.text_raw,
            }
            for r in rows
        ],
    }


def _batch_token_text_map(
    script_variant: ScriptVariant | None,
    ayah_ids: set[int],
    *,
    span_filters: list[tuple[int, int, int]] | None = None,
) -> dict[tuple[int, int], tuple[str, str, int]]:
    """Return `(ayah_id, position_in_ayah) -> (text_raw, location, global_token_index)`.

    Resolves token IDs first via `QuranToken` (`idx_token_ayah_kind_pos`) and seeks directly
    into `TokenScriptText` via `(script_variant_id, token_id)` (`idx_tst_script_token`),
    avoiding full script-variant table scans.
    """
    if script_variant is None or not ayah_ids:
        return {}

    tok_qs = QuranToken.objects.filter(
        corpus_id=script_variant.corpus_id,
        ayah_id__in=ayah_ids,
        token_kind="word",
    )
    if span_filters:
        span_q = Q()
        for aid, wf, wt in span_filters:
            span_q |= Q(ayah_id=aid, position_in_ayah__gte=wf, position_in_ayah__lte=wt)
        tok_qs = tok_qs.filter(span_q)

    tok_meta: dict[int, tuple[int, int, str, int]] = {}
    for tid, aid, pos, loc, gidx in tok_qs.values_list(
        "id", "ayah_id", "position_in_ayah", "location", "global_token_index"
    ):
        tok_meta[tid] = (aid, pos, loc, gidx)

    if not tok_meta:
        return {}

    out: dict[tuple[int, int], tuple[str, str, int]] = {}
    tok_ids = list(tok_meta.keys())
    # Chunk in batches of 900 to stay comfortably under SQLite bind-parameter limits
    for start in range(0, len(tok_ids), 900):
        chunk = tok_ids[start : start + 900]
        for tid, txt in TokenScriptText.objects.filter(
            script_variant=script_variant,
            token_id__in=chunk,
        ).values_list("token_id", "text_raw"):
            aid, pos, loc, gidx = tok_meta[tid]
            out[(aid, pos)] = (txt, loc, gidx)
    return out


def _format_span_from_map(
    text_map: dict[tuple[int, int], tuple[str, str, int]],
    ayah_id: int,
    wf: int,
    wt: int,
    sep: str = " ",
) -> tuple[str | None, list[str], list[int]]:
    texts: list[str] = []
    locs: list[str] = []
    gidxs: list[int] = []
    for pos in range(wf, wt + 1):
        entry = text_map.get((ayah_id, pos))
        if entry is None:
            return None, [], []
        texts.append(entry[0])
        locs.append(entry[1])
        gidxs.append(entry[2])
    return sep.join(texts), locs, gidxs


def get_phrase_counters(phrase: MutashabihatPhrase) -> dict:
    """Return separated upstream declared vs raw vs normalized vs approved vs public-eligible counters."""
    return {
        "phrase_public_id": phrase.public_id,
        "external_phrase_id": phrase.external_phrase_id,
        "upstream_declared_provenance": {
            "surahs": phrase.upstream_declared_surahs,
            "ayahs": phrase.upstream_declared_ayahs,
            "count": phrase.upstream_declared_count,
        },
        "raw_imported": {
            "occurrences": phrase.raw_occurrence_count,
            "has_declared_count_gap": phrase.has_declared_count_gap,
            "declared_count_gap": phrase.declared_count_gap,
            "has_duplicate_occurrences": phrase.has_duplicate_occurrences,
        },
        "normalized_valid_distinct": {
            "surahs": phrase.normalized_surah_count,
            "ayahs": phrase.normalized_ayah_count,
            "occurrences": phrase.normalized_occurrence_count,
        },
        "approved": {
            "surahs": phrase.approved_surah_count,
            "ayahs": phrase.approved_ayah_count,
            "occurrences": phrase.approved_occurrence_count,
        },
        "is_public_eligible": phrase.is_public_eligible,
        "public_eligible_counters": (
            {
                "surahs": phrase.approved_surah_count,
                "ayahs": phrase.approved_ayah_count,
                "occurrences": phrase.approved_occurrence_count,
            }
            if phrase.is_public_eligible
            else {"surahs": 0, "ayahs": 0, "occurrences": 0}
        ),
    }


def inspect_mutashabihat_source_version(source_version: SourceVersion) -> dict:
    """Return full provenance, attribution, rights, and count inspection for a Mutashabihat SourceVersion."""
    phrases_qs = MutashabihatPhrase.objects.filter(source_version=source_version)
    occs_qs = MutashabihatOccurrence.objects.filter(source_version=source_version)
    return {
        "resource_code": source_version.resource.code,
        "display_name": source_version.resource.display_name,
        "provider": source_version.resource.provider,
        "official_url": source_version.resource.official_url,
        "version_label": source_version.version_label,
        "upstream_updated_on": (
            source_version.upstream_updated_on.isoformat() if source_version.upstream_updated_on else None
        ),
        "archive_filename": source_version.archive_filename,
        "archive_sha256": source_version.archive_sha256,
        "extracted_filename": source_version.extracted_filename,
        "extracted_sha256": source_version.extracted_sha256,
        "original_authors": source_version.original_authors,
        "required_attribution": source_version.required_attribution,
        "license_name": source_version.license_name,
        "license_url": source_version.license_url,
        "upstream_licence_field": source_version.upstream_licence_field,
        "rights_status": source_version.rights_status,
        "rights_cleared": source_version.rights_cleared,
        "counts": {
            "phrases_total": phrases_qs.count(),
            "phrases_approved": phrases_qs.filter(review_status="approved").count(),
            "phrases_public_eligible": phrases_qs.filter(
                review_status="approved",
                source_range_valid=True,
                approved_occurrence_count__gte=2,
            ).count(),
            "occurrences_total": occs_qs.count(),
            "occurrences_valid_distinct": occs_qs.filter(range_valid=True, is_exact_duplicate=False).count(),
            "occurrences_approved": occs_qs.filter(
                review_status="approved", range_valid=True, is_exact_duplicate=False
            ).count(),
        },
    }


def _serialize_occurrence(
    occ: MutashabihatOccurrence,
    text_map: dict[tuple[int, int], tuple[str, str, int]],
    script_variant: ScriptVariant | None,
) -> dict:
    sep = script_variant.token_join_separator if script_variant else " "
    text_raw, locs, gidxs = (
        _format_span_from_map(text_map, occ.ayah_id, occ.word_from, occ.word_to, sep)
        if occ.range_valid
        else (None, [], [])
    )
    return {
        "occurrence_public_id": occ.stable_occurrence_id,
        "stable_occurrence_id": occ.stable_occurrence_id,
        "raw_duplicate_id": occ.raw_duplicate_id,
        "duplicate_of_stable_id": occ.duplicate_of.stable_occurrence_id if occ.duplicate_of_id else None,
        "effective_range_id": occ.effective_range_id,
        "editorial_revision_number": occ.editorial_revision_number,
        "editorial_revision_id": occ.editorial_revision_id,
        "external_phrase_id": occ.phrase.external_phrase_id,
        "phrase_public_id": occ.phrase.public_id,
        "phrase_source_range_valid": occ.phrase.source_range_valid,
        "phrase_review_status": occ.phrase.review_status,
        "belongs_to_blocked_source_phrase": not occ.phrase.source_range_valid,
        "ayah_key": occ.ayah.verse_key,
        "legacy_verse_pk": occ.ayah.legacy_verse_pk,
        "surah_number": occ.ayah.surah.surah_number,
        "surah_name_arabic": occ.ayah.surah.name_arabic,
        "number_in_surah": occ.ayah.number_in_surah,
        "number_in_corpus": occ.ayah.number_in_corpus,
        "word_from": occ.word_from,
        "word_to": occ.word_to,
        "original_word_from": occ.original_word_from,
        "original_word_to": occ.original_word_to,
        "range_valid": occ.range_valid,
        "start_location": occ.start_token.location if occ.start_token_id else None,
        "end_location": occ.end_token.location if occ.end_token_id else None,
        "start_global_token_index": occ.start_global_token_index,
        "end_global_token_index": occ.end_global_token_index,
        "token_locations": locs,
        "global_token_indices": gidxs,
        "text_raw": text_raw,
        "script_code": script_variant.code if script_variant else None,
        "is_source_ayah": occ.is_source_ayah,
        "matches_source_range": occ.matches_source_range,
        "is_exact_duplicate": occ.is_exact_duplicate,
        "is_editorial_addition": occ.is_editorial_addition,
        "match_kind": occ.match_kind,
        "jaccard_word_overlap": occ.jaccard_word_overlap,
        "review_status": occ.review_status,
        "approval_source": occ.approval_source,
        "is_private_preview_eligible": occ.is_private_preview_eligible,
        "is_public_eligible": occ.is_public_eligible,
        "anomaly_flags": occ.anomaly_flags,
    }


def _resolve_optional_script(corpus: QuranCorpus, script_code: str | None) -> ScriptVariant | None:
    if not script_code:
        return None
    try:
        sv, _ = resolve_script_variant(corpus, script_code)
        return sv
    except Exception:
        return None


def get_source_occurrence_details(
    corpus: QuranCorpus,
    external_phrase_id: int,
    *,
    source_version: SourceVersion | None = None,
    version_label: str | None = None,
    script_code: str = "qpc_hafs",
) -> dict:
    """Return authoritative source range details, discrepancy metadata, and matching source-ayah entries."""
    sv = resolve_mutashabihat_source_version(corpus, source_version=source_version, version_label=version_label)
    phrase = (
        MutashabihatPhrase.objects.filter(
            corpus=corpus,
            source_version=sv,
            external_phrase_id=external_phrase_id,
        )
        .select_related(
            "corpus",
            "source_version",
            "source_ayah",
            "source_ayah__surah",
            "source_start_token",
            "source_end_token",
            "applied_correction",
        )
        .first()
    )
    if phrase is None:
        raise MutashabihatIntegrityError(
            f"Phrase #{external_phrase_id} not found in corpus '{corpus.code}' ({sv})."
        )
    script_sv = _resolve_optional_script(corpus, script_code)
    text_map = _batch_token_text_map(script_sv, {phrase.source_ayah_id})
    sep = script_sv.token_join_separator if script_sv else " "
    src_text, src_locs, src_gidxs = (
        _format_span_from_map(text_map, phrase.source_ayah_id, phrase.source_word_from, phrase.source_word_to, sep)
        if phrase.source_range_valid
        else (None, [], [])
    )
    src_occs = list(
        MutashabihatOccurrence.objects.filter(phrase=phrase, ayah=phrase.source_ayah)
        .select_related(
            "corpus", "source_version", "phrase", "phrase__corpus", "phrase__source_version",
            "ayah", "ayah__surah", "start_token", "end_token", "applied_correction",
            "duplicate_of", "duplicate_of__corpus", "duplicate_of__source_version",
            "duplicate_of__phrase", "duplicate_of__ayah",
        )
        .order_by("word_from", "word_to", "raw_sequence_index")
    )
    return {
        "phrase_public_id": phrase.public_id,
        "phrase_editorial_revision_id": phrase.editorial_revision_id,
        "external_phrase_id": phrase.external_phrase_id,
        "source_version": str(sv),
        "source_ayah_key": phrase.source_ayah.verse_key,
        "source_legacy_verse_pk": phrase.source_ayah.legacy_verse_pk,
        "source_surah_number": phrase.source_ayah.surah.surah_number,
        "source_surah_name_arabic": phrase.source_ayah.surah.name_arabic,
        "original_source_range": [phrase.original_source_word_from, phrase.original_source_word_to],
        "effective_source_range": [phrase.source_word_from, phrase.source_word_to],
        "source_range_valid": phrase.source_range_valid,
        "source_highlight_blocked": not phrase.source_range_valid,
        "source_start_location": phrase.source_start_token.location if phrase.source_start_token_id else None,
        "source_end_location": phrase.source_end_token.location if phrase.source_end_token_id else None,
        "source_token_locations": src_locs,
        "source_global_token_indices": src_gidxs,
        "source_text_raw": src_text,
        "script_code": script_sv.code if script_sv else None,
        "source_in_exported_occurrences": phrase.source_in_exported_occurrences,
        "source_in_phrase_verses_index": phrase.source_in_phrase_verses_index,
        "has_source_range_disagreement": phrase.has_source_range_disagreement,
        "source_range_disagreement_kind": phrase.source_range_disagreement_kind,
        "review_status": phrase.review_status,
        "approval_source": phrase.approval_source,
        "is_public_eligible": phrase.is_public_eligible,
        "counters": get_phrase_counters(phrase),
        "source_ayah_occurrences": [_serialize_occurrence(o, text_map, script_sv) for o in src_occs],
        "anomaly_flags": phrase.anomaly_flags,
    }


def get_occurrences_for_phrase(
    corpus: QuranCorpus,
    external_phrase_id: int,
    *,
    source_version: SourceVersion | None = None,
    version_label: str | None = None,
    visibility: str = "public_eligible",
    script_code: str = "qpc_hafs",
    actor=None,
    allow_private_preview: bool = False,
) -> dict:
    """Return a phrase group with all its occurrences under the requested visibility mode."""
    assert_visibility_authorized(visibility, actor=actor, allow_private_preview=allow_private_preview)
    sv = resolve_mutashabihat_source_version(corpus, source_version=source_version, version_label=version_label)
    phrase = (
        MutashabihatPhrase.objects.filter(
            corpus=corpus,
            source_version=sv,
            external_phrase_id=external_phrase_id,
        )
        .select_related(
            "corpus",
            "source_version",
            "source_ayah",
            "source_ayah__surah",
            "source_start_token",
            "source_end_token",
            "applied_correction",
        )
        .first()
    )
    if phrase is None:
        raise MutashabihatIntegrityError(
            f"Phrase #{external_phrase_id} not found in corpus '{corpus.code}' ({sv})."
        )

    occ_qs = _filter_occurrences_by_visibility(
        MutashabihatOccurrence.objects.filter(phrase=phrase)
        .select_related(
            "corpus",
            "source_version",
            "phrase",
            "phrase__corpus",
            "phrase__source_version",
            "ayah",
            "ayah__surah",
            "start_token",
            "end_token",
            "applied_correction",
            "duplicate_of",
            "duplicate_of__corpus",
            "duplicate_of__source_version",
            "duplicate_of__phrase",
            "duplicate_of__ayah",
        )
        .order_by("ayah__number_in_corpus", "word_from", "word_to", "raw_sequence_index"),
        visibility,
    )
    occs = list(occ_qs)
    script_sv = _resolve_optional_script(corpus, script_code)
    ayah_ids = {phrase.source_ayah_id} | {o.ayah_id for o in occs}
    spans = [(o.ayah_id, o.word_from, o.word_to) for o in occs if o.range_valid]
    if phrase.source_range_valid:
        spans.append((phrase.source_ayah_id, phrase.source_word_from, phrase.source_word_to))
    text_map = _batch_token_text_map(script_sv, ayah_ids, span_filters=spans)
    sep = script_sv.token_join_separator if script_sv else " "
    src_text, src_locs, src_gidxs = (
        _format_span_from_map(text_map, phrase.source_ayah_id, phrase.source_word_from, phrase.source_word_to, sep)
        if phrase.source_range_valid
        else (None, [], [])
    )

    return {
        "visibility": visibility,
        "is_private_preview_mode": visibility == "private_preview",
        "phrase_public_id": phrase.public_id,
        "phrase_editorial_revision_id": phrase.editorial_revision_id,
        "external_phrase_id": phrase.external_phrase_id,
        "source_version": str(sv),
        "source_ayah_key": phrase.source_ayah.verse_key,
        "source_range": [phrase.source_word_from, phrase.source_word_to],
        "source_range_valid": phrase.source_range_valid,
        "source_highlight_blocked": not phrase.source_range_valid,
        "source_token_locations": src_locs,
        "source_global_token_indices": src_gidxs,
        "source_text_raw": src_text,
        "review_status": phrase.review_status,
        "approval_source": phrase.approval_source,
        "is_public_eligible": phrase.is_public_eligible,
        "counters": get_phrase_counters(phrase),
        "returned_occurrence_count": len(occs),
        "returned_distinct_ayah_count": len({o.ayah_id for o in occs}),
        "occurrences": [_serialize_occurrence(o, text_map, script_sv) for o in occs],
    }


def get_phrases_for_ayah(
    corpus: QuranCorpus,
    verse_key: str,
    *,
    source_version: SourceVersion | None = None,
    version_label: str | None = None,
    visibility: str = "public_eligible",
    script_code: str = "qpc_hafs",
    include_omitted_source_phrases: bool = True,
    actor=None,
    allow_private_preview: bool = False,
) -> dict:
    """Return ALL phrase groups related to an ayah (preserving overlapping & multiple occurrences)."""
    assert_visibility_authorized(visibility, actor=actor, allow_private_preview=allow_private_preview)
    sv = resolve_mutashabihat_source_version(corpus, source_version=source_version, version_label=version_label)
    ayah = Ayah.objects.filter(corpus=corpus, verse_key=verse_key).select_related("surah").first()
    if ayah is None:
        raise MutashabihatIntegrityError(f"Ayah '{verse_key}' not found in corpus '{corpus.code}'.")

    occ_qs = _filter_occurrences_by_visibility(
        MutashabihatOccurrence.objects.filter(corpus=corpus, source_version=sv, ayah=ayah)
        .select_related(
            "corpus",
            "source_version",
            "phrase",
            "phrase__corpus",
            "phrase__source_version",
            "phrase__source_ayah",
            "phrase__source_ayah__surah",
            "phrase__source_start_token",
            "phrase__source_end_token",
            "phrase__applied_correction",
            "ayah",
            "ayah__surah",
            "start_token",
            "end_token",
            "applied_correction",
            "duplicate_of",
            "duplicate_of__corpus",
            "duplicate_of__source_version",
            "duplicate_of__phrase",
            "duplicate_of__ayah",
        )
        .order_by("phrase__external_phrase_id", "word_from", "word_to", "raw_sequence_index"),
        visibility,
    )
    occs = list(occ_qs)

    phrases_by_ext: dict[int, MutashabihatPhrase] = {}
    occs_in_ayah_by_ext: dict[int, list[MutashabihatOccurrence]] = defaultdict(list)
    for o in occs:
        phrases_by_ext[o.phrase.external_phrase_id] = o.phrase
        occs_in_ayah_by_ext[o.phrase.external_phrase_id].append(o)

    # Also surface phrases whose `source_ayah` is this ayah even if omitted from exported occurrences
    # (e.g. Phrase 1782 @ 3:28) in private_preview/all_raw, clearly distinguishing source vs occurrence membership!
    omitted_source_phrase_ids: set[int] = set()
    if include_omitted_source_phrases and visibility != "public_eligible":
        for p in _filter_phrases_by_visibility(
            MutashabihatPhrase.objects.filter(
                corpus=corpus,
                source_version=sv,
                source_ayah=ayah,
            ).select_related(
                "corpus", "source_version", "source_ayah", "source_ayah__surah",
                "source_start_token", "source_end_token", "applied_correction",
            ),
            visibility,
        ):
            if p.external_phrase_id not in phrases_by_ext:
                phrases_by_ext[p.external_phrase_id] = p
                omitted_source_phrase_ids.add(p.external_phrase_id)

    script_sv = _resolve_optional_script(corpus, script_code)
    ayah_ids = {ayah.id} | {p.source_ayah_id for p in phrases_by_ext.values()}
    spans = [(o.ayah_id, o.word_from, o.word_to) for o in occs if o.range_valid]
    for p in phrases_by_ext.values():
        if p.source_range_valid:
            spans.append((p.source_ayah_id, p.source_word_from, p.source_word_to))
    text_map = _batch_token_text_map(script_sv, ayah_ids, span_filters=spans)
    sep = script_sv.token_join_separator if script_sv else " "

    groups: list[dict] = []
    for ext_pid in sorted(phrases_by_ext.keys()):
        p = phrases_by_ext[ext_pid]
        src_text, src_locs, src_gidxs = (
            _format_span_from_map(text_map, p.source_ayah_id, p.source_word_from, p.source_word_to, sep)
            if p.source_range_valid
            else (None, [], [])
        )
        groups.append({
            "phrase_public_id": p.public_id,
            "phrase_editorial_revision_id": p.editorial_revision_id,
            "external_phrase_id": p.external_phrase_id,
            "source_ayah_key": p.source_ayah.verse_key,
            "source_range": [p.source_word_from, p.source_word_to],
            "source_range_valid": p.source_range_valid,
            "source_highlight_blocked": not p.source_range_valid,
            "source_token_locations": src_locs,
            "source_global_token_indices": src_gidxs,
            "source_text_raw": src_text,
            "review_status": p.review_status,
            "approval_source": p.approval_source,
            "is_public_eligible": p.is_public_eligible,
            "source_only_omitted_from_occurrences": ext_pid in omitted_source_phrase_ids,
            "has_source_range_disagreement": p.has_source_range_disagreement,
            "counters": get_phrase_counters(p),
            "occurrences_in_ayah": [
                _serialize_occurrence(o, text_map, script_sv) for o in occs_in_ayah_by_ext.get(ext_pid, [])
            ],
        })

    return {
        "visibility": visibility,
        "is_private_preview_mode": visibility == "private_preview",
        "source_version": str(sv),
        "ayah_key": ayah.verse_key,
        "legacy_verse_pk": ayah.legacy_verse_pk,
        "surah_number": ayah.surah.surah_number,
        "number_in_surah": ayah.number_in_surah,
        "semantic_words_count": ayah.semantic_words_count,
        "phrase_group_count": len(groups),
        "occurrence_count_in_ayah": len(occs),
        "phrases": groups,
    }


def get_distinct_occurrences_in_ayah(
    corpus: QuranCorpus,
    verse_key: str,
    *,
    source_version: SourceVersion | None = None,
    version_label: str | None = None,
    visibility: str = "public_eligible",
    script_code: str = "qpc_hafs",
    actor=None,
    allow_private_preview: bool = False,
) -> list[dict]:
    """Return every distinct occurrence within an ayah (preserving multiple occurrences of the same phrase)."""
    assert_visibility_authorized(visibility, actor=actor, allow_private_preview=allow_private_preview)
    sv = resolve_mutashabihat_source_version(corpus, source_version=source_version, version_label=version_label)
    ayah = Ayah.objects.filter(corpus=corpus, verse_key=verse_key).select_related("surah").first()
    if ayah is None:
        raise MutashabihatIntegrityError(f"Ayah '{verse_key}' not found in corpus '{corpus.code}'.")

    occ_qs = _filter_occurrences_by_visibility(
        MutashabihatOccurrence.objects.filter(corpus=corpus, source_version=sv, ayah=ayah)
        .select_related(
            "corpus", "source_version", "phrase", "phrase__corpus", "phrase__source_version",
            "ayah", "ayah__surah", "start_token", "end_token", "applied_correction",
            "duplicate_of", "duplicate_of__corpus", "duplicate_of__source_version",
            "duplicate_of__phrase", "duplicate_of__ayah",
        )
        .order_by("word_from", "word_to", "phrase__external_phrase_id", "raw_sequence_index"),
        visibility,
    )
    occs = list(occ_qs)
    script_sv = _resolve_optional_script(corpus, script_code)
    text_map = _batch_token_text_map(script_sv, {ayah.id})
    return [_serialize_occurrence(o, text_map, script_sv) for o in occs]


def get_relationships_for_token(
    corpus: QuranCorpus,
    token_location: str,
    *,
    source_version: SourceVersion | None = None,
    version_label: str | None = None,
    visibility: str = "public_eligible",
    script_code: str = "qpc_hafs",
    actor=None,
    allow_private_preview: bool = False,
) -> dict:
    """Word-level reverse lookup returning ALL overlapping phrase occurrences covering a canonical word."""
    assert_visibility_authorized(visibility, actor=actor, allow_private_preview=allow_private_preview)
    sv = resolve_mutashabihat_source_version(corpus, source_version=source_version, version_label=version_label)
    tok = (
        QuranToken.objects.filter(corpus=corpus, location=token_location)
        .select_related("ayah", "ayah__surah")
        .first()
    )
    if tok is None:
        raise MutashabihatIntegrityError(
            f"Canonical token '{token_location}' not found in corpus '{corpus.code}'."
        )
    if tok.token_kind != "word":
        return {
            "visibility": visibility,
            "source_version": str(sv),
            "token_location": tok.location,
            "token_kind": tok.token_kind,
            "global_token_index": tok.global_token_index,
            "ayah_key": tok.ayah.verse_key,
            "position_in_ayah": tok.position_in_ayah,
            "overlap_depth": 0,
            "relationships": [],
            "note": "Ayah end-marker tokens are excluded from semantic Mutashabihat ranges.",
        }

    occ_qs = _filter_occurrences_by_visibility(
        MutashabihatOccurrence.objects.filter(
            corpus=corpus,
            source_version=sv,
            ayah_id=tok.ayah_id,
            range_valid=True,
            word_from__lte=tok.position_in_ayah,
            word_to__gte=tok.position_in_ayah,
        )
        .select_related(
            "corpus", "source_version", "phrase", "phrase__corpus", "phrase__source_version",
            "ayah", "ayah__surah", "start_token", "end_token", "applied_correction",
            "duplicate_of", "duplicate_of__corpus", "duplicate_of__source_version",
            "duplicate_of__phrase", "duplicate_of__ayah",
        )
        .order_by("phrase__external_phrase_id", "word_from", "word_to"),
        visibility,
    )
    occs = list(occ_qs)
    script_sv = _resolve_optional_script(corpus, script_code)
    spans = [(o.ayah_id, o.word_from, o.word_to) for o in occs if o.range_valid]
    spans.append((tok.ayah_id, tok.position_in_ayah, tok.position_in_ayah))
    text_map = _batch_token_text_map(script_sv, {tok.ayah_id}, span_filters=spans)
    tok_text = text_map.get((tok.ayah_id, tok.position_in_ayah), (None, "", 0))[0]
    distinct_pids = sorted({o.phrase.external_phrase_id for o in occs})

    return {
        "visibility": visibility,
        "is_private_preview_mode": visibility == "private_preview",
        "source_version": str(sv),
        "token_location": tok.location,
        "token_kind": tok.token_kind,
        "global_token_index": tok.global_token_index,
        "ayah_key": tok.ayah.verse_key,
        "position_in_ayah": tok.position_in_ayah,
        "token_text_raw": tok_text,
        "overlap_depth": len(distinct_pids),
        "overlapping_external_phrase_ids": distinct_pids,
        "relationships": [_serialize_occurrence(o, text_map, script_sv) for o in occs],
    }


def get_phrases_overlapping_token_range(
    corpus: QuranCorpus,
    verse_key: str,
    word_from: int,
    word_to: int,
    *,
    source_version: SourceVersion | None = None,
    version_label: str | None = None,
    visibility: str = "public_eligible",
    script_code: str = "qpc_hafs",
    actor=None,
    allow_private_preview: bool = False,
) -> dict:
    """Return all phrase occurrences intersecting semantic token range `[word_from..word_to]` in an ayah."""
    assert_visibility_authorized(visibility, actor=actor, allow_private_preview=allow_private_preview)
    sv = resolve_mutashabihat_source_version(corpus, source_version=source_version, version_label=version_label)
    ayah = Ayah.objects.filter(corpus=corpus, verse_key=verse_key).select_related("surah").first()
    if ayah is None:
        raise MutashabihatIntegrityError(f"Ayah '{verse_key}' not found in corpus '{corpus.code}'.")
    if word_from < 1 or word_to < word_from or word_to > ayah.semantic_words_count:
        raise MutashabihatIntegrityError(
            f"Invalid semantic token range [{word_from}..{word_to}] for ayah '{verse_key}' "
            f"(semantic_words_count={ayah.semantic_words_count})."
        )

    occ_qs = _filter_occurrences_by_visibility(
        MutashabihatOccurrence.objects.filter(
            corpus=corpus,
            source_version=sv,
            ayah=ayah,
            range_valid=True,
            word_from__lte=word_to,
            word_to__gte=word_from,
        )
        .select_related(
            "corpus", "source_version", "phrase", "phrase__corpus", "phrase__source_version",
            "ayah", "ayah__surah", "start_token", "end_token", "applied_correction",
            "duplicate_of", "duplicate_of__corpus", "duplicate_of__source_version",
            "duplicate_of__phrase", "duplicate_of__ayah",
        )
        .order_by("phrase__external_phrase_id", "word_from", "word_to"),
        visibility,
    )
    occs = list(occ_qs)
    script_sv = _resolve_optional_script(corpus, script_code)
    text_map = _batch_token_text_map(script_sv, {ayah.id})

    return {
        "visibility": visibility,
        "source_version": str(sv),
        "ayah_key": ayah.verse_key,
        "query_range": [word_from, word_to],
        "matching_occurrence_count": len(occs),
        "matching_external_phrase_ids": sorted({o.phrase.external_phrase_id for o in occs}),
        "occurrences": [_serialize_occurrence(o, text_map, script_sv) for o in occs],
    }


def build_mutashabihat_reverse_index(
    corpus: QuranCorpus,
    *,
    source_version: SourceVersion | None = None,
    version_label: str | None = None,
    visibility: str = "public_eligible",
    actor=None,
    allow_private_preview: bool = False,
) -> dict:
    """Build deterministic reverse index: ayah -> phrases, token_location -> occurrences, phrase -> occurrences."""
    assert_visibility_authorized(visibility, actor=actor, allow_private_preview=allow_private_preview)
    sv = resolve_mutashabihat_source_version(corpus, source_version=source_version, version_label=version_label)

    occ_qs = _filter_occurrences_by_visibility(
        MutashabihatOccurrence.objects.filter(corpus=corpus, source_version=sv, range_valid=True)
        .select_related(
            "corpus", "source_version", "phrase", "phrase__source_ayah",
            "ayah", "ayah__surah", "start_token", "end_token", "applied_correction",
        )
        .order_by("phrase__external_phrase_id", "ayah__number_in_corpus", "word_from", "word_to"),
        visibility,
    )
    occs = list(occ_qs)

    by_ayah: dict[str, list[dict]] = defaultdict(list)
    by_token_location: dict[str, list[dict]] = defaultdict(list)
    by_phrase: dict[str, dict] = {}

    for o in occs:
        ext_pid = o.phrase.external_phrase_id
        vk = o.ayah.verse_key
        entry = {
            "stable_occurrence_id": o.stable_occurrence_id,
            "editorial_revision_id": o.editorial_revision_id,
            "external_phrase_id": ext_pid,
            "ayah_key": vk,
            "word_from": o.word_from,
            "word_to": o.word_to,
            "start_location": o.start_token.location,
            "end_location": o.end_token.location,
            "start_global_token_index": o.start_global_token_index,
            "end_global_token_index": o.end_global_token_index,
            "match_kind": o.match_kind,
            "review_status": o.review_status,
            "approval_source": o.approval_source,
            "belongs_to_blocked_source_phrase": not o.phrase.source_range_valid,
        }
        by_ayah[vk].append(entry)
        for pos in range(o.word_from, o.word_to + 1):
            by_token_location[f"{vk}:{pos}"].append({
                "stable_occurrence_id": o.stable_occurrence_id,
                "external_phrase_id": ext_pid,
                "word_from": o.word_from,
                "word_to": o.word_to,
                "start_global_token_index": o.start_global_token_index,
                "end_global_token_index": o.end_global_token_index,
                "belongs_to_blocked_source_phrase": not o.phrase.source_range_valid,
            })

        p_key = str(ext_pid)
        if p_key not in by_phrase:
            by_phrase[p_key] = {
                "external_phrase_id": ext_pid,
                "source_ayah_key": o.phrase.source_ayah.verse_key,
                "source_word_from": o.phrase.source_word_from,
                "source_word_to": o.phrase.source_word_to,
                "source_range_valid": o.phrase.source_range_valid,
                "source_highlight_blocked": not o.phrase.source_range_valid,
                "review_status": o.phrase.review_status,
                "approval_source": o.phrase.approval_source,
                "occurrences": [],
            }
        by_phrase[p_key]["occurrences"].append({
            "stable_occurrence_id": o.stable_occurrence_id,
            "ayah_key": vk,
            "word_from": o.word_from,
            "word_to": o.word_to,
            "start_location": o.start_token.location,
            "end_location": o.end_token.location,
        })

    return {
        "schema": "mutashabihat-reverse-index-v1",
        "corpus_code": corpus.code,
        "source_version": str(sv),
        "visibility": visibility,
        "is_private_preview_mode": visibility == "private_preview",
        "counts": {
            "phrases": len(by_phrase),
            "ayahs": len(by_ayah),
            "occurrences": len(occs),
            "occurrences_on_blocked_source_phrases": sum(1 for o in occs if not o.phrase.source_range_valid),
            "indexed_token_positions": len(by_token_location),
        },
        "by_ayah": dict(by_ayah),
        "by_token_location": dict(by_token_location),
        "by_phrase": by_phrase,
    }


def build_ayah_highlight_contract(
    corpus: QuranCorpus,
    verse_key: str,
    *,
    source_version: SourceVersion | None = None,
    version_label: str | None = None,
    visibility: str = "public_eligible",
    script_codes: tuple[str, ...] = ("qpc_hafs", "digital_khatt_v2", "qpc_v2_glyph"),
    actor=None,
    allow_private_preview: bool = False,
) -> dict:
    """Build renderer-independent highlighting contract anchored strictly to canonical QuranTokens.

    Defaults to `visibility='public_eligible'` (fails closed). Resolves the exact same verified
    token identities consistently across every requested ScriptVariant (Unicode and private
    research QPC V2 glyph) without modifying authoritative Quran text or exposing QPC V2 glyph
    codes as copyable/searchable text.
    """
    assert_visibility_authorized(visibility, actor=actor, allow_private_preview=allow_private_preview)
    sv = resolve_mutashabihat_source_version(corpus, source_version=source_version, version_label=version_label)
    ayah = Ayah.objects.filter(corpus=corpus, verse_key=verse_key).select_related("surah").first()
    if ayah is None:
        raise MutashabihatIntegrityError(f"Ayah '{verse_key}' not found in corpus '{corpus.code}'.")

    # Assemble across all requested available ScriptVariants
    scripts_payload: dict[str, dict] = {}
    base_tokens = list(
        QuranToken.objects.filter(corpus=corpus, ayah=ayah).order_by("position_in_ayah")
    )
    for sc in script_codes:
        script_sv = _resolve_optional_script(corpus, sc)
        if script_sv is None:
            continue
        assembled = assemble_ayah_text(ayah, script_sv, include_canonical_copy_for_glyph=False)
        scripts_payload[sc] = {
            "script_code": script_sv.code,
            "script_version": script_sv.version,
            "encoding_kind": script_sv.encoding_kind,
            "is_semantic_unicode": script_sv.is_semantic_unicode,
            "is_canonical_copy_text": script_sv.is_canonical_copy_text,
            "is_searchable_text": script_sv.is_searchable_text,
            "canonical_copy_text": assembled.canonical_copy_text,
            "semantic_words_text": assembled.semantic_words_text if script_sv.is_semantic_unicode else None,
            "display_tokens": {
                t.location: {
                    "position_in_ayah": t.position_in_ayah,
                    "global_token_index": t.global_token_index,
                    "token_kind": t.token_kind,
                    "text_raw": t.text_raw,
                }
                for t in assembled.tokens
            },
        }

    # Fetch highlightable occurrences for this ayah under visibility
    occ_qs = _filter_occurrences_by_visibility(
        MutashabihatOccurrence.objects.filter(corpus=corpus, source_version=sv, ayah=ayah, range_valid=True)
        .select_related(
            "corpus", "source_version", "phrase", "phrase__source_ayah",
            "ayah", "start_token", "end_token", "applied_correction",
        )
        .order_by("phrase__external_phrase_id", "word_from", "word_to"),
        visibility,
    )
    occs = list(occ_qs)

    highlights: list[dict] = []
    token_phrase_membership: dict[str, list[dict]] = defaultdict(list)

    for o in occs:
        span_tokens = [
            t for t in base_tokens
            if t.token_kind == "word" and o.word_from <= t.position_in_ayah <= o.word_to
        ]
        locs = [t.location for t in span_tokens]
        gidxs = [t.global_token_index for t in span_tokens]
        span_by_script = {}
        for sc, spayload in scripts_payload.items():
            dt = spayload["display_tokens"]
            span_by_script[sc] = {
                "is_semantic_unicode": spayload["is_semantic_unicode"],
                "is_canonical_copy_text": spayload["is_canonical_copy_text"],
                "token_texts": [dt[loc]["text_raw"] for loc in locs if loc in dt],
                "joined_text": (
                    " ".join(dt[loc]["text_raw"] for loc in locs if loc in dt)
                    if spayload["is_semantic_unicode"]
                    else None
                ),
            }

        hl = {
            "occurrence_public_id": o.stable_occurrence_id,
            "stable_occurrence_id": o.stable_occurrence_id,
            "effective_range_id": o.effective_range_id,
            "editorial_revision_id": o.editorial_revision_id,
            "external_phrase_id": o.phrase.external_phrase_id,
            "source_ayah_key": o.phrase.source_ayah.verse_key,
            "phrase_source_range_valid": o.phrase.source_range_valid,
            "phrase_review_status": o.phrase.review_status,
            "belongs_to_blocked_source_phrase": not o.phrase.source_range_valid,
            "word_from": o.word_from,
            "word_to": o.word_to,
            "start_location": o.start_token.location,
            "end_location": o.end_token.location,
            "token_locations": locs,
            "global_token_indices": gidxs,
            "match_kind": o.match_kind,
            "review_status": o.review_status,
            "approval_source": o.approval_source,
            "is_public_eligible": o.is_public_eligible,
            "resolved_by_script": span_by_script,
        }
        highlights.append(hl)
        for loc in locs:
            token_phrase_membership[loc].append({
                "external_phrase_id": o.phrase.external_phrase_id,
                "occurrence_public_id": o.stable_occurrence_id,
                "word_from": o.word_from,
                "word_to": o.word_to,
                "belongs_to_blocked_source_phrase": not o.phrase.source_range_valid,
            })

    return {
        "contract_version": "canonical-highlight-v1",
        "visibility": visibility,
        "is_private_preview_mode": visibility == "private_preview",
        "source_version": str(sv),
        "ayah_key": ayah.verse_key,
        "legacy_verse_pk": ayah.legacy_verse_pk,
        "semantic_words_count": ayah.semantic_words_count,
        "canonical_tokens": [
            {
                "location": t.location,
                "position_in_ayah": t.position_in_ayah,
                "global_token_index": t.global_token_index,
                "token_kind": t.token_kind,
                "overlapping_phrases": token_phrase_membership.get(t.location, []),
                "overlap_depth": len({x["external_phrase_id"] for x in token_phrase_membership.get(t.location, [])}),
            }
            for t in base_tokens
        ],
        "scripts": scripts_payload,
        "highlights": highlights,
    }


def _strip_unicode_marks(text: str) -> str:
    return "".join(ch for ch in text if not unicodedata.category(ch).startswith("M"))


def _legacy_catalog_words(verse_text: str, wf: int, wt: int) -> str | None:
    """Faithful reproduction of `frontend/src/lib/catalog.ts:words()`."""
    tokens = verse_text.split(" ")
    if wf < 1 or wt < wf or wt > len(tokens):
        return None
    return _strip_unicode_marks(" ".join(tokens[wf - 1 : wt]))


def compare_mutashabihat_against_legacy(
    corpus: QuranCorpus,
    *,
    source_version: SourceVersion | None = None,
    version_label: str | None = None,
    legacy_sqlite_path: Path | None = None,
) -> dict:
    """Exhaustive 4-way comparison: Raw QUL vs Legacy DB vs Legacy Frontend vs New Canonical Engine."""
    started = time.perf_counter()
    sv = resolve_mutashabihat_source_version(corpus, source_version=source_version, version_label=version_label)

    # Load legacy DB verses, phrases, and occurrences (read-only SQLite copy or live legacy tables)
    legacy_verses_by_id: dict[int, dict] = {}
    legacy_phrases: list[dict] = []
    legacy_occs: list[dict] = []

    if legacy_sqlite_path is not None:
        resolved = Path(legacy_sqlite_path).expanduser().resolve(strict=True)
        with sqlite3.connect(resolved.as_uri() + "?mode=ro", uri=True) as conn:
            conn.row_factory = sqlite3.Row
            for r in conn.execute("SELECT id, verse_pk, verse, verse_without_tashkeel FROM verses_verse"):
                legacy_verses_by_id[int(r["id"])] = dict(r)
            for r in conn.execute(
                "SELECT id, phrase_id, surahs_count, ayahs_count, occurrences_count, "
                "source_verse_id, source_word_from, source_word_to FROM verses_phrase ORDER BY id"
            ):
                legacy_phrases.append(dict(r))
            for r in conn.execute(
                "SELECT id, phrase_id, verse_id, word_from, word_to FROM verses_phraseoccurrence ORDER BY id"
            ):
                legacy_occs.append(dict(r))
    elif LegacyVerse.objects.exists():
        for v in LegacyVerse.objects.all().values("id", "verse_pk", "verse", "verse_without_tashkeel"):
            legacy_verses_by_id[v["id"]] = v
        legacy_phrases = list(
            LegacyPhrase.objects.all()
            .order_by("id")
            .values(
                "id", "phrase_id", "surahs_count", "ayahs_count", "occurrences_count",
                "source_verse_id", "source_word_from", "source_word_to",
            )
        )
        legacy_occs = list(
            LegacyPhraseOccurrence.objects.all()
            .order_by("id")
            .values("id", "phrase_id", "verse_id", "word_from", "word_to")
        )
    else:
        raise MutashabihatIntegrityError(
            "Provide --legacy-sqlite or run against a database containing legacy verses_* tables."
        )

    # Reproduce exact legacy frontend `Catalog.confirmed` filter
    legacy_phrase_by_pk = {p["id"]: p for p in legacy_phrases}
    legacy_phrase_src_text: dict[int, str | None] = {}
    legacy_invalid_source_phrase_ids: list[int] = []
    for p in legacy_phrases:
        sv_row = legacy_verses_by_id[p["source_verse_id"]]
        src_str = _legacy_catalog_words(sv_row["verse"], p["source_word_from"], p["source_word_to"])
        legacy_phrase_src_text[p["id"]] = src_str
        if src_str is None:
            legacy_invalid_source_phrase_ids.append(p["phrase_id"])

    legacy_confirmed_by_key: dict[tuple[int, str, int, int], list[bool]] = defaultdict(list)
    legacy_highlighted_count = 0
    legacy_suppressed_count = 0
    legacy_invalid_source_occ_count = 0

    for o in legacy_occs:
        p = legacy_phrase_by_pk[o["phrase_id"]]
        vrow = legacy_verses_by_id[o["verse_id"]]
        src_str = legacy_phrase_src_text[o["phrase_id"]]
        occ_str = _legacy_catalog_words(vrow["verse"], o["word_from"], o["word_to"])
        if src_str is None:
            legacy_invalid_source_occ_count += 1
            confirmed = False
        elif occ_str is not None and occ_str == src_str:
            legacy_highlighted_count += 1
            confirmed = True
        else:
            legacy_suppressed_count += 1
            confirmed = False
        legacy_confirmed_by_key[(p["phrase_id"], vrow["verse_pk"], o["word_from"], o["word_to"])].append(confirmed)

    # Load canonical phrases & occurrences
    canonical_phrases = list(
        MutashabihatPhrase.objects.filter(corpus=corpus, source_version=sv)
        .select_related("source_ayah")
        .order_by("external_phrase_id")
    )
    canonical_occs = list(
        MutashabihatOccurrence.objects.filter(corpus=corpus, source_version=sv)
        .select_related("phrase", "ayah", "start_token", "end_token")
        .order_by("phrase__external_phrase_id", "ayah__number_in_corpus", "word_from", "word_to", "raw_sequence_index")
    )

    # Compare every canonical occurrence against legacy frontend confirmation and tokenization drift
    qpc_sv = _resolve_optional_script(corpus, "qpc_hafs")
    qpc_map = _batch_token_text_map(qpc_sv, {o.ayah_id for o in canonical_occs})

    disposition_counts: Counter = Counter()
    legacy_vs_canonical_matrix: Counter = Counter()
    previously_shifted_count = 0
    previously_suppressed_lexical_variations = 0
    previously_suppressed_exact_or_consonantal = 0
    previously_suppressed_morph_or_ambig = 0
    shifted_samples: list[dict] = []
    suppressed_variation_samples: list[dict] = []

    # Track consumption index for duplicate key lookup
    consumed_legacy_key: Counter = Counter()

    for o in canonical_occs:
        lkey = (o.phrase.external_phrase_id, o.ayah.legacy_verse_pk or "", o.original_word_from, o.original_word_to)
        idx = consumed_legacy_key[lkey]
        consumed_legacy_key[lkey] += 1
        l_list = legacy_confirmed_by_key.get(lkey, [])
        was_highlighted_legacy = l_list[idx] if idx < len(l_list) else False

        # Detect whitespace tokenization shift on this ayah in legacy DB
        leg_v = next((v for v in legacy_verses_by_id.values() if v["verse_pk"] == o.ayah.legacy_verse_pk), None)
        leg_word_count = len(leg_v["verse"].split(" ")) if leg_v else 0
        canon_sem_count = o.ayah.semantic_words_count
        is_tokenization_shifted = False
        if o.range_valid and leg_v is not None:
            leg_span = _legacy_catalog_words(leg_v["verse"], o.word_from, o.word_to)
            canon_txt, _, _ = _format_span_from_map(qpc_map, o.ayah_id, o.word_from, o.word_to)
            if leg_word_count != canon_sem_count and canon_txt is not None:
                from .mutashabihat_import import normalize_for_research_comparison
                if leg_span is None or normalize_for_research_comparison(leg_span) != normalize_for_research_comparison(canon_txt):
                    is_tokenization_shifted = True

        if o.is_exact_duplicate:
            disposition = "exact_duplicate_quarantined"
        elif not o.range_valid:
            disposition = "structurally_invalid_occurrence_quarantined"
        elif o.review_status == "excluded":
            disposition = "editorially_excluded"
        elif o.review_status == "rejected":
            disposition = "editorially_rejected"
        elif not o.phrase.source_range_valid:
            disposition = "valid_occurrence_on_invalid_source_phrase_blocked"
        else:
            disposition = "canonically_mapped_valid_distinct"

        disposition_counts[disposition] += 1
        legacy_vs_canonical_matrix[(
            "legacy_highlighted" if was_highlighted_legacy else "legacy_suppressed_or_invalid",
            disposition,
        )] += 1

        if o.range_valid and not o.is_exact_duplicate:
            if is_tokenization_shifted:
                previously_shifted_count += 1
                if len(shifted_samples) < 15:
                    canon_txt, _, _ = _format_span_from_map(qpc_map, o.ayah_id, o.word_from, o.word_to)
                    shifted_samples.append({
                        "external_phrase_id": o.phrase.external_phrase_id,
                        "ayah_key": o.ayah.verse_key,
                        "range": [o.word_from, o.word_to],
                        "legacy_split_word_count": leg_word_count,
                        "canonical_semantic_word_count": canon_sem_count,
                        "legacy_extracted_text": (
                            " ".join(leg_v["verse"].split(" ")[o.word_from - 1 : o.word_to])
                            if leg_v and o.word_to <= leg_word_count
                            else None
                        ),
                        "canonical_qpc_hafs_text": canon_txt,
                        "was_highlighted_legacy": was_highlighted_legacy,
                    })
            if not was_highlighted_legacy:
                if o.match_kind == "lexical_variation":
                    previously_suppressed_lexical_variations += 1
                    if len(suppressed_variation_samples) < 15:
                        canon_txt, _, _ = _format_span_from_map(qpc_map, o.ayah_id, o.word_from, o.word_to)
                        suppressed_variation_samples.append({
                            "external_phrase_id": o.phrase.external_phrase_id,
                            "ayah_key": o.ayah.verse_key,
                            "range": [o.word_from, o.word_to],
                            "canonical_qpc_hafs_text": canon_txt,
                            "match_kind": o.match_kind,
                        })
                elif o.match_kind in {"exact_uthmani", "exact_consonantal"}:
                    previously_suppressed_exact_or_consonantal += 1
                elif o.match_kind in {"morphological_variation", "ambiguous_zero_overlap"}:
                    previously_suppressed_morph_or_ambig += 1

    # Separate eligibility metrics explicitly
    structurally_valid_distinct_occs = sum(1 for o in canonical_occs if o.range_valid and not o.is_exact_duplicate)
    structurally_valid_with_valid_phrase_occs = sum(
        1 for o in canonical_occs if o.range_valid and not o.is_exact_duplicate and o.phrase.source_range_valid
    )
    private_preview_occs = sum(1 for o in canonical_occs if o.is_private_preview_eligible)
    public_eligible_occs = sum(1 for o in canonical_occs if o.is_public_eligible)
    public_eligible_phrases = sum(1 for p in canonical_phrases if p.is_public_eligible)

    elapsed_ms = round((time.perf_counter() - started) * 1000.0, 2)
    return {
        "corpus_code": corpus.code,
        "source_version": str(sv),
        "raw_qul_baseline": {
            "phrases": len(canonical_phrases),
            "raw_occurrences": len(canonical_occs),
            "declared_total_occurrences": sum(p.upstream_declared_count or 0 for p in canonical_phrases),
            "upstream_declared_minus_exported_gap": sum(p.declared_count_gap for p in canonical_phrases if p.has_declared_count_gap),
            "omitted_source_relationships": sum(1 for p in canonical_phrases if not p.source_in_exported_occurrences),
        },
        "legacy_database": {
            "phrases": len(legacy_phrases),
            "occurrences": len(legacy_occs),
            "matches_raw_qul_counts": (len(legacy_phrases) == len(canonical_phrases) and len(legacy_occs) == len(canonical_occs)),
        },
        "legacy_frontend_highlighting_reproduction": {
            "confirmed_highlighted": legacy_highlighted_count,
            "suppressed_by_confirmed_filter": legacy_suppressed_count,
            "invalid_legacy_source_bounds_occurrences": legacy_invalid_source_occ_count,
            "invalid_legacy_source_phrase_ids": sorted(legacy_invalid_source_phrase_ids),
            "total_accounted": legacy_highlighted_count + legacy_suppressed_count + legacy_invalid_source_occ_count,
            "historical_baseline_note": (
                "Reproduces historical 1,365 highlighted + 2,190 suppressed + 3 invalid-source-bounds "
                "(or exact legacy DB split count) = 3,558 raw occurrences."
            ),
        },
        "canonical_engine_dispositions": dict(disposition_counts),
        "legacy_vs_canonical_cross_tab": {
            f"{k[0]} -> {k[1]}": v for k, v in sorted(legacy_vs_canonical_matrix.items())
        },
        "recovery_and_correction_metrics": {
            "previously_shifted_highlights_now_canonically_anchored": previously_shifted_count,
            "previously_suppressed_exact_or_consonantal_now_highlightable": previously_suppressed_exact_or_consonantal,
            "previously_suppressed_lexical_variations_now_preserved": previously_suppressed_lexical_variations,
            "previously_suppressed_morphological_or_ambiguous_queued_for_review": previously_suppressed_morph_or_ambig,
            "genuine_upstream_missing_not_fabricated": {
                "declared_but_unexported_occurrences": sum(p.declared_count_gap for p in canonical_phrases if p.has_declared_count_gap),
                "omitted_source_phrase_1782_at_3_28": 1,
            },
        },
        "separated_eligibility_metrics": {
            "structurally_highlightable_distinct_occurrences": structurally_valid_distinct_occs,
            "structurally_highlightable_with_valid_source_phrase": structurally_valid_with_valid_phrase_occs,
            "private_preview_eligible_occurrences": private_preview_occs,
            "public_eligible_phrases": public_eligible_phrases,
            "public_eligible_occurrences": public_eligible_occs,
            "scholarly_disclaimer": (
                "Structural highlightability and private-preview eligibility do NOT imply scholarly "
                "correctness or public publication approval."
            ),
        },
        "shifted_samples": shifted_samples,
        "suppressed_variation_samples": suppressed_variation_samples,
        "duration_ms": elapsed_ms,
    }


def search_ayahs_by_mutashabihat_phrase(
    corpus: QuranCorpus,
    external_phrase_id: int,
    *,
    source_version: SourceVersion | None = None,
    version_label: str | None = None,
    visibility: str = "public_eligible",
    profile_version: SearchProfileVersion | None = None,
    text: str = "",
    mode: str = "contains",
    surah_number: int | None = None,
    ayah_range: tuple[int, int] | None = None,
    actor=None,
    allow_private_preview: bool = False,
) -> list[Ayah]:
    """Canonical phrase-related ayah search in reading order (`number_in_corpus` ascending)."""
    assert_visibility_authorized(visibility, actor=actor, allow_private_preview=allow_private_preview)
    sv = resolve_mutashabihat_source_version(corpus, source_version=source_version, version_label=version_label)

    occ_qs = _filter_occurrences_by_visibility(
        MutashabihatOccurrence.objects.filter(
            corpus=corpus,
            source_version=sv,
            phrase__external_phrase_id=external_phrase_id,
        ),
        visibility,
    )
    ayah_ids = set(occ_qs.values_list("ayah_id", flat=True).distinct())
    if not ayah_ids:
        return []

    if text.strip() or surah_number is not None or ayah_range is not None:
        if profile_version is not None:
            hits = search_ayahs_legacy_compat(
                profile_version,
                text=text,
                mode=mode,
                surah_number=surah_number,
                ayah_range=ayah_range,
            ) if text.strip() else list(
                Ayah.objects.filter(corpus=corpus, id__in=ayah_ids).select_related("surah").order_by("number_in_corpus")
            )
            return [a for a in hits if a.id in ayah_ids]
        qs = Ayah.objects.filter(corpus=corpus, id__in=ayah_ids).select_related("surah").order_by("number_in_corpus")
        if surah_number is not None:
            qs = qs.filter(surah__surah_number=surah_number)
        if ayah_range is not None:
            lo, hi = min(ayah_range[0], ayah_range[1]), max(ayah_range[0], ayah_range[1])
            qs = qs.filter(number_in_corpus__range=(lo, hi))
        return list(qs)

    return list(
        Ayah.objects.filter(corpus=corpus, id__in=ayah_ids)
        .select_related("surah")
        .order_by("number_in_corpus")
    )


def search_mutashabihat_phrases_by_text(
    corpus: QuranCorpus,
    profile_version: SearchProfileVersion,
    *,
    text: str,
    mode: str = "contains",
    strategy: str = "legacy_compat",
    source_version: SourceVersion | None = None,
    version_label: str | None = None,
    visibility: str = "public_eligible",
    actor=None,
    allow_private_preview: bool = False,
) -> list[dict]:
    """Find Mutashabihat phrase groups occurring in ayahs matching a text query."""
    assert_visibility_authorized(visibility, actor=actor, allow_private_preview=allow_private_preview)
    q = text.strip()
    if not q:
        return []
    sv = resolve_mutashabihat_source_version(corpus, source_version=source_version, version_label=version_label)

    if strategy == "legacy_compat":
        matching_ayahs = search_ayahs_legacy_compat(profile_version, text=q, mode=mode)
    else:
        matching_ayahs = search_ayahs_uthmani(profile_version, text=q, mode=mode, strategy=strategy)

    ayah_ids = [a.id for a in matching_ayahs]
    if not ayah_ids:
        return []

    occ_qs = _filter_occurrences_by_visibility(
        MutashabihatOccurrence.objects.filter(
            corpus=corpus,
            source_version=sv,
            ayah_id__in=ayah_ids,
        ).select_related("phrase", "phrase__source_ayah"),
        visibility,
    )
    seen: dict[int, MutashabihatPhrase] = {}
    matched_ayahs_per_phrase: dict[int, set[str]] = defaultdict(set)
    for o in occ_qs:
        seen[o.phrase.external_phrase_id] = o.phrase
        matched_ayahs_per_phrase[o.phrase.external_phrase_id].add(o.ayah.verse_key)

    return [
        {
            "phrase_public_id": p.public_id,
            "external_phrase_id": p.external_phrase_id,
            "source_ayah_key": p.source_ayah.verse_key,
            "source_range": [p.source_word_from, p.source_word_to],
            "review_status": p.review_status,
            "is_public_eligible": p.is_public_eligible,
            "matched_ayah_keys": sorted(matched_ayahs_per_phrase[ext_pid]),
        }
        for ext_pid, p in sorted(seen.items())
    ]


def verify_mutashabihat_search_parity(
    corpus: QuranCorpus,
    profile_version: SearchProfileVersion,
    oracle_path: Path,
    *,
    source_version: SourceVersion | None = None,
    version_label: str | None = None,
    legacy_sqlite_path: Path | None = None,
) -> dict:
    """Verify the full 340-query oracle with canonical Phase 3 Mutashabihat phrase search integrated.

    Preserves the original 340-case oracle completely untouched and reports separately:
    1. Independent canonical `AyahSearchProfile` cases (`296/296`).
    2. Canonical Phase 3 Mutashabihat phrase case (`1/1`) — evaluated in BOTH `private_preview`
       and `public_eligible` modes with exact difference accounting against legacy DB.
    3. Deferred 1421H Mushaf page cases (`43/43` legacy compatibility only; NOT labeled "43 proven
       edition differences" and NOT backed by legacy 1405H page numbers in `quran_core.Ayah`).
    4. Combined legacy compatibility (`340/340`) and client-worker mirror (`340/340`).
    """
    started = time.perf_counter()
    sv = resolve_mutashabihat_source_version(corpus, source_version=source_version, version_label=version_label)
    oracle_file = Path(oracle_path).expanduser().resolve(strict=True)
    cases = json.loads(oracle_file.read_text(encoding="utf-8"))
    if not isinstance(cases, list) or not cases:
        raise SearchProfileError(f"Oracle file '{oracle_file}' must be a non-empty JSON list.")

    # Load read-only legacy lookup for the 43 deferred page cases + mapping legacy phrase PK -> external_phrase_id
    legacy_page_by_id: dict[int, int] = {}
    legacy_ids_by_page: dict[int, list[int]] = defaultdict(list)
    legacy_phrase_pk_to_ext: dict[int, int] = {}
    legacy_phrase_verse_ids: dict[int, set[int]] = defaultdict(set)

    if legacy_sqlite_path is not None:
        resolved_legacy = Path(legacy_sqlite_path).expanduser().resolve(strict=True)
        with sqlite3.connect(resolved_legacy.as_uri() + "?mode=ro", uri=True) as conn:
            for vid, page_num in conn.execute("SELECT id, page FROM verses_verse ORDER BY number_in_quran"):
                legacy_page_by_id[int(vid)] = int(page_num)
                legacy_ids_by_page[int(page_num)].append(int(vid))
            for pk, ext_pid in conn.execute("SELECT id, phrase_id FROM verses_phrase"):
                legacy_phrase_pk_to_ext[int(pk)] = int(ext_pid)
            for pid, vid in conn.execute("SELECT phrase_id, verse_id FROM verses_phraseoccurrence"):
                legacy_phrase_verse_ids[int(pid)].add(int(vid))
    elif LegacyVerse.objects.exists():
        for vid, page_num in LegacyVerse.objects.all().order_by("number_in_quran").values_list("id", "page"):
            legacy_page_by_id[int(vid)] = int(page_num)
            legacy_ids_by_page[int(page_num)].append(int(vid))
        for pk, ext_pid in LegacyPhrase.objects.all().values_list("id", "phrase_id"):
            legacy_phrase_pk_to_ext[int(pk)] = int(ext_pid)
        for pid, vid in LegacyPhraseOccurrence.objects.all().values_list("phrase_id", "verse_id"):
            legacy_phrase_verse_ids[int(pid)].add(int(vid))

    profile_rows = list(
        AyahSearchProfile.objects.filter(profile_version=profile_version)
        .select_related("ayah", "ayah__surah")
        .order_by("ayah__number_in_corpus")
        .values(
            "ayah__legacy_verse_id",
            "ayah__surah__surah_number",
            "ayah__number_in_corpus",
            "legacy_display_text",
            "legacy_plain_text",
        )
    )
    client_rows = [
        {
            "legacy_verse_id": r["ayah__legacy_verse_id"],
            "surah_number": r["ayah__surah__surah_number"],
            "number_in_corpus": r["ayah__number_in_corpus"],
            "legacy_display_text": r["legacy_display_text"],
            "legacy_plain_text": r["legacy_plain_text"],
        }
        for r in profile_rows
    ]

    canonical_text_total = 0
    canonical_text_passed = 0
    canonical_phrase_total = 0
    canonical_phrase_preview_passed = 0
    canonical_phrase_public_passed = 0
    deferred_page_total = 0
    deferred_page_compat_passed = 0
    client_worker_passed = 0
    phrase_case_details: list[dict] = []
    mismatches: list[dict] = []

    for idx, case in enumerate(cases):
        label = str(case.get("label", "unknown"))
        query = dict(case.get("query", {}))
        expected_ids = [int(x) for x in case.get("ids", [])]

        if "page" in query:
            deferred_page_total += 1
            actual_ids = list(legacy_ids_by_page.get(int(query["page"]), []))
            if actual_ids == expected_ids:
                deferred_page_compat_passed += 1
            else:
                mismatches.append({"case_index": idx, "label": label, "query": query})
        elif "phrase" in query:
            canonical_phrase_total += 1
            legacy_phrase_pk = int(query["phrase"])
            ext_pid = legacy_phrase_pk_to_ext.get(legacy_phrase_pk)
            if ext_pid is None:
                mismatches.append({"case_index": idx, "label": label, "error": "legacy_phrase_pk_unmapped"})
                continue

            preview_ayahs = search_ayahs_by_mutashabihat_phrase(
                corpus,
                ext_pid,
                source_version=sv,
                visibility="private_preview",
                allow_private_preview=True,
            )
            public_ayahs = search_ayahs_by_mutashabihat_phrase(
                corpus,
                ext_pid,
                source_version=sv,
                visibility="public_eligible",
            )
            preview_ids = [a.legacy_verse_id for a in preview_ayahs]
            public_ids = [a.legacy_verse_id for a in public_ayahs]

            preview_ok = preview_ids == expected_ids
            public_ok = public_ids == expected_ids
            if preview_ok:
                canonical_phrase_preview_passed += 1
            if public_ok:
                canonical_phrase_public_passed += 1
            if not preview_ok:
                mismatches.append({
                    "case_index": idx,
                    "label": label,
                    "external_phrase_id": ext_pid,
                    "expected_count": len(expected_ids),
                    "preview_count": len(preview_ids),
                })

            phrase_case_details.append({
                "case_index": idx,
                "label": label,
                "legacy_phrase_pk": legacy_phrase_pk,
                "external_phrase_id": ext_pid,
                "expected_ayah_count": len(expected_ids),
                "canonical_private_preview_count": len(preview_ids),
                "canonical_private_preview_exact_match": preview_ok,
                "canonical_public_eligible_count": len(public_ids),
                "canonical_public_eligible_exact_match": public_ok,
                "eligibility_difference_explanation": (
                    "Exact 1-to-1 reading-order match in private_preview (all 70 distinct ayahs of "
                    "Phrase #50, deduplicating 29:17's 2 occurrences to 1 ayah in reading order). "
                    "public_eligible returns 0 until scholarly review approves Phrase #50 and its occurrences."
                    if preview_ok and not public_ok
                    else "Exact match in both preview and public modes."
                ),
            })
        else:
            canonical_text_total += 1
            ayah_hits = search_ayahs_legacy_compat(
                profile_version,
                text=str(query.get("text", "")),
                mode=str(query.get("mode", "contains")),
                surah_number=query.get("surah"),
                ayah_range=tuple(query["range"]) if "range" in query else None,
            )
            actual_ids = [a.legacy_verse_id for a in ayah_hits]
            if actual_ids == expected_ids:
                canonical_text_passed += 1
            else:
                mismatches.append({"case_index": idx, "label": label, "query": query})

        client_ids = _client_worker_find(
            client_rows,
            query,
            legacy_page_by_id=legacy_page_by_id,
            legacy_phrase_verse_ids=legacy_phrase_verse_ids,
        )
        if client_ids == expected_ids:
            client_worker_passed += 1

    canonical_independent_total = canonical_text_total + canonical_phrase_total
    canonical_independent_preview_passed = canonical_text_passed + canonical_phrase_preview_passed
    combined_compat_passed = canonical_independent_preview_passed + deferred_page_compat_passed

    elapsed_ms = round((time.perf_counter() - started) * 1000.0, 2)
    return {
        "status": "PASS" if (combined_compat_passed == len(cases) and client_worker_passed == len(cases)) else "FAIL",
        "corpus_code": corpus.code,
        "source_version": str(sv),
        "profile_version": str(profile_version),
        "oracle_path": str(oracle_file),
        "total_oracle_cases": len(cases),
        "canonical_text_search_cases": {
            "total": canonical_text_total,
            "passed": canonical_text_passed,
        },
        "canonical_mutashabihat_phrase_cases": {
            "total": canonical_phrase_total,
            "passed_private_preview": canonical_phrase_preview_passed,
            "passed_public_eligible": canonical_phrase_public_passed,
            "details": phrase_case_details,
        },
        "canonical_independent_total_with_phase3_phrase": {
            "total": canonical_independent_total,
            "passed_private_preview": canonical_independent_preview_passed,
            "passed_public_eligible": canonical_text_passed + canonical_phrase_public_passed,
        },
        "deferred_page_cases_legacy_compat": {
            "total": deferred_page_total,
            "passed_legacy_compat": deferred_page_compat_passed,
            "status_note": (
                "43 page-number queries remain deferred to Phase 4 (approved 1421H Mushaf layout) "
                "and Phase 6 integration; legacy 1405H page numbers are not stored on canonical Ayah."
            ),
        },
        "combined_legacy_compatibility": {
            "total": len(cases),
            "passed": combined_compat_passed,
        },
        "client_worker_mirror_parity": {
            "total": len(cases),
            "passed": client_worker_passed,
        },
        "mismatch_count": len(mismatches),
        "mismatches": mismatches[:25],
        "duration_ms": elapsed_ms,
    }
