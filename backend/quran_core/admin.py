"""Foundational, Phase 2, Phase 3, and Phase 4 Django Admin registrations with immutability safeguards."""

from __future__ import annotations

import json

from django.contrib import admin, messages
from django.core.exceptions import PermissionDenied
from django.shortcuts import render
from django.utils.html import format_html, format_html_join

from .models import (
    AssetFile,
    AssetPack,
    Ayah,
    AyahSearchProfile,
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
    MushafEdition,
    MushafLayoutVersion,
    MushafLine,
    MushafPage,
    MutashabihatOccurrence,
    MutashabihatPhrase,
    QuranCorpus,
    QuranDivision,
    QuranToken,
    RawSourceRecord,
    ReleaseChannel,
    RenderProfile,
    ScriptFontCompatibility,
    ScriptVariant,
    SearchProfileVersion,
    SourceImportBatch,
    SourceResource,
    SourceVersion,
    Surah,
    TokenScriptText,
)
from .services.mutashabihat_editorial import (
    apply_occurrence_range_correction,
    apply_phrase_source_range_correction,
    confirm_occurrence_relationship,
    confirm_phrase_relationship,
    defer_review,
    exclude_occurrence,
    get_editorial_history,
    reject_relationship,
    resolve_duplicate_occurrence,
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
    readonly_fields = ("assembled_scripts_comparison", "derived_search_profile_preview")
    list_per_page = 50
    show_full_result_count = False

    @admin.display(description="Assembled Script Representations (Read-Only Comparison)")
    def assembled_scripts_comparison(self, obj: Ayah):
        if obj is None or obj.pk is None:
            return "—"
        variants = list(
            ScriptVariant.objects.filter(corpus_id=obj.corpus_id, is_active=True).order_by("code")
        )
        if not variants:
            return "No active ScriptVariants imported yet."
        rows = list(
            TokenScriptText.objects.filter(script_variant__in=variants, token__ayah_id=obj.pk)
            .select_related("token", "script_variant")
            .order_by("script_variant_id", "token__position_in_ayah")
        )
        by_sv: dict[int, list[TokenScriptText]] = {}
        for r in rows:
            by_sv.setdefault(r.script_variant_id, []).append(r)

        rendered = []
        for sv in variants:
            toks = by_sv.get(sv.id, [])
            if not toks:
                continue
            words = sv.token_join_separator.join(
                t.text_raw for t in toks if t.token.token_kind == "word"
            )
            end_tok = next((t.text_raw for t in toks if t.token.token_kind == "end_marker"), "")
            note = (
                "Page-font-dependent glyph (non-semantic / private research only)"
                if sv.is_page_font_glyph
                else ("Canonical copy text" if sv.is_canonical_copy_text else sv.unicode_policy)
            )
            rendered.append((sv.code, sv.version, note, words, end_tok))
        if not rendered:
            return "No TokenScriptText rows for this Ayah."
        return format_html(
            '<table style="width:100%;border-collapse:collapse;">'
            "<thead><tr><th>Script</th><th>Policy</th><th>Semantic Words</th><th>End</th></tr></thead>"
            "<tbody>{}</tbody></table>",
            format_html_join(
                "",
                '<tr><td style="padding:4px 8px;border:1px solid #ccc;"><strong>{}</strong><br><small>{}</small></td>'
                '<td style="padding:4px 8px;border:1px solid #ccc;"><small>{}</small></td>'
                '<td dir="rtl" style="padding:4px 8px;border:1px solid #ccc;font-size:1.1em;">{}</td>'
                '<td dir="rtl" style="padding:4px 8px;border:1px solid #ccc;">{}</td></tr>',
                rendered,
            ),
        )

    @admin.display(description="Active Derived Search Profile (Search-Only)")
    def derived_search_profile_preview(self, obj: Ayah):
        if obj is None or obj.pk is None:
            return "—"
        prof = (
            AyahSearchProfile.objects.filter(ayah_id=obj.pk, profile_version__is_active=True)
            .select_related("profile_version")
            .first()
        )
        if prof is None:
            return "No active AyahSearchProfile built yet."
        return format_html(
            "<div><strong>Version:</strong> {} ({})<br>"
            "<strong>Legacy Plain:</strong> <span dir=\"rtl\">{}</span><br>"
            "<strong>Uthmani No Tashkeel:</strong> <span dir=\"rtl\">{}</span><br>"
            "<strong>Uthmani Folded:</strong> <span dir=\"rtl\">{}</span></div>",
            prof.profile_version.version,
            prof.profile_version.algorithm_version,
            prof.legacy_plain_text or "—",
            prof.uthmani_no_tashkeel,
            prof.uthmani_folded,
        )


@admin.register(QuranToken)
class QuranTokenAdmin(admin.ModelAdmin):
    list_display = ("global_token_index", "location", "token_kind", "position_in_ayah", "ayah", "corpus")
    list_filter = ("corpus", "token_kind")
    search_fields = ("location", "ayah__verse_key")
    list_select_related = ("corpus", "ayah", "source_version")
    raw_id_fields = ("ayah", "source_version")
    readonly_fields = ("script_representations_comparison",)
    list_per_page = 50
    show_full_result_count = False

    @admin.display(description="Script Representations & Unicode Code Points")
    def script_representations_comparison(self, obj: QuranToken):
        if obj is None or obj.pk is None:
            return "—"
        rows = list(
            TokenScriptText.objects.filter(token_id=obj.pk)
            .select_related("script_variant")
            .order_by("script_variant__code", "-script_variant__created_at")
        )
        if not rows:
            return "No TokenScriptText rows for this token."
        items = [
            (
                r.script_variant.code,
                r.script_variant.version,
                r.script_variant.encoding_kind,
                r.text_raw,
                " ".join(f"U+{ord(ch):04X}" for ch in r.text_raw),
            )
            for r in rows
        ]
        return format_html(
            '<table style="width:100%;border-collapse:collapse;">'
            "<thead><tr><th>Script</th><th>Encoding</th><th>Exact Stored String</th><th>Code Points</th></tr></thead>"
            "<tbody>{}</tbody></table>",
            format_html_join(
                "",
                '<tr><td style="padding:4px 8px;border:1px solid #ccc;"><strong>{}</strong>@{}</td>'
                '<td style="padding:4px 8px;border:1px solid #ccc;">{}</td>'
                '<td dir="rtl" style="padding:4px 8px;border:1px solid #ccc;font-size:1.15em;">{}</td>'
                '<td style="padding:4px 8px;border:1px solid #ccc;font-family:monospace;">{}</td></tr>',
                items,
            ),
        )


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


class ContentReleaseScriptVariantInline(_LockedReleaseInlineMixin, admin.TabularInline):
    model = ContentReleaseScriptVariant
    extra = 0
    raw_id_fields = ("script_variant",)
    readonly_fields = (
        "script_code",
        "pinned_script_version",
        "pinned_content_sha256",
        "pinned_source_archive_sha256",
        "pinned_distribution_eligible",
        "pinned_at",
    )


class ContentReleaseSearchProfileInline(_LockedReleaseInlineMixin, admin.TabularInline):
    model = ContentReleaseSearchProfile
    extra = 0
    raw_id_fields = ("search_profile_version",)
    readonly_fields = (
        "profile_code",
        "pinned_version",
        "pinned_algorithm_version",
        "pinned_profile_sha256",
        "pinned_script_content_sha256",
        "pinned_at",
    )


class ContentReleaseMutashabihatInline(_LockedReleaseInlineMixin, admin.TabularInline):
    model = ContentReleaseMutashabihat
    extra = 0
    raw_id_fields = ("source_version", "import_batch")
    readonly_fields = (
        "dataset_code",
        "pinned_source_archive_sha256",
        "pinned_approved_phrase_count",
        "pinned_approved_occurrence_count",
        "pinned_distinct_ayah_count",
        "pinned_relationship_sha256",
        "pinned_at",
    )
    exclude = ("pinned_relationships_json",)


class ContentReleaseMushafLayoutInline(_LockedReleaseInlineMixin, admin.TabularInline):
    model = ContentReleaseMushafLayout
    extra = 0
    raw_id_fields = ("layout_version",)
    readonly_fields = (
        "edition_code",
        "pinned_layout_version",
        "pinned_layout_source_sha256",
        "pinned_content_sha256",
        "pinned_page_count",
        "pinned_line_count",
        "pinned_covered_token_count",
        "pinned_distribution_eligible",
        "pinned_at",
    )
    exclude = ("pinned_attribution_json",)


class ContentReleaseRenderProfileInline(_LockedReleaseInlineMixin, admin.TabularInline):
    model = ContentReleaseRenderProfile
    extra = 0
    raw_id_fields = ("render_profile",)
    readonly_fields = (
        "profile_code",
        "pinned_profile_version",
        "pinned_reading_mode",
        "pinned_rendering_engine",
        "pinned_algorithm_version",
        "pinned_profile_sha256",
        "pinned_distribution_eligible",
        "pinned_at",
    )
    exclude = ("pinned_inputs_snapshot_json",)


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
        ContentReleaseScriptVariantInline,
        ContentReleaseSearchProfileInline,
        ContentReleaseMutashabihatInline,
        ContentReleaseMushafLayoutInline,
        ContentReleaseRenderProfileInline,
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


class ScriptFontCompatibilityInline(admin.TabularInline):
    model = ScriptFontCompatibility
    extra = 0
    raw_id_fields = ("font_pack", "layout_source_version")
    readonly_fields = (
        "compatibility_status",
        "cmap_coverage_passed",
        "unique_codepoints_checked",
        "missing_codepoints_count",
        "pages_checked",
        "shaping_verified",
        "rendering_quality_status",
        "distribution_eligible",
        "verified_at",
    )

    def has_add_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False


@admin.register(ScriptVariant)
class ScriptVariantAdmin(admin.ModelAdmin):
    list_display = (
        "code",
        "version",
        "corpus",
        "encoding_kind",
        "unicode_policy",
        "token_count",
        "validation_status",
        "is_canonical_copy_text",
        "distribution_eligible",
        "is_active",
        "short_content_sha",
    )
    list_filter = (
        "corpus",
        "code",
        "encoding_kind",
        "validation_status",
        "distribution_eligible",
        "is_active",
    )
    search_fields = ("code", "version", "display_name", "content_sha256", "source_version__resource__code")
    list_select_related = ("corpus", "source_version", "source_version__resource", "import_batch")
    raw_id_fields = ("source_version", "import_batch")
    inlines = [ScriptFontCompatibilityInline]
    list_per_page = 50

    @admin.display(description="Content SHA-256")
    def short_content_sha(self, obj: ScriptVariant) -> str:
        return obj.content_sha256[:16] if obj.content_sha256 else "—"

    def get_readonly_fields(self, request, obj=None):
        base = ["created_at", "content_sha256", "token_count", "validation_report_json"]
        if obj is not None and obj.is_immutable():
            return base + [
                "corpus",
                "code",
                "version",
                "source_version",
                "import_batch",
                "encoding_kind",
                "unicode_policy",
                "token_join_separator",
                "end_marker_has_ornament",
            ]
        return base

    def has_delete_permission(self, request, obj=None):
        if obj is not None and obj.is_immutable():
            return False
        return super().has_delete_permission(request, obj=obj)


@admin.register(ScriptFontCompatibility)
class ScriptFontCompatibilityAdmin(admin.ModelAdmin):
    list_display = (
        "script_variant",
        "font_pack",
        "compatibility_status",
        "cmap_coverage_passed",
        "unique_codepoints_checked",
        "missing_codepoints_count",
        "pages_checked",
        "shaping_verified",
        "distribution_eligible",
        "verified_at",
    )
    list_filter = (
        "compatibility_status",
        "cmap_coverage_passed",
        "shaping_verified",
        "rendering_quality_status",
        "distribution_eligible",
    )
    search_fields = ("script_variant__code", "script_variant__version", "font_pack__code", "font_pack__version")
    list_select_related = ("script_variant", "script_variant__corpus", "font_pack", "layout_source_version")
    raw_id_fields = ("script_variant", "font_pack", "layout_source_version")
    readonly_fields = ("created_at", "verified_at")
    list_per_page = 50


@admin.register(TokenScriptText)
class TokenScriptTextAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "script_variant",
        "token_location",
        "token_kind",
        "text_raw",
        "codepoints_preview",
    )
    list_filter = ("script_variant", "token__token_kind")
    search_fields = ("token__location", "token__ayah__verse_key", "text_raw")
    list_select_related = ("script_variant", "script_variant__corpus", "token", "token__ayah")
    raw_id_fields = ("script_variant", "token")
    list_per_page = 50
    show_full_result_count = False

    @admin.display(description="Location", ordering="token__global_token_index")
    def token_location(self, obj: TokenScriptText) -> str:
        return obj.token.location

    @admin.display(description="Kind")
    def token_kind(self, obj: TokenScriptText) -> str:
        return obj.token.token_kind

    @admin.display(description="Code Points")
    def codepoints_preview(self, obj: TokenScriptText) -> str:
        cps = [f"U+{ord(ch):04X}" for ch in obj.text_raw[:12]]
        suffix = " ..." if len(obj.text_raw) > 12 else ""
        return " ".join(cps) + suffix

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False


@admin.register(SearchProfileVersion)
class SearchProfileVersionAdmin(admin.ModelAdmin):
    list_display = (
        "code",
        "version",
        "algorithm_version",
        "corpus",
        "source_script_variant",
        "includes_legacy_compat",
        "ayah_count",
        "validation_status",
        "is_active",
        "short_profile_sha",
    )
    list_filter = ("corpus", "algorithm_version", "includes_legacy_compat", "validation_status", "is_active")
    search_fields = ("code", "version", "algorithm_version", "profile_sha256")
    list_select_related = ("corpus", "source_script_variant", "source_script_variant__corpus")
    raw_id_fields = ("source_script_variant",)
    list_per_page = 50

    @admin.display(description="Profile SHA-256")
    def short_profile_sha(self, obj: SearchProfileVersion) -> str:
        return obj.profile_sha256[:16] if obj.profile_sha256 else "—"

    def get_readonly_fields(self, request, obj=None):
        base = ["created_at", "profile_sha256", "ayah_count", "normalization_config_json"]
        if obj is not None and obj.is_immutable():
            return base + [
                "corpus",
                "code",
                "version",
                "algorithm_version",
                "source_script_variant",
                "includes_legacy_compat",
                "legacy_source_sha256",
            ]
        return base

    def has_delete_permission(self, request, obj=None):
        if obj is not None and obj.is_immutable():
            return False
        return super().has_delete_permission(request, obj=obj)


@admin.register(AyahSearchProfile)
class AyahSearchProfileAdmin(admin.ModelAdmin):
    list_display = (
        "ayah_verse_key",
        "legacy_verse_pk",
        "profile_version",
        "short_legacy_plain",
        "short_uthmani_plain",
        "short_uthmani_folded",
    )
    list_filter = ("profile_version", "ayah__juz_number")
    search_fields = (
        "ayah__verse_key",
        "ayah__legacy_verse_pk",
        "legacy_plain_text",
        "uthmani_no_tashkeel",
        "uthmani_folded",
    )
    list_select_related = ("profile_version", "profile_version__corpus", "ayah", "ayah__surah")
    raw_id_fields = ("profile_version", "ayah")
    list_per_page = 50
    show_full_result_count = False

    @admin.display(description="Ayah", ordering="ayah__number_in_corpus")
    def ayah_verse_key(self, obj: AyahSearchProfile) -> str:
        return obj.ayah.verse_key

    @admin.display(description="Legacy PK")
    def legacy_verse_pk(self, obj: AyahSearchProfile) -> str:
        return obj.ayah.legacy_verse_pk or "—"

    @admin.display(description="Legacy Plain (Compat)")
    def short_legacy_plain(self, obj: AyahSearchProfile) -> str:
        return (obj.legacy_plain_text[:45] + "…") if len(obj.legacy_plain_text) > 45 else (obj.legacy_plain_text or "—")

    @admin.display(description="Uthmani No Tashkeel")
    def short_uthmani_plain(self, obj: AyahSearchProfile) -> str:
        return (obj.uthmani_no_tashkeel[:45] + "…") if len(obj.uthmani_no_tashkeel) > 45 else obj.uthmani_no_tashkeel

    @admin.display(description="Uthmani Folded")
    def short_uthmani_folded(self, obj: AyahSearchProfile) -> str:
        return (obj.uthmani_folded[:45] + "…") if len(obj.uthmani_folded) > 45 else obj.uthmani_folded

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False


# =====================================================================
# PHASE 3 — MUTASHABIHAT EDITORIAL REVIEW WORKFLOW IN DJANGO ADMIN
# =====================================================================


def _render_highlighted_ayah_scripts(ayah: Ayah, wf: int, wt: int, is_valid: bool):
    """Render complete Ayah across verified Unicode scripts, highlighting ONLY valid semantic tokens."""
    variants = list(
        ScriptVariant.objects.filter(
            corpus_id=ayah.corpus_id,
            encoding_kind="unicode",
            is_active=True,
        ).order_by("code")
    )
    if not variants:
        return format_html("<em>No active Unicode ScriptVariants imported yet.</em>")

    tok_objs = list(QuranToken.objects.filter(ayah_id=ayah.pk).order_by("position_in_ayah"))
    tok_ids = [t.id for t in tok_objs]
    rows = list(
        TokenScriptText.objects.filter(script_variant__in=variants, token_id__in=tok_ids)
        .select_related("token", "script_variant")
        .order_by("script_variant_id", "token__position_in_ayah")
    )
    by_sv: dict[int, list[TokenScriptText]] = {}
    for r in rows:
        by_sv.setdefault(r.script_variant_id, []).append(r)

    table_rows = []
    for sv in variants:
        toks = by_sv.get(sv.id, [])
        if not toks:
            continue
        rendered_parts = []
        for t in toks:
            pos = t.token.position_in_ayah
            if t.token.token_kind == "end_marker":
                rendered_parts.append(
                    format_html(
                        '<span style="color:#666;margin-right:4px;" title="Ayah-end marker (excluded from semantic ranges)">{}</span>',
                        t.text_raw,
                    )
                )
            elif is_valid and wf <= pos <= wt:
                rendered_parts.append(
                    format_html(
                        '<mark style="background:#ffe08a;color:#111;padding:1px 3px;border-radius:3px;" '
                        'title="{} (global #{})">{}</mark> ',
                        t.token.location,
                        t.token.global_token_index,
                        t.text_raw,
                    )
                )
            else:
                rendered_parts.append(
                    format_html(
                        '<span title="{} (global #{})">{}</span> ',
                        t.token.location,
                        t.token.global_token_index,
                        t.text_raw,
                    )
                )
        assembled_html = format_html_join("", "{}", [(p,) for p in rendered_parts])
        table_rows.append((sv.code, sv.version, assembled_html))

    warning_html = ""
    if not is_valid:
        warning_html = format_html(
            '<div style="background:#f8d7da;color:#842029;border:1px solid #f5c2c7;padding:6px 10px;margin-bottom:8px;border-radius:4px;">'
            "<strong>Invalid Range Quarantined:</strong> Requested range [{}..{}] exceeds ayah semantic word count ({}). "
            "No invalid highlight is rendered."
            "</div>",
            wf,
            wt,
            ayah.semantic_words_count,
        )

    return format_html(
        '{}<table style="width:100%;border-collapse:collapse;">'
        '<thead><tr><th style="width:160px;">Script</th><th>Complete Ayah ({} — {} semantic words)</th></tr></thead>'
        "<tbody>{}</tbody></table>",
        warning_html,
        ayah.verse_key,
        ayah.semantic_words_count,
        format_html_join(
            "",
            '<tr><td style="padding:5px 8px;border:1px solid #ccc;"><strong>{}</strong><br><small>{}</small></td>'
            '<td dir="rtl" style="padding:6px 10px;border:1px solid #ccc;font-size:1.15em;line-height:1.8;">{}</td></tr>',
            table_rows,
        ),
    )


def _render_editorial_history_table(target):
    history = get_editorial_history(target)
    if not history:
        return format_html("<em>No editorial decisions recorded yet (raw staged state).</em>")
    rows = [
        (
            h["revision_number"],
            h["action"],
            h["review_status"],
            h["reviewer_id"] or "—",
            h["reviewed_at"] or "—",
            h["reason"],
            h["supporting_evidence"],
        )
        for h in history
    ]
    return format_html(
        '<table style="width:100%;border-collapse:collapse;">'
        "<thead><tr><th>Rev</th><th>Action</th><th>Status</th><th>Reviewer</th><th>Reviewed At</th>"
        "<th>Reason</th><th>Evidence</th></tr></thead><tbody>{}</tbody></table>",
        format_html_join(
            "",
            '<tr><td style="padding:4px 6px;border:1px solid #ccc;">r{}</td>'
            '<td style="padding:4px 6px;border:1px solid #ccc;"><code>{}</code></td>'
            '<td style="padding:4px 6px;border:1px solid #ccc;"><code>{}</code></td>'
            '<td style="padding:4px 6px;border:1px solid #ccc;">{}</td>'
            '<td style="padding:4px 6px;border:1px solid #ccc;"><small>{}</small></td>'
            '<td style="padding:4px 6px;border:1px solid #ccc;">{}</td>'
            '<td style="padding:4px 6px;border:1px solid #ccc;">{}</td></tr>',
            rows,
        ),
    )


def _render_raw_record_json(raw_rec: RawSourceRecord | None):
    if raw_rec is None:
        return "—"
    pretty = json.dumps(raw_rec.payload_json, ensure_ascii=False, indent=2)
    return format_html(
        '<div><strong>RawSourceRecord #{}</strong> (<code>{}</code> / key=<code>{}</code> / sha=<code>{}</code>)'
        "<br><strong>Anomaly flags:</strong> <code>{}</code>"
        '<pre style="max-height:240px;overflow:auto;background:#f8f9fa;padding:8px;border:1px solid #ddd;">{}</pre></div>',
        raw_rec.pk,
        raw_rec.record_kind,
        raw_rec.external_key,
        raw_rec.raw_payload_sha256[:16],
        json.dumps(raw_rec.anomaly_flags, ensure_ascii=False),
        pretty,
    )


class PhraseDiscrepancyCategoryFilter(admin.SimpleListFilter):
    title = "discrepancy category"
    parameter_name = "discrepancy"

    def lookups(self, request, model_admin):
        return [
            ("oob_source", "Invalid OOB Source Range"),
            ("source_disagreement", "Source vs Occurrence Range Disagreement"),
            ("omitted_source", "Source Omitted From Exported Occurrences"),
            ("declared_count_gap", "Declared vs Exported Count Gap"),
            ("has_duplicate", "Has Exact Duplicate Occurrence"),
            ("clean_no_phrase_flags", "No Phrase-Level Discrepancy Flags"),
        ]

    def queryset(self, request, queryset):
        val = self.value()
        if val == "oob_source":
            return queryset.filter(source_range_valid=False)
        if val == "source_disagreement":
            return queryset.filter(has_source_range_disagreement=True)
        if val == "omitted_source":
            return queryset.filter(source_in_exported_occurrences=False)
        if val == "declared_count_gap":
            return queryset.filter(has_declared_count_gap=True)
        if val == "has_duplicate":
            return queryset.filter(has_duplicate_occurrences=True)
        if val == "clean_no_phrase_flags":
            return queryset.filter(
                source_range_valid=True,
                has_source_range_disagreement=False,
                source_in_exported_occurrences=True,
                has_declared_count_gap=False,
                has_duplicate_occurrences=False,
            )
        return queryset


class OccurrenceDiscrepancyCategoryFilter(admin.SimpleListFilter):
    title = "discrepancy category"
    parameter_name = "discrepancy"

    def lookups(self, request, model_admin):
        return [
            ("oob_occ", "Invalid OOB Occurrence Range"),
            ("parent_oob_source", "Parent Phrase Invalid Source Range"),
            ("exact_duplicate", "Exact Duplicate Record"),
            ("low_overlap_morphological", "Low-Overlap Morphological Variation"),
            ("low_overlap_ambiguous", "Ambiguous Zero-Overlap Review"),
            ("source_disagreement", "Parent Phrase Source Range Disagreement"),
            ("omitted_source_phrase", "Parent Phrase Omitted Source"),
        ]

    def queryset(self, request, queryset):
        val = self.value()
        if val == "oob_occ":
            return queryset.filter(range_valid=False)
        if val == "parent_oob_source":
            return queryset.filter(phrase__source_range_valid=False)
        if val == "exact_duplicate":
            return queryset.filter(is_exact_duplicate=True)
        if val == "low_overlap_morphological":
            return queryset.filter(match_kind="morphological_variation")
        if val == "low_overlap_ambiguous":
            return queryset.filter(match_kind="ambiguous_zero_overlap")
        if val == "source_disagreement":
            return queryset.filter(phrase__has_source_range_disagreement=True)
        if val == "omitted_source_phrase":
            return queryset.filter(phrase__source_in_exported_occurrences=False)
        return queryset


@admin.register(MutashabihatPhrase)
class MutashabihatPhraseAdmin(admin.ModelAdmin):
    list_display = (
        "external_phrase_id",
        "source_version_short",
        "source_ayah_key",
        "original_vs_effective_range",
        "source_range_valid",
        "counters_summary",
        "discrepancy_summary",
        "review_status",
        "approval_source",
        "publication_eligibility_badge",
        "reviewed_by",
    )
    list_filter = (
        "source_version",
        "review_status",
        "approval_source",
        PhraseDiscrepancyCategoryFilter,
        "source_range_valid",
        "has_source_range_disagreement",
        "source_range_disagreement_kind",
        "source_in_exported_occurrences",
        "has_declared_count_gap",
        "has_duplicate_occurrences",
        "source_ayah__surah",
    )
    search_fields = (
        "external_phrase_id",
        "source_ayah__verse_key",
        "source_ayah__legacy_verse_pk",
        "source_ayah__surah__name_simple",
        "source_ayah__surah__name_arabic",
        "reviewed_by",
    )
    list_select_related = (
        "corpus",
        "source_version",
        "source_version__resource",
        "source_ayah",
        "source_ayah__surah",
        "source_start_token",
        "source_end_token",
    )
    raw_id_fields = (
        "source_version",
        "import_batch",
        "raw_source_record",
        "source_ayah",
        "source_start_token",
        "source_end_token",
        "applied_correction",
    )
    readonly_fields = (
        "corpus",
        "source_version",
        "import_batch",
        "raw_source_record",
        "external_phrase_id",
        "source_ayah",
        "original_source_word_from",
        "original_source_word_to",
        "source_word_from",
        "source_word_to",
        "source_start_token",
        "source_end_token",
        "source_range_valid",
        "upstream_declared_surahs",
        "upstream_declared_ayahs",
        "upstream_declared_count",
        "raw_occurrence_count",
        "normalized_occurrence_count",
        "normalized_ayah_count",
        "normalized_surah_count",
        "approved_occurrence_count",
        "approved_ayah_count",
        "approved_surah_count",
        "source_in_exported_occurrences",
        "source_in_phrase_verses_index",
        "has_source_range_disagreement",
        "source_range_disagreement_kind",
        "has_declared_count_gap",
        "declared_count_gap",
        "has_duplicate_occurrences",
        "anomaly_flags",
        "review_status",
        "approval_source",
        "reviewed_by",
        "reviewed_at",
        "applied_correction",
        "created_at",
        "updated_at",
        "publication_eligibility_badge",
        "source_range_comparison_panel",
        "related_occurrences_comparison_panel",
        "raw_source_record_preview",
        "editorial_correction_history_panel",
    )
    actions = [
        "action_confirm_phrases",
        "action_correct_source_range",
        "action_defer_phrases",
        "action_reject_phrases",
    ]
    list_per_page = 50
    show_full_result_count = False

    def has_add_permission(self, request):
        return False

    def has_delete_permission(self, request, obj=None):
        return False

    def has_review_mutashabihat_permission(self, request) -> bool:
        return bool(
            request.user.is_authenticated
            and request.user.is_active
            and request.user.has_perm("quran_core.review_mutashabihat")
        )

    def has_approve_mutashabihat_permission(self, request) -> bool:
        return bool(
            request.user.is_authenticated
            and request.user.is_active
            and request.user.has_perm("quran_core.approve_mutashabihat")
        )

    @admin.display(description="Version")
    def source_version_short(self, obj: MutashabihatPhrase) -> str:
        return obj.source_version.version_label

    @admin.display(description="Source Ayah", ordering="source_ayah__number_in_corpus")
    def source_ayah_key(self, obj: MutashabihatPhrase) -> str:
        return f"{obj.source_ayah.verse_key} ({obj.source_ayah.surah.name_simple})"

    @admin.display(description="Orig -> Eff Range")
    def original_vs_effective_range(self, obj: MutashabihatPhrase) -> str:
        orig = f"[{obj.original_source_word_from}..{obj.original_source_word_to}]"
        eff = f"[{obj.source_word_from}..{obj.source_word_to}]"
        return orig if orig == eff else f"{orig} -> {eff}"

    @admin.display(description="Decl / Raw / Norm / Appr")
    def counters_summary(self, obj: MutashabihatPhrase) -> str:
        return (
            f"{obj.upstream_declared_count if obj.upstream_declared_count is not None else '—'} / "
            f"{obj.raw_occurrence_count} / {obj.normalized_occurrence_count} / {obj.approved_occurrence_count}"
        )

    @admin.display(description="Discrepancies")
    def discrepancy_summary(self, obj: MutashabihatPhrase) -> str:
        tags = []
        if not obj.source_range_valid:
            tags.append("OOB_SRC")
        if obj.has_source_range_disagreement:
            tags.append("SRC_DIFF")
        if not obj.source_in_exported_occurrences:
            tags.append("OMITTED_SRC")
        if obj.has_declared_count_gap:
            tags.append(f"GAP({obj.declared_count_gap:+d})")
        if obj.has_duplicate_occurrences:
            tags.append("DUP")
        return ", ".join(tags) if tags else "—"

    @admin.display(description="Public Eligible")
    def publication_eligibility_badge(self, obj: MutashabihatPhrase):
        if obj.is_public_eligible:
            return format_html(
                '<span style="background:#d1e7dd;color:#0f5132;padding:2px 6px;border-radius:3px;font-weight:600;">PUBLIC ELIGIBLE</span>'
            )
        return format_html(
            '<span style="background:#f8d7da;color:#842029;padding:2px 6px;border-radius:3px;">NOT PUBLIC ({})</span>',
            obj.review_status,
        )

    @admin.display(description="Source Ayah & Verified Token Range Comparison")
    def source_range_comparison_panel(self, obj: MutashabihatPhrase):
        if obj is None or obj.pk is None:
            return "—"
        src_html = _render_highlighted_ayah_scripts(
            obj.source_ayah, obj.source_word_from, obj.source_word_to, obj.source_range_valid
        )
        tok_meta = (
            f"{obj.source_start_token.location} (#{obj.source_start_token.global_token_index}) .. "
            f"{obj.source_end_token.location} (#{obj.source_end_token.global_token_index})"
            if obj.source_start_token_id and obj.source_end_token_id
            else "UNANCHORED (source_range_valid=False)"
        )
        return format_html(
            "<div><strong>Canonical Source Tokens:</strong> <code>{}</code> | "
            "<strong>Original Upstream Range:</strong> <code>[{}..{}]</code> | "
            '<strong>Effective Range:</strong> <code>[{}..{}]</code></div><div style="margin-top:8px;">{}</div>',
            tok_meta,
            obj.original_source_word_from,
            obj.original_source_word_to,
            obj.source_word_from,
            obj.source_word_to,
            src_html,
        )

    @admin.display(description="Related Occurrences (Bounded Preview — First 25)")
    def related_occurrences_comparison_panel(self, obj: MutashabihatPhrase):
        if obj is None or obj.pk is None:
            return "—"
        occs = list(
            obj.occurrences.select_related("ayah", "ayah__surah", "start_token", "end_token")
            .order_by("ayah__number_in_corpus", "word_from", "word_to", "raw_sequence_index")[:25]
        )
        if not occs:
            return "No occurrence rows imported."
        qpc_sv = ScriptVariant.objects.filter(
            corpus_id=obj.corpus_id, code="qpc_hafs", is_active=True
        ).first()
        ayah_ids = {o.ayah_id for o in occs}
        tok_map: dict[tuple[int, int], str] = {}
        if qpc_sv is not None:
            for aid, pos, txt in TokenScriptText.objects.filter(
                script_variant=qpc_sv, token__ayah_id__in=ayah_ids, token__token_kind="word"
            ).values_list("token__ayah_id", "token__position_in_ayah", "text_raw"):
                tok_map[(aid, pos)] = txt
        rows = []
        for o in occs:
            span = (
                " ".join(tok_map.get((o.ayah_id, p), "") for p in range(o.word_from, o.word_to + 1))
                if o.range_valid
                else "[INVALID OOB RANGE — NOT HIGHLIGHTED]"
            )
            loc = (
                f"{o.start_token.location}..{o.end_token.location}"
                if o.start_token_id and o.end_token_id
                else "NULL"
            )
            rows.append((
                o.ayah.verse_key,
                f"[{o.word_from}..{o.word_to}]",
                loc,
                span,
                o.match_kind,
                "DUP" if o.is_exact_duplicate else ("VALID" if o.range_valid else "OOB"),
                o.review_status,
            ))
        return format_html(
            '<table style="width:100%;border-collapse:collapse;">'
            "<thead><tr><th>Ayah</th><th>Range</th><th>Tokens</th><th>QPC Hafs Span</th>"
            "<th>Match Class</th><th>Validity</th><th>Status</th></tr></thead><tbody>{}</tbody></table>",
            format_html_join(
                "",
                '<tr><td style="padding:4px 6px;border:1px solid #ccc;"><strong>{}</strong></td>'
                '<td style="padding:4px 6px;border:1px solid #ccc;"><code>{}</code></td>'
                '<td style="padding:4px 6px;border:1px solid #ccc;"><small><code>{}</code></small></td>'
                '<td dir="rtl" style="padding:4px 6px;border:1px solid #ccc;font-size:1.1em;">{}</td>'
                '<td style="padding:4px 6px;border:1px solid #ccc;"><code>{}</code></td>'
                '<td style="padding:4px 6px;border:1px solid #ccc;">{}</td>'
                '<td style="padding:4px 6px;border:1px solid #ccc;"><code>{}</code></td></tr>',
                rows,
            ),
        )

    @admin.display(description="Raw Upstream Evidence (Append-Only)")
    def raw_source_record_preview(self, obj: MutashabihatPhrase):
        return _render_raw_record_json(obj.raw_source_record if obj else None)

    @admin.display(description="Editorial Correction History")
    def editorial_correction_history_panel(self, obj: MutashabihatPhrase):
        return _render_editorial_history_table(obj) if obj and obj.pk else "—"

    def _run_phrase_confirmation_action(
        self,
        request,
        queryset,
        *,
        action_name: str,
        title: str,
        required_perm: str,
        allow_range_inputs: bool = False,
        handler=None,
    ):
        if not (request.user.is_authenticated and request.user.is_active and request.user.has_perm(required_perm)):
            raise PermissionDenied(
                f"Account '{request.user.get_username()}' lacks required permission '{required_perm}'."
            )

        if request.POST.get("apply_confirmed") == "1":
            if allow_range_inputs and request.POST.get("approve_after_correction") == "1":
                if not self.has_approve_mutashabihat_permission(request):
                    raise PermissionDenied(
                        f"Account '{request.user.get_username()}' lacks 'quran_core.approve_mutashabihat' "
                        "required to approve after range correction."
                    )
            reason = request.POST.get("reason", "").strip()
            evidence = request.POST.get("supporting_evidence", "").strip()
            # Always bind reviewer identity strictly to request.user (never form input!)
            reviewer_user = request.user
            ok = 0
            for phrase in queryset.select_related("source_ayah", "source_version", "source_version__resource"):
                try:
                    handler(phrase, reviewer_user, reason, evidence, request.POST)
                    ok += 1
                except PermissionDenied:
                    raise
                except Exception as exc:
                    self.message_user(
                        request,
                        f"Phrase #{phrase.external_phrase_id}: {exc}",
                        level=messages.ERROR,
                    )
            if ok:
                self.message_user(
                    request,
                    f"Recorded editorial action '{action_name}' on {ok} phrase(s) by authenticated reviewer '{reviewer_user.get_username()}'.",
                    level=messages.SUCCESS,
                )
            return None

        preview_rows = [
            {
                "label": f"Phrase #{p.external_phrase_id} ({p.source_ayah.verse_key})",
                "review_status": p.review_status,
                "original_range": f"[{p.original_source_word_from}..{p.original_source_word_to}]",
                "effective_range": f"[{p.source_word_from}..{p.source_word_to}]",
            }
            for p in queryset.select_related("source_ayah")[:100]
        ]
        first_p = queryset.first()
        return render(
            request,
            "admin/quran_core/mutashabihat_action_confirm.html",
            {
                **self.admin_site.each_context(request),
                "title": title,
                "action_name": action_name,
                "queryset": queryset,
                "preview_rows": preview_rows,
                "allow_range_inputs": allow_range_inputs,
                "can_approve_after_correction": self.has_approve_mutashabihat_permission(request),
                "default_word_from": first_p.source_word_from if (allow_range_inputs and first_p) else "",
                "default_word_to": (
                    min(first_p.source_word_to, first_p.source_ayah.semantic_words_count)
                    if (allow_range_inputs and first_p)
                    else ""
                ),
            },
        )

    @admin.action(
        description="Confirm source-backed phrase relationship (with confirmation & evidence)",
        permissions=["approve_mutashabihat"],
    )
    def action_confirm_phrases(self, request, queryset):
        return self._run_phrase_confirmation_action(
            request,
            queryset,
            action_name="action_confirm_phrases",
            title="Confirm Source-Backed Mutashabihat Phrases",
            required_perm="quran_core.approve_mutashabihat",
            handler=lambda p, user, rsn, ev, post: confirm_phrase_relationship(
                p, reviewer_user=user, reason=rsn, supporting_evidence=ev
            ),
        )

    @admin.action(
        description="Apply authoritative source word-range correction (with confirmation)",
        permissions=["review_mutashabihat"],
    )
    def action_correct_source_range(self, request, queryset):
        if queryset.count() != 1:
            self.message_user(
                request,
                "Select exactly one MutashabihatPhrase when applying an authoritative source range correction.",
                level=messages.WARNING,
            )
            return None
        return self._run_phrase_confirmation_action(
            request,
            queryset,
            action_name="action_correct_source_range",
            title="Apply Authoritative Source Range Correction",
            required_perm="quran_core.review_mutashabihat",
            allow_range_inputs=True,
            handler=lambda p, user, rsn, ev, post: apply_phrase_source_range_correction(
                p,
                new_word_from=int(post.get("new_word_from", 0)),
                new_word_to=int(post.get("new_word_to", 0)),
                reviewer_user=user,
                reason=rsn,
                supporting_evidence=ev,
                approve=post.get("approve_after_correction") == "1",
            ),
        )

    @admin.action(
        description="Defer selected phrases for further review (with confirmation)",
        permissions=["review_mutashabihat"],
    )
    def action_defer_phrases(self, request, queryset):
        return self._run_phrase_confirmation_action(
            request,
            queryset,
            action_name="action_defer_phrases",
            title="Defer Mutashabihat Phrases for Further Review",
            required_perm="quran_core.review_mutashabihat",
            handler=lambda p, user, rsn, ev, post: defer_review(
                p, reviewer_user=user, reason=rsn, supporting_evidence=ev
            ),
        )

    @admin.action(
        description="Reject selected phrases (with confirmation & evidence)",
        permissions=["review_mutashabihat"],
    )
    def action_reject_phrases(self, request, queryset):
        return self._run_phrase_confirmation_action(
            request,
            queryset,
            action_name="action_reject_phrases",
            title="Reject Unsupported Mutashabihat Phrases",
            required_perm="quran_core.review_mutashabihat",
            handler=lambda p, user, rsn, ev, post: reject_relationship(
                p, reviewer_user=user, reason=rsn, supporting_evidence=ev
            ),
        )


@admin.register(MutashabihatOccurrence)
class MutashabihatOccurrenceAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "phrase_ext_id",
        "source_version_short",
        "ayah_key",
        "original_vs_effective_range",
        "range_valid",
        "is_exact_duplicate",
        "match_kind",
        "review_status",
        "approval_source",
        "publication_eligibility_badge",
        "reviewed_by",
    )
    list_filter = (
        "source_version",
        "review_status",
        "approval_source",
        OccurrenceDiscrepancyCategoryFilter,
        "range_valid",
        "is_exact_duplicate",
        "is_source_ayah",
        "is_editorial_addition",
        "match_kind",
        "ayah__surah",
    )
    search_fields = (
        "phrase__external_phrase_id",
        "ayah__verse_key",
        "ayah__legacy_verse_pk",
        "start_token__location",
        "end_token__location",
        "reviewed_by",
    )
    list_select_related = (
        "corpus",
        "source_version",
        "source_version__resource",
        "phrase",
        "phrase__source_ayah",
        "ayah",
        "ayah__surah",
        "start_token",
        "end_token",
    )
    raw_id_fields = (
        "source_version",
        "phrase",
        "ayah",
        "raw_source_record",
        "start_token",
        "end_token",
        "duplicate_of",
        "applied_correction",
    )
    readonly_fields = (
        "corpus",
        "source_version",
        "phrase",
        "ayah",
        "raw_source_record",
        "raw_sequence_index",
        "is_editorial_addition",
        "original_word_from",
        "original_word_to",
        "word_from",
        "word_to",
        "start_token",
        "end_token",
        "start_global_token_index",
        "end_global_token_index",
        "range_valid",
        "is_source_ayah",
        "matches_source_range",
        "is_exact_duplicate",
        "duplicate_of",
        "match_kind",
        "jaccard_word_overlap",
        "anomaly_flags",
        "review_status",
        "approval_source",
        "reviewed_by",
        "reviewed_at",
        "applied_correction",
        "created_at",
        "updated_at",
        "stable_occurrence_id_display",
        "publication_eligibility_badge",
        "source_vs_occurrence_comparison_panel",
        "canonical_tokens_panel",
        "raw_source_record_preview",
        "editorial_correction_history_panel",
    )
    actions = [
        "action_confirm_occurrences",
        "action_correct_occurrence_range",
        "action_exclude_occurrences",
        "action_resolve_duplicates",
        "action_defer_occurrences",
        "action_reject_occurrences",
    ]
    list_per_page = 50
    show_full_result_count = False

    def has_add_permission(self, request):
        return False

    def has_delete_permission(self, request, obj=None):
        return False

    def has_review_mutashabihat_occurrence_permission(self, request) -> bool:
        return bool(
            request.user.is_authenticated
            and request.user.is_active
            and request.user.has_perm("quran_core.review_mutashabihat_occurrence")
        )

    def has_approve_mutashabihat_occurrence_permission(self, request) -> bool:
        return bool(
            request.user.is_authenticated
            and request.user.is_active
            and request.user.has_perm("quran_core.approve_mutashabihat_occurrence")
        )

    @admin.display(description="Stable Identity & Revision")
    def stable_occurrence_id_display(self, obj: MutashabihatOccurrence) -> str:
        if obj is None or obj.pk is None:
            return "—"
        return f"{obj.stable_occurrence_id} (rev={obj.editorial_revision_number}, effective={obj.effective_range_id})"

    @admin.display(description="Phrase #", ordering="phrase__external_phrase_id")
    def phrase_ext_id(self, obj: MutashabihatOccurrence) -> int:
        return obj.phrase.external_phrase_id

    @admin.display(description="Version")
    def source_version_short(self, obj: MutashabihatOccurrence) -> str:
        return obj.source_version.version_label

    @admin.display(description="Ayah", ordering="ayah__number_in_corpus")
    def ayah_key(self, obj: MutashabihatOccurrence) -> str:
        return f"{obj.ayah.verse_key} ({obj.ayah.surah.name_simple})"

    @admin.display(description="Orig -> Eff Range")
    def original_vs_effective_range(self, obj: MutashabihatOccurrence) -> str:
        orig = f"[{obj.original_word_from}..{obj.original_word_to}]"
        eff = f"[{obj.word_from}..{obj.word_to}]"
        return orig if orig == eff else f"{orig} -> {eff}"

    @admin.display(description="Public Eligible")
    def publication_eligibility_badge(self, obj: MutashabihatOccurrence):
        if obj.is_public_eligible:
            return format_html(
                '<span style="background:#d1e7dd;color:#0f5132;padding:2px 6px;border-radius:3px;font-weight:600;">PUBLIC ELIGIBLE</span>'
            )
        return format_html(
            '<span style="background:#f8d7da;color:#842029;padding:2px 6px;border-radius:3px;">NOT PUBLIC ({})</span>',
            obj.review_status,
        )

    @admin.display(description="Source Phrase vs Occurrence Ayah (Verified Scripts)")
    def source_vs_occurrence_comparison_panel(self, obj: MutashabihatOccurrence):
        if obj is None or obj.pk is None:
            return "—"
        src_html = _render_highlighted_ayah_scripts(
            obj.phrase.source_ayah,
            obj.phrase.source_word_from,
            obj.phrase.source_word_to,
            obj.phrase.source_range_valid,
        )
        occ_html = _render_highlighted_ayah_scripts(
            obj.ayah, obj.word_from, obj.word_to, obj.range_valid
        )
        return format_html(
            '<h4>Source Ayah — Phrase #{} ({})</h4>{}<h4 style="margin-top:12px;">Occurrence Ayah ({})</h4>{}',
            obj.phrase.external_phrase_id,
            obj.phrase.source_ayah.verse_key,
            src_html,
            obj.ayah.verse_key,
            occ_html,
        )

    @admin.display(description="Canonical Semantic Word Tokens")
    def canonical_tokens_panel(self, obj: MutashabihatOccurrence):
        if obj is None or obj.pk is None:
            return "—"
        if not obj.range_valid or not obj.start_token_id or not obj.end_token_id:
            return format_html(
                '<span style="color:#842029;"><strong>Quarantined:</strong> No valid canonical tokens anchored '
                "(original range [{}..{}] vs semantic_words_count={}).</span>",
                obj.original_word_from,
                obj.original_word_to,
                obj.ayah.semantic_words_count,
            )
        tokens = list(
            QuranToken.objects.filter(
                ayah_id=obj.ayah_id,
                token_kind="word",
                position_in_ayah__gte=obj.word_from,
                position_in_ayah__lte=obj.word_to,
            ).order_by("position_in_ayah")
        )
        rows = [(t.location, t.position_in_ayah, t.global_token_index, t.token_kind) for t in tokens]
        return format_html(
            '<table style="border-collapse:collapse;"><thead><tr><th>Location</th><th>Pos</th><th>Global #</th><th>Kind</th></tr></thead>'
            "<tbody>{}</tbody></table>",
            format_html_join(
                "",
                '<tr><td style="padding:3px 8px;border:1px solid #ccc;"><code>{}</code></td>'
                '<td style="padding:3px 8px;border:1px solid #ccc;">{}</td>'
                '<td style="padding:3px 8px;border:1px solid #ccc;">{}</td>'
                '<td style="padding:3px 8px;border:1px solid #ccc;">{}</td></tr>',
                rows,
            ),
        )

    @admin.display(description="Raw Upstream Evidence (Append-Only)")
    def raw_source_record_preview(self, obj: MutashabihatOccurrence):
        return _render_raw_record_json(obj.raw_source_record if obj else None)

    @admin.display(description="Editorial Correction History")
    def editorial_correction_history_panel(self, obj: MutashabihatOccurrence):
        return _render_editorial_history_table(obj) if obj and obj.pk else "—"

    def _run_occ_confirmation_action(
        self,
        request,
        queryset,
        *,
        action_name: str,
        title: str,
        required_perm: str,
        allow_range_inputs: bool = False,
        handler=None,
    ):
        if not (request.user.is_authenticated and request.user.is_active and request.user.has_perm(required_perm)):
            raise PermissionDenied(
                f"Account '{request.user.get_username()}' lacks required permission '{required_perm}'."
            )

        if request.POST.get("apply_confirmed") == "1":
            if allow_range_inputs and request.POST.get("approve_after_correction") == "1":
                if not self.has_approve_mutashabihat_occurrence_permission(request):
                    raise PermissionDenied(
                        f"Account '{request.user.get_username()}' lacks 'quran_core.approve_mutashabihat_occurrence' "
                        "required to approve after range correction."
                    )
            reason = request.POST.get("reason", "").strip()
            evidence = request.POST.get("supporting_evidence", "").strip()
            # Always bind reviewer identity strictly to request.user (never form input!)
            reviewer_user = request.user
            ok = 0
            for occ in queryset.select_related("phrase", "ayah", "source_version", "source_version__resource"):
                try:
                    handler(occ, reviewer_user, reason, evidence, request.POST)
                    ok += 1
                except PermissionDenied:
                    raise
                except Exception as exc:
                    self.message_user(
                        request,
                        f"Occurrence {occ}: {exc}",
                        level=messages.ERROR,
                    )
            if ok:
                self.message_user(
                    request,
                    f"Recorded editorial action '{action_name}' on {ok} occurrence(s) by authenticated reviewer '{reviewer_user.get_username()}'.",
                    level=messages.SUCCESS,
                )
            return None

        preview_rows = [
            {
                "label": f"Phrase #{o.phrase.external_phrase_id} @ {o.ayah.verse_key} (seq={o.raw_sequence_index})",
                "review_status": o.review_status,
                "original_range": f"[{o.original_word_from}..{o.original_word_to}]",
                "effective_range": f"[{o.word_from}..{o.word_to}]",
            }
            for o in queryset.select_related("phrase", "ayah")[:100]
        ]
        first_o = queryset.first()
        return render(
            request,
            "admin/quran_core/mutashabihat_action_confirm.html",
            {
                **self.admin_site.each_context(request),
                "title": title,
                "action_name": action_name,
                "queryset": queryset,
                "preview_rows": preview_rows,
                "allow_range_inputs": allow_range_inputs,
                "can_approve_after_correction": self.has_approve_mutashabihat_occurrence_permission(request),
                "default_word_from": first_o.word_from if (allow_range_inputs and first_o) else "",
                "default_word_to": (
                    min(first_o.word_to, first_o.ayah.semantic_words_count)
                    if (allow_range_inputs and first_o)
                    else ""
                ),
            },
        )

    @admin.action(
        description="Confirm occurrence relationship (with confirmation & evidence)",
        permissions=["approve_mutashabihat_occurrence"],
    )
    def action_confirm_occurrences(self, request, queryset):
        return self._run_occ_confirmation_action(
            request,
            queryset,
            action_name="action_confirm_occurrences",
            title="Confirm Mutashabihat Occurrences",
            required_perm="quran_core.approve_mutashabihat_occurrence",
            handler=lambda o, user, rsn, ev, post: confirm_occurrence_relationship(
                o, reviewer_user=user, reason=rsn, supporting_evidence=ev
            ),
        )

    @admin.action(
        description="Apply authoritative occurrence range correction (with confirmation)",
        permissions=["review_mutashabihat_occurrence"],
    )
    def action_correct_occurrence_range(self, request, queryset):
        if queryset.count() != 1:
            self.message_user(
                request,
                "Select exactly one MutashabihatOccurrence when applying a range correction.",
                level=messages.WARNING,
            )
            return None
        return self._run_occ_confirmation_action(
            request,
            queryset,
            action_name="action_correct_occurrence_range",
            title="Apply Authoritative Occurrence Range Correction",
            required_perm="quran_core.review_mutashabihat_occurrence",
            allow_range_inputs=True,
            handler=lambda o, user, rsn, ev, post: apply_occurrence_range_correction(
                o,
                new_word_from=int(post.get("new_word_from", 0)),
                new_word_to=int(post.get("new_word_to", 0)),
                reviewer_user=user,
                reason=rsn,
                supporting_evidence=ev,
                approve=post.get("approve_after_correction") == "1",
            ),
        )

    @admin.action(
        description="Exclude selected invalid/unwanted occurrences (with confirmation)",
        permissions=["review_mutashabihat_occurrence"],
    )
    def action_exclude_occurrences(self, request, queryset):
        return self._run_occ_confirmation_action(
            request,
            queryset,
            action_name="action_exclude_occurrences",
            title="Exclude Mutashabihat Occurrences From Publication",
            required_perm="quran_core.review_mutashabihat_occurrence",
            handler=lambda o, user, rsn, ev, post: exclude_occurrence(
                o, reviewer_user=user, reason=rsn, supporting_evidence=ev
            ),
        )

    @admin.action(
        description="Resolve exact duplicate occurrences (deduplicate_publish)",
        permissions=["review_mutashabihat_occurrence"],
    )
    def action_resolve_duplicates(self, request, queryset):
        return self._run_occ_confirmation_action(
            request,
            queryset,
            action_name="action_resolve_duplicates",
            title="Resolve Exact Duplicate Occurrences",
            required_perm="quran_core.review_mutashabihat_occurrence",
            handler=lambda o, user, rsn, ev, post: resolve_duplicate_occurrence(
                o, reviewer_user=user, reason=rsn, supporting_evidence=ev
            ),
        )

    @admin.action(
        description="Defer selected occurrences for further review",
        permissions=["review_mutashabihat_occurrence"],
    )
    def action_defer_occurrences(self, request, queryset):
        return self._run_occ_confirmation_action(
            request,
            queryset,
            action_name="action_defer_occurrences",
            title="Defer Mutashabihat Occurrences",
            required_perm="quran_core.review_mutashabihat_occurrence",
            handler=lambda o, user, rsn, ev, post: defer_review(
                o, reviewer_user=user, reason=rsn, supporting_evidence=ev
            ),
        )

    @admin.action(
        description="Reject selected occurrences (with confirmation & evidence)",
        permissions=["review_mutashabihat_occurrence"],
    )
    def action_reject_occurrences(self, request, queryset):
        return self._run_occ_confirmation_action(
            request,
            queryset,
            action_name="action_reject_occurrences",
            title="Reject Unsupported Mutashabihat Occurrences",
            required_perm="quran_core.review_mutashabihat_occurrence",
            handler=lambda o, user, rsn, ev, post: reject_relationship(
                o, reviewer_user=user, reason=rsn, supporting_evidence=ev
            ),
        )



# =====================================================================
# PHASE 4 — MUSHAF EDITION, SHARED LAYOUT & RENDER PROFILE ADMIN
# =====================================================================


@admin.register(MushafEdition)
class MushafEditionAdmin(admin.ModelAdmin):
    list_display = (
        "code",
        "corpus",
        "name_arabic",
        "name_english",
        "expected_page_count",
        "nominal_lines_per_page",
        "is_default",
        "created_at",
    )
    list_filter = ("corpus", "is_default")
    search_fields = ("code", "name_arabic", "name_english", "source_attribution")
    list_select_related = ("corpus",)
    readonly_fields = ("created_at",)
    list_per_page = 50


@admin.register(MushafLayoutVersion)
class MushafLayoutVersionAdmin(admin.ModelAdmin):
    list_display = (
        "edition",
        "version",
        "validation_status",
        "is_active",
        "page_count",
        "line_count",
        "ayah_line_count",
        "surah_heading_count",
        "basmallah_line_count",
        "covered_token_count",
        "distribution_eligible",
        "short_content_sha",
    )
    list_filter = ("edition", "validation_status", "is_active", "distribution_eligible")
    search_fields = ("edition__code", "version", "layout_source_sha256", "content_sha256")
    list_select_related = ("edition", "edition__corpus", "source_version", "import_batch")
    raw_id_fields = ("source_version", "import_batch")
    filter_horizontal = ("equivalent_source_versions",)
    list_per_page = 50

    @admin.display(description="Content SHA-256")
    def short_content_sha(self, obj: MushafLayoutVersion) -> str:
        return obj.content_sha256[:16] if obj.content_sha256 else "—"

    def get_readonly_fields(self, request, obj=None):
        base = [
            "created_at",
            "layout_source_sha256",
            "content_sha256",
            "page_count",
            "line_count",
            "ayah_line_count",
            "surah_heading_count",
            "basmallah_line_count",
            "covered_token_count",
            "source_info_json",
            "validation_report_json",
        ]
        if obj is not None and obj.is_immutable():
            return base + ["edition", "version", "source_version", "import_batch", "validation_status"]
        return base

    def has_delete_permission(self, request, obj=None):
        if obj is not None and obj.is_immutable():
            return False
        return super().has_delete_permission(request, obj=obj)


@admin.register(MushafPage)
class MushafPageAdmin(admin.ModelAdmin):
    list_display = (
        "page_number",
        "layout_version",
        "line_count",
        "first_ayah_key",
        "last_ayah_key",
        "token_span",
        "primary_juz",
        "primary_hizb",
        "primary_rub",
    )
    list_filter = ("layout_version", "line_count", "primary_juz")
    search_fields = (
        "page_number",
        "first_ayah__verse_key",
        "last_ayah__verse_key",
        "first_token__location",
        "last_token__location",
        "layout_version__edition__code",
    )
    list_select_related = (
        "layout_version",
        "layout_version__edition",
        "first_ayah",
        "last_ayah",
        "first_token",
        "last_token",
    )
    raw_id_fields = ("layout_version", "first_token", "last_token", "first_ayah", "last_ayah")
    list_per_page = 50

    @admin.display(description="First Ayah", ordering="first_ayah__number_in_corpus")
    def first_ayah_key(self, obj: MushafPage) -> str:
        return obj.first_ayah.verse_key if obj.first_ayah_id else "—"

    @admin.display(description="Last Ayah", ordering="last_ayah__number_in_corpus")
    def last_ayah_key(self, obj: MushafPage) -> str:
        return obj.last_ayah.verse_key if obj.last_ayah_id else "—"

    @admin.display(description="Token Span")
    def token_span(self, obj: MushafPage) -> str:
        if obj.first_global_token_index and obj.last_global_token_index:
            return f"#{obj.first_global_token_index}..#{obj.last_global_token_index}"
        return "—"

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False


@admin.register(MushafLine)
class MushafLineAdmin(admin.ModelAdmin):
    list_display = (
        "page_num",
        "line_number",
        "line_type",
        "is_centered",
        "surah_heading",
        "token_range_display",
        "layout_version",
    )
    list_filter = ("layout_version", "line_type", "is_centered", "page__primary_juz")
    search_fields = (
        "page__page_number",
        "line_number",
        "surah__surah_number",
        "surah__name_arabic",
        "first_token__location",
        "last_token__location",
        "first_token__ayah__verse_key",
        "last_token__ayah__verse_key",
    )
    list_select_related = (
        "layout_version",
        "layout_version__edition",
        "page",
        "surah",
        "first_token",
        "last_token",
    )
    raw_id_fields = ("layout_version", "page", "first_token", "last_token", "surah")
    list_per_page = 50
    show_full_result_count = False

    @admin.display(description="Page", ordering="page__page_number")
    def page_num(self, obj: MushafLine) -> int:
        return obj.page.page_number

    @admin.display(description="Surah Heading")
    def surah_heading(self, obj: MushafLine) -> str:
        if obj.surah_id:
            return f"{obj.surah.surah_number}. {obj.surah.name_arabic}"
        return "—"

    @admin.display(description="Token Range")
    def token_range_display(self, obj: MushafLine) -> str:
        if obj.first_token_id and obj.last_token_id:
            return (
                f"{obj.first_token.location}..{obj.last_token.location} "
                f"(#{obj.first_global_token_index}..#{obj.last_global_token_index})"
            )
        return "—"

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False


@admin.register(RenderProfile)
class RenderProfileAdmin(admin.ModelAdmin):
    list_display = (
        "code",
        "version",
        "reading_mode",
        "rendering_engine",
        "algorithm_version",
        "script_variant",
        "layout_version",
        "font_pack",
        "is_private_research_only",
        "distribution_eligible",
        "validation_status",
        "is_active",
    )
    list_filter = (
        "corpus",
        "reading_mode",
        "rendering_engine",
        "validation_status",
        "is_private_research_only",
        "distribution_eligible",
        "is_active",
    )
    search_fields = ("code", "version", "display_name", "algorithm_version", "profile_sha256")
    list_select_related = (
        "corpus",
        "script_variant",
        "layout_version",
        "layout_version__edition",
        "font_pack",
        "surah_header_pack",
        "juz_header_pack",
    )
    raw_id_fields = ("script_variant", "layout_version", "font_pack", "surah_header_pack", "juz_header_pack")
    list_per_page = 50

    def get_readonly_fields(self, request, obj=None):
        base = ["created_at", "profile_sha256", "required_assets_json", "renderer_config_json"]
        if obj is not None and obj.is_immutable():
            return base + [
                "code",
                "version",
                "corpus",
                "reading_mode",
                "script_variant",
                "layout_version",
                "font_pack",
                "surah_header_pack",
                "juz_header_pack",
                "rendering_engine",
                "algorithm_version",
                "is_private_research_only",
                "validation_status",
            ]
        return base

    def has_delete_permission(self, request, obj=None):
        if obj is not None and obj.is_immutable():
            return False
        return super().has_delete_permission(request, obj=obj)


@admin.register(ContentReleaseMushafLayout)
class ContentReleaseMushafLayoutAdmin(admin.ModelAdmin):
    list_display = (
        "release",
        "edition_code",
        "pinned_layout_version",
        "pinned_page_count",
        "pinned_line_count",
        "pinned_covered_token_count",
        "pinned_distribution_eligible",
        "pinned_at",
    )
    list_filter = ("edition_code", "pinned_distribution_eligible")
    search_fields = ("release__release_id", "edition_code", "pinned_layout_version", "pinned_content_sha256")
    list_select_related = ("release", "layout_version", "layout_version__edition")
    raw_id_fields = ("release", "layout_version")
    readonly_fields = (
        "edition_code",
        "pinned_layout_version",
        "pinned_layout_source_sha256",
        "pinned_content_sha256",
        "pinned_page_count",
        "pinned_line_count",
        "pinned_covered_token_count",
        "pinned_distribution_eligible",
        "pinned_attribution_json",
        "pinned_at",
    )


@admin.register(ContentReleaseRenderProfile)
class ContentReleaseRenderProfileAdmin(admin.ModelAdmin):
    list_display = (
        "release",
        "profile_code",
        "pinned_profile_version",
        "pinned_reading_mode",
        "pinned_rendering_engine",
        "pinned_algorithm_version",
        "pinned_distribution_eligible",
        "pinned_at",
    )
    list_filter = ("pinned_reading_mode", "pinned_rendering_engine", "pinned_distribution_eligible")
    search_fields = ("release__release_id", "profile_code", "pinned_profile_version", "pinned_profile_sha256")
    list_select_related = ("release", "render_profile")
    raw_id_fields = ("release", "render_profile")
    readonly_fields = (
        "profile_code",
        "pinned_profile_version",
        "pinned_reading_mode",
        "pinned_rendering_engine",
        "pinned_algorithm_version",
        "pinned_profile_sha256",
        "pinned_distribution_eligible",
        "pinned_inputs_snapshot_json",
        "pinned_at",
    )
