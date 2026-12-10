"""Foundational and Phase 2 Django Admin registrations with immutability and queryset safeguards."""

from __future__ import annotations

from django.contrib import admin
from django.utils.html import format_html, format_html_join

from .models import (
    AssetFile,
    AssetPack,
    Ayah,
    AyahSearchProfile,
    ContentRelease,
    ContentReleaseAssetPack,
    ContentReleaseCorrection,
    ContentReleaseScriptVariant,
    ContentReleaseSearchProfile,
    ContentReleaseSourceVersion,
    EditorialCorrection,
    QuranCorpus,
    QuranDivision,
    QuranToken,
    RawSourceRecord,
    ReleaseChannel,
    ScriptFontCompatibility,
    ScriptVariant,
    SearchProfileVersion,
    SourceImportBatch,
    SourceResource,
    SourceVersion,
    Surah,
    TokenScriptText,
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
