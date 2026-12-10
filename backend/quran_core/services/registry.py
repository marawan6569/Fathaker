"""Authoritative QUL resource attribution, provenance, and rights registry definitions."""

from __future__ import annotations

import datetime
import hashlib
from dataclasses import dataclass
from pathlib import Path

from django.db import transaction

from ..models import AssetFile, AssetPack, SourceResource, SourceVersion, canonical_json_sha256


@dataclass(frozen=True)
class ResourceSpec:
    key: str
    code: str
    provider: str
    display_name: str
    official_url: str
    resource_kind: str
    version_label: str
    upstream_updated_on: datetime.date | None
    archive_relpath: str
    extracted_relpath: str
    flat_filename: str
    original_authors: str
    required_attribution: str
    copyright_notice: str
    license_name: str
    license_url: str
    upstream_licence_field: str
    license_evidence: str
    rights_status: str
    rights_cleared: bool


PHASE1_FOUNDATION_RESOURCES: tuple[ResourceSpec, ...] = (
    ResourceSpec(
        key="surah_names",
        code="qul-quran-metadata-surah-names",
        provider="QUL (Tarteel AI)",
        display_name="Surah names",
        official_url="https://qul.tarteel.ai/resources/quran-metadata/surah-names",
        resource_kind="quran_metadata",
        version_label="qul-2025-07-16",
        upstream_updated_on=datetime.date(2025, 7, 16),
        archive_relpath="quran-metadata/surah-names/quran-metadata-surah-name.json.zip",
        extracted_relpath="quran-metadata/surah-names/quran-metadata-surah-name.json.zip__ext/quran-metadata-surah-name.json",
        flat_filename="quran-metadata-surah-name.json",
        original_authors="Quranic Universal Library (QUL) / Tarteel AI contributors",
        required_attribution=(
            "Surah names, via Quranic Universal Library (QUL): "
            "https://qul.tarteel.ai/resources/quran-metadata/surah-names?tab=licence"
        ),
        copyright_notice="",
        license_name="Unspecified on QUL (licence: null)",
        license_url="https://qul.tarteel.ai/resources/quran-metadata/surah-names?tab=licence",
        upstream_licence_field="null",
        license_evidence=(
            "QUL metadata records licence=null with attribution string only; "
            "written confirmation required before public redistribution."
        ),
        rights_status="unresolved_gate",
        rights_cleared=False,
    ),
    ResourceSpec(
        key="ayah",
        code="qul-quran-metadata-ayah",
        provider="QUL (Tarteel AI)",
        display_name="Ayah",
        official_url="https://qul.tarteel.ai/resources/quran-metadata/ayah",
        resource_kind="quran_metadata",
        version_label="qul-2025-07-16",
        upstream_updated_on=datetime.date(2025, 7, 16),
        archive_relpath="quran-metadata/ayah/quran-metadata-ayah.json.zip",
        extracted_relpath="quran-metadata/ayah/quran-metadata-ayah.json.zip__ext/quran-metadata-ayah.json",
        flat_filename="quran-metadata-ayah.json",
        original_authors="Quranic Universal Library (QUL) / Tarteel AI contributors",
        required_attribution=(
            "Ayah, via Quranic Universal Library (QUL): "
            "https://qul.tarteel.ai/resources/quran-metadata/ayah?tab=licence"
        ),
        copyright_notice="",
        license_name="Unspecified on QUL (licence: null)",
        license_url="https://qul.tarteel.ai/resources/quran-metadata/ayah?tab=licence",
        upstream_licence_field="null",
        license_evidence=(
            "QUL metadata records licence=null with attribution string only; "
            "written confirmation required before public redistribution."
        ),
        rights_status="unresolved_gate",
        rights_cleared=False,
    ),
    ResourceSpec(
        key="wbw_tokens",
        code="qul-kfgqpc-hafs-wbw",
        provider="QUL (Tarteel AI)",
        display_name="KFGQPC Hafs script - Word by word",
        official_url="https://qul.tarteel.ai/resources/quran-script/kfgqpc-hafs-script-word-by-word",
        resource_kind="quran_script",
        version_label="qul-2025-05-28",
        upstream_updated_on=datetime.date(2025, 5, 28),
        archive_relpath="quran-script/kfgqpc-hafs-script-word-by-word/qpc-hafs-word-by-word.json.zip",
        extracted_relpath="quran-script/kfgqpc-hafs-script-word-by-word/qpc-hafs-word-by-word.json.zip__ext/qpc-hafs-word-by-word.json",
        flat_filename="qpc-hafs-word-by-word.json",
        original_authors="King Fahd Glorious Quran Printing Complex (KFGQPC) / QUL",
        required_attribution=(
            "KFGQPC Hafs script - Word by word, via Quranic Universal Library (QUL): "
            "https://qul.tarteel.ai/resources/quran-script/kfgqpc-hafs-script-word-by-word?tab=licence"
        ),
        copyright_notice="",
        license_name="Unspecified on QUL (licence: null)",
        license_url="https://qul.tarteel.ai/resources/quran-script/kfgqpc-hafs-script-word-by-word?tab=licence",
        upstream_licence_field="null",
        license_evidence=(
            "QUL metadata records licence=null with attribution string only; "
            "used in Phase 1 strictly for canonical token identities/positions; "
            "written confirmation required before public redistribution."
        ),
        rights_status="unresolved_gate",
        rights_cleared=False,
    ),
    ResourceSpec(
        key="juz",
        code="qul-quran-metadata-juz",
        provider="QUL (Tarteel AI)",
        display_name="Juz",
        official_url="https://qul.tarteel.ai/resources/quran-metadata/juz",
        resource_kind="quran_metadata",
        version_label="qul-2025-05-26",
        upstream_updated_on=datetime.date(2025, 5, 26),
        archive_relpath="quran-metadata/juz/quran-metadata-juz.json.zip",
        extracted_relpath="quran-metadata/juz/quran-metadata-juz.json.zip__ext/quran-metadata-juz.json",
        flat_filename="quran-metadata-juz.json",
        original_authors="Quranic Universal Library (QUL) / Tarteel AI contributors",
        required_attribution=(
            "Juz, via Quranic Universal Library (QUL): "
            "https://qul.tarteel.ai/resources/quran-metadata/juz?tab=licence"
        ),
        copyright_notice="",
        license_name="Unspecified on QUL (licence: null)",
        license_url="https://qul.tarteel.ai/resources/quran-metadata/juz?tab=licence",
        upstream_licence_field="null",
        license_evidence="QUL metadata records licence=null; written confirmation required before public redistribution.",
        rights_status="unresolved_gate",
        rights_cleared=False,
    ),
    ResourceSpec(
        key="hizb",
        code="qul-quran-metadata-hizb",
        provider="QUL (Tarteel AI)",
        display_name="Hizb",
        official_url="https://qul.tarteel.ai/resources/quran-metadata/hizb",
        resource_kind="quran_metadata",
        version_label="qul-2025-05-26",
        upstream_updated_on=datetime.date(2025, 5, 26),
        archive_relpath="quran-metadata/hizb/quran-metadata-hizb.json.zip",
        extracted_relpath="quran-metadata/hizb/quran-metadata-hizb.json.zip__ext/quran-metadata-hizb.json",
        flat_filename="quran-metadata-hizb.json",
        original_authors="Quranic Universal Library (QUL) / Tarteel AI contributors",
        required_attribution=(
            "Hizb, via Quranic Universal Library (QUL): "
            "https://qul.tarteel.ai/resources/quran-metadata/hizb?tab=licence"
        ),
        copyright_notice="",
        license_name="Unspecified on QUL (licence: null)",
        license_url="https://qul.tarteel.ai/resources/quran-metadata/hizb?tab=licence",
        upstream_licence_field="null",
        license_evidence="QUL metadata records licence=null; written confirmation required before public redistribution.",
        rights_status="unresolved_gate",
        rights_cleared=False,
    ),
    ResourceSpec(
        key="rub",
        code="qul-quran-metadata-rub",
        provider="QUL (Tarteel AI)",
        display_name="Rub",
        official_url="https://qul.tarteel.ai/resources/quran-metadata/rub",
        resource_kind="quran_metadata",
        version_label="qul-2025-05-26",
        upstream_updated_on=datetime.date(2025, 5, 26),
        archive_relpath="quran-metadata/rub/quran-metadata-rub.json.zip",
        extracted_relpath="quran-metadata/rub/quran-metadata-rub.json.zip__ext/quran-metadata-rub.json",
        flat_filename="quran-metadata-rub.json",
        original_authors="Quranic Universal Library (QUL) / Tarteel AI contributors",
        required_attribution=(
            "Rub, via Quranic Universal Library (QUL): "
            "https://qul.tarteel.ai/resources/quran-metadata/rub?tab=licence"
        ),
        copyright_notice="",
        license_name="Unspecified on QUL (licence: null)",
        license_url="https://qul.tarteel.ai/resources/quran-metadata/rub?tab=licence",
        upstream_licence_field="null",
        license_evidence="QUL metadata records licence=null; written confirmation required before public redistribution.",
        rights_status="unresolved_gate",
        rights_cleared=False,
    ),
    ResourceSpec(
        key="manzil",
        code="qul-quran-metadata-manzil",
        provider="QUL (Tarteel AI)",
        display_name="Manzil",
        official_url="https://qul.tarteel.ai/resources/quran-metadata/manzil",
        resource_kind="quran_metadata",
        version_label="qul-2025-05-26",
        upstream_updated_on=datetime.date(2025, 5, 26),
        archive_relpath="quran-metadata/manzil/quran-metadata-manzil.json.zip",
        extracted_relpath="quran-metadata/manzil/quran-metadata-manzil.json.zip__ext/quran-metadata-manzil.json",
        flat_filename="quran-metadata-manzil.json",
        original_authors="Quranic Universal Library (QUL) / Tarteel AI contributors",
        required_attribution=(
            "Manzil, via Quranic Universal Library (QUL): "
            "https://qul.tarteel.ai/resources/quran-metadata/manzil?tab=licence"
        ),
        copyright_notice="",
        license_name="Unspecified on QUL (licence: null)",
        license_url="https://qul.tarteel.ai/resources/quran-metadata/manzil?tab=licence",
        upstream_licence_field="null",
        license_evidence="QUL metadata records licence=null; written confirmation required before public redistribution.",
        rights_status="unresolved_gate",
        rights_cleared=False,
    ),
    ResourceSpec(
        key="ruku",
        code="qul-quran-metadata-ruku",
        provider="QUL (Tarteel AI)",
        display_name="Ruku",
        official_url="https://qul.tarteel.ai/resources/quran-metadata/ruku",
        resource_kind="quran_metadata",
        version_label="qul-2025-05-26",
        upstream_updated_on=datetime.date(2025, 5, 26),
        archive_relpath="quran-metadata/ruku/quran-metadata-ruku.json.zip",
        extracted_relpath="quran-metadata/ruku/quran-metadata-ruku.json.zip__ext/quran-metadata-ruku.json",
        flat_filename="quran-metadata-ruku.json",
        original_authors="Quranic Universal Library (QUL) / Tarteel AI contributors",
        required_attribution=(
            "Ruku, via Quranic Universal Library (QUL): "
            "https://qul.tarteel.ai/resources/quran-metadata/ruku?tab=licence"
        ),
        copyright_notice="",
        license_name="Unspecified on QUL (licence: null)",
        license_url="https://qul.tarteel.ai/resources/quran-metadata/ruku?tab=licence",
        upstream_licence_field="null",
        license_evidence="QUL metadata records licence=null; written confirmation required before public redistribution.",
        rights_status="unresolved_gate",
        rights_cleared=False,
    ),
    ResourceSpec(
        key="sajda",
        code="qul-quran-metadata-sajda",
        provider="QUL (Tarteel AI)",
        display_name="Sajda",
        official_url="https://qul.tarteel.ai/resources/quran-metadata/sajda",
        resource_kind="quran_metadata",
        version_label="qul-2025-05-26",
        upstream_updated_on=datetime.date(2025, 5, 26),
        archive_relpath="quran-metadata/sajda/quran-metadata-sajda.json.zip",
        extracted_relpath="quran-metadata/sajda/quran-metadata-sajda.json.zip__ext/quran-metadata-sajda.json",
        flat_filename="quran-metadata-sajda.json",
        original_authors="Quranic Universal Library (QUL) / Tarteel AI contributors",
        required_attribution=(
            "Sajda, via Quranic Universal Library (QUL): "
            "https://qul.tarteel.ai/resources/quran-metadata/sajda?tab=licence"
        ),
        copyright_notice="",
        license_name="Unspecified on QUL (licence: null)",
        license_url="https://qul.tarteel.ai/resources/quran-metadata/sajda?tab=licence",
        upstream_licence_field="null",
        license_evidence="QUL metadata records licence=null; written confirmation required before public redistribution.",
        rights_status="unresolved_gate",
        rights_cleared=False,
    ),
)

PHASE1_RESOURCE_MAP: dict[str, ResourceSpec] = {spec.key: spec for spec in PHASE1_FOUNDATION_RESOURCES}


@dataclass(frozen=True)
class ScriptResourceSpec:
    script_code: str
    resource_spec: ResourceSpec
    display_name: str
    encoding_kind: str
    unicode_policy: str
    token_join_separator: str
    end_marker_has_ornament: bool
    is_canonical_copy_text: bool
    is_searchable_text: bool
    import_by_default: bool
    private_research_only: bool
    recommended_font_pack_code: str
    ingestion_decision_note: str


PHASE2_SCRIPT_SPECS: tuple[ScriptResourceSpec, ...] = (
    ScriptResourceSpec(
        script_code="qpc_hafs",
        resource_spec=PHASE1_RESOURCE_MAP["wbw_tokens"],
        display_name="KFGQPC Hafs Unicode (Word-by-Word)",
        encoding_kind="unicode",
        unicode_policy="preserve_raw",
        token_join_separator=" ",
        end_marker_has_ornament=False,
        is_canonical_copy_text=True,
        is_searchable_text=True,
        import_by_default=True,
        private_research_only=False,
        recommended_font_pack_code="font-qpc-hafs-uthmanic",
        ingestion_decision_note=(
            "Primary canonical Unicode representation for flexible reading, canonical copy text, "
            "and Uthmani-derived search profiles. Matches UthmanicHafs_V22.woff2 with 0 missing codepoints."
        ),
    ),
    ScriptResourceSpec(
        script_code="digital_khatt_v2",
        resource_spec=ResourceSpec(
            key="digital_khatt_v2_wbw",
            code="qul-digital-khatt-v2-wbw",
            provider="QUL (Tarteel AI)",
            display_name="Digital Khatt V2 script - Word by word",
            official_url="https://qul.tarteel.ai/resources/quran-script/digital-khatt-v2-script-word-by-word",
            resource_kind="quran_script",
            version_label="qul-2025-05-28",
            upstream_updated_on=datetime.date(2025, 5, 28),
            archive_relpath="quran-script/digital-khatt-v2-script-word-by-word/digital-khatt-v2.json.zip",
            extracted_relpath="quran-script/digital-khatt-v2-script-word-by-word/digital-khatt-v2.json.zip__ext/digital-khatt-v2.json",
            flat_filename="digital-khatt-v2.json",
            original_authors="Digital Khatt (Amine Anane) / QUL (Tarteel AI)",
            required_attribution=(
                "Digital Khatt  V2 script - Word by word, via Quranic Universal Library (QUL): "
                "https://qul.tarteel.ai/resources/quran-script/digital-khatt-v2-script-word-by-word?tab=licence"
            ),
            copyright_notice="",
            license_name="Unspecified on QUL (licence: null)",
            license_url="https://qul.tarteel.ai/resources/quran-script/digital-khatt-v2-script-word-by-word?tab=licence",
            upstream_licence_field="null",
            license_evidence=(
                "QUL metadata records licence=null with attribution string only; "
                "written confirmation required before public redistribution."
            ),
            rights_status="unresolved_gate",
            rights_cleared=False,
        ),
        display_name="Digital Khatt V2 Unicode (1421H Madani Word-by-Word)",
        encoding_kind="unicode",
        unicode_policy="preserve_raw_dk_nfd",
        token_join_separator=" ",
        end_marker_has_ornament=True,
        is_canonical_copy_text=False,
        is_searchable_text=True,
        import_by_default=True,
        private_research_only=False,
        recommended_font_pack_code="font-digital-khatt-v2",
        ingestion_decision_note=(
            "Primary Unicode script for the future 1421H 15-line printed Mushaf renderer. "
            "Preserves NFD-style decomposed hamza sequences and U+034F CGJ verbatim; matches DigitalKhattV2.otf with 0 missing codepoints."
        ),
    ),
    ScriptResourceSpec(
        script_code="qpc_v2_glyph",
        resource_spec=ResourceSpec(
            key="qpc_v2_glyph_wbw",
            code="qul-qpc-v2-glyph-wbw",
            provider="QUL (Tarteel AI)",
            display_name="QPC V2 Glyph - Word by Word",
            official_url="https://qul.tarteel.ai/resources/quran-script/qpc-v2-glyph-word-by-word",
            resource_kind="quran_script",
            version_label="qul-2025-05-28",
            upstream_updated_on=datetime.date(2025, 5, 28),
            archive_relpath="quran-script/qpc-v2-glyph-word-by-word/qpc-v2.json.zip",
            extracted_relpath="quran-script/qpc-v2-glyph-word-by-word/qpc-v2.json.zip__ext/qpc-v2.json",
            flat_filename="qpc-v2.json",
            original_authors="King Fahd Glorious Quran Printing Complex (KFGQPC) / QUL",
            required_attribution=(
                "QPC V2 Glyph - Word by Word, via Quranic Universal Library (QUL): "
                "https://qul.tarteel.ai/resources/quran-script/qpc-v2-glyph-word-by-word?tab=licence"
            ),
            copyright_notice="",
            license_name="Unspecified on QUL (licence: null; paired with KFGQPC Test Font)",
            license_url="https://qul.tarteel.ai/resources/quran-script/qpc-v2-glyph-word-by-word?tab=licence",
            upstream_licence_field="null",
            license_evidence=(
                "QUL metadata records licence=null and paired 604-page fonts carry 'Test Font, KFGQPC' metadata; "
                "private research only — distribution_eligible=False until written rights clearance."
            ),
            rights_status="unresolved_gate",
            rights_cleared=False,
        ),
        display_name="KFGQPC V2 Page-Font-Dependent Glyph (Arabic Presentation Forms-A — Private Research Only)",
        encoding_kind="page_font_glyph",
        unicode_policy="page_font_bound_glyph",
        token_join_separator=" ",
        end_marker_has_ornament=False,
        is_canonical_copy_text=False,
        is_searchable_text=False,
        import_by_default=True,
        private_research_only=True,
        recommended_font_pack_code="font-qpc-v2-604-woff2",
        ingestion_decision_note=(
            "Imported strictly for private research and 604-page fontTools compatibility validation. "
            "Encodes page-specific word glyphs in Arabic Presentation Forms-A (U+FC41..U+FCFC, NOT Unicode PUA); "
            "blocked from copy/search by explicit encoding_kind='page_font_glyph' semantics and disabled for public distribution."
        ),
    ),
    ScriptResourceSpec(
        script_code="uthmani",
        resource_spec=ResourceSpec(
            key="uthmani_wbw",
            code="qul-uthmani-wbw",
            provider="QUL (Tarteel AI)",
            display_name="Uthmani (Word by word)",
            official_url="https://qul.tarteel.ai/resources/quran-script/uthmani-word-by-word",
            resource_kind="quran_script",
            version_label="qul-2025-05-28",
            upstream_updated_on=datetime.date(2025, 5, 28),
            archive_relpath="quran-script/uthmani-word-by-word/uthmani.json.zip",
            extracted_relpath="quran-script/uthmani-word-by-word/uthmani.json.zip__ext/uthmani.json",
            flat_filename="uthmani.json",
            original_authors="Quranic Universal Library (QUL) / me_quran script contributors",
            required_attribution=(
                "Uthmani (Word by word), via Quranic Universal Library (QUL): "
                "https://qul.tarteel.ai/resources/quran-script/uthmani-word-by-word?tab=licence"
            ),
            copyright_notice="",
            license_name="Unspecified on QUL (licence: null)",
            license_url="https://qul.tarteel.ai/resources/quran-script/uthmani-word-by-word?tab=licence",
            upstream_licence_field="null",
            license_evidence=(
                "QUL metadata records licence=null (tagged me_quran). Source provenance retained without "
                "default TokenScriptText duplication because qpc_hafs and digital_khatt_v2 cover all active "
                "render/copy/search requirements and uthmani misses glyphs in both cleared fonts."
            ),
            rights_status="unresolved_gate",
            rights_cleared=False,
        ),
        display_name="Uthmani me_quran Unicode (Provenance Retained — Deferred)",
        encoding_kind="unicode",
        unicode_policy="preserve_raw",
        token_join_separator=" ",
        end_marker_has_ornament=False,
        is_canonical_copy_text=False,
        is_searchable_text=True,
        import_by_default=False,
        private_research_only=False,
        recommended_font_pack_code="",
        ingestion_decision_note=(
            "NOT imported into TokenScriptText by default: targets the older me_quran font (not shipped), "
            "misses U+0622 in UthmanicHafs_V22 and U+06EA/U+06EB/U+200F in DigitalKhattV2, inserts 4,362 extra "
            "spaces before pause marks, and adds no search or rendering value beyond qpc_hafs + digital_khatt_v2. "
            "Full SourceResource/SourceVersion provenance is retained and opt-in import remains supported."
        ),
    ),
)

PHASE2_SCRIPT_SPEC_MAP: dict[str, ScriptResourceSpec] = {
    spec.script_code: spec for spec in PHASE2_SCRIPT_SPECS
}

DIGITAL_KHATT_V2_AYAH_SPEC = ResourceSpec(
    key="digital_khatt_v2_ayah",
    code="qul-digital-khatt-v2-ayah",
    provider="QUL (Tarteel AI)",
    display_name="Digital Khatt v2 script - Ayah by ayah",
    official_url="https://qul.tarteel.ai/resources/quran-script/digital-khatt-v2-script-ayah-by-ayah",
    resource_kind="quran_script",
    version_label="qul-2025-05-27",
    upstream_updated_on=datetime.date(2025, 5, 27),
    archive_relpath="quran-script/digital-khatt-v2-script-ayah-by-ayah/digital-khatt-v2.json.zip",
    extracted_relpath="quran-script/digital-khatt-v2-script-ayah-by-ayah/digital-khatt-v2.json.zip__ext/digital-khatt-v2.json",
    flat_filename="digital-khatt-v2-ayah.json",
    original_authors="Digital Khatt (Amine Anane) / QUL (Tarteel AI)",
    required_attribution=(
        "Digital Khatt v2 script - Ayah by ayah, via Quranic Universal Library (QUL): "
        "https://qul.tarteel.ai/resources/quran-script/digital-khatt-v2-script-ayah-by-ayah?tab=licence"
    ),
    copyright_notice="",
    license_name="Unspecified on QUL (licence: null)",
    license_url="https://qul.tarteel.ai/resources/quran-script/digital-khatt-v2-script-ayah-by-ayah?tab=licence",
    upstream_licence_field="null",
    license_evidence=(
        "QUL metadata records licence=null; used as independent ayah-level comparison evidence "
        "against Digital Khatt V2 WBW assembly."
    ),
    rights_status="unresolved_gate",
    rights_cleared=False,
)

# Additional catalog metadata for Phase 2-4 resources (Sources & Credits + Rights Gate registry).
# Registered as provenance metadata only; their data/fonts are NOT imported or published in Phase 1.
EXTENDED_RIGHTS_CATALOG: tuple[dict, ...] = (
    {
        "code": "qul-font-digital-khatt-v2",
        "provider": "QUL / Digital Khatt",
        "display_name": "Digital Khatt V2 Font",
        "official_url": "https://qul.tarteel.ai/resources/font/digital-khatt-v2-font",
        "resource_kind": "font_binary",
        "version_label": "qul-2025-12-09",
        "upstream_updated_on": datetime.date(2025, 12, 9),
        "archive_relpath": "font/digital-khatt-v2-font/DigitalKhattV2.otf.zip",
        "extracted_relpath": "font/digital-khatt-v2-font/DigitalKhattV2.otf.zip__ext/DigitalKhattV2.otf",
        "original_authors": "Amine Anane / Digital Khatt / Tarteel Inc.",
        "required_attribution": (
            "Digital Khatt V2 Font (SIL OFL 1.1) by Amine Anane / Tarteel Inc., via QUL: "
            "https://qul.tarteel.ai/resources/font/digital-khatt-v2-font?tab=licence"
        ),
        "copyright_notice": "Copyright (c) Amine Anane / Tarteel Inc. Licensed under SIL Open Font License 1.1.",
        "license_name": "SIL Open Font License 1.1 (OFL-1.1)",
        "license_url": "https://openfontlicense.org/",
        "upstream_licence_field": "null",
        "license_evidence": "Embedded OpenType name table confirms SIL Open Font License 1.1; preserve OFL notice.",
        "rights_status": "cleared_with_attribution",
        "rights_cleared": True,
        "asset_pack": {
            "code": "font-digital-khatt-v2",
            "version": "2025.12.09",
            "display_name": "Digital Khatt V2 Printed Mushaf Font",
            "pack_tier": "tier2_mushaf",
            "asset_kind": "font_binary",
            "relative_path": "fonts/DigitalKhattV2.otf",
            "media_type": "font/otf",
            "distribution_approved": True,
        },
    },
    {
        "code": "qul-font-qpc-hafs",
        "provider": "QUL / KFGQPC",
        "display_name": "QPC Hafs Font (UthmanicHafs_V22)",
        "official_url": "https://qul.tarteel.ai/resources/font/qpc-hafs-font",
        "resource_kind": "font_binary",
        "version_label": "qul-2025-06-02",
        "upstream_updated_on": datetime.date(2025, 6, 2),
        "archive_relpath": "font/qpc-hafs-font/UthmanicHafs_V22.woff2.zip",
        "extracted_relpath": "font/qpc-hafs-font/UthmanicHafs_V22.woff2.zip__ext/UthmanicHafs_V22.woff2",
        "original_authors": "King Fahd Glorious Quran Printing Complex (KFGQPC)",
        "required_attribution": (
            "QPC Hafs Font (UthmanicHafs_V22) by KFGQPC, via QUL: "
            "https://qul.tarteel.ai/resources/font/qpc-hafs-font?tab=licence"
        ),
        "copyright_notice": "King Fahd Glorious Quran Printing Complex (KFGQPC) — free unmodified non-sale distribution.",
        "license_name": "KFGQPC Font EULA (No Modification / Non-Sale)",
        "license_url": "https://qul.tarteel.ai/resources/font/qpc-hafs-font?tab=licence",
        "upstream_licence_field": "null",
        "license_evidence": "Embedded font name table permits free unmodified non-sale redistribution with attribution.",
        "rights_status": "conditional_no_modify",
        "rights_cleared": True,
        "asset_pack": {
            "code": "font-qpc-hafs-uthmanic",
            "version": "22.0.0",
            "display_name": "KFGQPC Uthmanic Hafs V22 Font (Unmodified WOFF2)",
            "pack_tier": "tier1_essential",
            "asset_kind": "font_binary",
            "relative_path": "fonts/UthmanicHafs_V22.woff2",
            "media_type": "font/woff2",
            "distribution_approved": True,
        },
    },
    {
        "code": "qul-header-surah-name-font",
        "provider": "QUL (Tarteel AI)",
        "display_name": "Surah name header font",
        "official_url": "https://qul.tarteel.ai/resources/font/surah-name-header-font",
        "resource_kind": "header_asset",
        "version_label": "qul-2026-10-12",
        "upstream_updated_on": datetime.date(2026, 10, 12),
        "archive_relpath": "font/surah-name-header-font/header-surah-name.woff2.zip",
        "extracted_relpath": "font/surah-name-header-font/header-surah-name.woff2.zip__ext/header-surah-name.woff2",
        "original_authors": "Naveed Ahmad, Muath Ahmed Ibn-Hassan, QUL",
        "required_attribution": (
            "Surah name header font (CC BY 4.0) by Naveed Ahmad, Muath Ahmed Ibn-Hassan, via QUL: "
            "https://qul.tarteel.ai/resources/font/surah-name-header-font?tab=licence"
        ),
        "copyright_notice": "Licensed under Creative Commons Attribution 4.0 International (CC BY 4.0).",
        "license_name": "CC BY 4.0",
        "license_url": "https://creativecommons.org/licenses/by/4.0/",
        "upstream_licence_field": "null",
        "license_evidence": "Embedded font metadata specifies CC BY 4.0 (Naveed Ahmad, Muath Ahmed Ibn-Hassan, QUL).",
        "rights_status": "cleared_with_attribution",
        "rights_cleared": True,
        "asset_pack": {
            "code": "header-surah-name-ccby",
            "version": "2026.10.12",
            "display_name": "Surah Name Header Font (CC BY 4.0)",
            "pack_tier": "tier1_essential",
            "asset_kind": "header_asset",
            "relative_path": "headers/header-surah-name.woff2",
            "media_type": "font/woff2",
            "distribution_approved": True,
        },
    },
    {
        "code": "qul-header-juz-name-font",
        "provider": "QUL (Tarteel AI)",
        "display_name": "Juz name header font",
        "official_url": "https://qul.tarteel.ai/resources/font/juz-name-header-font",
        "resource_kind": "header_asset",
        "version_label": "qul-2026-10-12",
        "upstream_updated_on": datetime.date(2026, 10, 12),
        "archive_relpath": "font/juz-name-header-font/header-juz.woff2.zip",
        "extracted_relpath": "font/juz-name-header-font/header-juz.woff2.zip__ext/header-juz.woff2",
        "original_authors": "Naveed Ahmad, Muath Ahmed Ibn-Hassan, QUL",
        "required_attribution": (
            "Juz name header font (CC BY 4.0) by Naveed Ahmad, Muath Ahmed Ibn-Hassan, via QUL: "
            "https://qul.tarteel.ai/resources/font/juz-name-header-font?tab=licence"
        ),
        "copyright_notice": "Licensed under Creative Commons Attribution 4.0 International (CC BY 4.0).",
        "license_name": "CC BY 4.0",
        "license_url": "https://creativecommons.org/licenses/by/4.0/",
        "upstream_licence_field": "null",
        "license_evidence": "Embedded font metadata specifies CC BY 4.0 (Naveed Ahmad, Muath Ahmed Ibn-Hassan, QUL).",
        "rights_status": "cleared_with_attribution",
        "rights_cleared": True,
        "asset_pack": {
            "code": "header-juz-name-ccby",
            "version": "2026.10.12",
            "display_name": "Juz Name Header Font (CC BY 4.0)",
            "pack_tier": "tier1_essential",
            "asset_kind": "header_asset",
            "relative_path": "headers/header-juz.woff2",
            "media_type": "font/woff2",
            "distribution_approved": True,
        },
    },
    {
        "code": "qul-font-qpc-v2-pages",
        "provider": "QUL / KFGQPC",
        "display_name": "QPC V2 Font (604-page WOFF2 — GATED)",
        "official_url": "https://qul.tarteel.ai/resources/font/qpc-v2-font",
        "resource_kind": "font_binary",
        "version_label": "qul-2024-10-15",
        "upstream_updated_on": datetime.date(2024, 10, 15),
        "archive_relpath": "font/qpc-v2-font/QPC V2 Font.woff2.bz2",
        "extracted_relpath": "",
        "original_authors": "King Fahd Glorious Quran Printing Complex (KFGQPC)",
        "required_attribution": (
            "QPC V2 Font, via Quranic Universal Library (QUL): "
            "https://qul.tarteel.ai/resources/font/qpc-v2-font?tab=licence"
        ),
        "copyright_notice": "Embedded name table states 'Test Font, KFGQPC' — no redistribution license grant.",
        "license_name": "Unresolved — KFGQPC Test Font (NO public license grant)",
        "license_url": "https://qul.tarteel.ai/resources/font/qpc-v2-font?tab=licence",
        "upstream_licence_field": "null",
        "license_evidence": (
            "Embedded font metadata states 'Test Font, KFGQPC'; QUL licence=null. "
            "DISABLED for public distribution until written KFGQPC/QUL clearance is obtained."
        ),
        "rights_status": "unresolved_gate",
        "rights_cleared": False,
        "asset_pack": {
            "code": "font-qpc-v2-604-woff2",
            "version": "2024.10.15",
            "display_name": "QPC V2 604-Page Font Pack (DISABLED — Rights Gate)",
            "pack_tier": "tier3_optional",
            "asset_kind": "font_binary",
            "relative_path": "",
            "media_type": "font/woff2",
            "distribution_approved": False,
        },
    },
    {
        "code": "qul-header-qcf-color-excluded",
        "provider": "QUL / Third-Party Restricted",
        "display_name": "QCF_SurahHeader_COLOR-Regular (EXCLUDED)",
        "official_url": "https://qul.tarteel.ai/resources/font/surah-header-font",
        "resource_kind": "header_asset",
        "version_label": "qul-2025-06-02",
        "upstream_updated_on": datetime.date(2025, 6, 2),
        "archive_relpath": "font/surah-header-font/QCF_SurahHeader_COLOR-Regular.woff2.zip",
        "extracted_relpath": "",
        "original_authors": "KFGQPC / Dar Al-Marifa / Freepik (pikisuperstar)",
        "required_attribution": "EXCLUDED — DO NOT SHIP.",
        "copyright_notice": "Restricted third-party KFGQPC + Dar Al-Marifa + Freepik artwork.",
        "license_name": "Blocked — Restricted Third-Party Artwork",
        "license_url": "https://qul.tarteel.ai/resources/font/surah-header-font?tab=licence",
        "upstream_licence_field": "null",
        "license_evidence": "Permanently excluded per owner decision due to KFGQPC/Dar Al-Marifa/Freepik restrictions.",
        "rights_status": "blocked_do_not_ship",
        "rights_cleared": False,
        "asset_pack": None,
    },
    {
        "code": "qul-layout-madani-1421h-15lines",
        "provider": "QUL (Tarteel AI)",
        "display_name": "Digital Khatt / KFGQPC V2 1421H 15-Line Mushaf Layout",
        "official_url": "https://qul.tarteel.ai/resources/mushaf-layout/digital-khatt-kfgqpc-v2-1421h-print-layout",
        "resource_kind": "mushaf_layout",
        "version_label": "qul-1703837716-2023-12-29",
        "upstream_updated_on": datetime.date(2023, 12, 29),
        "archive_relpath": "mushaf-layout/digital-khatt-kfgqpc-v2-1421h-print-layout/digital-khatt-15-lines.db.zip",
        "extracted_relpath": "mushaf-layout/digital-khatt-kfgqpc-v2-1421h-print-layout/digital-khatt-15-lines.db.zip__ext/digital-khatt-15-lines.db",
        "original_authors": "Quranic Universal Library (QUL) / Digital Khatt",
        "required_attribution": (
            "Digital Khatt(KFGQPC V2 1421H print) layout, via Quranic Universal Library (QUL): "
            "https://qul.tarteel.ai/resources/mushaf-layout/digital-khatt-kfgqpc-v2-1421h-print-layout?tab=licence"
        ),
        "copyright_notice": "",
        "license_name": "Unspecified on QUL (licence: null)",
        "license_url": "https://qul.tarteel.ai/resources/mushaf-layout/digital-khatt-kfgqpc-v2-1421h-print-layout?tab=licence",
        "upstream_licence_field": "null",
        "license_evidence": "QUL licence=null; deferred to Phase 4 after written confirmation.",
        "rights_status": "unresolved_gate",
        "rights_cleared": False,
        "asset_pack": None,
    },
    {
        "code": "qul-layout-kfgqpc-v2-1421h-15lines",
        "provider": "QUL (Tarteel AI)",
        "display_name": "KFGQPC V2 layout (1421H print)",
        "official_url": "https://qul.tarteel.ai/resources/mushaf-layout/kfgqpc-v2-layout-1421h-print",
        "resource_kind": "mushaf_layout",
        "version_label": "qul-2025-11-18",
        "upstream_updated_on": datetime.date(2025, 11, 18),
        "archive_relpath": "mushaf-layout/kfgqpc-v2-layout-1421h-print/qpc-v2-15-lines.db.zip",
        "extracted_relpath": "mushaf-layout/kfgqpc-v2-layout-1421h-print/qpc-v2-15-lines.db.zip__ext/qpc-v2-15-lines.db",
        "original_authors": "King Fahd Glorious Quran Printing Complex (KFGQPC) / QUL",
        "required_attribution": (
            "KFGQPC V2 layout (1421H print), via Quranic Universal Library (QUL): "
            "https://qul.tarteel.ai/resources/mushaf-layout/kfgqpc-v2-layout-1421h-print?tab=licence"
        ),
        "copyright_notice": "",
        "license_name": "Unspecified on QUL (licence: null)",
        "license_url": "https://qul.tarteel.ai/resources/mushaf-layout/kfgqpc-v2-layout-1421h-print?tab=licence",
        "upstream_licence_field": "null",
        "license_evidence": "QUL licence=null; used read-only in Phase 2 for 604-page QPC V2 font compatibility checks.",
        "rights_status": "unresolved_gate",
        "rights_cleared": False,
        "asset_pack": None,
    },
    {
        "code": "qul-mutashabihat-ul-quran",
        "provider": "QUL (Tarteel AI)",
        "display_name": "Mutashabihat ul Quran (Aug 2024 Export)",
        "official_url": "https://qul.tarteel.ai/resources/mutashabihat/mutashabihat-ul-quran",
        "resource_kind": "mutashabihat",
        "version_label": "qul-2024-08-02",
        "upstream_updated_on": datetime.date(2024, 8, 2),
        "archive_relpath": "mutashabihat/mutashabihat-ul-quran/Mutashabihat ul Quran.json.bz2",
        "extracted_relpath": "mutashabihat/mutashabihat-ul-quran/Mutashabihat ul Quran.json.bz2__ext/phrases.json",
        "extracted_reverse_index_relpath": (
            "mutashabihat/mutashabihat-ul-quran/Mutashabihat ul Quran.json.bz2__ext/phrase_verses.json"
        ),
        "original_authors": "Quranic Universal Library (QUL) / Tarteel AI contributors",
        "required_attribution": (
            "Mutashabihat ul Quran, via Quranic Universal Library (QUL): "
            "https://qul.tarteel.ai/resources/mutashabihat/mutashabihat-ul-quran?tab=licence"
        ),
        "copyright_notice": "",
        "license_name": "Unspecified on QUL (licence: null; QUL GitHub code MIT, data unspecified)",
        "license_url": "https://qul.tarteel.ai/resources/mutashabihat/mutashabihat-ul-quran?tab=licence",
        "upstream_licence_field": "null",
        "license_evidence": (
            "QUL licence=null; authorized for private development only. Phase 3 reconstruction "
            "preserves all 13 discrepancy categories (6 OOB ranges, Phrase 1782 omitted source, "
            "65 source-range disagreements, 56 declared-count discrepancies totaling 125 gap, "
            "68 low-overlap cases [66 morphological + 2 ambiguous zero-overlap], exact duplicate "
            "Phrase 75 @ 16:28, and 439 overlapping-phrase ayahs) without auto-approving records."
        ),
        "rights_status": "unresolved_gate",
        "rights_cleared": False,
        "asset_pack": None,
    },
    {
        "code": "fathaker-dk-native-opentype-renderer",
        "provider": "Fathaker",
        "display_name": "Fathaker Native OpenType Digital Khatt Renderer (jalt+basm, no shr)",
        "official_url": "",
        "resource_kind": "rendering_software",
        "version_label": "prototype-v2-2026-12",
        "upstream_updated_on": datetime.date(2026, 12, 10),
        "archive_relpath": "",
        "extracted_relpath": "",
        "original_authors": "Fathaker Project",
        "required_attribution": "Fathaker V2 Rendering Software (internal).",
        "copyright_notice": "Fathaker Project.",
        "license_name": "First-Party Project Software",
        "license_url": "",
        "upstream_licence_field": "first_party",
        "license_evidence": "First-party rendering software authored inside the Fathaker repository (Phase 4 target).",
        "rights_status": "cleared_with_attribution",
        "rights_cleared": True,
        "asset_pack": None,
    },
)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


@transaction.atomic
def register_extended_rights_and_assets(qul_root: Path) -> dict:
    """Register Phase 2-4 asset/font/layout/Mutashabihat provenance and AssetPacks (metadata only)."""
    qul_root = Path(qul_root).expanduser().resolve()
    raw_root = qul_root / "raw"
    ext_root = qul_root / "extracted"

    registered_resources = 0
    registered_versions = 0
    registered_packs = 0
    registered_files = 0

    for entry in EXTENDED_RIGHTS_CATALOG:
        resource, r_created = SourceResource.objects.get_or_create(
            code=entry["code"],
            defaults={
                "provider": entry["provider"],
                "display_name": entry["display_name"],
                "official_url": entry["official_url"],
                "resource_kind": entry["resource_kind"],
                "default_authors": entry["original_authors"],
            },
        )
        if r_created:
            registered_resources += 1

        archive_path = raw_root / entry["archive_relpath"] if entry["archive_relpath"] else None
        extracted_path = ext_root / entry["extracted_relpath"] if entry["extracted_relpath"] else None

        if archive_path and archive_path.is_file():
            archive_sha = sha256_file(archive_path)
            archive_name = entry["archive_relpath"]
            archive_size = archive_path.stat().st_size
        else:
            archive_sha = canonical_json_sha256({"code": entry["code"], "version": entry["version_label"]})
            archive_name = entry["archive_relpath"] or f"first-party:{entry['code']}"
            archive_size = 0

        if extracted_path and extracted_path.is_file():
            extracted_sha = sha256_file(extracted_path)
            extracted_name = entry["extracted_relpath"]
            extracted_size = extracted_path.stat().st_size
        else:
            extracted_sha = ""
            extracted_name = entry["extracted_relpath"]
            extracted_size = 0

        sv, sv_created = SourceVersion.objects.get_or_create(
            resource=resource,
            archive_sha256=archive_sha,
            defaults={
                "version_label": entry["version_label"],
                "upstream_updated_on": entry["upstream_updated_on"],
                "archive_filename": archive_name,
                "extracted_filename": extracted_name,
                "extracted_sha256": extracted_sha,
                "original_authors": entry["original_authors"],
                "required_attribution": entry["required_attribution"],
                "copyright_notice": entry["copyright_notice"],
                "license_name": entry["license_name"],
                "license_url": entry["license_url"],
                "upstream_licence_field": entry["upstream_licence_field"],
                "license_evidence": entry["license_evidence"],
                "rights_status": entry["rights_status"],
                "rights_cleared": entry["rights_cleared"],
            },
        )
        if sv_created:
            registered_versions += 1

        pack_cfg = entry.get("asset_pack")
        if pack_cfg:
            files_manifest = []
            if pack_cfg["relative_path"] and extracted_path and extracted_path.is_file():
                files_manifest.append({
                    "relative_path": pack_cfg["relative_path"],
                    "media_type": pack_cfg["media_type"],
                    "byte_length": extracted_size,
                    "sha256": extracted_sha,
                })
            pack_manifest_sha = canonical_json_sha256({
                "code": pack_cfg["code"],
                "version": pack_cfg["version"],
                "source_archive_sha256": archive_sha,
                "files": files_manifest,
            })
            pack, p_created = AssetPack.objects.get_or_create(
                code=pack_cfg["code"],
                version=pack_cfg["version"],
                defaults={
                    "display_name": pack_cfg["display_name"],
                    "pack_tier": pack_cfg["pack_tier"],
                    "asset_kind": pack_cfg["asset_kind"],
                    "file_count": len(files_manifest),
                    "total_raw_bytes": sum(f["byte_length"] for f in files_manifest) or archive_size,
                    "total_transfer_bytes": archive_size or sum(f["byte_length"] for f in files_manifest),
                    "manifest_sha256": pack_manifest_sha,
                    "source_version": sv,
                    "distribution_approved": pack_cfg["distribution_approved"] and sv.rights_cleared,
                },
            )
            if p_created:
                registered_packs += 1
            for f in files_manifest:
                _, f_created = AssetFile.objects.get_or_create(
                    pack=pack,
                    relative_path=f["relative_path"],
                    defaults={
                        "media_type": f["media_type"],
                        "byte_length": f["byte_length"],
                        "sha256": f["sha256"],
                    },
                )
                if f_created:
                    registered_files += 1

    return {
        "registered_resources": registered_resources,
        "registered_versions": registered_versions,
        "registered_asset_packs": registered_packs,
        "registered_asset_files": registered_files,
        "total_source_resources": SourceResource.objects.count(),
        "total_source_versions": SourceVersion.objects.count(),
        "total_asset_packs": AssetPack.objects.count(),
        "total_asset_files": AssetFile.objects.count(),
    }
