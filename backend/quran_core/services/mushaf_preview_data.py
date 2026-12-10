"""Reusable typed Reader Data Contract builder for Phase 4 private preview and fixture tests.

Architecture:
- Emits a compact, normalized, profile-sharing contract (`reader-contract-v1`) so the complete
  Quran text is NOT duplicated for every RenderProfile, and the SvelteKit reader consumes an
  abstract data provider with zero per-token network requests.
- Strictly separates `public_eligible` (default, fail-closed) from `private_preview` (requires
  explicit `allow_private_preview=True` on non-production tooling; NEVER bundled into public output).
- Excludes QPC V2 glyph strings unless `include_qpc_v2_research=True` is explicitly set for
  private local comparison.
"""

from __future__ import annotations

import gzip
import json
import time
from collections import defaultdict
from pathlib import Path

from ..models import (
    Ayah,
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
    SourceVersion,
    Surah,
    TokenScriptText,
    canonical_json_bytes,
    canonical_json_sha256,
)
from .mushaf_layout import resolve_layout_version
from .mutashabihat_queries import (
    _filter_occurrences_by_visibility,
    _filter_phrases_by_visibility,
    assert_visibility_authorized,
)


def _load_ligature_maps(qul_root: Path | None) -> tuple[dict[int, str], dict[int, str]]:
    """Load verified CC BY 4.0 Surah (2..114; Surah 1 intentionally None -> Unicode fallback) & Juz ligatures."""
    surah_ligs: dict[int, str] = {}
    juz_ligs: dict[int, str] = {}
    if qul_root is None:
        # Deterministic fallback matching verified QUL header-surah-name.woff2 & header-juz.woff2
        for s in range(2, 115):
            surah_ligs[s] = f"surah{s:03d}"
        for j in range(1, 31):
            juz_ligs[j] = f"juz{j:03d}"
        return surah_ligs, juz_ligs

    ext = Path(qul_root).expanduser().resolve() / "extracted"
    s_path = ext / "font/surah-name-header-font/ligatures.json.zip__ext/ligatures.json"
    j_path = ext / "font/juz-name-header-font/ligatures.json.zip__ext/ligatures.json"
    if s_path.is_file():
        raw_s = json.loads(s_path.read_text(encoding="utf-8"))
        for k, v in raw_s.items():
            if k.startswith("surah-"):
                try:
                    surah_ligs[int(k.split("-", 1)[1])] = str(v)
                except ValueError:
                    pass
    if j_path.is_file():
        raw_j = json.loads(j_path.read_text(encoding="utf-8"))
        for k, v in raw_j.items():
            if k.startswith("juz-"):
                try:
                    juz_ligs[int(k.split("-", 1)[1])] = str(v)
                except ValueError:
                    pass
    # Explicitly guarantee Surah 1 is absent (uses approved styled Unicode fallback)
    surah_ligs.pop(1, None)
    return surah_ligs, juz_ligs


def build_reader_contract_dataset(
    corpus: QuranCorpus,
    output_dir: Path,
    *,
    layout_version: MushafLayoutVersion | None = None,
    qul_root: Path | None = None,
    visibility: str = "public_eligible",
    allow_private_preview: bool = False,
    include_qpc_v2_research: bool = False,
    actor=None,
    pages_subset: list[int] | None = None,
) -> dict:
    """Emit the complete reusable Reader Data Contract into `output_dir` (outside Git)."""
    started = time.perf_counter()
    assert_visibility_authorized(visibility, actor=actor, allow_private_preview=allow_private_preview)
    if include_qpc_v2_research and not allow_private_preview:
        raise PermissionError("include_qpc_v2_research requires explicit allow_private_preview=True.")

    if layout_version is None:
        layout_version = resolve_layout_version(corpus)

    out_dir = Path(output_dir).expanduser().resolve()
    pages_dir = out_dir / "pages"
    pages_dir.mkdir(parents=True, exist_ok=True)

    surah_ligs, juz_ligs = _load_ligature_maps(qul_root)

    # Resolve active scripts
    sv_hafs = ScriptVariant.objects.filter(corpus=corpus, code="qpc_hafs", is_active=True).first()
    sv_dk = ScriptVariant.objects.filter(corpus=corpus, code="digital_khatt_v2", is_active=True).first()
    sv_qpc = (
        ScriptVariant.objects.filter(corpus=corpus, code="qpc_v2_glyph", is_active=True).first()
        if include_qpc_v2_research
        else None
    )
    if sv_hafs is None or sv_dk is None:
        raise ValueError("Both active qpc_hafs and digital_khatt_v2 ScriptVariants are required.")

    # Preload canonical structures in bulk
    surahs = list(Surah.objects.filter(corpus=corpus).order_by("surah_number"))
    surah_by_num = {s.surah_number: s for s in surahs}
    ayahs = list(Ayah.objects.filter(corpus=corpus).select_related("surah").order_by("number_in_corpus"))
    ayah_by_id = {a.id: a for a in ayahs}
    tokens = list(
        QuranToken.objects.filter(corpus=corpus)
        .select_related("ayah", "ayah__surah")
        .order_by("global_token_index")
    )
    tok_by_idx = {t.global_token_index: t for t in tokens}

    hafs_by_tok = dict(
        TokenScriptText.objects.filter(script_variant=sv_hafs).values_list("token_id", "text_raw")
    )
    dk_by_tok = dict(
        TokenScriptText.objects.filter(script_variant=sv_dk).values_list("token_id", "text_raw")
    )
    qpc_by_tok = (
        dict(TokenScriptText.objects.filter(script_variant=sv_qpc).values_list("token_id", "text_raw"))
        if sv_qpc is not None
        else {}
    )

    pages = list(
        MushafPage.objects.filter(layout_version=layout_version)
        .select_related("first_ayah", "last_ayah")
        .order_by("page_number")
    )
    lines_by_page: dict[int, list[MushafLine]] = defaultdict(list)
    for ln in (
        MushafLine.objects.filter(layout_version=layout_version)
        .select_related("page", "surah")
        .order_by("page__page_number", "line_number")
    ):
        lines_by_page[ln.page.page_number].append(ln)

    # Map each canonical ayah & surah to its 1421H start/end page
    ayah_start_page: dict[int, int] = {}
    ayah_end_page: dict[int, int] = {}
    surah_start_page: dict[int, int] = {}
    surah_end_page: dict[int, int] = {}
    for p in pages:
        if p.first_global_token_index and p.last_global_token_index:
            for gidx in range(p.first_global_token_index, p.last_global_token_index + 1):
                tok = tok_by_idx[gidx]
                aid = tok.ayah_id
                snum = tok.ayah.surah.surah_number
                if aid not in ayah_start_page:
                    ayah_start_page[aid] = p.page_number
                ayah_end_page[aid] = p.page_number
                if snum not in surah_start_page:
                    surah_start_page[snum] = p.page_number
                surah_end_page[snum] = p.page_number

    # Preload Mutashabihat strictly filtered by requested visibility
    mut_sv = (
        SourceVersion.objects.filter(resource__code="qul-mutashabihat-ul-quran").order_by("-id").first()
    )
    spans_by_ayah_key: dict[str, list[dict]] = defaultdict(list)
    quarantined_by_ayah_key: dict[str, list[dict]] = defaultdict(list)
    phrases_index: dict[str, dict] = {}

    if mut_sv is not None:
        valid_phrases_qs = _filter_phrases_by_visibility(
            MutashabihatPhrase.objects.filter(corpus=corpus, source_version=mut_sv),
            visibility,
        ).select_related("source_ayah", "source_start_token", "source_end_token")
        phrases_by_id = {p.id: p for p in valid_phrases_qs}

        occs_qs = _filter_occurrences_by_visibility(
            MutashabihatOccurrence.objects.filter(
                corpus=corpus,
                source_version=mut_sv,
                phrase_id__in=list(phrases_by_id.keys()),
            ),
            visibility,
        ).select_related("phrase", "ayah", "ayah__surah", "start_token", "end_token").order_by(
            "phrase__external_phrase_id", "ayah__number_in_corpus", "word_from", "word_to"
        )

        # Group occurrences per phrase for related-ayah inspection
        occs_by_phrase: dict[int, list[MutashabihatOccurrence]] = defaultdict(list)
        for o in occs_qs:
            occs_by_phrase[o.phrase_id].append(o)

        for pid, p in phrases_by_id.items():
            p_occs = occs_by_phrase.get(pid, [])
            if visibility == "public_eligible" and len(p_occs) < 2:
                continue
            if not p_occs:
                continue

            # Assemble canonical QPC Hafs text for source phrase (ONLY if source range valid!)
            src_text = None
            if p.source_range_valid and p.source_start_token_id and p.source_end_token_id:
                src_words = [
                    hafs_by_tok.get(tok_by_idx[gi].id, "")
                    for gi in range(
                        p.source_start_token.global_token_index,
                        p.source_end_token.global_token_index + 1,
                    )
                ]
                src_text = " ".join(w for w in src_words if w)

            occ_entries = []
            for o in p_occs:
                vk = o.ayah.verse_key
                span_entry = {
                    "phraseId": p.external_phrase_id,
                    "phrasePublicId": p.public_id,
                    "occurrenceId": o.stable_occurrence_id,
                    "wordFrom": o.word_from,
                    "wordTo": o.word_to,
                    "startGlobalIndex": o.start_global_token_index,
                    "endGlobalIndex": o.end_global_token_index,
                    "reviewStatus": o.review_status,
                    "approvalSource": o.approval_source,
                    "matchKind": o.match_kind,
                    "isApproved": o.review_status == "approved" and p.review_status == "approved",
                    "belongsToBlockedSourcePhrase": not p.source_range_valid,
                }
                spans_by_ayah_key[vk].append(span_entry)

                # Build compact related-ayah snippet using canonical tokens
                ayah_toks = [
                    t
                    for t in tokens
                    if t.ayah_id == o.ayah_id and t.token_kind == "word"
                ] if len(tokens) < 500 else None
                occ_entries.append({
                    "occurrenceId": o.stable_occurrence_id,
                    "verseKey": vk,
                    "legacyVersePk": o.ayah.legacy_verse_pk,
                    "surahNumber": o.ayah.surah.surah_number,
                    "surahName": o.ayah.surah.name_arabic,
                    "numberInSurah": o.ayah.number_in_surah,
                    "page": ayah_start_page.get(o.ayah_id, 1),
                    "wordFrom": o.word_from,
                    "wordTo": o.word_to,
                    "startGlobalIndex": o.start_global_token_index,
                    "endGlobalIndex": o.end_global_token_index,
                    "reviewStatus": o.review_status,
                    "approvalSource": o.approval_source,
                    "matchKind": o.match_kind,
                    "isSourceAyah": o.is_source_ayah,
                })

            phrases_index[str(p.external_phrase_id)] = {
                "phraseId": p.external_phrase_id,
                "phrasePublicId": p.public_id,
                "sourceVerseKey": p.source_ayah.verse_key,
                "sourcePage": ayah_start_page.get(p.source_ayah_id, 1),
                "sourceWordFrom": p.source_word_from,
                "sourceWordTo": p.source_word_to,
                "sourceRangeValid": p.source_range_valid,
                "sourceHighlightBlocked": not p.source_range_valid,
                "sourceText": src_text,
                "sourceInExportedOccurrences": p.source_in_exported_occurrences,
                "reviewStatus": p.review_status,
                "approvalSource": p.approval_source,
                "isApproved": p.review_status == "approved",
                "occurrencesCount": len(occ_entries),
                "surahsCount": len({o["surahNumber"] for o in occ_entries}),
                "ayahsCount": len({o["verseKey"] for o in occ_entries}),
                "occurrences": occ_entries,
            }

        # Populate exact ayah snippets for phrase occurrences efficiently in one pass
        ayah_words_by_vk: dict[str, list[str]] = defaultdict(list)
        for t in tokens:
            if t.token_kind == "word":
                ayah_words_by_vk[t.ayah.verse_key].append(hafs_by_tok.get(t.id, ""))
        for pdata in phrases_index.values():
            for o in pdata["occurrences"]:
                words = ayah_words_by_vk.get(o["verseKey"], [])
                wf = o["wordFrom"] - 1
                wt = o["wordTo"]
                o["beforeText"] = " ".join(words[:wf])
                o["matchText"] = " ".join(words[wf:wt])
                o["afterText"] = " ".join(words[wt:])

        # Record quarantined/blocked diagnostic metadata (NOT highlighted!) for private_preview inspection
        if visibility == "private_preview":
            for qocc in (
                MutashabihatOccurrence.objects.filter(
                    corpus=corpus,
                    source_version=mut_sv,
                    review_status__in=["blocked", "duplicate_quarantined"],
                )
                .select_related("phrase", "ayah")
                .order_by("phrase__external_phrase_id", "ayah__number_in_corpus")
            ):
                quarantined_by_ayah_key[qocc.ayah.verse_key].append({
                    "phraseId": qocc.phrase.external_phrase_id,
                    "wordFrom": qocc.original_word_from,
                    "wordTo": qocc.original_word_to,
                    "reviewStatus": qocc.review_status,
                    "matchKind": qocc.match_kind,
                    "isExactDuplicate": qocc.is_exact_duplicate,
                    "anomalyFlags": qocc.anomaly_flags,
                })

    # Build navigation index
    divisions_by_type: dict[str, list[dict]] = defaultdict(list)
    for div in (
        QuranDivision.objects.filter(corpus=corpus)
        .select_related("first_ayah", "first_ayah__surah", "last_ayah")
        .order_by("division_type", "number")
    ):
        fa = div.first_ayah
        divisions_by_type[div.division_type].append({
            "number": div.number,
            "surahRelativeNumber": div.surah_relative_number,
            "firstVerseKey": fa.verse_key,
            "firstLegacyVersePk": fa.legacy_verse_pk,
            "lastVerseKey": div.last_ayah.verse_key,
            "surahNumber": fa.surah.surah_number,
            "surahName": fa.surah.name_arabic,
            "versesCount": div.verses_count,
            "page": ayah_start_page.get(fa.id, 1),
            "juzLigature": juz_ligs.get(div.number) if div.division_type == "juz" else None,
        })

    sajdas_nav = [
        {
            "number": a.sajda_number,
            "sajdaType": a.sajda_type,
            "verseKey": a.verse_key,
            "legacyVersePk": a.legacy_verse_pk,
            "surahNumber": a.surah.surah_number,
            "surahName": a.surah.name_arabic,
            "numberInSurah": a.number_in_surah,
            "page": ayah_start_page.get(a.id, 1),
        }
        for a in ayahs
        if a.sajda_number is not None
    ]

    surahs_nav = [
        {
            "number": s.surah_number,
            "nameArabic": s.name_arabic,
            "nameSimple": s.name_simple,
            "nameTransliterated": s.name_transliterated,
            "revelationPlace": s.revelation_place,
            "versesCount": s.verses_count,
            "bismillahPre": s.bismillah_pre,
            "startPage": surah_start_page.get(s.surah_number, 1),
            "endPage": surah_end_page.get(s.surah_number, 1),
            "headerLigature": surah_ligs.get(s.surah_number),  # None for Surah 1 -> Unicode fallback
        }
        for s in surahs
    ]

    pages_nav = [
        {
            "page": p.page_number,
            "lines": p.line_count,
            "juz": p.primary_juz,
            "hizb": p.primary_hizb,
            "rub": p.primary_rub,
            "firstVerseKey": p.first_ayah.verse_key if p.first_ayah else None,
            "lastVerseKey": p.last_ayah.verse_key if p.last_ayah else None,
            "surahs": p.source_metadata_json.get("surah_numbers", []),
            "juzLigature": juz_ligs.get(p.primary_juz) if p.primary_juz else None,
        }
        for p in pages
    ]

    # Map ayah verse_key -> 1421H start page (compact array-based lookup for O(1) ayah jump)
    ayah_page_index = {
        a.verse_key: ayah_start_page.get(a.id, 1)
        for a in ayahs
    }

    navigation_payload = {
        "editionCode": layout_version.edition.code,
        "layoutVersion": layout_version.version,
        "totalPages": len(pages),
        "surahs": surahs_nav,
        "juz": divisions_by_type["juz"],
        "hizb": divisions_by_type["hizb"],
        "rub": divisions_by_type["rub"],
        "manzil": divisions_by_type["manzil"],
        "ruku": divisions_by_type["ruku"],
        "sajdas": sajdas_nav,
        "pages": pages_nav,
        "ayahToPage": ayah_page_index,
    }
    nav_bytes = canonical_json_bytes(navigation_payload)
    (out_dir / "navigation.json").write_bytes(nav_bytes)

    # Emit compact per-page JSON chunks (shared by Printed DK V2, Flexible Unicode, and QPC V2 Research!)
    target_page_set = set(pages_subset) if pages_subset else None
    total_pages_raw_bytes = 0
    total_pages_gz_bytes = 0
    written_pages = 0

    for p in pages:
        if target_page_set is not None and p.page_number not in target_page_set:
            continue
        p_lines = lines_by_page.get(p.page_number, [])
        lines_out = []
        ayahs_on_page_map: dict[str, dict] = {}
        ayah_order: list[str] = []

        for ln in p_lines:
            if ln.line_type == "surah_name":
                s = ln.surah
                lines_out.append({
                    "n": ln.line_number,
                    "t": "surah_name",
                    "c": ln.is_centered,
                    "surahNumber": s.surah_number,
                    "surahName": s.name_arabic,
                    "headerLigature": surah_ligs.get(s.surah_number),
                })
            elif ln.line_type == "basmallah":
                lines_out.append({
                    "n": ln.line_number,
                    "t": "basmallah",
                    "c": ln.is_centered,
                    "text": "بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ",
                })
            else:
                toks_out = []
                for gidx in range(ln.first_global_token_index, ln.last_global_token_index + 1):
                    t = tok_by_idx[gidx]
                    a = t.ayah
                    vk = a.verse_key
                    if vk not in ayahs_on_page_map:
                        ayah_order.append(vk)
                        ayahs_on_page_map[vk] = {
                            "verseKey": vk,
                            "legacyVersePk": a.legacy_verse_pk,
                            "surahNumber": a.surah.surah_number,
                            "surahName": a.surah.name_arabic,
                            "numberInSurah": a.number_in_surah,
                            "numberInCorpus": a.number_in_corpus,
                            "semanticWordsCount": a.semantic_words_count,
                            "juz": a.juz_number,
                            "hizb": a.hizb_number,
                            "rub": a.rub_number,
                            "manzil": a.manzil_number,
                            "ruku": a.ruku_number,
                            "sajdaNumber": a.sajda_number,
                            "sajdaType": a.sajda_type,
                            "startsOnPage": t.position_in_ayah == 1,
                            "endsOnPage": False,
                        }
                    if t.position_in_ayah == a.semantic_words_count + 1:
                        ayahs_on_page_map[vk]["endsOnPage"] = True

                    tok_entry = {
                        "g": t.global_token_index,
                        "loc": t.location,
                        "vk": vk,
                        "s": a.surah.surah_number,
                        "a": a.number_in_surah,
                        "w": t.position_in_ayah,
                        "k": "e" if t.token_kind == "end_marker" else "w",
                        "h": hafs_by_tok[t.id],
                        "d": dk_by_tok[t.id],
                    }
                    if sv_qpc is not None and t.id in qpc_by_tok:
                        tok_entry["q"] = qpc_by_tok[t.id]
                    toks_out.append(tok_entry)

                lines_out.append({
                    "n": ln.line_number,
                    "t": "ayah",
                    "c": ln.is_centered,
                    "tokens": toks_out,
                })

        page_mut = {vk: spans_by_ayah_key[vk] for vk in ayah_order if vk in spans_by_ayah_key}
        page_quarantined = {
            vk: quarantined_by_ayah_key[vk] for vk in ayah_order if vk in quarantined_by_ayah_key
        }
        page_payload = {
            "page": p.page_number,
            "lineCount": p.line_count,
            "isOpeningPage": p.page_number in (1, 2),
            "juz": p.primary_juz,
            "hizb": p.primary_hizb,
            "rub": p.primary_rub,
            "juzLigature": juz_ligs.get(p.primary_juz) if p.primary_juz else None,
            "surahs": [
                {
                    "number": sn,
                    "nameArabic": surah_by_num[sn].name_arabic,
                    "headerLigature": surah_ligs.get(sn),
                }
                for sn in p.source_metadata_json.get("surah_numbers", [])
                if sn in surah_by_num
            ],
            "ayahs": [ayahs_on_page_map[vk] for vk in ayah_order],
            "lines": lines_out,
            "mutashabihat": page_mut,
            "quarantinedMutashabihat": page_quarantined,
        }
        p_bytes = canonical_json_bytes(page_payload)
        (pages_dir / f"p{p.page_number}.json").write_bytes(p_bytes)
        total_pages_raw_bytes += len(p_bytes)
        total_pages_gz_bytes += len(gzip.compress(p_bytes, compresslevel=6))
        written_pages += 1

    # Write Mutashabihat phrases index
    mut_payload = {
        "visibility": visibility,
        "containsPrivatePreviewData": visibility != "public_eligible",
        "phraseCount": len(phrases_index),
        "phrases": phrases_index,
    }
    mut_bytes = canonical_json_bytes(mut_payload)
    (out_dir / "mutashabihat_phrases.json").write_bytes(mut_bytes)

    # Assemble active RenderProfiles & attribution metadata
    profiles_out = []
    for rp in (
        RenderProfile.objects.filter(corpus=corpus, is_active=True)
        .select_related("script_variant", "layout_version", "font_pack", "surah_header_pack", "juz_header_pack")
        .order_by("code")
    ):
        if rp.is_private_research_only and not include_qpc_v2_research:
            continue
        profiles_out.append({
            "code": rp.code,
            "version": rp.version,
            "displayName": rp.display_name,
            "readingMode": rp.reading_mode,
            "renderingEngine": rp.rendering_engine,
            "algorithmVersion": rp.algorithm_version,
            "scriptCode": rp.script_variant.code,
            "scriptVersion": rp.script_variant.version,
            "encodingKind": rp.script_variant.encoding_kind,
            "layoutVersion": rp.layout_version.version if rp.layout_version_id else None,
            "fontPackCode": rp.font_pack.code,
            "fontPackVersion": rp.font_pack.version,
            "isPrivateResearchOnly": rp.is_private_research_only,
            "distributionEligible": rp.distribution_eligible,
            "profileSha256": rp.profile_sha256,
            "rendererConfig": rp.renderer_config_json,
        })

    manifest = {
        "contractSchema": "fathaker-reader-contract-v1",
        "corpusCode": corpus.code,
        "editionCode": layout_version.edition.code,
        "editionNameArabic": layout_version.edition.name_arabic,
        "editionNameEnglish": layout_version.edition.name_english,
        "layoutVersion": layout_version.version,
        "layoutContentSha256": layout_version.content_sha256,
        "totalPages": layout_version.page_count,
        "totalLines": layout_version.line_count,
        "coveredTokens": layout_version.covered_token_count,
        "visibility": visibility,
        "containsPrivatePreviewData": visibility != "public_eligible",
        "includesQpcV2Research": include_qpc_v2_research,
        "excludedAssets": ["QCF_SurahHeader_COLOR-Regular"],
        "surah1HeaderFallback": "styled_unicode_banner",
        "renderProfiles": profiles_out,
        "navigationSha256": canonical_json_sha256(navigation_payload),
        "mutashabihatSha256": canonical_json_sha256(mut_payload),
        "attribution": layout_version.snapshot_attribution(),
    }
    manifest_bytes = canonical_json_bytes(manifest)
    (out_dir / "manifest.json").write_bytes(manifest_bytes)

    return {
        "status": "PASS",
        "output_dir": str(out_dir),
        "visibility": visibility,
        "includes_qpc_v2_research": include_qpc_v2_research,
        "written_pages": written_pages,
        "manifest_bytes": len(manifest_bytes),
        "navigation_bytes": len(nav_bytes),
        "navigation_gz_bytes": len(gzip.compress(nav_bytes, compresslevel=9)),
        "mutashabihat_bytes": len(mut_bytes),
        "mutashabihat_gz_bytes": len(gzip.compress(mut_bytes, compresslevel=9)),
        "pages_total_raw_bytes": total_pages_raw_bytes,
        "pages_total_gz_bytes": total_pages_gz_bytes,
        "total_contract_raw_bytes": len(manifest_bytes) + len(nav_bytes) + len(mut_bytes) + total_pages_raw_bytes,
        "elapsed_ms": round((time.perf_counter() - started) * 1000.0, 2),
    }
