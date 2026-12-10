"""Foundational Django Admin registrations with immutability and queryset safeguards."""

from __future__ import annotations

from django.contrib import admin

from .models import (
    AssetFile,
    AssetPack,
    Ayah,
    ContentRelease,
    ContentReleaseAssetPack,
    ContentReleaseCorrection,
    ContentReleaseSourceVersion,
    EditorialCorrection,
    QuranCorpus,
    QuranDivision,
    QuranToken,
    RawSourceRecord,
    ReleaseChannel,
    SourceImportBatch,
    SourceResource,
    SourceVersion,
    Surah,
)


@admin.register(SourceResource)
class SourceResourceAdmin(admin.ModelAdmin):
    list_display = ("code", "provider", "resource_kind", "display_name", "official_url")
    list_filter = ("provider", "resource_kind")
    search_fields = ("code", "display_name", "provider", "default_authors")
    readonly_fields = ("created_at",)
    list_per_page = 50


@admin.register(SourceVersion)
class SourceVersionAdmin(admin.ModelAdmin):
    list_display = (
        "resource",
        "version_label",
        "rights_status",
        "rights_cleared",
        "upstream_updated_on",
        "short_archive_sha",
    )
    list_filter = ("rights_status", "rights_cleared", "resource__resource_kind", "resource__provider")
    search_fields = ("resource__code", "version_label", "archive_filename", "archive_sha256", "license_name")
    list_select_related = ("resource",)
    raw_id_fields = ("resource",)
    list_per_page = 50

    @admin.display(description="Archive SHA-256")
    def short_archive_sha(self, obj: SourceVersion) -> str:
        return obj.archive_sha256[:16]

    def get_readonly_fields(self, request, obj=None):
        base = ["created_at"]
        if obj is not None:
            return base + [
                "resource",
                "version_label",
                "archive_filename",
                "archive_sha256",
                "extracted_filename",
                "extracted_sha256",
            ]
        return base

    def has_delete_permission(self, request, obj=None):
        return False


@admin.register(SourceImportBatch)
class SourceImportBatchAdmin(admin.ModelAdmin):
    list_display = ("slug", "run_id", "source_version", "status", "importer_name", "imported_by", "imported_at")
    list_filter = ("status", "importer_name")
    search_fields = ("slug", "run_id", "source_version__resource__code", "imported_by")
    list_select_related = ("source_version", "source_version__resource")
    raw_id_fields = ("source_version",)
    list_per_page = 50

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False


@admin.register(RawSourceRecord)
class RawSourceRecordAdmin(admin.ModelAdmin):
    list_display = ("id", "import_batch", "record_kind", "external_key", "short_sha", "created_at")
    list_filter = ("record_kind",)
    search_fields = ("external_key", "record_kind", "import_batch__slug", "raw_payload_sha256")
    list_select_related = ("import_batch", "import_batch__source_version")
    raw_id_fields = ("import_batch",)
    list_per_page = 50
    show_full_result_count = False

    @admin.display(description="Payload SHA-256")
    def short_sha(self, obj: RawSourceRecord) -> str:
        return obj.raw_payload_sha256[:16]

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False


@admin.register(EditorialCorrection)
class EditorialCorrectionAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "target_entity",
        "target_key",
        "revision_number",
        "action",
        "review_status",
        "reviewer_id",
        "reviewed_at",
    )
    list_filter = ("review_status", "action", "target_entity", "source_resource")
    search_fields = ("target_key", "target_entity", "reviewer_id", "reason")
    list_select_related = ("source_resource", "source_version")
    raw_id_fields = ("source_resource", "source_version", "supersedes")
    list_per_page = 50

    def get_readonly_fields(self, request, obj=None):
        base = ["created_at"]
        if obj is not None:
            return base + [
                "source_resource",
                "source_version",
                "target_entity",
                "target_key",
                "revision_number",
                "original_value_json",
                "action",
                "replacement_value_json",
                "supersedes",
            ]
        return base

    def has_delete_permission(self, request, obj=None):
        return False


@admin.register(QuranCorpus)
class QuranCorpusAdmin(admin.ModelAdmin):
    list_display = (
        "code",
        "name_english",
        "riwayah",
        "counting_tradition",
        "expected_surah_count",
        "expected_ayah_count",
        "expected_token_count",
        "is_default",
    )
    list_filter = ("is_default", "counting_tradition")
    search_fields = ("code", "name_english", "name_arabic")
    readonly_fields = ("created_at",)


@admin.register(Surah)
class SurahAdmin(admin.ModelAdmin):
    list_display = (
        "surah_number",
        "corpus",
        "name_arabic",
        "name_simple",
        "revelation_place",
        "revelation_order",
        "verses_count",
        "bismillah_pre",
        "legacy_surah_id",
    )
    list_filter = ("corpus", "revelation_place", "bismillah_pre")
    search_fields = ("name_arabic", "name_without_tashkeel", "name_simple", "name_transliterated")
    list_select_related = ("corpus", "source_version")
    raw_id_fields = ("source_version",)
    list_per_page = 114


@admin.register(Ayah)
class AyahAdmin(admin.ModelAdmin):
    list_display = (
        "verse_key",
        "legacy_verse_pk",
        "corpus",
        "surah",
        "number_in_corpus",
        "semantic_words_count",
        "juz_number",
        "hizb_number",
        "rub_number",
        "manzil_number",
        "ruku_number",
        "sajda_number",
    )
    list_filter = ("corpus", "juz_number", "manzil_number", "sajda_type")
    search_fields = ("verse_key", "legacy_verse_pk", "surah__name_simple", "surah__name_arabic")
    list_select_related = ("corpus", "surah", "source_version")
    raw_id_fields = ("surah", "source_version", "audio")
    list_per_page = 50
    show_full_result_count = False


@admin.register(QuranToken)
class QuranTokenAdmin(admin.ModelAdmin):
    list_display = ("global_token_index", "location", "token_kind", "position_in_ayah", "ayah", "corpus")
    list_filter = ("corpus", "token_kind")
    search_fields = ("location", "ayah__verse_key")
    list_select_related = ("corpus", "ayah", "source_version")
    raw_id_fields = ("ayah", "source_version")
    list_per_page = 50
    show_full_result_count = False


@admin.register(QuranDivision)
class QuranDivisionAdmin(admin.ModelAdmin):
    list_display = (
        "division_type",
        "number",
        "surah_relative_number",
        "corpus",
        "first_ayah",
        "last_ayah",
        "verses_count",
    )
    list_filter = ("corpus", "division_type")
    search_fields = ("first_ayah__verse_key", "last_ayah__verse_key")
    list_select_related = ("corpus", "first_ayah", "last_ayah", "source_version")
    raw_id_fields = ("first_ayah", "last_ayah", "source_version")
    list_per_page = 60


class AssetFileInline(admin.TabularInline):
    model = AssetFile
    extra = 0
    fields = ("relative_path", "media_type", "byte_length", "sha256")

    def _is_locked(self, obj) -> bool:
        return obj is not None and obj.is_pinned_in_locked_release()

    def has_add_permission(self, request, obj=None):
        return not self._is_locked(obj)

    def has_change_permission(self, request, obj=None):
        return not self._is_locked(obj)

    def has_delete_permission(self, request, obj=None):
        return not self._is_locked(obj)


@admin.register(AssetPack)
class AssetPackAdmin(admin.ModelAdmin):
    list_display = (
        "code",
        "version",
        "pack_tier",
        "asset_kind",
        "file_count",
        "total_raw_bytes",
        "distribution_approved",
        "source_version",
    )
    list_filter = ("pack_tier", "asset_kind", "distribution_approved")
    search_fields = ("code", "version", "display_name", "manifest_sha256")
    list_select_related = ("source_version", "source_version__resource")
    raw_id_fields = ("source_version",)
    inlines = [AssetFileInline]
    list_per_page = 50

    def get_readonly_fields(self, request, obj=None):
        base = ["created_at"]
        if obj is not None and obj.is_pinned_in_locked_release():
            return base + [
                "code",
                "version",
                "pack_tier",
                "asset_kind",
                "file_count",
                "total_raw_bytes",
                "total_transfer_bytes",
                "manifest_sha256",
                "source_version",
            ]
        return base

    def has_delete_permission(self, request, obj=None):
        if obj is not None and obj.is_pinned_in_locked_release():
            return False
        return super().has_delete_permission(request, obj=obj)


class _LockedReleaseInlineMixin:
    def _is_locked(self, obj) -> bool:
        return obj is not None and obj.is_locked

    def has_add_permission(self, request, obj=None):
        return not self._is_locked(obj)

    def has_change_permission(self, request, obj=None):
        return not self._is_locked(obj)

    def has_delete_permission(self, request, obj=None):
        return not self._is_locked(obj)


class ContentReleaseSourceVersionInline(_LockedReleaseInlineMixin, admin.TabularInline):
    model = ContentReleaseSourceVersion
    extra = 0
    raw_id_fields = ("source_version", "source_resource")
    readonly_fields = (
        "pinned_archive_sha256",
        "pinned_extracted_sha256",
        "pinned_rights_status",
        "pinned_rights_cleared",
        "pinned_at",
    )


class ContentReleaseCorrectionInline(_LockedReleaseInlineMixin, admin.TabularInline):
    model = ContentReleaseCorrection
    extra = 0
    raw_id_fields = ("correction",)
    readonly_fields = ("pinned_review_status", "pinned_reviewer_id", "pinned_payload_sha256", "pinned_at")


class ContentReleaseAssetPackInline(_LockedReleaseInlineMixin, admin.TabularInline):
    model = ContentReleaseAssetPack
    extra = 0
    raw_id_fields = ("asset_pack",)
    readonly_fields = (
        "pack_code",
        "pinned_pack_version",
        "pinned_manifest_sha256",
        "pinned_distribution_approved",
        "pinned_at",
    )


@admin.register(ContentRelease)
class ContentReleaseAdmin(admin.ModelAdmin):
    list_display = (
        "release_id",
        "corpus",
        "schema_version",
        "status",
        "short_manifest_sha",
        "predecessor",
        "restored_from",
        "published_at",
    )
    list_filter = ("status", "corpus", "schema_version")
    search_fields = ("release_id", "manifest_sha256")
    list_select_related = ("corpus", "predecessor", "restored_from")
    raw_id_fields = ("predecessor", "restored_from")
    inlines = [
        ContentReleaseSourceVersionInline,
        ContentReleaseCorrectionInline,
        ContentReleaseAssetPackInline,
    ]
    list_per_page = 50

    @admin.display(description="Manifest SHA-256")
    def short_manifest_sha(self, obj: ContentRelease) -> str:
        return obj.manifest_sha256[:16] if obj.manifest_sha256 else "—"

    def get_readonly_fields(self, request, obj=None):
        base = ["created_at", "published_at", "manifest_sha256", "input_manifest_json", "validation_report_json"]
        if obj is not None and obj.is_locked:
            return base + ["release_id", "schema_version", "corpus", "status", "predecessor", "restored_from"]
        return base

    def has_delete_permission(self, request, obj=None):
        if obj is not None and obj.is_locked:
            return False
        return super().has_delete_permission(request, obj=obj)


@admin.register(ReleaseChannel)
class ReleaseChannelAdmin(admin.ModelAdmin):
    list_display = ("code", "corpus", "active_release", "previous_release", "updated_by", "updated_at")
    list_filter = ("corpus",)
    search_fields = ("code", "active_release__release_id")
    list_select_related = ("corpus", "active_release", "previous_release")
    raw_id_fields = ("active_release", "previous_release")
    readonly_fields = ("updated_at",)
