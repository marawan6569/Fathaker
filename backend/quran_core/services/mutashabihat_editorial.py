"""Explicit scholarly editorial workflow for Mutashabihat reconstruction.

Policy enforced:
- Newly imported records NEVER default to `approved`.
- Automated analysis or coding agents may NEVER act as scholarly reviewers.
- Every editorial action records an append-only `EditorialCorrection` revision with
  explicit reviewer attribution, rationale, and supporting evidence, and NEVER mutates
  `RawSourceRecord` or original upstream range columns.
- Partial group approval policy:
  * An approved `MutashabihatPhrase` is public-eligible ONLY IF its source range is valid,
    its canonical source tokens are non-null, AND it has at least 2 distinct approved,
    non-duplicate, structurally valid `MutashabihatOccurrence` rows.
  * Unapproved occurrences on an approved phrase are excluded from public-eligible queries
    and published counters.
"""

from __future__ import annotations

from django.db import transaction
from django.utils import timezone

from ..exceptions import EditorialWorkflowError, MutashabihatIntegrityError
from ..models import (
    Ayah,
    EditorialCorrection,
    MutashabihatOccurrence,
    MutashabihatPhrase,
    QuranToken,
)

DISALLOWED_REVIEWER_IDS = frozenset({
    "",
    "auto",
    "automated",
    "system",
    "bot",
    "agent",
    "coding-agent",
    "coding_agent",
    "similarity",
    "similarity-score",
    "importer",
})


def _assert_human_reviewer(reviewer_id: str) -> str:
    cleaned = (reviewer_id or "").strip()
    if not cleaned or cleaned.lower() in DISALLOWED_REVIEWER_IDS:
        raise EditorialWorkflowError(
            f"Invalid reviewer_id '{reviewer_id}'. Explicit human/scholarly reviewer attribution "
            "is required; automated scripts or agents cannot approve Mutashabihat records."
        )
    return cleaned


def _assert_evidence(reason: str, supporting_evidence: str, *, require_evidence: bool = True) -> tuple[str, str]:
    r = (reason or "").strip()
    ev = (supporting_evidence or "").strip()
    if not r:
        raise EditorialWorkflowError("An explicit editorial reason is required.")
    if require_evidence and not ev:
        raise EditorialWorkflowError("Supporting evidence is required for this editorial action.")
    return r, ev


def _next_revision_number(source_version, target_entity: str, target_key: str) -> int:
    latest = (
        EditorialCorrection.objects.filter(
            source_version=source_version,
            target_entity=target_entity,
            target_key=target_key,
        )
        .order_by("-revision_number")
        .values_list("revision_number", flat=True)
        .first()
    )
    return (latest or 0) + 1


def _resolve_validated_semantic_tokens(ayah: Ayah, word_from: int, word_to: int) -> tuple[QuranToken, QuranToken]:
    """Validate `[word_from..word_to]` against canonical semantic word tokens (excluding end markers)."""
    if word_from < 1 or word_to < word_from:
        raise MutashabihatIntegrityError(
            f"Invalid semantic word range [{word_from}..{word_to}] for ayah {ayah.verse_key}."
        )
    if word_to > ayah.semantic_words_count:
        raise MutashabihatIntegrityError(
            f"Range [{word_from}..{word_to}] exceeds semantic_words_count={ayah.semantic_words_count} "
            f"for ayah {ayah.verse_key} (ayah-end markers are excluded)."
        )
    tokens = list(
        QuranToken.objects.filter(
            corpus_id=ayah.corpus_id,
            ayah=ayah,
            token_kind="word",
            position_in_ayah__gte=word_from,
            position_in_ayah__lte=word_to,
        ).order_by("position_in_ayah")
    )
    expected_len = word_to - word_from + 1
    if len(tokens) != expected_len:
        raise MutashabihatIntegrityError(
            f"Expected {expected_len} contiguous semantic word tokens for {ayah.verse_key} "
            f"[{word_from}..{word_to}], found {len(tokens)}."
        )
    return tokens[0], tokens[-1]


def recompute_phrase_counters(phrase: MutashabihatPhrase) -> MutashabihatPhrase:
    """Deterministically recompute all derived occurrence counters for a phrase from DB rows."""
    rows = list(
        MutashabihatOccurrence.objects.filter(phrase=phrase).values_list(
            "ayah_id",
            "ayah__surah_id",
            "range_valid",
            "is_exact_duplicate",
            "review_status",
        )
    )
    norm_rows = [
        r for r in rows
        if r[2] and not r[3] and r[4] not in {"rejected", "excluded", "blocked", "superseded"}
    ]
    appr_rows = [r for r in rows if r[2] and not r[3] and r[4] == "approved"]

    phrase.raw_occurrence_count = len(rows)
    phrase.normalized_occurrence_count = len(norm_rows)
    phrase.normalized_ayah_count = len({r[0] for r in norm_rows})
    phrase.normalized_surah_count = len({r[1] for r in norm_rows})
    phrase.approved_occurrence_count = len(appr_rows)
    phrase.approved_ayah_count = len({r[0] for r in appr_rows})
    phrase.approved_surah_count = len({r[1] for r in appr_rows})
    phrase.save(
        update_fields=[
            "raw_occurrence_count",
            "normalized_occurrence_count",
            "normalized_ayah_count",
            "normalized_surah_count",
            "approved_occurrence_count",
            "approved_ayah_count",
            "approved_surah_count",
            "updated_at",
        ]
    )
    return phrase


def _phrase_target_key(phrase: MutashabihatPhrase) -> str:
    return f"phrase:{phrase.external_phrase_id}"


def _occ_target_key(occ: MutashabihatOccurrence) -> str:
    return f"phrase:{occ.phrase.external_phrase_id}:occ:{occ.ayah.verse_key}:r{occ.raw_sequence_index}"


@transaction.atomic
def confirm_phrase_relationship(
    phrase: MutashabihatPhrase,
    *,
    reviewer_id: str,
    reason: str,
    supporting_evidence: str,
    notes: str = "",
) -> tuple[MutashabihatPhrase, EditorialCorrection]:
    """Explicitly approve a structurally valid source-backed MutashabihatPhrase."""
    reviewer = _assert_human_reviewer(reviewer_id)
    r_text, ev_text = _assert_evidence(reason, supporting_evidence)

    if not phrase.source_range_valid or not phrase.source_start_token_id or not phrase.source_end_token_id:
        raise EditorialWorkflowError(
            f"Cannot approve Phrase #{phrase.external_phrase_id} while source_range_valid=False. "
            "Apply an authoritative range correction first."
        )

    now = timezone.now()
    tkey = _phrase_target_key(phrase)
    corr = EditorialCorrection.objects.create(
        source_resource=phrase.source_version.resource,
        source_version=phrase.source_version,
        target_entity="mutashabihat_phrase",
        target_key=tkey,
        revision_number=_next_revision_number(phrase.source_version, "mutashabihat_phrase", tkey),
        original_value_json={
            "source_ayah": phrase.source_ayah.verse_key,
            "original_source_range": [phrase.original_source_word_from, phrase.original_source_word_to],
            "effective_source_range": [phrase.source_word_from, phrase.source_word_to],
            "prior_review_status": phrase.review_status,
        },
        action="confirm_source_relationship",
        replacement_value_json={
            "review_status": "approved",
            "source_range": [phrase.source_word_from, phrase.source_word_to],
        },
        reason=r_text,
        supporting_evidence=ev_text,
        reviewer_id=reviewer,
        review_status="approved",
        reviewed_at=now,
        supersedes=phrase.applied_correction,
    )

    phrase.review_status = "approved"
    phrase.reviewed_by = reviewer
    phrase.reviewed_at = now
    phrase.review_notes = notes or r_text
    phrase.applied_correction = corr
    phrase.save()
    recompute_phrase_counters(phrase)
    return phrase, corr


@transaction.atomic
def confirm_occurrence_relationship(
    occ: MutashabihatOccurrence,
    *,
    reviewer_id: str,
    reason: str,
    supporting_evidence: str,
    notes: str = "",
) -> tuple[MutashabihatOccurrence, EditorialCorrection]:
    """Explicitly approve a structurally valid, non-duplicate MutashabihatOccurrence."""
    reviewer = _assert_human_reviewer(reviewer_id)
    r_text, ev_text = _assert_evidence(reason, supporting_evidence)

    if occ.is_exact_duplicate:
        raise EditorialWorkflowError(
            f"Cannot approve exact duplicate occurrence ({occ}). Resolve the duplicate instead."
        )
    if not occ.range_valid or not occ.start_token_id or not occ.end_token_id:
        raise EditorialWorkflowError(
            f"Cannot approve occurrence ({occ}) while range_valid=False. "
            "Apply an authoritative range correction or exclude the invalid occurrence."
        )

    action = (
        "approve_variation"
        if occ.match_kind in {"lexical_variation", "morphological_variation", "ambiguous_zero_overlap"}
        else "confirm_source_relationship"
    )
    now = timezone.now()
    tkey = _occ_target_key(occ)
    corr = EditorialCorrection.objects.create(
        source_resource=occ.source_version.resource,
        source_version=occ.source_version,
        target_entity="mutashabihat_occurrence",
        target_key=tkey,
        revision_number=_next_revision_number(occ.source_version, "mutashabihat_occurrence", tkey),
        original_value_json={
            "external_phrase_id": occ.phrase.external_phrase_id,
            "ayah_key": occ.ayah.verse_key,
            "original_range": [occ.original_word_from, occ.original_word_to],
            "effective_range": [occ.word_from, occ.word_to],
            "match_kind": occ.match_kind,
            "prior_review_status": occ.review_status,
        },
        action=action,
        replacement_value_json={
            "review_status": "approved",
            "range": [occ.word_from, occ.word_to],
        },
        reason=r_text,
        supporting_evidence=ev_text,
        reviewer_id=reviewer,
        review_status="approved",
        reviewed_at=now,
        supersedes=occ.applied_correction,
    )

    occ.review_status = "approved"
    occ.reviewed_by = reviewer
    occ.reviewed_at = now
    occ.review_notes = notes or r_text
    occ.applied_correction = corr
    occ.save()
    recompute_phrase_counters(occ.phrase)
    return occ, corr


@transaction.atomic
def apply_phrase_source_range_correction(
    phrase: MutashabihatPhrase,
    *,
    new_word_from: int,
    new_word_to: int,
    reviewer_id: str,
    reason: str,
    supporting_evidence: str,
    approve: bool = False,
) -> tuple[MutashabihatPhrase, EditorialCorrection]:
    """Correct a phrase's effective canonical source range without mutating original provenance."""
    reviewer = _assert_human_reviewer(reviewer_id)
    r_text, ev_text = _assert_evidence(reason, supporting_evidence)

    st_tok, et_tok = _resolve_validated_semantic_tokens(phrase.source_ayah, new_word_from, new_word_to)
    now = timezone.now()
    tkey = _phrase_target_key(phrase)
    action = (
        "confirm_source_range"
        if (new_word_from == phrase.original_source_word_from and new_word_to == phrase.original_source_word_to)
        else "replace_range"
    )
    new_status = "approved" if approve else "needs_review"

    corr = EditorialCorrection.objects.create(
        source_resource=phrase.source_version.resource,
        source_version=phrase.source_version,
        target_entity="mutashabihat_phrase",
        target_key=tkey,
        revision_number=_next_revision_number(phrase.source_version, "mutashabihat_phrase", tkey),
        original_value_json={
            "source_ayah": phrase.source_ayah.verse_key,
            "original_source_range": [phrase.original_source_word_from, phrase.original_source_word_to],
            "prior_effective_range": [phrase.source_word_from, phrase.source_word_to],
            "prior_review_status": phrase.review_status,
        },
        action=action,
        replacement_value_json={
            "source_word_from": new_word_from,
            "source_word_to": new_word_to,
            "source_start_location": st_tok.location,
            "source_end_location": et_tok.location,
            "review_status": new_status,
        },
        reason=r_text,
        supporting_evidence=ev_text,
        reviewer_id=reviewer,
        review_status="approved" if approve else "needs_review",
        reviewed_at=now,
        supersedes=phrase.applied_correction,
    )

    phrase.source_word_from = new_word_from
    phrase.source_word_to = new_word_to
    phrase.source_start_token = st_tok
    phrase.source_end_token = et_tok
    phrase.source_range_valid = True
    phrase.review_status = new_status
    phrase.reviewed_by = reviewer
    phrase.reviewed_at = now
    phrase.review_notes = r_text
    phrase.applied_correction = corr
    phrase.save()
    recompute_phrase_counters(phrase)
    return phrase, corr


@transaction.atomic
def apply_occurrence_range_correction(
    occ: MutashabihatOccurrence,
    *,
    new_word_from: int,
    new_word_to: int,
    reviewer_id: str,
    reason: str,
    supporting_evidence: str,
    approve: bool = False,
) -> tuple[MutashabihatOccurrence, EditorialCorrection]:
    """Correct an occurrence's effective canonical token range without altering raw evidence."""
    reviewer = _assert_human_reviewer(reviewer_id)
    r_text, ev_text = _assert_evidence(reason, supporting_evidence)

    if occ.is_exact_duplicate:
        raise EditorialWorkflowError("Cannot range-correct an exact duplicate record; resolve the duplicate instead.")

    st_tok, et_tok = _resolve_validated_semantic_tokens(occ.ayah, new_word_from, new_word_to)
    now = timezone.now()
    tkey = _occ_target_key(occ)
    new_status = "approved" if approve else "needs_review"

    corr = EditorialCorrection.objects.create(
        source_resource=occ.source_version.resource,
        source_version=occ.source_version,
        target_entity="mutashabihat_occurrence",
        target_key=tkey,
        revision_number=_next_revision_number(occ.source_version, "mutashabihat_occurrence", tkey),
        original_value_json={
            "external_phrase_id": occ.phrase.external_phrase_id,
            "ayah_key": occ.ayah.verse_key,
            "original_range": [occ.original_word_from, occ.original_word_to],
            "prior_effective_range": [occ.word_from, occ.word_to],
            "prior_review_status": occ.review_status,
        },
        action="replace_range",
        replacement_value_json={
            "word_from": new_word_from,
            "word_to": new_word_to,
            "start_location": st_tok.location,
            "end_location": et_tok.location,
            "review_status": new_status,
        },
        reason=r_text,
        supporting_evidence=ev_text,
        reviewer_id=reviewer,
        review_status="approved" if approve else "needs_review",
        reviewed_at=now,
        supersedes=occ.applied_correction,
    )

    occ.word_from = new_word_from
    occ.word_to = new_word_to
    occ.start_token = st_tok
    occ.end_token = et_tok
    occ.start_global_token_index = st_tok.global_token_index
    occ.end_global_token_index = et_tok.global_token_index
    occ.range_valid = True
    occ.matches_source_range = (
        occ.is_source_ayah
        and new_word_from == occ.phrase.source_word_from
        and new_word_to == occ.phrase.source_word_to
    )
    occ.review_status = new_status
    occ.reviewed_by = reviewer
    occ.reviewed_at = now
    occ.review_notes = r_text
    occ.applied_correction = corr
    occ.save()
    recompute_phrase_counters(occ.phrase)
    return occ, corr


@transaction.atomic
def exclude_occurrence(
    occ: MutashabihatOccurrence,
    *,
    reviewer_id: str,
    reason: str,
    supporting_evidence: str,
) -> tuple[MutashabihatOccurrence, EditorialCorrection]:
    """Explicitly exclude an invalid or unwanted occurrence while keeping raw evidence intact."""
    reviewer = _assert_human_reviewer(reviewer_id)
    r_text, ev_text = _assert_evidence(reason, supporting_evidence)
    now = timezone.now()
    tkey = _occ_target_key(occ)

    corr = EditorialCorrection.objects.create(
        source_resource=occ.source_version.resource,
        source_version=occ.source_version,
        target_entity="mutashabihat_occurrence",
        target_key=tkey,
        revision_number=_next_revision_number(occ.source_version, "mutashabihat_occurrence", tkey),
        original_value_json={
            "external_phrase_id": occ.phrase.external_phrase_id,
            "ayah_key": occ.ayah.verse_key,
            "original_range": [occ.original_word_from, occ.original_word_to],
            "prior_review_status": occ.review_status,
        },
        action="exclude_from_publish",
        replacement_value_json={"review_status": "excluded"},
        reason=r_text,
        supporting_evidence=ev_text,
        reviewer_id=reviewer,
        review_status="approved",
        reviewed_at=now,
        supersedes=occ.applied_correction,
    )

    occ.review_status = "excluded"
    occ.reviewed_by = reviewer
    occ.reviewed_at = now
    occ.review_notes = r_text
    occ.applied_correction = corr
    occ.save()
    recompute_phrase_counters(occ.phrase)
    return occ, corr


@transaction.atomic
def resolve_duplicate_occurrence(
    dup_occ: MutashabihatOccurrence,
    *,
    reviewer_id: str,
    reason: str,
    supporting_evidence: str,
) -> tuple[MutashabihatOccurrence, EditorialCorrection]:
    """Formally adjudicate an exact duplicate occurrence record (`deduplicate_publish`)."""
    reviewer = _assert_human_reviewer(reviewer_id)
    r_text, ev_text = _assert_evidence(reason, supporting_evidence)
    if not dup_occ.is_exact_duplicate:
        raise EditorialWorkflowError(
            f"Occurrence ({dup_occ}) is not flagged as an exact duplicate."
        )
    now = timezone.now()
    tkey = _occ_target_key(dup_occ)

    corr = EditorialCorrection.objects.create(
        source_resource=dup_occ.source_version.resource,
        source_version=dup_occ.source_version,
        target_entity="mutashabihat_occurrence",
        target_key=tkey,
        revision_number=_next_revision_number(dup_occ.source_version, "mutashabihat_occurrence", tkey),
        original_value_json={
            "external_phrase_id": dup_occ.phrase.external_phrase_id,
            "ayah_key": dup_occ.ayah.verse_key,
            "original_range": [dup_occ.original_word_from, dup_occ.original_word_to],
            "raw_sequence_index": dup_occ.raw_sequence_index,
            "duplicate_of_raw_sequence_index": (
                dup_occ.duplicate_of.raw_sequence_index if dup_occ.duplicate_of_id else None
            ),
        },
        action="deduplicate_publish",
        replacement_value_json={"review_status": "excluded", "retain_primary_only": True},
        reason=r_text,
        supporting_evidence=ev_text,
        reviewer_id=reviewer,
        review_status="approved",
        reviewed_at=now,
        supersedes=dup_occ.applied_correction,
    )

    dup_occ.review_status = "excluded"
    dup_occ.reviewed_by = reviewer
    dup_occ.reviewed_at = now
    dup_occ.review_notes = r_text
    dup_occ.applied_correction = corr
    dup_occ.save()
    recompute_phrase_counters(dup_occ.phrase)
    return dup_occ, corr


@transaction.atomic
def include_omitted_source_occurrence(
    phrase: MutashabihatPhrase,
    *,
    reviewer_id: str,
    reason: str,
    supporting_evidence: str,
    word_from: int | None = None,
    word_to: int | None = None,
    approve: bool = False,
) -> tuple[MutashabihatOccurrence, EditorialCorrection]:
    """Explicitly add an editorial occurrence for an omitted source ayah (e.g. Phrase 1782 @ 3:28)."""
    reviewer = _assert_human_reviewer(reviewer_id)
    r_text, ev_text = _assert_evidence(reason, supporting_evidence)

    wf = word_from if word_from is not None else phrase.source_word_from
    wt = word_to if word_to is not None else phrase.source_word_to
    st_tok, et_tok = _resolve_validated_semantic_tokens(phrase.source_ayah, wf, wt)

    if MutashabihatOccurrence.objects.filter(
        phrase=phrase,
        ayah=phrase.source_ayah,
        word_from=wf,
        word_to=wt,
        is_exact_duplicate=False,
    ).exclude(review_status__in=["rejected", "excluded", "superseded"]).exists():
        raise EditorialWorkflowError(
            f"Phrase #{phrase.external_phrase_id} already has an active occurrence at "
            f"{phrase.source_ayah.verse_key} [{wf}..{wt}]."
        )

    now = timezone.now()
    tkey = f"phrase:{phrase.external_phrase_id}:include_source:{phrase.source_ayah.verse_key}"
    new_status = "approved" if approve else "needs_review"

    corr = EditorialCorrection.objects.create(
        source_resource=phrase.source_version.resource,
        source_version=phrase.source_version,
        target_entity="mutashabihat_phrase",
        target_key=tkey,
        revision_number=_next_revision_number(phrase.source_version, "mutashabihat_phrase", tkey),
        original_value_json={
            "external_phrase_id": phrase.external_phrase_id,
            "source_ayah": phrase.source_ayah.verse_key,
            "source_in_exported_occurrences": phrase.source_in_exported_occurrences,
            "source_in_phrase_verses_index": phrase.source_in_phrase_verses_index,
        },
        action="include_source_occ",
        replacement_value_json={
            "ayah_key": phrase.source_ayah.verse_key,
            "word_from": wf,
            "word_to": wt,
            "start_location": st_tok.location,
            "end_location": et_tok.location,
            "review_status": new_status,
        },
        reason=r_text,
        supporting_evidence=ev_text,
        reviewer_id=reviewer,
        review_status="approved" if approve else "needs_review",
        reviewed_at=now,
    )

    next_seq = (
        MutashabihatOccurrence.objects.filter(phrase=phrase, ayah=phrase.source_ayah)
        .order_by("-raw_sequence_index")
        .values_list("raw_sequence_index", flat=True)
        .first()
    )
    seq_idx = 0 if next_seq is None else next_seq + 1

    occ = MutashabihatOccurrence.objects.create(
        corpus=phrase.corpus,
        source_version=phrase.source_version,
        phrase=phrase,
        ayah=phrase.source_ayah,
        raw_source_record=phrase.raw_source_record,
        raw_sequence_index=seq_idx,
        is_editorial_addition=True,
        original_word_from=wf,
        original_word_to=wt,
        word_from=wf,
        word_to=wt,
        start_token=st_tok,
        end_token=et_tok,
        start_global_token_index=st_tok.global_token_index,
        end_global_token_index=et_tok.global_token_index,
        range_valid=True,
        is_source_ayah=True,
        matches_source_range=(wf == phrase.source_word_from and wt == phrase.source_word_to),
        is_exact_duplicate=False,
        match_kind="exact_uthmani",
        jaccard_word_overlap=1.0,
        anomaly_flags=["editorial_source_occurrence_addition"],
        review_status=new_status,
        reviewed_by=reviewer,
        reviewed_at=now,
        review_notes=r_text,
        applied_correction=corr,
    )
    recompute_phrase_counters(phrase)
    return occ, corr


@transaction.atomic
def defer_review(
    target: MutashabihatPhrase | MutashabihatOccurrence,
    *,
    reviewer_id: str,
    reason: str,
    supporting_evidence: str = "Deferred pending further scholarly review.",
) -> tuple[MutashabihatPhrase | MutashabihatOccurrence, EditorialCorrection]:
    """Defer a phrase or occurrence case for further scholarly review."""
    reviewer = _assert_human_reviewer(reviewer_id)
    r_text, ev_text = _assert_evidence(reason, supporting_evidence, require_evidence=False)
    now = timezone.now()

    is_phrase = isinstance(target, MutashabihatPhrase)
    entity = "mutashabihat_phrase" if is_phrase else "mutashabihat_occurrence"
    tkey = _phrase_target_key(target) if is_phrase else _occ_target_key(target)

    corr = EditorialCorrection.objects.create(
        source_resource=target.source_version.resource,
        source_version=target.source_version,
        target_entity=entity,
        target_key=tkey,
        revision_number=_next_revision_number(target.source_version, entity, tkey),
        original_value_json={"prior_review_status": target.review_status},
        action="defer_review",
        replacement_value_json={"review_status": "deferred"},
        reason=r_text,
        supporting_evidence=ev_text or "Deferred pending further review.",
        reviewer_id=reviewer,
        review_status="needs_review",
        reviewed_at=now,
        supersedes=target.applied_correction,
    )

    target.review_status = "deferred"
    target.reviewed_by = reviewer
    target.reviewed_at = now
    target.review_notes = r_text
    target.applied_correction = corr
    target.save()
    recompute_phrase_counters(target if is_phrase else target.phrase)
    return target, corr


@transaction.atomic
def reject_relationship(
    target: MutashabihatPhrase | MutashabihatOccurrence,
    *,
    reviewer_id: str,
    reason: str,
    supporting_evidence: str,
) -> tuple[MutashabihatPhrase | MutashabihatOccurrence, EditorialCorrection]:
    """Reject an unsupported Mutashabihat phrase or occurrence (retaining all raw evidence)."""
    reviewer = _assert_human_reviewer(reviewer_id)
    r_text, ev_text = _assert_evidence(reason, supporting_evidence)
    now = timezone.now()

    is_phrase = isinstance(target, MutashabihatPhrase)
    entity = "mutashabihat_phrase" if is_phrase else "mutashabihat_occurrence"
    tkey = _phrase_target_key(target) if is_phrase else _occ_target_key(target)

    corr = EditorialCorrection.objects.create(
        source_resource=target.source_version.resource,
        source_version=target.source_version,
        target_entity=entity,
        target_key=tkey,
        revision_number=_next_revision_number(target.source_version, entity, tkey),
        original_value_json={"prior_review_status": target.review_status},
        action="reject_relationship",
        replacement_value_json={"review_status": "rejected"},
        reason=r_text,
        supporting_evidence=ev_text,
        reviewer_id=reviewer,
        review_status="rejected",
        reviewed_at=now,
        supersedes=target.applied_correction,
    )

    target.review_status = "rejected"
    target.reviewed_by = reviewer
    target.reviewed_at = now
    target.review_notes = r_text
    target.applied_correction = corr
    target.save()
    recompute_phrase_counters(target if is_phrase else target.phrase)
    return target, corr


@transaction.atomic
def supersede_editorial_decision(
    target: MutashabihatPhrase | MutashabihatOccurrence,
    *,
    new_review_status: str,
    reviewer_id: str,
    reason: str,
    supporting_evidence: str,
    new_word_from: int | None = None,
    new_word_to: int | None = None,
) -> tuple[MutashabihatPhrase | MutashabihatOccurrence, EditorialCorrection]:
    """Supersede a previous editorial decision cleanly via append-only revision chain."""
    reviewer = _assert_human_reviewer(reviewer_id)
    r_text, ev_text = _assert_evidence(reason, supporting_evidence)

    prior = target.applied_correction
    if prior is None:
        raise EditorialWorkflowError(
            "Target has no prior applied EditorialCorrection to supersede."
        )

    is_phrase = isinstance(target, MutashabihatPhrase)
    entity = "mutashabihat_phrase" if is_phrase else "mutashabihat_occurrence"
    tkey = _phrase_target_key(target) if is_phrase else _occ_target_key(target)
    now = timezone.now()

    if new_word_from is not None and new_word_to is not None:
        ayah_obj = target.source_ayah if is_phrase else target.ayah
        st_tok, et_tok = _resolve_validated_semantic_tokens(ayah_obj, new_word_from, new_word_to)
    else:
        st_tok = target.source_start_token if is_phrase else target.start_token
        et_tok = target.source_end_token if is_phrase else target.end_token

    if new_review_status == "approved" and (st_tok is None or et_tok is None):
        raise EditorialWorkflowError("Cannot supersede into 'approved' without a valid canonical token range.")

    # Mark previous correction superseded (never deleted or evidence-mutated!)
    prior.review_status = "superseded"
    prior.save(update_fields=["review_status"])

    corr = EditorialCorrection.objects.create(
        source_resource=target.source_version.resource,
        source_version=target.source_version,
        target_entity=entity,
        target_key=tkey,
        revision_number=_next_revision_number(target.source_version, entity, tkey),
        original_value_json={
            "superseded_correction_id": prior.id,
            "superseded_revision_number": prior.revision_number,
            "prior_review_status": target.review_status,
        },
        action="supersede_decision",
        replacement_value_json={
            "review_status": new_review_status,
            "word_from": new_word_from if new_word_from is not None else (target.source_word_from if is_phrase else target.word_from),
            "word_to": new_word_to if new_word_to is not None else (target.source_word_to if is_phrase else target.word_to),
        },
        reason=r_text,
        supporting_evidence=ev_text,
        reviewer_id=reviewer,
        review_status="approved" if new_review_status == "approved" else ("rejected" if new_review_status == "rejected" else "needs_review"),
        reviewed_at=now,
        supersedes=prior,
    )

    if new_word_from is not None and new_word_to is not None:
        if is_phrase:
            target.source_word_from = new_word_from
            target.source_word_to = new_word_to
            target.source_start_token = st_tok
            target.source_end_token = et_tok
            target.source_range_valid = True
        else:
            target.word_from = new_word_from
            target.word_to = new_word_to
            target.start_token = st_tok
            target.end_token = et_tok
            target.start_global_token_index = st_tok.global_token_index
            target.end_global_token_index = et_tok.global_token_index
            target.range_valid = True

    target.review_status = new_review_status
    target.reviewed_by = reviewer
    target.reviewed_at = now
    target.review_notes = r_text
    target.applied_correction = corr
    target.save()
    recompute_phrase_counters(target if is_phrase else target.phrase)
    return target, corr


def get_editorial_history(target: MutashabihatPhrase | MutashabihatOccurrence) -> list[dict]:
    """Return chronological editorial revision history for a phrase or occurrence."""
    is_phrase = isinstance(target, MutashabihatPhrase)
    entity = "mutashabihat_phrase" if is_phrase else "mutashabihat_occurrence"
    tkey = _phrase_target_key(target) if is_phrase else _occ_target_key(target)
    rows = EditorialCorrection.objects.filter(
        source_version=target.source_version,
        target_entity=entity,
        target_key=tkey,
    ).order_by("revision_number", "id")
    return [
        {
            "revision_number": r.revision_number,
            "action": r.action,
            "review_status": r.review_status,
            "reviewer_id": r.reviewer_id,
            "reviewed_at": r.reviewed_at.isoformat() if r.reviewed_at else None,
            "reason": r.reason,
            "supporting_evidence": r.supporting_evidence,
            "original_value_json": r.original_value_json,
            "replacement_value_json": r.replacement_value_json,
            "supersedes_revision": r.supersedes.revision_number if r.supersedes_id else None,
        }
        for r in rows
    ]
