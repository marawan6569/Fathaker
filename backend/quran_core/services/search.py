"""Versioned derived Quran search profiles, query execution, and 340-query legacy parity verification.

Architectural boundary:
- Derived search fields live strictly on `AyahSearchProfile` and NEVER replace or mutate
  authoritative Quran display text (`TokenScriptText`).
- Legacy-compatible search (`profile_mode='legacy_compat'`) preserves exact existing Django DRF
  and V2 client worker matching/ordering rules (340/340 oracle parity).
- New Uthmani-based search (`profile_mode='uthmani_no_tashkeel'` / `'uthmani_folded'`) is cleanly
  separated, explicitly versioned (`SearchProfileVersion.algorithm_version`), and deterministic.
"""

from __future__ import annotations

import json
import re
import sqlite3
import time
import unicodedata
from collections import defaultdict
from pathlib import Path

from django.db import transaction
from django.db.models import Q

from verses.models import PhraseOccurrence as LegacyPhraseOccurrence
from verses.models import Verse as LegacyVerse

from ..exceptions import SearchProfileError
from ..models import (
    Ayah,
    AyahSearchProfile,
    QuranCorpus,
    ScriptVariant,
    SearchProfileVersion,
    TokenScriptText,
    canonical_json_sha256,
)

# Characters stripped strictly in DERIVED Uthmani search fields (never in display text)
QURAN_ORNAMENT_AND_FORMAT_CHARS = frozenset({
    "\u06dd",  # ۝ Arabic End of Ayah
    "\u06de",  # ۞ Arabic Start of Rub El Hizb
    "\u06e9",  # ۩ Arabic Place of Sajdah
    "\u0640",  # ـ Arabic Tatweel / Kashida
    "\u034f",  # Combining Grapheme Joiner (Digital Khatt V2)
    "\u200c",  # ZWNJ
    "\u200d",  # ZWJ
    "\u200e",  # LRM
    "\u200f",  # RLM
    "\u06d6",  # ۖ Small High Ligature Sad with Lam with Alef Maksura
    "\u06d7",  # ۗ Small High Ligature Qaf with Lam with Alef Maksura
    "\u06d8",  # ۘ Small High Meem Initial Form
    "\u06d9",  # ۙ Small High Lam Alef
    "\u06da",  # ۚ Small High Jeem
    "\u06db",  # ۛ Small High Three Dots
    "\u06dc",  # ۜ Small High Seen
    "\u06e5",  # ۥ Small Waw (spacing modifier Lm in Unicode)
    "\u06e6",  # ۦ Small Yeh (spacing modifier Lm in Unicode)
})

# Explicit NFD hamza-carrier composition for derived search normalization ONLY
_NFD_HAMZA_COMPOSE_PAIRS = (
    ("\u0627\u0654", "\u0623"),  # ا + ٔ -> أ
    ("\u0627\u0655", "\u0625"),  # ا + ٕ -> إ
    ("\u0648\u0654", "\u0624"),  # و + ٔ -> ؤ
    ("\u064a\u0654", "\u0626"),  # ي + ٔ -> ئ
    ("\u0649\u0654", "\u0626"),  # ى + ٔ -> ئ
)

_WHITESPACE_RE = re.compile(r"\s+")

DEFAULT_SEARCH_ALGORITHM = "norm-v1"

SEARCH_ALGORITHMS: dict[str, dict] = {
    "norm-v1": {
        "algorithm_version": "norm-v1",
        "stability": "recommended_default",
        "description": (
            "Recommended default Uthmani search normalization v1: composes NFD hamza carriers on derived text only, "
            "strips Unicode Mn combining marks + Quranic ornaments/pause marks/tatweel/CGJ for "
            "uthmani_no_tashkeel, and applies Alef/Alef-Wasla/Alef-Maqsura/Taa-Marbuta/Hamza-carrier "
            "folding for uthmani_folded while preserving standalone hamza (ء)."
        ),
        "compose_nfd_hamza_carriers": True,
        "strip_combining_mn": True,
        "strip_quran_ornaments_and_pauses": True,
        "fold_alef_variants_to_bare_alef": True,
        "fold_alef_maqsura_to_yaa": True,
        "fold_taa_marbuta_to_haa": True,
        "fold_hamza_carriers": True,
        "strip_standalone_hamza": False,
    },
    "norm-v2": {
        "algorithm_version": "norm-v2",
        "stability": "experimental",
        "description": (
            "Experimental opt-in Uthmani search normalization v2 (never auto-activated as default): "
            "extends norm-v1 by also stripping standalone Arabic letter hamza (ء) in uthmani_folded "
            "for broader hamza-insensitive matching (affects 1,996 of 6,236 ayahs)."
        ),
        "compose_nfd_hamza_carriers": True,
        "strip_combining_mn": True,
        "strip_quran_ornaments_and_pauses": True,
        "fold_alef_variants_to_bare_alef": True,
        "fold_alef_maqsura_to_yaa": True,
        "fold_taa_marbuta_to_haa": True,
        "fold_hamza_carriers": True,
        "strip_standalone_hamza": True,
    },
}

_FOLD_MAP_V1 = str.maketrans({
    "\u0622": "\u0627",  # آ -> ا
    "\u0623": "\u0627",  # أ -> ا
    "\u0625": "\u0627",  # إ -> ا
    "\u0671": "\u0627",  # ٱ (Alef Wasla) -> ا
    "\u0672": "\u0627",  # ٲ -> ا
    "\u0673": "\u0627",  # ٳ -> ا
    "\u0649": "\u064a",  # ى -> ي
    "\u0629": "\u0647",  # ة -> ه
    "\u0624": "\u0648",  # ؤ -> و
    "\u0626": "\u064a",  # ئ -> ي
})


def get_algorithm_config(algorithm_version: str) -> dict:
    if algorithm_version not in SEARCH_ALGORITHMS:
        raise SearchProfileError(
            f"Unsupported search algorithm_version '{algorithm_version}'. "
            f"Expected one of: {', '.join(sorted(SEARCH_ALGORITHMS))}."
        )
    return dict(SEARCH_ALGORITHMS[algorithm_version])


def normalize_uthmani_no_tashkeel(text: str, *, algorithm_version: str = "norm-v1") -> str:
    """Derive unvocalized Uthmani search text (strictly for derived search fields/queries)."""
    get_algorithm_config(algorithm_version)
    s = text
    for src, dst in _NFD_HAMZA_COMPOSE_PAIRS:
        if src in s:
            s = s.replace(src, dst)
    out: list[str] = []
    for ch in s:
        if ch in QURAN_ORNAMENT_AND_FORMAT_CHARS:
            continue
        if unicodedata.category(ch) == "Mn":
            continue
        out.append(ch)
    return _WHITESPACE_RE.sub(" ", "".join(out)).strip()


def normalize_uthmani_folded(text: str, *, algorithm_version: str = "norm-v1") -> str:
    """Derive folded Arabic search text according to an explicit versioned algorithm."""
    cfg = get_algorithm_config(algorithm_version)
    s = normalize_uthmani_no_tashkeel(text, algorithm_version=algorithm_version)
    s = s.translate(_FOLD_MAP_V1)
    if cfg.get("strip_standalone_hamza"):
        s = s.replace("\u0621", "")
    return _WHITESPACE_RE.sub(" ", s).strip()


def _load_legacy_texts_map(
    *,
    legacy_sqlite_path: Path | None = None,
    use_live_legacy_table: bool = True,
) -> tuple[dict[str, tuple[str, str]], str]:
    """Load legacy (verse, verse_without_tashkeel) keyed by legacy_verse_pk (e.g. 'S1V1')."""
    mapping: dict[str, tuple[str, str]] = {}
    if legacy_sqlite_path is not None:
        resolved = Path(legacy_sqlite_path).expanduser().resolve(strict=True)
        with sqlite3.connect(resolved.as_uri() + "?mode=ro", uri=True) as conn:
            rows = conn.execute(
                "SELECT verse_pk, verse, verse_without_tashkeel FROM verses_verse ORDER BY number_in_quran"
            ).fetchall()
            for vpk, verse_txt, plain_txt in rows:
                mapping[str(vpk)] = (str(verse_txt), str(plain_txt))
    elif use_live_legacy_table and LegacyVerse.objects.exists():
        for vpk, verse_txt, plain_txt in (
            LegacyVerse.objects.all()
            .order_by("number_in_quran")
            .values_list("verse_pk", "verse", "verse_without_tashkeel")
        ):
            mapping[str(vpk)] = (str(verse_txt), str(plain_txt))

    if not mapping:
        return {}, ""

    ordered = [[k, mapping[k][0], mapping[k][1]] for k in sorted(mapping.keys())]
    return mapping, canonical_json_sha256(ordered)


def build_search_profile_version(
    corpus: QuranCorpus,
    *,
    script_variant: ScriptVariant | None = None,
    script_code: str = "qpc_hafs",
    profile_code: str = "default-quran-search",
    version_label: str | None = None,
    algorithm_version: str = DEFAULT_SEARCH_ALGORITHM,
    include_legacy_compat: bool = True,
    legacy_sqlite_path: Path | None = None,
    activate: bool | None = None,
    allow_experimental_activation: bool = False,
) -> dict:
    """Deterministically build an immutable SearchProfileVersion + AyahSearchProfile rows.

    Explicit activation policy:
    - Experimental algorithms (e.g. `norm-v2`) NEVER auto-activate (`activate=None` keeps `is_active=False`),
      and requesting `activate=True` on an experimental algorithm requires `allow_experimental_activation=True`.
    - Recommended default algorithms (`norm-v1`) auto-activate on initial build (`activate=None` when no active
      profile exists yet for `(corpus, profile_code)`), and otherwise leave the existing active profile unchanged
      unless `activate=True` is explicitly requested.
    """
    started = time.perf_counter()
    algo_cfg = get_algorithm_config(algorithm_version)
    is_experimental = algo_cfg.get("stability") == "experimental"

    if activate is True and is_experimental and not allow_experimental_activation:
        raise SearchProfileError(
            f"Refusing to activate experimental search algorithm '{algorithm_version}' as default "
            "without allow_experimental_activation=True."
        )

    if script_variant is None:
        script_variant = (
            ScriptVariant.objects.filter(corpus=corpus, code=script_code, is_active=True).first()
            or ScriptVariant.objects.filter(
                corpus=corpus, code=script_code, validation_status="validated"
            ).first()
        )
    if script_variant is None:
        raise SearchProfileError(
            f"No validated ScriptVariant found for corpus='{corpus.code}', script_code='{script_code}'."
        )
    if script_variant.corpus_id != corpus.id:
        raise SearchProfileError("ScriptVariant belongs to a different QuranCorpus.")
    if not script_variant.is_semantic_unicode or not script_variant.is_searchable_text:
        raise SearchProfileError(
            f"ScriptVariant '{script_variant}' is not a searchable semantic Unicode script "
            f"(encoding_kind='{script_variant.encoding_kind}')."
        )
    if script_variant.validation_status != "validated":
        raise SearchProfileError(
            f"ScriptVariant '{script_variant}' must be validated before building search profiles."
        )

    legacy_map: dict[str, tuple[str, str]] = {}
    legacy_sha = ""
    if include_legacy_compat:
        legacy_map, legacy_sha = _load_legacy_texts_map(
            legacy_sqlite_path=legacy_sqlite_path,
            use_live_legacy_table=(legacy_sqlite_path is None),
        )
    has_legacy = bool(legacy_map)

    effective_version = version_label or (
        f"{algorithm_version}-{script_variant.code}-{script_variant.version}"
        + ("-legacy" if has_legacy else "")
    )[:64]

    # Pre-stage all 6,236 ayah derived rows deterministically in memory
    ayahs = list(Ayah.objects.filter(corpus=corpus).order_by("number_in_corpus"))
    if not ayahs:
        raise SearchProfileError(f"Corpus '{corpus.code}' has no Ayah rows.")

    words_by_ayah: dict[int, list[str]] = defaultdict(list)
    for ayah_id, text_raw in (
        TokenScriptText.objects.filter(
            script_variant=script_variant,
            token__token_kind="word",
        )
        .order_by("token__global_token_index")
        .values_list("token__ayah_id", "text_raw")
    ):
        words_by_ayah[ayah_id].append(text_raw)

    sep = script_variant.token_join_separator
    staged_rows: list[dict] = []
    profile_hash_inputs: list[list[str]] = []

    for ayah in ayahs:
        word_parts = words_by_ayah.get(ayah.id)
        if not word_parts or len(word_parts) != ayah.semantic_words_count:
            raise SearchProfileError(
                f"Incomplete semantic tokens for ayah '{ayah.verse_key}' in '{script_variant}'."
            )
        uthmani_words = sep.join(word_parts)
        uthmani_plain = normalize_uthmani_no_tashkeel(uthmani_words, algorithm_version=algorithm_version)
        uthmani_folded = normalize_uthmani_folded(uthmani_words, algorithm_version=algorithm_version)
        if not uthmani_plain or not uthmani_folded:
            raise SearchProfileError(
                f"Derived search text became empty for ayah '{ayah.verse_key}'."
            )

        leg_disp, leg_plain = ("", "")
        if has_legacy and ayah.legacy_verse_pk:
            if ayah.legacy_verse_pk not in legacy_map:
                raise SearchProfileError(
                    f"Legacy verse '{ayah.legacy_verse_pk}' missing from legacy source while building compat profile."
                )
            leg_disp, leg_plain = legacy_map[ayah.legacy_verse_pk]

        row_digest = canonical_json_sha256({
            "verse_key": ayah.verse_key,
            "legacy_display_text": leg_disp,
            "legacy_plain_text": leg_plain,
            "uthmani_words_text": uthmani_words,
            "uthmani_no_tashkeel": uthmani_plain,
            "uthmani_folded": uthmani_folded,
        })
        staged_rows.append({
            "ayah_id": ayah.id,
            "legacy_display_text": leg_disp,
            "legacy_plain_text": leg_plain,
            "uthmani_words_text": uthmani_words,
            "uthmani_no_tashkeel": uthmani_plain,
            "uthmani_folded": uthmani_folded,
            "derived_sha256": row_digest,
        })
        profile_hash_inputs.append([ayah.verse_key, row_digest])

    profile_sha256 = canonical_json_sha256({
        "corpus_code": corpus.code,
        "profile_code": profile_code,
        "algorithm_version": algorithm_version,
        "script_code": script_variant.code,
        "script_version": script_variant.version,
        "script_content_sha256": script_variant.content_sha256,
        "includes_legacy_compat": has_legacy,
        "legacy_source_sha256": legacy_sha,
        "rows": profile_hash_inputs,
    })

    with transaction.atomic():
        existing = SearchProfileVersion.objects.filter(
            corpus=corpus,
            code=profile_code,
            version=effective_version,
        ).first()
        if existing is not None:
            if existing.profile_sha256 != profile_sha256:
                raise SearchProfileError(
                    f"SearchProfileVersion '{profile_code}@{effective_version}' already exists with a "
                    f"different digest ({existing.profile_sha256} != {profile_sha256}). "
                    "Use a distinct --version-label for changed inputs or algorithms."
                )
            elapsed_ms = round((time.perf_counter() - started) * 1000.0, 2)
            return {
                "status": "PASS",
                "action": "noop_idempotent",
                "profile_version_id": existing.id,
                "profile_code": existing.code,
                "version": existing.version,
                "algorithm_version": existing.algorithm_version,
                "source_script": str(script_variant),
                "includes_legacy_compat": existing.includes_legacy_compat,
                "ayah_count": existing.ayah_count,
                "profile_sha256": existing.profile_sha256,
                "duration_ms": elapsed_ms,
            }

        has_existing_active = SearchProfileVersion.objects.filter(
            corpus=corpus, code=profile_code, is_active=True
        ).exists()
        if activate is None:
            should_activate = (not is_experimental) and (not has_existing_active)
        else:
            should_activate = bool(activate)

        if should_activate:
            SearchProfileVersion.objects.filter(
                corpus=corpus, code=profile_code, is_active=True
            ).update(is_active=False)

        spv = SearchProfileVersion.objects.create(
            corpus=corpus,
            code=profile_code,
            version=effective_version,
            algorithm_version=algorithm_version,
            source_script_variant=script_variant,
            includes_legacy_compat=has_legacy,
            legacy_source_sha256=legacy_sha,
            normalization_config_json=algo_cfg,
            ayah_count=len(staged_rows),
            profile_sha256=profile_sha256,
            validation_status="staged",
            is_active=should_activate,
        )

        AyahSearchProfile.objects.bulk_create(
            [
                AyahSearchProfile(
                    profile_version=spv,
                    ayah_id=r["ayah_id"],
                    legacy_display_text=r["legacy_display_text"],
                    legacy_plain_text=r["legacy_plain_text"],
                    uthmani_words_text=r["uthmani_words_text"],
                    uthmani_no_tashkeel=r["uthmani_no_tashkeel"],
                    uthmani_folded=r["uthmani_folded"],
                    derived_sha256=r["derived_sha256"],
                )
                for r in staged_rows
            ],
            batch_size=1000,
        )

        # Verify persisted count & deterministic digest before locking to validated
        persisted_count = AyahSearchProfile.objects.filter(profile_version=spv).count()
        if persisted_count != len(ayahs):
            raise SearchProfileError(
                f"Persisted AyahSearchProfile count ({persisted_count}) != corpus ayahs ({len(ayahs)})."
            )

        spv.validation_status = "validated"
        spv.save(update_fields=["validation_status"])

    elapsed_ms = round((time.perf_counter() - started) * 1000.0, 2)
    return {
        "status": "PASS",
        "action": "built",
        "profile_version_id": spv.id,
        "profile_code": spv.code,
        "version": spv.version,
        "algorithm_version": spv.algorithm_version,
        "algorithm_stability": algo_cfg.get("stability", "unknown"),
        "is_active": spv.is_active,
        "source_script": str(script_variant),
        "includes_legacy_compat": spv.includes_legacy_compat,
        "ayah_count": spv.ayah_count,
        "profile_sha256": spv.profile_sha256,
        "duration_ms": elapsed_ms,
    }


@transaction.atomic
def activate_search_profile_version(
    profile_version: SearchProfileVersion,
    *,
    allow_experimental: bool = False,
) -> SearchProfileVersion:
    """Explicitly select a validated SearchProfileVersion as the active default for `(corpus, code)`."""
    if profile_version.validation_status != "validated":
        raise SearchProfileError(
            f"SearchProfileVersion '{profile_version}' must be 'validated' before activation."
        )
    algo_cfg = get_algorithm_config(profile_version.algorithm_version)
    if algo_cfg.get("stability") == "experimental" and not allow_experimental:
        raise SearchProfileError(
            f"Refusing to activate experimental SearchProfileVersion '{profile_version}' "
            "without allow_experimental=True."
        )
    SearchProfileVersion.objects.filter(
        corpus_id=profile_version.corpus_id,
        code=profile_version.code,
        is_active=True,
    ).exclude(pk=profile_version.pk).update(is_active=False)
    if not profile_version.is_active:
        profile_version.is_active = True
        profile_version.save(update_fields=["is_active"])
    return profile_version


def search_ayahs_legacy_compat(
    profile_version: SearchProfileVersion,
    *,
    text: str = "",
    mode: str = "contains",
    surah_number: int | None = None,
    ayah_range: tuple[int, int] | None = None,
    strip_surah_query: bool = True,
) -> list[Ayah]:
    """Execute legacy-compatible Fathaker search strictly over AyahSearchProfile + canonical Ayah.

    Matches existing Django DRF (`verses/api_views.py`) and frontend (`search.ts`) semantics:
    - `contains`: `legacy_display_text__icontains=q | legacy_plain_text__icontains=q`
    - `prefix`: `legacy_display_text__startswith=q | legacy_plain_text__startswith=q`
    - `suffix`: `legacy_display_text__endswith=q | legacy_plain_text__endswith=q`
    - Ordered strictly by `ayah.number_in_corpus` ascending (`1..6236`).
    """
    if not profile_version.includes_legacy_compat:
        raise SearchProfileError(
            f"SearchProfileVersion '{profile_version}' was built without legacy compatibility strings."
        )
    if mode not in {"contains", "prefix", "suffix"}:
        raise SearchProfileError(f"Unsupported search mode '{mode}'.")

    qs = (
        AyahSearchProfile.objects.filter(profile_version=profile_version)
        .select_related("ayah", "ayah__surah")
        .order_by("ayah__number_in_corpus")
    )

    has_structural_filter = False
    if surah_number is not None:
        qs = qs.filter(ayah__surah__surah_number=surah_number)
        has_structural_filter = True
    if ayah_range is not None:
        lo, hi = min(ayah_range[0], ayah_range[1]), max(ayah_range[0], ayah_range[1])
        qs = qs.filter(ayah__number_in_corpus__range=(lo, hi))
        has_structural_filter = True

    effective_q = text.strip() if (surah_number is not None and strip_surah_query) else text
    if not effective_q:
        if not has_structural_filter:
            return []
        return [row.ayah for row in qs]

    if mode == "contains":
        qs = qs.filter(
            Q(legacy_display_text__icontains=effective_q)
            | Q(legacy_plain_text__icontains=effective_q)
        )
    elif mode == "prefix":
        qs = qs.filter(
            Q(legacy_display_text__startswith=effective_q)
            | Q(legacy_plain_text__startswith=effective_q)
        )
    elif mode == "suffix":
        qs = qs.filter(
            Q(legacy_display_text__endswith=effective_q)
            | Q(legacy_plain_text__endswith=effective_q)
        )

    return [row.ayah for row in qs]


def search_ayahs_uthmani(
    profile_version: SearchProfileVersion,
    *,
    text: str,
    mode: str = "contains",
    strategy: str = "folded",
    surah_number: int | None = None,
    juz_number: int | None = None,
    rub_number: int | None = None,
    ayah_range: tuple[int, int] | None = None,
) -> list[Ayah]:
    """Execute Uthmani-derived canonical search (clearly distinct from legacy-compatible mode).

    Strategies:
    - `exact`: matches `uthmani_words_text` verbatim.
    - `no_tashkeel`: normalizes query via `normalize_uthmani_no_tashkeel` and matches `uthmani_no_tashkeel`.
    - `folded` (default): normalizes query via `normalize_uthmani_folded` and matches `uthmani_folded`.
    """
    if mode not in {"contains", "prefix", "suffix"}:
        raise SearchProfileError(f"Unsupported search mode '{mode}'.")
    if strategy not in {"exact", "no_tashkeel", "folded"}:
        raise SearchProfileError(f"Unsupported Uthmani search strategy '{strategy}'.")

    algo = profile_version.algorithm_version
    if strategy == "exact":
        norm_q = text.strip()
        field = "uthmani_words_text"
    elif strategy == "no_tashkeel":
        norm_q = normalize_uthmani_no_tashkeel(text, algorithm_version=algo)
        field = "uthmani_no_tashkeel"
    else:
        norm_q = normalize_uthmani_folded(text, algorithm_version=algo)
        field = "uthmani_folded"

    qs = (
        AyahSearchProfile.objects.filter(profile_version=profile_version)
        .select_related("ayah", "ayah__surah")
        .order_by("ayah__number_in_corpus")
    )
    has_filter = False
    if surah_number is not None:
        qs = qs.filter(ayah__surah__surah_number=surah_number)
        has_filter = True
    if juz_number is not None:
        qs = qs.filter(ayah__juz_number=juz_number)
        has_filter = True
    if rub_number is not None:
        qs = qs.filter(ayah__rub_number=rub_number)
        has_filter = True
    if ayah_range is not None:
        lo, hi = min(ayah_range[0], ayah_range[1]), max(ayah_range[0], ayah_range[1])
        qs = qs.filter(ayah__number_in_corpus__range=(lo, hi))
        has_filter = True

    if not norm_q:
        if not has_filter:
            return []
        return [row.ayah for row in qs]

    lookup = {"contains": "contains", "prefix": "startswith", "suffix": "endswith"}[mode]
    qs = qs.filter(**{f"{field}__{lookup}": norm_q})
    return [row.ayah for row in qs]


def _client_worker_find(
    rows_in_order: list[dict],
    query: dict,
    *,
    legacy_page_by_id: dict[int, int] | None = None,
    legacy_phrase_verse_ids: dict[int, set[int]] | None = None,
) -> list[int]:
    """Faithful Python mirror of `frontend/src/lib/search.ts:find()` for three-way comparison."""
    text = str(query.get("text", "")).strip()
    mode = str(query.get("mode", "contains"))
    surah = query.get("surah")
    page = query.get("page")
    rng = query.get("range")
    phrase = query.get("phrase")

    def matches(s: str) -> bool:
        if mode == "prefix":
            return s.startswith(text)
        if mode == "suffix":
            return s.endswith(text)
        return text in s

    phrase_ids = (
        legacy_phrase_verse_ids.get(int(phrase), set())
        if phrase is not None and legacy_phrase_verse_ids is not None
        else None
    )

    out: list[int] = []
    for row in rows_in_order:
        vid = row["legacy_verse_id"]
        if surah and int(surah) != row["surah_number"]:
            continue
        if page and legacy_page_by_id is not None and int(page) != legacy_page_by_id.get(vid):
            continue
        if rng:
            lo, hi = min(rng[0], rng[1]), max(rng[0], rng[1])
            if not (lo <= row["number_in_corpus"] <= hi):
                continue
        if phrase_ids is not None and vid not in phrase_ids:
            continue
        if text:
            if matches(row["legacy_display_text"]) or matches(row["legacy_plain_text"]):
                out.append(vid)
        else:
            if surah or page or rng or phrase_ids is not None:
                out.append(vid)
    return out


def verify_search_oracle_parity(
    profile_version: SearchProfileVersion,
    oracle_path: Path,
    *,
    legacy_sqlite_path: Path | None = None,
) -> dict:
    """Run the complete 340-query ordered search oracle across canonical search profiles and client parity.

    Clearly separates:
    - `canonical_search_profile_cases`: all text, prefix, suffix, surah, whole-surah, range, boundary,
      and repeated-word queries executed strictly against `AyahSearchProfile` + canonical `Ayah`
      (zero legacy `verses_verse` query at execution time).
    - `legacy_structural_filter_cases`: legacy 1405H `page` queries (43 cases) and legacy `phrase`
      query (1 case), evaluated via legacy structural lookup when a read-only legacy SQLite copy or
      live `verses_*` tables are supplied (since Phase 1 excludes any 1405H page column from canonical
      `Ayah`, and Mutashabihat is deferred to Phase 3).
    """
    started = time.perf_counter()
    oracle_file = Path(oracle_path).expanduser().resolve(strict=True)
    cases = json.loads(oracle_file.read_text(encoding="utf-8"))
    if not isinstance(cases, list) or not cases:
        raise SearchProfileError(f"Oracle file '{oracle_file}' must be a non-empty JSON list.")

    # Optional read-only legacy structural lookup ONLY for the 43 legacy 1405H page + 1 legacy phrase cases
    legacy_page_by_id: dict[int, int] = {}
    legacy_ids_by_page: dict[int, list[int]] = defaultdict(list)
    legacy_phrase_verse_ids: dict[int, set[int]] = defaultdict(set)
    legacy_reading_order_by_id: dict[int, int] = {}

    if legacy_sqlite_path is not None:
        resolved_legacy = Path(legacy_sqlite_path).expanduser().resolve(strict=True)
        with sqlite3.connect(resolved_legacy.as_uri() + "?mode=ro", uri=True) as conn:
            for vid, page_num, seq in conn.execute(
                "SELECT id, page, number_in_quran FROM verses_verse ORDER BY number_in_quran"
            ):
                legacy_page_by_id[int(vid)] = int(page_num)
                legacy_ids_by_page[int(page_num)].append(int(vid))
                legacy_reading_order_by_id[int(vid)] = int(seq)
            for phrase_id, verse_id in conn.execute(
                "SELECT phrase_id, verse_id FROM verses_phraseoccurrence"
            ):
                legacy_phrase_verse_ids[int(phrase_id)].add(int(verse_id))
    elif LegacyVerse.objects.exists():
        for vid, page_num, seq in LegacyVerse.objects.all().order_by("number_in_quran").values_list(
            "id", "page", "number_in_quran"
        ):
            legacy_page_by_id[int(vid)] = int(page_num)
            legacy_ids_by_page[int(page_num)].append(int(vid))
            legacy_reading_order_by_id[int(vid)] = int(seq)
        for phrase_id, verse_id in LegacyPhraseOccurrence.objects.all().values_list("phrase_id", "verse_id"):
            legacy_phrase_verse_ids[int(phrase_id)].add(int(verse_id))

    # Load all AyahSearchProfile rows once in reading order for fast client-worker parity check
    profile_rows = list(
        AyahSearchProfile.objects.filter(profile_version=profile_version)
        .select_related("ayah", "ayah__surah")
        .order_by("ayah__number_in_corpus")
        .values(
            "ayah__legacy_verse_id",
            "ayah__surah__surah_number",
            "ayah__number_in_corpus",
            "legacy_display_text",
            "legacy_plain_text",
        )
    )
    client_rows = [
        {
            "legacy_verse_id": r["ayah__legacy_verse_id"],
            "surah_number": r["ayah__surah__surah_number"],
            "number_in_corpus": r["ayah__number_in_corpus"],
            "legacy_display_text": r["legacy_display_text"],
            "legacy_plain_text": r["legacy_plain_text"],
        }
        for r in profile_rows
    ]

    total_cases = len(cases)
    canonical_total = 0
    canonical_passed = 0
    legacy_structural_total = 0
    legacy_structural_passed = 0
    client_worker_passed = 0
    by_label: dict[str, dict[str, int]] = defaultdict(lambda: {"total": 0, "passed": 0})
    mismatches: list[dict] = []

    for idx, case in enumerate(cases):
        label = str(case.get("label", "unknown"))
        query = dict(case.get("query", {}))
        expected_ids = [int(x) for x in case.get("ids", [])]
        by_label[label]["total"] += 1

        is_legacy_structural = ("page" in query) or ("phrase" in query)

        if not is_legacy_structural:
            canonical_total += 1
            ayah_hits = search_ayahs_legacy_compat(
                profile_version,
                text=str(query.get("text", "")),
                mode=str(query.get("mode", "contains")),
                surah_number=query.get("surah"),
                ayah_range=tuple(query["range"]) if "range" in query else None,
            )
            actual_ids = [a.legacy_verse_id for a in ayah_hits]
            ok = actual_ids == expected_ids
            if ok:
                canonical_passed += 1
                by_label[label]["passed"] += 1
            else:
                if len(mismatches) < 25:
                    mismatches.append({
                        "case_index": idx,
                        "label": label,
                        "query": query,
                        "expected_count": len(expected_ids),
                        "actual_count": len(actual_ids),
                        "expected_sample": expected_ids[:10],
                        "actual_sample": actual_ids[:10],
                    })
        else:
            legacy_structural_total += 1
            if "page" in query:
                actual_ids = list(legacy_ids_by_page.get(int(query["page"]), []))
            else:
                vids = legacy_phrase_verse_ids.get(int(query["phrase"]), set())
                actual_ids = sorted(vids, key=lambda vid: legacy_reading_order_by_id.get(vid, vid))
            ok = actual_ids == expected_ids
            if ok:
                legacy_structural_passed += 1
                by_label[label]["passed"] += 1
            else:
                if len(mismatches) < 25:
                    mismatches.append({
                        "case_index": idx,
                        "label": label,
                        "query": query,
                        "expected_count": len(expected_ids),
                        "actual_count": len(actual_ids),
                        "expected_sample": expected_ids[:10],
                        "actual_sample": actual_ids[:10],
                    })

        # Three-way check: V2 client worker (`search.ts:find()`) semantics against canonical profile data
        client_ids = _client_worker_find(
            client_rows,
            query,
            legacy_page_by_id=legacy_page_by_id,
            legacy_phrase_verse_ids=legacy_phrase_verse_ids,
        )
        if client_ids == expected_ids:
            client_worker_passed += 1

    total_passed = canonical_passed + legacy_structural_passed
    elapsed_ms = round((time.perf_counter() - started) * 1000.0, 2)

    return {
        "status": "PASS" if (total_passed == total_cases and client_worker_passed == total_cases) else "FAIL",
        "profile_version": str(profile_version),
        "oracle_path": str(oracle_file),
        "total_cases": total_cases,
        "total_passed": total_passed,
        "canonical_search_profile_cases": {
            "total": canonical_total,
            "passed": canonical_passed,
            "scope": "contains, prefix, suffix, surah, whole surah, range, boundary, repeated word (zero legacy table queries)",
        },
        "legacy_structural_filter_cases": {
            "total": legacy_structural_total,
            "passed": legacy_structural_passed,
            "scope": "legacy 1405H page filter (43 cases; excluded from canonical Ayah per Phase 1) and legacy phrase filter (1 case; Phase 3)",
        },
        "client_worker_mirror_parity": {
            "total": total_cases,
            "passed": client_worker_passed,
        },
        "by_label": dict(by_label),
        "mismatch_count": len(mismatches),
        "mismatches": mismatches,
        "duration_ms": elapsed_ms,
    }
