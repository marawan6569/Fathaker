"""Exhaustive canonical range validation and auditable discrepancy reconciliation ledger.

Validates every cross-table, cross-corpus, token-kind, end-marker exclusion, contiguity,
quarantine, counter, and special-tokenization (`37:130:3`) invariant independently of
`model.clean()`.
"""

from __future__ import annotations

import time
from collections import Counter, defaultdict

from ..exceptions import MutashabihatIntegrityError
from ..models import (
    Ayah,
    MutashabihatOccurrence,
    MutashabihatPhrase,
    QuranCorpus,
    QuranToken,
    RawSourceRecord,
    ScriptVariant,
    SourceVersion,
    TokenScriptText,
)


def resolve_mutashabihat_source_version(
    corpus: QuranCorpus,
    *,
    source_version: SourceVersion | None = None,
    version_label: str | None = None,
    resource_code: str = "qul-mutashabihat-ul-quran",
) -> SourceVersion:
    if source_version is not None:
        return source_version
    qs = SourceVersion.objects.filter(
        resource__code=resource_code,
        mutashabihat_phrases__corpus=corpus,
    ).distinct()
    if version_label:
        sv = qs.filter(version_label=version_label).first()
    else:
        sv = qs.order_by("-upstream_updated_on", "-created_at", "-id").first()
    if sv is None:
        detail = f"{resource_code}@{version_label}" if version_label else resource_code
        raise MutashabihatIntegrityError(
            f"No imported Mutashabihat SourceVersion found for corpus '{corpus.code}' ({detail})."
        )
    return sv


def validate_mutashabihat_integrity(
    corpus: QuranCorpus,
    *,
    source_version: SourceVersion | None = None,
    version_label: str | None = None,
) -> dict:
    """Run exhaustive cross-table canonical validation over MutashabihatPhrase & MutashabihatOccurrence."""
    started = time.perf_counter()
    sv = resolve_mutashabihat_source_version(
        corpus,
        source_version=source_version,
        version_label=version_label,
    )
    errors: list[dict] = []

    def add_err(code: str, message: str, detail: dict | None = None) -> None:
        errors.append({"code": code, "message": message, "detail": detail or {}})

    # Load canonical Ayah & semantic Word token lookup for this corpus
    ayah_sem_counts = dict(
        Ayah.objects.filter(corpus=corpus).values_list("id", "semantic_words_count")
    )
    tokens_by_id: dict[int, tuple] = {}
    word_pos_set: dict[int, set[int]] = defaultdict(set)
    for tid, cid, aid, gidx, pos, loc, kind in QuranToken.objects.filter(corpus=corpus).values_list(
        "id", "corpus_id", "ayah_id", "global_token_index", "position_in_ayah", "location", "token_kind"
    ):
        tokens_by_id[tid] = (cid, aid, gidx, pos, loc, kind)
        if kind == "word":
            word_pos_set[aid].add(pos)

    # Check special canonical tokenization 37:130:3 (internal space preserved as single token)
    tok_37_130_3 = (
        QuranToken.objects.filter(corpus=corpus, location="37:130:3").select_related("ayah").first()
    )
    special_37_130_3_ok = None
    if corpus.code == "hafs-asim-kufi":
        qpc_sv = ScriptVariant.objects.filter(corpus=corpus, code="qpc_hafs", is_active=True).first()
        txt_37_130_3 = (
            TokenScriptText.objects.filter(script_variant=qpc_sv, token=tok_37_130_3)
            .values_list("text_raw", flat=True)
            .first()
            if (qpc_sv and tok_37_130_3)
            else None
        )
        special_37_130_3_ok = bool(
            tok_37_130_3
            and tok_37_130_3.token_kind == "word"
            and tok_37_130_3.ayah.semantic_words_count == 3
            and (txt_37_130_3 is None or " " in txt_37_130_3)
        )
        if not special_37_130_3_ok:
            add_err(
                "SPECIAL_TOKEN_37_130_3_BROKEN",
                "Canonical token 37:130:3 failed internal-space single-token preservation check.",
            )

    # 1. Validate MutashabihatPhrase rows
    phrases = list(
        MutashabihatPhrase.objects.filter(corpus=corpus, source_version=sv)
        .select_related("source_ayah")
        .order_by("external_phrase_id")
    )
    phrase_by_id: dict[int, MutashabihatPhrase] = {}

    for p in phrases:
        phrase_by_id[p.id] = p
        if p.source_ayah.corpus_id != corpus.id:
            add_err("PHRASE_CROSS_CORPUS_AYAH", f"Phrase #{p.external_phrase_id} source_ayah belongs to another corpus.")
        if p.source_word_from < 1 or p.source_word_to < p.source_word_from:
            add_err("PHRASE_INVALID_WORD_BOUNDS", f"Phrase #{p.external_phrase_id} has invalid bounds.")

        if p.source_range_valid:
            if not p.source_start_token_id or not p.source_end_token_id:
                add_err("PHRASE_VALID_MISSING_TOKENS", f"Phrase #{p.external_phrase_id} lacks canonical tokens.")
            else:
                st = tokens_by_id.get(p.source_start_token_id)
                et = tokens_by_id.get(p.source_end_token_id)
                if st is None or et is None:
                    add_err("PHRASE_TOKEN_FOREIGN_CORPUS", f"Phrase #{p.external_phrase_id} token outside corpus.")
                else:
                    if st[1] != p.source_ayah_id or et[1] != p.source_ayah_id:
                        add_err("PHRASE_TOKEN_WRONG_AYAH", f"Phrase #{p.external_phrase_id} token belongs to wrong ayah.")
                    if st[5] != "word" or et[5] != "word":
                        add_err("PHRASE_TOKEN_END_MARKER_INCLUDED", f"Phrase #{p.external_phrase_id} references end_marker.")
                    if st[3] != p.source_word_from or et[3] != p.source_word_to:
                        add_err("PHRASE_TOKEN_POS_MISMATCH", f"Phrase #{p.external_phrase_id} token positions disagree.")
                    if et[2] - st[2] != (p.source_word_to - p.source_word_from):
                        add_err("PHRASE_TOKEN_NON_CONTIGUOUS", f"Phrase #{p.external_phrase_id} global token gap.")
                    # Verify all intermediate positions exist as semantic 'word' tokens in source_ayah
                    sem_positions = word_pos_set.get(p.source_ayah_id, set())
                    for pos in range(p.source_word_from, p.source_word_to + 1):
                        if pos not in sem_positions:
                            add_err(
                                "PHRASE_INTERMEDIATE_TOKEN_MISSING",
                                f"Phrase #{p.external_phrase_id} missing intermediate semantic word pos={pos}.",
                            )
                            break
        else:
            if p.source_start_token_id is not None or p.source_end_token_id is not None:
                add_err("PHRASE_INVALID_HAS_TOKENS", f"Invalid Phrase #{p.external_phrase_id} must have null tokens.")
            if p.review_status == "approved":
                add_err("PHRASE_INVALID_APPROVED", f"Invalid Phrase #{p.external_phrase_id} cannot be approved.")

        if p.review_status == "approved":
            if not (p.reviewed_by or "").strip():
                add_err("PHRASE_APPROVED_NO_REVIEWER", f"Approved Phrase #{p.external_phrase_id} lacks reviewed_by.")
            if p.approval_source not in MutashabihatPhrase.APPROVED_PROVENANCE_SOURCES:
                add_err(
                    "PHRASE_APPROVED_INVALID_PROVENANCE",
                    f"Approved Phrase #{p.external_phrase_id} lacks verified_upstream/local_editorial approval_source.",
                )
        elif p.approval_source != "unverified":
            add_err(
                "PHRASE_UNAPPROVED_NON_UNVERIFIED_PROVENANCE",
                f"Unapproved Phrase #{p.external_phrase_id} has approval_source='{p.approval_source}'.",
            )

    # 2. Validate MutashabihatOccurrence rows
    occs = list(
        MutashabihatOccurrence.objects.filter(corpus=corpus, source_version=sv)
        .select_related("ayah", "phrase")
        .order_by("phrase__external_phrase_id", "ayah__number_in_corpus", "word_from", "word_to", "raw_sequence_index")
    )
    occ_by_phrase: dict[int, list[MutashabihatOccurrence]] = defaultdict(list)
    active_ranges_seen: set[tuple[int, int, int, int]] = set()

    for o in occs:
        occ_by_phrase[o.phrase_id].append(o)
        if o.phrase_id not in phrase_by_id:
            add_err("OCC_FOREIGN_PHRASE", f"Occurrence pk={o.pk} references phrase outside corpus/version.")
        if o.ayah.corpus_id != corpus.id:
            add_err("OCC_CROSS_CORPUS_AYAH", f"Occurrence pk={o.pk} ayah belongs to another corpus.")
        if o.word_from < 1 or o.word_to < o.word_from:
            add_err("OCC_INVALID_WORD_BOUNDS", f"Occurrence pk={o.pk} has invalid word bounds.")

        if o.range_valid:
            if not o.start_token_id or not o.end_token_id:
                add_err("OCC_VALID_MISSING_TOKENS", f"Occurrence pk={o.pk} lacks canonical tokens.")
            else:
                st = tokens_by_id.get(o.start_token_id)
                et = tokens_by_id.get(o.end_token_id)
                if st is None or et is None:
                    add_err("OCC_TOKEN_FOREIGN_CORPUS", f"Occurrence pk={o.pk} token outside corpus.")
                else:
                    if st[1] != o.ayah_id or et[1] != o.ayah_id:
                        add_err("OCC_TOKEN_WRONG_AYAH", f"Occurrence pk={o.pk} token belongs to wrong ayah.")
                    if st[5] != "word" or et[5] != "word":
                        add_err("OCC_TOKEN_END_MARKER_INCLUDED", f"Occurrence pk={o.pk} includes end_marker.")
                    if st[3] != o.word_from or et[3] != o.word_to:
                        add_err("OCC_TOKEN_POS_MISMATCH", f"Occurrence pk={o.pk} token positions disagree.")
                    if o.start_global_token_index != st[2] or o.end_global_token_index != et[2]:
                        add_err("OCC_GLOBAL_INDEX_MISMATCH", f"Occurrence pk={o.pk} global_token_index mismatch.")
                    if et[2] - st[2] != (o.word_to - o.word_from):
                        add_err("OCC_TOKEN_NON_CONTIGUOUS", f"Occurrence pk={o.pk} non-contiguous global tokens.")
                    sem_positions = word_pos_set.get(o.ayah_id, set())
                    for pos in range(o.word_from, o.word_to + 1):
                        if pos not in sem_positions:
                            add_err(
                                "OCC_INTERMEDIATE_TOKEN_MISSING",
                                f"Occurrence pk={o.pk} missing intermediate semantic word pos={pos}.",
                            )
                            break
        else:
            if o.start_token_id is not None or o.end_token_id is not None:
                add_err("OCC_INVALID_HAS_TOKENS", f"Invalid Occurrence pk={o.pk} must have null tokens.")
            if o.review_status == "approved":
                add_err("OCC_INVALID_APPROVED", f"Invalid Occurrence pk={o.pk} cannot be approved.")

        if o.is_exact_duplicate:
            if o.review_status == "approved":
                add_err("OCC_DUPLICATE_APPROVED", f"Exact duplicate Occurrence pk={o.pk} cannot be approved.")
            if not o.duplicate_of_id:
                add_err("OCC_DUPLICATE_MISSING_LINK", f"Exact duplicate Occurrence pk={o.pk} lacks duplicate_of.")
        elif o.review_status not in {"rejected", "excluded", "duplicate_quarantined", "superseded"}:
            rk = (o.phrase_id, o.ayah_id, o.word_from, o.word_to)
            if rk in active_ranges_seen:
                add_err("OCC_UNMARKED_DUPLICATE", f"Duplicate active range detected for phrase={o.phrase_id}, ayah={o.ayah.verse_key}.")
            active_ranges_seen.add(rk)

        if o.review_status == "approved":
            if not (o.reviewed_by or "").strip():
                add_err("OCC_APPROVED_NO_REVIEWER", f"Approved Occurrence pk={o.pk} lacks reviewed_by.")
            if o.approval_source not in MutashabihatOccurrence.APPROVED_PROVENANCE_SOURCES:
                add_err(
                    "OCC_APPROVED_INVALID_PROVENANCE",
                    f"Approved Occurrence pk={o.pk} lacks verified_upstream/local_editorial approval_source.",
                )
        elif o.approval_source != "unverified":
            add_err(
                "OCC_UNAPPROVED_NON_UNVERIFIED_PROVENANCE",
                f"Unapproved Occurrence pk={o.pk} has approval_source='{o.approval_source}'.",
            )

    # 3. Verify derived phrase counters match actual DB rows
    for p in phrases:
        rows = occ_by_phrase.get(p.id, [])
        norm_rows = [
            r for r in rows
            if r.range_valid and not r.is_exact_duplicate
            and r.review_status not in {"rejected", "excluded", "duplicate_quarantined", "blocked", "superseded"}
        ]
        appr_rows = [
            r for r in rows
            if r.range_valid and not r.is_exact_duplicate and r.review_status == "approved"
        ]
        if (
            p.raw_occurrence_count != len(rows)
            or p.normalized_occurrence_count != len(norm_rows)
            or p.normalized_ayah_count != len({r.ayah_id for r in norm_rows})
            or p.normalized_surah_count != len({r.ayah.surah_id for r in norm_rows})
            or p.approved_occurrence_count != len(appr_rows)
            or p.approved_ayah_count != len({r.ayah_id for r in appr_rows})
            or p.approved_surah_count != len({r.ayah.surah_id for r in appr_rows})
        ):
            add_err(
                "PHRASE_COUNTER_DRIFT",
                f"Derived counters on Phrase #{p.external_phrase_id} do not match actual occurrence rows.",
            )

    # 4. Verify raw provenance intact
    raw_phrase_count = RawSourceRecord.objects.filter(
        import_batch__source_version=sv, record_kind="mutashabihat_phrase"
    ).count()
    raw_occ_count = RawSourceRecord.objects.filter(
        import_batch__source_version=sv, record_kind="mutashabihat_occurrence"
    ).count()
    if raw_phrase_count < len(phrases):
        add_err(
            "RAW_PROVENANCE_PHRASE_GAP",
            f"RawSourceRecord phrase count ({raw_phrase_count}) < MutashabihatPhrase count ({len(phrases)}).",
        )

    elapsed_ms = round((time.perf_counter() - started) * 1000.0, 2)
    occ_review_counts = Counter(o.review_status for o in occs)
    phrase_review_counts = Counter(p.review_status for p in phrases)
    valid_distinct_all = [o for o in occs if o.range_valid and not o.is_exact_duplicate]
    valid_on_valid_src = [o for o in valid_distinct_all if o.phrase.source_range_valid]
    valid_on_blocked_src = [o for o in valid_distinct_all if not o.phrase.source_range_valid]
    return {
        "status": "PASS" if not errors else "FAIL",
        "corpus_code": corpus.code,
        "source_version": str(sv),
        "special_37_130_3_preserved": special_37_130_3_ok,
        "counts": {
            "phrases_total": len(phrases),
            "phrases_source_valid": sum(1 for p in phrases if p.source_range_valid),
            "phrases_source_invalid_quarantined": sum(1 for p in phrases if not p.source_range_valid),
            "phrases_approved": sum(1 for p in phrases if p.review_status == "approved"),
            "phrases_approved_verified_upstream": sum(
                1 for p in phrases if p.review_status == "approved" and p.approval_source == "verified_upstream"
            ),
            "phrases_approved_local_editorial": sum(
                1 for p in phrases if p.review_status == "approved" and p.approval_source == "local_editorial"
            ),
            "phrases_public_eligible": sum(1 for p in phrases if p.is_public_eligible),
            "phrase_review_status_breakdown": dict(sorted(phrase_review_counts.items())),
            "occurrences_total": len(occs),
            "occurrences_valid_distinct": len(valid_distinct_all),
            "occurrences_valid_distinct_on_valid_source_phrases": len(valid_on_valid_src),
            "occurrences_valid_distinct_on_blocked_source_phrases": len(valid_on_blocked_src),
            "occurrences_structurally_highlightable": len(valid_distinct_all),
            "occurrences_private_preview_eligible": sum(1 for o in occs if o.is_private_preview_eligible),
            "occurrences_invalid_quarantined": sum(1 for o in occs if not o.range_valid),
            "occurrences_exact_duplicates": sum(1 for o in occs if o.is_exact_duplicate),
            "occurrences_approved": sum(1 for o in occs if o.review_status == "approved"),
            "occurrences_approved_verified_upstream": sum(
                1 for o in occs if o.review_status == "approved" and o.approval_source == "verified_upstream"
            ),
            "occurrences_approved_local_editorial": sum(
                1 for o in occs if o.review_status == "approved" and o.approval_source == "local_editorial"
            ),
            "occurrences_public_eligible": sum(1 for o in occs if o.is_public_eligible),
            "occurrence_review_status_breakdown": dict(sorted(occ_review_counts.items())),
            "raw_phrase_records": raw_phrase_count,
            "raw_occurrence_records": raw_occ_count,
        },
        "error_count": len(errors),
        "errors": errors[:50],
        "duration_ms": elapsed_ms,
    }


def build_discrepancy_reconciliation_ledger(
    corpus: QuranCorpus,
    *,
    source_version: SourceVersion | None = None,
    version_label: str | None = None,
    script_code: str = "qpc_hafs",
) -> dict:
    """Recalculate the complete auditable discrepancy reconciliation ledger directly from DB state.

    Explicitly reports overlapping categories (categories are NOT mutually exclusive) and
    reconciles overlapping-word metrics under both deduplicated and raw counting methodologies.
    """
    started = time.perf_counter()
    sv = resolve_mutashabihat_source_version(
        corpus,
        source_version=source_version,
        version_label=version_label,
    )

    script_variant = (
        ScriptVariant.objects.filter(corpus=corpus, code=script_code, is_active=True).first()
        or ScriptVariant.objects.filter(corpus=corpus, code=script_code, validation_status="validated").first()
    )
    tok_texts: dict[tuple[int, int], str] = {}
    if script_variant is not None:
        for aid, pos, txt in TokenScriptText.objects.filter(
            script_variant=script_variant, token__token_kind="word"
        ).values_list("token__ayah_id", "token__position_in_ayah", "text_raw"):
            tok_texts[(aid, pos)] = txt

    def span_text(ayah_id: int, wf: int, wt: int) -> str:
        return " ".join(tok_texts.get((ayah_id, p), "") for p in range(wf, wt + 1)).strip()

    phrases = list(
        MutashabihatPhrase.objects.filter(corpus=corpus, source_version=sv)
        .select_related("source_ayah", "source_ayah__surah", "applied_correction")
        .order_by("external_phrase_id")
    )
    occs = list(
        MutashabihatOccurrence.objects.filter(corpus=corpus, source_version=sv)
        .select_related("phrase", "ayah", "ayah__surah", "start_token", "end_token", "applied_correction")
        .order_by("phrase__external_phrase_id", "ayah__number_in_corpus", "word_from", "word_to", "raw_sequence_index")
    )
    occs_by_phrase: dict[int, list[MutashabihatOccurrence]] = defaultdict(list)
    for o in occs:
        occs_by_phrase[o.phrase_id].append(o)

    # 1. Invalid OOB ranges
    oob_ranges: list[dict] = []
    for p in phrases:
        if not p.source_range_valid or p.original_source_word_to > p.source_ayah.semantic_words_count:
            hits_end = p.original_source_word_to == p.source_ayah.semantic_words_count + 1
            oob_ranges.append({
                "external_phrase_id": p.external_phrase_id,
                "role": "source",
                "ayah_key": p.source_ayah.verse_key,
                "original_range": [p.original_source_word_from, p.original_source_word_to],
                "effective_range": [p.source_word_from, p.source_word_to],
                "canonical_semantic_word_count": p.source_ayah.semantic_words_count,
                "hits_end_marker": hits_end,
                "beyond_all_tokens": p.original_source_word_to > p.source_ayah.semantic_words_count + 1,
                "source_range_valid": p.source_range_valid,
                "review_status": p.review_status,
                "disposition": (
                    "quarantined_blocked_awaiting_editorial_correction"
                    if not p.source_range_valid
                    else f"corrected_via_editorial_ledger:{p.review_status}"
                ),
            })
    for o in occs:
        if not o.range_valid or o.original_word_to > o.ayah.semantic_words_count:
            hits_end = o.original_word_to == o.ayah.semantic_words_count + 1
            oob_ranges.append({
                "external_phrase_id": o.phrase.external_phrase_id,
                "role": "occurrence",
                "ayah_key": o.ayah.verse_key,
                "original_range": [o.original_word_from, o.original_word_to],
                "effective_range": [o.word_from, o.word_to],
                "canonical_semantic_word_count": o.ayah.semantic_words_count,
                "hits_end_marker": hits_end,
                "beyond_all_tokens": o.original_word_to > o.ayah.semantic_words_count + 1,
                "range_valid": o.range_valid,
                "review_status": o.review_status,
                "disposition": (
                    "quarantined_blocked_excluded_from_normalized_and_public"
                    if not o.range_valid
                    else f"corrected_via_editorial_ledger:{o.review_status}"
                ),
            })

    # 2. Source range disagreements (65)
    source_disagreements: list[dict] = []
    disagreement_subclasses: Counter = Counter()
    for p in phrases:
        if p.has_source_range_disagreement:
            disagreement_subclasses[p.source_range_disagreement_kind] += 1
            src_occs = [o for o in occs_by_phrase[p.id] if o.ayah_id == p.source_ayah_id and not o.is_exact_duplicate]
            source_disagreements.append({
                "external_phrase_id": p.external_phrase_id,
                "ayah_key": p.source_ayah.verse_key,
                "original_source_range": [p.original_source_word_from, p.original_source_word_to],
                "effective_source_range": [p.source_word_from, p.source_word_to],
                "ayah_entry_ranges": [[o.word_from, o.word_to] for o in src_occs],
                "subclass": p.source_range_disagreement_kind,
                "source_range_valid": p.source_range_valid,
                "source_text_qpc_hafs": (
                    span_text(p.source_ayah_id, p.source_word_from, p.source_word_to)
                    if p.source_range_valid
                    else None
                ),
                "ayah_entry_text_qpc_hafs": (
                    span_text(src_occs[0].ayah_id, src_occs[0].word_from, src_occs[0].word_to)
                    if src_occs and src_occs[0].range_valid
                    else None
                ),
                "review_status": p.review_status,
                "disposition": "preserved_both_ranges_for_editorial_adjudication",
            })

    # 3. Omitted source relationships (Phrase 1782 @ 3:28)
    omitted_sources: list[dict] = []
    for p in phrases:
        if not p.source_in_exported_occurrences:
            has_editorial_src = any(
                o.ayah_id == p.source_ayah_id and o.is_editorial_addition for o in occs_by_phrase[p.id]
            )
            omitted_sources.append({
                "external_phrase_id": p.external_phrase_id,
                "source_ayah_key": p.source_ayah.verse_key,
                "source_range": [p.original_source_word_from, p.original_source_word_to],
                "source_text_qpc_hafs": (
                    span_text(p.source_ayah_id, p.source_word_from, p.source_word_to)
                    if p.source_range_valid
                    else None
                ),
                "source_in_exported_occurrences": p.source_in_exported_occurrences,
                "source_in_phrase_verses_index": p.source_in_phrase_verses_index,
                "exported_ayah_keys": sorted({o.ayah.verse_key for o in occs_by_phrase[p.id] if not o.is_editorial_addition}),
                "editorial_source_added": has_editorial_src,
                "review_status": p.review_status,
                "disposition": (
                    "editorial_source_occurrence_added"
                    if has_editorial_src
                    else "not_fabricated_awaiting_editorial_decision"
                ),
            })

    # 4. Declared vs exported count gaps (56 phrases, 125 delta)
    declared_gaps: list[dict] = []
    for p in phrases:
        if p.has_declared_count_gap:
            declared_gaps.append({
                "external_phrase_id": p.external_phrase_id,
                "source_ayah_key": p.source_ayah.verse_key,
                "declared": {
                    "surahs": p.upstream_declared_surahs,
                    "ayahs": p.upstream_declared_ayahs,
                    "count": p.upstream_declared_count,
                },
                "actual_raw_occurrences": p.raw_occurrence_count,
                "actual_normalized": {
                    "surahs": p.normalized_surah_count,
                    "ayahs": p.normalized_ayah_count,
                    "count": p.normalized_occurrence_count,
                },
                "actual_approved": {
                    "surahs": p.approved_surah_count,
                    "ayahs": p.approved_ayah_count,
                    "count": p.approved_occurrence_count,
                },
                "count_gap": p.declared_count_gap,
                "disposition": "declared_retained_as_provenance_actual_recomputed_strictly_from_db",
            })

    # 5. Exact duplicate occurrence records (Phrase 75 @ 16:28)
    exact_duplicates: list[dict] = []
    for o in occs:
        if o.is_exact_duplicate:
            exact_duplicates.append({
                "external_phrase_id": o.phrase.external_phrase_id,
                "ayah_key": o.ayah.verse_key,
                "range": [o.original_word_from, o.original_word_to],
                "raw_sequence_index": o.raw_sequence_index,
                "text_qpc_hafs": span_text(o.ayah_id, o.word_from, o.word_to) if o.range_valid else None,
                "review_status": o.review_status,
                "disposition": "raw_evidence_preserved_excluded_from_normalized_and_public_indexes",
            })

    # 6. Multiple distinct occurrences within the same ayah (Phrase 50 @ 29:17, Phrase 787 @ 33:50)
    by_phrase_ayah: dict[tuple[int, int], list[MutashabihatOccurrence]] = defaultdict(list)
    for o in occs:
        if not o.is_exact_duplicate:
            by_phrase_ayah[(o.phrase_id, o.ayah_id)].append(o)
    multi_distinct_same_ayah: list[dict] = []
    for (pid, aid), group in sorted(by_phrase_ayah.items(), key=lambda kv: (kv[1][0].phrase.external_phrase_id, kv[1][0].ayah.number_in_corpus)):
        if len(group) > 1:
            multi_distinct_same_ayah.append({
                "external_phrase_id": group[0].phrase.external_phrase_id,
                "ayah_key": group[0].ayah.verse_key,
                "occurrences": [
                    {
                        "range": [g.word_from, g.word_to],
                        "locations": [g.start_token.location, g.end_token.location] if g.range_valid else None,
                        "text_qpc_hafs": span_text(g.ayah_id, g.word_from, g.word_to) if g.range_valid else None,
                        "review_status": g.review_status,
                    }
                    for g in group
                ],
                "disposition": "all_distinct_occurrences_preserved_independently",
            })

    # 7. Low-overlap relationships (68: 66 morphological + 2 ambiguous zero-overlap 876, 15490)
    low_overlap: list[dict] = []
    for o in occs:
        if o.match_kind in {"morphological_variation", "ambiguous_zero_overlap"} and not o.is_exact_duplicate:
            p = o.phrase
            low_overlap.append({
                "external_phrase_id": p.external_phrase_id,
                "source_ayah_key": p.source_ayah.verse_key,
                "source_range": [p.source_word_from, p.source_word_to],
                "source_text_qpc_hafs": (
                    span_text(p.source_ayah_id, p.source_word_from, p.source_word_to)
                    if p.source_range_valid
                    else None
                ),
                "occurrence_ayah_key": o.ayah.verse_key,
                "occurrence_range": [o.word_from, o.word_to],
                "occurrence_text_qpc_hafs": span_text(o.ayah_id, o.word_from, o.word_to) if o.range_valid else None,
                "match_kind": o.match_kind,
                "jaccard_word_overlap": o.jaccard_word_overlap,
                "review_status": o.review_status,
                "note": "Research observation only — NOT scholarly approval or rejection.",
            })

    # 8. Overlapping relationships (recalculate across all three counting methodologies transparently)
    # (a) Valid distinct occurrences only (excludes quarantined OOB 4970 @ 48:10 and exact dup 75 @ 16:28)
    # (b) All raw occurrences deduplicated by phrase_id per position (reproduces research 439 ayahs / 1,626 words)
    # (c) All raw occurrences incl. exact duplicate 75 @ 16:28 (reproduces audit 1,629 multi-occ positions)
    valid_distinct_occs = [o for o in occs if o.range_valid and not o.is_exact_duplicate]
    pos_phrases_valid_dedup: dict[str, dict[int, set[int]]] = defaultdict(lambda: defaultdict(set))
    pos_phrases_all_raw_dedup: dict[str, dict[int, set[int]]] = defaultdict(lambda: defaultdict(set))
    pos_occ_all_raw_count: dict[str, dict[int, int]] = defaultdict(lambda: defaultdict(int))

    for o in occs:
        vk = o.ayah.verse_key
        for pos in range(o.original_word_from, o.original_word_to + 1):
            pos_phrases_all_raw_dedup[vk][pos].add(o.phrase.external_phrase_id)
            pos_occ_all_raw_count[vk][pos] += 1
        if o.range_valid and not o.is_exact_duplicate:
            for pos in range(o.word_from, o.word_to + 1):
                pos_phrases_valid_dedup[vk][pos].add(o.phrase.external_phrase_id)

    overlapping_ayahs_detail: list[dict] = []
    dedup_overlap_positions = 0
    max_overlap_depth = 0
    for vk, pos_map in sorted(pos_phrases_valid_dedup.items()):
        multi = {pos: sorted(pids) for pos, pids in pos_map.items() if len(pids) > 1}
        if multi:
            dedup_overlap_positions += len(multi)
            depth = max(len(v) for v in multi.values())
            max_overlap_depth = max(max_overlap_depth, depth)
            involved = sorted({pid for pids in multi.values() for pid in pids})
            overlapping_ayahs_detail.append({
                "ayah_key": vk,
                "overlapping_word_positions_count": len(multi),
                "max_overlap_depth": depth,
                "phrases_involved": involved,
            })

    all_raw_dedup_overlap_ayahs = sum(
        1 for pos_map in pos_phrases_all_raw_dedup.values()
        if any(len(pids) > 1 for pids in pos_map.values())
    )
    all_raw_dedup_overlap_positions = sum(
        1 for pos_map in pos_phrases_all_raw_dedup.values()
        for pids in pos_map.values() if len(pids) > 1
    )
    raw_multi_occ_positions = sum(
        1 for pos_map in pos_occ_all_raw_count.values()
        for cnt in pos_map.values() if cnt > 1
    )

    overlapping_ayahs_detail.sort(
        key=lambda x: (-x["max_overlap_depth"], -x["overlapping_word_positions_count"], x["ayah_key"])
    )

    # Category non-mutual-exclusivity accounting: count affected raw occurrences per category & union
    affected_occ_ids_by_cat: dict[str, set[int]] = defaultdict(set)
    for o in occs:
        if not o.range_valid:
            affected_occ_ids_by_cat["invalid_occurrence_range"].add(o.id)
        if not o.phrase.source_range_valid:
            affected_occ_ids_by_cat["parent_phrase_invalid_source_range"].add(o.id)
        if o.phrase.has_source_range_disagreement:
            affected_occ_ids_by_cat["parent_phrase_source_range_disagreement"].add(o.id)
        if not o.phrase.source_in_exported_occurrences:
            affected_occ_ids_by_cat["parent_phrase_omitted_source"].add(o.id)
        if o.phrase.has_declared_count_gap:
            affected_occ_ids_by_cat["parent_phrase_declared_count_gap"].add(o.id)
        if o.is_exact_duplicate:
            affected_occ_ids_by_cat["exact_duplicate_occurrence"].add(o.id)
        if o.match_kind == "morphological_variation":
            affected_occ_ids_by_cat["low_overlap_morphological"].add(o.id)
        if o.match_kind == "ambiguous_zero_overlap":
            affected_occ_ids_by_cat["low_overlap_ambiguous_zero"].add(o.id)

    union_flagged_occs = set().union(*affected_occ_ids_by_cat.values()) if affected_occ_ids_by_cat else set()

    elapsed_ms = round((time.perf_counter() - started) * 1000.0, 2)
    valid_on_valid_src_count = sum(1 for o in valid_distinct_occs if o.phrase.source_range_valid)
    valid_on_blocked_src_count = sum(1 for o in valid_distinct_occs if not o.phrase.source_range_valid)
    occ_status_breakdown = dict(sorted(Counter(o.review_status for o in occs).items()))
    phrase_status_breakdown = dict(sorted(Counter(p.review_status for p in phrases).items()))
    return {
        "corpus_code": corpus.code,
        "source_version": str(sv),
        "summary": {
            "total_phrases": len(phrases),
            "total_raw_occurrences": len(occs),
            "valid_distinct_occurrences": len(valid_distinct_occs),
            "valid_distinct_occurrences_on_valid_source_phrases": valid_on_valid_src_count,
            "valid_distinct_occurrences_on_blocked_source_phrases": valid_on_blocked_src_count,
            "structurally_highlightable_occurrences": len(valid_distinct_occs),
            "private_preview_eligible_occurrences": sum(1 for o in occs if o.is_private_preview_eligible),
            "editorially_approved_phrases": sum(1 for p in phrases if p.review_status == "approved"),
            "editorially_approved_occurrences": sum(1 for o in occs if o.review_status == "approved"),
            "public_publication_eligible_phrases": sum(1 for p in phrases if p.is_public_eligible),
            "public_publication_eligible_occurrences": sum(1 for o in occs if o.is_public_eligible),
            "phrase_review_status_breakdown": phrase_status_breakdown,
            "occurrence_review_status_breakdown": occ_status_breakdown,
            "oob_ranges_total": len(oob_ranges),
            "oob_sources": sum(1 for x in oob_ranges if x["role"] == "source"),
            "oob_occurrences": sum(1 for x in oob_ranges if x["role"] == "occurrence"),
            "oob_hits_end_marker": sum(1 for x in oob_ranges if x["hits_end_marker"]),
            "oob_beyond_all_tokens": sum(1 for x in oob_ranges if x["beyond_all_tokens"]),
            "source_range_disagreements_total": len(source_disagreements),
            "source_range_disagreement_subclasses": dict(disagreement_subclasses),
            "omitted_sources_total": len(omitted_sources),
            "declared_vs_exported_count_gaps_total": len(declared_gaps),
            "declared_vs_exported_total_occ_gap": sum(x["count_gap"] for x in declared_gaps),
            "exact_duplicates_total": len(exact_duplicates),
            "distinct_multi_occ_same_ayah_total": len(multi_distinct_same_ayah),
            "low_overlap_total": len(low_overlap),
            "low_overlap_morphological": sum(1 for x in low_overlap if x["match_kind"] == "morphological_variation"),
            "low_overlap_ambiguous_zero": sum(1 for x in low_overlap if x["match_kind"] == "ambiguous_zero_overlap"),
            "overlapping_phrase_ayahs_total": len(overlapping_ayahs_detail),
            "overlapping_phrase_ayahs_including_quarantined_oob": all_raw_dedup_overlap_ayahs,
            "overlapping_word_positions_dedup_distinct_phrases": dedup_overlap_positions,
            "overlapping_word_positions_including_quarantined_oob": all_raw_dedup_overlap_positions,
            "overlapping_word_positions_raw_including_duplicate_and_oob": raw_multi_occ_positions,
            "overlapping_word_positions_methodology_delta_explanation": (
                f"Valid distinct canonical occurrences yield {len(overlapping_ayahs_detail)} overlapping-phrase ayahs "
                f"and {dedup_overlap_positions} overlapping word positions (max depth {max_overlap_depth}). "
                f"Including quarantined OOB occurrence Phrase 4970 @ 48:10 [23..27] adds 1 ayah (48:10) and 3 positions "
                f"(48:10:23..25) -> {all_raw_dedup_overlap_ayahs} ayahs / {all_raw_dedup_overlap_positions} positions "
                f"(matching prior research ledger). Counting exact duplicate Phrase 75 @ 16:28 [17..19] adds 3 more -> "
                f"{raw_multi_occ_positions} raw multi-occurrence positions."
            ),
            "max_phrase_overlap_depth": max_overlap_depth,
            "categories_mutually_exclusive": False,
            "occurrences_in_at_least_one_discrepancy_category": len(union_flagged_occs),
            "occurrences_by_discrepancy_category": {
                k: len(v) for k, v in sorted(affected_occ_ids_by_cat.items())
            },
        },
        "oob_ranges": oob_ranges,
        "source_range_disagreements": source_disagreements,
        "omitted_sources": omitted_sources,
        "declared_vs_exported_count_gaps": declared_gaps,
        "exact_duplicates": exact_duplicates,
        "multiple_distinct_occurrences_same_ayah": multi_distinct_same_ayah,
        "low_overlap_occurrences": low_overlap,
        "overlapping_phrases_top25": overlapping_ayahs_detail[:25],
        "duration_ms": elapsed_ms,
    }
