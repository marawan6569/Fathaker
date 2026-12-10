"""Foundational, Phase 2 script/search, and Phase 3 Mutashabihat models for Fathaker V2 Quran Core."""

from __future__ import annotations

import hashlib
import json

from django.core.exceptions import ValidationError
from django.db import models
from django.db.models import CheckConstraint, Index, Q, UniqueConstraint

from .exceptions import ImmutableRecordError, ReleaseLifecycleError


def canonical_json_bytes(payload) -> bytes:
    """Deterministic UTF-8 JSON encoding used for SHA-256 digests."""
    return json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")


def canonical_json_sha256(payload) -> str:
    return hashlib.sha256(canonical_json_bytes(payload)).hexdigest()


# =====================================================================
# A. SOURCE PROVENANCE, VERSIONING & EDITORIAL CORRECTION LEDGER
# =====================================================================


class SourceResource(models.Model):
    """Logical upstream resource registry (e.g. 'qul-quran-metadata-ayah')."""

    RESOURCE_KINDS = [
        ("quran_metadata", "Quran Text & Metadata Dataset"),
        ("quran_script", "Quran Script Dataset"),
        ("mushaf_layout", "Mushaf Layout Data"),
        ("mutashabihat", "Mutashabihat Annotations"),
        ("font_binary", "Font Binary"),
        ("rendering_software", "Rendering Software"),
        ("header_asset", "Header Asset"),
    ]

    id = models.BigAutoField(primary_key=True)
    code = models.SlugField(max_length=80, unique=True)
    provider = models.CharField(max_length=60, default="QUL")
    display_name = models.CharField(max_length=140)
    official_url = models.URLField(blank=True, default="")
    resource_kind = models.CharField(max_length=24, choices=RESOURCE_KINDS, db_index=True)
    default_authors = models.CharField(max_length=255, blank=True, default="")
    description = models.TextField(blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["provider", "resource_kind", "code"]
        verbose_name = "Source Resource"
        verbose_name_plural = "Source Resources"

    def __str__(self) -> str:
        return f"{self.provider} / {self.code}"


class _ImmutableFieldsQuerySet(models.QuerySet):
    """Base queryset blocking bulk updates to immutable fields and optionally bulk deletes."""

    immutable_update_fields: frozenset[str] = frozenset()
    allow_delete: bool = False
    model_label: str = "Record"

    def _check_fields(self, field_names) -> None:
        blocked = self.immutable_update_fields.intersection(field_names)
        if blocked:
            cols = ", ".join(sorted(blocked))
            raise ImmutableRecordError(
                f"{self.model_label} immutable field(s) ({cols}) cannot be modified via bulk update."
            )

    def update(self, **kwargs):
        self._check_fields(kwargs.keys())
        return super().update(**kwargs)

    def bulk_update(self, objs, fields, batch_size=None):
        self._check_fields(fields)
        return super().bulk_update(objs, fields, batch_size=batch_size)

    def delete(self):
        if not self.allow_delete:
            raise ImmutableRecordError(f"{self.model_label} records are immutable and cannot be deleted.")
        return super().delete()


class SourceVersionQuerySet(_ImmutableFieldsQuerySet):
    immutable_update_fields = frozenset({
        "resource",
        "resource_id",
        "version_label",
        "archive_filename",
        "archive_sha256",
        "extracted_filename",
        "extracted_sha256",
    })
    allow_delete = False
    model_label = "SourceVersion"


class SourceImportBatchQuerySet(_ImmutableFieldsQuerySet):
    immutable_update_fields = frozenset({"slug", "source_version", "source_version_id"})
    allow_delete = False
    model_label = "SourceImportBatch"


class EditorialCorrectionQuerySet(_ImmutableFieldsQuerySet):
    immutable_update_fields = frozenset({
        "source_resource",
        "source_resource_id",
        "source_version",
        "source_version_id",
        "target_entity",
        "target_key",
        "revision_number",
        "original_value_json",
        "action",
        "replacement_value_json",
    })
    allow_delete = False
    model_label = "EditorialCorrection"


class SourceVersion(models.Model):
    """Immutable snapshot of a SourceResource. Multiple versions coexist indefinitely."""

    RIGHTS_STATES = [
        ("cleared_with_attribution", "Cleared With Attribution"),
        ("conditional_no_modify", "Conditional (No Modification / Non-Sale)"),
        ("unresolved_gate", "Unresolved — Blocks Public Release"),
        ("blocked_do_not_ship", "Blocked — Do Not Ship"),
    ]
    CLEARABLE_RIGHTS_STATES = frozenset({"cleared_with_attribution", "conditional_no_modify"})
    IMMUTABLE_FIELDS = (
        "resource_id",
        "version_label",
        "archive_filename",
        "archive_sha256",
        "extracted_filename",
        "extracted_sha256",
    )

    id = models.BigAutoField(primary_key=True)
    resource = models.ForeignKey(SourceResource, on_delete=models.PROTECT, related_name="versions")
    version_label = models.CharField(max_length=64)
    upstream_updated_on = models.DateField(null=True, blank=True)
    archive_filename = models.CharField(max_length=200)
    archive_sha256 = models.CharField(max_length=64)
    extracted_filename = models.CharField(max_length=200, blank=True, default="")
    extracted_sha256 = models.CharField(max_length=64, blank=True, default="")
    original_authors = models.CharField(max_length=255, blank=True, default="")
    required_attribution = models.TextField(blank=True, default="")
    copyright_notice = models.TextField(blank=True, default="")
    license_name = models.CharField(max_length=120, blank=True, default="")
    license_url = models.URLField(blank=True, default="")
    upstream_licence_field = models.CharField(
        max_length=80,
        blank=True,
        default="",
        help_text="Verbatim upstream license field (e.g. 'null' on QUL — never treated as a grant).",
    )
    license_evidence = models.TextField(blank=True, default="")
    rights_status = models.CharField(
        max_length=32,
        choices=RIGHTS_STATES,
        default="unresolved_gate",
        db_index=True,
    )
    rights_cleared = models.BooleanField(default=False, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)

    objects = SourceVersionQuerySet.as_manager()

    class Meta:
        ordering = ["resource__code", "-created_at", "id"]
        verbose_name = "Source Version"
        verbose_name_plural = "Source Versions"
        constraints = [
            UniqueConstraint(fields=["resource", "version_label"], name="uq_source_version_resource_label"),
            UniqueConstraint(fields=["resource", "archive_sha256"], name="uq_source_version_resource_sha"),
            CheckConstraint(condition=~Q(version_label=""), name="ck_source_version_label_nonempty"),
            CheckConstraint(condition=~Q(archive_sha256=""), name="ck_source_version_sha_nonempty"),
            CheckConstraint(
                condition=(
                    Q(rights_cleared=False)
                    | (
                        Q(rights_status__in=["cleared_with_attribution", "conditional_no_modify"])
                        & ~Q(license_evidence="")
                    )
                ),
                name="ck_source_version_rights_clearance_evidence",
            ),
        ]

    def __str__(self) -> str:
        return f"{self.resource.code}@{self.version_label}"

    def clean(self) -> None:
        super().clean()
        if self.rights_cleared:
            if self.rights_status not in self.CLEARABLE_RIGHTS_STATES:
                raise ValidationError(
                    {"rights_cleared": "rights_cleared=True requires a clearable rights_status."}
                )
            if not (self.license_evidence or "").strip():
                raise ValidationError(
                    {"license_evidence": "rights_cleared=True requires supporting license_evidence."}
                )

    def save(self, *args, **kwargs):
        if not self._state.adding and self.pk is not None:
            existing = type(self).objects.filter(pk=self.pk).first()
            if existing is not None:
                for field_name in self.IMMUTABLE_FIELDS:
                    if getattr(existing, field_name) != getattr(self, field_name):
                        raise ImmutableRecordError(
                            f"SourceVersion.{field_name} is immutable once recorded "
                            f"(attempted change on SourceVersion pk={self.pk})."
                        )
        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise ImmutableRecordError(
            f"SourceVersion pk={self.pk} is an immutable provenance snapshot and cannot be deleted."
        )


class SourceImportBatch(models.Model):
    """Auditable import execution tying a SourceVersion to its validation report."""

    STATES = [
        ("staged", "Staged"),
        ("validated", "Validated"),
        ("blocked", "Blocked"),
        ("retired", "Retired"),
    ]

    id = models.BigAutoField(primary_key=True)
    slug = models.SlugField(max_length=100, unique=True)
    run_id = models.CharField(max_length=64, blank=True, default="", db_index=True)
    source_version = models.ForeignKey(SourceVersion, on_delete=models.PROTECT, related_name="import_batches")
    importer_name = models.CharField(max_length=80, default="import_quran_foundation")
    status = models.CharField(max_length=16, choices=STATES, default="staged", db_index=True)
    summary_counts = models.JSONField(default=dict, blank=True)
    validation_errors = models.JSONField(default=list, blank=True)
    report_json = models.JSONField(default=dict, blank=True)
    imported_by = models.CharField(max_length=80, blank=True, default="")
    imported_at = models.DateTimeField(auto_now_add=True)

    objects = SourceImportBatchQuerySet.as_manager()

    class Meta:
        ordering = ["-imported_at", "-id"]
        verbose_name = "Source Import Batch"
        verbose_name_plural = "Source Import Batches"

    def __str__(self) -> str:
        return f"{self.slug} [{self.status}]"

    def save(self, *args, **kwargs):
        if not self._state.adding and self.pk is not None:
            existing = type(self).objects.filter(pk=self.pk).only("source_version_id", "slug").first()
            if existing is not None:
                if existing.source_version_id != self.source_version_id or existing.slug != self.slug:
                    raise ImmutableRecordError(
                        f"SourceImportBatch provenance (slug/source_version) is immutable (pk={self.pk})."
                    )
        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise ImmutableRecordError(
            f"SourceImportBatch pk={self.pk} is an immutable audit record and cannot be deleted."
        )


class ImmutableRawRecordQuerySet(models.QuerySet):
    """Blocks bulk ORM updates and deletes against immutable raw source evidence."""

    def update(self, **kwargs):
        raise ImmutableRecordError("RawSourceRecord rows are strictly immutable and cannot be updated.")

    def bulk_update(self, objs, fields, batch_size=None):
        raise ImmutableRecordError("RawSourceRecord rows are strictly immutable and cannot be bulk-updated.")

    def delete(self):
        raise ImmutableRecordError("RawSourceRecord rows are strictly immutable and cannot be deleted.")


class RawSourceRecord(models.Model):
    """Append-only raw upstream source evidence (never silently mutated or deleted)."""

    id = models.BigAutoField(primary_key=True)
    import_batch = models.ForeignKey(SourceImportBatch, on_delete=models.PROTECT, related_name="raw_records")
    record_kind = models.CharField(max_length=40)
    external_key = models.CharField(max_length=80, db_index=True)
    payload_json = models.JSONField()
    raw_payload_sha256 = models.CharField(max_length=64, blank=True, default="")
    anomaly_flags = models.JSONField(default=list, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    objects = ImmutableRawRecordQuerySet.as_manager()

    class Meta:
        ordering = ["import_batch_id", "id"]
        verbose_name = "Raw Source Record"
        verbose_name_plural = "Raw Source Records"
        indexes = [
            Index(fields=["import_batch", "record_kind", "external_key"], name="idx_raw_batch_kind_key"),
        ]

    def __str__(self) -> str:
        return f"{self.record_kind}:{self.external_key} (batch={self.import_batch_id})"

    def save(self, *args, **kwargs):
        if not self._state.adding and self.pk is not None:
            raise ImmutableRecordError(
                f"RawSourceRecord pk={self.pk} is strictly immutable and cannot be modified."
            )
        if not self.raw_payload_sha256:
            self.raw_payload_sha256 = canonical_json_sha256(self.payload_json)
        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise ImmutableRecordError(
            f"RawSourceRecord pk={self.pk} is strictly immutable and cannot be deleted."
        )


class EditorialCorrection(models.Model):
    """Auditable editorial correction ledger (never modifies RawSourceRecord)."""

    ACTIONS = [
        ("confirm_source_relationship", "Confirm Source-Backed Relationship"),
        ("verify_upstream_approval", "Record Verified Upstream Scholarly Approval"),
        ("confirm_source_range", "Confirm Authoritative Source Range"),
        ("replace_range", "Replace Word Range"),
        ("include_source_occ", "Include Omitted Source Occurrence"),
        ("deduplicate_publish", "Publish Single Deduplicated Occurrence"),
        ("exclude_from_publish", "Exclude From Publication"),
        ("approve_variation", "Approve Scholarly Lexical Variation"),
        ("defer_review", "Defer Case for Further Review"),
        ("reject_relationship", "Reject Unsupported Relationship"),
        ("supersede_decision", "Supersede Previous Editorial Decision"),
        ("override_metadata", "Override Verified Metadata"),
    ]
    REVIEW_STATES = [
        ("proposed", "Proposed"),
        ("needs_review", "Needs Scholarly Review"),
        ("approved", "Approved"),
        ("rejected", "Rejected"),
        ("superseded", "Superseded"),
        ("resolved_upstream", "Resolved Upstream"),
        ("conflict_needs_review", "Upstream Conflict"),
        ("reverted", "Reverted"),
    ]
    IMMUTABLE_EVIDENCE_FIELDS = (
        "source_resource_id",
        "source_version_id",
        "target_entity",
        "target_key",
        "revision_number",
        "original_value_json",
        "action",
        "replacement_value_json",
    )

    id = models.BigAutoField(primary_key=True)
    source_resource = models.ForeignKey(SourceResource, on_delete=models.PROTECT, related_name="corrections")
    source_version = models.ForeignKey(SourceVersion, on_delete=models.PROTECT, related_name="corrections")
    target_entity = models.CharField(max_length=48)
    target_key = models.CharField(max_length=96, db_index=True)
    revision_number = models.PositiveSmallIntegerField(default=1)
    original_value_json = models.JSONField()
    action = models.CharField(max_length=32, choices=ACTIONS)
    replacement_value_json = models.JSONField(null=True, blank=True)
    reason = models.TextField()
    supporting_evidence = models.TextField()
    reviewer_id = models.CharField(max_length=80, blank=True, default="")
    review_status = models.CharField(
        max_length=24,
        choices=REVIEW_STATES,
        default="needs_review",
        db_index=True,
    )
    reviewed_at = models.DateTimeField(null=True, blank=True)
    supersedes = models.ForeignKey(
        "self",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="superseded_by_revisions",
    )
    created_at = models.DateTimeField(auto_now_add=True)

    objects = EditorialCorrectionQuerySet.as_manager()

    class Meta:
        ordering = ["-created_at", "-id"]
        verbose_name = "Editorial Correction"
        verbose_name_plural = "Editorial Corrections"
        constraints = [
            UniqueConstraint(
                fields=["source_version", "target_entity", "target_key", "revision_number"],
                name="uq_correction_ver_target_rev",
            ),
            CheckConstraint(condition=Q(revision_number__gte=1), name="ck_correction_rev_gte_1"),
        ]

    def __str__(self) -> str:
        return f"{self.target_entity}:{self.target_key} r{self.revision_number} [{self.review_status}]"

    def clean(self) -> None:
        super().clean()
        if self.source_version_id and self.source_resource_id:
            if self.source_version.resource_id != self.source_resource_id:
                raise ValidationError(
                    {"source_version": "source_version must belong to the selected source_resource."}
                )

    def to_pinned_snapshot(self) -> dict:
        """Return a deterministic frozen payload for ContentRelease pinning."""
        return {
            "correction_id": self.pk,
            "source_resource_code": self.source_resource.code,
            "source_version_id": self.source_version_id,
            "source_version_label": self.source_version.version_label,
            "target_entity": self.target_entity,
            "target_key": self.target_key,
            "revision_number": self.revision_number,
            "original_value_json": self.original_value_json,
            "action": self.action,
            "replacement_value_json": self.replacement_value_json,
            "review_status": self.review_status,
            "reviewer_id": self.reviewer_id,
            "reason": self.reason,
            "supporting_evidence": self.supporting_evidence,
        }

    def save(self, *args, **kwargs):
        if self.source_version_id and self.source_resource_id:
            if self.source_version.resource_id != self.source_resource_id:
                raise ValidationError(
                    {"source_version": "source_version must belong to the selected source_resource."}
                )
        if not self._state.adding and self.pk is not None:
            existing = type(self).objects.filter(pk=self.pk).first()
            if existing is not None:
                for field_name in self.IMMUTABLE_EVIDENCE_FIELDS:
                    if getattr(existing, field_name) != getattr(self, field_name):
                        raise ImmutableRecordError(
                            f"EditorialCorrection.{field_name} is immutable; create a new revision "
                            f"superseding pk={self.pk} instead."
                        )
        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise ImmutableRecordError(
            f"EditorialCorrection pk={self.pk} is an append-only audit ledger entry and cannot be deleted."
        )


# =====================================================================
# B. CANONICAL CORPUS-SCOPED SEMANTIC QURAN IDENTITY
# =====================================================================


class QuranCorpus(models.Model):
    """Riwayah and verse-counting tradition (Phase 1 populates ONLY 'hafs-asim-kufi')."""

    id = models.BigAutoField(primary_key=True)
    code = models.SlugField(max_length=48, unique=True)
    name_arabic = models.CharField(max_length=120)
    name_english = models.CharField(max_length=120)
    riwayah = models.CharField(max_length=60, default="hafs-an-asim")
    counting_tradition = models.CharField(max_length=40, default="kufi")
    expected_surah_count = models.PositiveSmallIntegerField(default=114)
    expected_ayah_count = models.PositiveIntegerField(default=6236)
    expected_token_count = models.PositiveIntegerField(default=83668)
    expected_semantic_word_count = models.PositiveIntegerField(default=77432)
    is_default = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["id"]
        verbose_name = "Quran Corpus"
        verbose_name_plural = "Quran Corpora"
        constraints = [
            UniqueConstraint(
                fields=["is_default"],
                condition=Q(is_default=True),
                name="uq_corpus_single_default",
            ),
            CheckConstraint(condition=Q(expected_surah_count__gte=1), name="ck_corpus_surahs_gte_1"),
            CheckConstraint(condition=Q(expected_ayah_count__gte=1), name="ck_corpus_ayahs_gte_1"),
            CheckConstraint(condition=Q(expected_semantic_word_count__gte=1), name="ck_corpus_words_gte_1"),
            CheckConstraint(
                condition=Q(expected_token_count__gte=models.F("expected_semantic_word_count")),
                name="ck_corpus_tokens_gte_words",
            ),
        ]

    def __str__(self) -> str:
        return f"{self.code} ({self.name_english})"


class Surah(models.Model):
    """Corpus-scoped canonical Surah metadata (114 rows for Hafs)."""

    REVELATION_PLACES = [
        ("makkah", "Makkah"),
        ("madinah", "Madinah"),
    ]

    id = models.BigAutoField(primary_key=True)
    corpus = models.ForeignKey(QuranCorpus, on_delete=models.PROTECT, related_name="surahs")
    surah_number = models.PositiveSmallIntegerField()
    legacy_surah_id = models.PositiveSmallIntegerField(null=True, blank=True)
    name_arabic = models.CharField(max_length=60)
    name_arabic_tashkeel = models.CharField(max_length=80, blank=True, default="")
    name_without_tashkeel = models.CharField(max_length=60)
    name_simple = models.CharField(max_length=64)
    name_transliterated = models.CharField(max_length=64)
    revelation_place = models.CharField(max_length=16, choices=REVELATION_PLACES)
    revelation_order = models.PositiveSmallIntegerField()
    verses_count = models.PositiveSmallIntegerField()
    bismillah_pre = models.BooleanField()
    source_version = models.ForeignKey(SourceVersion, on_delete=models.PROTECT, related_name="surahs")

    class Meta:
        ordering = ["corpus_id", "surah_number"]
        verbose_name = "Surah"
        verbose_name_plural = "Surahs"
        constraints = [
            UniqueConstraint(fields=["corpus", "surah_number"], name="uq_surah_corpus_num"),
            UniqueConstraint(fields=["corpus", "revelation_order"], name="uq_surah_corpus_rev_order"),
            UniqueConstraint(
                fields=["legacy_surah_id"],
                condition=Q(legacy_surah_id__isnull=False),
                name="uq_surah_legacy_id",
            ),
            CheckConstraint(condition=Q(surah_number__gte=1), name="ck_surah_num_gte_1"),
            CheckConstraint(condition=Q(revelation_order__gte=1), name="ck_surah_rev_order_gte_1"),
            CheckConstraint(condition=Q(verses_count__gte=1), name="ck_surah_verses_count_gte_1"),
            CheckConstraint(
                condition=Q(revelation_place__in=["makkah", "madinah"]),
                name="ck_surah_revelation_place_valid",
            ),
        ]

    def __str__(self) -> str:
        return f"{self.surah_number}. {self.name_simple} ({self.name_arabic})"


class Ayah(models.Model):
    """Corpus-scoped canonical Ayah (6,236 rows for Hafs).

    No legacy 1405H page numbers live on this model; Mushaf page assignments
    belong exclusively to Phase 4 MushafEdition/MushafPage tables.
    """

    SAJDA_TYPES = [
        ("", "None"),
        ("optional", "Optional"),
        ("required", "Required"),
        ("recommended", "Recommended"),
        ("obligatory", "Obligatory"),
    ]

    id = models.BigAutoField(primary_key=True)
    corpus = models.ForeignKey(QuranCorpus, on_delete=models.PROTECT, related_name="ayahs")
    surah = models.ForeignKey(Surah, on_delete=models.PROTECT, related_name="ayahs")
    number_in_surah = models.PositiveSmallIntegerField()
    number_in_corpus = models.PositiveIntegerField()
    verse_key = models.CharField(max_length=10)
    legacy_verse_pk = models.CharField(max_length=10, null=True, blank=True)
    legacy_verse_id = models.PositiveIntegerField(null=True, blank=True)
    semantic_words_count = models.PositiveSmallIntegerField()
    juz_number = models.PositiveSmallIntegerField(db_index=True)
    hizb_number = models.PositiveSmallIntegerField(db_index=True)
    rub_number = models.PositiveSmallIntegerField(db_index=True)
    manzil_number = models.PositiveSmallIntegerField(db_index=True)
    ruku_number = models.PositiveSmallIntegerField(db_index=True)
    sajda_number = models.PositiveSmallIntegerField(null=True, blank=True)
    sajda_type = models.CharField(max_length=16, blank=True, default="", choices=SAJDA_TYPES)
    source_version = models.ForeignKey(SourceVersion, on_delete=models.PROTECT, related_name="ayahs")
    audio = models.ManyToManyField("verses.Audio", blank=True, related_name="canonical_ayahs")

    class Meta:
        ordering = ["corpus_id", "number_in_corpus"]
        verbose_name = "Ayah"
        verbose_name_plural = "Ayahs"
        constraints = [
            UniqueConstraint(fields=["corpus", "verse_key"], name="uq_ayah_corpus_key"),
            UniqueConstraint(fields=["corpus", "number_in_corpus"], name="uq_ayah_corpus_seq"),
            UniqueConstraint(fields=["surah", "number_in_surah"], name="uq_ayah_surah_num"),
            UniqueConstraint(
                fields=["legacy_verse_pk"],
                condition=Q(legacy_verse_pk__isnull=False),
                name="uq_ayah_legacy_verse_pk",
            ),
            UniqueConstraint(
                fields=["legacy_verse_id"],
                condition=Q(legacy_verse_id__isnull=False),
                name="uq_ayah_legacy_verse_id",
            ),
            UniqueConstraint(
                fields=["corpus", "sajda_number"],
                condition=Q(sajda_number__isnull=False),
                name="uq_ayah_corpus_sajda",
            ),
            CheckConstraint(condition=Q(number_in_surah__gte=1), name="ck_ayah_num_in_surah_gte_1"),
            CheckConstraint(condition=Q(number_in_corpus__gte=1), name="ck_ayah_num_in_corpus_gte_1"),
            CheckConstraint(condition=Q(semantic_words_count__gte=1), name="ck_ayah_semantic_words_gte_1"),
            CheckConstraint(
                condition=(
                    Q(juz_number__gte=1)
                    & Q(hizb_number__gte=1)
                    & Q(rub_number__gte=1)
                    & Q(manzil_number__gte=1)
                    & Q(ruku_number__gte=1)
                ),
                name="ck_ayah_divisions_gte_1",
            ),
            CheckConstraint(
                condition=(
                    (Q(sajda_number__isnull=True) & Q(sajda_type=""))
                    | (Q(sajda_number__isnull=False, sajda_number__gte=1) & ~Q(sajda_type=""))
                ),
                name="ck_ayah_sajda_pair",
            ),
        ]
        indexes = [
            Index(fields=["corpus", "surah", "number_in_surah"], name="idx_ayah_corpus_surah_num"),
            Index(fields=["corpus", "juz_number"], name="idx_ayah_corpus_juz"),
            Index(fields=["corpus", "rub_number"], name="idx_ayah_corpus_rub"),
        ]

    def __str__(self) -> str:
        return f"{self.verse_key} ({self.legacy_verse_pk or 'non-legacy'})"

    def clean(self) -> None:
        super().clean()
        if self.surah_id and self.corpus_id and self.surah.corpus_id != self.corpus_id:
            raise ValidationError({"surah": "Surah must belong to the same QuranCorpus as the Ayah."})
        if self.surah_id and self.number_in_surah:
            expected_key = f"{self.surah.surah_number}:{self.number_in_surah}"
            if self.verse_key != expected_key:
                raise ValidationError(
                    {"verse_key": f"verse_key '{self.verse_key}' does not match '{expected_key}'."}
                )


class QuranToken(models.Model):
    """Corpus-scoped canonical token lattice (83,668 rows for Hafs: 77,432 words + 6,236 end markers)."""

    KINDS = [
        ("word", "Semantic Word"),
        ("end_marker", "Ayah-End Marker"),
    ]

    id = models.BigAutoField(primary_key=True)
    corpus = models.ForeignKey(QuranCorpus, on_delete=models.PROTECT, related_name="tokens")
    ayah = models.ForeignKey(Ayah, on_delete=models.PROTECT, related_name="tokens")
    global_token_index = models.PositiveIntegerField()
    position_in_ayah = models.PositiveSmallIntegerField()
    location = models.CharField(max_length=18)
    token_kind = models.CharField(max_length=12, choices=KINDS, db_index=True)
    source_version = models.ForeignKey(SourceVersion, on_delete=models.PROTECT, related_name="tokens")

    class Meta:
        ordering = ["corpus_id", "global_token_index"]
        verbose_name = "Quran Token"
        verbose_name_plural = "Quran Tokens"
        constraints = [
            UniqueConstraint(fields=["corpus", "global_token_index"], name="uq_token_corpus_global_idx"),
            UniqueConstraint(fields=["corpus", "location"], name="uq_token_corpus_loc"),
            UniqueConstraint(fields=["ayah", "position_in_ayah"], name="uq_token_ayah_pos"),
            UniqueConstraint(
                fields=["ayah"],
                condition=Q(token_kind="end_marker"),
                name="uq_token_one_end_marker_per_ayah",
            ),
            CheckConstraint(condition=Q(global_token_index__gte=1), name="ck_token_global_idx_gte_1"),
            CheckConstraint(condition=Q(position_in_ayah__gte=1), name="ck_token_pos_gte_1"),
            CheckConstraint(
                condition=Q(token_kind__in=["word", "end_marker"]),
                name="ck_token_kind_valid",
            ),
        ]
        indexes = [
            Index(fields=["ayah", "token_kind", "position_in_ayah"], name="idx_token_ayah_kind_pos"),
        ]

    def __str__(self) -> str:
        return f"{self.location} ({self.token_kind} #{self.global_token_index})"

    def clean(self) -> None:
        super().clean()
        if self.ayah_id and self.corpus_id and self.ayah.corpus_id != self.corpus_id:
            raise ValidationError({"ayah": "Ayah must belong to the same QuranCorpus as the token."})
        if self.ayah_id and self.position_in_ayah:
            expected_loc = f"{self.ayah.verse_key}:{self.position_in_ayah}"
            if self.location != expected_loc:
                raise ValidationError(
                    {"location": f"location '{self.location}' does not match '{expected_loc}'."}
                )
            if self.token_kind == "word" and self.position_in_ayah > self.ayah.semantic_words_count:
                raise ValidationError(
                    {"position_in_ayah": "Semantic word position cannot exceed Ayah.semantic_words_count."}
                )
            if self.token_kind == "end_marker" and self.position_in_ayah != self.ayah.semantic_words_count + 1:
                raise ValidationError(
                    {
                        "position_in_ayah": (
                            "End marker position must equal Ayah.semantic_words_count + 1."
                        )
                    }
                )


class QuranDivision(models.Model):
    """Normalized structural divisions per corpus: juz(30), hizb(60), rub(240), manzil(7), ruku(558)."""

    TYPES = [
        ("juz", "Juz"),
        ("hizb", "Hizb"),
        ("rub", "Rub al-Hizb"),
        ("manzil", "Manzil"),
        ("ruku", "Ruku"),
    ]

    id = models.BigAutoField(primary_key=True)
    corpus = models.ForeignKey(QuranCorpus, on_delete=models.PROTECT, related_name="divisions")
    division_type = models.CharField(max_length=12, choices=TYPES, db_index=True)
    number = models.PositiveSmallIntegerField()
    surah_relative_number = models.PositiveSmallIntegerField(null=True, blank=True)
    first_ayah = models.ForeignKey(Ayah, on_delete=models.PROTECT, related_name="+")
    last_ayah = models.ForeignKey(Ayah, on_delete=models.PROTECT, related_name="+")
    verses_count = models.PositiveSmallIntegerField()
    source_version = models.ForeignKey(SourceVersion, on_delete=models.PROTECT, related_name="divisions")

    class Meta:
        ordering = ["corpus_id", "division_type", "number"]
        verbose_name = "Quran Division"
        verbose_name_plural = "Quran Divisions"
        constraints = [
            UniqueConstraint(fields=["corpus", "division_type", "number"], name="uq_div_corpus_type_num"),
            CheckConstraint(condition=Q(number__gte=1), name="ck_div_number_gte_1"),
            CheckConstraint(condition=Q(verses_count__gte=1), name="ck_div_verses_count_gte_1"),
            CheckConstraint(
                condition=Q(division_type__in=["juz", "hizb", "rub", "manzil", "ruku"]),
                name="ck_div_type_valid",
            ),
        ]

    def __str__(self) -> str:
        return f"{self.division_type} {self.number} ({self.first_ayah.verse_key}..{self.last_ayah.verse_key})"

    def clean(self) -> None:
        super().clean()
        if self.first_ayah_id and self.corpus_id and self.first_ayah.corpus_id != self.corpus_id:
            raise ValidationError({"first_ayah": "first_ayah must belong to the same QuranCorpus."})
        if self.last_ayah_id and self.corpus_id and self.last_ayah.corpus_id != self.corpus_id:
            raise ValidationError({"last_ayah": "last_ayah must belong to the same QuranCorpus."})
        if self.first_ayah_id and self.last_ayah_id:
            if self.first_ayah.number_in_corpus > self.last_ayah.number_in_corpus:
                raise ValidationError({"last_ayah": "last_ayah must not precede first_ayah."})
            expected_count = self.last_ayah.number_in_corpus - self.first_ayah.number_in_corpus + 1
            if self.verses_count != expected_count:
                raise ValidationError(
                    {"verses_count": f"verses_count ({self.verses_count}) != span ({expected_count})."}
                )


# =====================================================================
# C. ASSET REGISTRY & IMMUTABLE CONTENT RELEASE FOUNDATION
# =====================================================================


class AssetPackQuerySet(models.QuerySet):
    """Blocks bulk updates/deletes on AssetPacks pinned by any locked ContentRelease."""

    IMMUTABLE_KEYS = frozenset({
        "code",
        "version",
        "pack_tier",
        "asset_kind",
        "file_count",
        "total_raw_bytes",
        "total_transfer_bytes",
        "manifest_sha256",
        "source_version",
        "source_version_id",
    })

    def _has_pinned_locked(self) -> bool:
        return self.filter(release_pins__release__status__in=ContentRelease.LOCKED_STATUSES).exists()

    def update(self, **kwargs):
        if self.IMMUTABLE_KEYS.intersection(kwargs.keys()) and self._has_pinned_locked():
            raise ImmutableRecordError(
                "Cannot bulk-update immutable fields on an AssetPack pinned by a locked ContentRelease."
            )
        return super().update(**kwargs)

    def bulk_update(self, objs, fields, batch_size=None):
        if self.IMMUTABLE_KEYS.intersection(fields):
            pks = [obj.pk for obj in objs if obj.pk is not None]
            if pks and AssetPack.objects.filter(
                pk__in=pks, release_pins__release__status__in=ContentRelease.LOCKED_STATUSES
            ).exists():
                raise ImmutableRecordError(
                    "Cannot bulk-update immutable fields on an AssetPack pinned by a locked ContentRelease."
                )
        return super().bulk_update(objs, fields, batch_size=batch_size)

    def delete(self):
        if self._has_pinned_locked():
            raise ImmutableRecordError(
                "Cannot delete an AssetPack pinned by a locked ContentRelease."
            )
        return super().delete()


class AssetFileQuerySet(models.QuerySet):
    """Blocks bulk updates/deletes on AssetFiles belonging to a pinned locked AssetPack."""

    def _has_pinned_locked(self) -> bool:
        return self.filter(pack__release_pins__release__status__in=ContentRelease.LOCKED_STATUSES).exists()

    def update(self, **kwargs):
        if self._has_pinned_locked():
            raise ImmutableRecordError(
                "Cannot bulk-update AssetFile rows on an AssetPack pinned by a locked ContentRelease."
            )
        return super().update(**kwargs)

    def bulk_update(self, objs, fields, batch_size=None):
        pks = [obj.pk for obj in objs if obj.pk is not None]
        if pks and AssetFile.objects.filter(
            pk__in=pks, pack__release_pins__release__status__in=ContentRelease.LOCKED_STATUSES
        ).exists():
            raise ImmutableRecordError(
                "Cannot bulk-update AssetFile rows on an AssetPack pinned by a locked ContentRelease."
            )
        return super().bulk_update(objs, fields, batch_size=batch_size)

    def delete(self):
        if self._has_pinned_locked():
            raise ImmutableRecordError(
                "Cannot delete AssetFile rows on an AssetPack pinned by a locked ContentRelease."
            )
        return super().delete()


class ContentReleaseQuerySet(models.QuerySet):
    """Blocks bulk mutations, lifecycle bypasses, and deletes against locked ContentReleases."""

    def _has_locked(self) -> bool:
        return self.filter(status__in=ContentRelease.LOCKED_STATUSES).exists()

    def update(self, **kwargs):
        if "status" in kwargs:
            raise ReleaseLifecycleError(
                "ContentRelease.status cannot be changed via bulk update; use guarded lifecycle services."
            )
        if self._has_locked():
            raise ImmutableRecordError(
                "Cannot bulk-update locked ContentRelease records."
            )
        return super().update(**kwargs)

    def bulk_update(self, objs, fields, batch_size=None):
        if "status" in fields:
            raise ReleaseLifecycleError(
                "ContentRelease.status cannot be changed via bulk_update; use guarded lifecycle services."
            )
        pks = [obj.pk for obj in objs if obj.pk is not None]
        if pks and ContentRelease.objects.filter(pk__in=pks, status__in=ContentRelease.LOCKED_STATUSES).exists():
            raise ImmutableRecordError(
                "Cannot bulk-update locked ContentRelease records."
            )
        return super().bulk_update(objs, fields, batch_size=batch_size)

    def delete(self):
        if self._has_locked():
            raise ImmutableRecordError(
                "Cannot delete locked ContentRelease records."
            )
        return super().delete()


class LockedReleasePinQuerySet(models.QuerySet):
    """Blocks bulk updates, bulk_updates, M2M removals/clears, and deletes on locked release pins."""

    def _has_locked(self) -> bool:
        return self.filter(release__status__in=ContentRelease.LOCKED_STATUSES).exists()

    def update(self, **kwargs):
        if self._has_locked():
            raise ImmutableRecordError(
                "Cannot bulk-update pinned membership on a locked ContentRelease."
            )
        return super().update(**kwargs)

    def bulk_update(self, objs, fields, batch_size=None):
        pks = [obj.pk for obj in objs if obj.pk is not None]
        if pks and self.model.objects.filter(
            pk__in=pks, release__status__in=ContentRelease.LOCKED_STATUSES
        ).exists():
            raise ImmutableRecordError(
                "Cannot bulk-update pinned membership on a locked ContentRelease."
            )
        return super().bulk_update(objs, fields, batch_size=batch_size)

    def delete(self):
        if self._has_locked():
            raise ImmutableRecordError(
                "Cannot delete pinned membership on a locked ContentRelease."
            )
        return super().delete()


class AssetPack(models.Model):
    """Versioned immutable binary/asset pack registry.

    Logical identity is `code`; immutable version identity is `(code, version)`
    so multiple versions of the same asset pack can coexist cleanly.
    """

    TIERS = [
        ("tier1_essential", "Tier 1 Essential Auto"),
        ("tier2_mushaf", "Tier 2 Default Mushaf"),
        ("tier3_optional", "Tier 3 Opt-In"),
    ]
    ASSET_KINDS = [
        ("font_binary", "Font Binary"),
        ("header_asset", "Header Asset"),
        ("rendering_software", "Rendering Software"),
        ("data_bundle", "Data Bundle"),
    ]
    IMMUTABLE_WHEN_PINNED_FIELDS = (
        "code",
        "version",
        "pack_tier",
        "asset_kind",
        "file_count",
        "total_raw_bytes",
        "total_transfer_bytes",
        "manifest_sha256",
        "source_version_id",
    )

    id = models.BigAutoField(primary_key=True)
    code = models.SlugField(max_length=64, db_index=True)
    version = models.CharField(max_length=32)
    display_name = models.CharField(max_length=140, blank=True, default="")
    pack_tier = models.CharField(max_length=20, choices=TIERS)
    asset_kind = models.CharField(max_length=24, choices=ASSET_KINDS, default="font_binary")
    file_count = models.PositiveIntegerField(default=0)
    total_raw_bytes = models.BigIntegerField(default=0)
    total_transfer_bytes = models.BigIntegerField(default=0)
    manifest_sha256 = models.CharField(max_length=64)
    source_version = models.ForeignKey(SourceVersion, on_delete=models.PROTECT, related_name="asset_packs")
    distribution_approved = models.BooleanField(default=False, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)

    objects = AssetPackQuerySet.as_manager()

    class Meta:
        ordering = ["code", "version", "id"]
        verbose_name = "Asset Pack"
        verbose_name_plural = "Asset Packs"
        constraints = [
            UniqueConstraint(fields=["code", "version"], name="uq_asset_pack_code_version"),
            CheckConstraint(condition=~Q(version=""), name="ck_asset_pack_version_nonempty"),
            CheckConstraint(condition=~Q(manifest_sha256=""), name="ck_asset_pack_manifest_sha_nonempty"),
            CheckConstraint(
                condition=Q(total_raw_bytes__gte=0) & Q(total_transfer_bytes__gte=0),
                name="ck_asset_pack_bytes_gte_0",
            ),
        ]

    def __str__(self) -> str:
        return f"{self.code}@{self.version}"

    def is_pinned_in_locked_release(self) -> bool:
        if self.pk is None:
            return False
        return self.release_pins.filter(release__status__in=ContentRelease.LOCKED_STATUSES).exists()

    def clean(self) -> None:
        super().clean()
        if self.distribution_approved and self.source_version_id:
            if not self.source_version.rights_cleared:
                raise ValidationError(
                    {
                        "distribution_approved": (
                            "Cannot mark AssetPack distribution_approved=True while its "
                            "SourceVersion has rights_cleared=False."
                        )
                    }
                )

    def save(self, *args, **kwargs):
        if self.distribution_approved and self.source_version_id and not self.source_version.rights_cleared:
            raise ValidationError(
                {"distribution_approved": "SourceVersion must have rights_cleared=True before approval."}
            )
        if not self._state.adding and self.pk is not None and self.is_pinned_in_locked_release():
            existing = type(self).objects.filter(pk=self.pk).first()
            if existing is not None:
                for field_name in self.IMMUTABLE_WHEN_PINNED_FIELDS:
                    if getattr(existing, field_name) != getattr(self, field_name):
                        raise ImmutableRecordError(
                            f"AssetPack.{field_name} cannot be modified while pinned by a locked ContentRelease."
                        )
        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        if self.is_pinned_in_locked_release():
            raise ImmutableRecordError(
                f"Cannot delete AssetPack '{self}' while pinned by a locked ContentRelease."
            )
        return super().delete(*args, **kwargs)


class AssetFile(models.Model):
    """Individual immutable file entry inside an AssetPack."""

    id = models.BigAutoField(primary_key=True)
    pack = models.ForeignKey(AssetPack, on_delete=models.CASCADE, related_name="files")
    relative_path = models.CharField(max_length=180)
    media_type = models.CharField(max_length=64)
    byte_length = models.BigIntegerField()
    sha256 = models.CharField(max_length=64)

    objects = AssetFileQuerySet.as_manager()

    class Meta:
        ordering = ["pack_id", "relative_path"]
        verbose_name = "Asset File"
        verbose_name_plural = "Asset Files"
        constraints = [
            UniqueConstraint(fields=["pack", "relative_path"], name="uq_asset_pack_path"),
            CheckConstraint(condition=Q(byte_length__gte=0), name="ck_asset_file_bytes_gte_0"),
            CheckConstraint(condition=~Q(sha256=""), name="ck_asset_file_sha_nonempty"),
        ]

    def __str__(self) -> str:
        return f"{self.pack} :: {self.relative_path}"

    def save(self, *args, **kwargs):
        if self.pack_id and self.pack.is_pinned_in_locked_release():
            raise ImmutableRecordError(
                f"Cannot modify AssetFile entries on AssetPack '{self.pack}' pinned by a locked ContentRelease."
            )
        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        if self.pack_id and self.pack.is_pinned_in_locked_release():
            raise ImmutableRecordError(
                f"Cannot delete AssetFile entries on AssetPack '{self.pack}' pinned by a locked ContentRelease."
            )
        return super().delete(*args, **kwargs)


class ContentRelease(models.Model):
    """Immutable content release pinning exact SourceVersions, EditorialCorrections, and AssetPacks."""

    STATES = [
        ("draft", "Draft"),
        ("validated", "Validated"),
        ("approved", "Approved"),
        ("published", "Published"),
        ("superseded", "Superseded"),
        ("rolled_back", "Rolled Back"),
    ]
    LOCKED_STATUSES = frozenset({"published", "superseded", "rolled_back"})
    ALLOWED_TRANSITIONS = {
        "draft": frozenset({"validated"}),
        "validated": frozenset({"draft", "approved"}),
        "approved": frozenset({"validated", "published"}),
        "published": frozenset({"superseded", "rolled_back"}),
        "superseded": frozenset(),
        "rolled_back": frozenset(),
    }
    IMMUTABLE_WHEN_LOCKED_FIELDS = (
        "release_id",
        "schema_version",
        "corpus_id",
        "input_manifest_json",
        "manifest_sha256",
        "validation_report_json",
        "predecessor_id",
        "restored_from_id",
        "published_at",
    )

    id = models.BigAutoField(primary_key=True)
    release_id = models.SlugField(max_length=64, unique=True)
    schema_version = models.PositiveSmallIntegerField(default=2)
    corpus = models.ForeignKey(QuranCorpus, on_delete=models.PROTECT, related_name="releases")
    status = models.CharField(max_length=16, choices=STATES, default="draft", db_index=True)
    pinned_source_versions = models.ManyToManyField(
        SourceVersion,
        through="ContentReleaseSourceVersion",
        related_name="releases",
        blank=True,
    )
    pinned_corrections = models.ManyToManyField(
        EditorialCorrection,
        through="ContentReleaseCorrection",
        related_name="releases",
        blank=True,
    )
    pinned_asset_packs = models.ManyToManyField(
        AssetPack,
        through="ContentReleaseAssetPack",
        related_name="releases",
        blank=True,
    )
    pinned_script_variants = models.ManyToManyField(
        "ScriptVariant",
        through="ContentReleaseScriptVariant",
        related_name="releases",
        blank=True,
    )
    pinned_search_profiles = models.ManyToManyField(
        "SearchProfileVersion",
        through="ContentReleaseSearchProfile",
        related_name="releases",
        blank=True,
    )
    input_manifest_json = models.JSONField(default=dict, blank=True)
    manifest_sha256 = models.CharField(max_length=64, blank=True, default="")
    validation_report_json = models.JSONField(default=dict, blank=True)
    predecessor = models.ForeignKey(
        "self",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="successors",
    )
    restored_from = models.ForeignKey(
        "self",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="restorations",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    published_at = models.DateTimeField(null=True, blank=True)

    objects = ContentReleaseQuerySet.as_manager()

    class Meta:
        ordering = ["-created_at", "-id"]
        verbose_name = "Content Release"
        verbose_name_plural = "Content Releases"
        constraints = [
            CheckConstraint(condition=Q(schema_version__gte=1), name="ck_release_schema_ver_gte_1"),
            CheckConstraint(
                condition=~Q(status="published") | (~Q(manifest_sha256="") & Q(published_at__isnull=False)),
                name="ck_release_published_has_manifest",
            ),
        ]

    def __str__(self) -> str:
        return f"{self.release_id} [{self.status}]"

    @property
    def is_locked(self) -> bool:
        return self.status in self.LOCKED_STATUSES

    def compute_input_manifest(self) -> dict:
        """Build a deterministic manifest strictly from frozen pin snapshots."""
        sources = [
            {
                "resource_code": pin.source_resource.code,
                "source_version_id": pin.source_version_id,
                "version_label": pin.source_version.version_label,
                "archive_sha256": pin.pinned_archive_sha256,
                "extracted_sha256": pin.pinned_extracted_sha256,
                "rights_status": pin.pinned_rights_status,
                "rights_cleared": pin.pinned_rights_cleared,
            }
            for pin in self.source_pins.select_related("source_resource", "source_version").order_by(
                "source_resource__code", "source_version_id"
            )
        ]
        corrections = [
            {
                "correction_id": pin.correction_id,
                "pinned_review_status": pin.pinned_review_status,
                "pinned_reviewer_id": pin.pinned_reviewer_id,
                "pinned_payload_sha256": pin.pinned_payload_sha256,
                "snapshot": pin.pinned_snapshot_json,
            }
            for pin in self.correction_pins.order_by("correction_id")
        ]
        asset_packs = [
            {
                "pack_code": pin.pack_code,
                "asset_pack_id": pin.asset_pack_id,
                "version": pin.pinned_pack_version,
                "manifest_sha256": pin.pinned_manifest_sha256,
                "distribution_approved": pin.pinned_distribution_approved,
            }
            for pin in self.asset_pack_pins.order_by("pack_code", "asset_pack_id")
        ]
        script_variants = [
            {
                "script_code": pin.script_code,
                "script_variant_id": pin.script_variant_id,
                "version": pin.pinned_script_version,
                "content_sha256": pin.pinned_content_sha256,
                "source_archive_sha256": pin.pinned_source_archive_sha256,
                "distribution_eligible": pin.pinned_distribution_eligible,
                "compatible_fonts": pin.pinned_compatible_fonts_json,
            }
            for pin in self.script_variant_pins.order_by("script_code", "script_variant_id")
        ]
        search_profiles = [
            {
                "profile_code": pin.profile_code,
                "search_profile_version_id": pin.search_profile_version_id,
                "version": pin.pinned_version,
                "algorithm_version": pin.pinned_algorithm_version,
                "profile_sha256": pin.pinned_profile_sha256,
                "script_content_sha256": pin.pinned_script_content_sha256,
            }
            for pin in self.search_profile_pins.order_by("profile_code", "search_profile_version_id")
        ]
        mutashabihat_datasets = [
            {
                "dataset_code": pin.dataset_code,
                "source_version_id": pin.source_version_id,
                "source_version_label": pin.source_version.version_label,
                "source_archive_sha256": pin.pinned_source_archive_sha256,
                "approved_phrase_count": pin.pinned_approved_phrase_count,
                "approved_occurrence_count": pin.pinned_approved_occurrence_count,
                "distinct_ayah_count": pin.pinned_distinct_ayah_count,
                "relationship_sha256": pin.pinned_relationship_sha256,
                "relationships": pin.pinned_relationships_json,
            }
            for pin in self.mutashabihat_pins.select_related("source_version").order_by(
                "dataset_code", "source_version_id"
            )
        ]
        return {
            "schema_version": self.schema_version,
            "corpus_code": self.corpus.code,
            "sources": sources,
            "corrections": corrections,
            "asset_packs": asset_packs,
            "script_variants": script_variants,
            "search_profiles": search_profiles,
            "mutashabihat_datasets": mutashabihat_datasets,
        }

    def save(self, *args, **kwargs):
        if not self._state.adding and self.pk is not None:
            existing = type(self).objects.filter(pk=self.pk).first()
            if existing is not None:
                if existing.status != self.status:
                    allowed = self.ALLOWED_TRANSITIONS.get(existing.status, frozenset())
                    if self.status not in allowed:
                        raise ReleaseLifecycleError(
                            f"Invalid ContentRelease status transition: "
                            f"'{existing.status}' -> '{self.status}' on release '{existing.release_id}'."
                        )
                if existing.is_locked:
                    for field_name in self.IMMUTABLE_WHEN_LOCKED_FIELDS:
                        if getattr(existing, field_name) != getattr(self, field_name):
                            raise ImmutableRecordError(
                                f"ContentRelease.{field_name} is immutable once status is '{existing.status}' "
                                f"(release '{existing.release_id}')."
                            )
        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        if self.is_locked:
            raise ImmutableRecordError(
                f"Cannot delete locked ContentRelease '{self.release_id}' (status={self.status})."
            )
        return super().delete(*args, **kwargs)


class _LockedReleasePinMixin:
    """Shared immutability enforcement for ContentRelease pinning through-models."""

    def _assert_release_mutable(self, operation: str) -> None:
        if self.release_id:
            rel_status = (
                ContentRelease.objects.filter(pk=self.release_id)
                .values_list("status", flat=True)
                .first()
            )
            if rel_status in ContentRelease.LOCKED_STATUSES:
                raise ImmutableRecordError(
                    f"Cannot {operation} pinned membership on locked ContentRelease "
                    f"(release_pk={self.release_id}, status='{rel_status}')."
                )


class ContentReleaseSourceVersion(_LockedReleasePinMixin, models.Model):
    """Explicit pinned SourceVersion membership for a ContentRelease."""

    id = models.BigAutoField(primary_key=True)
    release = models.ForeignKey(ContentRelease, on_delete=models.PROTECT, related_name="source_pins")
    source_version = models.ForeignKey(SourceVersion, on_delete=models.PROTECT, related_name="release_pins")
    source_resource = models.ForeignKey(SourceResource, on_delete=models.PROTECT, related_name="+")
    pinned_archive_sha256 = models.CharField(max_length=64, blank=True, default="")
    pinned_extracted_sha256 = models.CharField(max_length=64, blank=True, default="")
    pinned_rights_status = models.CharField(max_length=32, blank=True, default="")
    pinned_rights_cleared = models.BooleanField(default=False)
    pinned_at = models.DateTimeField(auto_now_add=True)

    objects = LockedReleasePinQuerySet.as_manager()

    class Meta:
        ordering = ["release_id", "source_resource__code"]
        verbose_name = "Release Source Version Pin"
        verbose_name_plural = "Release Source Version Pins"
        constraints = [
            UniqueConstraint(
                fields=["release", "source_resource"],
                name="uq_release_one_version_per_resource",
            ),
            UniqueConstraint(
                fields=["release", "source_version"],
                name="uq_release_source_version_pin",
            ),
        ]

    def __str__(self) -> str:
        return f"{self.release.release_id} -> {self.source_version}"

    def clean(self) -> None:
        super().clean()
        if self.source_version_id and self.source_resource_id:
            if self.source_version.resource_id != self.source_resource_id:
                raise ValidationError(
                    {"source_resource": "source_resource must match source_version.resource."}
                )

    def save(self, *args, **kwargs):
        self._assert_release_mutable("modify")
        if self.source_version_id:
            if not self.source_resource_id:
                self.source_resource_id = self.source_version.resource_id
            elif self.source_resource_id != self.source_version.resource_id:
                raise ValidationError(
                    {"source_resource": "source_resource must match source_version.resource."}
                )
            if self._state.adding:
                self.pinned_archive_sha256 = self.source_version.archive_sha256
                self.pinned_extracted_sha256 = self.source_version.extracted_sha256
                self.pinned_rights_status = self.source_version.rights_status
                self.pinned_rights_cleared = self.source_version.rights_cleared
        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        self._assert_release_mutable("delete")
        return super().delete(*args, **kwargs)


class ContentReleaseCorrection(_LockedReleasePinMixin, models.Model):
    """Explicit frozen EditorialCorrection pin so later status edits never alter published releases."""

    id = models.BigAutoField(primary_key=True)
    release = models.ForeignKey(ContentRelease, on_delete=models.PROTECT, related_name="correction_pins")
    correction = models.ForeignKey(EditorialCorrection, on_delete=models.PROTECT, related_name="release_pins")
    pinned_review_status = models.CharField(max_length=24, blank=True, default="")
    pinned_reviewer_id = models.CharField(max_length=80, blank=True, default="")
    pinned_payload_sha256 = models.CharField(max_length=64, blank=True, default="")
    pinned_snapshot_json = models.JSONField(default=dict, blank=True)
    pinned_at = models.DateTimeField(auto_now_add=True)

    objects = LockedReleasePinQuerySet.as_manager()

    class Meta:
        ordering = ["release_id", "correction_id"]
        verbose_name = "Release Editorial Correction Pin"
        verbose_name_plural = "Release Editorial Correction Pins"
        constraints = [
            UniqueConstraint(fields=["release", "correction"], name="uq_release_correction_pin"),
            CheckConstraint(
                condition=Q(pinned_review_status="approved"),
                name="ck_release_correction_must_be_approved",
            ),
        ]

    def __str__(self) -> str:
        return f"{self.release.release_id} -> correction#{self.correction_id}"

    def save(self, *args, **kwargs):
        self._assert_release_mutable("modify")
        if self._state.adding and self.correction_id:
            if not self.pinned_snapshot_json:
                snapshot = self.correction.to_pinned_snapshot()
                self.pinned_snapshot_json = snapshot
                self.pinned_review_status = self.correction.review_status
                self.pinned_reviewer_id = self.correction.reviewer_id
                self.pinned_payload_sha256 = canonical_json_sha256(snapshot)
            elif not self.pinned_payload_sha256:
                self.pinned_payload_sha256 = canonical_json_sha256(self.pinned_snapshot_json)
        if self.pinned_review_status != "approved":
            raise ValidationError(
                {"correction": "Only approved EditorialCorrection records may be pinned to a ContentRelease."}
            )
        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        self._assert_release_mutable("delete")
        return super().delete(*args, **kwargs)


class ContentReleaseAssetPack(_LockedReleasePinMixin, models.Model):
    """Explicit pinned AssetPack membership for a ContentRelease."""

    id = models.BigAutoField(primary_key=True)
    release = models.ForeignKey(ContentRelease, on_delete=models.PROTECT, related_name="asset_pack_pins")
    asset_pack = models.ForeignKey(AssetPack, on_delete=models.PROTECT, related_name="release_pins")
    pack_code = models.SlugField(max_length=64, blank=True, default="")
    pinned_pack_version = models.CharField(max_length=32, blank=True, default="")
    pinned_manifest_sha256 = models.CharField(max_length=64, blank=True, default="")
    pinned_distribution_approved = models.BooleanField(default=False)
    pinned_at = models.DateTimeField(auto_now_add=True)

    objects = LockedReleasePinQuerySet.as_manager()

    class Meta:
        ordering = ["release_id", "pack_code"]
        verbose_name = "Release Asset Pack Pin"
        verbose_name_plural = "Release Asset Pack Pins"
        constraints = [
            UniqueConstraint(fields=["release", "pack_code"], name="uq_release_one_version_per_pack"),
            UniqueConstraint(fields=["release", "asset_pack"], name="uq_release_asset_pack_pin"),
        ]

    def __str__(self) -> str:
        return f"{self.release.release_id} -> {self.asset_pack}"

    def save(self, *args, **kwargs):
        self._assert_release_mutable("modify")
        if self.asset_pack_id:
            if not self.pack_code:
                self.pack_code = self.asset_pack.code
            elif self.pack_code != self.asset_pack.code:
                raise ValidationError({"pack_code": "pack_code must match asset_pack.code."})
            if self._state.adding:
                self.pinned_pack_version = self.asset_pack.version
                self.pinned_manifest_sha256 = self.asset_pack.manifest_sha256
                self.pinned_distribution_approved = self.asset_pack.distribution_approved
        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        self._assert_release_mutable("delete")
        return super().delete(*args, **kwargs)


class ReleaseChannel(models.Model):
    """Named publication channel pointer supporting instant rollback without re-import."""

    id = models.BigAutoField(primary_key=True)
    code = models.SlugField(max_length=48, unique=True)
    corpus = models.ForeignKey(QuranCorpus, on_delete=models.PROTECT, related_name="channels")
    active_release = models.ForeignKey(
        ContentRelease,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="active_channels",
    )
    previous_release = models.ForeignKey(
        ContentRelease,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="+",
    )
    updated_by = models.CharField(max_length=80, blank=True, default="")
    change_reason = models.TextField(blank=True, default="")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["code"]
        verbose_name = "Release Channel"
        verbose_name_plural = "Release Channels"

    def __str__(self) -> str:
        active = self.active_release.release_id if self.active_release_id else "unset"
        return f"{self.code} -> {active}"


# =====================================================================
# D. PHASE 2 — QURAN SCRIPTS, FONT COMPATIBILITY & DERIVED SEARCH PROFILES
# =====================================================================


class ScriptVariantQuerySet(models.QuerySet):
    """Blocks bulk updates to immutable fields and bulk deletes on validated/pinned ScriptVariants."""

    IMMUTABLE_KEYS = frozenset({
        "corpus",
        "corpus_id",
        "code",
        "version",
        "source_version",
        "source_version_id",
        "import_batch",
        "import_batch_id",
        "encoding_kind",
        "unicode_policy",
        "token_join_separator",
        "end_marker_has_ornament",
        "token_count",
        "content_sha256",
    })

    def _has_locked_or_validated(self) -> bool:
        return self.filter(
            Q(validation_status="validated")
            | Q(release_pins__release__status__in=ContentRelease.LOCKED_STATUSES)
        ).exists()

    def update(self, **kwargs):
        if self.IMMUTABLE_KEYS.intersection(kwargs.keys()) and self._has_locked_or_validated():
            raise ImmutableRecordError(
                "Cannot bulk-update immutable fields on a validated or release-pinned ScriptVariant."
            )
        return super().update(**kwargs)

    def bulk_update(self, objs, fields, batch_size=None):
        if self.IMMUTABLE_KEYS.intersection(fields):
            pks = [obj.pk for obj in objs if obj.pk is not None]
            if pks and ScriptVariant.objects.filter(pk__in=pks)._has_locked_or_validated():
                raise ImmutableRecordError(
                    "Cannot bulk-update immutable fields on a validated or release-pinned ScriptVariant."
                )
        return super().bulk_update(objs, fields, batch_size=batch_size)

    def delete(self):
        if self._has_locked_or_validated():
            raise ImmutableRecordError(
                "Cannot delete a validated or release-pinned ScriptVariant."
            )
        return super().delete()


class ScriptFontCompatibilityQuerySet(models.QuerySet):
    """Blocks bulk mutations/deletes when ScriptVariant or AssetPack is pinned in a locked release."""

    def _has_locked(self) -> bool:
        return self.filter(
            Q(script_variant__release_pins__release__status__in=ContentRelease.LOCKED_STATUSES)
            | Q(font_pack__release_pins__release__status__in=ContentRelease.LOCKED_STATUSES)
        ).exists()

    def update(self, **kwargs):
        if self._has_locked():
            raise ImmutableRecordError(
                "Cannot bulk-update ScriptFontCompatibility entries pinned by a locked ContentRelease."
            )
        return super().update(**kwargs)

    def bulk_update(self, objs, fields, batch_size=None):
        pks = [obj.pk for obj in objs if obj.pk is not None]
        if pks and ScriptFontCompatibility.objects.filter(pk__in=pks)._has_locked():
            raise ImmutableRecordError(
                "Cannot bulk-update ScriptFontCompatibility entries pinned by a locked ContentRelease."
            )
        return super().bulk_update(objs, fields, batch_size=batch_size)

    def delete(self):
        if self._has_locked():
            raise ImmutableRecordError(
                "Cannot delete ScriptFontCompatibility entries pinned by a locked ContentRelease."
            )
        return super().delete()


class TokenScriptTextQuerySet(models.QuerySet):
    """Blocks bulk mutations/deletes against TokenScriptText rows of validated/pinned scripts."""

    def _has_locked_or_validated(self) -> bool:
        return self.filter(
            Q(script_variant__validation_status="validated")
            | Q(script_variant__release_pins__release__status__in=ContentRelease.LOCKED_STATUSES)
        ).exists()

    def update(self, **kwargs):
        if self._has_locked_or_validated():
            raise ImmutableRecordError(
                "Cannot bulk-update TokenScriptText rows belonging to a validated or pinned ScriptVariant."
            )
        return super().update(**kwargs)

    def bulk_update(self, objs, fields, batch_size=None):
        pks = [obj.pk for obj in objs if obj.pk is not None]
        if pks and TokenScriptText.objects.filter(pk__in=pks)._has_locked_or_validated():
            raise ImmutableRecordError(
                "Cannot bulk-update TokenScriptText rows belonging to a validated or pinned ScriptVariant."
            )
        return super().bulk_update(objs, fields, batch_size=batch_size)

    def delete(self):
        if self._has_locked_or_validated():
            raise ImmutableRecordError(
                "Cannot delete TokenScriptText rows belonging to a validated or pinned ScriptVariant."
            )
        return super().delete()


class SearchProfileVersionQuerySet(models.QuerySet):
    """Blocks bulk updates/deletes on validated or release-pinned SearchProfileVersions."""

    IMMUTABLE_KEYS = frozenset({
        "corpus",
        "corpus_id",
        "code",
        "version",
        "algorithm_version",
        "source_script_variant",
        "source_script_variant_id",
        "includes_legacy_compat",
        "legacy_source_sha256",
        "normalization_config_json",
        "ayah_count",
        "profile_sha256",
    })

    def _has_locked_or_validated(self) -> bool:
        return self.filter(
            Q(validation_status="validated")
            | Q(release_pins__release__status__in=ContentRelease.LOCKED_STATUSES)
        ).exists()

    def update(self, **kwargs):
        if self.IMMUTABLE_KEYS.intersection(kwargs.keys()) and self._has_locked_or_validated():
            raise ImmutableRecordError(
                "Cannot bulk-update immutable fields on a validated or pinned SearchProfileVersion."
            )
        return super().update(**kwargs)

    def bulk_update(self, objs, fields, batch_size=None):
        if self.IMMUTABLE_KEYS.intersection(fields):
            pks = [obj.pk for obj in objs if obj.pk is not None]
            if pks and SearchProfileVersion.objects.filter(pk__in=pks)._has_locked_or_validated():
                raise ImmutableRecordError(
                    "Cannot bulk-update immutable fields on a validated or pinned SearchProfileVersion."
                )
        return super().bulk_update(objs, fields, batch_size=batch_size)

    def delete(self):
        if self._has_locked_or_validated():
            raise ImmutableRecordError(
                "Cannot delete a validated or pinned SearchProfileVersion."
            )
        return super().delete()


class AyahSearchProfileQuerySet(models.QuerySet):
    """Blocks bulk mutations/deletes on AyahSearchProfile rows of validated/pinned versions."""

    def _has_locked_or_validated(self) -> bool:
        return self.filter(
            Q(profile_version__validation_status="validated")
            | Q(profile_version__release_pins__release__status__in=ContentRelease.LOCKED_STATUSES)
        ).exists()

    def update(self, **kwargs):
        if self._has_locked_or_validated():
            raise ImmutableRecordError(
                "Cannot bulk-update AyahSearchProfile rows on a validated or pinned SearchProfileVersion."
            )
        return super().update(**kwargs)

    def bulk_update(self, objs, fields, batch_size=None):
        pks = [obj.pk for obj in objs if obj.pk is not None]
        if pks and AyahSearchProfile.objects.filter(pk__in=pks)._has_locked_or_validated():
            raise ImmutableRecordError(
                "Cannot bulk-update AyahSearchProfile rows on a validated or pinned SearchProfileVersion."
            )
        return super().bulk_update(objs, fields, batch_size=batch_size)

    def delete(self):
        if self._has_locked_or_validated():
            raise ImmutableRecordError(
                "Cannot delete AyahSearchProfile rows on a validated or pinned SearchProfileVersion."
            )
        return super().delete()


class ScriptVariant(models.Model):
    """Logical Quran script and its immutable version bound to a QuranCorpus and SourceVersion.

    Logical identity is `(corpus, code)`; immutable version identity is `(corpus, code, version)`
    plus `(corpus, code, source_version)` so multiple immutable versions of the same logical script
    can coexist indefinitely without overwriting earlier versions.
    """

    ENCODING_KINDS = [
        ("unicode", "Unicode Arabic (Semantic)"),
        ("page_font_glyph", "Page-Font-Dependent Glyph (Non-Semantic)"),
        ("pua_glyph", "PUA Glyph (Legacy Alias — Non-Semantic)"),
    ]
    NON_SEMANTIC_ENCODING_KINDS = frozenset({"page_font_glyph", "pua_glyph"})
    UNICODE_POLICIES = [
        ("preserve_raw", "Preserve Raw Unicode (No NFC/NFKC)"),
        ("preserve_raw_dk_nfd", "Preserve Raw Digital Khatt NFD Hamza"),
        ("page_font_bound_glyph", "Page-Font-Bound Glyph Codes (Non-Semantic)"),
        ("pua_page_bound", "Page-Bound Glyph Codes (Legacy Alias)"),
    ]
    VALIDATION_STATES = [
        ("staged", "Staged"),
        ("validated", "Validated"),
        ("failed", "Failed"),
    ]
    IMMUTABLE_WHEN_VALIDATED_FIELDS = (
        "corpus_id",
        "code",
        "version",
        "source_version_id",
        "import_batch_id",
        "encoding_kind",
        "unicode_policy",
        "token_join_separator",
        "end_marker_has_ornament",
        "token_count",
        "content_sha256",
    )

    id = models.BigAutoField(primary_key=True)
    corpus = models.ForeignKey(QuranCorpus, on_delete=models.PROTECT, related_name="script_variants")
    code = models.SlugField(max_length=48, db_index=True)
    version = models.CharField(max_length=64)
    source_version = models.ForeignKey(SourceVersion, on_delete=models.PROTECT, related_name="script_variants")
    import_batch = models.ForeignKey(
        SourceImportBatch,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="script_variants",
    )
    display_name = models.CharField(max_length=120)
    encoding_kind = models.CharField(max_length=20, choices=ENCODING_KINDS, db_index=True)
    unicode_policy = models.CharField(max_length=32, choices=UNICODE_POLICIES)
    token_join_separator = models.CharField(max_length=4, default=" ")
    end_marker_has_ornament = models.BooleanField(default=False)
    is_canonical_copy_text = models.BooleanField(default=False)
    is_searchable_text = models.BooleanField(default=False)
    validation_status = models.CharField(
        max_length=16,
        choices=VALIDATION_STATES,
        default="staged",
        db_index=True,
    )
    distribution_eligible = models.BooleanField(default=False, db_index=True)
    is_active = models.BooleanField(default=False, db_index=True)
    token_count = models.PositiveIntegerField(default=0)
    content_sha256 = models.CharField(max_length=64, blank=True, default="")
    validation_report_json = models.JSONField(default=dict, blank=True)
    compatible_font_packs = models.ManyToManyField(
        AssetPack,
        through="ScriptFontCompatibility",
        related_name="compatible_script_variants",
        blank=True,
    )
    created_at = models.DateTimeField(auto_now_add=True)

    objects = ScriptVariantQuerySet.as_manager()

    class Meta:
        ordering = ["corpus_id", "code", "-created_at", "id"]
        verbose_name = "Script Variant"
        verbose_name_plural = "Script Variants"
        constraints = [
            UniqueConstraint(
                fields=["corpus", "code", "version"],
                name="uq_script_variant_corpus_code_version",
            ),
            UniqueConstraint(
                fields=["corpus", "code", "source_version"],
                name="uq_script_variant_corpus_code_source",
            ),
            UniqueConstraint(
                fields=["corpus", "code"],
                condition=Q(is_active=True),
                name="uq_script_variant_single_active",
            ),
            CheckConstraint(condition=~Q(version=""), name="ck_script_variant_version_nonempty"),
            CheckConstraint(
                condition=Q(encoding_kind__in=["unicode", "page_font_glyph", "pua_glyph"]),
                name="ck_script_variant_encoding_valid",
            ),
            CheckConstraint(
                condition=Q(validation_status__in=["staged", "validated", "failed"]),
                name="ck_script_variant_validation_valid",
            ),
            CheckConstraint(
                condition=(
                    Q(encoding_kind="unicode")
                    | (Q(is_canonical_copy_text=False) & Q(is_searchable_text=False))
                ),
                name="ck_script_variant_pua_not_copy_or_search",
            ),
            CheckConstraint(
                condition=~Q(validation_status="validated") | (~Q(content_sha256="") & Q(token_count__gte=1)),
                name="ck_script_variant_validated_has_digest",
            ),
        ]

    def __str__(self) -> str:
        return f"{self.code}@{self.version} ({self.corpus.code})"

    @property
    def is_semantic_unicode(self) -> bool:
        return self.encoding_kind == "unicode"

    @property
    def is_page_font_glyph(self) -> bool:
        return self.encoding_kind in self.NON_SEMANTIC_ENCODING_KINDS

    def is_pinned_in_locked_release(self) -> bool:
        if self.pk is None:
            return False
        return self.release_pins.filter(release__status__in=ContentRelease.LOCKED_STATUSES).exists()

    def is_immutable(self) -> bool:
        return self.validation_status == "validated" or self.is_pinned_in_locked_release()

    def snapshot_compatible_fonts(self) -> list[dict]:
        """Return deterministic snapshot of compatible font packs for release pinning."""
        return [
            {
                "pack_code": c.font_pack.code,
                "font_pack_id": c.font_pack_id,
                "version": c.font_pack.version,
                "manifest_sha256": c.font_pack.manifest_sha256,
                "compatibility_status": c.compatibility_status,
                "cmap_coverage_passed": c.cmap_coverage_passed,
                "missing_codepoints_count": c.missing_codepoints_count,
                "distribution_eligible": c.distribution_eligible,
            }
            for c in self.font_compatibilities.select_related("font_pack")
            .filter(compatibility_status="compatible")
            .order_by("font_pack__code", "font_pack__version", "font_pack_id")
        ]

    def clean(self) -> None:
        super().clean()
        if not self.is_semantic_unicode:
            if self.is_canonical_copy_text or self.is_searchable_text:
                raise ValidationError(
                    {
                        "encoding_kind": (
                            "Non-semantic page-font-dependent glyph scripts cannot be marked as "
                            "canonical copy text or searchable text."
                        )
                    }
                )
        if self.distribution_eligible and self.source_version_id:
            if not self.source_version.rights_cleared:
                raise ValidationError(
                    {
                        "distribution_eligible": (
                            "Cannot mark ScriptVariant distribution_eligible=True while its "
                            "SourceVersion has rights_cleared=False."
                        )
                    }
                )
        if self.import_batch_id and self.source_version_id:
            if self.import_batch.source_version_id != self.source_version_id:
                raise ValidationError(
                    {"import_batch": "import_batch must reference the same SourceVersion."}
                )

    def save(self, *args, **kwargs):
        if not self.is_semantic_unicode and (self.is_canonical_copy_text or self.is_searchable_text):
            raise ValidationError(
                {"encoding_kind": "Non-semantic page-font-dependent glyph scripts cannot be copyable or searchable."}
            )
        if self.distribution_eligible and self.source_version_id and not self.source_version.rights_cleared:
            raise ValidationError(
                {"distribution_eligible": "SourceVersion must have rights_cleared=True before distribution eligibility."}
            )
        if not self._state.adding and self.pk is not None:
            existing = type(self).objects.filter(pk=self.pk).first()
            if existing is not None and existing.is_immutable():
                for field_name in self.IMMUTABLE_WHEN_VALIDATED_FIELDS:
                    if getattr(existing, field_name) != getattr(self, field_name):
                        raise ImmutableRecordError(
                            f"ScriptVariant.{field_name} is immutable once validated or pinned "
                            f"(attempted change on '{existing}')."
                        )
        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        if self.is_immutable():
            raise ImmutableRecordError(
                f"Cannot delete validated or release-pinned ScriptVariant '{self}'."
            )
        return super().delete(*args, **kwargs)


class ScriptFontCompatibility(models.Model):
    """Exact versioned compatibility record between a ScriptVariant and an AssetPack font binary.

    Explicitly separates font cmap coverage, Arabic shaping verification, rendering quality notes,
    script/font compatibility, and redistribution eligibility.
    """

    STATUSES = [
        ("compatible", "Compatible (0 Missing Cmap Codepoints)"),
        ("incompatible", "Incompatible (Missing Codepoints)"),
        ("unchecked", "Unchecked"),
    ]
    RENDERING_STATUSES = [
        ("unverified", "Unverified (Cmap Only — Shaping Not Proven)"),
        ("prototype_verified", "Prototype Verified (Research Milestone)"),
        ("not_applicable", "Not Applicable"),
    ]

    id = models.BigAutoField(primary_key=True)
    script_variant = models.ForeignKey(
        ScriptVariant,
        on_delete=models.PROTECT,
        related_name="font_compatibilities",
    )
    font_pack = models.ForeignKey(
        AssetPack,
        on_delete=models.PROTECT,
        related_name="script_compatibilities",
    )
    compatibility_status = models.CharField(
        max_length=16,
        choices=STATUSES,
        default="unchecked",
        db_index=True,
    )
    cmap_coverage_passed = models.BooleanField(default=False)
    unique_codepoints_checked = models.PositiveIntegerField(default=0)
    missing_codepoints_count = models.PositiveIntegerField(default=0)
    missing_codepoints_json = models.JSONField(default=list, blank=True)
    pages_checked = models.PositiveSmallIntegerField(default=0)
    layout_source_version = models.ForeignKey(
        SourceVersion,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="font_compatibility_checks",
    )
    shaping_verified = models.BooleanField(
        default=False,
        help_text="Explicitly distinct from cmap coverage; zero missing codepoints does not prove Arabic shaping.",
    )
    rendering_quality_status = models.CharField(
        max_length=24,
        choices=RENDERING_STATUSES,
        default="unverified",
    )
    rendering_notes = models.TextField(blank=True, default="")
    distribution_eligible = models.BooleanField(default=False, db_index=True)
    verified_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    objects = ScriptFontCompatibilityQuerySet.as_manager()

    class Meta:
        ordering = ["script_variant_id", "font_pack_id"]
        verbose_name = "Script-Font Compatibility"
        verbose_name_plural = "Script-Font Compatibilities"
        constraints = [
            UniqueConstraint(fields=["script_variant", "font_pack"], name="uq_script_font_compat"),
            CheckConstraint(
                condition=(
                    ~Q(compatibility_status="compatible")
                    | (Q(cmap_coverage_passed=True) & Q(missing_codepoints_count=0))
                ),
                name="ck_script_font_compat_zero_missing",
            ),
            CheckConstraint(
                condition=Q(distribution_eligible=False) | Q(compatibility_status="compatible"),
                name="ck_script_font_dist_requires_compat",
            ),
        ]

    def __str__(self) -> str:
        return f"{self.script_variant} <-> {self.font_pack} [{self.compatibility_status}]"

    def _assert_not_pinned_locked(self, operation: str) -> None:
        if self.pk is not None and ScriptFontCompatibility.objects.filter(pk=self.pk)._has_locked():
            raise ImmutableRecordError(
                f"Cannot {operation} ScriptFontCompatibility '{self}' pinned by a locked ContentRelease."
            )

    def clean(self) -> None:
        super().clean()
        if self.font_pack_id and self.font_pack.asset_kind != "font_binary":
            raise ValidationError({"font_pack": "Compatible AssetPack must have asset_kind='font_binary'."})
        if self.distribution_eligible:
            if self.compatibility_status != "compatible":
                raise ValidationError(
                    {"distribution_eligible": "distribution_eligible requires compatibility_status='compatible'."}
                )
            if self.script_variant_id and not self.script_variant.distribution_eligible:
                raise ValidationError(
                    {"distribution_eligible": "ScriptVariant is not eligible for public distribution."}
                )
            if self.font_pack_id and not self.font_pack.distribution_approved:
                raise ValidationError(
                    {"distribution_eligible": "Font AssetPack is not approved for public distribution."}
                )

    def save(self, *args, **kwargs):
        self._assert_not_pinned_locked("modify")
        self.clean()
        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        self._assert_not_pinned_locked("delete")
        return super().delete(*args, **kwargs)


class TokenScriptText(models.Model):
    """Exact source-backed script string per canonical QuranToken and ScriptVariant version.

    Never auto-normalized (NFC/NFKC forbidden) and never truncated.
    Measured maximum length across all four QUL WBW scripts is 22 characters (43 UTF-8 bytes);
    max_length=64 provides nearly 3x headroom while remaining compact and index-friendly.
    """

    MAX_TEXT_LENGTH = 64

    id = models.BigAutoField(primary_key=True)
    script_variant = models.ForeignKey(
        ScriptVariant,
        on_delete=models.PROTECT,
        related_name="token_texts",
    )
    token = models.ForeignKey(
        QuranToken,
        on_delete=models.PROTECT,
        related_name="script_texts",
    )
    text_raw = models.CharField(max_length=MAX_TEXT_LENGTH)

    objects = TokenScriptTextQuerySet.as_manager()

    class Meta:
        ordering = ["script_variant_id", "token_id"]
        verbose_name = "Token Script Text"
        verbose_name_plural = "Token Script Texts"
        constraints = [
            UniqueConstraint(
                fields=["script_variant", "token"],
                name="uq_token_script_variant_token",
            ),
            CheckConstraint(condition=~Q(text_raw=""), name="ck_token_script_text_nonempty"),
        ]
        indexes = [
            Index(fields=["script_variant", "token"], name="idx_tst_script_token"),
            Index(fields=["token", "script_variant"], name="idx_tst_token_script"),
        ]

    def __str__(self) -> str:
        return f"{self.script_variant.code}@{self.script_variant.version} [{self.token.location}]"

    def clean(self) -> None:
        super().clean()
        if not self.text_raw:
            raise ValidationError({"text_raw": "TokenScriptText.text_raw cannot be empty."})
        if len(self.text_raw) > self.MAX_TEXT_LENGTH:
            raise ValidationError(
                {"text_raw": f"text_raw length ({len(self.text_raw)}) exceeds {self.MAX_TEXT_LENGTH}."}
            )
        if self.token_id and self.script_variant_id:
            if self.token.corpus_id != self.script_variant.corpus_id:
                raise ValidationError(
                    {"token": "QuranToken and ScriptVariant must belong to the same QuranCorpus."}
                )

    def save(self, *args, **kwargs):
        self.clean()
        if not self._state.adding and self.pk is not None:
            if self.script_variant.is_immutable():
                raise ImmutableRecordError(
                    f"Cannot modify TokenScriptText pk={self.pk} on immutable ScriptVariant '{self.script_variant}'."
                )
        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        if self.script_variant_id and self.script_variant.is_immutable():
            raise ImmutableRecordError(
                f"Cannot delete TokenScriptText pk={self.pk} on immutable ScriptVariant '{self.script_variant}'."
            )
        return super().delete(*args, **kwargs)


class SearchProfileVersion(models.Model):
    """Immutable versioned build of derived Ayah search representations.

    Binds an explicit normalization algorithm version and input ScriptVariant (plus optional
    legacy compatibility fingerprint) so search algorithm updates or script upgrades create
    coexisting, reproducible profile versions without overwriting prior versions.
    """

    VALIDATION_STATES = [
        ("staged", "Staged"),
        ("validated", "Validated"),
        ("failed", "Failed"),
    ]
    IMMUTABLE_WHEN_VALIDATED_FIELDS = (
        "corpus_id",
        "code",
        "version",
        "algorithm_version",
        "source_script_variant_id",
        "includes_legacy_compat",
        "legacy_source_sha256",
        "normalization_config_json",
        "ayah_count",
        "profile_sha256",
    )

    id = models.BigAutoField(primary_key=True)
    corpus = models.ForeignKey(QuranCorpus, on_delete=models.PROTECT, related_name="search_profile_versions")
    code = models.SlugField(max_length=48, db_index=True)
    version = models.CharField(max_length=64)
    algorithm_version = models.CharField(max_length=32, default="norm-v1")
    source_script_variant = models.ForeignKey(
        ScriptVariant,
        on_delete=models.PROTECT,
        related_name="search_profile_versions",
    )
    includes_legacy_compat = models.BooleanField(default=False)
    legacy_source_sha256 = models.CharField(max_length=64, blank=True, default="")
    normalization_config_json = models.JSONField(default=dict, blank=True)
    ayah_count = models.PositiveIntegerField(default=0)
    profile_sha256 = models.CharField(max_length=64, blank=True, default="")
    validation_status = models.CharField(
        max_length=16,
        choices=VALIDATION_STATES,
        default="staged",
        db_index=True,
    )
    is_active = models.BooleanField(default=False, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)

    objects = SearchProfileVersionQuerySet.as_manager()

    class Meta:
        ordering = ["corpus_id", "code", "-created_at", "id"]
        verbose_name = "Search Profile Version"
        verbose_name_plural = "Search Profile Versions"
        constraints = [
            UniqueConstraint(
                fields=["corpus", "code", "version"],
                name="uq_search_profile_ver_corpus_code_ver",
            ),
            UniqueConstraint(
                fields=["corpus", "code"],
                condition=Q(is_active=True),
                name="uq_search_profile_single_active",
            ),
            CheckConstraint(
                condition=~Q(version="") & ~Q(algorithm_version=""),
                name="ck_search_profile_ver_nonempty",
            ),
            CheckConstraint(
                condition=~Q(validation_status="validated") | (~Q(profile_sha256="") & Q(ayah_count__gte=1)),
                name="ck_search_profile_validated_has_digest",
            ),
        ]

    def __str__(self) -> str:
        return f"{self.code}@{self.version} [{self.algorithm_version}]"

    def is_pinned_in_locked_release(self) -> bool:
        if self.pk is None:
            return False
        return self.release_pins.filter(release__status__in=ContentRelease.LOCKED_STATUSES).exists()

    def is_immutable(self) -> bool:
        return self.validation_status == "validated" or self.is_pinned_in_locked_release()

    def clean(self) -> None:
        super().clean()
        if self.source_script_variant_id and self.corpus_id:
            if self.source_script_variant.corpus_id != self.corpus_id:
                raise ValidationError(
                    {"source_script_variant": "source_script_variant must belong to the same QuranCorpus."}
                )
            if not self.source_script_variant.is_semantic_unicode or not self.source_script_variant.is_searchable_text:
                raise ValidationError(
                    {
                        "source_script_variant": (
                            "Non-semantic page-font-dependent glyph scripts (e.g. QPC V2) or non-searchable "
                            "scripts cannot power search profiles."
                        )
                    }
                )

    def save(self, *args, **kwargs):
        self.clean()
        if not self._state.adding and self.pk is not None:
            existing = type(self).objects.filter(pk=self.pk).first()
            if existing is not None and existing.is_immutable():
                for field_name in self.IMMUTABLE_WHEN_VALIDATED_FIELDS:
                    if getattr(existing, field_name) != getattr(self, field_name):
                        raise ImmutableRecordError(
                            f"SearchProfileVersion.{field_name} is immutable once validated or pinned "
                            f"(attempted change on '{existing}')."
                        )
        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        if self.is_immutable():
            raise ImmutableRecordError(
                f"Cannot delete validated or release-pinned SearchProfileVersion '{self}'."
            )
        return super().delete(*args, **kwargs)


class AyahSearchProfile(models.Model):
    """Derived search-only representations per canonical Ayah and SearchProfileVersion.

    NEVER authoritative for Quran display text. Legacy compatibility fields exist strictly to
    preserve 340/340 parity with existing Fathaker Django/client search during migration.
    """

    id = models.BigAutoField(primary_key=True)
    profile_version = models.ForeignKey(
        SearchProfileVersion,
        on_delete=models.PROTECT,
        related_name="ayah_profiles",
    )
    ayah = models.ForeignKey(
        Ayah,
        on_delete=models.PROTECT,
        related_name="search_profiles",
    )
    # Legacy-compatible search strings (Imlaei; search compatibility ONLY)
    legacy_display_text = models.TextField(blank=True, default="")
    legacy_plain_text = models.TextField(blank=True, default="")
    # Canonical Uthmani-derived search strings (derived from SearchProfileVersion.source_script_variant)
    uthmani_words_text = models.TextField()
    uthmani_no_tashkeel = models.TextField()
    uthmani_folded = models.TextField()
    derived_sha256 = models.CharField(max_length=64)

    objects = AyahSearchProfileQuerySet.as_manager()

    class Meta:
        ordering = ["profile_version_id", "ayah_id"]
        verbose_name = "Ayah Search Profile"
        verbose_name_plural = "Ayah Search Profiles"
        constraints = [
            UniqueConstraint(
                fields=["profile_version", "ayah"],
                name="uq_ayah_search_profile_ver_ayah",
            ),
            CheckConstraint(
                condition=(
                    ~Q(uthmani_words_text="")
                    & ~Q(uthmani_no_tashkeel="")
                    & ~Q(uthmani_folded="")
                    & ~Q(derived_sha256="")
                ),
                name="ck_ayah_search_profile_nonempty",
            ),
        ]
        indexes = [
            Index(fields=["profile_version", "ayah"], name="idx_asp_ver_ayah"),
        ]

    def __str__(self) -> str:
        return f"{self.ayah.verse_key} [{self.profile_version}]"

    def clean(self) -> None:
        super().clean()
        if self.ayah_id and self.profile_version_id:
            if self.ayah.corpus_id != self.profile_version.corpus_id:
                raise ValidationError(
                    {"ayah": "Ayah and SearchProfileVersion must belong to the same QuranCorpus."}
                )

    def save(self, *args, **kwargs):
        self.clean()
        if not self._state.adding and self.pk is not None and self.profile_version.is_immutable():
            raise ImmutableRecordError(
                f"Cannot modify AyahSearchProfile pk={self.pk} on immutable '{self.profile_version}'."
            )
        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        if self.profile_version_id and self.profile_version.is_immutable():
            raise ImmutableRecordError(
                f"Cannot delete AyahSearchProfile pk={self.pk} on immutable '{self.profile_version}'."
            )
        return super().delete(*args, **kwargs)


class ContentReleaseScriptVariant(_LockedReleasePinMixin, models.Model):
    """Explicit frozen ScriptVariant pin (with compatible-font snapshot) for a ContentRelease."""

    id = models.BigAutoField(primary_key=True)
    release = models.ForeignKey(
        ContentRelease,
        on_delete=models.PROTECT,
        related_name="script_variant_pins",
    )
    script_variant = models.ForeignKey(
        ScriptVariant,
        on_delete=models.PROTECT,
        related_name="release_pins",
    )
    script_code = models.SlugField(max_length=48, blank=True, default="")
    pinned_script_version = models.CharField(max_length=64, blank=True, default="")
    pinned_content_sha256 = models.CharField(max_length=64, blank=True, default="")
    pinned_source_archive_sha256 = models.CharField(max_length=64, blank=True, default="")
    pinned_distribution_eligible = models.BooleanField(default=False)
    pinned_compatible_fonts_json = models.JSONField(default=list, blank=True)
    pinned_at = models.DateTimeField(auto_now_add=True)

    objects = LockedReleasePinQuerySet.as_manager()

    class Meta:
        ordering = ["release_id", "script_code"]
        verbose_name = "Release Script Variant Pin"
        verbose_name_plural = "Release Script Variant Pins"
        constraints = [
            UniqueConstraint(
                fields=["release", "script_code"],
                name="uq_release_one_version_per_script",
            ),
            UniqueConstraint(
                fields=["release", "script_variant"],
                name="uq_release_script_variant_pin",
            ),
        ]

    def __str__(self) -> str:
        return f"{self.release.release_id} -> {self.script_variant}"

    def clean(self) -> None:
        super().clean()
        if self.release_id and self.script_variant_id:
            if self.release.corpus_id != self.script_variant.corpus_id:
                raise ValidationError(
                    {"script_variant": "ScriptVariant corpus must match ContentRelease corpus."}
                )
        if self.script_variant_id and self.script_code and self.script_code != self.script_variant.code:
            raise ValidationError({"script_code": "script_code must match script_variant.code."})

    def save(self, *args, **kwargs):
        self._assert_release_mutable("modify")
        if self.script_variant_id:
            if not self.script_code:
                self.script_code = self.script_variant.code
            self.clean()
            if self._state.adding:
                if not self.pinned_script_version:
                    self.pinned_script_version = self.script_variant.version
                if not self.pinned_content_sha256:
                    self.pinned_content_sha256 = self.script_variant.content_sha256
                if not self.pinned_source_archive_sha256:
                    self.pinned_source_archive_sha256 = self.script_variant.source_version.archive_sha256
                if "pinned_distribution_eligible" not in kwargs.get("update_fields", ()):
                    self.pinned_distribution_eligible = (
                        self.pinned_distribution_eligible or self.script_variant.distribution_eligible
                    )
                if not self.pinned_compatible_fonts_json:
                    self.pinned_compatible_fonts_json = self.script_variant.snapshot_compatible_fonts()
        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        self._assert_release_mutable("delete")
        return super().delete(*args, **kwargs)


class ContentReleaseSearchProfile(_LockedReleasePinMixin, models.Model):
    """Explicit frozen SearchProfileVersion pin for a ContentRelease."""

    id = models.BigAutoField(primary_key=True)
    release = models.ForeignKey(
        ContentRelease,
        on_delete=models.PROTECT,
        related_name="search_profile_pins",
    )
    search_profile_version = models.ForeignKey(
        SearchProfileVersion,
        on_delete=models.PROTECT,
        related_name="release_pins",
    )
    profile_code = models.SlugField(max_length=48, blank=True, default="")
    pinned_version = models.CharField(max_length=64, blank=True, default="")
    pinned_algorithm_version = models.CharField(max_length=32, blank=True, default="")
    pinned_profile_sha256 = models.CharField(max_length=64, blank=True, default="")
    pinned_script_content_sha256 = models.CharField(max_length=64, blank=True, default="")
    pinned_at = models.DateTimeField(auto_now_add=True)

    objects = LockedReleasePinQuerySet.as_manager()

    class Meta:
        ordering = ["release_id", "profile_code"]
        verbose_name = "Release Search Profile Pin"
        verbose_name_plural = "Release Search Profile Pins"
        constraints = [
            UniqueConstraint(
                fields=["release", "profile_code"],
                name="uq_release_one_version_per_search_profile",
            ),
            UniqueConstraint(
                fields=["release", "search_profile_version"],
                name="uq_release_search_profile_pin",
            ),
        ]

    def __str__(self) -> str:
        return f"{self.release.release_id} -> {self.search_profile_version}"

    def clean(self) -> None:
        super().clean()
        if self.release_id and self.search_profile_version_id:
            if self.release.corpus_id != self.search_profile_version.corpus_id:
                raise ValidationError(
                    {"search_profile_version": "SearchProfileVersion corpus must match ContentRelease corpus."}
                )
        if (
            self.search_profile_version_id
            and self.profile_code
            and self.profile_code != self.search_profile_version.code
        ):
            raise ValidationError({"profile_code": "profile_code must match search_profile_version.code."})

    def save(self, *args, **kwargs):
        self._assert_release_mutable("modify")
        if self.search_profile_version_id:
            if not self.profile_code:
                self.profile_code = self.search_profile_version.code
            self.clean()
            if self._state.adding:
                if not self.pinned_version:
                    self.pinned_version = self.search_profile_version.version
                if not self.pinned_algorithm_version:
                    self.pinned_algorithm_version = self.search_profile_version.algorithm_version
                if not self.pinned_profile_sha256:
                    self.pinned_profile_sha256 = self.search_profile_version.profile_sha256
                if not self.pinned_script_content_sha256:
                    self.pinned_script_content_sha256 = (
                        self.search_profile_version.source_script_variant.content_sha256
                    )
        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        self._assert_release_mutable("delete")
        return super().delete(*args, **kwargs)


# =====================================================================
# E. PHASE 3 — MUTASHABIHAT RECONSTRUCTION & RELEASE PINNING
# =====================================================================


class MutashabihatPhraseQuerySet(models.QuerySet):
    """Blocks bulk provenance tampering, unguarded approvals, and destructive deletes."""

    IMMUTABLE_KEYS = frozenset({
        "corpus",
        "corpus_id",
        "source_version",
        "source_version_id",
        "import_batch",
        "import_batch_id",
        "raw_source_record",
        "raw_source_record_id",
        "external_phrase_id",
        "source_ayah",
        "source_ayah_id",
        "original_source_word_from",
        "original_source_word_to",
        "upstream_declared_surahs",
        "upstream_declared_ayahs",
        "upstream_declared_count",
    })
    GUARDED_REVIEW_KEYS = frozenset({
        "review_status",
        "source_word_from",
        "source_word_to",
        "source_start_token",
        "source_start_token_id",
        "source_end_token",
        "source_end_token_id",
        "source_range_valid",
    })

    def update(self, **kwargs):
        blocked = self.IMMUTABLE_KEYS.intersection(kwargs.keys())
        if blocked:
            cols = ", ".join(sorted(blocked))
            raise ImmutableRecordError(
                f"MutashabihatPhrase provenance field(s) ({cols}) are immutable and cannot be bulk-updated."
            )
        if (
            kwargs.get("review_status") == "approved"
            or "approval_source" in kwargs
            or (
                self.GUARDED_REVIEW_KEYS.intersection(kwargs.keys())
                and "review_status" in kwargs
            )
        ):
            raise ImmutableRecordError(
                "MutashabihatPhrase editorial status/approval provenance/range changes cannot bypass validation "
                "via bulk update; use editorial workflow services."
            )
        return super().update(**kwargs)

    def bulk_update(self, objs, fields, batch_size=None):
        blocked = self.IMMUTABLE_KEYS.intersection(fields)
        if blocked:
            cols = ", ".join(sorted(blocked))
            raise ImmutableRecordError(
                f"MutashabihatPhrase provenance field(s) ({cols}) are immutable and cannot be bulk-updated."
            )
        if "review_status" in fields or "approval_source" in fields:
            raise ImmutableRecordError(
                "MutashabihatPhrase.review_status and approval_source cannot be changed via bulk_update; "
                "use editorial services."
            )
        return super().bulk_update(objs, fields, batch_size=batch_size)

    def delete(self):
        raise ImmutableRecordError(
            "MutashabihatPhrase records preserve versioned source provenance and cannot be deleted; "
            "use editorial rejection/exclusion/supersession."
        )


class MutashabihatOccurrenceQuerySet(models.QuerySet):
    """Blocks bulk provenance tampering, unguarded approvals, and destructive deletes."""

    IMMUTABLE_KEYS = frozenset({
        "corpus",
        "corpus_id",
        "source_version",
        "source_version_id",
        "phrase",
        "phrase_id",
        "ayah",
        "ayah_id",
        "raw_source_record",
        "raw_source_record_id",
        "raw_sequence_index",
        "is_editorial_addition",
        "original_word_from",
        "original_word_to",
    })

    def update(self, **kwargs):
        blocked = self.IMMUTABLE_KEYS.intersection(kwargs.keys())
        if blocked:
            cols = ", ".join(sorted(blocked))
            raise ImmutableRecordError(
                f"MutashabihatOccurrence provenance field(s) ({cols}) are immutable and cannot be bulk-updated."
            )
        if (
            kwargs.get("review_status") == "approved"
            or "approval_source" in kwargs
            or ("range_valid" in kwargs and kwargs.get("range_valid") is True)
        ):
            raise ImmutableRecordError(
                "MutashabihatOccurrence editorial approvals, approval provenance, and range validity cannot bypass "
                "validation via bulk update; use editorial workflow services."
            )
        return super().update(**kwargs)

    def bulk_update(self, objs, fields, batch_size=None):
        blocked = self.IMMUTABLE_KEYS.intersection(fields)
        if blocked:
            cols = ", ".join(sorted(blocked))
            raise ImmutableRecordError(
                f"MutashabihatOccurrence provenance field(s) ({cols}) are immutable and cannot be bulk-updated."
            )
        if "review_status" in fields or "range_valid" in fields or "approval_source" in fields:
            raise ImmutableRecordError(
                "MutashabihatOccurrence.review_status, approval_source, and range_valid cannot be modified "
                "via bulk_update; use editorial services."
            )
        return super().bulk_update(objs, fields, batch_size=batch_size)

    def delete(self):
        raise ImmutableRecordError(
            "MutashabihatOccurrence records preserve versioned source provenance and cannot be deleted; "
            "use editorial rejection/exclusion/supersession."
        )


class MutashabihatPhrase(models.Model):
    """Source-backed Mutashabihat phrase group scoped to an immutable SourceVersion.

    Newly imported phrases default to `staged` (or `needs_review` / `blocked` when upstream
    discrepancies or out-of-bounds source ranges exist) and NEVER default to `approved`.
    """

    REVIEW_STATES = [
        ("staged", "Staged (Awaiting Review)"),
        ("needs_review", "Needs Scholarly Review"),
        ("deferred", "Deferred for Further Review"),
        ("approved", "Approved"),
        ("rejected", "Rejected"),
        ("blocked", "Blocked (Structurally Invalid Source Range)"),
        ("superseded", "Superseded"),
    ]
    APPROVAL_SOURCES = [
        ("unverified", "Unverified / Imported"),
        ("verified_upstream", "Verified Upstream Scholarly Approval"),
        ("local_editorial", "Local Editorial / Scholarly Approval"),
    ]
    APPROVED_PROVENANCE_SOURCES = frozenset({"verified_upstream", "local_editorial"})
    IMMUTABLE_PROVENANCE_FIELDS = (
        "corpus_id",
        "source_version_id",
        "import_batch_id",
        "raw_source_record_id",
        "external_phrase_id",
        "source_ayah_id",
        "original_source_word_from",
        "original_source_word_to",
        "upstream_declared_surahs",
        "upstream_declared_ayahs",
        "upstream_declared_count",
    )

    id = models.BigAutoField(primary_key=True)
    corpus = models.ForeignKey(
        QuranCorpus,
        on_delete=models.PROTECT,
        related_name="mutashabihat_phrases",
    )
    source_version = models.ForeignKey(
        SourceVersion,
        on_delete=models.PROTECT,
        related_name="mutashabihat_phrases",
    )
    import_batch = models.ForeignKey(
        SourceImportBatch,
        on_delete=models.PROTECT,
        related_name="mutashabihat_phrases",
    )
    raw_source_record = models.ForeignKey(
        RawSourceRecord,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="mutashabihat_phrases",
    )
    external_phrase_id = models.PositiveIntegerField(db_index=True)
    source_ayah = models.ForeignKey(
        Ayah,
        on_delete=models.PROTECT,
        related_name="mutashabihat_source_phrases",
    )
    # Verbatim upstream source range (strictly immutable provenance)
    original_source_word_from = models.PositiveSmallIntegerField()
    original_source_word_to = models.PositiveSmallIntegerField()
    # Effective canonical source range (anchored to verified semantic word tokens)
    source_word_from = models.PositiveSmallIntegerField()
    source_word_to = models.PositiveSmallIntegerField()
    source_start_token = models.ForeignKey(
        QuranToken,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="+",
    )
    source_end_token = models.ForeignKey(
        QuranToken,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="+",
    )
    source_range_valid = models.BooleanField(default=False, db_index=True)
    # Declared upstream counters (immutable provenance; never trusted for publication)
    upstream_declared_surahs = models.PositiveSmallIntegerField(null=True, blank=True)
    upstream_declared_ayahs = models.PositiveSmallIntegerField(null=True, blank=True)
    upstream_declared_count = models.PositiveSmallIntegerField(null=True, blank=True)
    # Recomputed actual counters (raw, valid normalized, and approved)
    raw_occurrence_count = models.PositiveSmallIntegerField(default=0)
    normalized_occurrence_count = models.PositiveSmallIntegerField(default=0)
    normalized_ayah_count = models.PositiveSmallIntegerField(default=0)
    normalized_surah_count = models.PositiveSmallIntegerField(default=0)
    approved_occurrence_count = models.PositiveSmallIntegerField(default=0)
    approved_ayah_count = models.PositiveSmallIntegerField(default=0)
    approved_surah_count = models.PositiveSmallIntegerField(default=0)
    # Upstream discrepancy tracking (explicit, non-destructive)
    source_in_exported_occurrences = models.BooleanField(default=True, db_index=True)
    source_in_phrase_verses_index = models.BooleanField(default=True, db_index=True)
    has_source_range_disagreement = models.BooleanField(default=False, db_index=True)
    source_range_disagreement_kind = models.CharField(max_length=48, blank=True, default="", db_index=True)
    has_declared_count_gap = models.BooleanField(default=False, db_index=True)
    declared_count_gap = models.IntegerField(default=0)
    has_duplicate_occurrences = models.BooleanField(default=False, db_index=True)
    anomaly_flags = models.JSONField(default=list, blank=True)
    # Editorial lifecycle & attribution
    review_status = models.CharField(
        max_length=20,
        choices=REVIEW_STATES,
        default="staged",
        db_index=True,
    )
    approval_source = models.CharField(
        max_length=32,
        choices=APPROVAL_SOURCES,
        default="unverified",
        db_index=True,
    )
    reviewed_by = models.CharField(max_length=80, blank=True, default="")
    reviewed_at = models.DateTimeField(null=True, blank=True)
    review_notes = models.TextField(blank=True, default="")
    applied_correction = models.ForeignKey(
        EditorialCorrection,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="applied_mutashabihat_phrases",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    objects = MutashabihatPhraseQuerySet.as_manager()

    class Meta:
        ordering = ["corpus_id", "source_version_id", "external_phrase_id"]
        verbose_name = "Mutashabihat Phrase"
        verbose_name_plural = "Mutashabihat Phrases"
        permissions = [
            ("review_mutashabihat", "Can perform editorial review actions on Mutashabihat phrases"),
            ("approve_mutashabihat", "Can approve Mutashabihat phrases for publication"),
            ("verify_upstream_mutashabihat", "Can record verified upstream scholarly approval provenance"),
            ("view_private_mutashabihat_preview", "Can inspect private-preview staged Mutashabihat relationships"),
        ]
        constraints = [
            UniqueConstraint(
                fields=["corpus", "source_version", "external_phrase_id"],
                name="uq_mut_phrase_corpus_ver_ext",
            ),
            CheckConstraint(
                condition=(
                    Q(original_source_word_from__gte=1)
                    & Q(original_source_word_to__gte=models.F("original_source_word_from"))
                ),
                name="ck_mut_phrase_orig_range",
            ),
            CheckConstraint(
                condition=(
                    Q(source_word_from__gte=1)
                    & Q(source_word_to__gte=models.F("source_word_from"))
                ),
                name="ck_mut_phrase_eff_range",
            ),
            CheckConstraint(
                condition=(
                    Q(source_range_valid=False)
                    | (Q(source_start_token__isnull=False) & Q(source_end_token__isnull=False))
                ),
                name="ck_mut_phrase_valid_requires_tokens",
            ),
            CheckConstraint(
                condition=(
                    ~Q(review_status="approved")
                    | (
                        Q(source_range_valid=True)
                        & Q(source_start_token__isnull=False)
                        & Q(source_end_token__isnull=False)
                        & ~Q(reviewed_by="")
                        & Q(approval_source__in=["verified_upstream", "local_editorial"])
                    )
                ),
                name="ck_mut_phrase_approved_requires_valid_tokens",
            ),
            CheckConstraint(
                condition=(
                    Q(review_status="approved")
                    | Q(approval_source="unverified")
                ),
                name="ck_mut_phrase_unapproved_must_be_unverified",
            ),
        ]
        indexes = [
            Index(fields=["corpus", "source_version", "review_status"], name="idx_mut_phrase_ver_status"),
            Index(fields=["corpus", "source_version", "source_ayah"], name="idx_mut_phrase_ver_src_ayah"),
        ]

    def __str__(self) -> str:
        return (
            f"Phrase #{self.external_phrase_id} "
            f"({self.source_ayah.verse_key} [{self.source_word_from}..{self.source_word_to}]) "
            f"[{self.review_status}]"
        )

    @property
    def public_id(self) -> str:
        return f"{self.corpus.code}:{self.source_version.version_label}:phrase:{self.external_phrase_id}"

    @property
    def editorial_revision_number(self) -> int:
        return self.applied_correction.revision_number if self.applied_correction_id else 0

    @property
    def editorial_revision_id(self) -> str:
        return f"{self.public_id}@rev:{self.editorial_revision_number}"

    @property
    def is_public_eligible(self) -> bool:
        return (
            self.review_status == "approved"
            and self.approval_source in self.APPROVED_PROVENANCE_SOURCES
            and self.source_range_valid
            and self.source_start_token_id is not None
            and self.source_end_token_id is not None
            and self.approved_occurrence_count >= 2
        )

    def clean(self) -> None:
        super().clean()
        if self.source_ayah_id and self.corpus_id and self.source_ayah.corpus_id != self.corpus_id:
            raise ValidationError(
                {"source_ayah": "source_ayah must belong to the same QuranCorpus as the phrase."}
            )
        if self.import_batch_id and self.source_version_id:
            if self.import_batch.source_version_id != self.source_version_id:
                raise ValidationError(
                    {"import_batch": "import_batch must reference the same SourceVersion."}
                )
        if (self.source_start_token_id is None) != (self.source_end_token_id is None):
            raise ValidationError(
                {"source_start_token": "source_start_token and source_end_token must both be set or both null."}
            )
        if self.source_start_token_id and self.source_end_token_id:
            st = self.source_start_token
            et = self.source_end_token
            if st.corpus_id != self.corpus_id or et.corpus_id != self.corpus_id:
                raise ValidationError(
                    {"source_start_token": "Source tokens must belong to the same QuranCorpus."}
                )
            if st.ayah_id != self.source_ayah_id or et.ayah_id != self.source_ayah_id:
                raise ValidationError(
                    {"source_start_token": "Source tokens must belong to source_ayah."}
                )
            if st.token_kind != "word" or et.token_kind != "word":
                raise ValidationError(
                    {"source_end_token": "Ayah end-marker tokens are excluded from semantic phrase ranges."}
                )
            if st.position_in_ayah != self.source_word_from or et.position_in_ayah != self.source_word_to:
                raise ValidationError(
                    {
                        "source_word_from": (
                            f"Source token positions ({st.position_in_ayah}..{et.position_in_ayah}) "
                            f"do not match range ({self.source_word_from}..{self.source_word_to})."
                        )
                    }
                )
            if st.position_in_ayah > et.position_in_ayah or st.global_token_index > et.global_token_index:
                raise ValidationError(
                    {"source_word_to": "source_start_token cannot follow source_end_token."}
                )
            if et.position_in_ayah > self.source_ayah.semantic_words_count:
                raise ValidationError(
                    {"source_word_to": "source_word_to exceeds source_ayah.semantic_words_count."}
                )
        elif self.source_range_valid:
            raise ValidationError(
                {"source_range_valid": "source_range_valid=True requires verified start and end tokens."}
            )
        if self.review_status == "approved":
            if not self.source_range_valid or not self.source_start_token_id or not self.source_end_token_id:
                raise ValidationError(
                    {"review_status": "Cannot approve a MutashabihatPhrase without a valid canonical token range."}
                )
            if not (self.reviewed_by or "").strip():
                raise ValidationError(
                    {"reviewed_by": "Explicit reviewer attribution (reviewed_by) is required to approve a phrase."}
                )
            if self.approval_source not in self.APPROVED_PROVENANCE_SOURCES:
                raise ValidationError(
                    {"approval_source": "Approved phrases must declare verified_upstream or local_editorial approval_source."}
                )
        elif self.approval_source != "unverified":
            raise ValidationError(
                {"approval_source": "Non-approved phrases must have approval_source='unverified'."}
            )

    def save(self, *args, **kwargs):
        self.clean()
        if not self._state.adding and self.pk is not None:
            existing = type(self).objects.filter(pk=self.pk).first()
            if existing is not None:
                for field_name in self.IMMUTABLE_PROVENANCE_FIELDS:
                    if getattr(existing, field_name) != getattr(self, field_name):
                        raise ImmutableRecordError(
                            f"MutashabihatPhrase.{field_name} is immutable provenance (pk={self.pk})."
                        )
        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise ImmutableRecordError(
            f"MutashabihatPhrase pk={self.pk} preserves source provenance and cannot be deleted."
        )


class MutashabihatOccurrence(models.Model):
    """Canonical token-anchored Mutashabihat occurrence within an Ayah.

    Preserves multiple distinct occurrences within the same ayah, overlapping phrase
    relationships, and raw duplicate/invalid records cleanly segregated from publishable indexes.
    """

    REVIEW_STATES = [
        ("staged", "Staged (Awaiting Review)"),
        ("needs_review", "Needs Scholarly Review"),
        ("deferred", "Deferred for Further Review"),
        ("approved", "Approved"),
        ("rejected", "Rejected"),
        ("excluded", "Excluded"),
        ("duplicate_quarantined", "Quarantined (Exact Duplicate)"),
        ("blocked", "Blocked (Structurally Invalid Range)"),
        ("superseded", "Superseded"),
    ]
    APPROVAL_SOURCES = [
        ("unverified", "Unverified / Imported"),
        ("verified_upstream", "Verified Upstream Scholarly Approval"),
        ("local_editorial", "Local Editorial / Scholarly Approval"),
    ]
    APPROVED_PROVENANCE_SOURCES = frozenset({"verified_upstream", "local_editorial"})
    MATCH_KINDS = [
        ("exact_uthmani", "Exact Uthmani Match"),
        ("exact_consonantal", "Exact Consonantal Match"),
        ("lexical_variation", "Lexical Variation (Valid Overlap)"),
        ("morphological_variation", "Likely Morphological / Pronoun Variation (Review)"),
        ("ambiguous_zero_overlap", "Ambiguous Zero Lexical Overlap (Review)"),
        ("exact_duplicate", "Exact Duplicate Upstream Record"),
        ("invalid_range", "Invalid Upstream Range (Quarantined)"),
        ("source_unvalidated", "Source Range Invalid — Text Uncompared"),
    ]
    IMMUTABLE_PROVENANCE_FIELDS = (
        "corpus_id",
        "source_version_id",
        "phrase_id",
        "ayah_id",
        "raw_source_record_id",
        "raw_sequence_index",
        "is_editorial_addition",
        "original_word_from",
        "original_word_to",
    )

    id = models.BigAutoField(primary_key=True)
    corpus = models.ForeignKey(
        QuranCorpus,
        on_delete=models.PROTECT,
        related_name="mutashabihat_occurrences",
    )
    source_version = models.ForeignKey(
        SourceVersion,
        on_delete=models.PROTECT,
        related_name="mutashabihat_occurrences",
    )
    phrase = models.ForeignKey(
        MutashabihatPhrase,
        on_delete=models.PROTECT,
        related_name="occurrences",
    )
    ayah = models.ForeignKey(
        Ayah,
        on_delete=models.PROTECT,
        related_name="mutashabihat_occurrences",
    )
    raw_source_record = models.ForeignKey(
        RawSourceRecord,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="mutashabihat_occurrences",
    )
    raw_sequence_index = models.PositiveSmallIntegerField(default=0)
    is_editorial_addition = models.BooleanField(default=False)
    # Verbatim upstream occurrence range (strictly immutable provenance)
    original_word_from = models.PositiveSmallIntegerField()
    original_word_to = models.PositiveSmallIntegerField()
    # Effective canonical occurrence range (anchored to verified semantic word tokens)
    word_from = models.PositiveSmallIntegerField()
    word_to = models.PositiveSmallIntegerField()
    start_token = models.ForeignKey(
        QuranToken,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="+",
    )
    end_token = models.ForeignKey(
        QuranToken,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="+",
    )
    start_global_token_index = models.PositiveIntegerField(null=True, blank=True, db_index=True)
    end_global_token_index = models.PositiveIntegerField(null=True, blank=True, db_index=True)
    range_valid = models.BooleanField(default=False, db_index=True)
    # Relationship semantics & research observations (NOT scholarly approval!)
    is_source_ayah = models.BooleanField(default=False, db_index=True)
    matches_source_range = models.BooleanField(default=False)
    is_exact_duplicate = models.BooleanField(default=False, db_index=True)
    duplicate_of = models.ForeignKey(
        "self",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="duplicate_records",
    )
    match_kind = models.CharField(
        max_length=32,
        choices=MATCH_KINDS,
        default="ambiguous_zero_overlap",
        db_index=True,
    )
    jaccard_word_overlap = models.FloatField(null=True, blank=True)
    anomaly_flags = models.JSONField(default=list, blank=True)
    # Editorial lifecycle & attribution
    review_status = models.CharField(
        max_length=24,
        choices=REVIEW_STATES,
        default="staged",
        db_index=True,
    )
    approval_source = models.CharField(
        max_length=32,
        choices=APPROVAL_SOURCES,
        default="unverified",
        db_index=True,
    )
    reviewed_by = models.CharField(max_length=80, blank=True, default="")
    reviewed_at = models.DateTimeField(null=True, blank=True)
    review_notes = models.TextField(blank=True, default="")
    applied_correction = models.ForeignKey(
        EditorialCorrection,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="applied_mutashabihat_occurrences",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    objects = MutashabihatOccurrenceQuerySet.as_manager()

    class Meta:
        ordering = ["phrase_id", "ayah__number_in_corpus", "word_from", "word_to", "raw_sequence_index"]
        verbose_name = "Mutashabihat Occurrence"
        verbose_name_plural = "Mutashabihat Occurrences"
        permissions = [
            ("review_mutashabihat_occurrence", "Can perform editorial review actions on Mutashabihat occurrences"),
            ("approve_mutashabihat_occurrence", "Can approve Mutashabihat occurrences for publication"),
        ]
        constraints = [
            UniqueConstraint(
                fields=["phrase", "ayah", "raw_sequence_index"],
                condition=Q(is_editorial_addition=False),
                name="uq_mut_occ_raw_entry",
            ),
            UniqueConstraint(
                fields=["phrase", "ayah", "word_from", "word_to"],
                condition=Q(is_exact_duplicate=False) & ~Q(review_status__in=["rejected", "excluded", "duplicate_quarantined", "superseded"]),
                name="uq_mut_occ_active_distinct_range",
            ),
            CheckConstraint(
                condition=Q(original_word_from__gte=1) & Q(original_word_to__gte=models.F("original_word_from")),
                name="ck_mut_occ_orig_range",
            ),
            CheckConstraint(
                condition=Q(word_from__gte=1) & Q(word_to__gte=models.F("word_from")),
                name="ck_mut_occ_eff_range",
            ),
            CheckConstraint(
                condition=(
                    Q(range_valid=False)
                    | (
                        Q(start_token__isnull=False)
                        & Q(end_token__isnull=False)
                        & Q(start_global_token_index__isnull=False)
                        & Q(end_global_token_index__isnull=False)
                        & Q(end_global_token_index__gte=models.F("start_global_token_index"))
                    )
                ),
                name="ck_mut_occ_valid_requires_tokens",
            ),
            CheckConstraint(
                condition=(
                    ~Q(review_status="approved")
                    | (
                        Q(range_valid=True)
                        & Q(is_exact_duplicate=False)
                        & Q(start_token__isnull=False)
                        & Q(end_token__isnull=False)
                        & ~Q(reviewed_by="")
                        & Q(approval_source__in=["verified_upstream", "local_editorial"])
                    )
                ),
                name="ck_mut_occ_approved_requires_valid_tokens",
            ),
            CheckConstraint(
                condition=(
                    Q(review_status="approved")
                    | Q(approval_source="unverified")
                ),
                name="ck_mut_occ_unapproved_must_be_unverified",
            ),
        ]
        indexes = [
            Index(fields=["corpus", "source_version", "ayah", "review_status"], name="idx_mut_occ_ver_ayah_status"),
            Index(fields=["phrase", "review_status", "ayah"], name="idx_mut_occ_phrase_status_ayah"),
            Index(
                fields=["corpus", "source_version", "start_global_token_index", "end_global_token_index"],
                name="idx_mut_occ_ver_global_span",
            ),
            Index(fields=["ayah", "word_from", "word_to"], name="idx_mut_occ_ayah_word_span"),
        ]

    def __str__(self) -> str:
        dup = " [DUP]" if self.is_exact_duplicate else ""
        return (
            f"Phrase #{self.phrase.external_phrase_id} @ {self.ayah.verse_key} "
            f"[{self.word_from}..{self.word_to}]{dup} [{self.review_status}]"
        )

    @property
    def stable_occurrence_id(self) -> str:
        """Strictly immutable source/editorial occurrence identity independent of effective range & DB PKs."""
        origin = "ed" if self.is_editorial_addition else "raw"
        return (
            f"{self.corpus.code}:{self.source_version.version_label}:"
            f"phrase:{self.phrase.external_phrase_id}:occ:{self.ayah.verse_key}:"
            f"{origin}:{self.raw_sequence_index}:{self.original_word_from}-{self.original_word_to}"
        )

    @property
    def public_id(self) -> str:
        """Stable public occurrence identifier (never changes when effective word range is corrected)."""
        return self.stable_occurrence_id

    @property
    def raw_duplicate_id(self) -> str | None:
        """Explicit raw duplicate identity linking a duplicate row to its primary immutable source occurrence."""
        if not self.is_exact_duplicate:
            return None
        if self.duplicate_of_id:
            return f"{self.stable_occurrence_id}::dup_of::{self.duplicate_of.stable_occurrence_id}"
        return f"{self.stable_occurrence_id}::dup_unlinked"

    @property
    def effective_range_id(self) -> str:
        """Current effective canonical range descriptor (distinct from immutable occurrence identity)."""
        return f"{self.ayah.verse_key}:{self.word_from}-{self.word_to}"

    @property
    def editorial_revision_number(self) -> int:
        return self.applied_correction.revision_number if self.applied_correction_id else 0

    @property
    def editorial_revision_id(self) -> str:
        return f"{self.stable_occurrence_id}@rev:{self.editorial_revision_number}"

    def published_occurrence_id(self, release_id: str) -> str:
        return f"{release_id}::{self.editorial_revision_id}"

    @property
    def is_private_preview_eligible(self) -> bool:
        return (
            self.range_valid
            and not self.is_exact_duplicate
            and self.review_status not in {"rejected", "excluded", "duplicate_quarantined", "blocked", "superseded"}
            and self.start_token_id is not None
            and self.end_token_id is not None
        )

    @property
    def is_public_eligible(self) -> bool:
        return (
            self.review_status == "approved"
            and self.approval_source in self.APPROVED_PROVENANCE_SOURCES
            and self.range_valid
            and not self.is_exact_duplicate
            and self.start_token_id is not None
            and self.end_token_id is not None
            and self.phrase.is_public_eligible
        )

    def clean(self) -> None:
        super().clean()
        if self.phrase_id:
            if self.corpus_id and self.phrase.corpus_id != self.corpus_id:
                raise ValidationError({"phrase": "Occurrence corpus must match phrase.corpus."})
            if self.source_version_id and self.phrase.source_version_id != self.source_version_id:
                raise ValidationError({"phrase": "Occurrence source_version must match phrase.source_version."})
        if self.ayah_id and self.corpus_id and self.ayah.corpus_id != self.corpus_id:
            raise ValidationError({"ayah": "Occurrence ayah must belong to the same QuranCorpus."})
        if (self.start_token_id is None) != (self.end_token_id is None):
            raise ValidationError(
                {"start_token": "start_token and end_token must both be set or both null."}
            )
        if self.start_token_id and self.end_token_id:
            st = self.start_token
            et = self.end_token
            if st.corpus_id != self.corpus_id or et.corpus_id != self.corpus_id:
                raise ValidationError({"start_token": "Occurrence tokens must belong to the same QuranCorpus."})
            if st.ayah_id != self.ayah_id or et.ayah_id != self.ayah_id:
                raise ValidationError({"start_token": "Occurrence tokens must belong to occurrence ayah."})
            if st.token_kind != "word" or et.token_kind != "word":
                raise ValidationError(
                    {"end_token": "Ayah end-marker tokens are excluded from semantic Mutashabihat ranges."}
                )
            if st.position_in_ayah != self.word_from or et.position_in_ayah != self.word_to:
                raise ValidationError(
                    {
                        "word_from": (
                            f"Token positions ({st.position_in_ayah}..{et.position_in_ayah}) "
                            f"do not match occurrence range ({self.word_from}..{self.word_to})."
                        )
                    }
                )
            if st.position_in_ayah > et.position_in_ayah or st.global_token_index > et.global_token_index:
                raise ValidationError({"word_to": "start_token cannot follow end_token."})
            if et.position_in_ayah > self.ayah.semantic_words_count:
                raise ValidationError({"word_to": "word_to exceeds ayah.semantic_words_count."})
            self.start_global_token_index = st.global_token_index
            self.end_global_token_index = et.global_token_index
        else:
            if self.range_valid:
                raise ValidationError(
                    {"range_valid": "range_valid=True requires verified start_token and end_token."}
                )
            self.start_global_token_index = None
            self.end_global_token_index = None

        if self.duplicate_of_id:
            if self.duplicate_of.phrase_id != self.phrase_id or self.duplicate_of.ayah_id != self.ayah_id:
                raise ValidationError(
                    {"duplicate_of": "duplicate_of must reference an occurrence of the same phrase and ayah."}
                )
        if self.review_status == "approved":
            if self.is_exact_duplicate:
                raise ValidationError(
                    {"review_status": "Exact duplicate records cannot be approved into normalized relationship indexes."}
                )
            if not self.range_valid or not self.start_token_id or not self.end_token_id:
                raise ValidationError(
                    {"review_status": "Cannot approve a MutashabihatOccurrence without a valid canonical token range."}
                )
            if not (self.reviewed_by or "").strip():
                raise ValidationError(
                    {"reviewed_by": "Explicit reviewer attribution (reviewed_by) is required to approve an occurrence."}
                )
            if self.approval_source not in self.APPROVED_PROVENANCE_SOURCES:
                raise ValidationError(
                    {"approval_source": "Approved occurrences must declare verified_upstream or local_editorial approval_source."}
                )
        elif self.approval_source != "unverified":
            raise ValidationError(
                {"approval_source": "Non-approved occurrences must have approval_source='unverified'."}
            )

    def save(self, *args, **kwargs):
        self.clean()
        if not self._state.adding and self.pk is not None:
            existing = type(self).objects.filter(pk=self.pk).first()
            if existing is not None:
                for field_name in self.IMMUTABLE_PROVENANCE_FIELDS:
                    if getattr(existing, field_name) != getattr(self, field_name):
                        raise ImmutableRecordError(
                            f"MutashabihatOccurrence.{field_name} is immutable provenance (pk={self.pk})."
                        )
        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise ImmutableRecordError(
            f"MutashabihatOccurrence pk={self.pk} preserves source provenance and cannot be deleted."
        )


class ContentReleaseMutashabihat(_LockedReleasePinMixin, models.Model):
    """Frozen snapshot pin of public-eligible approved Mutashabihat relationships for a ContentRelease.

    Stores the exact resolved approved phrase groups, occurrence token ranges, computed counters,
    and canonical SHA-256 digest at pin time so subsequent live editorial approvals, rejections,
    or newer upstream source imports never alter an earlier published release.
    """

    id = models.BigAutoField(primary_key=True)
    release = models.ForeignKey(
        ContentRelease,
        on_delete=models.PROTECT,
        related_name="mutashabihat_pins",
    )
    source_version = models.ForeignKey(
        SourceVersion,
        on_delete=models.PROTECT,
        related_name="mutashabihat_release_pins",
    )
    import_batch = models.ForeignKey(
        SourceImportBatch,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="+",
    )
    dataset_code = models.SlugField(max_length=80, blank=True, default="")
    pinned_source_archive_sha256 = models.CharField(max_length=64, blank=True, default="")
    pinned_approved_phrase_count = models.PositiveIntegerField(default=0)
    pinned_approved_occurrence_count = models.PositiveIntegerField(default=0)
    pinned_distinct_ayah_count = models.PositiveIntegerField(default=0)
    pinned_relationship_sha256 = models.CharField(max_length=64, blank=True, default="")
    pinned_relationships_json = models.JSONField(default=list, blank=True)
    pinned_at = models.DateTimeField(auto_now_add=True)

    objects = LockedReleasePinQuerySet.as_manager()

    class Meta:
        ordering = ["release_id", "dataset_code"]
        verbose_name = "Release Mutashabihat Snapshot Pin"
        verbose_name_plural = "Release Mutashabihat Snapshot Pins"
        constraints = [
            UniqueConstraint(
                fields=["release", "dataset_code"],
                name="uq_release_one_mutashabihat_dataset",
            ),
            UniqueConstraint(
                fields=["release", "source_version"],
                name="uq_release_mutashabihat_source_pin",
            ),
            CheckConstraint(
                condition=~Q(pinned_relationship_sha256=""),
                name="ck_release_mut_has_digest",
            ),
        ]

    def __str__(self) -> str:
        return (
            f"{self.release.release_id} -> {self.dataset_code}@{self.source_version.version_label} "
            f"({self.pinned_approved_phrase_count} phrases / {self.pinned_approved_occurrence_count} occs)"
        )

    def clean(self) -> None:
        super().clean()
        if self.source_version_id:
            if not self.dataset_code:
                self.dataset_code = self.source_version.resource.code
            if self.import_batch_id and self.import_batch.source_version_id != self.source_version_id:
                raise ValidationError(
                    {"import_batch": "import_batch must reference the same SourceVersion."}
                )

    def save(self, *args, **kwargs):
        self._assert_release_mutable("modify")
        if self.source_version_id:
            if not self.dataset_code:
                self.dataset_code = self.source_version.resource.code
            if self._state.adding and not self.pinned_source_archive_sha256:
                self.pinned_source_archive_sha256 = self.source_version.archive_sha256
        if not self.pinned_relationship_sha256:
            self.pinned_relationship_sha256 = canonical_json_sha256(self.pinned_relationships_json)
        self.clean()
        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        self._assert_release_mutable("delete")
        return super().delete(*args, **kwargs)
