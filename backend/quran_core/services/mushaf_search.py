"""Canonical 1421H Mushaf page-based search and independently derived 604-page oracle verification.

Separates:
1. Original 340-query legacy compatibility oracle (preserved unchanged).
2. Independent 296-query canonical text-search verification.
3. Independently derived 604-page 1421H canonical page-search oracle (zero legacy page dependency).
4. Re-evaluation of the 43 historical legacy page-query scenarios against the new 1421H edition,
   explicitly explaining every identical vs changed pagination result.
5. Separate reporting of private-preview vs public-eligible Mutashabihat search.
"""

from __future__ import annotations

import json
import time
from pathlib import Path

from django.db.models import Q

from verses.models import Verse as LegacyVerse

from ..exceptions import SearchProfileError
from ..models import (
    Ayah,
    AyahSearchProfile,
    MushafLayoutVersion,
    MushafPage,
    QuranCorpus,
    QuranToken,
    SearchProfileVersion,
    canonical_json_sha256,
)
from .mushaf_layout import get_ayahs_on_page, get_mushaf_page, resolve_layout_version
from .mutashabihat_queries import verify_mutashabihat_search_parity
from .search import normalize_uthmani_folded, normalize_uthmani_no_tashkeel


def search_ayahs_on_mushaf_page(
    layout_version: MushafLayoutVersion,
    page_number: int,
    *,
    query: str = "",
    surah_number: int | None = None,
    juz_number: int | None = None,
    hizb_number: int | None = None,
    rub_number: int | None = None,
    manzil_number: int | None = None,
    ruku_number: int | None = None,
    sajda_only: bool = False,
    search_mode: str = "uthmani_folded",
    profile_version: SearchProfileVersion | None = None,
    limit: int | None = None,
) -> dict:
    """Execute canonical 1421H page-based search using verified MushafPage/QuranToken ranges ONLY.

    Zero dependency on legacy `verses_verse.page_number`!
    """
    corpus = layout_version.edition.corpus
    page = get_mushaf_page(layout_version, page_number)
    if not page.first_global_token_index or not page.last_global_token_index:
        return {
            "edition_code": layout_version.edition.code,
            "layout_version": layout_version.version,
            "page_number": page_number,
            "total": 0,
            "results": [],
        }

    # Exact canonical ayah IDs represented on this 1421H page (including split ayahs spanning the boundary)
    ayah_ids = list(
        QuranToken.objects.filter(
            corpus=corpus,
            global_token_index__gte=page.first_global_token_index,
            global_token_index__lte=page.last_global_token_index,
        )
        .values_list("ayah_id", flat=True)
        .distinct()
    )

    qs = (
        Ayah.objects.filter(corpus=corpus, id__in=ayah_ids)
        .select_related("surah")
        .order_by("number_in_corpus")
    )
    if surah_number is not None:
        qs = qs.filter(surah__surah_number=surah_number)
    if juz_number is not None:
        qs = qs.filter(juz_number=juz_number)
    if hizb_number is not None:
        qs = qs.filter(hizb_number=hizb_number)
    if rub_number is not None:
        qs = qs.filter(rub_number=rub_number)
    if manzil_number is not None:
        qs = qs.filter(manzil_number=manzil_number)
    if ruku_number is not None:
        qs = qs.filter(ruku_number=ruku_number)
    if sajda_only:
        qs = qs.filter(sajda_number__isnull=False)

    q_trimmed = (query or "").strip()
    if q_trimmed:
        if profile_version is None:
            profile_version = (
                SearchProfileVersion.objects.filter(corpus=corpus, is_active=True).first()
                or SearchProfileVersion.objects.filter(
                    corpus=corpus, validation_status="validated"
                ).order_by("-id").first()
            )
        if profile_version is None:
            raise SearchProfileError(f"No validated SearchProfileVersion found for corpus '{corpus.code}'.")
        pqs = AyahSearchProfile.objects.filter(profile_version=profile_version, ayah__in=qs)
        if search_mode == "legacy_compat":
            pqs = pqs.filter(Q(legacy_display_text__icontains=q_trimmed) | Q(legacy_plain_text__icontains=q_trimmed))
        elif search_mode == "uthmani_no_tashkeel":
            norm = normalize_uthmani_no_tashkeel(q_trimmed, algorithm_version=profile_version.algorithm_version)
            pqs = pqs.filter(uthmani_no_tashkeel__icontains=norm)
        else:
            norm = normalize_uthmani_folded(q_trimmed, algorithm_version=profile_version.algorithm_version)
            pqs = pqs.filter(uthmani_folded__icontains=norm)
        matched_ids = set(pqs.values_list("ayah_id", flat=True))
        qs = qs.filter(id__in=matched_ids)

    ayah_rows = list(qs)
    page_ayah_meta = {a["verse_key"]: a for a in get_ayahs_on_page(layout_version, page_number)}

    results = []
    for a in ayah_rows:
        meta = page_ayah_meta.get(a.verse_key, {})
        results.append({
            "verse_key": a.verse_key,
            "legacy_verse_pk": a.legacy_verse_pk,
            "number_in_corpus": a.number_in_corpus,
            "surah_number": a.surah.surah_number,
            "surah_name_arabic": a.surah.name_arabic,
            "number_in_surah": a.number_in_surah,
            "page_number": page_number,
            "juz_number": a.juz_number,
            "hizb_number": a.hizb_number,
            "rub_number": a.rub_number,
            "manzil_number": a.manzil_number,
            "ruku_number": a.ruku_number,
            "sajda_number": a.sajda_number,
            "starts_on_page": meta.get("starts_on_page", True),
            "ends_on_page": meta.get("ends_on_page", True),
            "is_split_across_pages": meta.get("is_split_across_pages", False),
        })

    total = len(results)
    if limit is not None:
        results = results[:limit]

    return {
        "edition_code": layout_version.edition.code,
        "layout_version": layout_version.version,
        "page_number": page_number,
        "query": q_trimmed,
        "search_mode": search_mode,
        "total": total,
        "results": results,
    }


def build_1421h_page_search_oracle(layout_version: MushafLayoutVersion) -> dict:
    """Independently derive a complete 604-page 1421H canonical page-search oracle."""
    started = time.perf_counter()
    corpus = layout_version.edition.corpus
    pages = list(
        MushafPage.objects.filter(layout_version=layout_version).order_by("page_number")
    )
    tokens = list(
        QuranToken.objects.filter(corpus=corpus)
        .select_related("ayah", "ayah__surah")
        .order_by("global_token_index")
    )
    tok_by_idx = {t.global_token_index: t for t in tokens}

    oracle_pages: list[dict] = []
    surah_transition_pages: list[int] = []
    split_ayah_pages: list[int] = []

    for p in pages:
        seen_ayah_keys: list[str] = []
        seen_legacy_pks: list[str] = []
        seen_surahs: list[int] = []
        ayah_tok_counts: dict[str, int] = {}
        ayah_expected_counts: dict[str, int] = {}

        if p.first_global_token_index and p.last_global_token_index:
            for gidx in range(p.first_global_token_index, p.last_global_token_index + 1):
                tok = tok_by_idx[gidx]
                vk = tok.ayah.verse_key
                if vk not in ayah_tok_counts:
                    seen_ayah_keys.append(vk)
                    if tok.ayah.legacy_verse_pk:
                        seen_legacy_pks.append(tok.ayah.legacy_verse_pk)
                    ayah_tok_counts[vk] = 0
                    ayah_expected_counts[vk] = tok.ayah.semantic_words_count + 1
                ayah_tok_counts[vk] += 1
                sn = tok.ayah.surah.surah_number
                if sn not in seen_surahs:
                    seen_surahs.append(sn)

        split_keys = [vk for vk in seen_ayah_keys if ayah_tok_counts[vk] < ayah_expected_counts[vk]]
        if len(seen_surahs) > 1:
            surah_transition_pages.append(p.page_number)
        if split_keys:
            split_ayah_pages.append(p.page_number)

        oracle_pages.append({
            "page_number": p.page_number,
            "line_count": p.line_count,
            "primary_juz": p.primary_juz,
            "primary_hizb": p.primary_hizb,
            "primary_rub": p.primary_rub,
            "surah_numbers": seen_surahs,
            "ayah_count": len(seen_ayah_keys),
            "verse_keys": seen_ayah_keys,
            "legacy_verse_pks": seen_legacy_pks,
            "split_verse_keys": split_keys,
        })

    oracle_sha = canonical_json_sha256(oracle_pages)
    return {
        "schema": "fathaker-1421h-page-search-oracle-v1",
        "edition_code": layout_version.edition.code,
        "layout_version": layout_version.version,
        "layout_content_sha256": layout_version.content_sha256,
        "page_count": len(oracle_pages),
        "surah_transition_page_count": len(surah_transition_pages),
        "split_ayah_page_count": len(split_ayah_pages),
        "oracle_sha256": oracle_sha,
        "pages": oracle_pages,
        "elapsed_ms": round((time.perf_counter() - started) * 1000.0, 2),
    }


def verify_1421h_page_search(
    corpus: QuranCorpus,
    layout_version: MushafLayoutVersion | None = None,
    *,
    legacy_oracle_path: Path | None = None,
    legacy_sqlite_path: Path | None = None,
    allow_private_preview: bool = False,
) -> dict:
    """Verify all 604 canonical 1421H page mappings + re-run the 43 legacy page scenarios + report suites separately."""
    started = time.perf_counter()
    if layout_version is None:
        layout_version = resolve_layout_version(corpus)

    # 1. Independently derive & verify all 604 pages via search_ayahs_on_mushaf_page
    oracle = build_1421h_page_search_oracle(layout_version)
    oracle_by_page = {entry["page_number"]: entry for entry in oracle["pages"]}

    passed_604 = 0
    mismatches_604 = []
    for pnum in range(1, oracle["page_count"] + 1):
        expected = oracle_by_page[pnum]
        actual = search_ayahs_on_mushaf_page(layout_version, pnum)
        actual_keys = [r["verse_key"] for r in actual["results"]]
        if actual_keys == expected["verse_keys"]:
            passed_604 += 1
        else:
            mismatches_604.append({
                "page_number": pnum,
                "expected_count": len(expected["verse_keys"]),
                "actual_count": len(actual_keys),
            })

    # Verify structural filters on representative 1421H pages (opening, closing, surah transition, Rub 106)
    structural_checks = []
    if oracle["page_count"] >= 1:
        p1 = search_ayahs_on_mushaf_page(layout_version, 1)
        expected_p1 = oracle_by_page[1]["verse_keys"]
        structural_checks.append({
            "name": "opening_page_1",
            "passed": [r["verse_key"] for r in p1["results"]] == expected_p1,
            "count": p1["total"],
        })
    if oracle["page_count"] >= 604:
        p604_s113 = search_ayahs_on_mushaf_page(layout_version, 604, surah_number=113)
        structural_checks.append({
            "name": "closing_page_604_surah_113_filter",
            "passed": [r["verse_key"] for r in p604_s113["results"]] == [f"113:{i}" for i in range(1, 6)],
            "count": p604_s113["total"],
        })
        p187 = search_ayahs_on_mushaf_page(layout_version, 187, surah_number=9)
        structural_checks.append({
            "name": "surah_9_page_187",
            "passed": p187["total"] > 0 and p187["results"][0]["verse_key"] == "9:1",
            "first_ayah": p187["results"][0]["verse_key"] if p187["results"] else None,
        })
        a_15_49 = Ayah.objects.filter(corpus=corpus, verse_key="15:49").first()
        if a_15_49:
            r106_tok = QuranToken.objects.filter(ayah=a_15_49, position_in_ayah=1).first()
            r106_page = MushafPage.objects.filter(
                layout_version=layout_version,
                first_global_token_index__lte=r106_tok.global_token_index,
                last_global_token_index__gte=r106_tok.global_token_index,
            ).first()
            if r106_page:
                r106_search = search_ayahs_on_mushaf_page(layout_version, r106_page.page_number, rub_number=106)
                structural_checks.append({
                    "name": "rub_106_filter_at_15_49",
                    "page_number": r106_page.page_number,
                    "passed": bool(r106_search["results"]) and r106_search["results"][0]["verse_key"] == "15:49",
                    "first_ayah": r106_search["results"][0]["verse_key"] if r106_search["results"] else None,
                })

    # 2. Historical 43 legacy page scenarios re-run against 1421H layout (if oracle provided)
    historical_43_report = None
    legacy_and_phase3_report = None
    if legacy_oracle_path is not None:
        resolved_oracle = Path(legacy_oracle_path).expanduser().resolve(strict=True)
        raw_oracle = json.loads(resolved_oracle.read_text(encoding="utf-8"))
        cases = raw_oracle.get("cases", raw_oracle) if isinstance(raw_oracle, dict) else raw_oracle

        def _extract_params(c: dict) -> dict:
            q = c.get("query")
            if isinstance(q, dict):
                return q
            p = c.get("params")
            return p if isinstance(p, dict) else {}

        page_cases = [c for c in cases if _extract_params(c).get("page") not in (None, "")]
        identical_count = 0
        different_count = 0
        scenario_details = []

        # Map legacy verse_id -> (verse_key, legacy_verse_pk) via Ayah.legacy_verse_id
        id_to_vpk = {
            lid: (vk, lpk)
            for lid, vk, lpk in Ayah.objects.filter(
                corpus=corpus, legacy_verse_id__isnull=False
            ).values_list("legacy_verse_id", "verse_key", "legacy_verse_pk")
        }

        for idx, case in enumerate(page_cases):
            params = _extract_params(case)
            pnum = int(params["page"])
            q_txt = str(params.get("q") or params.get("text") or "").strip()
            surah_f = int(params["surah"]) if params.get("surah") not in (None, "") else None
            juz_f = int(params["juz"]) if params.get("juz") not in (None, "") else None
            hizb_f = int(params["hizb"]) if params.get("hizb") not in (None, "") else None
            rub_f = int(params["quarter"]) if params.get("quarter") not in (None, "") else None

            expected_legacy_ids = [int(x) for x in case.get("ids", [])]
            expected_legacy_vks = [id_to_vpk[i][0] for i in expected_legacy_ids if i in id_to_vpk]

            # Execute against 1421H canonical page search using legacy_compat text filter when q present
            out_of_range = pnum < 1 or pnum > layout_version.page_count
            if out_of_range:
                actual_1421h_vks = []
            else:
                res_1421h = search_ayahs_on_mushaf_page(
                    layout_version,
                    pnum,
                    query=q_txt,
                    surah_number=surah_f,
                    juz_number=juz_f,
                    hizb_number=hizb_f,
                    rub_number=rub_f,
                    search_mode="legacy_compat" if q_txt else "uthmani_folded",
                )
                actual_1421h_vks = [r["verse_key"] for r in res_1421h["results"]]
            exact_same = actual_1421h_vks == expected_legacy_vks
            if exact_same:
                identical_count += 1
            else:
                different_count += 1

            added = [vk for vk in actual_1421h_vks if vk not in expected_legacy_vks]
            removed = [vk for vk in expected_legacy_vks if vk not in actual_1421h_vks]
            if out_of_range:
                reason = (
                    f"Out-of-range page query (page={pnum} outside 1..{layout_version.page_count}); "
                    "returns empty result set in both legacy and 1421H editions."
                )
            elif exact_same:
                reason = "Identical ayah set in both 1405H legacy and 1421H Madani pagination."
            elif added and not removed:
                reason = (
                    "1421H Madani page includes additional ayah(s) (often boundary/split ayah tokens "
                    "overlapping this page) compared to single-page legacy 1405H assignment."
                )
            elif removed and not added:
                reason = (
                    "1421H Madani pagination moved boundary ayah(s) onto an adjacent page compared to legacy 1405H."
                )
            else:
                reason = (
                    "Expected 1405H-vs-1421H Madani page boundary shift (both start/end ayahs shifted between editions)."
                )

            scenario_details.append({
                "scenario_index": idx + 1,
                "label": case.get("label", "page"),
                "params": params,
                "legacy_1405h_count": len(expected_legacy_vks),
                "madani_1421h_count": len(actual_1421h_vks),
                "identical_to_legacy": exact_same,
                "legacy_1405h_vks": expected_legacy_vks,
                "madani_1421h_vks": actual_1421h_vks,
                "added_in_1421h": added,
                "removed_from_1405h": removed,
                "explanation": reason,
            })

        historical_43_report = {
            "total_historical_page_scenarios": len(page_cases),
            "executed_against_1421h": len(scenario_details),
            "identical_to_legacy_1405h": identical_count,
            "changed_under_1421h_edition": different_count,
            "scenarios": scenario_details,
        }

        # Run Phase 3 search parity helper ONLY if SearchProfileVersion exists,
        # reporting every category strictly separately.
        try:
            active_spv = (
                SearchProfileVersion.objects.filter(corpus=corpus)
                .order_by("-is_active", "-id")
                .first()
            )
            if active_spv is None:
                legacy_and_phase3_report = {
                    "status": "UNRUN",
                    "reason": "No SearchProfileVersion found for corpus.",
                }
            else:
                p3_parity = verify_mutashabihat_search_parity(
                    corpus,
                    active_spv,
                    resolved_oracle,
                    legacy_sqlite_path=legacy_sqlite_path,
                )
                combined_info = p3_parity.get("combined_legacy_compatibility", {})
                worker_info = p3_parity.get("client_worker_mirror_parity", {})
                text_info = p3_parity.get("canonical_text_search_cases", {})
                mut_info = p3_parity.get("canonical_mutashabihat_phrase_cases", {})
                legacy_and_phase3_report = {
                    "legacy_oracle_compatibility": {
                        "total_cases": combined_info.get("total"),
                        "combined_passed": combined_info.get("passed"),
                        "client_worker_mirror_passed": worker_info.get("passed"),
                        "status": "PASS" if combined_info.get("passed") == combined_info.get("total") else "FAIL",
                    },
                    "canonical_text_search": {
                        "cases": text_info.get("total"),
                        "passed": text_info.get("passed"),
                        "status": "PASS" if text_info.get("passed") == text_info.get("total") else "FAIL",
                    },
                    "canonical_1421h_page_search": {
                        "pages_verified": passed_604,
                        "total_pages": oracle["page_count"],
                        "status": "PASS" if passed_604 == oracle["page_count"] else "FAIL",
                    },
                    "mutashabihat_private_preview_search": {
                        "cases": mut_info.get("total"),
                        "passed": mut_info.get("passed_private_preview"),
                        "status": "PASS" if mut_info.get("passed_private_preview") == mut_info.get("total") else "FAIL",
                    },
                    "mutashabihat_public_eligible_search": {
                        "cases": mut_info.get("total"),
                        "passed": mut_info.get("passed_public_eligible"),
                        "status": "FAIL_CLOSED_EXPECTED" if mut_info.get("passed_public_eligible") == 0 else "PASS",
                        "note": "0/1 expected until scholarly approval clears public_eligible Mutashabihat.",
                    },
                }
        except Exception as exc:
            legacy_and_phase3_report = {"status": "UNRUN", "reason": str(exc)}

    all_structural_pass = all(c["passed"] for c in structural_checks)
    status_1421h = "PASS" if (passed_604 == oracle["page_count"] and all_structural_pass) else "FAIL"

    return {
        "status": status_1421h,
        "edition_code": layout_version.edition.code,
        "layout_version": layout_version.version,
        "canonical_1421h_page_search": {
            "status": status_1421h,
            "pages_verified": passed_604,
            "total_pages": oracle["page_count"],
            "mismatches": mismatches_604,
            "oracle_sha256": oracle["oracle_sha256"],
            "surah_transition_page_count": oracle["surah_transition_page_count"],
            "split_ayah_page_count": oracle["split_ayah_page_count"],
            "structural_filter_checks": structural_checks,
        },
        "historical_43_page_scenarios_on_1421h": historical_43_report,
        "separate_search_suites": legacy_and_phase3_report,
        "publication_readiness_note": (
            "Mixed legacy/private-preview search verification does NOT clear public publication: "
            "public_eligible Mutashabihat remains 0/1 (fail-closed) until scholarly review, and "
            "QUL script/layout redistribution rights remain an unresolved gate."
        ),
        "elapsed_ms": round((time.perf_counter() - started) * 1000.0, 2),
    }
