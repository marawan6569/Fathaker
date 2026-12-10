"""Phase 1 foundational models for Fathaker V2 Quran Core (Option C architecture)."""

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
        ("replace_range", "Replace Word Range"),
        ("include_source_occ", "Include Omitted Source Occurrence"),
        ("deduplicate_publish", "Publish Single Deduplicated Occurrence"),
        ("exclude_from_publish", "Exclude From Publication"),
        ("approve_variation", "Approve Scholarly Lexical Variation"),
        ("override_metadata", "Override Verified Metadata"),
    ]
    REVIEW_STATES = [
        ("proposed", "Proposed"),
        ("needs_review", "Needs Scholarly Review"),
        ("approved", "Approved"),
        ("rejected", "Rejected"),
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
        return {
            "schema_version": self.schema_version,
            "corpus_code": self.corpus.code,
            "sources": sources,
            "corrections": corrections,
            "asset_packs": asset_packs,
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
