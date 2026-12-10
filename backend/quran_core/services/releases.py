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
    ContentReleaseScriptVariant,
    ContentReleaseSearchProfile,
    ContentReleaseSourceVersion,
    EditorialCorrection,
    ReleaseChannel,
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


@transaction.atomic
def validate_release(
    release: ContentRelease,
    *,
    require_public_rights: bool = False,
    validate_corpus: bool = True,
    strict_corpus_counts: bool = True,
) -> dict:
    if release.status not in {"draft", "validated"}:
        raise ReleaseLifecycleError(
            f"Only draft/validated releases can be validated (release '{release.release_id}' is '{release.status}')."
        )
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
    if release.status != "validated":
        raise ReleaseLifecycleError(
            f"Release '{release.release_id}' must be 'validated' before approval (current: '{release.status}')."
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
    """Freeze inputs, compute deterministic manifest SHA-256, and transition approved -> published."""
    if release.status != "approved":
        raise ReleaseLifecycleError(
            f"Release '{release.release_id}' must be 'approved' before publication (current: '{release.status}')."
        )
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

    if channel is not None:
        if channel.corpus_id != release.corpus_id:
            raise ReleaseLifecycleError(
                f"Channel '{channel.code}' corpus does not match release '{release.release_id}'."
            )
        prior = channel.active_release
        if prior is not None and prior.pk != release.pk and prior.status == "published":
            prior.status = "superseded"
            prior.save()
        channel.previous_release = prior
        channel.active_release = release
        channel.updated_by = actor
        channel.change_reason = reason or f"Published {release.release_id}"
        channel.save()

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
    if target_release.status not in {"published", "superseded"}:
        raise ReleaseLifecycleError(
            f"Cannot roll back to release '{target_release.release_id}' in status '{target_release.status}'."
        )
    verify_release_reproducibility(target_release)

    current = channel.active_release
    if current is not None and current.pk != target_release.pk and current.status == "published":
        current.status = "rolled_back"
        current.save()

    channel.previous_release = current
    channel.active_release = target_release
    channel.updated_by = actor
    channel.change_reason = reason or f"Rolled back to {target_release.release_id}"
    channel.save()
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
