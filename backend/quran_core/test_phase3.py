"""Comprehensive Phase 3 Mutashabihat reconstruction acceptance tests (SQLite & PostgreSQL 17)."""

from __future__ import annotations

import datetime
import json
import tempfile
from pathlib import Path

from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError
from django.db import IntegrityError
from django.test import Client, TestCase
from django.urls import reverse

from quran_core.exceptions import (
    EditorialWorkflowError,
    ImmutableRecordError,
    MutashabihatImportError,
    MutashabihatIntegrityError,
)
from quran_core.models import (
    Ayah,
    ContentRelease,
    ContentReleaseMutashabihat,
    EditorialCorrection,
    MutashabihatOccurrence,
    MutashabihatPhrase,
    QuranCorpus,
    QuranToken,
    RawSourceRecord,
    ReleaseChannel,
    ScriptVariant,
    SourceImportBatch,
    SourceResource,
    SourceVersion,
    Surah,
    TokenScriptText,
    canonical_json_sha256,
)
from quran_core.services.mutashabihat_editorial import (
    apply_occurrence_range_correction,
    apply_phrase_source_range_correction,
    confirm_occurrence_relationship,
    confirm_phrase_relationship,
    defer_review,
    exclude_occurrence,
    get_editorial_history,
    include_omitted_source_occurrence,
    reject_relationship,
    resolve_duplicate_occurrence,
    supersede_editorial_decision,
)
from quran_core.services.mutashabihat_import import import_mutashabihat_dataset
from quran_core.services.mutashabihat_queries import (
    build_ayah_highlight_contract,
    build_mutashabihat_reverse_index,
    get_distinct_occurrences_in_ayah,
    get_exact_range_text,
    get_occurrences_for_phrase,
    get_phrase_counters,
    get_phrases_for_ayah,
    get_phrases_overlapping_token_range,
    get_relationships_for_token,
    get_source_occurrence_details,
    inspect_mutashabihat_source_version,
    search_ayahs_by_mutashabihat_phrase,
    search_mutashabihat_phrases_by_text,
)
from quran_core.services.mutashabihat_validation import (
    build_discrepancy_reconciliation_ledger,
    validate_mutashabihat_integrity,
)
from quran_core.services.releases import (
    approve_release,
    create_restorative_release,
    pin_mutashabihat_snapshot,
    pin_source_version,
    publish_release,
    resolve_release_inputs,
    rollback_channel,
    validate_release,
    verify_release_reproducibility,
)
from quran_core.services.search import build_search_profile_version


def _build_mini_quran_fixture() -> dict:
    """Create a synthetic canonical Hafs corpus + 3 ScriptVariants (incl. 37:130:3 internal space)."""
    src_res = SourceResource.objects.create(
        code="test-meta-src",
        provider="Test",
        display_name="Test Meta",
        resource_kind="quran_metadata",
    )
    src_ver = SourceVersion.objects.create(
        resource=src_res,
        version_label="v1",
        archive_filename="meta.zip",
        archive_sha256="a" * 64,
        rights_status="cleared_with_attribution",
        rights_cleared=True,
        license_evidence="Test fixture clearance",
    )
    corpus = QuranCorpus.objects.create(
        code="test-hafs",
        name_arabic="حفص",
        name_english="Test Hafs",
        expected_surah_count=3,
        expected_ayah_count=6,
        expected_token_count=36,
        expected_semantic_word_count=30,
        is_default=True,
    )
    s1 = Surah.objects.create(
        corpus=corpus,
        surah_number=1,
        legacy_surah_id=1,
        name_arabic="الفاتحة",
        name_without_tashkeel="الفاتحة",
        name_simple="Al-Fatihah",
        name_transliterated="Al-Fatihah",
        revelation_place="makkah",
        revelation_order=1,
        verses_count=2,
        bismillah_pre=False,
        source_version=src_ver,
    )
    s2 = Surah.objects.create(
        corpus=corpus,
        surah_number=2,
        legacy_surah_id=2,
        name_arabic="البقرة",
        name_without_tashkeel="البقرة",
        name_simple="Al-Baqarah",
        name_transliterated="Al-Baqarah",
        revelation_place="madinah",
        revelation_order=2,
        verses_count=3,
        bismillah_pre=True,
        source_version=src_ver,
    )
    s37 = Surah.objects.create(
        corpus=corpus,
        surah_number=3,
        legacy_surah_id=37,
        name_arabic="الصافات",
        name_without_tashkeel="الصافات",
        name_simple="As-Saffat",
        name_transliterated="As-Saffat",
        revelation_place="makkah",
        revelation_order=3,
        verses_count=1,
        bismillah_pre=True,
        source_version=src_ver,
    )

    # 6 ayahs with 5 semantic words each (30 words + 6 end markers = 36 tokens)
    ayah_specs = [
        (s1, 1, 1, "1:1", "S1V1", ["مِن", "دُونِ", "ٱللَّهِ", "مَا", "يَعۡمَلُونَ"]),
        (s1, 2, 2, "1:2", "S1V2", ["عَمَّا", "كَانُواْ", "يَعۡمَلُونَ", "بِمَا", "تَعۡمَلُونَ"]),
        (s2, 1, 3, "2:1", "S2V1", ["مِن", "دُونِ", "ٱللَّهِ", "مِن", "دُونِ"]),
        (s2, 2, 4, "2:2", "S2V2", ["بِمَا", "كُنتُمۡ", "تَعۡمَلُونَ", "أَجۡرًا", "عَظِيمٗا"]),
        (s2, 3, 5, "2:3", "S2V3", ["فَلَا", "تَكُونَنَّ", "مِنَ", "ٱلۡمُمۡتَرِينَ", "كَثِيرًا"]),
        # Special internal-space token at position 3 (mirrors 37:130:3)
        (s37, 1, 6, "3:1", "S37V130", ["سَلَٰمٌ", "عَلَىٰٓ", "إِلۡ يَاسِينَ", "مِن", "ٱلۡغَٰفِلِينَ"]),
    ]

    ayahs: dict[str, Ayah] = {}
    all_tokens: list[QuranToken] = []
    gidx = 0
    for surah_obj, num_in_s, num_in_c, vk, lpk, words in ayah_specs:
        a = Ayah.objects.create(
            corpus=corpus,
            surah=surah_obj,
            number_in_surah=num_in_s,
            number_in_corpus=num_in_c,
            verse_key=vk,
            legacy_verse_pk=lpk,
            legacy_verse_id=num_in_c,
            semantic_words_count=len(words),
            juz_number=1,
            hizb_number=1,
            rub_number=1,
            manzil_number=1,
            ruku_number=1,
            source_version=src_ver,
        )
        ayahs[vk] = a
        for pos, _w in enumerate(words, start=1):
            gidx += 1
            all_tokens.append(
                QuranToken.objects.create(
                    corpus=corpus,
                    ayah=a,
                    global_token_index=gidx,
                    position_in_ayah=pos,
                    location=f"{vk}:{pos}",
                    token_kind="word",
                    source_version=src_ver,
                )
            )
        gidx += 1
        all_tokens.append(
            QuranToken.objects.create(
                corpus=corpus,
                ayah=a,
                global_token_index=gidx,
                position_in_ayah=len(words) + 1,
                location=f"{vk}:{len(words) + 1}",
                token_kind="end_marker",
                source_version=src_ver,
            )
        )

    # Create 3 ScriptVariants: qpc_hafs, digital_khatt_v2, qpc_v2_glyph
    sv_specs = [
        ("qpc_hafs", "unicode", "preserve_raw", True, True),
        ("digital_khatt_v2", "unicode", "preserve_raw_dk_nfd", False, False),
        ("qpc_v2_glyph", "page_font_glyph", "page_font_bound_glyph", False, False),
    ]
    scripts: dict[str, ScriptVariant] = {}
    words_lookup = {vk: words for _, _, _, vk, _, words in ayah_specs}
    for idx_s, (code, enc, pol, is_copy, is_search) in enumerate(sv_specs):
        sres = SourceResource.objects.create(
            code=f"test-script-{code}",
            provider="Test",
            display_name=code,
            resource_kind="quran_script",
        )
        sver = SourceVersion.objects.create(
            resource=sres,
            version_label="v1",
            archive_filename=f"{code}.zip",
            archive_sha256=chr(ord("b") + idx_s) * 64,
        )
        sv_obj = ScriptVariant.objects.create(
            corpus=corpus,
            code=code,
            version="v1",
            source_version=sver,
            display_name=code,
            encoding_kind=enc,
            unicode_policy=pol,
            is_canonical_copy_text=is_copy,
            is_searchable_text=is_search,
            validation_status="staged",
            is_active=True,
        )
        tst_objs = []
        for tok in all_tokens:
            if tok.token_kind == "end_marker":
                raw = f"\u06dd{tok.ayah.number_in_surah}" if code == "digital_khatt_v2" else (
                    "\ufc41" if code == "qpc_v2_glyph" else str(tok.ayah.number_in_surah)
                )
            else:
                wtxt = words_lookup[tok.ayah.verse_key][tok.position_in_ayah - 1]
                if code == "qpc_v2_glyph":
                    raw = chr(0xFC42 + (tok.global_token_index % 100))
                elif code == "digital_khatt_v2":
                    raw = wtxt.replace("إ", "ا\u0655").replace("أ", "ا\u0654")
                else:
                    raw = wtxt
            tst_objs.append(TokenScriptText(script_variant=sv_obj, token=tok, text_raw=raw))
        TokenScriptText.objects.bulk_create(tst_objs)
        sv_obj.token_count = len(tst_objs)
        sv_obj.content_sha256 = canonical_json_sha256([t.text_raw for t in tst_objs])
        sv_obj.validation_status = "validated"
        sv_obj.save()
        scripts[code] = sv_obj

    return {
        "corpus": corpus,
        "source_version": src_ver,
        "ayahs": ayahs,
        "tokens": all_tokens,
        "scripts": scripts,
    }


def _write_mutashabihat_fixture(tmpdir: Path, phrases_dict: dict, pv_dict: dict | None = None) -> tuple[Path, Path]:
    p_file = tmpdir / "phrases.json"
    p_file.write_text(json.dumps(phrases_dict, ensure_ascii=False), encoding="utf-8")
    pv_file = tmpdir / "phrase_verses.json"
    if pv_dict is None:
        pv_map: dict[str, list[int]] = {}
        for pid_s, pdata in phrases_dict.items():
            for vk in pdata["ayah"]:
                pv_map.setdefault(vk, []).append(int(pid_s))
        pv_dict = pv_map
    pv_file.write_text(json.dumps(pv_dict, ensure_ascii=False), encoding="utf-8")
    return p_file, pv_file


class MutashabihatPhase3Tests(TestCase):
    """Comprehensive Phase 3 acceptance test suite covering all 26 required invariants."""

    def setUp(self):
        self.fx = _build_mini_quran_fixture()
        self.corpus: QuranCorpus = self.fx["corpus"]
        self.ayahs: dict[str, Ayah] = self.fx["ayahs"]
        self.tmpdir = tempfile.TemporaryDirectory()
        self.tmp = Path(self.tmpdir.name)

    def tearDown(self):
        self.tmpdir.cleanup()

    def _build_rich_phrases_fixture(self) -> tuple[Path, Path]:
        """Fixture exercising EVERY discrepancy category + 5-deep overlap + 37:130:3 internal space."""
        phrases = {
            # Phrase 50: normal exact + repeated distinct occurrences in same ayah (2:1 has [1,2] & [4,5])
            "50": {
                "surahs": 2,
                "ayahs": 2,
                "count": 3,
                "source": {"key": "1:1", "from": 1, "to": 2},
                "ayah": {
                    "1:1": [[1, 2]],
                    "2:1": [[1, 2], [4, 5]],
                },
            },
            # Phrase 75: exact duplicate in 2:2 [[1,3],[1,3]] + low-overlap morphological variation vs 1:2
            "75": {
                "surahs": 2,
                "ayahs": 2,
                "count": 4,  # declared 4 vs 3 exported -> declared count gap (+1)
                "source": {"key": "1:2", "from": 1, "to": 3},
                "ayah": {
                    "1:2": [[1, 3]],
                    "2:2": [[1, 3], [1, 3]],
                },
            },
            # Phrase 1782: omitted source relationship (source 1:1 [2,3] absent from ayah & phrase_verses)
            "1782": {
                "surahs": 2,
                "ayahs": 2,
                "count": 2,
                "source": {"key": "1:1", "from": 2, "to": 3},
                "ayah": {
                    "2:1": [[2, 3]],
                },
            },
            # Phrase 4970: invalid OOB occurrence range beyond ayah (2:1 has 5 words, occ is [4,7])
            "4970": {
                "surahs": 1,
                "ayahs": 2,
                "count": 2,
                "source": {"key": "2:2", "from": 4, "to": 5},
                "ayah": {
                    "2:2": [[4, 5]],
                    "2:1": [[4, 7]],  # OOB beyond all tokens (5 words + 1 end marker = 6)
                },
            },
            # Phrase 12210: invalid OOB source range hitting ayah-end marker (pos 6 == end_marker!)
            # while ayah[source.key] is valid [3,5] -> also source_oob_but_ayah_entry_valid disagreement!
            "12210": {
                "surahs": 2,
                "ayahs": 2,
                "count": 2,
                "source": {"key": "1:1", "from": 3, "to": 6},
                "ayah": {
                    "1:1": [[3, 5]],
                    "2:1": [[1, 3]],
                },
            },
            # Phrase 7060: valid source range disagreement (source [1,2] vs ayah[source.key] [1,3])
            "7060": {
                "surahs": 2,
                "ayahs": 2,
                "count": 2,
                "source": {"key": "1:1", "from": 1, "to": 2},
                "ayah": {
                    "1:1": [[1, 3]],
                    "2:1": [[1, 3]],
                },
            },
            # Phrase 876: ambiguous zero-overlap review case (2:3 [1,4] vs 3:1 [1,5] incl. internal-space 3:1:3)
            "876": {
                "surahs": 2,
                "ayahs": 2,
                "count": 2,
                "source": {"key": "2:3", "from": 1, "to": 4},
                "ayah": {
                    "2:3": [[1, 4]],
                    "3:1": [[1, 3]],  # touches internal-space token 3:1:3 ("إِلۡ يَاسِينَ")!
                },
            },
            # Extra overlapping phrases on 2:1:2 to reach max overlap depth = 5 on a single word!
            # Already covering 2:1:2: phrases 50, 1782, 12210, 7060 (4 phrases). Add phrase 9001 -> depth 5!
            "9001": {
                "surahs": 2,
                "ayahs": 2,
                "count": 2,
                "source": {"key": "2:1", "from": 1, "to": 3},
                "ayah": {
                    "2:1": [[1, 3]],
                    "1:1": [[1, 3]],
                },
            },
        }
        return _write_mutashabihat_fixture(self.tmp, phrases)

    def test_01_complete_raw_ingestion_accounting_and_idempotency(self):
        p_file, pv_file = self._build_rich_phrases_fixture()
        res1 = import_mutashabihat_dataset(
            self.corpus,
            phrases_path=p_file,
            phrase_verses_path=pv_file,
            version_label="test-2024-08-02",
        )
        self.assertEqual(res1["status"], "PASS")
        self.assertEqual(res1["action"], "imported")
        c = res1["counts"]
        self.assertEqual(c["phrases_imported"], 8)
        self.assertEqual(c["raw_occurrences_imported"], 17)
        self.assertEqual(c["normalized_valid_distinct_occurrences"], 15)
        self.assertEqual(c["oob_source_ranges"], 1)
        self.assertEqual(c["oob_source_hits_end_marker"], 1)
        self.assertEqual(c["oob_occurrence_ranges"], 1)
        self.assertEqual(c["oob_occurrence_beyond_ayah"], 1)
        self.assertEqual(c["exact_duplicate_occurrences"], 1)
        self.assertEqual(c["omitted_source_relationships"], 1)
        self.assertEqual(c["source_range_disagreements"], 2)  # 12210 + 7060
        self.assertEqual(c["declared_vs_exported_count_gaps_phrases"], 2)  # 75 (+1) + 1782 (+1)
        self.assertEqual(c["declared_vs_exported_total_occ_gap"], 2)
        self.assertEqual(c["distinct_multi_occ_same_ayah_groups"], 1)  # Phrase 50 @ 2:1
        # Newly imported records MUST NEVER auto-approve
        self.assertEqual(c["approved_phrases"], 0)
        self.assertEqual(c["approved_occurrences"], 0)
        self.assertEqual(MutashabihatPhrase.objects.filter(review_status="approved").count(), 0)
        self.assertEqual(MutashabihatOccurrence.objects.filter(review_status="approved").count(), 0)

        # RawSourceRecords preserved for manifest, phrases, occurrences, and phrase_verses
        self.assertEqual(RawSourceRecord.objects.filter(record_kind="mutashabihat_phrase").count(), 8)
        self.assertEqual(RawSourceRecord.objects.filter(record_kind="mutashabihat_occurrence").count(), 17)
        self.assertGreaterEqual(RawSourceRecord.objects.filter(record_kind="mutashabihat_phrase_verses_entry").count(), 5)

        # Exhaustive canonical validator passes
        val = validate_mutashabihat_integrity(self.corpus, version_label="test-2024-08-02")
        self.assertEqual(val["status"], "PASS")
        self.assertEqual(val["error_count"], 0)

        # Idempotent repeat import creates zero duplicates
        res2 = import_mutashabihat_dataset(
            self.corpus,
            phrases_path=p_file,
            phrase_verses_path=pv_file,
            version_label="test-2024-08-02",
        )
        self.assertEqual(res2["action"], "noop_idempotent")
        self.assertEqual(MutashabihatPhrase.objects.count(), 8)
        self.assertEqual(MutashabihatOccurrence.objects.count(), 17)

    def test_02_invalid_range_quarantine_end_marker_and_cross_boundary_rejections(self):
        p_file, pv_file = self._build_rich_phrases_fixture()
        import_mutashabihat_dataset(
            self.corpus, phrases_path=p_file, phrase_verses_path=pv_file, version_label="v1"
        )

        # Quarantined OOB source (12210 hitting end marker) & OOB occurrence (4970 @ 2:1)
        p12210 = MutashabihatPhrase.objects.get(external_phrase_id=12210)
        self.assertFalse(p12210.source_range_valid)
        self.assertIsNone(p12210.source_start_token)
        self.assertIsNone(p12210.source_end_token)
        self.assertEqual(p12210.review_status, "blocked")

        o4970_bad = MutashabihatOccurrence.objects.get(
            phrase__external_phrase_id=4970, ayah=self.ayahs["2:1"]
        )
        self.assertFalse(o4970_bad.range_valid)
        self.assertIsNone(o4970_bad.start_token)
        self.assertEqual(o4970_bad.review_status, "blocked")
        self.assertFalse(o4970_bad.is_private_preview_eligible)
        self.assertFalse(o4970_bad.is_public_eligible)

        # Cannot approve OOB phrase or OOB occurrence
        with self.assertRaises(EditorialWorkflowError):
            confirm_phrase_relationship(p12210, reviewer_id="scholar1", reason="test", supporting_evidence="ev")
        with self.assertRaises(EditorialWorkflowError):
            confirm_occurrence_relationship(o4970_bad, reviewer_id="scholar1", reason="test", supporting_evidence="ev")

        # Cannot anchor an end-marker token on phrase or occurrence
        end_tok = QuranToken.objects.get(ayah=self.ayahs["1:1"], token_kind="end_marker")
        word_tok = QuranToken.objects.get(ayah=self.ayahs["1:1"], position_in_ayah=1)
        p50 = MutashabihatPhrase.objects.get(external_phrase_id=50)
        p50.source_word_to = end_tok.position_in_ayah
        p50.source_end_token = end_tok
        with self.assertRaises(ValidationError):
            p50.save()

        # Cross-ayah token rejection
        other_ayah_tok = QuranToken.objects.get(ayah=self.ayahs["2:1"], position_in_ayah=2)
        p50.refresh_from_db()
        p50.source_end_token = other_ayah_tok
        with self.assertRaises(ValidationError):
            p50.save()

        # Cross-corpus token rejection
        other_corpus = QuranCorpus.objects.create(
            code="other-warsh", name_arabic="ورش", name_english="Warsh", is_default=False
        )
        other_s = Surah.objects.create(
            corpus=other_corpus, surah_number=1, name_arabic="ف", name_without_tashkeel="ف",
            name_simple="F", name_transliterated="F", revelation_place="makkah",
            revelation_order=1, verses_count=1, bismillah_pre=False, source_version=self.fx["source_version"],
        )
        other_a = Ayah.objects.create(
            corpus=other_corpus, surah=other_s, number_in_surah=1, number_in_corpus=1,
            verse_key="1:1", semantic_words_count=2, juz_number=1, hizb_number=1, rub_number=1,
            manzil_number=1, ruku_number=1, source_version=self.fx["source_version"],
        )
        other_tok = QuranToken.objects.create(
            corpus=other_corpus, ayah=other_a, global_token_index=1, position_in_ayah=1,
            location="1:1:1", token_kind="word", source_version=self.fx["source_version"],
        )
        o50 = MutashabihatOccurrence.objects.filter(phrase__external_phrase_id=50).first()
        o50.start_token = other_tok
        with self.assertRaises(ValidationError):
            o50.save()

        # End-marker exclusion on editorial range correction service
        with self.assertRaises(MutashabihatIntegrityError):
            apply_phrase_source_range_correction(
                p12210, new_word_from=3, new_word_to=6, reviewer_id="scholar1",
                reason="attempt end marker", supporting_evidence="ev",
            )

    def test_03_overlap_depth_5_multi_occurrence_duplicate_and_reverse_lookups(self):
        p_file, pv_file = self._build_rich_phrases_fixture()
        import_mutashabihat_dataset(
            self.corpus, phrases_path=p_file, phrase_verses_path=pv_file, version_label="v1"
        )

        # Discrepancy reconciliation ledger recalculates exact overlap depth 5 on 2:1:2
        ledger = build_discrepancy_reconciliation_ledger(self.corpus, version_label="v1")
        s = ledger["summary"]
        self.assertEqual(s["max_phrase_overlap_depth"], 5)
        self.assertEqual(s["exact_duplicates_total"], 1)
        self.assertEqual(s["distinct_multi_occ_same_ayah_total"], 1)
        self.assertEqual(s["omitted_sources_total"], 1)

        # Word-level reverse lookup on 2:1:2 returns ALL 5 overlapping phrases (never collapses to 1!)
        tok_rel = get_relationships_for_token(self.corpus, "2:1:2", visibility="private_preview")
        self.assertEqual(tok_rel["overlap_depth"], 5)
        self.assertEqual(tok_rel["overlapping_external_phrase_ids"], [50, 1782, 7060, 9001, 12210])

        # Public-eligible query returns 0 before scholarly approval
        tok_rel_pub = get_relationships_for_token(self.corpus, "2:1:2", visibility="public_eligible")
        self.assertEqual(tok_rel_pub["overlap_depth"], 0)

        # End-marker lookup returns 0 relationships
        end_rel = get_relationships_for_token(self.corpus, "2:1:6", visibility="private_preview")
        self.assertEqual(end_rel["overlap_depth"], 0)
        self.assertEqual(end_rel["token_kind"], "end_marker")

        # Range overlap query on 2:1 [4..5] finds Phrase 50's second occurrence in 2:1 (and excludes OOB 4970)
        rng_hits = get_phrases_overlapping_token_range(self.corpus, "2:1", 4, 5, visibility="private_preview")
        self.assertEqual(rng_hits["matching_external_phrase_ids"], [50])

        # Distinct occurrences within 2:1 preserve BOTH Phrase 50 spans ([1,2] and [4,5])
        distinct_2_1 = get_distinct_occurrences_in_ayah(self.corpus, "2:1", visibility="private_preview")
        p50_ranges = [[o["word_from"], o["word_to"]] for o in distinct_2_1 if o["external_phrase_id"] == 50]
        self.assertEqual(p50_ranges, [[1, 2], [4, 5]])

        # Exact duplicate Phrase 75 @ 2:2 is preserved in raw/all_raw, excluded from private_preview, and cannot be approved
        all_p75 = get_occurrences_for_phrase(self.corpus, 75, visibility="all_raw")
        preview_p75 = get_occurrences_for_phrase(self.corpus, 75, visibility="private_preview")
        self.assertEqual(all_p75["returned_occurrence_count"], 3)
        self.assertEqual(preview_p75["returned_occurrence_count"], 2)
        dup_occ = MutashabihatOccurrence.objects.get(phrase__external_phrase_id=75, is_exact_duplicate=True)
        with self.assertRaises(EditorialWorkflowError):
            confirm_occurrence_relationship(dup_occ, reviewer_id="scholar1", reason="bad", supporting_evidence="ev")

        # Omitted source Phrase 1782 @ 1:1 is surfaced distinctly in get_phrases_for_ayah
        ayah_1_1 = get_phrases_for_ayah(self.corpus, "1:1", visibility="private_preview")
        p1782_entry = next(p for p in ayah_1_1["phrases"] if p["external_phrase_id"] == 1782)
        self.assertTrue(p1782_entry["source_only_omitted_from_occurrences"])
        self.assertEqual(p1782_entry["occurrences_in_ayah"], [])

        # Reverse index uses canonical public identifiers (never DB PKs)
        rev_idx = build_mutashabihat_reverse_index(self.corpus, visibility="private_preview")
        self.assertIn("2:1:2", rev_idx["by_token_location"])
        self.assertEqual(len(rev_idx["by_token_location"]["2:1:2"]), 5)

    def test_04_script_independent_highlighting_and_internal_space_preservation(self):
        p_file, pv_file = self._build_rich_phrases_fixture()
        import_mutashabihat_dataset(
            self.corpus, phrases_path=p_file, phrase_verses_path=pv_file, version_label="v1"
        )

        # Verify exact range text preserves internal-space token 3:1:3 ("إِلۡ يَاسِينَ") without splitting
        exact_qpc = get_exact_range_text(
            self.ayahs["3:1"], 1, 3, script_variant=self.fx["scripts"]["qpc_hafs"]
        )
        self.assertEqual(exact_qpc["token_locations"], ["3:1:1", "3:1:2", "3:1:3"])
        self.assertEqual(exact_qpc["tokens"][2]["text_raw"], "إِلۡ يَاسِينَ")

        # QPC V2 glyph is never treated as canonical copy text or searchable text
        exact_glyph = get_exact_range_text(
            self.ayahs["3:1"], 1, 3, script_variant=self.fx["scripts"]["qpc_v2_glyph"], include_canonical_copy=False
        )
        self.assertFalse(exact_glyph["is_semantic_unicode"])
        self.assertFalse(exact_glyph["is_canonical_copy_text"])
        self.assertFalse(exact_glyph["is_searchable_text"])
        self.assertIsNone(exact_glyph["canonical_copy_text"])

        # Renderer-independent highlight contract resolves identically across all 3 scripts
        hl = build_ayah_highlight_contract(
            self.corpus, "3:1", visibility="private_preview",
            script_codes=("qpc_hafs", "digital_khatt_v2", "qpc_v2_glyph"),
        )
        self.assertEqual(len(hl["highlights"]), 1)
        span = hl["highlights"][0]
        self.assertEqual(span["token_locations"], ["3:1:1", "3:1:2", "3:1:3"])
        self.assertEqual(span["resolved_by_script"]["qpc_hafs"]["token_texts"][2], "إِلۡ يَاسِينَ")
        self.assertEqual(span["resolved_by_script"]["digital_khatt_v2"]["token_texts"][2], "ا\u0655ِلۡ يَاسِينَ")
        self.assertIsNone(span["resolved_by_script"]["qpc_v2_glyph"]["joined_text"])
        self.assertEqual(len(span["resolved_by_script"]["qpc_v2_glyph"]["token_texts"]), 3)

    def test_05_editorial_workflow_partial_approval_and_supersession(self):
        p_file, pv_file = self._build_rich_phrases_fixture()
        import_mutashabihat_dataset(
            self.corpus, phrases_path=p_file, phrase_verses_path=pv_file, version_label="v1"
        )

        p50 = MutashabihatPhrase.objects.get(external_phrase_id=50)
        p50_occs = list(p50.occurrences.order_by("ayah__number_in_corpus", "word_from"))
        self.assertEqual(len(p50_occs), 3)

        # Automated/agent reviewer IDs are strictly forbidden
        for bad_rev in ("", "auto", "coding-agent", "similarity-score", "bot"):
            with self.assertRaises(EditorialWorkflowError):
                confirm_phrase_relationship(p50, reviewer_id=bad_rev, reason="r", supporting_evidence="e")

        # Approve phrase + ONLY 1 occurrence -> partial group (< 2 approved) MUST stay non-public!
        confirm_phrase_relationship(p50, reviewer_id="ustadh-ali", reason="Verified", supporting_evidence="Mushaf 1421H")
        confirm_occurrence_relationship(p50_occs[0], reviewer_id="ustadh-ali", reason="Source occ", supporting_evidence="Mushaf 1421H")
        p50.refresh_from_db()
        self.assertEqual(p50.approved_occurrence_count, 1)
        self.assertFalse(p50.is_public_eligible)
        self.assertEqual(get_occurrences_for_phrase(self.corpus, 50, visibility="public_eligible")["returned_occurrence_count"], 0)

        # Approve 2nd occurrence (leaving 3rd unapproved) -> public-eligible with strictly 2 occurrences!
        confirm_occurrence_relationship(p50_occs[1], reviewer_id="ustadh-ali", reason="2nd occ", supporting_evidence="Mushaf 1421H")
        p50.refresh_from_db()
        self.assertEqual(p50.approved_occurrence_count, 2)
        self.assertTrue(p50.is_public_eligible)
        pub_res = get_occurrences_for_phrase(self.corpus, 50, visibility="public_eligible")
        self.assertEqual(pub_res["returned_occurrence_count"], 2)
        self.assertEqual(get_phrase_counters(p50)["public_eligible_counters"]["occurrences"], 2)

        # Range correction on OOB Phrase 12210 preserves original_source_word_to=6 untouched
        p12210 = MutashabihatPhrase.objects.get(external_phrase_id=12210)
        apply_phrase_source_range_correction(
            p12210, new_word_from=3, new_word_to=5, reviewer_id="ustadh-ali",
            reason="Exclude end marker per ayah[source.key]", supporting_evidence="QUL ayah[1:1]=[3,5]", approve=True,
        )
        p12210.refresh_from_db()
        self.assertEqual((p12210.original_source_word_from, p12210.original_source_word_to), (3, 6))
        self.assertEqual((p12210.source_word_from, p12210.source_word_to), (3, 5))
        self.assertTrue(p12210.source_range_valid)

        # Supersede decision creates r2 pointing supersedes=r1 and marks r1 superseded
        p12210, corr2 = supersede_editorial_decision(
            p12210, new_review_status="deferred", reviewer_id="ustadh-omar",
            reason="Hold for second committee pass", supporting_evidence="Committee log #12",
        )
        hist = get_editorial_history(p12210)
        self.assertEqual(len(hist), 2)
        self.assertEqual(hist[0]["review_status"], "superseded")
        self.assertEqual(hist[1]["revision_number"], 2)
        self.assertEqual(hist[1]["supersedes_revision"], 1)

        # Resolve duplicate, exclude invalid occurrence, include omitted source 1782, defer & reject
        dup = MutashabihatOccurrence.objects.get(phrase__external_phrase_id=75, is_exact_duplicate=True)
        resolve_duplicate_occurrence(dup, reviewer_id="ustadh-ali", reason="Duplicate", supporting_evidence="Raw JSON")
        dup.refresh_from_db()
        self.assertEqual(dup.review_status, "excluded")

        bad4970 = MutashabihatOccurrence.objects.get(phrase__external_phrase_id=4970, ayah=self.ayahs["2:1"])
        exclude_occurrence(bad4970, reviewer_id="ustadh-ali", reason="OOB beyond ayah", supporting_evidence="5 semantic words")
        bad4970.refresh_from_db()
        self.assertEqual(bad4970.review_status, "excluded")

        p1782 = MutashabihatPhrase.objects.get(external_phrase_id=1782)
        added_occ, _ = include_omitted_source_occurrence(
            p1782, reviewer_id="ustadh-ali", reason="Restore documented source", supporting_evidence="QUL source 1:1 [2..3]", approve=True
        )
        self.assertTrue(added_occ.is_editorial_addition)
        self.assertEqual(added_occ.ayah.verse_key, "1:1")

        p876 = MutashabihatPhrase.objects.get(external_phrase_id=876)
        defer_review(p876, reviewer_id="ustadh-ali", reason="Needs scholarly review")
        self.assertEqual(p876.review_status, "deferred")
        reject_relationship(p876, reviewer_id="ustadh-omar", reason="Unrelated", supporting_evidence="Zero lexical overlap")
        self.assertEqual(p876.review_status, "rejected")

        # Validate entire corpus post-editorial workflow
        self.assertEqual(validate_mutashabihat_integrity(self.corpus, version_label="v1")["status"], "PASS")

    def test_06_version_coexistence_frozen_releases_rollback_and_bulk_orm_guards(self):
        p_file1, pv_file1 = self._build_rich_phrases_fixture()
        res_v1 = import_mutashabihat_dataset(
            self.corpus, phrases_path=p_file1, phrase_verses_path=pv_file1, version_label="v1-2024-08-02"
        )
        sv1 = SourceVersion.objects.get(pk=res_v1["source_version_id"])

        # Import v2 with the SAME external_phrase_id=50 -> coexists without overwriting v1!
        tmp_v2 = self.tmp / "v2"
        tmp_v2.mkdir()
        p_file2, pv_file2 = _write_mutashabihat_fixture(
            tmp_v2,
            {
                "50": {
                    "surahs": 2,
                    "ayahs": 2,
                    "count": 2,
                    "source": {"key": "1:1", "from": 1, "to": 3},
                    "ayah": {"1:1": [[1, 3]], "2:1": [[1, 3]]},
                }
            },
        )
        res_v2 = import_mutashabihat_dataset(
            self.corpus,
            phrases_path=p_file2,
            phrase_verses_path=pv_file2,
            version_label="v2-2026-12-01",
            upstream_updated_on=datetime.date(2026, 12, 1),
        )
        sv2 = SourceVersion.objects.get(pk=res_v2["source_version_id"])
        self.assertNotEqual(sv1.id, sv2.id)
        self.assertEqual(MutashabihatPhrase.objects.filter(external_phrase_id=50).count(), 2)

        # Approve Phrase 50 + 2 of its 3 occurrences in v1, then pin & publish Release R1
        p50_v1 = MutashabihatPhrase.objects.get(source_version=sv1, external_phrase_id=50)
        occs_v1 = list(p50_v1.occurrences.order_by("ayah__number_in_corpus", "word_from"))
        confirm_phrase_relationship(p50_v1, reviewer_id="scholar1", reason="r1", supporting_evidence="e1")
        confirm_occurrence_relationship(occs_v1[0], reviewer_id="scholar1", reason="r1", supporting_evidence="e1")
        confirm_occurrence_relationship(occs_v1[1], reviewer_id="scholar1", reason="r1", supporting_evidence="e1")

        r1 = ContentRelease.objects.create(release_id="r1-mut", corpus=self.corpus)
        pin_source_version(r1, sv1)
        pin_mutashabihat_snapshot(r1, sv1, allow_empty=False)
        validate_release(r1, require_public_rights=False, validate_corpus=False)
        approve_release(r1)
        ch = ReleaseChannel.objects.create(code="private-preview-ch", corpus=self.corpus)
        publish_release(r1, channel=ch, actor="owner", validate_corpus=False)

        resolved_r1_before = resolve_release_inputs(r1)
        r1_rels_before = resolved_r1_before["mutashabihat_datasets"][0]["relationships"]
        self.assertEqual(len(r1_rels_before), 1)
        self.assertEqual(r1_rels_before[0]["external_phrase_id"], 50)
        self.assertEqual(r1_rels_before[0]["occurrences_count"], 2)
        self.assertEqual(
            [[o["ayah_key"], o["word_from"], o["word_to"]] for o in r1_rels_before[0]["occurrences"]],
            [["1:1", 1, 2], ["2:1", 1, 2]],
        )

        # Later editorial approval of 3rd occurrence AND rejection of 1st occurrence MUST NOT alter published R1!
        confirm_occurrence_relationship(occs_v1[2], reviewer_id="scholar2", reason="add 3rd", supporting_evidence="e2")
        reject_relationship(occs_v1[0], reviewer_id="scholar2", reason="revoke 1st", supporting_evidence="e3")

        verify_release_reproducibility(r1)
        resolved_r1_after = resolve_release_inputs(r1)
        self.assertEqual(resolved_r1_after, resolved_r1_before)
        self.assertEqual(
            resolved_r1_after["mutashabihat_datasets"][0]["relationships"][0]["occurrences_count"], 2
        )

        # Publish R2 with updated editorial state, then rollback channel AND create restorative release R3
        r2 = ContentRelease.objects.create(release_id="r2-mut", corpus=self.corpus, predecessor=r1)
        pin_source_version(r2, sv1)
        pin_mutashabihat_snapshot(r2, sv1, allow_empty=False)
        validate_release(r2, require_public_rights=False, validate_corpus=False)
        approve_release(r2)
        publish_release(r2, channel=ch, actor="owner", validate_corpus=False)
        r2_rels = resolve_release_inputs(r2)["mutashabihat_datasets"][0]["relationships"]
        self.assertEqual(
            [[o["ayah_key"], o["word_from"], o["word_to"]] for o in r2_rels[0]["occurrences"]],
            [["2:1", 1, 2], ["2:1", 4, 5]],
        )

        rollback_channel(ch, r1, actor="owner", reason="Rollback to R1")
        ch.refresh_from_db()
        self.assertEqual(ch.active_release_id, r1.id)

        r3 = create_restorative_release(r1, "r3-restored-from-r1", predecessor=r2)
        validate_release(r3, require_public_rights=False, validate_corpus=False)
        approve_release(r3)
        publish_release(r3, channel=ch, actor="owner", validate_corpus=False)
        self.assertEqual(
            resolve_release_inputs(r3)["mutashabihat_datasets"],
            resolved_r1_before["mutashabihat_datasets"],
        )

        # Bulk ORM immutability guards across phrases, occurrences, and locked release pins
        with self.assertRaises(ImmutableRecordError):
            MutashabihatPhrase.objects.filter(pk=p50_v1.pk).update(original_source_word_to=99)
        with self.assertRaises(ImmutableRecordError):
            MutashabihatPhrase.objects.filter(pk=p50_v1.pk).update(review_status="approved")
        with self.assertRaises(ImmutableRecordError):
            MutashabihatPhrase.objects.filter(pk=p50_v1.pk).delete()
        with self.assertRaises(ImmutableRecordError):
            MutashabihatOccurrence.objects.filter(pk=occs_v1[0].pk).update(original_word_from=99)
        with self.assertRaises(ImmutableRecordError):
            MutashabihatOccurrence.objects.filter(pk=occs_v1[0].pk).update(review_status="approved")
        with self.assertRaises(ImmutableRecordError):
            MutashabihatOccurrence.objects.filter(pk=occs_v1[0].pk).delete()
        with self.assertRaises(ImmutableRecordError):
            ContentReleaseMutashabihat.objects.filter(release=r1).update(pinned_approved_phrase_count=999)
        with self.assertRaises(ImmutableRecordError):
            ContentReleaseMutashabihat.objects.filter(release=r1).delete()

    def test_07_malformed_fixtures_atomic_rollback(self):
        malformed_cases = [
            # Inverted source range
            {"1": {"surahs": 1, "ayahs": 1, "count": 1, "source": {"key": "1:1", "from": 4, "to": 2}, "ayah": {"1:1": [[1, 2]]}}},
            # Unknown canonical ayah
            {"2": {"surahs": 1, "ayahs": 1, "count": 1, "source": {"key": "999:999", "from": 1, "to": 2}, "ayah": {"1:1": [[1, 2]]}}},
            # Zero / negative word index
            {"3": {"surahs": 1, "ayahs": 1, "count": 1, "source": {"key": "1:1", "from": 0, "to": 2}, "ayah": {"1:1": [[1, 2]]}}},
            # Malformed occurrence tuple length
            {"4": {"surahs": 1, "ayahs": 1, "count": 1, "source": {"key": "1:1", "from": 1, "to": 2}, "ayah": {"1:1": [[1]]}}},
        ]
        for idx, bad_payload in enumerate(malformed_cases):
            d = self.tmp / f"bad_{idx}"
            d.mkdir()
            pf = d / "phrases.json"
            pf.write_text(json.dumps(bad_payload), encoding="utf-8")
            with self.assertRaises(MutashabihatImportError):
                import_mutashabihat_dataset(self.corpus, phrases_path=pf, version_label=f"bad-{idx}")
        self.assertEqual(MutashabihatPhrase.objects.count(), 0)
        self.assertEqual(MutashabihatOccurrence.objects.count(), 0)
        self.assertEqual(SourceImportBatch.objects.count(), 0)

    def test_08_canonical_phrase_search_and_admin_editorial_workflow(self):
        p_file, pv_file = self._build_rich_phrases_fixture()
        import_mutashabihat_dataset(
            self.corpus, phrases_path=p_file, phrase_verses_path=pv_file, version_label="v1"
        )
        sp_res = build_search_profile_version(self.corpus, include_legacy_compat=False)
        spv = self.corpus.search_profile_versions.get(pk=sp_res["profile_version_id"])

        # Canonical phrase search returns reading-order distinct ayahs in private_preview, 0 in public_eligible
        prev_hits = search_ayahs_by_mutashabihat_phrase(self.corpus, 50, visibility="private_preview")
        self.assertEqual([a.verse_key for a in prev_hits], ["1:1", "2:1"])
        pub_hits = search_ayahs_by_mutashabihat_phrase(self.corpus, 50, visibility="public_eligible")
        self.assertEqual(pub_hits, [])

        # Text-to-phrase search via Uthmani folded profile
        txt_hits = search_mutashabihat_phrases_by_text(
            self.corpus, spv, text="دون الله", strategy="folded", visibility="private_preview"
        )
        self.assertIn(50, [x["external_phrase_id"] for x in txt_hits])

        # Source inspection and source occurrence details
        src_det = get_source_occurrence_details(self.corpus, 7060)
        self.assertTrue(src_det["has_source_range_disagreement"])
        self.assertEqual(src_det["source_range_disagreement_kind"], "ayah_entry_extends_right_beyond_source")
        sv_info = inspect_mutashabihat_source_version(
            MutashabihatPhrase.objects.first().source_version
        )
        self.assertFalse(sv_info["rights_cleared"])

        # Django Admin smoke: changelists, detail views, and confirmation-gated editorial action
        User = get_user_model()
        admin_user = User.objects.create_superuser("editor_admin", "editor@example.com", "pw123456!")
        client = Client()
        client.force_login(admin_user)

        r_plist = client.get(reverse("admin:quran_core_mutashabihatphrase_changelist"))
        self.assertEqual(r_plist.status_code, 200)
        r_olist = client.get(reverse("admin:quran_core_mutashabihatoccurrence_changelist"))
        self.assertEqual(r_olist.status_code, 200)

        p50 = MutashabihatPhrase.objects.get(external_phrase_id=50)
        r_pdet = client.get(reverse("admin:quran_core_mutashabihatphrase_change", args=[p50.pk]))
        self.assertEqual(r_pdet.status_code, 200)
        self.assertContains(r_pdet, "Canonical Source Tokens")

        bad_occ = MutashabihatOccurrence.objects.get(phrase__external_phrase_id=4970, ayah=self.ayahs["2:1"])
        r_odet = client.get(reverse("admin:quran_core_mutashabihatoccurrence_change", args=[bad_occ.pk]))
        self.assertEqual(r_odet.status_code, 200)
        self.assertContains(r_odet, "Invalid Range Quarantined")

        # Confirmation step required before action executes
        r_step1 = client.post(
            reverse("admin:quran_core_mutashabihatphrase_changelist"),
            {"action": "action_confirm_phrases", "_selected_action": [str(p50.pk)]},
        )
        self.assertEqual(r_step1.status_code, 200)
        self.assertContains(r_step1, "Editorial Attribution Required")
        p50.refresh_from_db()
        self.assertNotEqual(p50.review_status, "approved")

        # Confirmed submission records EditorialCorrection with reviewer_id="editor_admin"
        r_step2 = client.post(
            reverse("admin:quran_core_mutashabihatphrase_changelist"),
            {
                "action": "action_confirm_phrases",
                "_selected_action": [str(p50.pk)],
                "apply_confirmed": "1",
                "reason": "Verified against 1421H Mushaf",
                "supporting_evidence": "Tokens 1:1:1..1:1:2 confirmed",
            },
            follow=True,
        )
        self.assertEqual(r_step2.status_code, 200)
        p50.refresh_from_db()
        self.assertEqual(p50.review_status, "approved")
        self.assertEqual(p50.reviewed_by, "editor_admin")
        self.assertEqual(
            EditorialCorrection.objects.filter(target_key="phrase:50", reviewer_id="editor_admin").count(), 1
        )

    def test_09_occurrence_range_correction_and_bulk_update_guards(self):
        p_file, pv_file = self._build_rich_phrases_fixture()
        import_mutashabihat_dataset(
            self.corpus, phrases_path=p_file, phrase_verses_path=pv_file, version_label="v1"
        )
        bad4970 = MutashabihatOccurrence.objects.get(phrase__external_phrase_id=4970, ayah=self.ayahs["2:1"])
        self.assertFalse(bad4970.range_valid)

        # Reject invalid out-of-bounds range correction
        with self.assertRaises(MutashabihatIntegrityError):
            apply_occurrence_range_correction(
                bad4970, new_word_from=4, new_word_to=6, reviewer_id="scholar1",
                reason="attempt end marker", supporting_evidence="ev",
            )

        # Apply valid canonical range correction preserving original_word_from/to=[4,7]
        apply_occurrence_range_correction(
            bad4970, new_word_from=4, new_word_to=5, reviewer_id="scholar1",
            reason="Verified canonical range in 2:1", supporting_evidence="Mushaf 1421H", approve=True,
        )
        bad4970.refresh_from_db()
        self.assertTrue(bad4970.range_valid)
        self.assertEqual((bad4970.original_word_from, bad4970.original_word_to), (4, 7))
        self.assertEqual((bad4970.word_from, bad4970.word_to), (4, 5))
        self.assertEqual(bad4970.review_status, "approved")

        # Verify bulk_update guards on both MutashabihatPhrase and MutashabihatOccurrence
        p50 = MutashabihatPhrase.objects.get(external_phrase_id=50)
        p50.review_status = "approved"
        with self.assertRaises(ImmutableRecordError):
            MutashabihatPhrase.objects.bulk_update([p50], ["review_status"])
        bad4970.review_status = "rejected"
        with self.assertRaises(ImmutableRecordError):
            MutashabihatOccurrence.objects.bulk_update([bad4970], ["review_status"])

    def test_10_legacy_comparison_reproduces_frontend_filter(self):
        from verses.models import Phrase as LegacyPhrase
        from verses.models import PhraseOccurrence as LegacyPhraseOccurrence
        from verses.models import Surah as LegacySurah
        from verses.models import Verse as LegacyVerse
        from quran_core.services.mutashabihat_queries import compare_mutashabihat_against_legacy

        p_file, pv_file = self._build_rich_phrases_fixture()
        import_mutashabihat_dataset(
            self.corpus, phrases_path=p_file, phrase_verses_path=pv_file, version_label="v1"
        )
        # Seed minimal legacy verses/phrases matching our fixture's 6 ayahs
        ls1 = LegacySurah.objects.create(id=1, name="الفاتحة", name_without_tashkeel="الفاتحة")
        ls2 = LegacySurah.objects.create(id=2, name="البقرة", name_without_tashkeel="البقرة")
        ls37 = LegacySurah.objects.create(id=37, name="الصافات", name_without_tashkeel="الصافات")
        surah_map = {1: ls1, 2: ls2, 3: ls37}
        lv_map = {}
        for vk, a in self.ayahs.items():
            words = list(
                TokenScriptText.objects.filter(
                    script_variant=self.fx["scripts"]["qpc_hafs"],
                    token__ayah=a,
                    token__token_kind="word",
                ).order_by("token__position_in_ayah").values_list("text_raw", flat=True)
            )
            txt = " ".join(words)
            lv_map[vk] = LegacyVerse.objects.create(
                verse_pk=a.legacy_verse_pk,
                page=1,
                the_quarter=1,
                juz=1,
                surah=surah_map[a.surah.surah_number],
                verse=txt,
                verse_without_tashkeel=txt,
                number_in_surah=a.number_in_surah,
                number_in_quran=a.number_in_corpus,
                is_sajda=False,
            )
        pdata = json.loads(p_file.read_text(encoding="utf-8"))
        for pid_s, pd in pdata.items():
            lp = LegacyPhrase.objects.create(
                phrase_id=int(pid_s),
                surahs_count=pd["surahs"],
                ayahs_count=pd["ayahs"],
                occurrences_count=pd["count"],
                source_verse=lv_map[pd["source"]["key"]],
                source_word_from=pd["source"]["from"],
                source_word_to=pd["source"]["to"],
            )
            for occ_vk, rngs in pd["ayah"].items():
                for wf, wt in rngs:
                    LegacyPhraseOccurrence.objects.create(
                        phrase=lp, verse=lv_map[occ_vk], word_from=wf, word_to=wt
                    )

        comp = compare_mutashabihat_against_legacy(self.corpus, version_label="v1")
        self.assertTrue(comp["legacy_database"]["matches_raw_qul_counts"])
        self.assertEqual(comp["legacy_frontend_highlighting_reproduction"]["total_accounted"], 17)
        self.assertEqual(comp["separated_eligibility_metrics"]["structurally_highlightable_distinct_occurrences"], 15)
        self.assertEqual(comp["separated_eligibility_metrics"]["public_eligible_occurrences"], 0)
