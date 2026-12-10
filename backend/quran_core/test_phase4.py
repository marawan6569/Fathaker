"""Phase 4 automated tests: Mushaf layout ingestion, validation, navigation, page search, RenderProfiles, and release immutability."""

from __future__ import annotations

import json
import sqlite3
import tempfile
from pathlib import Path

from django.contrib.auth import get_user_model
from django.core.exceptions import PermissionDenied, ValidationError
from django.db import IntegrityError, transaction
from django.test import Client, TestCase
from django.urls import reverse

from .exceptions import (
    ImmutableRecordError,
    MushafLayoutImportError,
    ReleaseLifecycleError,
    RenderProfileError,
)
from .models import (
    AssetFile,
    AssetPack,
    Ayah,
    ContentRelease,
    ContentReleaseMushafLayout,
    ContentReleaseRenderProfile,
    MushafEdition,
    MushafLayoutVersion,
    MushafLine,
    MushafPage,
    QuranCorpus,
    QuranDivision,
    QuranToken,
    RawSourceRecord,
    ReleaseChannel,
    RenderProfile,
    ScriptFontCompatibility,
    ScriptVariant,
    SourceResource,
    SourceVersion,
    Surah,
    TokenScriptText,
    canonical_json_sha256,
)
from .services.mushaf_layout import (
    ensure_madani_1421h_edition,
    get_adjacent_pages,
    get_ayahs_on_page,
    get_mushaf_page,
    get_mushaf_page_lines,
    get_tokens_for_line,
    import_mushaf_layout,
    register_render_profile,
    resolve_ayah_to_page_and_line,
    resolve_division_to_page_and_token,
    resolve_token_to_page_and_line,
    validate_mushaf_layout,
    verify_layout_sources_row_identical,
)
from .services.mushaf_preview_data import build_reader_contract_dataset
from .services.mushaf_search import (
    build_1421h_page_search_oracle,
    search_ayahs_on_mushaf_page,
    verify_1421h_page_search,
)
from .services.releases import (
    approve_release,
    create_restorative_release,
    pin_mushaf_layout,
    pin_render_profile,
    pin_source_version,
    publish_release,
    resolve_release_inputs,
    rollback_channel,
    validate_release,
    verify_release_reproducibility,
)
from .services.search import build_search_profile_version


def _make_layout_sqlite(path: Path, rows: list[tuple], *, info_name: str = "DK 1421H", font_name: str = "digitalkhatt") -> Path:
    conn = sqlite3.connect(path)
    conn.execute(
        "CREATE TABLE info (name TEXT, number_of_pages INTEGER, lines_per_page INTEGER, font_name TEXT)"
    )
    conn.execute(
        "CREATE TABLE pages (page_number INTEGER, line_number INTEGER, line_type TEXT, "
        "is_centered INTEGER, first_word_id INTEGER, last_word_id INTEGER, surah_number INTEGER)"
    )
    distinct_pages = len({r[0] for r in rows})
    conn.execute("INSERT INTO info VALUES (?, ?, ?, ?)", (info_name, distinct_pages, 15, font_name))
    conn.executemany("INSERT INTO pages VALUES (?, ?, ?, ?, ?, ?, ?)", rows)
    conn.commit()
    conn.close()
    return path


class Phase4MushafLayoutTestCase(TestCase):
    """Focused end-to-end tests for Phase 4 Mushaf layout, profiles, page search, and release pinning."""

    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.tmp = Path(self.tmpdir.name)

        self.res_meta = SourceResource.objects.create(
            code="test-qul-meta", provider="QUL", display_name="Meta", resource_kind="quran_metadata"
        )
        self.sv_meta = SourceVersion.objects.create(
            resource=self.res_meta,
            version_label="v1",
            archive_filename="meta.zip",
            archive_sha256="a" * 64,
            rights_status="cleared_with_attribution",
            rights_cleared=True,
            license_evidence="Synthetic test fixture cleared.",
        )

        self.res_layout_dk = SourceResource.objects.create(
            code="qul-layout-madani-1421h-15lines",
            provider="QUL",
            display_name="DK Layout",
            resource_kind="mushaf_layout",
        )
        self.sv_layout_dk = SourceVersion.objects.create(
            resource=self.res_layout_dk,
            version_label="qul-1421h-v1",
            archive_filename="dk-15.db.zip",
            archive_sha256="b" * 64,
            rights_status="unresolved_gate",
            rights_cleared=False,
        )

        self.res_layout_qpc = SourceResource.objects.create(
            code="qul-layout-kfgqpc-v2-1421h-15lines",
            provider="QUL",
            display_name="QPC V2 Layout",
            resource_kind="mushaf_layout",
        )
        self.sv_layout_qpc = SourceVersion.objects.create(
            resource=self.res_layout_qpc,
            version_label="qul-qpc-1421h-v1",
            archive_filename="qpc-15.db.zip",
            archive_sha256="c" * 64,
            rights_status="unresolved_gate",
            rights_cleared=False,
        )

        self.corpus = QuranCorpus.objects.create(
            code="hafs-asim-kufi",
            name_arabic="حفص عن عاصم",
            name_english="Hafs 'an 'Asim",
            expected_surah_count=3,
            expected_ayah_count=4,
            expected_token_count=16,
            expected_semantic_word_count=12,
            is_default=True,
        )
        # Create 3 surahs: Surah 1 (Al-Fatiha: no separate basmallah), Surah 2 (has basmallah), Surah 9 (At-Tawbah: no basmallah)
        self.s1 = Surah.objects.create(
            corpus=self.corpus, surah_number=1, legacy_surah_id=1,
            name_arabic="الفاتحة", name_without_tashkeel="الفاتحة", name_simple="Al-Fatihah",
            name_transliterated="Al-Fatihah", revelation_place="makkah", revelation_order=5,
            verses_count=1, bismillah_pre=False, source_version=self.sv_meta,
        )
        self.s2 = Surah.objects.create(
            corpus=self.corpus, surah_number=2, legacy_surah_id=2,
            name_arabic="البقرة", name_without_tashkeel="البقرة", name_simple="Al-Baqarah",
            name_transliterated="Al-Baqarah", revelation_place="madinah", revelation_order=87,
            verses_count=2, bismillah_pre=True, source_version=self.sv_meta,
        )
        self.s9 = Surah.objects.create(
            corpus=self.corpus, surah_number=9, legacy_surah_id=9,
            name_arabic="التوبة", name_without_tashkeel="التوبة", name_simple="At-Tawbah",
            name_transliterated="At-Tawbah", revelation_place="madinah", revelation_order=113,
            verses_count=1, bismillah_pre=False, source_version=self.sv_meta,
        )

        # 4 Ayahs, 3 semantic words + 1 end marker each = 16 tokens total
        # Ayah 2:2 will intentionally split across Page 2 -> Page 3!
        self.a1_1 = Ayah.objects.create(
            corpus=self.corpus, surah=self.s1, number_in_surah=1, number_in_corpus=1,
            verse_key="1:1", legacy_verse_pk="S1V1", legacy_verse_id=1, semantic_words_count=3,
            juz_number=1, hizb_number=1, rub_number=1, manzil_number=1, ruku_number=1,
            source_version=self.sv_meta,
        )
        self.a2_1 = Ayah.objects.create(
            corpus=self.corpus, surah=self.s2, number_in_surah=1, number_in_corpus=2,
            verse_key="2:1", legacy_verse_pk="S2V1", legacy_verse_id=2, semantic_words_count=3,
            juz_number=1, hizb_number=1, rub_number=1, manzil_number=1, ruku_number=2,
            source_version=self.sv_meta,
        )
        self.a2_2 = Ayah.objects.create(
            corpus=self.corpus, surah=self.s2, number_in_surah=2, number_in_corpus=3,
            verse_key="2:2", legacy_verse_pk="S2V2", legacy_verse_id=3, semantic_words_count=3,
            juz_number=1, hizb_number=2, rub_number=2, manzil_number=1, ruku_number=2,
            sajda_number=1, sajda_type="recommended",
            source_version=self.sv_meta,
        )
        self.a9_1 = Ayah.objects.create(
            corpus=self.corpus, surah=self.s9, number_in_surah=1, number_in_corpus=4,
            verse_key="9:1", legacy_verse_pk="S9V1", legacy_verse_id=4, semantic_words_count=3,
            juz_number=10, hizb_number=19, rub_number=75, manzil_number=2, ruku_number=10,
            source_version=self.sv_meta,
        )

        self.tokens: list[QuranToken] = []
        gidx = 1
        for a in (self.a1_1, self.a2_1, self.a2_2, self.a9_1):
            for pos in range(1, 5):
                kind = "end_marker" if pos == 4 else "word"
                self.tokens.append(
                    QuranToken.objects.create(
                        corpus=self.corpus,
                        ayah=a,
                        global_token_index=gidx,
                        position_in_ayah=pos,
                        location=f"{a.verse_key}:{pos}",
                        token_kind=kind,
                        source_version=self.sv_meta,
                    )
                )
                gidx += 1

        # Divisions
        QuranDivision.objects.create(
            corpus=self.corpus, division_type="juz", number=1,
            first_ayah=self.a1_1, last_ayah=self.a2_2, verses_count=3, source_version=self.sv_meta,
        )
        QuranDivision.objects.create(
            corpus=self.corpus, division_type="juz", number=10,
            first_ayah=self.a9_1, last_ayah=self.a9_1, verses_count=1, source_version=self.sv_meta,
        )
        QuranDivision.objects.create(
            corpus=self.corpus, division_type="rub", number=2,
            first_ayah=self.a2_2, last_ayah=self.a2_2, verses_count=1, source_version=self.sv_meta,
        )

        # Scripts & Font Packs
        self.sv_hafs_script = self._create_script("qpc_hafs", "unicode", "preserve_raw", copyable=True, searchable=True)
        self.sv_dk_script = self._create_script("digital_khatt_v2", "unicode", "preserve_raw_dk_nfd", copyable=False, searchable=True)
        self.sv_qpc_script = self._create_script("qpc_v2_glyph", "page_font_glyph", "page_font_bound_glyph", copyable=False, searchable=False)

        self.fp_hafs = self._create_asset_pack("font-qpc-hafs-uthmanic", "1.0", "font_binary", cleared=True)
        self.fp_dk = self._create_asset_pack("font-digital-khatt-v2", "1.0", "font_binary", cleared=True)
        self.fp_qpc = self._create_asset_pack("font-qpc-v2-604-woff2", "1.0", "font_binary", cleared=False)
        self.hp_surah = self._create_asset_pack("header-surah-name-ccby", "1.0", "header_asset", cleared=True)
        self.hp_juz = self._create_asset_pack("header-juz-name-ccby", "1.0", "header_asset", cleared=True)
        self.hp_blocked = self._create_asset_pack("header-qcf-color-blocked", "1.0", "header_asset", cleared=False, blocked=True)

        for sv_s, fp, dist in (
            (self.sv_hafs_script, self.fp_hafs, False),
            (self.sv_dk_script, self.fp_dk, False),
            (self.sv_qpc_script, self.fp_qpc, False),
        ):
            ScriptFontCompatibility.objects.create(
                script_variant=sv_s,
                font_pack=fp,
                compatibility_status="compatible",
                cmap_coverage_passed=True,
                unique_codepoints_checked=50,
                missing_codepoints_count=0,
                distribution_eligible=dist,
            )

        # Standard valid 3-page layout rows covering tokens 1..16 with empty strings in unused int cols!
        # Page 1: Surah 1 heading (no basmallah!) + tokens 1..4 (centered)
        # Page 2: Surah 2 heading + basmallah + tokens 5..8 (2:1) + tokens 9..10 (first half of 2:2)
        # Page 3: tokens 11..12 (second half of 2:2 -> cross-page split!) + Surah 9 heading (no basmallah!) + tokens 13..16
        self.valid_rows = [
            (1, 1, "surah_name", 1, "", "", 1),
            (1, 2, "ayah", 1, 1, 4, ""),
            (2, 1, "surah_name", 1, "", "", 2),
            (2, 2, "basmallah", 1, "", "", ""),
            (2, 3, "ayah", 0, 5, 8, ""),
            (2, 4, "ayah", 0, 9, 10, ""),
            (3, 1, "ayah", 0, 11, 12, ""),
            (3, 2, "surah_name", 1, "", "", 9),
            (3, 3, "ayah", 0, 13, 16, ""),
        ]
        self.dk_db = _make_layout_sqlite(self.tmp / "dk.db", self.valid_rows, info_name="DK 1421H", font_name="digitalkhatt")
        self.qpc_db = _make_layout_sqlite(self.tmp / "qpc.db", self.valid_rows, info_name="QPC V2 1421H", font_name="v2")

    def tearDown(self):
        self.tmpdir.cleanup()

    def _create_script(self, code: str, enc: str, pol: str, *, copyable: bool, searchable: bool) -> ScriptVariant:
        res = SourceResource.objects.create(
            code=f"res-{code}", provider="QUL", display_name=code, resource_kind="quran_script"
        )
        sv = SourceVersion.objects.create(
            resource=res,
            version_label="v1",
            archive_filename=f"{code}.zip",
            archive_sha256=canonical_json_sha256({"code": code}),
            rights_status="unresolved_gate",
            rights_cleared=False,
        )
        var = ScriptVariant.objects.create(
            corpus=self.corpus,
            code=code,
            version="v1",
            source_version=sv,
            display_name=code,
            encoding_kind=enc,
            unicode_policy=pol,
            is_canonical_copy_text=copyable,
            is_searchable_text=searchable,
            validation_status="staged",
            is_active=False,
        )
        words = ["بِسْمِ", "ٱللَّهِ", "ٱلرَّحِيمِ", "١"]
        rows = []
        for idx, tok in enumerate(self.tokens):
            txt = f"\ufc41" if enc == "page_font_glyph" else words[idx % 4]
            rows.append(TokenScriptText(script_variant=var, token=tok, text_raw=txt))
        TokenScriptText.objects.bulk_create(rows)
        var.token_count = len(rows)
        var.content_sha256 = canonical_json_sha256({"code": code, "n": len(rows)})
        var.validation_status = "validated"
        var.is_active = True
        var.save()
        return var

    def _create_asset_pack(
        self, code: str, version: str, kind: str, *, cleared: bool, blocked: bool = False
    ) -> AssetPack:
        res = SourceResource.objects.create(
            code=f"res-{code}-{version}", provider="QUL", display_name=code, resource_kind=kind
        )
        sv = SourceVersion.objects.create(
            resource=res,
            version_label=version,
            archive_filename=f"{code}.woff2",
            archive_sha256=canonical_json_sha256({"pack": code, "v": version}),
            rights_status="blocked_do_not_ship" if blocked else ("cleared_with_attribution" if cleared else "unresolved_gate"),
            rights_cleared=cleared and not blocked,
            license_evidence="Verified license." if cleared else "",
        )
        pack = AssetPack.objects.create(
            code=code,
            version=version,
            display_name=code,
            pack_tier="tier2_mushaf",
            asset_kind=kind,
            file_count=1,
            total_raw_bytes=1024,
            total_transfer_bytes=512,
            manifest_sha256=canonical_json_sha256({"code": code, "v": version}),
            source_version=sv,
            distribution_approved=cleared and not blocked,
        )
        AssetFile.objects.create(
            pack=pack,
            relative_path=f"fonts/{code}.woff2",
            media_type="font/woff2",
            byte_length=1024,
            sha256=canonical_json_sha256({"file": code, "v": version}),
        )
        return pack

    # 1. Ingestion, empty-string normalization, deduplication, and idempotency
    def test_layout_import_deduplication_empty_strings_and_idempotency(self):
        proof = verify_layout_sources_row_identical(self.dk_db, self.qpc_db)
        self.assertTrue(proof["row_identical"])
        self.assertEqual(proof["primary_row_count"], 9)

        res1 = import_mushaf_layout(
            self.corpus,
            primary_db_path=self.dk_db,
            secondary_db_path=self.qpc_db,
            source_version=self.sv_layout_dk,
            secondary_source_version=self.sv_layout_qpc,
            strict_1421h=False,
        )
        self.assertEqual(res1["status"], "IMPORTED")
        self.assertFalse(res1["idempotent_noop"])
        self.assertEqual(res1["page_count"], 3)
        self.assertEqual(res1["line_count"], 9)
        self.assertEqual(res1["ayah_line_count"], 5)
        self.assertEqual(res1["surah_heading_count"], 3)
        self.assertEqual(res1["basmallah_line_count"], 1)
        self.assertEqual(res1["covered_token_count"], 16)
        self.assertEqual(res1["empty_string_normalization_counts"]["first_word_id"], 4)
        self.assertEqual(res1["empty_string_normalization_counts"]["surah_number"], 6)

        lv = MushafLayoutVersion.objects.get(pk=res1["layout_version_id"])
        self.assertEqual(lv.validation_status, "validated")
        self.assertTrue(lv.is_active)
        self.assertEqual(lv.equivalent_source_versions.count(), 1)
        self.assertEqual(lv.equivalent_source_versions.first().id, self.sv_layout_qpc.id)

        # Raw evidence preserved verbatim including empty strings
        h1 = MushafLine.objects.get(layout_version=lv, page__page_number=1, line_number=1)
        self.assertEqual(h1.raw_source_json["first_word_id"], "")
        self.assertEqual(h1.raw_source_json["surah_number"], 1)
        self.assertTrue(RawSourceRecord.objects.filter(record_kind="mushaf_layout_info").exists())

        # Repeat import is strictly idempotent with 0 duplicates
        res2 = import_mushaf_layout(
            self.corpus,
            primary_db_path=self.dk_db,
            secondary_db_path=self.qpc_db,
            source_version=self.sv_layout_dk,
            secondary_source_version=self.sv_layout_qpc,
            strict_1421h=False,
        )
        self.assertEqual(res2["status"], "ALREADY_IMPORTED")
        self.assertTrue(res2["idempotent_noop"])
        self.assertEqual(MushafLayoutVersion.objects.count(), 1)
        self.assertEqual(MushafPage.objects.count(), 3)
        self.assertEqual(MushafLine.objects.count(), 9)

    # 2. Divergent secondary DB rejected & transactional rollback verified
    def test_divergent_secondary_layout_and_invalid_boundaries_rollback(self):
        bad_qpc_rows = list(self.valid_rows)
        bad_qpc_rows[1] = (1, 2, "ayah", 0, 1, 4, "")  # flipped is_centered
        bad_qpc = _make_layout_sqlite(self.tmp / "bad_qpc.db", bad_qpc_rows)
        with self.assertRaises(MushafLayoutImportError):
            import_mushaf_layout(
                self.corpus,
                primary_db_path=self.dk_db,
                secondary_db_path=bad_qpc,
                source_version=self.sv_layout_dk,
                strict_1421h=False,
            )
        self.assertEqual(MushafLayoutVersion.objects.count(), 0)

        # Gap / missing token rolls back cleanly
        gap_rows = [
            (1, 1, "surah_name", 1, "", "", 1),
            (1, 2, "ayah", 1, 1, 3, ""),  # skips token 4!
            (2, 1, "surah_name", 1, "", "", 2),
            (2, 2, "basmallah", 1, "", "", ""),
            (2, 3, "ayah", 0, 5, 12, ""),
            (3, 1, "surah_name", 1, "", "", 9),
            (3, 2, "ayah", 0, 13, 16, ""),
        ]
        gap_db = _make_layout_sqlite(self.tmp / "gap.db", gap_rows)
        with self.assertRaises(MushafLayoutImportError):
            import_mushaf_layout(
                self.corpus, primary_db_path=gap_db, source_version=self.sv_layout_dk, strict_1421h=False
            )
        self.assertEqual(MushafLayoutVersion.objects.count(), 0)
        self.assertEqual(MushafPage.objects.count(), 0)
        self.assertEqual(MushafLine.objects.count(), 0)

        # Unexpected basmallah after Surah 9 At-Tawbah rolls back cleanly
        tawbah_basm = list(self.valid_rows[:-1]) + [
            (3, 3, "basmallah", 1, "", "", ""),
            (3, 4, "ayah", 0, 13, 16, ""),
        ]
        tb_db = _make_layout_sqlite(self.tmp / "tb.db", tawbah_basm)
        with self.assertRaises(MushafLayoutImportError):
            import_mushaf_layout(
                self.corpus, primary_db_path=tb_db, source_version=self.sv_layout_dk, strict_1421h=False
            )
        self.assertEqual(MushafLayoutVersion.objects.count(), 0)

    # 3. Cross-corpus token rejection
    def test_cross_corpus_rejection_on_page_line_and_render_profile(self):
        other_corpus = QuranCorpus.objects.create(
            code="warsh-nafi-madani",
            name_arabic="ورش عن نافع",
            name_english="Warsh",
            expected_surah_count=1,
            expected_ayah_count=1,
            expected_token_count=1,
            expected_semantic_word_count=1,
            is_default=False,
        )
        other_surah = Surah.objects.create(
            corpus=other_corpus, surah_number=1, name_arabic="الفاتحة", name_without_tashkeel="الفاتحة",
            name_simple="Al-Fatihah", name_transliterated="Al-Fatihah", revelation_place="makkah",
            revelation_order=5, verses_count=1, bismillah_pre=False, source_version=self.sv_meta,
        )
        other_ayah = Ayah.objects.create(
            corpus=other_corpus, surah=other_surah, number_in_surah=1, number_in_corpus=1,
            verse_key="1:1", semantic_words_count=1, juz_number=1, hizb_number=1, rub_number=1,
            manzil_number=1, ruku_number=1, source_version=self.sv_meta,
        )
        other_tok = QuranToken.objects.create(
            corpus=other_corpus, ayah=other_ayah, global_token_index=1, position_in_ayah=1,
            location="1:1:1", token_kind="word", source_version=self.sv_meta,
        )
        ed = ensure_madani_1421h_edition(self.corpus)
        lv = MushafLayoutVersion.objects.create(
            edition=ed, version="staged-v1", source_version=self.sv_layout_dk, layout_source_sha256="x" * 64
        )
        with self.assertRaises(ValidationError):
            MushafPage.objects.create(
                layout_version=lv, page_number=1, first_token=other_tok, last_token=other_tok
            )
        p1 = MushafPage.objects.create(
            layout_version=lv, page_number=1, first_token=self.tokens[0], last_token=self.tokens[3]
        )
        with self.assertRaises(ValidationError):
            MushafLine.objects.create(
                layout_version=lv, page=p1, line_number=1, line_type="ayah",
                first_token=other_tok, last_token=other_tok,
            )
        with self.assertRaises(ValidationError):
            MushafLine.objects.create(
                layout_version=lv, page=p1, line_number=2, line_type="surah_name", surah=other_surah
            )

    # 4. Layout version coexistence
    def test_layout_version_coexistence(self):
        r1 = import_mushaf_layout(
            self.corpus, primary_db_path=self.dk_db, source_version=self.sv_layout_dk,
            version_label="v1", strict_1421h=False,
        )
        sv2 = SourceVersion.objects.create(
            resource=self.res_layout_dk, version_label="qul-1421h-v2",
            archive_filename="dk-15-v2.db.zip", archive_sha256="d" * 64,
            rights_status="unresolved_gate", rights_cleared=False,
        )
        r2 = import_mushaf_layout(
            self.corpus, primary_db_path=self.dk_db, source_version=sv2,
            version_label="v2", strict_1421h=False, activate=True,
        )
        lv1 = MushafLayoutVersion.objects.get(pk=r1["layout_version_id"])
        lv2 = MushafLayoutVersion.objects.get(pk=r2["layout_version_id"])
        self.assertFalse(lv1.is_active)
        self.assertTrue(lv2.is_active)
        self.assertEqual(lv1.pages.count(), 3)
        self.assertEqual(lv2.pages.count(), 3)
        self.assertEqual(MushafPage.objects.count(), 6)

    # 5. Query services: page/line/token/ayah/division navigation & split ayahs
    def test_query_and_navigation_services(self):
        res = import_mushaf_layout(
            self.corpus, primary_db_path=self.dk_db, source_version=self.sv_layout_dk, strict_1421h=False
        )
        lv = MushafLayoutVersion.objects.get(pk=res["layout_version_id"])

        adj1 = get_adjacent_pages(lv, 1)
        self.assertIsNone(adj1["previous_page"])
        self.assertEqual(adj1["next_page"], 2)
        adj3 = get_adjacent_pages(lv, 3)
        self.assertEqual(adj3["previous_page"], 2)
        self.assertIsNone(adj3["next_page"])

        p2 = get_mushaf_page(lv, 2)
        self.assertEqual(p2.line_count, 4)
        lines2 = get_mushaf_page_lines(lv, 2)
        self.assertEqual([ln.line_type for ln in lines2], ["surah_name", "basmallah", "ayah", "ayah"])
        toks_l3 = get_tokens_for_line(lines2[2], script_codes=["qpc_hafs", "digital_khatt_v2"])
        self.assertEqual(len(toks_l3), 4)
        self.assertIn("digital_khatt_v2", toks_l3[0]["scripts"])

        # Ayah 2:2 splits across Page 2 and Page 3
        ayahs_p2 = get_ayahs_on_page(lv, 2)
        self.assertEqual([a["verse_key"] for a in ayahs_p2], ["2:1", "2:2"])
        self.assertTrue(ayahs_p2[1]["is_split_across_pages"])
        self.assertTrue(ayahs_p2[1]["starts_on_page"])
        self.assertFalse(ayahs_p2[1]["ends_on_page"])

        ayahs_p3 = get_ayahs_on_page(lv, 3)
        self.assertEqual([a["verse_key"] for a in ayahs_p3], ["2:2", "9:1"])
        self.assertTrue(ayahs_p3[0]["is_split_across_pages"])
        self.assertFalse(ayahs_p3[0]["starts_on_page"])
        self.assertTrue(ayahs_p3[0]["ends_on_page"])

        a2_2_res = resolve_ayah_to_page_and_line(lv, "S2V2")
        self.assertEqual(a2_2_res["pages_spanned"], [2, 3])
        self.assertEqual(a2_2_res["start_page"], 2)
        self.assertEqual(a2_2_res["end_page"], 3)

        tok_res = resolve_token_to_page_and_line(lv, "2:2:3")
        self.assertEqual(tok_res["page_number"], 3)
        self.assertEqual(tok_res["line_number"], 1)

        div_j10 = resolve_division_to_page_and_token(lv, "juz", 10)
        self.assertEqual(div_j10["start_page"], 3)
        self.assertEqual(div_j10["first_ayah"], "9:1")

        div_sajda = resolve_division_to_page_and_token(lv, "sajda", 1)
        self.assertEqual(div_sajda["start_page"], 2)
        self.assertEqual(div_sajda["first_ayah"], "2:2")

    # 6. RenderProfile compatibility, font mismatch, flexible vs printed, blocked header, QPC V2 private gate
    def test_render_profile_compatibility_and_restrictions(self):
        res = import_mushaf_layout(
            self.corpus, primary_db_path=self.dk_db, source_version=self.sv_layout_dk, strict_1421h=False
        )
        lv = MushafLayoutVersion.objects.get(pk=res["layout_version_id"])

        # Valid DK printed profile
        p_dk = register_render_profile(
            corpus=self.corpus, code="madani-1421h-dk-v2", version="v1",
            display_name="DK V2", reading_mode="printed_fixed_page",
            script_variant=self.sv_dk_script, layout_version=lv,
            font_pack=self.fp_dk, surah_header_pack=self.hp_surah, juz_header_pack=self.hp_juz,
            rendering_engine="dk_opentype_jalt_basm", algorithm_version="dk-ot-v2.0",
        )
        self.assertEqual(p_dk.validation_status, "validated")
        self.assertFalse(p_dk.distribution_eligible)

        # Valid Flexible Unicode profile (NO layout_version!)
        p_flex = register_render_profile(
            corpus=self.corpus, code="flexible-unicode-qpc-hafs", version="v1",
            display_name="Flex", reading_mode="flexible_reflow",
            script_variant=self.sv_hafs_script, layout_version=None,
            font_pack=self.fp_hafs, surah_header_pack=self.hp_surah, juz_header_pack=self.hp_juz,
            rendering_engine="flexible_unicode_flow", algorithm_version="flex-unicode-v1.0",
        )
        self.assertIsNone(p_flex.layout_version)

        # Flexible profile MUST reject fixed layout_version
        with self.assertRaises(RenderProfileError):
            register_render_profile(
                corpus=self.corpus, code="bad-flex", version="v1",
                display_name="Bad Flex", reading_mode="flexible_reflow",
                script_variant=self.sv_hafs_script, layout_version=lv,
                font_pack=self.fp_hafs, rendering_engine="flexible_unicode_flow", algorithm_version="v1",
            )

        # Mismatched font (Hafs font with DK script) MUST be rejected
        with self.assertRaises(RenderProfileError):
            register_render_profile(
                corpus=self.corpus, code="bad-font", version="v1",
                display_name="Bad Font", reading_mode="printed_fixed_page",
                script_variant=self.sv_dk_script, layout_version=lv,
                font_pack=self.fp_hafs, rendering_engine="dk_opentype_jalt_basm", algorithm_version="v1",
            )

        # Blocked header asset (QCF_SurahHeader_COLOR-Regular) MUST be rejected
        with self.assertRaises(RenderProfileError):
            register_render_profile(
                corpus=self.corpus, code="bad-header", version="v1",
                display_name="Bad Header", reading_mode="printed_fixed_page",
                script_variant=self.sv_dk_script, layout_version=lv,
                font_pack=self.fp_dk, surah_header_pack=self.hp_blocked,
                rendering_engine="dk_opentype_jalt_basm", algorithm_version="v1",
            )

        # QPC V2 research profile MUST require is_private_research_only=True
        with self.assertRaises(RenderProfileError):
            register_render_profile(
                corpus=self.corpus, code="bad-qpc", version="v1",
                display_name="Bad QPC", reading_mode="printed_fixed_page",
                script_variant=self.sv_qpc_script, layout_version=lv,
                font_pack=self.fp_qpc, rendering_engine="qpc_v2_page_font_research",
                algorithm_version="v1", is_private_research_only=False,
            )

    # 7. Canonical 1421H page search & oracle
    def test_canonical_1421h_page_search_and_oracle(self):
        res = import_mushaf_layout(
            self.corpus, primary_db_path=self.dk_db, source_version=self.sv_layout_dk, strict_1421h=False
        )
        lv = MushafLayoutVersion.objects.get(pk=res["layout_version_id"])
        build_search_profile_version(self.corpus, script_variant=self.sv_hafs_script, include_legacy_compat=False)

        oracle = build_1421h_page_search_oracle(lv)
        self.assertEqual(oracle["page_count"], 3)
        self.assertEqual(oracle["pages"][1]["verse_keys"], ["2:1", "2:2"])
        self.assertEqual(oracle["pages"][2]["verse_keys"], ["2:2", "9:1"])

        s_p2 = search_ayahs_on_mushaf_page(lv, 2, sajda_only=True)
        self.assertEqual([r["verse_key"] for r in s_p2["results"]], ["2:2"])

        s_p3_s9 = search_ayahs_on_mushaf_page(lv, 3, surah_number=9)
        self.assertEqual([r["verse_key"] for r in s_p3_s9["results"]], ["9:1"])

        ver = verify_1421h_page_search(self.corpus, lv)
        self.assertEqual(ver["canonical_1421h_page_search"]["pages_verified"], 3)

    # 8. Frozen layout & render profile release pinning, rollback, and bulk immutability guards
    def test_release_pinning_reproducibility_rollback_and_bulk_immutability(self):
        res = import_mushaf_layout(
            self.corpus, primary_db_path=self.dk_db, source_version=self.sv_layout_dk,
            version_label="v1", strict_1421h=False,
        )
        lv1 = MushafLayoutVersion.objects.get(pk=res["layout_version_id"])
        p_dk_v1 = register_render_profile(
            corpus=self.corpus, code="madani-1421h-dk-v2", version="v1",
            display_name="DK V2", reading_mode="printed_fixed_page",
            script_variant=self.sv_dk_script, layout_version=lv1,
            font_pack=self.fp_dk, surah_header_pack=self.hp_surah, juz_header_pack=self.hp_juz,
            rendering_engine="dk_opentype_jalt_basm", algorithm_version="dk-ot-v2.0",
        )
        p_qpc = register_render_profile(
            corpus=self.corpus, code="madani-1421h-qpc-v2-research", version="v1",
            display_name="QPC V2 Research", reading_mode="printed_fixed_page",
            script_variant=self.sv_qpc_script, layout_version=lv1,
            font_pack=self.fp_qpc, rendering_engine="qpc_v2_page_font_research",
            algorithm_version="qpc-v2-research-v1.0", is_private_research_only=True,
        )

        # Public rights gate rejects private QPC V2 profile
        r_pub = ContentRelease.objects.create(release_id="pub-gate-test", corpus=self.corpus)
        pin_source_version(r_pub, self.sv_meta)
        pin_render_profile(r_pub, p_qpc)
        with self.assertRaises(ReleaseLifecycleError):
            validate_release(r_pub, require_public_rights=True, validate_corpus=False)

        # Publish R1 pinning lv1 + p_dk_v1
        r1 = ContentRelease.objects.create(release_id="p4-r1", corpus=self.corpus)
        pin_source_version(r1, self.sv_layout_dk)
        pin_mushaf_layout(r1, lv1)
        pin_render_profile(r1, p_dk_v1)
        validate_release(r1, require_public_rights=False, validate_corpus=False)
        approve_release(r1)
        ch = ReleaseChannel.objects.create(code="p4-test-ch", corpus=self.corpus)
        publish_release(r1, channel=ch, actor="tester", validate_corpus=False)

        resolved_r1_before = resolve_release_inputs(r1)
        self.assertEqual(resolved_r1_before["mushaf_layouts"][0]["version"], "v1")
        self.assertEqual(resolved_r1_before["render_profiles"][0]["version"], "v1")

        # Create newer layout v2, newer font pack v2, and newer profile v2 — R1 stays invariant!
        sv_l2 = SourceVersion.objects.create(
            resource=self.res_layout_dk, version_label="qul-1421h-v2",
            archive_filename="dk-v2.zip", archive_sha256="e" * 64,
            rights_status="unresolved_gate", rights_cleared=False,
        )
        res2 = import_mushaf_layout(
            self.corpus, primary_db_path=self.dk_db, source_version=sv_l2,
            version_label="v2", strict_1421h=False,
        )
        lv2 = MushafLayoutVersion.objects.get(pk=res2["layout_version_id"])
        fp_dk_v2 = self._create_asset_pack("font-digital-khatt-v2", "2.0", "font_binary", cleared=True)
        ScriptFontCompatibility.objects.create(
            script_variant=self.sv_dk_script, font_pack=fp_dk_v2,
            compatibility_status="compatible", cmap_coverage_passed=True, missing_codepoints_count=0,
        )
        p_dk_v2 = register_render_profile(
            corpus=self.corpus, code="madani-1421h-dk-v2", version="v2",
            display_name="DK V2.1", reading_mode="printed_fixed_page",
            script_variant=self.sv_dk_script, layout_version=lv2,
            font_pack=fp_dk_v2, surah_header_pack=self.hp_surah, juz_header_pack=self.hp_juz,
            rendering_engine="dk_opentype_jalt_basm", algorithm_version="dk-ot-v2.1",
        )

        verify_release_reproducibility(r1)
        self.assertEqual(resolve_release_inputs(r1), resolved_r1_before)

        # Publish R2 with v2, rollback to R1, and create restorative R3
        r2 = ContentRelease.objects.create(release_id="p4-r2", corpus=self.corpus, predecessor=r1)
        pin_source_version(r2, sv_l2)
        pin_mushaf_layout(r2, lv2)
        pin_render_profile(r2, p_dk_v2)
        validate_release(r2, require_public_rights=False, validate_corpus=False)
        approve_release(r2)
        publish_release(r2, channel=ch, actor="tester", validate_corpus=False)

        rollback_channel(ch, r1, actor="tester", reason="Restore v1 layout/profile")
        self.assertEqual(ch.active_release_id, r1.id)

        r3 = create_restorative_release(r1, "p4-r3", predecessor=r2)
        validate_release(r3, require_public_rights=False, validate_corpus=False)
        approve_release(r3)
        publish_release(r3, channel=ch, actor="tester", validate_corpus=False)
        res_r3 = resolve_release_inputs(r3)
        self.assertEqual(res_r3["mushaf_layouts"], resolved_r1_before["mushaf_layouts"])
        self.assertEqual(res_r3["render_profiles"], resolved_r1_before["render_profiles"])

        # Bulk ORM immutability guards cannot be bypassed!
        with self.assertRaises(ImmutableRecordError):
            MushafLayoutVersion.objects.filter(pk=lv1.pk).update(content_sha256="0" * 64)
        with self.assertRaises(ImmutableRecordError):
            MushafLayoutVersion.objects.filter(pk=lv1.pk).delete()
        with self.assertRaises(ImmutableRecordError):
            MushafPage.objects.filter(layout_version=lv1).update(line_count=99)
        with self.assertRaises(ImmutableRecordError):
            MushafLine.objects.filter(layout_version=lv1).delete()
        with self.assertRaises(ImmutableRecordError):
            RenderProfile.objects.filter(pk=p_dk_v1.pk).update(algorithm_version="tampered")
        with self.assertRaises(ImmutableRecordError):
            AssetPack.objects.filter(pk=self.fp_dk.pk).update(manifest_sha256="9" * 64)
        with self.assertRaises(ImmutableRecordError):
            AssetFile.objects.filter(pack=self.fp_dk).delete()
        with self.assertRaises(ImmutableRecordError):
            ContentReleaseMushafLayout.objects.filter(release=r1).delete()
        with self.assertRaises(ImmutableRecordError):
            ContentReleaseRenderProfile.objects.filter(release=r1).update(pinned_algorithm_version="tampered")

    # 9. Reusable Reader Data Contract & visibility isolation
    def test_reader_contract_builder_and_visibility_isolation(self):
        res = import_mushaf_layout(
            self.corpus, primary_db_path=self.dk_db, source_version=self.sv_layout_dk, strict_1421h=False
        )
        lv = MushafLayoutVersion.objects.get(pk=res["layout_version_id"])
        register_render_profile(
            corpus=self.corpus, code="madani-1421h-dk-v2", version="v1",
            display_name="DK V2", reading_mode="printed_fixed_page",
            script_variant=self.sv_dk_script, layout_version=lv,
            font_pack=self.fp_dk, rendering_engine="dk_opentype_jalt_basm", algorithm_version="dk-ot-v2.0",
        )
        # Fail-closed: cannot request private_preview or QPC V2 research without explicit authorization
        with self.assertRaises(PermissionDenied):
            build_reader_contract_dataset(self.corpus, self.tmp / "bad_pub", visibility="private_preview")
        with self.assertRaises(PermissionError):
            build_reader_contract_dataset(self.corpus, self.tmp / "bad_qpc", include_qpc_v2_research=True)

        # Public-eligible export succeeds without QPC V2 glyph strings or private preview data
        out_pub = self.tmp / "pub_contract"
        summary = build_reader_contract_dataset(self.corpus, out_pub, layout_version=lv)
        self.assertEqual(summary["status"], "PASS")
        self.assertEqual(summary["written_pages"], 3)
        manifest = json.loads((out_pub / "manifest.json").read_text(encoding="utf-8"))
        self.assertFalse(manifest["containsPrivatePreviewData"])
        self.assertFalse(manifest["includesQpcV2Research"])
        p1_data = json.loads((out_pub / "pages/p1.json").read_text(encoding="utf-8"))
        self.assertNotIn("q", p1_data["lines"][1]["tokens"][0])
        self.assertIsNone(p1_data["lines"][0]["headerLigature"])  # Surah 1 fallback

    # 10. Django Admin bounded inspection
    def test_phase4_admin_views(self):
        res = import_mushaf_layout(
            self.corpus, primary_db_path=self.dk_db, source_version=self.sv_layout_dk, strict_1421h=False
        )
        lv = MushafLayoutVersion.objects.get(pk=res["layout_version_id"])
        register_render_profile(
            corpus=self.corpus, code="madani-1421h-dk-v2", version="v1",
            display_name="DK V2", reading_mode="printed_fixed_page",
            script_variant=self.sv_dk_script, layout_version=lv,
            font_pack=self.fp_dk, rendering_engine="dk_opentype_jalt_basm", algorithm_version="dk-ot-v2.0",
        )
        User = get_user_model()
        admin_u = User.objects.create_superuser("p4admin", "p4@example.com", "pass12345!")
        client = Client(HTTP_HOST="127.0.0.1")
        client.force_login(admin_u)
        for name in (
            "admin:quran_core_mushafedition_changelist",
            "admin:quran_core_mushaflayoutversion_changelist",
            "admin:quran_core_mushafpage_changelist",
            "admin:quran_core_mushafline_changelist",
            "admin:quran_core_renderprofile_changelist",
            "admin:quran_core_contentreleasemushaflayout_changelist",
            "admin:quran_core_contentreleaserenderprofile_changelist",
        ):
            resp = client.get(reverse(name))
            self.assertEqual(resp.status_code, 200, f"Admin view {name} failed with {resp.status_code}")
