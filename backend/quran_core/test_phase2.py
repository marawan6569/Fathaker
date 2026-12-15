"""Comprehensive Phase 2 test suite for Quran scripts, font compatibility, ayah assembly, search, and releases."""

from __future__ import annotations

import json
import tempfile
from pathlib import Path
from unittest import mock

from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError
from django.core.management import call_command
from django.core.management.base import CommandError
from django.db import IntegrityError, connection
from django.test import Client, TestCase, override_settings
from django.test.utils import CaptureQueriesContext
from django.urls import reverse
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

from verses.models import Surah as LegacySurah
from verses.models import Verse as LegacyVerse

from .exceptions import (
    ImmutableRecordError,
    ReleaseLifecycleError,
    ScriptImportError,
    ScriptIntegrityError,
    SearchProfileError,
    SourceVersionConflictError,
)
from .models import (
    AssetPack,
    Ayah,
    AyahSearchProfile,
    ContentRelease,
    ContentReleaseScriptVariant,
    ContentReleaseSearchProfile,
    QuranCorpus,
    QuranToken,
    ScriptFontCompatibility,
    ScriptVariant,
    SearchProfileVersion,
    SourceVersion,
    Surah,
    TokenScriptText,
)
from .services.ayah_text import (
    assemble_all_ayahs_for_script,
    assemble_ayah_text,
    get_canonical_copy_text,
    resolve_script_variant,
)
from .services.fonts import verify_single_font_compatibility
from .services.importer import import_hafs_foundation
from .services.releases import (
    approve_release,
    create_restorative_release,
    pin_asset_pack,
    pin_script_variant,
    pin_search_profile,
    pin_source_version,
    publish_release,
    resolve_release_inputs,
    validate_release,
    verify_release_reproducibility,
)
from .services.scripts import (
    compare_digital_khatt_ayah_by_ayah,
    import_script_variant,
    validate_script_variant_integrity,
)
from .services.search import (
    activate_search_profile_version,
    build_search_profile_version,
    normalize_uthmani_folded,
    normalize_uthmani_no_tashkeel,
    search_ayahs_legacy_compat,
    search_ayahs_uthmani,
    verify_search_oracle_parity,
)
from .tests import _make_source_version


def _build_synthetic_ttf(path: Path, codepoints: set[int]) -> Path:
    """Create a tiny valid TrueType font covering exactly `codepoints` for deterministic fontTools tests."""
    glyph_order = [".notdef"]
    cmap: dict[int, str] = {}
    for cp in sorted(codepoints):
        gname = f"u{cp:04X}"
        glyph_order.append(gname)
        cmap[cp] = gname

    fb = FontBuilder(1000, isTTF=True)
    fb.setupGlyphOrder(glyph_order)
    fb.setupCharacterMap(cmap)

    pen = TTGlyphPen(None)
    empty_glyph = pen.glyph()
    fb.setupGlyf({g: empty_glyph for g in glyph_order})
    fb.setupHorizontalMetrics({g: (500, 0) for g in glyph_order})
    fb.setupHorizontalHeader(ascent=800, descent=-200)
    fb.setupNameTable({"familyName": "TestQuranFont", "styleName": "Regular"})
    fb.setupOS2()
    fb.setupPost()
    fb.save(str(path))
    return path


def _write_phase2_mini_qul_fixture(root: Path) -> dict[str, Path]:
    """Write a complete 2-surah, 4-ayah, 13-token fixture including Arabic/Unicode edge cases.

    Tokens cover:
    - 1:1 -> 2 semantic words + end marker (with dagger alif ٱلرَّحۡمَٰنِ)
    - 1:2 -> 2 semantic words + end marker (NFD hamza إِيَّاكَ in DK V2, Rub mark ۞)
    - 2:1 -> 3 semantic words + end marker (internal space 'إِلۡ يَاسِينَ', pause sign ۖ, CGJ U+034F in DK V2)
    - 2:2 -> 2 semantic words + end marker (Sajda mark ۩, standalone hamza ء)
    """
    surahs = {
        "1": {
            "id": 1,
            "name": "Al-Fatihah",
            "name_simple": "Al-Fatihah",
            "name_arabic": "الفاتحة",
            "revelation_order": 1,
            "revelation_place": "makkah",
            "verses_count": 2,
            "bismillah_pre": False,
        },
        "2": {
            "id": 2,
            "name": "Al-Baqarah",
            "name_simple": "Al-Baqarah",
            "name_arabic": "البقرة",
            "revelation_order": 2,
            "revelation_place": "madinah",
            "verses_count": 2,
            "bismillah_pre": True,
        },
    }
    ayahs = {
        "1:1": {"id": 1, "surah_number": 1, "ayah_number": 1, "verse_key": "1:1", "words_count": 2},
        "1:2": {"id": 2, "surah_number": 1, "ayah_number": 2, "verse_key": "1:2", "words_count": 2},
        "2:1": {"id": 3, "surah_number": 2, "ayah_number": 1, "verse_key": "2:1", "words_count": 3},
        "2:2": {"id": 4, "surah_number": 2, "ayah_number": 2, "verse_key": "2:2", "words_count": 2},
    }
    # 9 semantic words + 4 end markers = 13 tokens
    base_tokens = [
        (1, 1, 1, 1, "بِسۡمِ", "بِسْمِ", "\ufc41"),
        (2, 1, 1, 2, "ٱلرَّحۡمَٰنِ", "ٱلرَّحْمَٰنِ", "\ufc42"),
        (3, 1, 1, 3, "١", "\u06dd١", "\ufc43"),
        (4, 1, 2, 1, "۞ إِيَّاكَ", "۞إِيَّاكَ", "\ufc44"),
        (5, 1, 2, 2, "نَعۡبُدُ", "نَعْبُدُ", "\ufc45"),
        (6, 1, 2, 3, "٢", "\u06dd٢", "\ufc46"),
        (7, 2, 1, 1, "سَلَٰمٌ", "سَلَٰمٌ", "\ufc47"),
        (8, 2, 1, 2, "إِلۡ يَاسِينَ", "إِلْ يَاسِينَ", "\ufc48"),
        (9, 2, 1, 3, "رَبِّهِمۡۖ", "رَبِّهِمْ\u034f\u0654ۖ", "\ufc49"),
        (10, 2, 1, 4, "١", "\u06dd١", "\ufc4a"),
        (11, 2, 2, 1, "ٱلسَّمَآءِ", "ٱلسَّمَآءِ", "\ufc4b"),
        (12, 2, 2, 2, "وَٱسۡجُدۡ ۩", "وَٱسْجُدْ۩", "\ufc4c"),
        (13, 2, 2, 3, "٢", "\u06dd٢", "\ufc4d"),
    ]

    qpc_hafs = {}
    dk_v2 = {}
    qpc_v2 = {}
    for gid, s, a, w, t_hafs, t_dk, t_pua in base_tokens:
        loc = f"{s}:{a}:{w}"
        qpc_hafs[loc] = {"id": gid, "surah": str(s), "ayah": str(a), "word": str(w), "location": loc, "text": t_hafs}
        dk_v2[loc] = {"id": gid, "surah": str(s), "ayah": str(a), "word": str(w), "location": loc, "text": t_dk}
        qpc_v2[loc] = {"id": gid, "surah": str(s), "ayah": str(a), "word": str(w), "location": loc, "text": t_pua}

    dk_aba = {
        "1:1": {"id": 1, "verse_key": "1:1", "surah": 1, "ayah": 1, "text": "بِسْمِ ٱلرَّحْمَٰنِ \u06dd١"},
        "1:2": {"id": 2, "verse_key": "1:2", "surah": 1, "ayah": 2, "text": "۞ إِيَّاكَ  نَعْبُدُ \u06dd٢"},
        "2:1": {"id": 3, "verse_key": "2:1", "surah": 2, "ayah": 1, "text": "سَلَٰمٌ  إِلْ يَاسِينَ رَبِّهِمْ\u034f\u0654ۖ \u06dd١"},
        "2:2": {"id": 4, "verse_key": "2:2", "surah": 2, "ayah": 2, "text": "ٱلسَّمَآءِ وَٱسْجُدْ۩ \u06dd٢"},
    }

    juz = {"1": {"juz_number": 1, "first_verse_key": "1:1", "last_verse_key": "2:2", "verses_count": 4}}
    hizb = {"1": {"hizb_number": 1, "first_verse_key": "1:1", "last_verse_key": "2:2", "verses_count": 4}}
    rub = {"1": {"rub_number": 1, "first_verse_key": "1:1", "last_verse_key": "2:2", "verses_count": 4}}
    manzil = {"1": {"manzil_number": 1, "first_verse_key": "1:1", "last_verse_key": "2:2", "verses_count": 4}}
    ruku = {
        "1": {
            "ruku_number": 1,
            "surah_ruku_number": 1,
            "first_verse_key": "1:1",
            "last_verse_key": "2:2",
            "verses_count": 4,
        }
    }
    sajda = {"1": {"sajdah_number": 1, "verse_key": "2:2", "sajdah_type": "recommended"}}

    files = {
        "quran-metadata-surah-name.json": surahs,
        "quran-metadata-ayah.json": ayahs,
        "qpc-hafs-word-by-word.json": qpc_hafs,
        "digital-khatt-v2.json": dk_v2,
        "qpc-v2.json": qpc_v2,
        "digital-khatt-v2-ayah.json": dk_aba,
        "quran-metadata-juz.json": juz,
        "quran-metadata-hizb.json": hizb,
        "quran-metadata-rub.json": rub,
        "quran-metadata-manzil.json": manzil,
        "quran-metadata-ruku.json": ruku,
        "quran-metadata-sajda.json": sajda,
    }
    written: dict[str, Path] = {}
    for fname, payload in files.items():
        p = root / fname
        p.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        written[fname] = p
    return written


class Phase2ModelsAndImmutabilityTests(TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.root = Path(self.tmpdir.name)
        self.files = _write_phase2_mini_qul_fixture(self.root)
        import_hafs_foundation(self.root, strict_expected_counts=False)
        self.corpus = QuranCorpus.objects.get(code="hafs-asim-kufi")

    def tearDown(self):
        self.tmpdir.cleanup()

    def test_script_variant_version_coexistence_and_pua_constraints(self):
        sv1 = _make_source_version("qul-script-test", "v1", "1" * 64, resource_kind="quran_script")
        sv2 = _make_source_version("qul-script-test", "v2", "2" * 64, resource_kind="quran_script")

        s1 = ScriptVariant.objects.create(
            corpus=self.corpus,
            code="qpc_hafs",
            version="v1",
            source_version=sv1,
            display_name="QPC Hafs v1",
            encoding_kind="unicode",
            unicode_policy="preserve_raw",
            is_canonical_copy_text=True,
            is_searchable_text=True,
            is_active=False,
        )
        s2 = ScriptVariant.objects.create(
            corpus=self.corpus,
            code="qpc_hafs",
            version="v2",
            source_version=sv2,
            display_name="QPC Hafs v2",
            encoding_kind="unicode",
            unicode_policy="preserve_raw",
            is_canonical_copy_text=True,
            is_searchable_text=True,
            is_active=True,
        )
        self.assertEqual(ScriptVariant.objects.filter(corpus=self.corpus, code="qpc_hafs").count(), 2)
        self.assertNotEqual(s1.pk, s2.pk)

        # PUA script cannot be copyable or searchable
        pua_sv = _make_source_version("qul-pua-test", "v1", "3" * 64, resource_kind="quran_script")
        with self.assertRaises(ValidationError):
            ScriptVariant.objects.create(
                corpus=self.corpus,
                code="qpc_v2_glyph",
                version="v1",
                source_version=pua_sv,
                display_name="PUA Invalid",
                encoding_kind="pua_glyph",
                unicode_policy="pua_page_bound",
                is_canonical_copy_text=True,
                is_searchable_text=False,
            )

        # Unresolved rights cannot be distribution_eligible=True
        with self.assertRaises(ValidationError):
            ScriptVariant.objects.create(
                corpus=self.corpus,
                code="digital_khatt_v2",
                version="v1",
                source_version=pua_sv,
                display_name="Unresolved Dist",
                encoding_kind="unicode",
                unicode_policy="preserve_raw_dk_nfd",
                distribution_eligible=True,
            )

    def test_token_script_text_cross_corpus_and_truncation_blocked(self):
        r1 = import_script_variant("qpc_hafs", qul_root=self.root, strict_expected_counts=False)
        self.assertEqual(r1["status"], "PASS")
        variant = ScriptVariant.objects.get(pk=r1["script_variant_id"])

        other_corpus = QuranCorpus.objects.create(
            code="warsh-test",
            name_arabic="ورش",
            name_english="Warsh Test",
            riwayah="warsh-an-nafi",
            counting_tradition="madani",
            expected_surah_count=1,
            expected_ayah_count=1,
            expected_token_count=2,
            expected_semantic_word_count=1,
            is_default=False,
        )
        sv_other = _make_source_version("qul-warsh", "v1", "9" * 64)
        other_surah = Surah.objects.create(
            corpus=other_corpus,
            surah_number=1,
            name_arabic="الفاتحة",
            name_without_tashkeel="الفاتحة",
            name_simple="Al-Fatihah",
            name_transliterated="Al-Fatihah",
            revelation_place="makkah",
            revelation_order=1,
            verses_count=1,
            bismillah_pre=False,
            source_version=sv_other,
        )
        other_ayah = Ayah.objects.create(
            corpus=other_corpus,
            surah=other_surah,
            number_in_surah=1,
            number_in_corpus=1,
            verse_key="1:1",
            semantic_words_count=1,
            juz_number=1,
            hizb_number=1,
            rub_number=1,
            manzil_number=1,
            ruku_number=1,
            source_version=sv_other,
        )
        other_tok = QuranToken.objects.create(
            corpus=other_corpus,
            ayah=other_ayah,
            global_token_index=1,
            position_in_ayah=1,
            location="1:1:1",
            token_kind="word",
            source_version=sv_other,
        )

        # Cross-corpus TokenScriptText blocked
        with self.assertRaises(ValidationError):
            TokenScriptText.objects.create(script_variant=variant, token=other_tok, text_raw="بِسۡمِ")

        # Over-length text_raw blocked (no silent truncation)
        sv_staged = _make_source_version("qul-staged", "v1", "8" * 64, resource_kind="quran_script")
        staged_variant = ScriptVariant.objects.create(
            corpus=self.corpus,
            code="uthmani",
            version="v-staged",
            source_version=sv_staged,
            display_name="Staged",
            encoding_kind="unicode",
            unicode_policy="preserve_raw",
        )
        tok1 = QuranToken.objects.filter(corpus=self.corpus).first()
        with self.assertRaises(ValidationError):
            TokenScriptText.objects.create(script_variant=staged_variant, token=tok1, text_raw="ا" * 65)

    def test_validated_script_and_search_profile_bulk_immutability(self):
        r1 = import_script_variant("qpc_hafs", qul_root=self.root, strict_expected_counts=False)
        variant = ScriptVariant.objects.get(pk=r1["script_variant_id"])
        tst = TokenScriptText.objects.filter(script_variant=variant).first()

        # Single-row and bulk mutations/deletes blocked on validated ScriptVariant & TokenScriptText
        variant.content_sha256 = "0" * 64
        with self.assertRaises(ImmutableRecordError):
            variant.save()
        with self.assertRaises(ImmutableRecordError):
            variant.delete()
        with self.assertRaises(ImmutableRecordError):
            ScriptVariant.objects.filter(pk=variant.pk).update(content_sha256="0" * 64)
        with self.assertRaises(ImmutableRecordError):
            ScriptVariant.objects.filter(pk=variant.pk).delete()

        tst.text_raw = "MUTATED"
        with self.assertRaises(ImmutableRecordError):
            tst.save()
        with self.assertRaises(ImmutableRecordError):
            tst.delete()
        with self.assertRaises(ImmutableRecordError):
            TokenScriptText.objects.filter(pk=tst.pk).update(text_raw="MUTATED")
        with self.assertRaises(ImmutableRecordError):
            TokenScriptText.objects.filter(pk=tst.pk).delete()

        # Build SearchProfileVersion and confirm immutability guards
        sp_rep = build_search_profile_version(self.corpus, include_legacy_compat=False)
        spv = SearchProfileVersion.objects.get(pk=sp_rep["profile_version_id"])
        asp = AyahSearchProfile.objects.filter(profile_version=spv).first()

        with self.assertRaises(ImmutableRecordError):
            SearchProfileVersion.objects.filter(pk=spv.pk).update(profile_sha256="0" * 64)
        with self.assertRaises(ImmutableRecordError):
            SearchProfileVersion.objects.filter(pk=spv.pk).delete()
        with self.assertRaises(ImmutableRecordError):
            AyahSearchProfile.objects.filter(pk=asp.pk).update(uthmani_folded="MUTATED")
        with self.assertRaises(ImmutableRecordError):
            AyahSearchProfile.objects.filter(pk=asp.pk).delete()


class Phase2ScriptIngestionAndAssemblyTests(TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.root = Path(self.tmpdir.name)
        self.files = _write_phase2_mini_qul_fixture(self.root)
        import_hafs_foundation(self.root, strict_expected_counts=False)
        self.corpus = QuranCorpus.objects.get(code="hafs-asim-kufi")

    def tearDown(self):
        self.tmpdir.cleanup()

    def test_exact_unicode_preservation_idempotency_version_coexistence_and_rollback(self):
        r_hafs = import_script_variant("qpc_hafs", qul_root=self.root, strict_expected_counts=False)
        r_dk = import_script_variant("digital_khatt_v2", qul_root=self.root, strict_expected_counts=False)
        r_pua = import_script_variant("qpc_v2_glyph", qul_root=self.root, strict_expected_counts=False)

        self.assertEqual(r_hafs["action"], "imported")
        self.assertEqual(r_dk["action"], "imported")
        self.assertEqual(r_pua["action"], "imported")

        # Repeat import is strictly idempotent with zero duplicates
        r_hafs_repeat = import_script_variant("qpc_hafs", qul_root=self.root, strict_expected_counts=False)
        self.assertEqual(r_hafs_repeat["action"], "noop_idempotent")
        self.assertEqual(TokenScriptText.objects.filter(script_variant_id=r_hafs["script_variant_id"]).count(), 13)

        # Verify exact NFD hamza & CGJ & internal space preservation in DK V2
        dk_sv = ScriptVariant.objects.get(pk=r_dk["script_variant_id"])
        tok_1_2_1 = TokenScriptText.objects.get(script_variant=dk_sv, token__location="1:2:1")
        self.assertEqual(tok_1_2_1.text_raw, "۞إِيَّاكَ")
        self.assertIn("\u0627\u0655", tok_1_2_1.text_raw)  # NFD hamza below preserved verbatim!
        tok_2_1_2 = TokenScriptText.objects.get(script_variant=dk_sv, token__location="2:1:2")
        self.assertEqual(tok_2_1_2.text_raw, "إِلْ يَاسِينَ")  # Internal space preserved as single token!
        tok_2_1_3 = TokenScriptText.objects.get(script_variant=dk_sv, token__location="2:1:3")
        self.assertIn("\u034f\u0654", tok_2_1_3.text_raw)  # CGJ + hamza above preserved verbatim!

        # Verify DK ayah-by-ayah comparison classifies whitespace/rub diffs cleanly
        dk_comp = compare_digital_khatt_ayah_by_ayah(dk_sv, self.files["digital-khatt-v2-ayah.json"])
        self.assertEqual(dk_comp["status"], "PASS")
        self.assertEqual(dk_comp["exact_byte_identical"], 2)
        self.assertEqual(dk_comp["extra_double_space_only"], 1)
        self.assertEqual(dk_comp["rub_separator_and_double_space"], 1)

        # Import a genuinely new version of qpc_hafs -> earlier version stays untouched!
        v2_file = self.root / "qpc-hafs-v2.json"
        v2_payload = json.loads(self.files["qpc-hafs-word-by-word.json"].read_text("utf-8"))
        v2_payload["1:1:1"]["text"] = "بِسْمِ"  # subtle sukun change in v2
        v2_file.write_text(json.dumps(v2_payload, ensure_ascii=False), encoding="utf-8")

        r_hafs_v2 = import_script_variant(
            "qpc_hafs",
            source_file=v2_file,
            version_label="qul-2026-01-01",
            strict_expected_counts=False,
        )
        self.assertEqual(r_hafs_v2["action"], "imported")
        self.assertEqual(ScriptVariant.objects.filter(corpus=self.corpus, code="qpc_hafs").count(), 2)
        # v1 token untouched!
        v1_tok = TokenScriptText.objects.get(
            script_variant_id=r_hafs["script_variant_id"], token__location="1:1:1"
        )
        v2_tok = TokenScriptText.objects.get(
            script_variant_id=r_hafs_v2["script_variant_id"], token__location="1:1:1"
        )
        self.assertEqual(v1_tok.text_raw, "بِسۡمِ")
        self.assertEqual(v2_tok.text_raw, "بِسْمِ")

        # Failed import rolls back atomically (missing token)
        bad_file = self.root / "qpc-hafs-bad.json"
        bad_payload = json.loads(self.files["qpc-hafs-word-by-word.json"].read_text("utf-8"))
        del bad_payload["2:2:3"]
        bad_file.write_text(json.dumps(bad_payload, ensure_ascii=False), encoding="utf-8")
        count_before = ScriptVariant.objects.count()
        with self.assertRaises(ScriptImportError):
            import_script_variant(
                "qpc_hafs",
                source_file=bad_file,
                version_label="qul-bad",
                strict_expected_counts=False,
            )
        self.assertEqual(ScriptVariant.objects.count(), count_before)

    def test_ayah_assembly_pua_isolation_and_fallback_policy(self):
        r_hafs = import_script_variant("qpc_hafs", qul_root=self.root, strict_expected_counts=False)
        r_dk = import_script_variant("digital_khatt_v2", qul_root=self.root, strict_expected_counts=False)
        r_pua = import_script_variant("qpc_v2_glyph", qul_root=self.root, strict_expected_counts=False)

        sv_hafs = ScriptVariant.objects.get(pk=r_hafs["script_variant_id"])
        sv_dk = ScriptVariant.objects.get(pk=r_dk["script_variant_id"])
        sv_pua = ScriptVariant.objects.get(pk=r_pua["script_variant_id"])

        ayah_2_1 = Ayah.objects.get(corpus=self.corpus, verse_key="2:1")
        asm_hafs = assemble_ayah_text(ayah_2_1, sv_hafs)
        self.assertEqual(asm_hafs.semantic_words_text, "سَلَٰمٌ إِلۡ يَاسِينَ رَبِّهِمۡۖ")
        self.assertEqual(asm_hafs.end_marker_text, "١")
        self.assertEqual(asm_hafs.display_text_with_end_marker, "سَلَٰمٌ إِلۡ يَاسِينَ رَبِّهِمۡۖ ١")
        self.assertTrue(asm_hafs.has_internal_space_token)
        self.assertIn("\u06d6", asm_hafs.pause_marks_present)

        asm_dk = assemble_ayah_text(ayah_2_1, sv_dk)
        self.assertEqual(asm_dk.end_marker_text, "\u06dd١")
        self.assertEqual(asm_dk.semantic_word_count, 3)

        # PUA assembly never exposes PUA codes as canonical copy text by default
        asm_pua = assemble_ayah_text(ayah_2_1, sv_pua)
        self.assertTrue(asm_pua.is_pua)
        self.assertIsNone(asm_pua.canonical_copy_text)
        with self.assertRaises(ScriptIntegrityError):
            get_canonical_copy_text(ayah_2_1, script_variant=sv_pua, allow_pua_fallback=False)

        copy_txt, copy_src = get_canonical_copy_text(ayah_2_1, script_variant=sv_pua, allow_pua_fallback=True)
        self.assertEqual(copy_txt, asm_hafs.semantic_words_text)
        self.assertTrue(copy_src.startswith("qpc_hafs@"))

        # Explicit fallback refused by default when script missing
        with self.assertRaises(ScriptIntegrityError):
            resolve_script_variant(self.corpus, "uthmani")
        resolved, used_fb = resolve_script_variant(self.corpus, "uthmani", fallback_script_code="qpc_hafs")
        self.assertTrue(used_fb)
        self.assertEqual(resolved.pk, sv_hafs.pk)

        # Bulk assembly covers all 4 ayahs and contains ZERO BMP PUA (E000..F8FF) or Presentation Forms-A (FB50..FDFF)
        all_asm = assemble_all_ayahs_for_script(sv_pua, include_canonical_copy_for_glyph=True)
        self.assertEqual(len(all_asm), 4)
        self.assertTrue(
            all(
                a.canonical_copy_text
                and not any(
                    (0xE000 <= ord(c) <= 0xF8FF) or (0xFB50 <= ord(c) <= 0xFDFF)
                    for c in a.canonical_copy_text
                )
                for a in all_asm
            )
        )


class Phase2FontCompatibilityTests(TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.root = Path(self.tmpdir.name)
        _write_phase2_mini_qul_fixture(self.root)
        import_hafs_foundation(self.root, strict_expected_counts=False)
        self.corpus = QuranCorpus.objects.get(code="hafs-asim-kufi")
        self.sv_hafs = ScriptVariant.objects.get(
            pk=import_script_variant("qpc_hafs", qul_root=self.root, strict_expected_counts=False)["script_variant_id"]
        )
        self.sv_dk = ScriptVariant.objects.get(
            pk=import_script_variant("digital_khatt_v2", qul_root=self.root, strict_expected_counts=False)["script_variant_id"]
        )
        self.sv_pua = ScriptVariant.objects.get(
            pk=import_script_variant("qpc_v2_glyph", qul_root=self.root, strict_expected_counts=False)["script_variant_id"]
        )

    def tearDown(self):
        self.tmpdir.cleanup()

    def test_fonttools_positive_and_negative_compatibility_and_rights_separation(self):
        hafs_cps = {
            ord(ch)
            for txt in TokenScriptText.objects.filter(script_variant=self.sv_hafs).values_list("text_raw", flat=True)
            for ch in txt
        }
        hafs_ttf = _build_synthetic_ttf(self.root / "hafs.ttf", hafs_cps)
        # Font missing U+034F & U+0655 -> incompatible with DK V2!
        font_sv_cleared = _make_source_version(
            "font-hafs-test",
            "v22",
            "a" * 64,
            resource_kind="font_binary",
            rights_status="cleared_with_attribution",
            rights_cleared=True,
            license_evidence="Embedded OFL 1.1",
        )
        pack_hafs = AssetPack.objects.create(
            code="font-qpc-hafs-uthmanic",
            version="22.0.0",
            pack_tier="tier1_essential",
            asset_kind="font_binary",
            manifest_sha256="b" * 64,
            source_version=font_sv_cleared,
            distribution_approved=True,
        )

        # Positive: qpc_hafs x hafs.ttf -> 0 missing, shaping_verified=False, distribution_eligible=False (script unresolved)
        pos = verify_single_font_compatibility(self.sv_hafs, pack_hafs, hafs_ttf, record=True)
        self.assertEqual(pos["compatibility_status"], "compatible")
        self.assertTrue(pos["cmap_coverage_passed"])
        self.assertEqual(pos["missing_codepoints_count"], 0)
        self.assertFalse(pos["shaping_verified"])
        self.assertFalse(pos["distribution_eligible"])  # script rights still unresolved!

        # Negative 1: digital_khatt_v2 x hafs.ttf -> missing U+034F, U+0655, U+06DD!
        neg_dk = verify_single_font_compatibility(self.sv_dk, pack_hafs, hafs_ttf, record=True)
        self.assertEqual(neg_dk["compatibility_status"], "incompatible")
        self.assertFalse(neg_dk["cmap_coverage_passed"])
        self.assertGreater(neg_dk["missing_codepoints_count"], 0)
        self.assertIn("U+034F", neg_dk["missing_codepoints"])
        self.assertFalse(neg_dk["distribution_eligible"])

        # Negative 2: qpc_v2_glyph x hafs.ttf -> missing PUA codepoints!
        neg_pua = verify_single_font_compatibility(self.sv_pua, pack_hafs, hafs_ttf, record=True)
        self.assertEqual(neg_pua["compatibility_status"], "incompatible")
        self.assertGreater(neg_pua["missing_codepoints_count"], 0)

        # Constraint check: cannot force compatible when missing_codepoints_count > 0
        with self.assertRaises(IntegrityError):
            ScriptFontCompatibility.objects.create(
                script_variant=self.sv_pua,
                font_pack=AssetPack.objects.create(
                    code="font-other",
                    version="1.0",
                    pack_tier="tier3_optional",
                    asset_kind="font_binary",
                    manifest_sha256="c" * 64,
                    source_version=font_sv_cleared,
                    distribution_approved=False,
                ),
                compatibility_status="compatible",
                cmap_coverage_passed=True,
                missing_codepoints_count=2,
            )


class Phase2SearchProfilesAndParityTests(TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.root = Path(self.tmpdir.name)
        _write_phase2_mini_qul_fixture(self.root)
        import_hafs_foundation(self.root, strict_expected_counts=False)
        self.corpus = QuranCorpus.objects.get(code="hafs-asim-kufi")
        self.sv_hafs = ScriptVariant.objects.get(
            pk=import_script_variant("qpc_hafs", qul_root=self.root, strict_expected_counts=False)["script_variant_id"]
        )
        self.sv_pua = ScriptVariant.objects.get(
            pk=import_script_variant("qpc_v2_glyph", qul_root=self.root, strict_expected_counts=False)["script_variant_id"]
        )
        # Seed matching legacy Surahs & Verses for legacy parity testing
        ls1 = LegacySurah.objects.create(id=1, name="الفَاتِحَة", name_without_tashkeel="الفاتحة")
        ls2 = LegacySurah.objects.create(id=2, name="البَقَرَة", name_without_tashkeel="البقرة")
        LegacyVerse.objects.create(
            id=1, verse_pk="S1V1", page=1, the_quarter=1, juz=1, surah=ls1,
            verse="بِسْمِ الرَّحْمَـٰنِ", verse_without_tashkeel="بسم الرحمن",
            number_in_surah=1, number_in_quran=1, is_sajda=False,
        )
        LegacyVerse.objects.create(
            id=2, verse_pk="S1V2", page=1, the_quarter=1, juz=1, surah=ls1,
            verse="إِيَّاكَ نَعْبُدُ", verse_without_tashkeel="إياك نعبد",
            number_in_surah=2, number_in_quran=2, is_sajda=False,
        )
        LegacyVerse.objects.create(
            id=3, verse_pk="S2V1", page=2, the_quarter=1, juz=1, surah=ls2,
            verse="سَلَامٌ عَلَىٰ إِلْ يَاسِينَ", verse_without_tashkeel="سلام على إل ياسين",
            number_in_surah=1, number_in_quran=3, is_sajda=False,
        )
        LegacyVerse.objects.create(
            id=4, verse_pk="S2V2", page=2, the_quarter=1, juz=1, surah=ls2,
            verse="السَّمَاءِ وَاسْجُدْ", verse_without_tashkeel="السماء واسجد",
            number_in_surah=2, number_in_quran=4, is_sajda=True,
        )

    def tearDown(self):
        self.tmpdir.cleanup()

    def test_search_profile_build_versioning_pua_rejection_and_unicode_edge_cases(self):
        # PUA script cannot power search profiles
        with self.assertRaises(SearchProfileError):
            build_search_profile_version(self.corpus, script_variant=self.sv_pua)

        r_v1 = build_search_profile_version(
            self.corpus,
            script_variant=self.sv_hafs,
            algorithm_version="norm-v1",
            include_legacy_compat=True,
        )
        self.assertEqual(r_v1["action"], "built")
        self.assertEqual(r_v1["ayah_count"], 4)

        # Idempotent repeat build
        r_v1_repeat = build_search_profile_version(
            self.corpus,
            script_variant=self.sv_hafs,
            algorithm_version="norm-v1",
            include_legacy_compat=True,
        )
        self.assertEqual(r_v1_repeat["action"], "noop_idempotent")
        self.assertEqual(r_v1_repeat["profile_sha256"], r_v1["profile_sha256"])

        # Algorithm v2 coexists alongside v1 with distinct digest
        r_v2 = build_search_profile_version(
            self.corpus,
            script_variant=self.sv_hafs,
            algorithm_version="norm-v2",
            include_legacy_compat=True,
        )
        self.assertEqual(r_v2["action"], "built")
        self.assertNotEqual(r_v2["profile_sha256"], r_v1["profile_sha256"])
        self.assertEqual(SearchProfileVersion.objects.filter(corpus=self.corpus).count(), 2)

        spv1 = SearchProfileVersion.objects.get(pk=r_v1["profile_version_id"])
        spv2 = SearchProfileVersion.objects.get(pk=r_v2["profile_version_id"])

        # Uthmani search handles dagger alif, NFD hamza query, internal space, Rub/Sajda/pause marks
        self.assertEqual([a.verse_key for a in search_ayahs_uthmani(spv1, text="الرحمن")], ["1:1"])
        self.assertEqual([a.verse_key for a in search_ayahs_uthmani(spv1, text="إِيَّاكَ")], ["1:2"])
        self.assertEqual([a.verse_key for a in search_ayahs_uthmani(spv1, text="اياك")], ["1:2"])
        self.assertEqual([a.verse_key for a in search_ayahs_uthmani(spv1, text="ال ياسين")], ["2:1"])
        self.assertEqual([a.verse_key for a in search_ayahs_uthmani(spv1, text="ربهم")], ["2:1"])
        self.assertEqual([a.verse_key for a in search_ayahs_uthmani(spv1, text="واسجد")], ["2:2"])

        # norm-v1 keeps standalone hamza (ء), norm-v2 strips standalone hamza
        self.assertIn("ء", normalize_uthmani_folded("ٱلسَّمَآءِ", algorithm_version="norm-v1"))
        self.assertNotIn("ء", normalize_uthmani_folded("ٱلسَّمَآءِ", algorithm_version="norm-v2"))
        self.assertEqual([a.verse_key for a in search_ayahs_uthmani(spv2, text="السما")], ["2:2"])

        # Authoritative display TokenScriptText was NEVER modified by search normalization
        self.assertEqual(
            TokenScriptText.objects.get(script_variant=self.sv_hafs, token__location="1:2:1").text_raw,
            "۞ إِيَّاكَ",
        )

        # Mini oracle parity test (contains, prefix, suffix, surah, range, page, empty)
        oracle_cases = [
            {"label": "contains", "query": {"text": "الرحمن", "mode": "contains"}, "ids": [1]},
            {"label": "prefix", "query": {"text": "إياك", "mode": "prefix"}, "ids": [2]},
            {"label": "suffix", "query": {"text": "واسجد", "mode": "suffix"}, "ids": [4]},
            {"label": "surah", "query": {"text": "ياسين", "mode": "contains", "surah": 2}, "ids": [3]},
            {"label": "range", "query": {"text": "", "mode": "contains", "range": [3, 1]}, "ids": [1, 2, 3]},
            {"label": "page", "query": {"text": "", "mode": "contains", "page": 2}, "ids": [3, 4]},
            {"label": "boundary", "query": {"text": "", "mode": "contains"}, "ids": []},
        ]
        oracle_path = self.root / "mini_oracle.json"
        oracle_path.write_text(json.dumps(oracle_cases, ensure_ascii=False), encoding="utf-8")
        parity = verify_search_oracle_parity(spv1, oracle_path)
        self.assertEqual(parity["status"], "PASS")
        self.assertEqual(parity["total_passed"], len(oracle_cases))
        self.assertEqual(parity["client_worker_mirror_parity"]["passed"], len(oracle_cases))


class Phase2ReleasePinningAdminAndSafetyTests(TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.root = Path(self.tmpdir.name)
        _write_phase2_mini_qul_fixture(self.root)
        import_hafs_foundation(self.root, strict_expected_counts=False)
        self.corpus = QuranCorpus.objects.get(code="hafs-asim-kufi")
        self.sv_hafs = ScriptVariant.objects.get(
            pk=import_script_variant("qpc_hafs", qul_root=self.root, strict_expected_counts=False)["script_variant_id"]
        )
        self.spv1 = SearchProfileVersion.objects.get(
            pk=build_search_profile_version(
                self.corpus, script_variant=self.sv_hafs, include_legacy_compat=False
            )["profile_version_id"]
        )

    def tearDown(self):
        self.tmpdir.cleanup()

    def test_release_pins_isolate_script_font_and_search_changes_and_enforce_public_gate(self):
        hafs_cps = {
            ord(ch)
            for txt in TokenScriptText.objects.filter(script_variant=self.sv_hafs).values_list("text_raw", flat=True)
            for ch in txt
        }
        hafs_ttf = _build_synthetic_ttf(self.root / "hafs.ttf", hafs_cps)
        font_sv = _make_source_version(
            "font-hafs-rel",
            "v22",
            "e" * 64,
            resource_kind="font_binary",
            rights_status="cleared_with_attribution",
            rights_cleared=True,
            license_evidence="OFL 1.1",
        )
        font_pack = AssetPack.objects.create(
            code="font-qpc-hafs-uthmanic",
            version="22.0.0",
            pack_tier="tier1_essential",
            asset_kind="font_binary",
            manifest_sha256="f" * 64,
            source_version=font_sv,
            distribution_approved=True,
        )
        verify_single_font_compatibility(self.sv_hafs, font_pack, hafs_ttf, record=True)

        rel = ContentRelease.objects.create(release_id="phase2-r1", corpus=self.corpus)
        pin_source_version(rel, self.sv_hafs.source_version)
        pin_asset_pack(rel, font_pack)
        pin_script_variant(rel, self.sv_hafs)
        pin_search_profile(rel, self.spv1)

        # Public rights gate MUST block unresolved script_variant!
        with self.assertRaises(ReleaseLifecycleError):
            validate_release(rel, require_public_rights=True, strict_corpus_counts=False)

        # Private/staging release publishes cleanly
        validate_release(rel, require_public_rights=False, strict_corpus_counts=False)
        approve_release(rel)
        publish_release(rel, require_public_rights=False, strict_corpus_counts=False)
        resolved_before = resolve_release_inputs(rel)
        self.assertEqual(len(resolved_before["script_variants"]), 1)
        self.assertEqual(len(resolved_before["script_variants"][0]["compatible_fonts"]), 1)
        self.assertEqual(len(resolved_before["search_profiles"]), 1)

        # Attempt to mutate pinned compatibility or bulk-delete pins -> blocked!
        compat = ScriptFontCompatibility.objects.get(script_variant=self.sv_hafs, font_pack=font_pack)
        with self.assertRaises(ImmutableRecordError):
            ScriptFontCompatibility.objects.filter(pk=compat.pk).update(compatibility_status="incompatible")
        with self.assertRaises(ImmutableRecordError):
            ContentReleaseScriptVariant.objects.filter(release=rel).delete()
        with self.assertRaises(ImmutableRecordError):
            ContentReleaseSearchProfile.objects.filter(release=rel).delete()

        # Importing a v2 script and v2 search profile does NOT alter rel's resolved inputs or manifest
        build_search_profile_version(
            self.corpus, script_variant=self.sv_hafs, algorithm_version="norm-v2", include_legacy_compat=False
        )
        resolved_after = resolve_release_inputs(rel)
        self.assertEqual(resolved_after, resolved_before)
        self.assertEqual(verify_release_reproducibility(rel)["manifest_sha256"], rel.manifest_sha256)

        # Restorative release reproduces identical manifest SHA-256
        restored = create_restorative_release(rel, "phase2-r2-restore")
        validate_release(restored, require_public_rights=False, strict_corpus_counts=False)
        approve_release(restored)
        publish_release(restored, require_public_rights=False, strict_corpus_counts=False)
        self.assertEqual(restored.manifest_sha256, rel.manifest_sha256)

    def test_phase2_admin_views_bounded_queries_and_command_db_safety(self):
        User = get_user_model()
        admin_user = User.objects.create_superuser("p2_admin", "p2@example.invalid", "Pass!12345")
        client = Client(HTTP_HOST="127.0.0.1")
        client.force_login(admin_user)

        for model_name in [
            "scriptvariant",
            "scriptfontcompatibility",
            "tokenscripttext",
            "searchprofileversion",
            "ayahsearchprofile",
        ]:
            url = reverse(f"admin:quran_core_{model_name}_changelist")
            with CaptureQueriesContext(connection) as ctx:
                resp = client.get(url)
            self.assertEqual(resp.status_code, 200, f"Admin changelist {model_name} failed")
            self.assertLessEqual(len(ctx), 12, f"Admin changelist {model_name} ran {len(ctx)} queries")

        # Ayah and QuranToken change views render side-by-side script comparison cleanly
        ayah = Ayah.objects.get(corpus=self.corpus, verse_key="2:1")
        token = QuranToken.objects.get(corpus=self.corpus, location="2:1:2")
        for obj_url in [
            reverse("admin:quran_core_ayah_change", args=[ayah.pk]),
            reverse("admin:quran_core_qurantoken_change", args=[token.pk]),
        ]:
            with CaptureQueriesContext(connection) as ctx:
                resp = client.get(obj_url)
            self.assertEqual(resp.status_code, 200)
            self.assertLessEqual(len(ctx), 15)

        # Management commands enforce disposable DB safety guard on both SQLite and PostgreSQL
        with override_settings(PRODUCTION=True):
            with self.assertRaises(CommandError):
                call_command("import_quran_scripts", "--qul-root", str(self.root))
            with self.assertRaises(CommandError):
                call_command("build_quran_search_profiles")

    def test_script_integrity_validator_detects_raw_sql_tampering_and_missing_tokens(self):
        import datetime
        from django.db import IntegrityError, transaction

        tst = TokenScriptText.objects.filter(script_variant=self.sv_hafs, token__location="1:1:1").first()
        if connection.vendor == "postgresql":
            # Phase 6C PostgreSQL DB-level triggers block raw SQL tampering on validated ScriptVariant!
            with self.assertRaises(IntegrityError):
                with transaction.atomic():
                    with connection.cursor() as cur:
                        cur.execute(
                            "UPDATE quran_core_tokenscripttext SET text_raw = %s WHERE id = %s",
                            ["TAMPERED", tst.id],
                        )
            with self.assertRaises(IntegrityError):
                with transaction.atomic():
                    with connection.cursor() as cur:
                        cur.execute("DELETE FROM quran_core_tokenscripttext WHERE id = %s", [tst.id])

            # Still verify the Python integrity validator itself against a staged (unfrozen) variant
            staged_src = SourceVersion.objects.create(
                resource=self.sv_hafs.source_version.resource,
                version_label="staged-tamper-check-v1",
                upstream_updated_on=datetime.date(2026, 12, 15),
                archive_filename="staged-tamper.zip",
                archive_sha256="7" * 64,
                extracted_filename="staged-tamper.json",
                extracted_sha256="8" * 64,
            )
            staged_sv = ScriptVariant.objects.create(
                corpus=self.corpus,
                code="qpc_hafs",
                version="staged-tamper-check",
                display_name="Staged Integrity Check",
                encoding_kind="unicode",
                unicode_policy="preserve_raw",
                token_join_separator=" ",
                is_canonical_copy_text=True,
                is_searchable_text=True,
                source_version=staged_src,
                token_count=self.sv_hafs.token_count,
                content_sha256=self.sv_hafs.content_sha256,
                validation_status="staged",
                is_active=False,
            )
            for orig in TokenScriptText.objects.filter(script_variant=self.sv_hafs).order_by("token__global_token_index"):
                TokenScriptText.objects.create(
                    script_variant=staged_sv, token=orig.token, text_raw=orig.text_raw
                )
            staged_tst = TokenScriptText.objects.filter(script_variant=staged_sv, token__location="1:1:1").first()
            with connection.cursor() as cur:
                cur.execute(
                    "UPDATE quran_core_tokenscripttext SET text_raw = %s WHERE id = %s",
                    ["TAMPERED", staged_tst.id],
                )
            report = validate_script_variant_integrity(
                staged_sv,
                source_json_path=self.root / "qpc-hafs-word-by-word.json",
                strict_expected_counts=False,
            )
            self.assertEqual(report["status"], "FAIL")
            codes = {e["code"] for e in report["errors"]}
            self.assertIn("CONTENT_DIGEST_MISMATCH", codes)
            self.assertIn("SOURCE_VS_STORED_MISMATCH", codes)

            with connection.cursor() as cur:
                cur.execute("DELETE FROM quran_core_tokenscripttext WHERE id = %s", [staged_tst.id])
            report2 = validate_script_variant_integrity(staged_sv, strict_expected_counts=False)
            self.assertEqual(report2["status"], "FAIL")
            self.assertIn("MISSING_CANONICAL_TOKENS", {e["code"] for e in report2["errors"]})
            self.assertEqual(report2["counts"]["missing_tokens"], 1)
            return

        # SQLite (no PG triggers): validator detects raw SQL tampering & missing tokens
        with connection.cursor() as cur:
            cur.execute(
                "UPDATE quran_core_tokenscripttext SET text_raw = %s WHERE id = %s",
                ["TAMPERED", tst.id],
            )
        report = validate_script_variant_integrity(
            self.sv_hafs,
            source_json_path=self.root / "qpc-hafs-word-by-word.json",
            strict_expected_counts=False,
        )
        self.assertEqual(report["status"], "FAIL")
        codes = {e["code"] for e in report["errors"]}
        self.assertIn("CONTENT_DIGEST_MISMATCH", codes)
        self.assertIn("SOURCE_VS_STORED_MISMATCH", codes)

        # Delete a row via raw SQL -> MISSING_CANONICAL_TOKENS detected
        with connection.cursor() as cur:
            cur.execute("DELETE FROM quran_core_tokenscripttext WHERE id = %s", [tst.id])
        report2 = validate_script_variant_integrity(self.sv_hafs, strict_expected_counts=False)
        self.assertEqual(report2["status"], "FAIL")
        self.assertIn("MISSING_CANONICAL_TOKENS", {e["code"] for e in report2["errors"]})
        self.assertEqual(report2["counts"]["missing_tokens"], 1)

    def test_font_compatibility_distribution_gate_requires_both_script_and_font_cleared(self):
        hafs_cps = {
            ord(ch)
            for txt in TokenScriptText.objects.filter(script_variant=self.sv_hafs).values_list("text_raw", flat=True)
            for ch in txt
        }
        hafs_ttf = _build_synthetic_ttf(self.root / "cleared_hafs.ttf", hafs_cps)
        cleared_script_sv = _make_source_version(
            "qul-cleared-script-test",
            "v1",
            "1" * 64,
            resource_kind="quran_script",
            rights_status="cleared_with_attribution",
            rights_cleared=True,
            license_evidence="Written QUL clearance",
        )
        cleared_variant = ScriptVariant.objects.create(
            corpus=self.corpus,
            code="uthmani",
            version="v-cleared",
            source_version=cleared_script_sv,
            display_name="Cleared Test Script",
            encoding_kind="unicode",
            unicode_policy="preserve_raw",
            is_searchable_text=True,
            distribution_eligible=True,
        )
        TokenScriptText.objects.bulk_create([
            TokenScriptText(script_variant=cleared_variant, token_id=tid, text_raw=txt)
            for tid, txt in TokenScriptText.objects.filter(script_variant=self.sv_hafs).values_list("token_id", "text_raw")
        ])

        unapproved_font_sv = _make_source_version("font-unapproved", "v1", "2" * 64, resource_kind="font_binary")
        unapproved_pack = AssetPack.objects.create(
            code="font-unapproved-pack",
            version="1.0",
            pack_tier="tier3_optional",
            asset_kind="font_binary",
            manifest_sha256="3" * 64,
            source_version=unapproved_font_sv,
            distribution_approved=False,
        )
        cleared_font_sv = _make_source_version(
            "font-cleared",
            "v1",
            "4" * 64,
            resource_kind="font_binary",
            rights_status="cleared_with_attribution",
            rights_cleared=True,
            license_evidence="SIL OFL 1.1",
        )
        approved_pack = AssetPack.objects.create(
            code="font-approved-pack",
            version="1.0",
            pack_tier="tier1_essential",
            asset_kind="font_binary",
            manifest_sha256="5" * 64,
            source_version=cleared_font_sv,
            distribution_approved=True,
        )

        # Cleared script + unapproved font -> compatible cmap, distribution_eligible=False
        r_unapproved = verify_single_font_compatibility(cleared_variant, unapproved_pack, hafs_ttf, record=True)
        self.assertTrue(r_unapproved["cmap_coverage_passed"])
        self.assertFalse(r_unapproved["distribution_eligible"])

        # Cleared script + approved font -> compatible cmap, distribution_eligible=True
        r_approved = verify_single_font_compatibility(cleared_variant, approved_pack, hafs_ttf, record=True)
        self.assertTrue(r_approved["cmap_coverage_passed"])
        self.assertTrue(r_approved["distribution_eligible"])

    def test_legacy_vs_uthmani_search_behavior_strictly_separated(self):
        ls1 = LegacySurah.objects.create(id=1, name="الفَاتِحَة", name_without_tashkeel="الفاتحة")
        ls2 = LegacySurah.objects.create(id=2, name="البَقَرَة", name_without_tashkeel="البقرة")
        LegacyVerse.objects.create(
            id=1, verse_pk="S1V1", page=1, the_quarter=1, juz=1, surah=ls1,
            verse="بِسْمِ الرَّحْمَـٰنِ", verse_without_tashkeel="بسم الرحمن",
            number_in_surah=1, number_in_quran=1, is_sajda=False,
        )
        LegacyVerse.objects.create(
            id=2, verse_pk="S1V2", page=1, the_quarter=1, juz=1, surah=ls1,
            verse="إِيَّاكَ نَعْبُدُ", verse_without_tashkeel="إياك نعبد",
            number_in_surah=2, number_in_quran=2, is_sajda=False,
        )
        LegacyVerse.objects.create(
            id=3, verse_pk="S2V1", page=2, the_quarter=1, juz=1, surah=ls2,
            verse="سَلَامٌ عَلَىٰ إِلْ يَاسِينَ", verse_without_tashkeel="سلام على إل ياسين",
            number_in_surah=1, number_in_quran=3, is_sajda=False,
        )
        LegacyVerse.objects.create(
            id=4, verse_pk="S2V2", page=2, the_quarter=1, juz=1, surah=ls2,
            verse="السَّمَاءِ وَاسْجُدْ", verse_without_tashkeel="السماء واسجد",
            number_in_surah=2, number_in_quran=4, is_sajda=True,
        )

        spv_rep = build_search_profile_version(
            self.corpus,
            script_variant=self.sv_hafs,
            profile_code="compat-separation-test",
            include_legacy_compat=True,
        )
        spv = SearchProfileVersion.objects.get(pk=spv_rep["profile_version_id"])

        # Legacy mode preserves exact legacy non-folding: 'اياك' does NOT match 'إياك' in legacy mode!
        self.assertEqual(search_ayahs_legacy_compat(spv, text="اياك", mode="contains"), [])
        self.assertEqual([a.verse_key for a in search_ayahs_legacy_compat(spv, text="إياك", mode="contains")], ["1:2"])

        # Uthmani folded mode DOES match 'اياك' -> '1:2' without changing legacy behavior!
        self.assertEqual([a.verse_key for a in search_ayahs_uthmani(spv, text="اياك", strategy="folded")], ["1:2"])

    def test_phase2_cli_commands_produce_valid_json_reports(self):
        from io import StringIO

        # Run build_quran_search_profiles via CLI on disposable in-memory DB
        out = StringIO()
        call_command(
            "build_quran_search_profiles",
            "--corpus",
            "hafs-asim-kufi",
            "--profile-code",
            "cli-profile",
            "--no-legacy-compat",
            stdout=out,
        )
        payload = json.loads(out.getvalue())
        self.assertEqual(payload["status"], "PASS")
        self.assertEqual(payload["ayah_count"], 4)

        # Run validate_quran_scripts via CLI -> verifies PASS against corpus expected counts
        vout = StringIO()
        call_command("validate_quran_scripts", "--corpus", "hafs-asim-kufi", stdout=vout)
        vpayload = json.loads(vout.getvalue())
        self.assertEqual(vpayload["status"], "PASS")
        self.assertEqual(vpayload["scripts_validated"], 1)
        self.assertEqual(vpayload["script_reports"][0]["counts"]["tokens_total"], 13)

    def test_page_font_glyph_enforced_by_explicit_encoding_not_pua_sniffing(self):
        r_glyph = import_script_variant("qpc_v2_glyph", qul_root=self.root, strict_expected_counts=False)
        sv_glyph = ScriptVariant.objects.get(pk=r_glyph["script_variant_id"])
        self.assertEqual(sv_glyph.encoding_kind, "page_font_glyph")
        self.assertEqual(sv_glyph.unicode_policy, "page_font_bound_glyph")
        self.assertTrue(sv_glyph.is_page_font_glyph)
        self.assertFalse(sv_glyph.is_semantic_unicode)
        self.assertFalse(sv_glyph.is_canonical_copy_text)
        self.assertFalse(sv_glyph.is_searchable_text)
        self.assertFalse(sv_glyph.distribution_eligible)

        # Even though code points are Arabic Presentation Forms-A (U+FC41..U+FC4D, NOT BMP PUA),
        # explicit encoding_kind rejects copy, search, and single-font compatibility (even with 0 missing cmap!)
        ayah_1_1 = Ayah.objects.get(corpus=self.corpus, verse_key="1:1")
        asm = assemble_ayah_text(ayah_1_1, sv_glyph)
        self.assertTrue(asm.is_page_font_glyph)
        self.assertIsNone(asm.canonical_copy_text)
        with self.assertRaises(ScriptIntegrityError):
            get_canonical_copy_text(ayah_1_1, script_variant=sv_glyph, allow_glyph_fallback=False)
        with self.assertRaises(SearchProfileError):
            build_search_profile_version(self.corpus, script_variant=sv_glyph, include_legacy_compat=False)

        # Single font covering U+FC41..U+FC4D -> 0 missing cmap slots, YET marked INCOMPATIBLE!
        glyph_cps = {
            ord(ch)
            for txt in TokenScriptText.objects.filter(script_variant=sv_glyph).values_list("text_raw", flat=True)
            for ch in txt
        }
        colliding_ttf = _build_synthetic_ttf(self.root / "colliding_unicode.ttf", glyph_cps)
        font_sv = _make_source_version(
            "font-colliding-test", "v1", "7" * 64,
            resource_kind="font_binary", rights_status="cleared_with_attribution",
            rights_cleared=True, license_evidence="OFL",
        )
        font_pack = AssetPack.objects.create(
            code="font-colliding-unicode", version="1.0", pack_tier="tier1_essential",
            asset_kind="font_binary", manifest_sha256="8" * 64,
            source_version=font_sv, distribution_approved=True,
        )
        res = verify_single_font_compatibility(sv_glyph, font_pack, colliding_ttf, record=True)
        self.assertTrue(res["cmap_coverage_passed"])
        self.assertEqual(res["missing_codepoints_count"], 0)
        self.assertFalse(res["encoding_compatible"])
        self.assertEqual(res["compatibility_status"], "incompatible")
        self.assertFalse(res["distribution_eligible"])

    def test_experimental_search_algorithm_never_silently_activates_as_default(self):
        # self.spv1 (norm-v1) is already active default from setUp
        self.spv1.refresh_from_db()
        self.assertTrue(self.spv1.is_active)

        # Building experimental norm-v2 with default activate=None leaves norm-v1 active!
        r_v2 = build_search_profile_version(
            self.corpus,
            script_variant=self.sv_hafs,
            algorithm_version="norm-v2",
            include_legacy_compat=False,
        )
        self.assertFalse(r_v2["is_active"])
        self.assertEqual(r_v2["algorithm_stability"], "experimental")
        self.spv1.refresh_from_db()
        spv2 = SearchProfileVersion.objects.get(pk=r_v2["profile_version_id"])
        self.assertTrue(self.spv1.is_active)
        self.assertFalse(spv2.is_active)

        # Requesting activation of experimental norm-v2 without explicit opt-in raises SearchProfileError
        with self.assertRaises(SearchProfileError):
            build_search_profile_version(
                self.corpus,
                script_variant=self.sv_hafs,
                version_label="norm-v2-explicit-blocked",
                algorithm_version="norm-v2",
                include_legacy_compat=False,
                activate=True,
            )
        with self.assertRaises(SearchProfileError):
            activate_search_profile_version(spv2)

        # Explicit opt-in activation works, and switching back to norm-v1 works cleanly
        activate_search_profile_version(spv2, allow_experimental=True)
        self.spv1.refresh_from_db()
        spv2.refresh_from_db()
        self.assertFalse(self.spv1.is_active)
        self.assertTrue(spv2.is_active)

        activate_search_profile_version(self.spv1)
        self.spv1.refresh_from_db()
        spv2.refresh_from_db()
        self.assertTrue(self.spv1.is_active)
        self.assertFalse(spv2.is_active)

    def test_release_pinned_actual_token_and_search_rows_unchanged_after_newer_imports(self):
        rel = ContentRelease.objects.create(release_id="phase2-row-immut-r1", corpus=self.corpus)
        pin_source_version(rel, self.sv_hafs.source_version)
        pin_script_variant(rel, self.sv_hafs)
        pin_search_profile(rel, self.spv1)
        validate_release(rel, require_public_rights=False, strict_corpus_counts=False)
        approve_release(rel)
        publish_release(rel, require_public_rights=False, strict_corpus_counts=False)

        resolved_before = resolve_release_inputs(rel)
        v1_tokens_before = list(
            TokenScriptText.objects.filter(script_variant=self.sv_hafs)
            .order_by("token__global_token_index")
            .values_list("token__location", "text_raw")
        )
        v1_search_before = list(
            AyahSearchProfile.objects.filter(profile_version=self.spv1)
            .order_by("ayah__number_in_corpus")
            .values_list(
                "ayah__verse_key",
                "uthmani_words_text",
                "uthmani_no_tashkeel",
                "uthmani_folded",
                "derived_sha256",
            )
        )

        # Import a newer ScriptVariant v2 with changed text AND build a newer SearchProfileVersion from v2
        v2_file = self.root / "qpc-hafs-newer-v2.json"
        v2_payload = json.loads((self.root / "qpc-hafs-word-by-word.json").read_text("utf-8"))
        v2_payload["1:1:1"]["text"] = "بِسْمِ"
        v2_file.write_text(json.dumps(v2_payload, ensure_ascii=False), encoding="utf-8")
        r_sv2 = import_script_variant(
            "qpc_hafs",
            source_file=v2_file,
            version_label="qul-2026-06-01",
            strict_expected_counts=False,
        )
        sv_v2 = ScriptVariant.objects.get(pk=r_sv2["script_variant_id"])
        build_search_profile_version(
            self.corpus,
            script_variant=sv_v2,
            algorithm_version="norm-v2",
            include_legacy_compat=False,
        )

        # Re-read release inputs AND actual DB rows for v1 -> 100% identical!
        self.assertEqual(resolve_release_inputs(rel), resolved_before)
        self.assertEqual(verify_release_reproducibility(rel)["manifest_sha256"], rel.manifest_sha256)
        v1_tokens_after = list(
            TokenScriptText.objects.filter(script_variant=self.sv_hafs)
            .order_by("token__global_token_index")
            .values_list("token__location", "text_raw")
        )
        v1_search_after = list(
            AyahSearchProfile.objects.filter(profile_version=self.spv1)
            .order_by("ayah__number_in_corpus")
            .values_list(
                "ayah__verse_key",
                "uthmani_words_text",
                "uthmani_no_tashkeel",
                "uthmani_folded",
                "derived_sha256",
            )
        )
        self.assertEqual(v1_tokens_after, v1_tokens_before)
        self.assertEqual(v1_search_after, v1_search_before)
