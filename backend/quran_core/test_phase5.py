"""Automated Phase 5 backend tests for deterministic schema-v2 publishing, isolation, and immutability."""

from __future__ import annotations

import datetime
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import TestCase

from quran_core.exceptions import ContentPublishError
from quran_core.models import (
    AssetFile,
    AssetPack,
    Ayah,
    AyahSearchProfile,
    ContentRelease,
    MushafEdition,
    MushafLayoutVersion,
    MushafLine,
    MushafPage,
    MutashabihatOccurrence,
    MutashabihatPhrase,
    QuranCorpus,
    QuranDivision,
    QuranToken,
    RenderProfile,
    ScriptFontCompatibility,
    ScriptVariant,
    SearchProfileVersion,
    SourceImportBatch,
    SourceResource,
    SourceVersion,
    Surah,
    TokenScriptText,
    canonical_json_sha256,
)
from quran_core.services.font_optimization import (
    convert_digital_khatt_otf_to_woff2,
    register_digital_khatt_woff2_pack_and_profile,
)
from quran_core.services.publisher import (
    compose_standard_content_release,
    publish_content_release,
)
from quran_core.services.signing import (
    generate_ed25519_keypair_files,
    generate_ephemeral_signing_key,
)
from quran_core.services.releases import (
    approve_release,
    pin_asset_pack,
    pin_mushaf_layout,
    pin_mutashabihat_snapshot,
    pin_render_profile,
    pin_script_variant,
    pin_search_profile,
    pin_source_version,
    publish_release,
    validate_release,
)


class Phase5SchemaV2PublisherTests(TestCase):
    """Comprehensive tests for schema-v2 publishing, public/private isolation, and pack reuse."""

    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.tmp_path = Path(self.tmp.name)
        self.font_dir = self.tmp_path / "fonts"
        self.font_dir.mkdir(parents=True, exist_ok=True)

        # Synthetic font binary bytes (exact deterministic fixtures)
        self.font_blobs = {
            "fonts/DigitalKhattV2.woff2": b"wOF2-synthetic-dk-v2-font-payload-0001",
            "fonts/UthmanicHafs_V22.woff2": b"wOF2-synthetic-hafs-v22-font-payload-0002",
            "headers/header-surah-name.woff2": b"wOF2-synthetic-surah-header-payload-0003",
            "headers/header-juz.woff2": b"wOF2-synthetic-juz-header-payload-0004",
        }
        for rel, data in self.font_blobs.items():
            p = self.font_dir / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(data)

        # Synthetic ephemeral test Ed25519 keys (separate trust domains; never real production keys)
        self.prod_test_key = generate_ephemeral_signing_key(
            "test-prod-k1", trust_domain="production", seed_bytes=bytes([0x11]) * 32
        )
        self.dev_test_key = generate_ephemeral_signing_key(
            "test-dev-k1", trust_domain="private_development", seed_bytes=bytes([0x22]) * 32
        )

    def _make_source(
        self,
        code: str,
        kind: str,
        *,
        rights_cleared: bool,
        rights_status: str | None = None,
        required_attribution: str = "Synthetic Test Resource Attribution",
    ) -> SourceVersion:
        res, _ = SourceResource.objects.get_or_create(
            code=code,
            defaults={
                "provider": "Synthetic QA",
                "display_name": f"Resource {code}",
                "official_url": f"https://example.invalid/{code}",
                "resource_kind": kind,
                "default_authors": "Synthetic Authors",
            },
        )
        return SourceVersion.objects.create(
            resource=res,
            version_label="test-v1",
            upstream_updated_on=datetime.date(2026, 12, 10),
            archive_filename=f"{code}.zip",
            archive_sha256=hashlib.sha256(f"{code}-{rights_cleared}".encode()).hexdigest(),
            extracted_sha256=hashlib.sha256(f"ext-{code}-{rights_cleared}".encode()).hexdigest(),
            original_authors="Synthetic Authors",
            required_attribution=required_attribution,
            copyright_notice="Synthetic Copyright",
            license_name="CC BY 4.0" if rights_cleared else "Unspecified (licence: null)",
            license_url="https://creativecommons.org/licenses/by/4.0/" if rights_cleared else "",
            upstream_licence_field="CC-BY-4.0" if rights_cleared else "null",
            license_evidence="Synthetic test fixture",
            rights_status=rights_status or ("cleared_with_attribution" if rights_cleared else "unresolved_gate"),
            rights_cleared=rights_cleared,
        )

    def _build_fixture_corpus(
        self,
        corpus_code: str = "hafs-synth-test",
        *,
        rights_cleared: bool = True,
        approve_mutashabihat: bool = False,
        missing_attribution: bool = False,
    ) -> dict:
        sv_meta = self._make_source(
            f"meta-{corpus_code}",
            "quran_metadata",
            rights_cleared=rights_cleared,
            required_attribution="" if missing_attribution else "Meta Attribution",
        )
        sv_hafs = self._make_source(f"hafs-{corpus_code}", "quran_script", rights_cleared=rights_cleared)
        sv_dk = self._make_source(f"dk-{corpus_code}", "quran_script", rights_cleared=rights_cleared)
        sv_layout = self._make_source(f"layout-{corpus_code}", "mushaf_layout", rights_cleared=rights_cleared)
        sv_mut = self._make_source(f"mut-{corpus_code}", "mutashabihat", rights_cleared=rights_cleared)
        sv_f_dk = self._make_source(f"f-dk-{corpus_code}", "font_binary", rights_cleared=rights_cleared)
        sv_f_hafs = self._make_source(f"f-hafs-{corpus_code}", "font_binary", rights_cleared=rights_cleared)
        sv_h_surah = self._make_source(f"h-surah-{corpus_code}", "header_asset", rights_cleared=rights_cleared)
        sv_h_juz = self._make_source(f"h-juz-{corpus_code}", "header_asset", rights_cleared=rights_cleared)

        corpus = QuranCorpus.objects.create(
            code=corpus_code,
            name_arabic="مصحف اختباري",
            name_english="Synthetic Corpus",
            counting_tradition="kufi",
            expected_surah_count=1,
            expected_ayah_count=2,
            expected_token_count=6,
            expected_semantic_word_count=4,
            is_default=False,
        )
        surah = Surah.objects.create(
            corpus=corpus,
            surah_number=1,
            legacy_surah_id=None,
            name_arabic="الفاتحة",
            name_without_tashkeel="الفاتحة",
            name_simple="Al-Fatihah",
            name_transliterated="Al-Fatihah",
            revelation_place="makkah",
            revelation_order=1,
            verses_count=2,
            bismillah_pre=False,
            source_version=sv_meta,
        )
        a1 = Ayah.objects.create(
            corpus=corpus,
            surah=surah,
            number_in_surah=1,
            number_in_corpus=1,
            verse_key="1:1",
            legacy_verse_pk=None,
            legacy_verse_id=None,
            semantic_words_count=2,
            juz_number=1,
            hizb_number=1,
            rub_number=1,
            manzil_number=1,
            ruku_number=1,
            sajda_number=None,
            sajda_type="",
            source_version=sv_meta,
        )
        a2 = Ayah.objects.create(
            corpus=corpus,
            surah=surah,
            number_in_surah=2,
            number_in_corpus=2,
            verse_key="1:2",
            legacy_verse_pk=None,
            legacy_verse_id=None,
            semantic_words_count=2,
            juz_number=1,
            hizb_number=1,
            rub_number=1,
            manzil_number=1,
            ruku_number=1,
            sajda_number=1,
            sajda_type="recommended",
            source_version=sv_meta,
        )
        for dtype in ("juz", "hizb", "rub", "manzil", "ruku"):
            QuranDivision.objects.create(
                corpus=corpus,
                division_type=dtype,
                number=1,
                first_ayah=a1,
                last_ayah=a2,
                verses_count=2,
                source_version=sv_meta,
            )

        # 6 canonical tokens (preserving NFD hamza & CGJ U+034F in DK!)
        tok_specs = [
            (a1, 1, 1, "1:1:1", "word", "بِسْمِ", "بِسْمِ"),
            (a1, 2, 2, "1:1:2", "word", "ٱللَّهِ", "ٱللَّهِ\u034f"),
            (a1, 3, 3, "1:1:3", "end_marker", "١", "۝١"),
            (a2, 4, 1, "1:2:1", "word", "ٱلْحَمْدُ", "ٱلْحَمْدُ"),
            (a2, 5, 2, "1:2:2", "word", "لِلَّهِ", "لِلَّهِ ا\u0654"),  # NFD hamza + internal space preserved!
            (a2, 6, 3, "1:2:3", "end_marker", "٢", "۝٢"),
        ]
        tokens = []
        for ayah, gidx, pos, loc, kind, _, _ in tok_specs:
            tokens.append(
                QuranToken.objects.create(
                    corpus=corpus,
                    ayah=ayah,
                    global_token_index=gidx,
                    position_in_ayah=pos,
                    location=loc,
                    token_kind=kind,
                    source_version=sv_hafs,
                )
            )

        sv_var_hafs = ScriptVariant.objects.create(
            corpus=corpus,
            code="qpc_hafs",
            version="test-v1",
            display_name="Hafs Test",
            encoding_kind="unicode",
            unicode_policy="preserve_raw",
            token_join_separator=" ",
            is_canonical_copy_text=True,
            is_searchable_text=True,
            source_version=sv_hafs,
            token_count=len(tok_specs),
            content_sha256=canonical_json_sha256([s[5] for s in tok_specs]),
            validation_status="staged",
            distribution_eligible=rights_cleared,
            is_active=True,
        )
        sv_var_dk = ScriptVariant.objects.create(
            corpus=corpus,
            code="digital_khatt_v2",
            version="test-v1",
            display_name="DK V2 Test",
            encoding_kind="unicode",
            unicode_policy="preserve_raw_dk_nfd",
            token_join_separator=" ",
            is_canonical_copy_text=False,
            is_searchable_text=False,
            source_version=sv_dk,
            token_count=len(tok_specs),
            content_sha256=canonical_json_sha256([s[6] for s in tok_specs]),
            validation_status="staged",
            distribution_eligible=rights_cleared,
            is_active=True,
        )
        for tok, spec in zip(tokens, tok_specs):
            TokenScriptText.objects.create(token=tok, script_variant=sv_var_hafs, text_raw=spec[5])
            TokenScriptText.objects.create(token=tok, script_variant=sv_var_dk, text_raw=spec[6])
        sv_var_hafs.validation_status = "validated"
        sv_var_hafs.save()
        sv_var_dk.validation_status = "validated"
        sv_var_dk.save()

        # SearchProfileVersion norm-v1
        spv = SearchProfileVersion.objects.create(
            corpus=corpus,
            code="default-quran-search",
            version="norm-v1-test",
            algorithm_version="norm-v1",
            source_script_variant=sv_var_hafs,
            ayah_count=2,
            profile_sha256=canonical_json_sha256(["1:1", "1:2"]),
            validation_status="staged",
            is_active=True,
        )
        AyahSearchProfile.objects.create(
            profile_version=spv,
            ayah=a1,
            legacy_display_text="بِسْمِ اللَّهِ",
            legacy_plain_text="بسم الله",
            uthmani_words_text="بِسْمِ ٱللَّهِ",
            uthmani_no_tashkeel="بسم ٱلله",
            uthmani_folded="بسم الله",
            derived_sha256=canonical_json_sha256("a1"),
        )
        AyahSearchProfile.objects.create(
            profile_version=spv,
            ayah=a2,
            legacy_display_text="الْحَمْدُ لِلَّهِ",
            legacy_plain_text="الحمد لله",
            uthmani_words_text="ٱلْحَمْدُ لِلَّهِ",
            uthmani_no_tashkeel="ٱلحمد لله",
            uthmani_folded="الحمد لله",
            derived_sha256=canonical_json_sha256("a2"),
        )
        spv.validation_status = "validated"
        spv.save()

        # Layout
        ed = MushafEdition.objects.create(
            corpus=corpus,
            code=f"madani-1421h-15lines-{corpus_code}",
            name_arabic="مصحف اختباري",
            name_english="Synthetic 1421H",
            expected_page_count=1,
            nominal_lines_per_page=15,
            is_default=True,
        )
        layout = MushafLayoutVersion.objects.create(
            edition=ed,
            version="test-layout-v1",
            source_version=sv_layout,
            layout_source_sha256=canonical_json_sha256("layout"),
            content_sha256=canonical_json_sha256("layout-content"),
            page_count=1,
            line_count=3,
            ayah_line_count=2,
            surah_heading_count=1,
            basmallah_line_count=0,
            covered_token_count=6,
            validation_status="staged",
            distribution_eligible=rights_cleared,
            is_active=True,
        )
        page1 = MushafPage.objects.create(
            layout_version=layout,
            page_number=1,
            line_count=3,
            first_token=tokens[0],
            last_token=tokens[-1],
            first_global_token_index=1,
            last_global_token_index=6,
            first_ayah=a1,
            last_ayah=a2,
            primary_juz=1,
            primary_hizb=1,
            primary_rub=1,
        )
        MushafLine.objects.create(
            layout_version=layout, page=page1, line_number=1, line_type="surah_name", is_centered=True, surah=surah
        )
        MushafLine.objects.create(
            layout_version=layout, page=page1, line_number=2, line_type="ayah", is_centered=True,
            first_token=tokens[0], last_token=tokens[2], first_global_token_index=1, last_global_token_index=3,
        )
        MushafLine.objects.create(
            layout_version=layout, page=page1, line_number=3, line_type="ayah", is_centered=False,
            first_token=tokens[3], last_token=tokens[5], first_global_token_index=4, last_global_token_index=6,
        )
        layout.validation_status = "validated"
        layout.save()

        # AssetPacks + AssetFiles
        def make_pack(code, ver, kind, sv, rel, media):
            raw = self.font_blobs[rel]
            sha = hashlib.sha256(raw).hexdigest()
            pack = AssetPack.objects.create(
                code=code,
                version=ver,
                display_name=code,
                pack_tier="tier1_essential",
                asset_kind=kind,
                file_count=1,
                total_raw_bytes=len(raw),
                total_transfer_bytes=len(raw),
                manifest_sha256=canonical_json_sha256([code, ver, sha]),
                source_version=sv,
                distribution_approved=rights_cleared,
            )
            AssetFile.objects.create(
                pack=pack, relative_path=rel, media_type=media, byte_length=len(raw), sha256=sha
            )
            return pack

        fp_dk = make_pack("font-digital-khatt-v2", f"v1-{corpus_code}", "font_binary", sv_f_dk, "fonts/DigitalKhattV2.woff2", "font/woff2")
        fp_hafs = make_pack("font-qpc-hafs-uthmanic", f"v1-{corpus_code}", "font_binary", sv_f_hafs, "fonts/UthmanicHafs_V22.woff2", "font/woff2")
        hp_surah = make_pack("header-surah-name-ccby", f"v1-{corpus_code}", "header_asset", sv_h_surah, "headers/header-surah-name.woff2", "font/woff2")
        hp_juz = make_pack("header-juz-name-ccby", f"v1-{corpus_code}", "header_asset", sv_h_juz, "headers/header-juz.woff2", "font/woff2")

        for sv_var, fp in ((sv_var_dk, fp_dk), (sv_var_hafs, fp_hafs)):
            ScriptFontCompatibility.objects.create(
                script_variant=sv_var,
                font_pack=fp,
                compatibility_status="compatible",
                cmap_coverage_passed=True,
                unique_codepoints_checked=10,
                missing_codepoints_count=0,
                distribution_eligible=rights_cleared,
            )

        rp_dk = RenderProfile.objects.create(
            corpus=corpus,
            code="madani-1421h-dk-v2",
            version="test-v1",
            display_name="DK Printed",
            reading_mode="printed_fixed_page",
            script_variant=sv_var_dk,
            layout_version=layout,
            font_pack=fp_dk,
            surah_header_pack=hp_surah,
            juz_header_pack=hp_juz,
            rendering_engine="dk_opentype_jalt_basm",
            algorithm_version="dk-ot-v2.0",
            is_private_research_only=False,
            distribution_eligible=rights_cleared,
            validation_status="staged",
            is_active=True,
        )
        rp_dk.profile_sha256 = canonical_json_sha256(rp_dk.build_inputs_snapshot())
        rp_dk.validation_status = "validated"
        rp_dk.save()

        rp_flex = RenderProfile.objects.create(
            corpus=corpus,
            code="flexible-unicode-qpc-hafs",
            version="test-v1",
            display_name="Flexible Hafs",
            reading_mode="flexible_reflow",
            script_variant=sv_var_hafs,
            layout_version=None,
            font_pack=fp_hafs,
            surah_header_pack=hp_surah,
            juz_header_pack=hp_juz,
            rendering_engine="flexible_unicode_flow",
            algorithm_version="flex-unicode-v1.0",
            is_private_research_only=False,
            distribution_eligible=rights_cleared,
            validation_status="staged",
            is_active=True,
        )
        rp_flex.profile_sha256 = canonical_json_sha256(rp_flex.build_inputs_snapshot())
        rp_flex.validation_status = "validated"
        rp_flex.save()

        # Mutashabihat phrase (either staged or synthetically approved for public-eligible testing)
        batch = SourceImportBatch.objects.create(
            slug=f"mut-batch-{corpus_code}",
            source_version=sv_mut,
            status="validated",
        )
        phrase = MutashabihatPhrase.objects.create(
            corpus=corpus,
            source_version=sv_mut,
            import_batch=batch,
            external_phrase_id=50,
            source_ayah=a1,
            original_source_word_from=1,
            original_source_word_to=2,
            source_word_from=1,
            source_word_to=2,
            source_start_token=tokens[0],
            source_end_token=tokens[1],
            source_range_valid=True,
            source_in_exported_occurrences=True,
            review_status="approved" if approve_mutashabihat else "staged",
            approval_source="local_editorial" if approve_mutashabihat else "unverified",
            reviewed_by="qa-scholar" if approve_mutashabihat else "",
        )
        for idx, (ayah_obj, st_tok, en_tok, is_src) in enumerate(
            [(a1, tokens[0], tokens[1], True), (a2, tokens[3], tokens[4], False)],
            start=1,
        ):
            MutashabihatOccurrence.objects.create(
                corpus=corpus,
                source_version=sv_mut,
                phrase=phrase,
                ayah=ayah_obj,
                original_word_from=1,
                original_word_to=2,
                word_from=1,
                word_to=2,
                start_token=st_tok,
                end_token=en_tok,
                start_global_token_index=st_tok.global_token_index,
                end_global_token_index=en_tok.global_token_index,
                is_source_ayah=is_src,
                raw_sequence_index=idx,
                range_valid=True,
                match_kind="exact_uthmani",
                review_status="approved" if approve_mutashabihat else "staged",
                approval_source="local_editorial" if approve_mutashabihat else "unverified",
                reviewed_by="qa-scholar" if approve_mutashabihat else "",
            )

        return {
            "corpus": corpus,
            "sv_meta": sv_meta,
            "sv_mut": sv_mut,
            "phrase": phrase,
            "tokens": tokens,
            "tok_specs": tok_specs,
        }

    def test_deterministic_public_publish_and_round_trip_and_pack_reuse(self):
        fx = self._build_fixture_corpus("hafs-pub-ok", rights_cleared=True, approve_mutashabihat=True)
        rel_r1 = compose_standard_content_release(
            fx["corpus"], "2026-12-10-r1", require_public_rights=True, strict_corpus_counts=False
        )

        out1 = self.tmp_path / "pub_run_1"
        out2 = self.tmp_path / "pub_run_2"
        rep1 = publish_content_release(
            rel_r1,
            out1,
            publication_mode="public_eligible",
            signing_keys=[self.prod_test_key],
            font_search_dirs=[self.font_dir],
        )
        rep2 = publish_content_release(
            rel_r1,
            out2,
            publication_mode="public_eligible",
            signing_keys=[self.prod_test_key],
            font_search_dirs=[self.font_dir],
        )

        self.assertEqual(rep1["status"], "PASS")
        self.assertTrue(rep1["distributionEligible"])
        self.assertTrue(rep1["deploymentEligible"])
        self.assertFalse(rep1["containsPrivatePreviewData"])
        self.assertEqual(rep1["mutashabihatStatus"], "approved_complete")

        # Byte-identical canonical manifest & every canonical pack across two independent publishes!
        m1_bytes = (out1 / rep1["manifestPath"]).read_bytes()
        m2_bytes = (out2 / rep2["manifestPath"]).read_bytes()
        self.assertEqual(m1_bytes, m2_bytes)
        self.assertEqual(rep1["manifestSha256"], rep2["manifestSha256"])

        manifest = json.loads(m1_bytes.decode("utf-8"))
        self.assertEqual(manifest["schema"], 2)
        self.assertEqual(manifest["publicationMode"], "public_eligible")
        self.assertEqual(len(manifest["packs"]), 10)

        # Verify exact byte-faithful round-trip of DK NFD hamza, CGJ U+034F, and internal spaces
        packs_by_id = {p["id"]: p for p in manifest["packs"]}
        dk_pack = json.loads((out1 / packs_by_id["quran-script-digital-khatt-v2"]["artifacts"][0]["path"]).read_text("utf-8"))
        self.assertEqual(dk_pack["tokens"], [s[6] for s in fx["tok_specs"]])
        self.assertIn("\u034f", dk_pack["tokens"][1])
        self.assertIn("ا\u0654", dk_pack["tokens"][4])

        # Publish R2 changing ONLY non-authoritative radio-catalog into the SAME out1 repo:
        # 9 of 10 packs must reuse identical packSha256 & files on disk!
        rel_r2 = compose_standard_content_release(
            fx["corpus"], "2026-12-10-r2", require_public_rights=True, strict_corpus_counts=False, predecessor=rel_r1
        )
        rep_r2 = publish_content_release(
            rel_r2,
            out1,
            publication_mode="public_eligible",
            signing_keys=[self.prod_test_key],
            release_sequence=2,
            font_search_dirs=[self.font_dir],
            radio_catalog_revision="radio-v2-fixture",
        )
        m_r2 = json.loads((out1 / rep_r2["manifestPath"]).read_text("utf-8"))
        r1_shas = {p["id"]: p["packSha256"] for p in manifest["packs"]}
        r2_shas = {p["id"]: p["packSha256"] for p in m_r2["packs"]}
        unchanged = [pid for pid in r1_shas if r1_shas[pid] == r2_shas[pid]]
        # source-attribution includes releaseId and radio-catalog changed catalogRevision;
        # all 8 Quran/script/layout/search/mutashabihat/render-profiles/font packs are 100% identical!
        self.assertGreaterEqual(len(unchanged), 8)
        for qpid in (
            "quran-core",
            "quran-script-qpc-hafs",
            "quran-script-digital-khatt-v2",
            "mushaf-layout-1421h",
            "quran-search",
            "mutashabihat",
            "render-profiles",
            "font-assets",
        ):
            self.assertEqual(r1_shas[qpid], r2_shas[qpid])
        self.assertNotEqual(r1_shas["radio-catalog"], r2_shas["radio-catalog"])
        self.assertGreaterEqual(rep_r2["reusedArtifactCount"], 11)

    def test_public_eligible_fails_closed_on_unresolved_rights_and_missing_attribution(self):
        fx_unres = self._build_fixture_corpus("hafs-unres", rights_cleared=False, approve_mutashabihat=False)
        rel_unres = compose_standard_content_release(
            fx_unres["corpus"], "2026-12-10-unres", require_public_rights=False, strict_corpus_counts=False
        )
        with self.assertRaises(ContentPublishError) as ctx:
            publish_content_release(
                rel_unres,
                self.tmp_path / "fail_unres",
                publication_mode="public_eligible",
                signing_keys=[self.prod_test_key],
                font_search_dirs=[self.font_dir],
            )
        self.assertIn("FAILED CLOSED", str(ctx.exception))

        # Requesting private_preview Mutashabihat in public_eligible fails closed
        with self.assertRaises(ContentPublishError):
            publish_content_release(
                rel_unres,
                self.tmp_path / "fail_priv_mut",
                publication_mode="public_eligible",
                signing_keys=[self.prod_test_key],
                include_private_preview_mutashabihat=True,
                font_search_dirs=[self.font_dir],
            )

        # Missing attribution fails closed even when rights_cleared=True
        fx_noattr = self._build_fixture_corpus(
            "hafs-noattr", rights_cleared=True, approve_mutashabihat=True, missing_attribution=True
        )
        rel_noattr = compose_standard_content_release(
            fx_noattr["corpus"], "2026-12-10-noattr", require_public_rights=True, strict_corpus_counts=False
        )
        with self.assertRaises(ContentPublishError) as ctx2:
            publish_content_release(
                rel_noattr,
                self.tmp_path / "fail_noattr",
                publication_mode="public_eligible",
                signing_keys=[self.prod_test_key],
                font_search_dirs=[self.font_dir],
            )
        self.assertIn("missing_attribution", str(ctx2.exception))

    def test_empty_mutashabihat_distinguishable_from_approved_and_private_dev_isolation(self):
        fx = self._build_fixture_corpus("hafs-empty-mut", rights_cleared=True, approve_mutashabihat=False)
        rel = compose_standard_content_release(
            fx["corpus"], "2026-12-10-empty-mut", require_public_rights=True, strict_corpus_counts=False
        )
        # Empty approved Mutashabihat is explicitly distinguishable
        out_pub = self.tmp_path / "pub_empty_mut"
        rep = publish_content_release(
            rel,
            out_pub,
            publication_mode="public_eligible",
            signing_keys=[self.prod_test_key],
            font_search_dirs=[self.font_dir],
        )
        self.assertEqual(rep["mutashabihatStatus"], "empty_pending_scholarly_approval")

        # Requiring non-empty approved Mutashabihat fails closed
        with self.assertRaises(ContentPublishError):
            publish_content_release(
                rel,
                self.tmp_path / "pub_req_mut",
                publication_mode="public_eligible",
                signing_keys=[self.prod_test_key],
                require_approved_mutashabihat=True,
                font_search_dirs=[self.font_dir],
            )

        # private_development requires explicit flag
        with self.assertRaises(ContentPublishError):
            publish_content_release(
                rel,
                self.tmp_path / "priv_denied",
                publication_mode="private_development",
                signing_keys=[self.dev_test_key],
                font_search_dirs=[self.font_dir],
            )

        # private_development with private_preview Mutashabihat succeeds and is strictly labeled non-deployable
        out_priv = self.tmp_path / "priv_ok"
        rep_priv = publish_content_release(
            rel,
            out_priv,
            publication_mode="private_development",
            allow_private_development=True,
            signing_keys=[self.dev_test_key],
            include_private_preview_mutashabihat=True,
            font_search_dirs=[self.font_dir],
        )
        self.assertEqual(rep_priv["publicationMode"], "private_development")
        self.assertFalse(rep_priv["distributionEligible"])
        self.assertFalse(rep_priv["deploymentEligible"])
        self.assertTrue(rep_priv["containsPrivatePreviewData"])
        self.assertEqual(rep_priv["mutashabihatStatus"], "private_preview_unapproved")

    def test_refuses_git_repo_output_and_refuses_silent_overwrite(self):
        fx = self._build_fixture_corpus("hafs-immut", rights_cleared=True, approve_mutashabihat=True)
        rel = compose_standard_content_release(
            fx["corpus"], "2026-12-10-immut", require_public_rights=True, strict_corpus_counts=False
        )
        # Refuse publishing inside the Git repository
        repo_path = Path(__file__).resolve().parents[2] / "tmp_forbidden_publish"
        with self.assertRaises(ContentPublishError):
            publish_content_release(
                rel,
                repo_path,
                publication_mode="public_eligible",
                signing_keys=[self.prod_test_key],
                font_search_dirs=[self.font_dir],
            )

        # Refuse silently overwriting an immutable artifact path with tampered bytes
        out_dir = self.tmp_path / "immut_overwrite"
        rep = publish_content_release(
            rel,
            out_dir,
            publication_mode="public_eligible",
            signing_keys=[self.prod_test_key],
            font_search_dirs=[self.font_dir],
        )
        manifest_file = out_dir / rep["manifestPath"]
        manifest_file.write_bytes(b'{"tampered":true}')
        with self.assertRaises(ContentPublishError) as ctx:
            publish_content_release(
                rel,
                out_dir,
                publication_mode="public_eligible",
                signing_keys=[self.prod_test_key],
                font_search_dirs=[self.font_dir],
            )
        self.assertIn("silently overwrite", str(ctx.exception))

    def test_frozen_pins_ignore_post_publish_live_mutations(self):
        fx = self._build_fixture_corpus("hafs-frozen", rights_cleared=True, approve_mutashabihat=True)
        rel = compose_standard_content_release(
            fx["corpus"], "2026-12-10-frozen", require_public_rights=True, strict_corpus_counts=False
        )
        out1 = self.tmp_path / "frozen_before"
        rep1 = publish_content_release(
            rel,
            out1,
            publication_mode="public_eligible",
            signing_keys=[self.prod_test_key],
            font_search_dirs=[self.font_dir],
        )

        # Mutate live SourceVersion.rights_cleared and live MutashabihatPhrase.review_status AFTER publish
        SourceVersion.objects.filter(pk=fx["sv_meta"].pk).update(rights_cleared=False, rights_status="unresolved_gate")
        phrase = fx["phrase"]
        phrase.review_status = "blocked"
        phrase.approval_source = "unverified"
        phrase.save()

        # Re-publishing the SAME locked release must read FROZEN pins and produce byte-identical output!
        out2 = self.tmp_path / "frozen_after"
        rep2 = publish_content_release(
            rel,
            out2,
            publication_mode="public_eligible",
            signing_keys=[self.prod_test_key],
            font_search_dirs=[self.font_dir],
        )
        self.assertEqual(rep1["manifestSha256"], rep2["manifestSha256"])
        self.assertEqual((out1 / rep1["manifestPath"]).read_bytes(), (out2 / rep2["manifestPath"]).read_bytes())

    def test_management_command_executes_cleanly(self):
        from io import StringIO

        fx = self._build_fixture_corpus("hafs-cmd", rights_cleared=True, approve_mutashabihat=True)
        compose_standard_content_release(
            fx["corpus"], "2026-12-10-cmd-r1", require_public_rights=True, strict_corpus_counts=False
        )
        key_dir = self.tmp_path / "cmd_keys"
        key_meta = generate_ed25519_keypair_files(
            "test-cmd-dev-k1", "private_development", key_dir
        )
        out_dir = self.tmp_path / "cmd_out"
        stdout_buf = StringIO()
        call_command(
            "publish_quran_content_release",
            "--release-id",
            "2026-12-10-cmd-r1",
            "--output-dir",
            str(out_dir),
            "--publication-mode",
            "private_development",
            "--allow-private-development",
            "--signing-key",
            f"test-cmd-dev-k1:{key_meta['privateKeyPath']}",
            "--font-dir",
            str(self.font_dir),
            stdout=stdout_buf,
        )
        parsed = json.loads(stdout_buf.getvalue())
        self.assertEqual(parsed["status"], "PASS")
        self.assertTrue((out_dir / "releases/2026-12-10-cmd-r1/manifest.json").is_file())
        self.assertTrue((out_dir / "releases/2026-12-10-cmd-r1/manifest.sig.json").is_file())
        self.assertTrue((out_dir / "channels/private-dev.sig.json").is_file())
        attr_pack_path = next(p["path"] for p in parsed["packs"] if p["packId"] == "source-attribution")
        attr_data = json.loads((out_dir / attr_pack_path).read_text("utf-8"))
        self.assertEqual(attr_data["packId"], "source-attribution")
        self.assertTrue(any(r["isFirstParty"] for r in attr_data["resources"]))

    def test_rejects_restricted_qpc_v2_glyph_script_and_private_profile_in_core_release(self):
        fx = self._build_fixture_corpus("hafs-qpc-block", rights_cleared=True, approve_mutashabihat=True)
        sv_qpc_src = self._make_source("qpc-v2-blocked", "quran_script", rights_cleared=False)
        sv_qpc = ScriptVariant.objects.create(
            corpus=fx["corpus"],
            code="qpc_v2_glyph",
            version="test-v1",
            display_name="QPC V2 Restricted",
            encoding_kind="page_font_glyph",
            unicode_policy="pua_page_bound",
            token_join_separator="",
            is_canonical_copy_text=False,
            is_searchable_text=False,
            source_version=sv_qpc_src,
            token_count=6,
            content_sha256=canonical_json_sha256("qpc-glyphs"),
            validation_status="validated",
            distribution_eligible=False,
            is_active=True,
        )
        rel = ContentRelease.objects.create(
            release_id="2026-12-10-qpc-bad",
            schema_version=2,
            corpus=fx["corpus"],
            status="draft",
        )
        for sv in ScriptVariant.objects.filter(corpus=fx["corpus"]):
            pin_script_variant(rel, sv)
        pin_search_profile(rel, SearchProfileVersion.objects.filter(corpus=fx["corpus"]).first())
        pin_mushaf_layout(rel, MushafLayoutVersion.objects.filter(edition__corpus=fx["corpus"]).first())
        for rp in RenderProfile.objects.filter(corpus=fx["corpus"]):
            pin_render_profile(rel, rp)
        for ap in AssetPack.objects.filter(version__endswith="hafs-qpc-block"):
            pin_asset_pack(rel, ap)
        pin_source_version(rel, fx["sv_meta"])
        validate_release(rel, require_public_rights=False, validate_corpus=False)
        approve_release(rel)
        publish_release(rel, require_public_rights=False, validate_corpus=False)
        with self.assertRaises(ContentPublishError) as ctx:
            publish_content_release(
                rel,
                self.tmp_path / "qpc_blocked_out",
                publication_mode="private_development",
                allow_private_development=True,
                signing_keys=[self.dev_test_key],
                font_search_dirs=[self.font_dir],
            )
        self.assertIn("qpc_v2_glyph", str(ctx.exception))
