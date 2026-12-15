"""Release composition, immutability pinning, guarded lifecycle transitions, and rollback."""

from __future__ import annotations

from django.db import transaction
from django.utils import timezone

from ..exceptions import ImmutableRecordError, ReleaseLifecycleError
from ..models import (
    AssetPack,
    ContentRelease,
    ContentReleaseAssetPack,
    ContentReleaseCorrection,
    ContentReleaseMushafLayout,
    ContentReleaseMutashabihat,
    ContentReleaseRenderProfile,
    ContentReleaseScriptVariant,
    ContentReleaseSearchProfile,
    ContentReleaseSourceVersion,
    EditorialCorrection,
    MushafLayoutVersion,
    MutashabihatOccurrence,
    MutashabihatPhrase,
    QuranCorpus,
    ReleaseChannel,
    RenderProfile,
    ScriptVariant,
    SearchProfileVersion,
    SourceVersion,
    canonical_json_sha256,
)
from .validation import validate_release_integrity


def pin_source_version(release: ContentRelease, source_version: SourceVersion) -> ContentReleaseSourceVersion:
    if release.is_locked:
        raise ImmutableRecordError(f"Release '{release.release_id}' is locked ({release.status}).")
    return ContentReleaseSourceVersion.objects.create(
        release=release,
        source_version=source_version,
        source_resource=source_version.resource,
    )


def pin_editorial_correction(
    release: ContentRelease,
    correction: EditorialCorrection,
) -> ContentReleaseCorrection:
    if release.is_locked:
        raise ImmutableRecordError(f"Release '{release.release_id}' is locked ({release.status}).")
    return ContentReleaseCorrection.objects.create(release=release, correction=correction)


def pin_asset_pack(release: ContentRelease, asset_pack: AssetPack) -> ContentReleaseAssetPack:
    if release.is_locked:
        raise ImmutableRecordError(f"Release '{release.release_id}' is locked ({release.status}).")
    return ContentReleaseAssetPack.objects.create(
        release=release,
        asset_pack=asset_pack,
        pack_code=asset_pack.code,
    )


def pin_script_variant(
    release: ContentRelease,
    script_variant: ScriptVariant,
) -> ContentReleaseScriptVariant:
    if release.is_locked:
        raise ImmutableRecordError(f"Release '{release.release_id}' is locked ({release.status}).")
    if script_variant.validation_status != "validated":
        raise ReleaseLifecycleError(
            f"ScriptVariant '{script_variant}' must be validated before pinning to a ContentRelease."
        )
    return ContentReleaseScriptVariant.objects.create(
        release=release,
        script_variant=script_variant,
        script_code=script_variant.code,
        pinned_script_version=script_variant.version,
        pinned_content_sha256=script_variant.content_sha256,
        pinned_source_archive_sha256=script_variant.source_version.archive_sha256,
        pinned_distribution_eligible=script_variant.distribution_eligible,
        pinned_compatible_fonts_json=script_variant.snapshot_compatible_fonts(),
    )


def pin_search_profile(
    release: ContentRelease,
    search_profile_version: SearchProfileVersion,
) -> ContentReleaseSearchProfile:
    if release.is_locked:
        raise ImmutableRecordError(f"Release '{release.release_id}' is locked ({release.status}).")
    if search_profile_version.validation_status != "validated":
        raise ReleaseLifecycleError(
            f"SearchProfileVersion '{search_profile_version}' must be validated before pinning."
        )
    return ContentReleaseSearchProfile.objects.create(
        release=release,
        search_profile_version=search_profile_version,
        profile_code=search_profile_version.code,
        pinned_version=search_profile_version.version,
        pinned_algorithm_version=search_profile_version.algorithm_version,
        pinned_profile_sha256=search_profile_version.profile_sha256,
        pinned_script_content_sha256=search_profile_version.source_script_variant.content_sha256,
    )


def pin_mushaf_layout(
    release: ContentRelease,
    layout_version: MushafLayoutVersion,
) -> ContentReleaseMushafLayout:
    if release.is_locked:
        raise ImmutableRecordError(f"Release '{release.release_id}' is locked ({release.status}).")
    if layout_version.validation_status != "validated":
        raise ReleaseLifecycleError(
            f"MushafLayoutVersion '{layout_version}' must be validated before pinning to a ContentRelease."
        )
    if layout_version.edition.corpus_id != release.corpus_id:
        raise ReleaseLifecycleError(
            f"MushafLayoutVersion '{layout_version}' corpus does not match release '{release.release_id}'."
        )
    return ContentReleaseMushafLayout.objects.create(
        release=release,
        layout_version=layout_version,
        edition_code=layout_version.edition.code,
        pinned_layout_version=layout_version.version,
        pinned_layout_source_sha256=layout_version.layout_source_sha256,
        pinned_content_sha256=layout_version.content_sha256,
        pinned_page_count=layout_version.page_count,
        pinned_line_count=layout_version.line_count,
        pinned_covered_token_count=layout_version.covered_token_count,
        pinned_distribution_eligible=layout_version.distribution_eligible,
        pinned_attribution_json=layout_version.snapshot_attribution(),
    )


def pin_render_profile(
    release: ContentRelease,
    render_profile: RenderProfile,
) -> ContentReleaseRenderProfile:
    if release.is_locked:
        raise ImmutableRecordError(f"Release '{release.release_id}' is locked ({release.status}).")
    if render_profile.validation_status != "validated":
        raise ReleaseLifecycleError(
            f"RenderProfile '{render_profile}' must be validated before pinning to a ContentRelease."
        )
    if render_profile.corpus_id != release.corpus_id:
        raise ReleaseLifecycleError(
            f"RenderProfile '{render_profile}' corpus does not match release '{release.release_id}'."
        )
    snapshot = render_profile.build_inputs_snapshot()
    return ContentReleaseRenderProfile.objects.create(
        release=release,
        render_profile=render_profile,
        profile_code=render_profile.code,
        pinned_profile_version=render_profile.version,
        pinned_reading_mode=render_profile.reading_mode,
        pinned_rendering_engine=render_profile.rendering_engine,
        pinned_algorithm_version=render_profile.algorithm_version,
        pinned_profile_sha256=render_profile.profile_sha256 or canonical_json_sha256(snapshot),
        pinned_distribution_eligible=render_profile.distribution_eligible,
        pinned_inputs_snapshot_json=snapshot,
    )


def build_public_mutashabihat_snapshot(
    corpus,
    source_version: SourceVersion,
    *,
    release_id: str | None = None,
) -> dict:
    """Resolve the exact deterministic public-eligible Mutashabihat relationship snapshot.

    Inclusion policy (fails closed; never includes private_preview or unapproved records):
    - Phrase MUST have `review_status='approved'`, `approval_source in {'verified_upstream',
      'local_editorial'}`, `source_range_valid=True`, and valid non-null canonical start/end tokens.
    - Occurrences MUST have `review_status='approved'`, `approval_source in {'verified_upstream',
      'local_editorial'}`, `range_valid=True`, `is_exact_duplicate=False`, and valid non-null
      canonical start/end tokens.
    - Only phrase groups with `>= 2` distinct approved occurrences are included.
    - Counters (`surahs_count`, `ayahs_count`, `occurrences_count`) are recomputed strictly
      from the included approved occurrences (never copied from upstream declared counters).
    """
    phrases = list(
        MutashabihatPhrase.objects.filter(
            corpus=corpus,
            source_version=source_version,
            review_status="approved",
            approval_source__in=list(MutashabihatPhrase.APPROVED_PROVENANCE_SOURCES),
            source_range_valid=True,
            source_start_token__isnull=False,
            source_end_token__isnull=False,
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
        .order_by("external_phrase_id")
    )
    phrase_ids = [p.id for p in phrases]
    occs_by_phrase: dict[int, list[MutashabihatOccurrence]] = {pid: [] for pid in phrase_ids}
    if phrase_ids:
        for occ in (
            MutashabihatOccurrence.objects.filter(
                corpus=corpus,
                source_version=source_version,
                phrase_id__in=phrase_ids,
                review_status="approved",
                approval_source__in=list(MutashabihatOccurrence.APPROVED_PROVENANCE_SOURCES),
                range_valid=True,
                is_exact_duplicate=False,
                start_token__isnull=False,
                end_token__isnull=False,
            )
            .select_related(
                "corpus",
                "source_version",
                "phrase",
                "ayah",
                "ayah__surah",
                "start_token",
                "end_token",
                "applied_correction",
            )
            .order_by("ayah__number_in_corpus", "word_from", "word_to", "raw_sequence_index")
        ):
            occs_by_phrase[occ.phrase_id].append(occ)

    relationships: list[dict] = []
    distinct_ayah_keys: set[str] = set()
    total_occurrences = 0
    applied_correction_ids: set[int] = set()

    for p in phrases:
        approved_occs = occs_by_phrase.get(p.id, [])
        if len(approved_occs) < 2:
            continue
        if p.applied_correction_id:
            applied_correction_ids.add(p.applied_correction_id)

        surah_nums = sorted({o.ayah.surah.surah_number for o in approved_occs})
        ayah_keys = sorted({o.ayah.verse_key for o in approved_occs})
        distinct_ayah_keys.update(ayah_keys)
        total_occurrences += len(approved_occs)

        occ_payloads = []
        for o in approved_occs:
            if o.applied_correction_id:
                applied_correction_ids.add(o.applied_correction_id)
            occ_payloads.append({
                "occurrence_public_id": o.stable_occurrence_id,
                "stable_occurrence_id": o.stable_occurrence_id,
                "effective_range_id": o.effective_range_id,
                "editorial_revision_number": o.editorial_revision_number,
                "editorial_revision_id": o.editorial_revision_id,
                "published_occurrence_id": (
                    o.published_occurrence_id(release_id) if release_id else o.editorial_revision_id
                ),
                "ayah_key": o.ayah.verse_key,
                "legacy_verse_pk": o.ayah.legacy_verse_pk,
                "surah_number": o.ayah.surah.surah_number,
                "number_in_surah": o.ayah.number_in_surah,
                "number_in_corpus": o.ayah.number_in_corpus,
                "original_word_from": o.original_word_from,
                "original_word_to": o.original_word_to,
                "word_from": o.word_from,
                "word_to": o.word_to,
                "start_location": o.start_token.location,
                "end_location": o.end_token.location,
                "start_global_token_index": o.start_token.global_token_index,
                "end_global_token_index": o.end_token.global_token_index,
                "is_source_ayah": o.is_source_ayah,
                "is_editorial_addition": o.is_editorial_addition,
                "match_kind": o.match_kind,
                "approval_source": o.approval_source,
                "reviewed_by": o.reviewed_by,
                "applied_correction_id": o.applied_correction_id,
            })

        relationships.append({
            "phrase_public_id": p.public_id,
            "phrase_editorial_revision_number": p.editorial_revision_number,
            "phrase_editorial_revision_id": p.editorial_revision_id,
            "external_phrase_id": p.external_phrase_id,
            "source_ayah_key": p.source_ayah.verse_key,
            "source_legacy_verse_pk": p.source_ayah.legacy_verse_pk,
            "original_source_word_from": p.original_source_word_from,
            "original_source_word_to": p.original_source_word_to,
            "source_word_from": p.source_word_from,
            "source_word_to": p.source_word_to,
            "source_start_location": p.source_start_token.location,
            "source_end_location": p.source_end_token.location,
            "source_start_global_token_index": p.source_start_token.global_token_index,
            "source_end_global_token_index": p.source_end_token.global_token_index,
            "source_in_exported_occurrences": p.source_in_exported_occurrences,
            "surahs_count": len(surah_nums),
            "ayahs_count": len(ayah_keys),
            "occurrences_count": len(occ_payloads),
            "approval_source": p.approval_source,
            "reviewed_by": p.reviewed_by,
            "applied_correction_id": p.applied_correction_id,
            "occurrences": occ_payloads,
        })

    return {
        "visibility": "public_eligible",
        "contains_private_preview_data": False,
        "approved_phrase_count": len(relationships),
        "approved_occurrence_count": total_occurrences,
        "distinct_ayah_count": len(distinct_ayah_keys),
        "relationship_sha256": canonical_json_sha256(relationships),
        "relationships": relationships,
        "applied_correction_ids": sorted(applied_correction_ids),
    }


@transaction.atomic
def pin_mutashabihat_snapshot(
    release: ContentRelease,
    source_version: SourceVersion,
    *,
    dataset_code: str | None = None,
    allow_empty: bool = True,
    auto_pin_applied_corrections: bool = True,
) -> ContentReleaseMutashabihat:
    """Freeze the exact public-eligible Mutashabihat relationships into a draft ContentRelease."""
    if release.is_locked:
        raise ImmutableRecordError(f"Release '{release.release_id}' is locked ({release.status}).")
    if source_version.resource.resource_kind != "mutashabihat":
        raise ReleaseLifecycleError(
            f"SourceVersion '{source_version}' is not a mutashabihat resource "
            f"(kind='{source_version.resource.resource_kind}')."
        )

    snapshot = build_public_mutashabihat_snapshot(
        release.corpus,
        source_version,
        release_id=release.release_id,
    )
    if not allow_empty and snapshot["approved_phrase_count"] == 0:
        raise ReleaseLifecycleError(
            f"Cannot pin empty Mutashabihat snapshot from '{source_version}' when allow_empty=False."
        )

    import_batch = (
        MutashabihatPhrase.objects.filter(corpus=release.corpus, source_version=source_version)
        .values_list("import_batch_id", flat=True)
        .first()
    )

    pin = ContentReleaseMutashabihat.objects.create(
        release=release,
        source_version=source_version,
        import_batch_id=import_batch,
        dataset_code=dataset_code or source_version.resource.code,
        pinned_source_archive_sha256=source_version.archive_sha256,
        pinned_approved_phrase_count=snapshot["approved_phrase_count"],
        pinned_approved_occurrence_count=snapshot["approved_occurrence_count"],
        pinned_distinct_ayah_count=snapshot["distinct_ayah_count"],
        pinned_relationship_sha256=snapshot["relationship_sha256"],
        pinned_relationships_json=snapshot["relationships"],
    )

    if auto_pin_applied_corrections and snapshot["applied_correction_ids"]:
        existing_cids = set(
            release.correction_pins.values_list("correction_id", flat=True)
        )
        for corr in EditorialCorrection.objects.filter(
            pk__in=snapshot["applied_correction_ids"],
            review_status="approved",
        ).order_by("id"):
            if corr.id not in existing_cids:
                ContentReleaseCorrection.objects.create(release=release, correction=corr)

    return pin


@transaction.atomic
def validate_release(
    release: ContentRelease,
    *,
    require_public_rights: bool = False,
    validate_corpus: bool = True,
    strict_corpus_counts: bool = True,
) -> dict:
    locked_release = ContentRelease.objects.select_for_update().get(pk=release.pk)
    if locked_release.status not in {"draft", "validated"}:
        raise ReleaseLifecycleError(
            f"Only draft/validated releases can be validated (release '{locked_release.release_id}' is '{locked_release.status}')."
        )
    release.status = locked_release.status
    report = validate_release_integrity(
        release,
        require_public_rights=require_public_rights,
        validate_corpus=validate_corpus,
        strict_corpus_counts=strict_corpus_counts,
    )
    release.validation_report_json = report
    if report["status"] != "PASS":
        release.save(update_fields=["validation_report_json"])
        raise ReleaseLifecycleError(
            f"Release '{release.release_id}' failed validation: "
            + "; ".join(e["code"] for e in report["errors"])
        )
    release.status = "validated"
    release.save()
    return report


@transaction.atomic
def approve_release(release: ContentRelease) -> ContentRelease:
    locked_release = ContentRelease.objects.select_for_update().get(pk=release.pk)
    if locked_release.status != "validated":
        raise ReleaseLifecycleError(
            f"Release '{locked_release.release_id}' must be 'validated' before approval (current: '{locked_release.status}')."
        )
    release.status = "approved"
    release.save()
    return release


@transaction.atomic
def publish_release(
    release: ContentRelease,
    *,
    channel: ReleaseChannel | None = None,
    actor: str = "",
    reason: str = "",
    require_public_rights: bool = False,
    validate_corpus: bool = True,
    strict_corpus_counts: bool = True,
) -> ContentRelease:
    """Freeze inputs, compute deterministic manifest SHA-256, and transition approved -> published.

    Acquires PostgreSQL row locks in the canonical deadlock-free hierarchy matching the DB triggers:
      1. QuranCorpus (FOR NO KEY UPDATE) — serializes all corpus-scoped tables & release pins
      2. SourceVersion / EditorialCorrection / AssetPack (FOR NO KEY UPDATE, ordered by id)
      3. ContentRelease (FOR UPDATE, ordered by id)
      4. ReleaseChannel (FOR UPDATE)
    """
    # Step 1: Lock parent QuranCorpus first so no concurrent mutation to canonical tokens,
    # script variants, layouts, search profiles, render profiles, or release pins can interleave.
    QuranCorpus.objects.select_for_update(no_key=True).get(pk=release.corpus_id)

    # Step 2: Lock corpus-independent pinned parents in deterministic id order.
    sv_ids = sorted(
        set(release.source_pins.values_list("source_version_id", flat=True))
        | set(release.mutashabihat_pins.values_list("source_version_id", flat=True))
    )
    if sv_ids:
        list(SourceVersion.objects.select_for_update(no_key=True).filter(pk__in=sv_ids).order_by("id"))

    corr_ids = sorted(set(release.correction_pins.values_list("correction_id", flat=True)))
    if corr_ids:
        list(EditorialCorrection.objects.select_for_update(no_key=True).filter(pk__in=corr_ids).order_by("id"))

    rp_pack_rows = release.render_profile_pins.values_list(
        "render_profile__font_pack_id",
        "render_profile__surah_header_pack_id",
        "render_profile__juz_header_pack_id",
    )
    pack_ids = set(release.asset_pack_pins.values_list("asset_pack_id", flat=True))
    for font_id, surah_hdr_id, juz_hdr_id in rp_pack_rows:
        for pid in (font_id, surah_hdr_id, juz_hdr_id):
            if pid is not None:
                pack_ids.add(pid)
    if pack_ids:
        list(AssetPack.objects.select_for_update(no_key=True).filter(pk__in=sorted(pack_ids)).order_by("id"))

    # Step 3: Lock ContentRelease row(s) FOR UPDATE in deterministic id order.
    locked_channel = None
    rel_ids = {release.pk}
    if channel is not None:
        if channel.corpus_id != release.corpus_id:
            raise ReleaseLifecycleError(
                f"Channel '{channel.code}' corpus does not match release '{release.release_id}'."
            )
        prior_id = (
            ReleaseChannel.objects.filter(pk=channel.pk)
            .values_list("active_release_id", flat=True)
            .first()
        )
        if prior_id is not None:
            rel_ids.add(prior_id)

    locked_releases = {
        r.pk: r
        for r in ContentRelease.objects.select_for_update().filter(pk__in=sorted(rel_ids)).order_by("id")
    }
    locked_release = locked_releases[release.pk]
    if locked_release.status != "approved":
        raise ReleaseLifecycleError(
            f"Release '{locked_release.release_id}' must be 'approved' before publication (current: '{locked_release.status}')."
        )
    if channel is not None:
        # Step 4: Lock ReleaseChannel FOR UPDATE.
        locked_channel = ReleaseChannel.objects.select_for_update().get(pk=channel.pk)

    release.status = locked_release.status
    report = validate_release_integrity(
        release,
        require_public_rights=require_public_rights,
        validate_corpus=validate_corpus,
        strict_corpus_counts=strict_corpus_counts,
    )
    if report["status"] != "PASS":
        raise ReleaseLifecycleError(
            f"Release '{release.release_id}' failed pre-publish gate: "
            + "; ".join(e["code"] for e in report["errors"])
        )

    manifest = release.compute_input_manifest()
    manifest_sha = canonical_json_sha256(manifest)
    release.input_manifest_json = manifest
    release.manifest_sha256 = manifest_sha
    release.validation_report_json = report
    release.published_at = timezone.now()
    release.status = "published"
    release.save()

    if locked_channel is not None and channel is not None:
        prior = locked_releases.get(locked_channel.active_release_id) if locked_channel.active_release_id else None
        if prior is not None and prior.pk != release.pk and prior.status == "published":
            prior.status = "superseded"
            prior.save()
        locked_channel.previous_release = prior
        locked_channel.active_release = release
        locked_channel.updated_by = actor
        locked_channel.change_reason = reason or f"Published {release.release_id}"
        locked_channel.save()
        channel.previous_release = locked_channel.previous_release
        channel.active_release = locked_channel.active_release
        channel.updated_by = locked_channel.updated_by
        channel.change_reason = locked_channel.change_reason

    return release


@transaction.atomic
def rollback_channel(
    channel: ReleaseChannel,
    target_release: ContentRelease,
    *,
    actor: str = "",
    reason: str = "",
) -> ReleaseChannel:
    """Repoint a ReleaseChannel to a prior immutable release without re-importing upstream data."""
    if channel.corpus_id != target_release.corpus_id:
        raise ReleaseLifecycleError("Target rollback release belongs to a different QuranCorpus.")
    QuranCorpus.objects.select_for_update(no_key=True).get(pk=channel.corpus_id)
    current_id = (
        ReleaseChannel.objects.filter(pk=channel.pk)
        .values_list("active_release_id", flat=True)
        .first()
    )
    rel_ids = {target_release.pk}
    if current_id is not None:
        rel_ids.add(current_id)
    locked_releases = {
        r.pk: r
        for r in ContentRelease.objects.select_for_update().filter(pk__in=sorted(rel_ids)).order_by("id")
    }
    locked_target = locked_releases[target_release.pk]
    locked_channel = ReleaseChannel.objects.select_for_update().get(pk=channel.pk)

    if locked_target.status not in {"published", "superseded"}:
        raise ReleaseLifecycleError(
            f"Cannot roll back to release '{locked_target.release_id}' in status '{locked_target.status}'."
        )
    verify_release_reproducibility(locked_target)

    current = locked_releases.get(locked_channel.active_release_id) if locked_channel.active_release_id else None
    if current is not None and current.pk != locked_target.pk and current.status == "published":
        current.status = "rolled_back"
        current.save()

    locked_channel.previous_release = current
    locked_channel.active_release = locked_target
    locked_channel.updated_by = actor
    locked_channel.change_reason = reason or f"Rolled back to {locked_target.release_id}"
    locked_channel.save()
    channel.previous_release = locked_channel.previous_release
    channel.active_release = locked_channel.active_release
    channel.updated_by = locked_channel.updated_by
    channel.change_reason = locked_channel.change_reason
    return channel


@transaction.atomic
def create_restorative_release(
    source_release: ContentRelease,
    new_release_id: str,
    *,
    predecessor: ContentRelease | None = None,
) -> ContentRelease:
    """Clone an earlier release's exact frozen pins into a new release without re-importing data."""
    if not source_release.is_locked:
        raise ReleaseLifecycleError("Can only restore from a locked (published/superseded/rolled_back) release.")
    verify_release_reproducibility(source_release)

    restored = ContentRelease.objects.create(
        release_id=new_release_id,
        schema_version=source_release.schema_version,
        corpus=source_release.corpus,
        status="draft",
        predecessor=predecessor or source_release,
        restored_from=source_release,
    )

    for pin in source_release.source_pins.select_related("source_resource", "source_version"):
        ContentReleaseSourceVersion.objects.create(
            release=restored,
            source_version=pin.source_version,
            source_resource=pin.source_resource,
            pinned_archive_sha256=pin.pinned_archive_sha256,
            pinned_extracted_sha256=pin.pinned_extracted_sha256,
            pinned_rights_status=pin.pinned_rights_status,
            pinned_rights_cleared=pin.pinned_rights_cleared,
        )

    for cpin in source_release.correction_pins.select_related("correction"):
        ContentReleaseCorrection.objects.create(
            release=restored,
            correction=cpin.correction,
            pinned_review_status=cpin.pinned_review_status,
            pinned_reviewer_id=cpin.pinned_reviewer_id,
            pinned_payload_sha256=cpin.pinned_payload_sha256,
            pinned_snapshot_json=cpin.pinned_snapshot_json,
        )

    for ppin in source_release.asset_pack_pins.select_related("asset_pack"):
        ContentReleaseAssetPack.objects.create(
            release=restored,
            asset_pack=ppin.asset_pack,
            pack_code=ppin.pack_code,
            pinned_pack_version=ppin.pinned_pack_version,
            pinned_manifest_sha256=ppin.pinned_manifest_sha256,
            pinned_distribution_approved=ppin.pinned_distribution_approved,
        )

    for spin in source_release.script_variant_pins.select_related("script_variant"):
        ContentReleaseScriptVariant.objects.create(
            release=restored,
            script_variant=spin.script_variant,
            script_code=spin.script_code,
            pinned_script_version=spin.pinned_script_version,
            pinned_content_sha256=spin.pinned_content_sha256,
            pinned_source_archive_sha256=spin.pinned_source_archive_sha256,
            pinned_distribution_eligible=spin.pinned_distribution_eligible,
            pinned_compatible_fonts_json=spin.pinned_compatible_fonts_json,
        )

    for sppin in source_release.search_profile_pins.select_related("search_profile_version"):
        ContentReleaseSearchProfile.objects.create(
            release=restored,
            search_profile_version=sppin.search_profile_version,
            profile_code=sppin.profile_code,
            pinned_version=sppin.pinned_version,
            pinned_algorithm_version=sppin.pinned_algorithm_version,
            pinned_profile_sha256=sppin.pinned_profile_sha256,
            pinned_script_content_sha256=sppin.pinned_script_content_sha256,
        )

    for mpin in source_release.mutashabihat_pins.select_related("source_version", "import_batch"):
        ContentReleaseMutashabihat.objects.create(
            release=restored,
            source_version=mpin.source_version,
            import_batch=mpin.import_batch,
            dataset_code=mpin.dataset_code,
            pinned_source_archive_sha256=mpin.pinned_source_archive_sha256,
            pinned_approved_phrase_count=mpin.pinned_approved_phrase_count,
            pinned_approved_occurrence_count=mpin.pinned_approved_occurrence_count,
            pinned_distinct_ayah_count=mpin.pinned_distinct_ayah_count,
            pinned_relationship_sha256=mpin.pinned_relationship_sha256,
            pinned_relationships_json=mpin.pinned_relationships_json,
        )

    for lpin in source_release.mushaf_layout_pins.select_related("layout_version"):
        ContentReleaseMushafLayout.objects.create(
            release=restored,
            layout_version=lpin.layout_version,
            edition_code=lpin.edition_code,
            pinned_layout_version=lpin.pinned_layout_version,
            pinned_layout_source_sha256=lpin.pinned_layout_source_sha256,
            pinned_content_sha256=lpin.pinned_content_sha256,
            pinned_page_count=lpin.pinned_page_count,
            pinned_line_count=lpin.pinned_line_count,
            pinned_covered_token_count=lpin.pinned_covered_token_count,
            pinned_distribution_eligible=lpin.pinned_distribution_eligible,
            pinned_attribution_json=lpin.pinned_attribution_json,
        )

    for rpin in source_release.render_profile_pins.select_related("render_profile"):
        ContentReleaseRenderProfile.objects.create(
            release=restored,
            render_profile=rpin.render_profile,
            profile_code=rpin.profile_code,
            pinned_profile_version=rpin.pinned_profile_version,
            pinned_reading_mode=rpin.pinned_reading_mode,
            pinned_rendering_engine=rpin.pinned_rendering_engine,
            pinned_algorithm_version=rpin.pinned_algorithm_version,
            pinned_profile_sha256=rpin.pinned_profile_sha256,
            pinned_distribution_eligible=rpin.pinned_distribution_eligible,
            pinned_inputs_snapshot_json=rpin.pinned_inputs_snapshot_json,
        )

    return restored


def resolve_release_inputs(release: ContentRelease) -> dict:
    """Resolve the exact effective inputs for a ContentRelease strictly from frozen pin rows.

    Never filters on mutable live fields such as EditorialCorrection.review_status,
    SourceVersion.rights_cleared, AssetPack.distribution_approved, ScriptVariant.distribution_eligible,
    or live ScriptFontCompatibility updates. For locked releases, also verifies that recomputed
    pinned inputs match the frozen manifest SHA-256.
    """
    if release.is_locked:
        verify_release_reproducibility(release)

    manifest = release.compute_input_manifest()
    effective_corrections = [
        {
            "correction_id": entry["correction_id"],
            "pinned_payload_sha256": entry["pinned_payload_sha256"],
            "source_resource_code": entry["snapshot"]["source_resource_code"],
            "source_version_id": entry["snapshot"]["source_version_id"],
            "source_version_label": entry["snapshot"]["source_version_label"],
            "target_entity": entry["snapshot"]["target_entity"],
            "target_key": entry["snapshot"]["target_key"],
            "revision_number": entry["snapshot"]["revision_number"],
            "action": entry["snapshot"]["action"],
            "original_value_json": entry["snapshot"]["original_value_json"],
            "replacement_value_json": entry["snapshot"]["replacement_value_json"],
            "review_status": entry["pinned_review_status"],
            "reviewer_id": entry["pinned_reviewer_id"],
            "reason": entry["snapshot"]["reason"],
            "supporting_evidence": entry["snapshot"]["supporting_evidence"],
        }
        for entry in manifest["corrections"]
    ]
    return {
        "release_id": release.release_id,
        "status": release.status,
        "schema_version": manifest["schema_version"],
        "corpus_code": manifest["corpus_code"],
        "manifest_sha256": canonical_json_sha256(manifest),
        "sources": manifest["sources"],
        "effective_corrections": effective_corrections,
        "asset_packs": manifest["asset_packs"],
        "script_variants": manifest["script_variants"],
        "search_profiles": manifest["search_profiles"],
        "mutashabihat_datasets": manifest["mutashabihat_datasets"],
        "mushaf_layouts": manifest["mushaf_layouts"],
        "render_profiles": manifest["render_profiles"],
    }


def verify_release_reproducibility(release: ContentRelease) -> dict:
    """Recompute a locked release's manifest from frozen pins and assert SHA-256 identity."""
    if not release.is_locked:
        raise ReleaseLifecycleError(f"Release '{release.release_id}' has not been published yet.")
    recomputed = release.compute_input_manifest()
    recomputed_sha = canonical_json_sha256(recomputed)
    if recomputed_sha != release.manifest_sha256 or recomputed != release.input_manifest_json:
        raise ImmutableRecordError(
            f"Release '{release.release_id}' reproducibility check FAILED: "
            f"stored={release.manifest_sha256}, recomputed={recomputed_sha}."
        )
    return {
        "status": "PASS",
        "release_id": release.release_id,
        "manifest_sha256": recomputed_sha,
    }
