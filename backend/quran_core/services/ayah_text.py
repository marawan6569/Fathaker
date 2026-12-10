"""Reusable canonical Ayah text assembly services from versioned ScriptVariants.

Rules enforced:
- Preserves exact source code points without NFC/NFKC or mark stripping.
- Explicitly distinguishes semantic-word-only text, display text with ayah-end marker,
  canonical Unicode copy text, and page-font-dependent glyph representations (e.g. QPC V2,
  which uses Arabic Presentation Forms-A U+FC41..U+FCFC bound to per-page fonts).
- Enforces copy/search eligibility strictly via explicitly registered ScriptVariant encoding
  semantics (`encoding_kind == 'unicode'`, `is_canonical_copy_text`), NEVER merely by sniffing
  Unicode PUA code-point ranges.
- Never silently mixes incompatible script representations across tokens or ayahs.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass

from ..exceptions import ScriptIntegrityError
from ..models import Ayah, QuranCorpus, ScriptVariant, TokenScriptText

RUB_MARK = "\u06de"
SAJDA_MARK = "\u06e9"
PAUSE_MARKS = frozenset("\u06d6\u06d7\u06d8\u06d9\u06da\u06db\u06dc")


@dataclass(frozen=True)
class AssembledToken:
    token_id: int
    global_token_index: int
    position_in_ayah: int
    location: str
    token_kind: str
    text_raw: str


@dataclass(frozen=True)
class AssembledAyah:
    ayah_id: int
    verse_key: str
    legacy_verse_pk: str | None
    script_code: str
    script_version: str
    encoding_kind: str
    is_page_font_glyph: bool
    semantic_words_text: str
    display_text_with_end_marker: str
    end_marker_text: str
    canonical_copy_text: str | None
    copy_source_script: str | None
    semantic_word_count: int
    has_internal_space_token: bool
    has_rub_mark: bool
    has_sajda_mark: bool
    pause_marks_present: tuple[str, ...]
    tokens: tuple[AssembledToken, ...]

    @property
    def is_pua(self) -> bool:
        """Backward-compatible alias for `is_page_font_glyph`."""
        return self.is_page_font_glyph


def resolve_script_variant(
    corpus: QuranCorpus,
    script_code: str,
    *,
    version: str | None = None,
    fallback_script_code: str | None = None,
) -> tuple[ScriptVariant, bool]:
    """Resolve an immutable ScriptVariant explicitly; never silently mix scripts.

    Returns `(variant, used_fallback)`. When `fallback_script_code` is None (default),
    missing scripts raise `ScriptIntegrityError`.
    """
    qs = ScriptVariant.objects.filter(corpus=corpus, code=script_code)
    if version is not None:
        variant = qs.filter(version=version).first()
    else:
        variant = qs.filter(is_active=True).first() or qs.filter(validation_status="validated").first()
    if variant is not None:
        return variant, False

    if fallback_script_code:
        fb_qs = ScriptVariant.objects.filter(corpus=corpus, code=fallback_script_code)
        fallback = fb_qs.filter(is_active=True).first() or fb_qs.filter(validation_status="validated").first()
        if fallback is not None:
            return fallback, True

    detail = f"{script_code}@{version}" if version else script_code
    raise ScriptIntegrityError(
        f"Requested ScriptVariant '{detail}' is unavailable for corpus '{corpus.code}'."
    )


def resolve_canonical_copy_script(corpus: QuranCorpus) -> ScriptVariant:
    """Return the active canonical Unicode copy ScriptVariant for a corpus (never PUA)."""
    variant = (
        ScriptVariant.objects.filter(
            corpus=corpus,
            encoding_kind="unicode",
            is_canonical_copy_text=True,
            is_active=True,
        ).first()
        or ScriptVariant.objects.filter(
            corpus=corpus,
            encoding_kind="unicode",
            is_canonical_copy_text=True,
            validation_status="validated",
        ).first()
    )
    if variant is None:
        raise ScriptIntegrityError(
            f"No canonical Unicode copy ScriptVariant is available for corpus '{corpus.code}'."
        )
    return variant


def _build_assembled_ayah(
    ayah: Ayah,
    variant: ScriptVariant,
    tokens: list[AssembledToken],
    *,
    copy_text: str | None,
    copy_source_script: str | None,
) -> AssembledAyah:
    if not tokens:
        raise ScriptIntegrityError(
            f"No TokenScriptText rows found for ayah '{ayah.verse_key}' in script '{variant}'."
        )

    semantic_tokens = [t for t in tokens if t.token_kind == "word"]
    end_tokens = [t for t in tokens if t.token_kind == "end_marker"]
    if len(end_tokens) != 1:
        raise ScriptIntegrityError(
            f"Ayah '{ayah.verse_key}' in script '{variant}' has {len(end_tokens)} end-marker tokens (expected 1)."
        )
    if len(semantic_tokens) != ayah.semantic_words_count:
        raise ScriptIntegrityError(
            f"Ayah '{ayah.verse_key}' in script '{variant}' has {len(semantic_tokens)} semantic tokens "
            f"(expected {ayah.semantic_words_count})."
        )

    sep = variant.token_join_separator
    semantic_text = sep.join(t.text_raw for t in semantic_tokens)
    end_marker = end_tokens[0].text_raw
    display_with_end = f"{semantic_text}{sep}{end_marker}"
    is_glyph_script = not variant.is_semantic_unicode

    has_internal_space = any(" " in t.text_raw for t in semantic_tokens)
    has_rub = any(RUB_MARK in t.text_raw for t in semantic_tokens)
    has_sajda = any(SAJDA_MARK in t.text_raw for t in semantic_tokens)
    pauses = tuple(sorted({ch for t in semantic_tokens for ch in t.text_raw if ch in PAUSE_MARKS}))

    resolved_copy = (
        None
        if is_glyph_script and copy_text is None
        else (copy_text if copy_text is not None else semantic_text)
    )
    resolved_copy_src = (
        copy_source_script
        if copy_text is not None
        else (f"{variant.code}@{variant.version}" if not is_glyph_script else None)
    )

    return AssembledAyah(
        ayah_id=ayah.id,
        verse_key=ayah.verse_key,
        legacy_verse_pk=ayah.legacy_verse_pk,
        script_code=variant.code,
        script_version=variant.version,
        encoding_kind=variant.encoding_kind,
        is_page_font_glyph=is_glyph_script,
        semantic_words_text=semantic_text,
        display_text_with_end_marker=display_with_end,
        end_marker_text=end_marker,
        canonical_copy_text=resolved_copy,
        copy_source_script=resolved_copy_src,
        semantic_word_count=len(semantic_tokens),
        has_internal_space_token=has_internal_space,
        has_rub_mark=has_rub,
        has_sajda_mark=has_sajda,
        pause_marks_present=pauses,
        tokens=tuple(tokens),
    )


def assemble_ayah_text(
    ayah: Ayah,
    script_variant: ScriptVariant,
    *,
    include_canonical_copy_for_pua: bool = False,
    include_canonical_copy_for_glyph: bool = False,
) -> AssembledAyah:
    """Assemble one canonical Ayah from a specific ScriptVariant version.

    For non-semantic page-font-dependent glyph scripts (e.g. QPC V2), `canonical_copy_text`
    is `None` by default so glyph code points are never exposed as copyable Unicode text.
    Pass `include_canonical_copy_for_glyph=True` (or legacy alias `include_canonical_copy_for_pua=True`)
    to explicitly resolve canonical Unicode copy text from the corpus's copy ScriptVariant.
    """
    if script_variant.corpus_id != ayah.corpus_id:
        raise ScriptIntegrityError(
            f"Cross-corpus assembly refused: Ayah '{ayah.verse_key}' (corpus={ayah.corpus_id}) "
            f"vs ScriptVariant '{script_variant}' (corpus={script_variant.corpus_id})."
        )

    tok_objs = list(
        ayah.tokens.all().order_by("position_in_ayah")
    )
    tok_ids = [t.id for t in tok_objs]
    txt_by_tok_id = dict(
        TokenScriptText.objects.filter(
            script_variant=script_variant,
            token_id__in=tok_ids,
        ).values_list("token_id", "text_raw")
    )
    tokens = [
        AssembledToken(
            token_id=t.id,
            global_token_index=t.global_token_index,
            position_in_ayah=t.position_in_ayah,
            location=t.location,
            token_kind=t.token_kind,
            text_raw=txt_by_tok_id[t.id],
        )
        for t in tok_objs
        if t.id in txt_by_tok_id
    ]

    resolve_copy = include_canonical_copy_for_glyph or include_canonical_copy_for_pua
    copy_text = None
    copy_source = None
    if not script_variant.is_semantic_unicode and resolve_copy:
        copy_variant = resolve_canonical_copy_script(ayah.corpus)
        copy_assembled = assemble_ayah_text(ayah, copy_variant)
        copy_text = copy_assembled.semantic_words_text
        copy_source = f"{copy_variant.code}@{copy_variant.version}"

    return _build_assembled_ayah(
        ayah,
        script_variant,
        tokens,
        copy_text=copy_text,
        copy_source_script=copy_source,
    )


def get_canonical_copy_text(
    ayah: Ayah,
    *,
    script_variant: ScriptVariant | None = None,
    allow_pua_fallback: bool | None = None,
    allow_glyph_fallback: bool = True,
    include_end_marker: bool = False,
) -> tuple[str, str]:
    """Return `(unicode_copy_text, script_label)` enforced by explicit ScriptVariant encoding semantics."""
    effective_fallback = allow_glyph_fallback if allow_pua_fallback is None else allow_pua_fallback
    if script_variant is not None:
        if script_variant.corpus_id != ayah.corpus_id:
            raise ScriptIntegrityError("Cross-corpus copy text request refused.")
        if not script_variant.is_semantic_unicode:
            if not effective_fallback:
                raise ScriptIntegrityError(
                    f"Non-semantic page-font-dependent glyph ScriptVariant '{script_variant}' "
                    f"(encoding_kind='{script_variant.encoding_kind}') cannot be exported as copyable Unicode text."
                )
            target = resolve_canonical_copy_script(ayah.corpus)
        else:
            target = script_variant
    else:
        target = resolve_canonical_copy_script(ayah.corpus)

    assembled = assemble_ayah_text(ayah, target)
    text = assembled.display_text_with_end_marker if include_end_marker else assembled.semantic_words_text
    return text, f"{target.code}@{target.version}"


def assemble_all_ayahs_for_script(
    script_variant: ScriptVariant,
    *,
    include_canonical_copy_for_pua: bool = False,
    include_canonical_copy_for_glyph: bool = False,
) -> list[AssembledAyah]:
    """Efficiently assemble every Ayah in a corpus for a ScriptVariant in two bounded queries."""
    corpus = script_variant.corpus
    ayahs = list(Ayah.objects.filter(corpus=corpus).order_by("number_in_corpus"))

    tokens_by_ayah: dict[int, list[AssembledToken]] = defaultdict(list)
    qs = (
        TokenScriptText.objects.filter(script_variant=script_variant)
        .select_related("token")
        .order_by("token__global_token_index")
        .values_list(
            "token__ayah_id",
            "token_id",
            "token__global_token_index",
            "token__position_in_ayah",
            "token__location",
            "token__token_kind",
            "text_raw",
        )
    )
    for ayah_id, tok_id, gidx, pos, loc, kind, txt in qs:
        tokens_by_ayah[ayah_id].append(
            AssembledToken(
                token_id=tok_id,
                global_token_index=gidx,
                position_in_ayah=pos,
                location=loc,
                token_kind=kind,
                text_raw=txt,
            )
        )

    resolve_copy = include_canonical_copy_for_glyph or include_canonical_copy_for_pua
    copy_map: dict[int, str] = {}
    copy_source: str | None = None
    if not script_variant.is_semantic_unicode and resolve_copy:
        copy_variant = resolve_canonical_copy_script(corpus)
        copy_source = f"{copy_variant.code}@{copy_variant.version}"
        copy_by_ayah: dict[int, list[str]] = defaultdict(list)
        for aid, txt in (
            TokenScriptText.objects.filter(
                script_variant=copy_variant,
                token__token_kind="word",
            )
            .order_by("token__global_token_index")
            .values_list("token__ayah_id", "text_raw")
        ):
            copy_by_ayah[aid].append(txt)
        sep = copy_variant.token_join_separator
        copy_map = {aid: sep.join(parts) for aid, parts in copy_by_ayah.items()}

    return [
        _build_assembled_ayah(
            ayah,
            script_variant,
            tokens_by_ayah.get(ayah.id, []),
            copy_text=copy_map.get(ayah.id) if copy_source else None,
            copy_source_script=copy_source,
        )
        for ayah in ayahs
    ]
