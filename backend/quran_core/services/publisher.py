"""Deterministic immutable schema-v2 content publisher for Fathaker V2 Phase 5.

Architectural guarantees:
- Resolves inputs strictly from frozen `ContentRelease` pins (`resolve_release_inputs`),
  never consulting mutable live review/rights flags for public publication.
- Strictly isolates `public_eligible` (default, fails closed on any unresolved rights,
  restricted asset, unapproved Mutashabihat, or missing attribution) from `private_development`
  (explicit opt-in, labeled non-deployable, refuses Git repo output paths).
- Produces compact, non-duplicated, content-addressed immutable packs validated against
  `shared/contracts/v2/*.schema.json` using JSON Schema Draft 2020-12.
- Verifies 100% canonical token identity round-trip and exact byte-faithful Unicode string
  round-trip before staging and promoting artifacts.
- Never silently overwrites an immutable artifact path with differing bytes.
- Separates deterministic canonical `manifest.json` from operational `publish_report.json`.
"""

from __future__ import annotations

import gzip
import hashlib
import json
import os
import re
import sqlite3
import time
from collections import defaultdict
from collections.abc import Sequence
from pathlib import Path
from tempfile import TemporaryDirectory

from jsonschema import Draft202012Validator

try:
    import brotli as _brotli
except ImportError:  # pragma: no cover
    _brotli = None

from ..exceptions import ContentPublishError, SignatureVerificationError
from .signing import (
    SIG_CONTRACT_VERSION,
    SUPPORTED_ALGORITHM,
    VALID_TRUST_DOMAINS,
    SigningKeySpec,
    TrustRootKey,
    publication_mode_to_trust_domain,
    sign_canonical_artifact,
    verify_detached_signature,
)
from ..models import (
    AssetFile,
    AssetPack,
    Ayah,
    AyahSearchProfile,
    ContentRelease,
    MushafLayoutVersion,
    MushafLine,
    MushafPage,
    MutashabihatOccurrence,
    MutashabihatPhrase,
    QuranCorpus,
    QuranDivision,
    QuranToken,
    RenderProfile,
    ScriptVariant,
    SearchProfileVersion,
    SourceVersion,
    Surah,
    TokenScriptText,
    canonical_json_bytes,
    canonical_json_sha256,
)
from .mushaf_preview_data import _load_ligature_maps
from .mutashabihat_queries import (
    _filter_occurrences_by_visibility,
    _filter_phrases_by_visibility,
)
from .releases import (
    approve_release,
    pin_asset_pack,
    pin_mushaf_layout,
    pin_mutashabihat_snapshot,
    pin_render_profile,
    pin_script_variant,
    pin_search_profile,
    pin_source_version,
    publish_release,
    resolve_release_inputs,
    validate_release,
)
from .search import SEARCH_ALGORITHMS

REPO_ROOT = Path(__file__).resolve().parents[3]
CONTRACTS_V2_DIR = REPO_ROOT / "shared" / "contracts" / "v2"

SCHEMA_VERSION = 2
READER_CONTRACT_VERSION = "fathaker-v2.0"
BASMALLAH_TEXT = "بِسْمِ ٱللَّهِ ٱلرَّحْمَـٰنِ ٱلرَّحِيمِ"
SURAH_1_HEADER_FALLBACK = "styled_unicode_banner"
EXCLUDED_ASSETS = ["QCF_SurahHeader_COLOR-Regular"]

_SCHEMA_CACHE: dict[str, dict] = {}


def _load_v2_schema(name: str) -> dict:
    if name not in _SCHEMA_CACHE:
        path = CONTRACTS_V2_DIR / f"{name}.schema.json"
        _SCHEMA_CACHE[name] = json.loads(path.read_text(encoding="utf-8"))
    return _SCHEMA_CACHE[name]


def _validate_v2_schema(name: str, payload: dict) -> None:
    schema = _load_v2_schema(name)
    validator = Draft202012Validator(schema)
    errors = sorted(validator.iter_errors(payload), key=lambda e: list(e.path))
    if errors:
        first = errors[0]
        loc = ".".join(str(p) for p in first.path) or "<root>"
        raise ContentPublishError(
            f"Schema-v2 validation failed for '{name}' at {loc}: {first.message}"
        )


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _compress_metrics(data: bytes) -> tuple[dict, bytes, bytes | None]:
    gz_bytes = gzip.compress(data, compresslevel=9, mtime=0)
    compression: dict = {
        "gzip": {
            "bytes": len(gz_bytes),
            "sha256": _sha256_bytes(gz_bytes),
        }
    }
    br_bytes: bytes | None = None
    if _brotli is not None:
        br_bytes = _brotli.compress(data, quality=11)
        compression["brotli"] = {
            "bytes": len(br_bytes),
            "sha256": _sha256_bytes(br_bytes),
        }
    return compression, gz_bytes, br_bytes


def _assert_safe_output_dir(output_dir: Path) -> Path:
    resolved = Path(output_dir).expanduser().resolve()
    if resolved.is_relative_to(REPO_ROOT) or any(
        (p / ".git").exists() for p in (resolved, *resolved.parents)
    ):
        raise ContentPublishError(
            f"Refusing to publish offline content artifacts inside a Git repository: {resolved}"
        )
    return resolved


def _write_immutable_file(stage_dir: Path, target_path: Path, data: bytes) -> bool:
    """Write an immutable artifact atomically; refuse silent overwrite if bytes differ."""
    target_path.parent.mkdir(parents=True, exist_ok=True)
    if target_path.exists():
        if target_path.is_symlink():
            raise ContentPublishError(f"Immutable target path is a symlink: {target_path}")
        existing = target_path.read_bytes()
        if existing != data:
            raise ContentPublishError(
                f"Refusing to silently overwrite immutable artifact '{target_path}' with differing bytes."
            )
        return False
    staged = stage_dir / f"{target_path.name}.{_sha256_bytes(data)[:12]}.tmp"
    staged.write_bytes(data)
    # Verify staged bytes on disk before promoting
    if staged.read_bytes() != data:
        raise ContentPublishError(f"Staged file verification failed for '{target_path}'.")
    try:
        os.link(staged, target_path)
    except FileExistsError:
        if target_path.is_symlink() or target_path.read_bytes() != data:
            raise ContentPublishError(
                f"Concurrent write mismatch on immutable artifact '{target_path}'."
            )
        return False
    finally:
        if staged.exists():
            staged.unlink()
    return True


def _resolve_font_binary(asset_file: AssetFile, font_search_dirs: list[Path]) -> Path:
    basename = Path(asset_file.relative_path).name
    if "QCF_SurahHeader_COLOR" in basename or "QCF_SurahHeader_COLOR" in asset_file.relative_path:
        raise ContentPublishError("Permanently excluded asset QCF_SurahHeader_COLOR cannot be published.")
    for root in font_search_dirs:
        root_p = Path(root).expanduser().resolve()
        for candidate in (root_p / asset_file.relative_path, root_p / basename):
            if candidate.is_file():
                data = candidate.read_bytes()
                sha = _sha256_bytes(data)
                if sha == asset_file.sha256 and len(data) == asset_file.byte_length:
                    return candidate
                raise ContentPublishError(
                    f"Font asset checksum/length mismatch for '{candidate}': "
                    f"expected sha256={asset_file.sha256} ({asset_file.byte_length} B), "
                    f"got sha256={sha} ({len(data)} B)."
                )
    raise ContentPublishError(
        f"Required font asset '{asset_file.relative_path}' (sha256={asset_file.sha256}) "
        f"not found in font search dirs: {[str(d) for d in font_search_dirs]}"
    )


def _extract_radio_catalog_from_db(
    *,
    legacy_sqlite_path: Path | None = None,
    catalog_revision: str = "radio-v1",
    radio_catalog_override: dict | None = None,
) -> dict:
    """Build the schema-v2 radio catalog pack from a read-only SQLite copy or live Django tables."""
    notice = (
        "يمكنك تصفح قائمة الإذاعات والتصنيفات والوسوم دون اتصال، بينما يتطلب تشغيل البث الإذاعي المباشر اتصالًا بالإنترنت."
    )
    if radio_catalog_override is not None:
        payload = {
            "schema": SCHEMA_VERSION,
            "packId": "radio-catalog",
            "catalogRevision": str(radio_catalog_override.get("catalogRevision", catalog_revision)),
            "offlineStreamNotice": str(radio_catalog_override.get("offlineStreamNotice", notice)),
            "stations": list(radio_catalog_override.get("stations", [])),
            "categories": list(radio_catalog_override.get("categories", [])),
            "stationCategories": list(radio_catalog_override.get("stationCategories", [])),
            "tags": list(radio_catalog_override.get("tags", [])),
            "stationTags": list(radio_catalog_override.get("stationTags", [])),
            "navigation": list(radio_catalog_override.get("navigation", [])),
        }
        _validate_v2_schema("radio-catalog", payload)
        return payload

    stations: list[dict] = []
    categories: list[dict] = []
    station_categories: list[dict] = []
    tags: list[dict] = []
    station_tags: list[dict] = []
    navigation: list[dict] = []

    if legacy_sqlite_path is not None:
        resolved = Path(legacy_sqlite_path).expanduser().resolve(strict=True)
        with sqlite3.connect(resolved.as_uri() + "?mode=ro", uri=True) as conn:
            conn.row_factory = sqlite3.Row
            tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            if "radio_radio" in tables:
                for row in conn.execute(
                    "SELECT id, name, slug, image, rank, likes_count, views_count FROM radio_radio ORDER BY rank, id"
                ):
                    stations.append({
                        "id": int(row["id"]),
                        "name": str(row["name"]),
                        "slug": str(row["slug"]),
                        "image": str(row["image"]) if row["image"] else None,
                        "rank": int(row["rank"]),
                        "likesCount": int(row["likes_count"]),
                        "viewsCount": int(row["views_count"]),
                    })
            if "radio_category" in tables and "radio_radiocategoriesm2m" in tables:
                for row in conn.execute("SELECT id, name, rank FROM radio_category ORDER BY rank, id"):
                    categories.append({
                        "id": int(row["id"]),
                        "name": str(row["name"]),
                        "rank": int(row["rank"]),
                    })
                for row in conn.execute(
                    "SELECT category_id, radio_id, rank FROM radio_radiocategoriesm2m ORDER BY rank, id"
                ):
                    station_categories.append({
                        "categoryId": int(row["category_id"]),
                        "radioId": int(row["radio_id"]),
                        "rank": int(row["rank"]),
                    })
            if "taggit_tag" in tables and "taggit_taggeditem" in tables and "django_content_type" in tables:
                for row in conn.execute(
                    "SELECT id, name, slug FROM taggit_tag WHERE id IN ("
                    "SELECT tag_id FROM taggit_taggeditem WHERE content_type_id IN ("
                    "SELECT id FROM django_content_type WHERE app_label='radio' AND model='radio')) ORDER BY id"
                ):
                    tags.append({
                        "id": int(row["id"]),
                        "name": str(row["name"]),
                        "slug": str(row["slug"]),
                    })
                for row in conn.execute(
                    "SELECT object_id, tag_id FROM taggit_taggeditem WHERE content_type_id IN ("
                    "SELECT id FROM django_content_type WHERE app_label='radio' AND model='radio') ORDER BY id"
                ):
                    station_tags.append({
                        "radioId": int(row["object_id"]),
                        "tagId": int(row["tag_id"]),
                    })
            if "core_navlink" in tables:
                for row in conn.execute(
                    "SELECT id, display_name, link_type FROM core_navlink WHERE is_active=1 ORDER BY id"
                ):
                    navigation.append({
                        "id": int(row["id"]),
                        "displayName": str(row["display_name"]),
                        "linkType": str(row["link_type"]),
                    })
    else:
        from core.models import NavLink
        from radio.models import Radio

        for r in Radio.objects.all().order_by("rank", "id"):
            stations.append({
                "id": int(r.id),
                "name": str(r.name),
                "slug": str(r.slug),
                "image": str(r.image.name) if r.image else None,
                "rank": int(r.rank),
                "likesCount": int(r.likes_count),
                "viewsCount": int(r.views_count),
            })
        seen_tags: dict[int, dict] = {}
        for r in Radio.objects.prefetch_related("tags").order_by("id"):
            for t in r.tags.all().order_by("id"):
                if t.id not in seen_tags:
                    seen_tags[t.id] = {"id": int(t.id), "name": str(t.name), "slug": str(t.slug)}
                station_tags.append({"radioId": int(r.id), "tagId": int(t.id)})
        tags = [seen_tags[k] for k in sorted(seen_tags.keys())]
        for nav in NavLink.objects.filter(is_active=True).order_by("id"):
            navigation.append({
                "id": int(nav.id),
                "displayName": str(nav.display_name),
                "linkType": str(nav.link_type),
            })

    payload = {
        "schema": SCHEMA_VERSION,
        "packId": "radio-catalog",
        "catalogRevision": catalog_revision,
        "offlineStreamNotice": notice,
        "stations": stations,
        "categories": categories,
        "stationCategories": station_categories,
        "tags": tags,
        "stationTags": station_tags,
        "navigation": navigation,
    }
    _validate_v2_schema("radio-catalog", payload)
    return payload


def compose_standard_content_release(
    corpus: QuranCorpus,
    release_id: str,
    *,
    dk_profile_version: str | None = None,
    flex_profile_version: str | None = None,
    include_experimental_search: bool = True,
    require_public_rights: bool = False,
    strict_corpus_counts: bool = True,
    predecessor: ContentRelease | None = None,
) -> ContentRelease:
    """Compose, pin, validate, approve, and lock a complete schema-v2 ContentRelease."""
    existing = ContentRelease.objects.filter(release_id=release_id).first()
    if existing is not None:
        return existing

    release = ContentRelease.objects.create(
        release_id=release_id,
        schema_version=SCHEMA_VERSION,
        corpus=corpus,
        status="draft",
        predecessor=predecessor,
    )

    # Pin required validated scripts (NEVER QPC V2 glyph in core library)
    sv_hafs = ScriptVariant.objects.filter(
        corpus=corpus, code="qpc_hafs", validation_status="validated"
    ).order_by("-is_active", "-id").first()
    sv_dk = ScriptVariant.objects.filter(
        corpus=corpus, code="digital_khatt_v2", validation_status="validated"
    ).order_by("-is_active", "-id").first()
    if sv_hafs is None or sv_dk is None:
        raise ContentPublishError("Validated qpc_hafs and digital_khatt_v2 ScriptVariants are required.")
    pin_script_variant(release, sv_hafs)
    pin_script_variant(release, sv_dk)

    # Pin search profiles (norm-v1 default + optional norm-v2 experimental)
    sp_qs = SearchProfileVersion.objects.filter(
        corpus=corpus, validation_status="validated"
    ).order_by("algorithm_version", "id")
    pinned_sp_codes: set[str] = set()
    for sp in sp_qs:
        if sp.algorithm_version != "norm-v1" and not include_experimental_search:
            continue
        if sp.code in pinned_sp_codes:
            continue
        pin_search_profile(release, sp)
        pinned_sp_codes.add(sp.code)
    if not pinned_sp_codes:
        raise ContentPublishError("At least one validated SearchProfileVersion is required.")

    # Pin active 1421H layout
    layout = MushafLayoutVersion.objects.filter(
        edition__corpus=corpus, validation_status="validated"
    ).order_by("-is_active", "-id").first()
    if layout is None:
        raise ContentPublishError("Validated 1421H MushafLayoutVersion is required.")
    pin_mushaf_layout(release, layout)

    # Pin RenderProfiles (printed DK V2 + flexible Hafs; NEVER private research QPC V2)
    dk_qs = RenderProfile.objects.filter(
        corpus=corpus, code="madani-1421h-dk-v2", validation_status="validated"
    )
    rp_dk = (
        dk_qs.filter(version=dk_profile_version).first()
        if dk_profile_version
        else dk_qs.order_by("-is_active", "-id").first()
    )
    flex_qs = RenderProfile.objects.filter(
        corpus=corpus, code="flexible-unicode-qpc-hafs", validation_status="validated"
    )
    rp_flex = (
        flex_qs.filter(version=flex_profile_version).first()
        if flex_profile_version
        else flex_qs.order_by("-is_active", "-id").first()
    )
    if rp_dk is None or rp_flex is None:
        raise ContentPublishError("Both madani-1421h-dk-v2 and flexible-unicode-qpc-hafs RenderProfiles are required.")
    pin_render_profile(release, rp_dk)
    pin_render_profile(release, rp_flex)

    # Pin required AssetPacks referenced by pinned RenderProfiles
    seen_packs: dict[str, AssetPack] = {}
    for rp in (rp_dk, rp_flex):
        for ap in (rp.font_pack, rp.surah_header_pack, rp.juz_header_pack):
            if ap is not None and ap.code not in seen_packs:
                seen_packs[ap.code] = ap
                pin_asset_pack(release, ap)

    # Pin Mutashabihat frozen approved snapshot if a Mutashabihat source version exists
    mut_sv = (
        SourceVersion.objects.filter(resource__resource_kind="mutashabihat")
        .order_by("-id")
        .first()
    )
    if mut_sv is not None:
        pin_mutashabihat_snapshot(release, mut_sv, allow_empty=True)

    # Pin all distinct SourceVersions referenced by corpus/surahs/ayahs/divisions/scripts/layout/assets/mutashabihat
    sv_ids: set[int] = set()
    sv_ids.update(Surah.objects.filter(corpus=corpus).values_list("source_version_id", flat=True).distinct())
    sv_ids.update(Ayah.objects.filter(corpus=corpus).values_list("source_version_id", flat=True).distinct())
    sv_ids.update(QuranDivision.objects.filter(corpus=corpus).values_list("source_version_id", flat=True).distinct())
    sv_ids.add(sv_hafs.source_version_id)
    sv_ids.add(sv_dk.source_version_id)
    sv_ids.add(layout.source_version_id)
    for ap in seen_packs.values():
        sv_ids.add(ap.source_version_id)
    if mut_sv is not None:
        sv_ids.add(mut_sv.id)

    seen_res: set[int] = set()
    for sv in SourceVersion.objects.filter(pk__in=sorted(sv_ids)).select_related("resource").order_by("id"):
        if sv.resource_id not in seen_res:
            pin_source_version(release, sv)
            seen_res.add(sv.resource_id)

    validate_release(
        release,
        require_public_rights=require_public_rights,
        validate_corpus=True,
        strict_corpus_counts=strict_corpus_counts,
    )
    approve_release(release)
    publish_release(
        release,
        require_public_rights=require_public_rights,
        validate_corpus=True,
        strict_corpus_counts=strict_corpus_counts,
    )
    return release


def _resource_display_name_arabic(code: str, fallback: str) -> str:
    labels = {
        "qul-quran-metadata-surah-names": "أسماء وبيانات السور (QUL)",
        "qul-quran-metadata-ayah": "بيانات الآيات القرآنية (QUL)",
        "qul-kfgqpc-hafs-wbw": "رسم حفص لمجمع الملك فهد — كلمة بكلمة (QUL)",
        "qul-digital-khatt-v2-wbw": "رسم الخط الرقمي Digital Khatt V2 — كلمة بكلمة (QUL)",
        "qul-quran-metadata-juz": "فهرس الأجزاء (QUL)",
        "qul-quran-metadata-hizb": "فهرس الأحزاب (QUL)",
        "qul-quran-metadata-rub": "فهرس الأرباع (QUL)",
        "qul-quran-metadata-manzil": "فهرس المنازل (QUL)",
        "qul-quran-metadata-ruku": "فهرس الأركاع (QUL)",
        "qul-quran-metadata-sajda": "فهرس السجدات (QUL)",
        "qul-layout-madani-1421h-15lines": "تخطيط مصحف المدينة النبوية ١٤٢١هـ (١٥ سطرًا — QUL)",
        "qul-font-digital-khatt-v2": "خط الخط الرقمي Digital Khatt V2 (SIL OFL 1.1)",
        "qul-font-qpc-hafs-uthmanic": "خط مصحف حفص العثماني V22 (مجمع الملك فهد)",
        "qul-header-surah-name-font": "خط عناوين السور (CC BY 4.0 — QUL)",
        "qul-header-juz-name-font": "خط عناوين الأجزاء (CC BY 4.0 — QUL)",
        "qul-mutashabihat-ul-quran": "بيانات متشابهات القرآن (QUL)",
        "fathaker-madani-cartouche-svg": "إطار عنوان السورة المدني الهندسي (فذكر — أصلي)",
        "fathaker-dk-native-opentype-renderer": "محرك عرض الخط الرقمي OpenType (فذكر — أصلي)",
    }
    return labels.get(code, fallback)


def publish_content_release(
    release: ContentRelease,
    output_dir: Path,
    *,
    publication_mode: str = "public_eligible",
    allow_private_development: bool = False,
    signing_keys: list[SigningKeySpec] | tuple[SigningKeySpec, ...] | None = None,
    release_sequence: int = 1,
    channel_sequence: int | None = None,
    published_at: str | None = None,
    rollback_authorization: dict | None = None,
    font_search_dirs: list[Path] | None = None,
    qul_root: Path | None = None,
    include_private_preview_mutashabihat: bool = False,
    require_approved_mutashabihat: bool = False,
    legacy_sqlite_path: Path | None = None,
    radio_catalog_revision: str = "radio-v1",
    radio_catalog_override: dict | None = None,
    channel_name: str | None = None,
    write_compressed_sidecars: bool = True,
    font_conversion_disclosure: dict | None = None,
) -> dict:
    """Publish a pinned immutable ContentRelease into verified, Ed25519-signed schema-v2 offline packs."""
    started = time.perf_counter()

    if publication_mode not in {"public_eligible", "private_development"}:
        raise ContentPublishError(
            f"Unsupported publication_mode '{publication_mode}'. Expected 'public_eligible' or 'private_development'."
        )
    if publication_mode == "private_development" and not allow_private_development:
        raise ContentPublishError(
            "publication_mode='private_development' requires explicit allow_private_development=True."
        )
    if publication_mode == "public_eligible" and include_private_preview_mutashabihat:
        raise ContentPublishError(
            "Refusing to include private_preview Mutashabihat data in public_eligible publication."
        )
    if not isinstance(release_sequence, int) or isinstance(release_sequence, bool) or release_sequence < 1:
        raise ContentPublishError(f"release_sequence must be a positive integer >= 1 (got {release_sequence!r}).")

    trust_domain = publication_mode_to_trust_domain(publication_mode)
    if not signing_keys:
        raise ContentPublishError(
            f"Detached Ed25519 signing_keys are mandatory for schema-v2 publication (trustDomain='{trust_domain}'); "
            "no unsigned fallback is permitted."
        )
    for sk in signing_keys:
        if sk.trust_domain != trust_domain:
            raise ContentPublishError(
                f"Signing key '{sk.key_id}' trustDomain='{sk.trust_domain}' does not match "
                f"publication trustDomain='{trust_domain}'."
            )
    sorted_key_ids = sorted({sk.key_id for sk in signing_keys})
    if len(sorted_key_ids) != len(signing_keys):
        raise ContentPublishError("Duplicate keyId provided in signing_keys.")

    out_root = _assert_safe_output_dir(output_dir)
    if release.status not in {"validated", "approved", "published", "superseded", "rolled_back"}:
        raise ContentPublishError(
            f"ContentRelease '{release.release_id}' must be validated/approved/published (got '{release.status}')."
        )

    # Strictly resolve frozen inputs from release pins (verifies reproducibility if locked)
    resolved_inputs = resolve_release_inputs(release)
    corpus = release.corpus

    # Fetch exact pinned relations (NOT mutable live active rows!)
    script_pins = list(
        release.script_variant_pins.select_related("script_variant", "script_variant__source_version", "script_variant__source_version__resource")
        .order_by("script_code")
    )
    search_pins = list(
        release.search_profile_pins.select_related("search_profile_version").order_by("profile_code")
    )
    layout_pins = list(
        release.mushaf_layout_pins.select_related("layout_version", "layout_version__edition", "layout_version__source_version")
        .order_by("edition_code")
    )
    profile_pins = list(
        release.render_profile_pins.select_related(
            "render_profile",
            "render_profile__script_variant",
            "render_profile__layout_version",
            "render_profile__font_pack",
            "render_profile__surah_header_pack",
            "render_profile__juz_header_pack",
        ).order_by("profile_code")
    )
    asset_pins = list(
        release.asset_pack_pins.select_related("asset_pack", "asset_pack__source_version", "asset_pack__source_version__resource")
        .prefetch_related("asset_pack__files")
        .order_by("pack_code")
    )
    source_pins = list(
        release.source_pins.select_related("source_version", "source_resource").order_by("source_resource__code")
    )
    mut_pins = list(
        release.mutashabihat_pins.select_related("source_version", "source_version__resource").order_by("dataset_code")
    )

    if not script_pins or not layout_pins or not profile_pins or not search_pins or not asset_pins:
        raise ContentPublishError(
            f"Release '{release.release_id}' is missing required pinned components "
            f"(scripts={len(script_pins)}, layouts={len(layout_pins)}, profiles={len(profile_pins)}, "
            f"search={len(search_pins)}, assets={len(asset_pins)})."
        )

    # Validate required scripts (qpc_hafs + digital_khatt_v2) and ban QPC V2 glyphs in core packs
    script_by_code = {sp.script_code: sp for sp in script_pins}
    for req_script in ("qpc_hafs", "digital_khatt_v2"):
        if req_script not in script_by_code:
            raise ContentPublishError(f"Release '{release.release_id}' missing required ScriptVariant '{req_script}'.")
    for sp in script_pins:
        if sp.script_variant.encoding_kind != "unicode" or sp.script_code == "qpc_v2_glyph":
            raise ContentPublishError(
                f"Restricted/non-Unicode ScriptVariant '{sp.script_code}' must not be included in core offline packs."
            )

    # Ban QPC V2 604 page fonts and QCF_SurahHeader_COLOR from core offline packs
    for ap in asset_pins:
        if "qpc-v2" in ap.pack_code or "qcf" in ap.pack_code.lower():
            raise ContentPublishError(
                f"Restricted AssetPack '{ap.pack_code}' must not be included in automatic core offline packs."
            )
    for rp in profile_pins:
        if rp.render_profile.is_private_research_only or rp.pinned_rendering_engine == "qpc_v2_page_font_research":
            raise ContentPublishError(
                f"Private research RenderProfile '{rp.profile_code}' cannot be bundled in core offline packs."
            )

    # STRICT PUBLIC-ELIGIBLE FAIL-CLOSED GATES (evaluating FROZEN pinned eligibility fields!)
    gate_failures: list[str] = []
    if publication_mode == "public_eligible":
        for src_pin in source_pins:
            if not src_pin.pinned_rights_cleared:
                gate_failures.append(
                    f"source_rights_unresolved:{src_pin.source_resource.code}({src_pin.pinned_rights_status})"
                )
            if not (src_pin.source_version.required_attribution or "").strip():
                gate_failures.append(f"missing_attribution:{src_pin.source_resource.code}")
        for sp in script_pins:
            if not sp.pinned_distribution_eligible:
                gate_failures.append(f"script_not_distribution_eligible:{sp.script_code}")
        for lp in layout_pins:
            if not lp.pinned_distribution_eligible:
                gate_failures.append(f"layout_not_distribution_eligible:{lp.edition_code}")
        for rp in profile_pins:
            if not rp.pinned_distribution_eligible:
                gate_failures.append(f"render_profile_not_distribution_eligible:{rp.profile_code}")
        for ap in asset_pins:
            if not ap.pinned_distribution_approved:
                gate_failures.append(f"asset_pack_not_approved:{ap.pack_code}")

        # Verify render profile dependencies match pinned scripts, layout, and asset packs
        pinned_pack_ids = {ap.asset_pack_id for ap in asset_pins}
        for rp in profile_pins:
            prof = rp.render_profile
            if prof.font_pack_id not in pinned_pack_ids:
                gate_failures.append(f"unpinned_font_pack:{prof.font_pack}")
            if prof.surah_header_pack_id and prof.surah_header_pack_id not in pinned_pack_ids:
                gate_failures.append(f"unpinned_surah_header_pack:{prof.surah_header_pack}")
            if prof.juz_header_pack_id and prof.juz_header_pack_id not in pinned_pack_ids:
                gate_failures.append(f"unpinned_juz_header_pack:{prof.juz_header_pack}")

        if require_approved_mutashabihat:
            total_approved = sum(mp.pinned_approved_phrase_count for mp in mut_pins)
            if total_approved == 0:
                gate_failures.append("mutashabihat_zero_approved_phrases")

        if gate_failures:
            raise ContentPublishError(
                f"Public-eligible publication FAILED CLOSED for release '{release.release_id}' "
                f"({len(gate_failures)} gate violations): " + ", ".join(gate_failures[:10])
            )

    # Verify dependency completeness in both modes
    pinned_pack_by_id = {ap.asset_pack_id: ap for ap in asset_pins}
    for rp in profile_pins:
        prof = rp.render_profile
        if prof.font_pack_id not in pinned_pack_by_id:
            raise ContentPublishError(
                f"RenderProfile '{prof}' references unpinned font_pack '{prof.font_pack}'."
            )

    # 1. Build `quran-core` pack & exhaustively verify deterministic canonical token reconstruction
    surah_ligs, juz_ligs = _load_ligature_maps(qul_root)
    surahs = list(Surah.objects.filter(corpus=corpus).order_by("surah_number"))
    ayahs = list(Ayah.objects.filter(corpus=corpus).select_related("surah").order_by("number_in_corpus"))
    tokens = list(
        QuranToken.objects.filter(corpus=corpus)
        .select_related("ayah", "ayah__surah")
        .order_by("global_token_index")
    )
    if not surahs or not ayahs or not tokens:
        raise ContentPublishError(f"Corpus '{corpus.code}' is empty or incomplete.")

    # Map each ayah_id -> (1-based number_in_corpus, first_global_token_index, last_global_token_index)
    ayah_idx_by_id: dict[int, int] = {}
    ayah_idx_by_vk: dict[str, int] = {}
    ayah_token_bounds: dict[int, list[int]] = {}
    for tok in tokens:
        bounds = ayah_token_bounds.get(tok.ayah_id)
        if bounds is None:
            ayah_token_bounds[tok.ayah_id] = [tok.global_token_index, tok.global_token_index]
        else:
            bounds[1] = tok.global_token_index

    compact_ayahs: list[list] = []
    compact_sajdas: list[list] = []
    tok_cursor = 0
    for i, a in enumerate(ayahs):
        seq = i + 1
        if a.number_in_corpus != seq:
            raise ContentPublishError(
                f"Non-contiguous Ayah.number_in_corpus at {a.verse_key}: expected {seq}, got {a.number_in_corpus}."
            )
        bounds = ayah_token_bounds.get(a.id)
        if not bounds:
            raise ContentPublishError(f"Ayah '{a.verse_key}' has zero QuranToken rows.")
        first_g, last_g = bounds[0], bounds[1]
        expected_tok_count = a.semantic_words_count + 1
        if last_g - first_g + 1 != expected_tok_count:
            raise ContentPublishError(
                f"Ayah '{a.verse_key}' token span mismatch: span={last_g - first_g + 1}, expected={expected_tok_count}."
            )
        # Exhaustively verify every token in this ayah matches deterministic reconstruction
        for pos in range(1, expected_tok_count + 1):
            t = tokens[tok_cursor]
            exp_kind = "word" if pos <= a.semantic_words_count else "end_marker"
            exp_loc = f"{a.surah.surah_number}:{a.number_in_surah}:{pos}"
            if (
                t.ayah_id != a.id
                or t.global_token_index != first_g + pos - 1
                or t.position_in_ayah != pos
                or t.location != exp_loc
                or t.token_kind != exp_kind
            ):
                raise ContentPublishError(
                    f"Canonical token identity round-trip FAILED at {exp_loc} (got {t.location}, kind={t.token_kind})."
                )
            tok_cursor += 1

        ayah_idx_by_id[a.id] = seq
        ayah_idx_by_vk[a.verse_key] = seq
        compact_ayahs.append([
            a.surah.surah_number,
            a.number_in_surah,
            a.semantic_words_count,
            first_g,
            last_g,
            a.juz_number,
            a.hizb_number,
            a.rub_number,
            a.manzil_number,
            a.ruku_number,
            a.sajda_number,
            a.sajda_type or "",
        ])
        if a.sajda_number is not None:
            compact_sajdas.append([a.sajda_number, seq, a.sajda_type or ""])

    if tok_cursor != len(tokens):
        raise ContentPublishError(
            f"Canonical token reconstruction count mismatch: verified {tok_cursor} != total {len(tokens)}."
        )
    compact_sajdas.sort(key=lambda r: r[0])

    divisions_payload: dict[str, list[list]] = {
        "juz": [],
        "hizb": [],
        "rub": [],
        "manzil": [],
        "ruku": [],
    }
    for div in (
        QuranDivision.objects.filter(corpus=corpus)
        .order_by("division_type", "number")
    ):
        if div.division_type in divisions_payload:
            divisions_payload[div.division_type].append([
                div.number,
                div.surah_relative_number,
                ayah_idx_by_id[div.first_ayah_id],
                ayah_idx_by_id[div.last_ayah_id],
                div.verses_count,
            ])

    quran_core_payload = {
        "schema": SCHEMA_VERSION,
        "packId": "quran-core",
        "corpus": {
            "code": corpus.code,
            "nameArabic": corpus.name_arabic,
            "nameEnglish": corpus.name_english,
            "countingTradition": corpus.counting_tradition,
            "surahCount": len(surahs),
            "ayahCount": len(ayahs),
            "tokenCount": len(tokens),
            "semanticWordCount": sum(a.semantic_words_count for a in ayahs),
        },
        "surahs": [
            {
                "n": s.surah_number,
                "nameArabic": s.name_arabic,
                "nameWithoutTashkeel": s.name_without_tashkeel,
                "nameSimple": s.name_simple,
                "nameTransliterated": s.name_transliterated,
                "revelationPlace": s.revelation_place,
                "revelationOrder": s.revelation_order,
                "versesCount": s.verses_count,
                "bismillahPre": bool(s.bismillah_pre),
                "headerLigature": surah_ligs.get(s.surah_number),
            }
            for s in surahs
        ],
        "ayahs": compact_ayahs,
        "divisions": divisions_payload,
        "sajdas": compact_sajdas,
        "juzLigatures": {str(k): v for k, v in sorted(juz_ligs.items())},
    }
    _validate_v2_schema("quran-core", quran_core_payload)

    # 2 & 3. Build `quran-script-qpc-hafs` and `quran-script-digital-khatt-v2` with 100% byte-faithful verification
    script_packs_payloads: dict[str, dict] = {}
    for code, pack_id in (
        ("qpc_hafs", "quran-script-qpc-hafs"),
        ("digital_khatt_v2", "quran-script-digital-khatt-v2"),
    ):
        sp_pin = script_by_code[code]
        sv = sp_pin.script_variant
        rows = list(
            TokenScriptText.objects.filter(script_variant=sv)
            .order_by("token__global_token_index")
            .values_list("token__global_token_index", "text_raw")
        )
        if len(rows) != len(tokens):
            raise ContentPublishError(
                f"ScriptVariant '{sv}' row count mismatch: {len(rows)} != {len(tokens)}."
            )
        token_strings: list[str] = []
        for expected_g, (actual_g, text_raw) in enumerate(rows, start=1):
            if actual_g != expected_g:
                raise ContentPublishError(
                    f"ScriptVariant '{sv}' global_token_index mismatch at {expected_g}: got {actual_g}."
                )
            token_strings.append(text_raw)

        payload = {
            "schema": SCHEMA_VERSION,
            "packId": pack_id,
            "corpusCode": corpus.code,
            "scriptCode": sv.code,
            "scriptVersion": sp_pin.pinned_script_version,
            "encodingKind": "unicode",
            "unicodePolicy": sv.unicode_policy,
            "tokenJoinSeparator": sv.token_join_separator,
            "isCanonicalCopyText": bool(sv.is_canonical_copy_text),
            "isSearchableText": bool(sv.is_searchable_text),
            "contentSha256": sp_pin.pinned_content_sha256,
            "tokenCount": len(token_strings),
            "tokens": token_strings,
        }
        _validate_v2_schema("quran-script", payload)
        # Verify exact JSON encode->decode string round-trip for every single token
        rt_tokens = json.loads(canonical_json_bytes(payload).decode("utf-8"))["tokens"]
        if rt_tokens != token_strings:
            raise ContentPublishError(f"Exact Unicode round-trip check failed for '{pack_id}'.")
        script_packs_payloads[pack_id] = payload

    # 4. Build `mushaf-layout-1421h` pack (shared layout, zero duplicated Quran text)
    layout_pin = layout_pins[0]
    layout_ver = layout_pin.layout_version
    pages = list(MushafPage.objects.filter(layout_version=layout_ver).order_by("page_number"))
    lines_by_page: dict[int, list[MushafLine]] = defaultdict(list)
    for ln in (
        MushafLine.objects.filter(layout_version=layout_ver)
        .select_related("page", "surah")
        .order_by("page__page_number", "line_number")
    ):
        lines_by_page[ln.page.page_number].append(ln)

    compact_pages: list[list] = []
    total_lines_emitted = 0
    for p in pages:
        compact_lines: list[list[int]] = []
        for ln in lines_by_page.get(p.page_number, []):
            c_flag = 1 if ln.is_centered else 0
            if ln.line_type == "ayah":
                compact_lines.append([ln.line_number, 0, c_flag, int(ln.first_global_token_index), int(ln.last_global_token_index)])
            elif ln.line_type == "surah_name":
                compact_lines.append([ln.line_number, 1, c_flag, int(ln.surah.surah_number)])
            elif ln.line_type == "basmallah":
                compact_lines.append([ln.line_number, 2, c_flag])
            else:
                raise ContentPublishError(f"Unknown MushafLine type '{ln.line_type}' on page {p.page_number}.")
        total_lines_emitted += len(compact_lines)
        compact_pages.append([
            p.page_number,
            p.first_global_token_index,
            p.last_global_token_index,
            p.primary_juz,
            p.primary_hizb,
            p.primary_rub,
            compact_lines,
        ])

    layout_payload = {
        "schema": SCHEMA_VERSION,
        "packId": "mushaf-layout-1421h",
        "corpusCode": corpus.code,
        "editionCode": layout_pin.edition_code,
        "editionNameArabic": layout_ver.edition.name_arabic,
        "editionNameEnglish": layout_ver.edition.name_english,
        "layoutVersion": layout_pin.pinned_layout_version,
        "layoutContentSha256": layout_pin.pinned_content_sha256,
        "totalPages": len(compact_pages),
        "totalLines": total_lines_emitted,
        "coveredTokens": layout_pin.pinned_covered_token_count,
        "basmallahText": BASMALLAH_TEXT,
        "pages": compact_pages,
    }
    _validate_v2_schema("mushaf-layout", layout_payload)

    # 5. Build `quran-search` pack (versioned profiles; deduplicated uthmaniNoTashkeel & legacyCompat)
    search_profiles_meta: list[dict] = []
    uthmani_no_tashkeel_shared: list[str] | None = None
    uthmani_folded_by_algo: dict[str, list[str]] = {}
    legacy_display_shared: list[str] | None = None
    legacy_plain_shared: list[str] | None = None
    default_algo = "norm-v1"

    for sp_pin in sorted(search_pins, key=lambda x: (0 if x.pinned_algorithm_version == "norm-v1" else 1, x.profile_code)):
        spv = sp_pin.search_profile_version
        algo = sp_pin.pinned_algorithm_version
        algo_cfg = SEARCH_ALGORITHMS.get(algo, {})
        stability = algo_cfg.get("stability", "experimental")
        rows = list(
            AyahSearchProfile.objects.filter(profile_version=spv)
            .order_by("ayah__number_in_corpus")
            .values_list("legacy_display_text", "legacy_plain_text", "uthmani_no_tashkeel", "uthmani_folded")
        )
        if len(rows) != len(ayahs):
            raise ContentPublishError(
                f"SearchProfileVersion '{spv}' row count mismatch: {len(rows)} != {len(ayahs)}."
            )
        plain_list = [r[2] for r in rows]
        folded_list = [r[3] for r in rows]
        if uthmani_no_tashkeel_shared is None:
            uthmani_no_tashkeel_shared = plain_list
        uthmani_folded_by_algo[algo] = folded_list

        has_legacy = any(r[0] or r[1] for r in rows)
        if has_legacy and legacy_display_shared is None:
            legacy_display_shared = [r[0] for r in rows]
            legacy_plain_shared = [r[1] for r in rows]

        is_default = algo == "norm-v1"
        if is_default:
            default_algo = algo
        search_profiles_meta.append({
            "code": sp_pin.profile_code,
            "version": sp_pin.pinned_version,
            "algorithmVersion": algo,
            "stability": "recommended_default" if stability == "recommended_default" else "experimental",
            "isDefault": is_default,
            "profileSha256": sp_pin.pinned_profile_sha256,
            "includesLegacyCompat": has_legacy,
        })

    if default_algo not in uthmani_folded_by_algo:
        default_algo = search_profiles_meta[0]["algorithmVersion"]

    search_payload = {
        "schema": SCHEMA_VERSION,
        "packId": "quran-search",
        "corpusCode": corpus.code,
        "defaultAlgorithm": default_algo,
        "ayahCount": len(ayahs),
        "profiles": search_profiles_meta,
        "uthmaniNoTashkeel": uthmani_no_tashkeel_shared or [],
        "uthmaniFoldedByAlgorithm": uthmani_folded_by_algo,
        "legacyCompat": (
            {"display": legacy_display_shared, "plain": legacy_plain_shared}
            if legacy_display_shared is not None and legacy_plain_shared is not None
            else None
        ),
    }
    _validate_v2_schema("quran-search", search_payload)

    # 6. Build `mutashabihat` pack (strictly frozen approved in public_eligible; optional private_preview in dev)
    mut_phrases_list: list[dict] = []
    mut_quarantined_list: list[list] = []
    approved_phrase_count = sum(mp.pinned_approved_phrase_count for mp in mut_pins)
    approved_occ_count = sum(mp.pinned_approved_occurrence_count for mp in mut_pins)

    if publication_mode == "public_eligible" or not include_private_preview_mutashabihat:
        # Strictly read from frozen ContentReleaseMutashabihat.pinned_relationships_json!
        for mp in mut_pins:
            for rel in mp.pinned_relationships_json or []:
                if rel.get("approval_source") not in MutashabihatPhrase.APPROVED_PROVENANCE_SOURCES:
                    raise ContentPublishError(
                        f"Pinned Mutashabihat phrase {rel.get('external_phrase_id')} lacks valid approval_source."
                    )
                occ_tuples = []
                for o in rel.get("occurrences", []):
                    if o.get("approval_source") not in MutashabihatOccurrence.APPROVED_PROVENANCE_SOURCES:
                        raise ContentPublishError(
                            f"Pinned Mutashabihat occurrence {o.get('stable_occurrence_id')} lacks valid approval_source."
                        )
                    occ_tuples.append([
                        str(o["stable_occurrence_id"]),
                        int(o["number_in_corpus"]),
                        int(o["word_from"]),
                        int(o["word_to"]),
                        o.get("start_global_token_index"),
                        o.get("end_global_token_index"),
                        "approved",
                        str(o["approval_source"]),
                        str(o["match_kind"]),
                        bool(o.get("is_source_ayah", False)),
                    ])
                if len(occ_tuples) < 2:
                    raise ContentPublishError(
                        f"Pinned approved phrase {rel.get('external_phrase_id')} has < 2 occurrences."
                    )
                src_idx = ayah_idx_by_vk[rel["source_ayah_key"]]
                mut_phrases_list.append({
                    "id": int(rel["external_phrase_id"]),
                    "publicId": str(rel["phrase_public_id"]),
                    "srcAyahIdx": src_idx,
                    "srcFrom": int(rel["source_word_from"]),
                    "srcTo": int(rel["source_word_to"]),
                    "srcValid": True,
                    "srcBlocked": False,
                    "srcInOccs": bool(rel.get("source_in_exported_occurrences", True)),
                    "status": "approved",
                    "approval": str(rel["approval_source"]),
                    "isApproved": True,
                    "occs": occ_tuples,
                })
        dataset_status = (
            "approved_complete"
            if len(mut_phrases_list) > 0
            else "empty_pending_scholarly_approval"
        )
        mut_visibility = "public_eligible"
        mut_contains_private = False
    else:
        # Authorized private_development preview ONLY (using pinned Mutashabihat SourceVersion)
        mut_sv_ids = [mp.source_version_id for mp in mut_pins]
        if not mut_sv_ids:
            fallback_sv = SourceVersion.objects.filter(resource__resource_kind="mutashabihat").order_by("-id").first()
            if fallback_sv is not None:
                mut_sv_ids = [fallback_sv.id]
        for m_sv_id in mut_sv_ids:
            valid_phrases_qs = _filter_phrases_by_visibility(
                MutashabihatPhrase.objects.filter(corpus=corpus, source_version_id=m_sv_id),
                "private_preview",
            ).select_related("source_ayah").order_by("external_phrase_id")
            phrases_by_id = {p.id: p for p in valid_phrases_qs}
            occs_by_phrase: dict[int, list[MutashabihatOccurrence]] = defaultdict(list)
            for o in (
                _filter_occurrences_by_visibility(
                    MutashabihatOccurrence.objects.filter(
                        corpus=corpus,
                        source_version_id=m_sv_id,
                        phrase_id__in=list(phrases_by_id.keys()),
                    ),
                    "private_preview",
                )
                .select_related("ayah")
                .order_by("phrase__external_phrase_id", "ayah__number_in_corpus", "word_from", "word_to")
            ):
                occs_by_phrase[o.phrase_id].append(o)

            for p in valid_phrases_qs:
                p_occs = occs_by_phrase.get(p.id, [])
                if not p_occs:
                    continue
                occ_tuples = [
                    [
                        o.stable_occurrence_id,
                        ayah_idx_by_id[o.ayah_id],
                        int(o.word_from),
                        int(o.word_to),
                        o.start_global_token_index,
                        o.end_global_token_index,
                        o.review_status,
                        o.approval_source,
                        o.match_kind,
                        bool(o.is_source_ayah),
                    ]
                    for o in p_occs
                ]
                mut_phrases_list.append({
                    "id": int(p.external_phrase_id),
                    "publicId": p.public_id,
                    "srcAyahIdx": ayah_idx_by_id[p.source_ayah_id],
                    "srcFrom": int(p.source_word_from),
                    "srcTo": int(p.source_word_to),
                    "srcValid": bool(p.source_range_valid),
                    "srcBlocked": not bool(p.source_range_valid),
                    "srcInOccs": bool(p.source_in_exported_occurrences),
                    "status": p.review_status,
                    "approval": p.approval_source,
                    "isApproved": p.review_status == "approved",
                    "occs": occ_tuples,
                })

            for qocc in (
                MutashabihatOccurrence.objects.filter(
                    corpus=corpus,
                    source_version_id=m_sv_id,
                    review_status__in=["blocked", "duplicate_quarantined"],
                )
                .select_related("phrase")
                .order_by("phrase__external_phrase_id", "ayah__number_in_corpus", "original_word_from")
            ):
                mut_quarantined_list.append([
                    ayah_idx_by_id[qocc.ayah_id],
                    int(qocc.phrase.external_phrase_id),
                    int(qocc.original_word_from),
                    int(qocc.original_word_to),
                    qocc.review_status,
                    qocc.match_kind,
                    bool(qocc.is_exact_duplicate),
                    list(qocc.anomaly_flags or []),
                ])

        dataset_status = "private_preview_unapproved"
        mut_visibility = "private_preview"
        mut_contains_private = True

    included_occ_count = sum(len(p["occs"]) for p in mut_phrases_list)
    mutashabihat_payload = {
        "schema": SCHEMA_VERSION,
        "packId": "mutashabihat",
        "corpusCode": corpus.code,
        "visibility": mut_visibility,
        "containsPrivatePreviewData": mut_contains_private,
        "datasetStatus": dataset_status,
        "approvedPhraseCount": approved_phrase_count,
        "approvedOccurrenceCount": approved_occ_count,
        "includedPhraseCount": len(mut_phrases_list),
        "includedOccurrenceCount": included_occ_count,
        "relationshipSha256": canonical_json_sha256(mut_phrases_list),
        "phrases": mut_phrases_list,
        "quarantined": mut_quarantined_list,
    }
    _validate_v2_schema("mutashabihat", mutashabihat_payload)

    # 7. Build `font-assets` binary artifacts & `render-profiles` pack
    default_font_dirs: list[Path] = []
    if font_search_dirs:
        default_font_dirs.extend(font_search_dirs)
    if qul_root is not None:
        ext_root = Path(qul_root).expanduser().resolve() / "extracted"
        if ext_root.is_dir():
            for sub in (
                "font/digital-khatt-v2-font/DigitalKhattV2.otf.zip__ext",
                "font/qpc-hafs-font/UthmanicHafs_V22.woff2.zip__ext",
                "font/surah-name-header-font/header-surah-name.woff2.zip__ext",
                "font/juz-name-header-font/header-juz.woff2.zip__ext",
            ):
                p_sub = ext_root / sub
                if p_sub.is_dir():
                    default_font_dirs.append(p_sub)

    pack_code_to_asset_id = {
        "font-digital-khatt-v2": "digitalKhattV2",
        "font-qpc-hafs-uthmanic": "uthmanicHafsV22",
        "header-surah-name-ccby": "surahHeader",
        "header-juz-name-ccby": "juzHeader",
    }

    font_artifacts_meta: list[dict] = []
    font_binary_blobs: dict[str, bytes] = {}
    font_asset_ids_present: set[str] = set()
    for ap_pin in asset_pins:
        ap = ap_pin.asset_pack
        asset_id = pack_code_to_asset_id.get(ap.code)
        if asset_id is None:
            continue
        files = list(ap.files.all().order_by("relative_path"))
        if len(files) != 1:
            raise ContentPublishError(f"Expected 1 AssetFile in font AssetPack '{ap}', got {len(files)}.")
        af = files[0]
        src_file = _resolve_font_binary(af, default_font_dirs)
        raw_bytes = src_file.read_bytes()
        decoded_sha = _sha256_bytes(raw_bytes)
        ext = Path(af.relative_path).suffix.lower()
        stem = Path(af.relative_path).stem
        artifact_rel_path = f"assets/{stem}.{decoded_sha[:16]}{ext}"
        comp_meta, _, _ = _compress_metrics(raw_bytes)
        font_artifacts_meta.append({
            "id": asset_id,
            "path": artifact_rel_path,
            "mediaType": af.media_type,
            "decodedSha256": decoded_sha,
            "decodedBytes": len(raw_bytes),
            "compression": comp_meta,
            "distributionEligible": bool(ap_pin.pinned_distribution_approved),
            "attributionRefs": [ap.source_version.resource.code],
        })
        font_binary_blobs[artifact_rel_path] = raw_bytes
        font_asset_ids_present.add(asset_id)

    for req_font_id in ("digitalKhattV2", "uthmanicHafsV22", "surahHeader", "juzHeader"):
        if req_font_id not in font_asset_ids_present:
            raise ContentPublishError(f"Missing required font asset '{req_font_id}' in pinned AssetPacks.")

    render_profiles_list: list[dict] = []
    render_profile_deps: list[dict] = []
    for rp_pin in profile_pins:
        rp = rp_pin.render_profile
        font_asset_id = pack_code_to_asset_id.get(rp.font_pack.code, rp.font_pack.code)
        render_profiles_list.append({
            "code": rp_pin.profile_code,
            "version": rp_pin.pinned_profile_version,
            "displayName": rp.display_name,
            "readingMode": rp_pin.pinned_reading_mode,
            "renderingEngine": rp_pin.pinned_rendering_engine,
            "algorithmVersion": rp_pin.pinned_algorithm_version,
            "scriptCode": rp.script_variant.code,
            "scriptVersion": rp.script_variant.version,
            "encodingKind": "unicode",
            "layoutVersion": rp.layout_version.version if rp.layout_version_id else None,
            "fontPackCode": rp.font_pack.code,
            "fontPackVersion": rp.font_pack.version,
            "fontAssetId": font_asset_id,
            "isPrivateResearchOnly": False,
            "distributionEligible": bool(rp_pin.pinned_distribution_eligible),
            "profileSha256": rp_pin.pinned_profile_sha256,
            "rendererConfig": dict(rp.renderer_config_json or {}),
        })
        req_packs = ["quran-core", f"quran-script-{rp.script_variant.code.replace('_', '-')}", "font-assets"]
        if rp.layout_version_id is not None:
            req_packs.append("mushaf-layout-1421h")
        req_fonts = [font_asset_id, "surahHeader", "juzHeader"]
        if font_asset_id != "uthmanicHafsV22":
            req_fonts.append("uthmanicHafsV22")
        render_profile_deps.append({
            "profileCode": rp_pin.profile_code,
            "profileVersion": rp_pin.pinned_profile_version,
            "requiredPackIds": sorted(set(req_packs)),
            "requiredFontAssetIds": sorted(set(req_fonts)),
        })

    render_profiles_payload = {
        "schema": SCHEMA_VERSION,
        "packId": "render-profiles",
        "corpusCode": corpus.code,
        "editionCode": layout_pin.edition_code,
        "surah1HeaderFallback": SURAH_1_HEADER_FALLBACK,
        "approvedSurahHeadingStyle": "madani_cartouche_font",
        "excludedAssets": list(EXCLUDED_ASSETS),
        "profiles": render_profiles_list,
    }
    _validate_v2_schema("render-profiles", render_profiles_payload)

    # 8. Build `radio-catalog` pack
    radio_payload = _extract_radio_catalog_from_db(
        legacy_sqlite_path=legacy_sqlite_path,
        catalog_revision=radio_catalog_revision,
        radio_catalog_override=radio_catalog_override,
    )

    # 9. Build `source-attribution` pack (Arabic-friendly offline Sources & Credits foundation)
    attribution_resources: list[dict] = []
    seen_attr_ids: set[str] = set()
    for src_pin in source_pins:
        sv = src_pin.source_version
        res = src_pin.source_resource
        mod_disclosure = ""
        if res.code == "qul-font-digital-khatt-v2" and font_conversion_disclosure:
            mod_disclosure = (
                f"Lossless WOFF2 repackaging of unmodified DigitalKhattV2.otf "
                f"(source SHA-256: {font_conversion_disclosure['source_sha256']}, "
                f"WOFF2 SHA-256: {font_conversion_disclosure['converted_sha256']}) "
                f"using fontTools {font_conversion_disclosure['tool']['fonttools_version']} + "
                f"brotli {font_conversion_disclosure['tool']['brotli_version']}. "
                f"All SFNT glyph/OpenType/name tables preserved byte-identically under SIL OFL 1.1."
            )
        elif res.code == "qul-font-qpc-hafs-uthmanic":
            mod_disclosure = "Shipped byte-unmodified from upstream KFGQPC/QUL WOFF2 archive."
        attribution_resources.append({
            "id": res.code,
            "provider": res.provider or "QUL (Tarteel AI)",
            "displayName": res.display_name,
            "displayNameArabic": _resource_display_name_arabic(res.code, res.display_name),
            "resourceKind": res.resource_kind,
            "versionLabel": sv.version_label,
            "officialUrl": res.official_url or "",
            "originalAuthors": sv.original_authors or res.default_authors or "Quranic Universal Library (QUL)",
            "copyrightNotice": sv.copyright_notice or "",
            "requiredAttribution": sv.required_attribution or f"{res.display_name} via {res.provider}",
            "licenseName": sv.license_name or "Unspecified on QUL (licence: null)",
            "licenseUrl": sv.license_url or res.official_url or "",
            "rightsStatus": src_pin.pinned_rights_status,
            "distributionEligible": bool(src_pin.pinned_rights_cleared),
            "isFirstParty": False,
            "modificationDisclosure": mod_disclosure,
        })
        seen_attr_ids.add(res.code)

    # First-party Fathaker assets
    first_party_entries = [
        {
            "id": "fathaker-madani-cartouche-svg",
            "provider": "Fathaker",
            "displayName": "Fathaker 1421H Madani Geometric Surah Cartouche (Inline SVG)",
            "displayNameArabic": _resource_display_name_arabic("fathaker-madani-cartouche-svg", ""),
            "resourceKind": "header_asset",
            "versionLabel": "2026.12.10-v1",
            "officialUrl": "",
            "originalAuthors": "Fathaker Project",
            "copyrightNotice": "Fathaker Project original artwork.",
            "requiredAttribution": "Fathaker Project (First-Party Original Asset).",
            "licenseName": "First-Party Project Asset",
            "licenseUrl": "",
            "rightsStatus": "cleared_with_attribution",
            "distributionEligible": True,
            "isFirstParty": True,
            "modificationDisclosure": "",
        },
        {
            "id": "fathaker-dk-native-opentype-renderer",
            "provider": "Fathaker",
            "displayName": "Fathaker Advanced Digital Khatt OpenType Renderer (jalt + basm)",
            "displayNameArabic": _resource_display_name_arabic("fathaker-dk-native-opentype-renderer", ""),
            "resourceKind": "rendering_software",
            "versionLabel": "dk-ot-v2.0",
            "officialUrl": "",
            "originalAuthors": "Fathaker Project",
            "copyrightNotice": "Fathaker Project original software.",
            "requiredAttribution": "Fathaker Project (First-Party Software).",
            "licenseName": "First-Party Project Software",
            "licenseUrl": "",
            "rightsStatus": "cleared_with_attribution",
            "distributionEligible": True,
            "isFirstParty": True,
            "modificationDisclosure": "",
        },
    ]
    for fp in first_party_entries:
        if fp["id"] not in seen_attr_ids:
            attribution_resources.append(fp)
            seen_attr_ids.add(fp["id"])

    attribution_resources.sort(key=lambda r: (1 if r["isFirstParty"] else 0, r["id"]))
    attribution_payload = {
        "schema": SCHEMA_VERSION,
        "packId": "source-attribution",
        "releaseId": release.release_id,
        "titleArabic": "المصادر والتراخيص وحقوق الإسناد",
        "titleEnglish": "Sources, Licenses & Attribution Credits",
        "summaryArabic": (
            "تُعرض بيانات المصحف والخطوط والمصادر القرآنية في فذكر وفق إسناد موثّق لكل مورد، "
            "مع حفظ حالة الحقوق والتراخيص للتحقق الكامل قبل أي نشر عام."
        ),
        "resources": attribution_resources,
    }
    _validate_v2_schema("source-attribution", attribution_payload)

    # Assemble all 10 immutable packs deterministically
    json_pack_specs: list[tuple[str, str, list[str], bool, list[str], dict]] = [
        (
            "quran-core",
            corpus.code,
            [],
            all(p.pinned_rights_cleared for p in source_pins if p.source_resource.resource_kind == "quran_metadata"),
            sorted({p.source_resource.code for p in source_pins if p.source_resource.resource_kind == "quran_metadata"}),
            quran_core_payload,
        ),
        (
            "quran-script-qpc-hafs",
            script_by_code["qpc_hafs"].pinned_script_version,
            ["quran-core"],
            bool(script_by_code["qpc_hafs"].pinned_distribution_eligible),
            [script_by_code["qpc_hafs"].script_variant.source_version.resource.code],
            script_packs_payloads["quran-script-qpc-hafs"],
        ),
        (
            "quran-script-digital-khatt-v2",
            script_by_code["digital_khatt_v2"].pinned_script_version,
            ["quran-core"],
            bool(script_by_code["digital_khatt_v2"].pinned_distribution_eligible),
            [script_by_code["digital_khatt_v2"].script_variant.source_version.resource.code],
            script_packs_payloads["quran-script-digital-khatt-v2"],
        ),
        (
            "mushaf-layout-1421h",
            layout_pin.pinned_layout_version,
            ["quran-core"],
            bool(layout_pin.pinned_distribution_eligible),
            [layout_ver.source_version.resource.code],
            layout_payload,
        ),
        (
            "quran-search",
            search_profiles_meta[0]["version"],
            ["quran-core", "quran-script-qpc-hafs"],
            bool(script_by_code["qpc_hafs"].pinned_distribution_eligible),
            [script_by_code["qpc_hafs"].script_variant.source_version.resource.code],
            search_payload,
        ),
        (
            "mutashabihat",
            mut_pins[0].source_version.version_label if mut_pins else "empty-v1",
            ["quran-core", "quran-script-qpc-hafs"],
            (not mut_contains_private)
            and all(
                p.pinned_rights_cleared
                for p in source_pins
                if p.source_resource.resource_kind == "mutashabihat"
            ),
            sorted({p.source_resource.code for p in source_pins if p.source_resource.resource_kind == "mutashabihat"})
            or ["fathaker-dk-native-opentype-renderer"],
            mutashabihat_payload,
        ),
        (
            "render-profiles",
            f"rp-{len(render_profiles_list)}",
            ["quran-core", "quran-script-qpc-hafs", "quran-script-digital-khatt-v2", "mushaf-layout-1421h", "font-assets"],
            all(rp["distributionEligible"] for rp in render_profiles_list),
            ["fathaker-dk-native-opentype-renderer", "fathaker-madani-cartouche-svg"],
            render_profiles_payload,
        ),
        (
            "radio-catalog",
            radio_payload["catalogRevision"],
            [],
            True,
            ["fathaker-dk-native-opentype-renderer"],
            radio_payload,
        ),
        (
            "source-attribution",
            release.release_id,
            [],
            True,
            ["fathaker-dk-native-opentype-renderer"],
            attribution_payload,
        ),
    ]

    packs_manifest_entries: list[dict] = []
    staged_blobs: dict[str, tuple[bytes, bytes, bytes | None]] = {}
    pack_measurements: list[dict] = []

    for pack_id, version_str, depends_on, dist_elig, attr_refs, payload in json_pack_specs:
        raw_bytes = canonical_json_bytes(payload)
        decoded_sha = _sha256_bytes(raw_bytes)
        comp_meta, gz_bytes, br_bytes = _compress_metrics(raw_bytes)
        rel_path = f"packs/{pack_id}.{decoded_sha[:16]}.json"
        artifact = {
            "id": "payload",
            "path": rel_path,
            "mediaType": "application/json; charset=utf-8",
            "decodedSha256": decoded_sha,
            "decodedBytes": len(raw_bytes),
            "compression": comp_meta,
            "distributionEligible": bool(dist_elig),
            "attributionRefs": attr_refs,
        }
        pack_sha = canonical_json_sha256([
            {
                "id": artifact["id"],
                "decodedSha256": artifact["decodedSha256"],
                "decodedBytes": artifact["decodedBytes"],
                "mediaType": artifact["mediaType"],
            }
        ])
        packs_manifest_entries.append({
            "id": pack_id,
            "kind": "indexeddb-json",
            "required": True,
            "tier": "core",
            "version": version_str,
            "dependsOn": depends_on,
            "packSha256": pack_sha,
            "totalDecodedBytes": len(raw_bytes),
            "distributionEligible": bool(dist_elig),
            "artifacts": [artifact],
        })
        staged_blobs[rel_path] = (raw_bytes, gz_bytes, br_bytes)
        pack_measurements.append({
            "packId": pack_id,
            "kind": "indexeddb-json",
            "required": True,
            "path": rel_path,
            "decodedSha256": decoded_sha,
            "decodedBytes": len(raw_bytes),
            "gzipBytes": comp_meta["gzip"]["bytes"],
            "brotliBytes": comp_meta.get("brotli", {}).get("bytes"),
            "distributionEligible": bool(dist_elig),
        })

    # Add `font-assets` pack
    font_artifacts_sorted = sorted(font_artifacts_meta, key=lambda a: a["id"])
    font_pack_sha = canonical_json_sha256([
        {
            "id": a["id"],
            "decodedSha256": a["decodedSha256"],
            "decodedBytes": a["decodedBytes"],
            "mediaType": a["mediaType"],
        }
        for a in font_artifacts_sorted
    ])
    font_total_decoded = sum(a["decodedBytes"] for a in font_artifacts_sorted)
    font_dist_elig = all(a["distributionEligible"] for a in font_artifacts_sorted)
    packs_manifest_entries.append({
        "id": "font-assets",
        "kind": "cache-assets",
        "required": True,
        "tier": "core",
        "version": f"fonts-{font_pack_sha[:12]}",
        "dependsOn": [],
        "packSha256": font_pack_sha,
        "totalDecodedBytes": font_total_decoded,
        "distributionEligible": font_dist_elig,
        "artifacts": font_artifacts_sorted,
    })
    for a in font_artifacts_sorted:
        raw_b = font_binary_blobs[a["path"]]
        _, gz_b, br_b = _compress_metrics(raw_b)
        staged_blobs[a["path"]] = (raw_b, gz_b, br_b)
        pack_measurements.append({
            "packId": f"font-assets:{a['id']}",
            "kind": "cache-assets",
            "required": True,
            "path": a["path"],
            "decodedSha256": a["decodedSha256"],
            "decodedBytes": a["decodedBytes"],
            "gzipBytes": a["compression"]["gzip"]["bytes"],
            "brotliBytes": a["compression"].get("brotli", {}).get("bytes"),
            "distributionEligible": bool(a["distributionEligible"]),
        })

    # Canonical ordering of packs in manifest for byte-identical determinism
    packs_manifest_entries.sort(key=lambda p: p["id"])

    all_packs_dist_eligible = all(p["distributionEligible"] for p in packs_manifest_entries)
    release_dist_eligible = (
        publication_mode == "public_eligible"
        and all_packs_dist_eligible
        and not mut_contains_private
    )

    manifest_payload = {
        "schema": SCHEMA_VERSION,
        "releaseId": release.release_id,
        "releaseSequence": release_sequence,
        "trustDomain": trust_domain,
        "corpusCode": corpus.code,
        "editionCode": layout_pin.edition_code,
        "layoutVersion": layout_pin.pinned_layout_version,
        "compatibility": {
            "minAppSchemaVersion": 2,
            "maxAppSchemaVersion": 2,
            "readerContractVersion": READER_CONTRACT_VERSION,
        },
        "publicationMode": publication_mode,
        "distributionEligible": release_dist_eligible,
        "deploymentEligible": release_dist_eligible,
        "containsPrivatePreviewData": mut_contains_private,
        "mutashabihatStatus": dataset_status,
        "inputManifestSha256": resolved_inputs["manifest_sha256"],
        "trustModel": {
            "hashScope": "decoded_uncompressed_bytes",
            "hashAlgorithm": "SHA-256",
            "authenticityStatus": "ed25519_detached_signed_v1",
            "sigContractVersion": SIG_CONTRACT_VERSION,
            "signatureAlgorithm": SUPPORTED_ALGORITHM,
            "signingKeyIds": sorted_key_ids,
            "manifestDeliveryPolicy": (
                "Same-origin HTTPS/loopback delivery with mandatory detached Ed25519 signature "
                "verification against pinned trust roots before trusting metadata or activating any release."
            ),
            "productionSigningRequirement": (
                "Detached Ed25519 signatures (fathaker-sig-v1) verified against pinned production "
                "public keys with monotonic channelSequence anti-replay enforcement; zero unsigned fallback."
            ),
        },
        "attributionPackId": "source-attribution",
        "renderProfileDependencies": sorted(render_profile_deps, key=lambda x: x["profileCode"]),
        "packs": packs_manifest_entries,
    }
    _validate_v2_schema("manifest", manifest_payload)

    manifest_bytes = canonical_json_bytes(manifest_payload)
    manifest_sha = _sha256_bytes(manifest_bytes)
    manifest_rel_path = f"releases/{release.release_id}/manifest.json"
    manifest_sig_rel_path = f"releases/{release.release_id}/manifest.sig.json"
    manifest_sig_envelope = sign_canonical_artifact(
        manifest_bytes,
        trust_domain=trust_domain,
        artifact_type="manifest",
        subject=manifest_rel_path,
        signing_keys=signing_keys,
    )
    manifest_sig_bytes = canonical_json_bytes(manifest_sig_envelope)

    # Verify dependency DAG inside manifest (no missing targets, no cycles)
    pack_id_set = {p["id"] for p in packs_manifest_entries}
    adj = {p["id"]: list(p["dependsOn"]) for p in packs_manifest_entries}
    for pid, deps in adj.items():
        for dep in deps:
            if dep not in pack_id_set:
                raise ContentPublishError(f"Pack '{pid}' depends on unknown pack '{dep}'.")
    visited: dict[str, int] = {}

    def _dfs(node: str) -> None:
        visited[node] = 1
        for nxt in adj[node]:
            st = visited.get(nxt, 0)
            if st == 1:
                raise ContentPublishError(f"Cycle detected in pack dependency graph at '{nxt}'.")
            if st == 0:
                _dfs(nxt)
        visited[node] = 2

    for pid in sorted(pack_id_set):
        if visited.get(pid, 0) == 0:
            _dfs(pid)

    # Stage & write immutable artifacts atomically
    out_root.mkdir(parents=True, mode=0o700, exist_ok=True)
    written_files = 0
    reused_files = 0
    with TemporaryDirectory(dir=out_root) as stage_str:
        stage_dir = Path(stage_str)
        for rel_path, (raw_b, gz_b, br_b) in sorted(staged_blobs.items()):
            target = out_root / rel_path
            if _write_immutable_file(stage_dir, target, raw_b):
                written_files += 1
            else:
                reused_files += 1
            if write_compressed_sidecars:
                _write_immutable_file(stage_dir, Path(str(target) + ".gz"), gz_b)
                if br_b is not None:
                    _write_immutable_file(stage_dir, Path(str(target) + ".br"), br_b)

        manifest_target = out_root / manifest_rel_path
        manifest_sig_target = out_root / manifest_sig_rel_path
        _write_immutable_file(stage_dir, manifest_target, manifest_bytes)
        _write_immutable_file(stage_dir, manifest_sig_target, manifest_sig_bytes)

        # Verify every artifact listed in manifest back from disk!
        for p_entry in manifest_payload["packs"]:
            for art in p_entry["artifacts"]:
                disk_path = out_root / art["path"]
                disk_bytes = disk_path.read_bytes()
                if len(disk_bytes) != art["decodedBytes"] or _sha256_bytes(disk_bytes) != art["decodedSha256"]:
                    raise ContentPublishError(
                        f"Post-write verification failed for '{art['path']}'."
                    )

        # Verify detached manifest signature back from disk!
        publisher_roots = [sk.to_trust_root() for sk in signing_keys]
        verify_detached_signature(
            manifest_target.read_bytes(),
            json.loads(manifest_sig_target.read_text(encoding="utf-8")),
            expected_trust_domain=trust_domain,
            expected_artifact_type="manifest",
            expected_subject=manifest_rel_path,
            trust_roots=publisher_roots,
        )

        # Write/update signed monotonic channel pointer atomically
        effective_channel = channel_name or (
            "private-dev" if publication_mode == "private_development" else "public-staging"
        )
        channel_rel_path = f"channels/{effective_channel}.json"
        channel_sig_rel_path = f"channels/{effective_channel}.sig.json"
        channel_target = out_root / channel_rel_path
        channel_sig_target = out_root / channel_sig_rel_path
        channel_target.parent.mkdir(parents=True, exist_ok=True)

        prev_release_id = None
        prior_seq = 0
        if channel_target.is_file():
            try:
                old_ch = json.loads(channel_target.read_text(encoding="utf-8"))
            except Exception as exc:
                raise ContentPublishError(
                    f"Existing channel pointer '{channel_target}' is unreadable/corrupted: {exc}"
                ) from exc
            old_domain = old_ch.get("trustDomain")
            if old_domain and old_domain != trust_domain:
                raise ContentPublishError(
                    f"Refusing cross-domain channel overwrite on '{effective_channel}': "
                    f"existing trustDomain='{old_domain}' != '{trust_domain}'."
                )
            prior_seq = int(old_ch.get("channelSequence") or 0)
            old_active = old_ch.get("activeReleaseId")
            old_msha = old_ch.get("manifestSha256")
            if old_active == release.release_id:
                if old_msha and old_msha != manifest_sha:
                    raise ContentPublishError(
                        f"Refusing to substitute a different manifest under existing releaseId '{release.release_id}'."
                    )
                prev_release_id = old_ch.get("previousReleaseId")
                effective_channel_seq = channel_sequence if channel_sequence is not None else max(1, prior_seq)
                if effective_channel_seq < prior_seq:
                    raise ContentPublishError(
                        f"Non-monotonic channelSequence {effective_channel_seq} < existing {prior_seq}."
                    )
            else:
                prev_release_id = old_active
                effective_channel_seq = channel_sequence if channel_sequence is not None else prior_seq + 1
                if effective_channel_seq <= prior_seq:
                    raise ContentPublishError(
                        f"New release '{release.release_id}' requires strictly monotonic channelSequence "
                        f"> {prior_seq} (got {effective_channel_seq})."
                    )
        else:
            effective_channel_seq = channel_sequence if channel_sequence is not None else 1
            if effective_channel_seq < 1:
                raise ContentPublishError(f"channelSequence must be >= 1 (got {effective_channel_seq}).")

        channel_payload: dict = {
            "schema": SCHEMA_VERSION,
            "channel": effective_channel,
            "trustDomain": trust_domain,
            "channelSequence": effective_channel_seq,
            "activeReleaseId": release.release_id,
            "previousReleaseId": prev_release_id,
            "manifestPath": manifest_rel_path,
            "manifestSha256": manifest_sha,
            "manifestSignaturePath": manifest_sig_rel_path,
            "publicationMode": publication_mode,
        }
        if published_at is not None:
            channel_payload["publishedAt"] = published_at
        if rollback_authorization is not None:
            channel_payload["rollbackAuthorization"] = rollback_authorization
        _validate_v2_schema("channel", channel_payload)

        channel_bytes = canonical_json_bytes(channel_payload)
        channel_sig_envelope = sign_canonical_artifact(
            channel_bytes,
            trust_domain=trust_domain,
            artifact_type="channel",
            subject=channel_rel_path,
            signing_keys=signing_keys,
        )
        channel_sig_bytes = canonical_json_bytes(channel_sig_envelope)

        ch_sig_tmp = stage_dir / f"{effective_channel}.sig.json.tmp"
        ch_sig_tmp.write_bytes(channel_sig_bytes)
        ch_sig_tmp.replace(channel_sig_target)

        ch_tmp = stage_dir / f"{effective_channel}.json.tmp"
        ch_tmp.write_bytes(channel_bytes)
        ch_tmp.replace(channel_target)

        # Verify detached channel signature back from disk!
        verify_detached_signature(
            channel_target.read_bytes(),
            json.loads(channel_sig_target.read_text(encoding="utf-8")),
            expected_trust_domain=trust_domain,
            expected_artifact_type="channel",
            expected_subject=channel_rel_path,
            trust_roots=publisher_roots,
            channel_sequence=effective_channel_seq,
        )

    elapsed_ms = round((time.perf_counter() - started) * 1000.0, 2)
    totals = {
        "packCount": len(manifest_payload["packs"]),
        "artifactCount": sum(len(p["artifacts"]) for p in manifest_payload["packs"]),
        "totalDecodedBytes": sum(p["totalDecodedBytes"] for p in manifest_payload["packs"]),
        "totalJsonDecodedBytes": sum(
            p["totalDecodedBytes"] for p in manifest_payload["packs"] if p["kind"] == "indexeddb-json"
        ),
        "totalFontDecodedBytes": sum(
            p["totalDecodedBytes"] for p in manifest_payload["packs"] if p["kind"] == "cache-assets"
        ),
        "totalGzipBytes": sum(m["gzipBytes"] for m in pack_measurements),
        "totalBrotliBytes": (
            sum(m["brotliBytes"] for m in pack_measurements if m["brotliBytes"] is not None)
            if _brotli is not None
            else None
        ),
        "manifestBytes": len(manifest_bytes),
    }

    report = {
        "status": "PASS",
        "releaseId": release.release_id,
        "releaseSequence": release_sequence,
        "trustDomain": trust_domain,
        "publicationMode": publication_mode,
        "distributionEligible": release_dist_eligible,
        "deploymentEligible": release_dist_eligible,
        "containsPrivatePreviewData": mut_contains_private,
        "mutashabihatStatus": dataset_status,
        "manifestPath": manifest_rel_path,
        "manifestSha256": manifest_sha,
        "manifestSignaturePath": manifest_sig_rel_path,
        "channelPath": channel_rel_path,
        "channelSignaturePath": channel_sig_rel_path,
        "channelSequence": effective_channel_seq,
        "sigContractVersion": SIG_CONTRACT_VERSION,
        "signatureAlgorithm": SUPPORTED_ALGORITHM,
        "signingKeyIds": sorted_key_ids,
        "outputDir": str(out_root),
        "writtenArtifactCount": written_files,
        "reusedArtifactCount": reused_files,
        "totals": totals,
        "packs": pack_measurements,
        "elapsedMs": elapsed_ms,
    }
    # Operational metadata written separately from deterministic canonical manifest!
    report_path = out_root / "releases" / release.release_id / "publish_report.json"
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return report


_SAFE_REPO_SEGMENT_RE = re.compile(r"^[a-zA-Z0-9._-]{1,64}$")


def _assert_safe_repo_segment(value: str, label: str) -> str:
    if not isinstance(value, str) or not _SAFE_REPO_SEGMENT_RE.match(value) or value in {".", ".."} or ".." in value:
        raise ContentPublishError(f"Invalid {label}: {value!r}")
    return value


def publish_authorized_channel_rollback(
    output_dir: Path,
    *,
    channel_name: str,
    target_release_id: str,
    signing_keys: Sequence[SigningKeySpec],
    reason: str,
    incident_id: str,
    trust_domain: str = "production",
    trust_roots: Sequence[TrustRootKey] | None = None,
    channel_sequence: int | None = None,
    published_at: str | None = None,
) -> dict:
    """Issue a signed, strictly higher-sequence emergency rollback channel pointer.

    Does not re-sign or mutate immutable release packs; cryptographically authenticates the
    rollback target's existing manifest + detached Ed25519 signature against the applicable
    trusted keys, manifest identity, trust domain/environment, and revocation/retirement policy
    before authorizing the rollback, increments `channelSequence` strictly above the current
    channel high-water sequence, attaches signed `rollbackAuthorization`, verifies the newly
    signed channel pointer against the same trust policy, and atomically promotes the channel.
    """
    out_root = _assert_safe_output_dir(output_dir)
    _assert_safe_repo_segment(channel_name, "channel_name")
    _assert_safe_repo_segment(target_release_id, "target_release_id")
    if trust_domain not in VALID_TRUST_DOMAINS:
        raise ContentPublishError(f"Unsupported trust_domain: {trust_domain!r}")
    if not signing_keys:
        raise ContentPublishError("Signing keys are mandatory for authorized emergency rollback.")
    for sk in signing_keys:
        if sk.trust_domain != trust_domain:
            raise ContentPublishError(
                f"Signing key '{sk.key_id}' trustDomain='{sk.trust_domain}' != '{trust_domain}'."
            )

    if trust_roots is not None:
        effective_trust_roots: list[TrustRootKey] = list(trust_roots)
        if not effective_trust_roots:
            raise SignatureVerificationError(
                "UNKNOWN_KEY",
                "Cannot authenticate rollback target with an empty trust_roots list.",
            )
        for root in effective_trust_roots:
            if not isinstance(root, TrustRootKey):
                raise ContentPublishError(f"Invalid trust root entry: {root!r}")
    else:
        effective_trust_roots = [sk.to_trust_root() for sk in signing_keys]

    channel_rel_path = f"channels/{channel_name}.json"
    channel_sig_rel_path = f"channels/{channel_name}.sig.json"
    channel_target = out_root / channel_rel_path
    channel_sig_target = out_root / channel_sig_rel_path
    if not channel_target.is_file():
        raise ContentPublishError(f"Channel pointer not found: {channel_target}")
    if not channel_sig_target.is_file():
        raise SignatureVerificationError(
            "MISSING_SIGNATURE",
            f"Existing channel pointer '{channel_rel_path}' detached signature missing: {channel_sig_rel_path}",
        )
    if not channel_target.resolve().is_relative_to(out_root) or not channel_sig_target.resolve().is_relative_to(out_root):
        raise ContentPublishError(
            f"Existing channel paths for '{channel_name}' resolve outside repository root."
        )

    old_ch_bytes = channel_target.read_bytes()
    try:
        old_ch_sig_envelope = json.loads(channel_sig_target.read_text(encoding="utf-8"))
    except Exception as exc:
        raise SignatureVerificationError(
            "MALFORMED_ENVELOPE",
            f"Existing channel signature '{channel_sig_rel_path}' is not valid UTF-8 JSON: {exc}",
        ) from exc

    raw_prior_seq: int | None = None
    try:
        parsed_old_ch = json.loads(old_ch_bytes.decode("utf-8"))
    except Exception:
        parsed_old_ch = None
    if isinstance(parsed_old_ch, dict):
        seq_val = parsed_old_ch.get("channelSequence")
        if isinstance(seq_val, int) and not isinstance(seq_val, bool) and seq_val >= 1:
            raw_prior_seq = seq_val

    # Cryptographically authenticate the existing signed channel pointer BEFORE trusting
    # prior channelSequence, activeReleaseId, or publicationMode to authorize a new channel state.
    prior_ch_sig_verification = verify_detached_signature(
        old_ch_bytes,
        old_ch_sig_envelope,
        expected_trust_domain=trust_domain,
        expected_artifact_type="channel",
        expected_subject=channel_rel_path,
        trust_roots=effective_trust_roots,
        channel_sequence=raw_prior_seq,
    )

    try:
        old_ch = json.loads(old_ch_bytes.decode("utf-8"))
    except Exception as exc:
        raise ContentPublishError(f"Existing channel pointer '{channel_rel_path}' is malformed JSON: {exc}") from exc
    _validate_v2_schema("channel", old_ch)
    if old_ch.get("channel") != channel_name:
        raise ContentPublishError(
            f"Existing channel pointer declares channel='{old_ch.get('channel')}' != '{channel_name}'."
        )
    if old_ch.get("trustDomain") != trust_domain:
        raise ContentPublishError(
            f"Channel '{channel_name}' trustDomain='{old_ch.get('trustDomain')}' != '{trust_domain}'."
        )
    if publication_mode_to_trust_domain(old_ch["publicationMode"]) != trust_domain:
        raise ContentPublishError(
            f"Channel '{channel_name}' publicationMode='{old_ch['publicationMode']}' "
            f"does not match trustDomain='{trust_domain}'."
        )
    prior_seq = int(old_ch["channelSequence"])
    from_release_id = str(old_ch["activeReleaseId"])
    if from_release_id == target_release_id:
        raise ContentPublishError(
            f"Target rollback release '{target_release_id}' is already active on channel '{channel_name}'."
        )
    next_seq = channel_sequence if channel_sequence is not None else prior_seq + 1
    if next_seq <= prior_seq:
        raise ContentPublishError(
            f"Authorized rollback channelSequence ({next_seq}) must strictly exceed prior sequence ({prior_seq})."
        )

    target_manifest_rel = f"releases/{target_release_id}/manifest.json"
    target_manifest_sig_rel = f"releases/{target_release_id}/manifest.sig.json"
    target_manifest_path = out_root / target_manifest_rel
    target_manifest_sig_path = out_root / target_manifest_sig_rel
    if not target_manifest_path.is_file():
        raise ContentPublishError(
            f"Rollback target release '{target_release_id}' manifest missing: {target_manifest_rel}"
        )
    if not target_manifest_sig_path.is_file():
        raise SignatureVerificationError(
            "MISSING_SIGNATURE",
            f"Rollback target release '{target_release_id}' detached signature missing: {target_manifest_sig_rel}",
        )
    if not target_manifest_path.resolve().is_relative_to(out_root) or not target_manifest_sig_path.resolve().is_relative_to(out_root):
        raise ContentPublishError(
            f"Rollback target paths for '{target_release_id}' resolve outside repository root."
        )

    target_manifest_bytes = target_manifest_path.read_bytes()
    try:
        target_manifest_sig_envelope = json.loads(target_manifest_sig_path.read_text(encoding="utf-8"))
    except Exception as exc:
        raise SignatureVerificationError(
            "MALFORMED_ENVELOPE",
            f"Rollback target signature '{target_manifest_sig_rel}' is not valid UTF-8 JSON: {exc}",
        ) from exc

    # Cryptographically authenticate target manifest against trusted keys, subject/identity,
    # environment trustDomain, canonical JSON bytes, and revocation/retirement policy BEFORE
    # authorizing rollback or mutating channel state.
    target_sig_verification = verify_detached_signature(
        target_manifest_bytes,
        target_manifest_sig_envelope,
        expected_trust_domain=trust_domain,
        expected_artifact_type="manifest",
        expected_subject=target_manifest_rel,
        trust_roots=effective_trust_roots,
        channel_sequence=next_seq,
    )

    try:
        target_manifest = json.loads(target_manifest_bytes.decode("utf-8"))
    except Exception as exc:
        raise ContentPublishError(
            f"Rollback target manifest '{target_manifest_rel}' is not valid UTF-8 JSON: {exc}"
        ) from exc
    _validate_v2_schema("manifest", target_manifest)
    if target_manifest["releaseId"] != target_release_id:
        raise ContentPublishError(
            f"Rollback target manifest releaseId='{target_manifest['releaseId']}' != '{target_release_id}'."
        )
    if target_manifest["trustDomain"] != trust_domain:
        raise ContentPublishError(
            f"Rollback target manifest trustDomain='{target_manifest['trustDomain']}' != '{trust_domain}'."
        )
    if publication_mode_to_trust_domain(target_manifest["publicationMode"]) != trust_domain:
        raise ContentPublishError(
            f"Rollback target manifest publicationMode='{target_manifest['publicationMode']}' "
            f"does not match trustDomain='{trust_domain}'."
        )
    if old_ch.get("publicationMode") != target_manifest["publicationMode"]:
        raise ContentPublishError(
            f"Rollback target publicationMode='{target_manifest['publicationMode']}' "
            f"!= channel publicationMode='{old_ch.get('publicationMode')}'."
        )
    trust_model = target_manifest.get("trustModel") or {}
    if trust_model.get("authenticityStatus") != "ed25519_detached_signed_v1":
        raise ContentPublishError(
            f"Rollback target manifest authenticityStatus='{trust_model.get('authenticityStatus')}' "
            "is not 'ed25519_detached_signed_v1'."
        )
    if trust_model.get("sigContractVersion") != SIG_CONTRACT_VERSION:
        raise SignatureVerificationError(
            "UNSUPPORTED_CONTRACT",
            f"Rollback target manifest sigContractVersion='{trust_model.get('sigContractVersion')}' "
            f"!= '{SIG_CONTRACT_VERSION}'.",
        )
    if trust_model.get("signatureAlgorithm") != SUPPORTED_ALGORITHM:
        raise SignatureVerificationError(
            "UNSUPPORTED_ALGORITHM",
            f"Rollback target manifest signatureAlgorithm='{trust_model.get('signatureAlgorithm')}' "
            f"!= '{SUPPORTED_ALGORITHM}'.",
        )
    declared_key_ids = trust_model.get("signingKeyIds")
    if not isinstance(declared_key_ids, list) or not declared_key_ids:
        raise ContentPublishError(
            f"Rollback target manifest '{target_release_id}' is missing declared trustModel.signingKeyIds."
        )
    for verified_kid in target_sig_verification["verifiedKeyIds"]:
        if verified_kid not in declared_key_ids:
            raise SignatureVerificationError(
                "KEY_MISMATCH",
                f"Verified signature keyId '{verified_kid}' is not declared in manifest trustModel.signingKeyIds.",
            )

    target_manifest_sha = _sha256_bytes(target_manifest_bytes)
    new_channel_payload: dict = {
        "schema": SCHEMA_VERSION,
        "channel": channel_name,
        "trustDomain": trust_domain,
        "channelSequence": next_seq,
        "activeReleaseId": target_release_id,
        "previousReleaseId": from_release_id,
        "manifestPath": target_manifest_rel,
        "manifestSha256": target_manifest_sha,
        "manifestSignaturePath": target_manifest_sig_rel,
        "publicationMode": target_manifest["publicationMode"],
        "rollbackAuthorization": {
            "authorized": True,
            "fromReleaseId": from_release_id,
            "toReleaseId": target_release_id,
            "reason": reason,
            "incidentId": incident_id,
        },
    }
    if published_at is not None:
        new_channel_payload["publishedAt"] = published_at
    _validate_v2_schema("channel", new_channel_payload)

    new_channel_bytes = canonical_json_bytes(new_channel_payload)
    new_channel_sig = sign_canonical_artifact(
        new_channel_bytes,
        trust_domain=trust_domain,
        artifact_type="channel",
        subject=channel_rel_path,
        signing_keys=signing_keys,
    )
    new_channel_sig_bytes = canonical_json_bytes(new_channel_sig)

    # Verify newly signed channel against the exact trust_roots policy BEFORE replacing files on disk.
    verify_detached_signature(
        new_channel_bytes,
        new_channel_sig,
        expected_trust_domain=trust_domain,
        expected_artifact_type="channel",
        expected_subject=channel_rel_path,
        trust_roots=effective_trust_roots,
        channel_sequence=next_seq,
    )

    with TemporaryDirectory(dir=out_root) as stage_str:
        stage_dir = Path(stage_str)
        sig_tmp = stage_dir / f"{channel_name}.sig.json.tmp"
        sig_tmp.write_bytes(new_channel_sig_bytes)
        sig_tmp.replace(channel_sig_target)

        ch_tmp = stage_dir / f"{channel_name}.json.tmp"
        ch_tmp.write_bytes(new_channel_bytes)
        ch_tmp.replace(channel_target)

    verify_detached_signature(
        channel_target.read_bytes(),
        json.loads(channel_sig_target.read_text(encoding="utf-8")),
        expected_trust_domain=trust_domain,
        expected_artifact_type="channel",
        expected_subject=channel_rel_path,
        trust_roots=effective_trust_roots,
        channel_sequence=next_seq,
    )
    return {
        "status": "PASS",
        "action": "authorized_emergency_rollback",
        "channel": channel_name,
        "trustDomain": trust_domain,
        "channelSequence": next_seq,
        "fromReleaseId": from_release_id,
        "toReleaseId": target_release_id,
        "incidentId": incident_id,
        "channelPath": channel_rel_path,
        "channelSignaturePath": channel_sig_rel_path,
        "signingKeyIds": sorted({sk.key_id for sk in signing_keys}),
        "priorChannelVerifiedKeyIds": list(prior_ch_sig_verification["verifiedKeyIds"]),
        "targetVerifiedKeyIds": list(target_sig_verification["verifiedKeyIds"]),
    }
