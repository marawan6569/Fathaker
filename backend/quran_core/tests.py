"""Comprehensive Phase 1 test suite for Fathaker V2 Quran Core."""

from __future__ import annotations

import json
import tempfile
from pathlib import Path
from unittest import mock

from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError
from django.db import IntegrityError, connection, transaction
from django.db.models import ProtectedError
from django.test import Client, TestCase, override_settings
from django.test.utils import CaptureQueriesContext
from django.urls import reverse

from verses.models import Audio as LegacyAudio
from verses.models import Surah as LegacySurah
from verses.models import Verse as LegacyVerse

from .exceptions import (
    FoundationImportError,
    ImmutableRecordError,
    ReleaseLifecycleError,
    SourceVersionConflictError,
    UnsafeDatabaseTargetError,
)
from .models import (
    AssetFile,
    AssetPack,
    Ayah,
    ContentRelease,
    ContentReleaseAssetPack,
    ContentReleaseCorrection,
    ContentReleaseSourceVersion,
    EditorialCorrection,
    QuranCorpus,
    QuranDivision,
    QuranToken,
    RawSourceRecord,
    ReleaseChannel,
    SourceImportBatch,
    SourceResource,
    SourceVersion,
    Surah,
)
from .safety import assert_disposable_database, is_protected_sqlite_path
from .services.importer import import_hafs_foundation
from .services.legacy_compat import reconcile_legacy_mapping
from .services.releases import (
    approve_release,
    create_restorative_release,
    pin_asset_pack,
    pin_editorial_correction,
    pin_source_version,
    publish_release,
    resolve_release_inputs,
    rollback_channel,
    validate_release,
    verify_release_reproducibility,
)
from .services.validation import validate_corpus_integrity


def _make_source_version(
    code: str = "qul-test-meta",
    version_label: str = "v1",
    sha: str = "a" * 64,
    *,
    resource_kind: str = "quran_metadata",
    rights_status: str = "unresolved_gate",
    rights_cleared: bool = False,
    license_evidence: str = "QUL licence=null",
) -> SourceVersion:
    resource, _ = SourceResource.objects.get_or_create(
        code=code,
        defaults={
            "provider": "QUL",
            "display_name": code,
            "resource_kind": resource_kind,
        },
    )
    return SourceVersion.objects.create(
        resource=resource,
        version_label=version_label,
        archive_filename=f"{code}-{version_label}.zip",
        archive_sha256=sha,
        extracted_filename=f"{code}.json",
        extracted_sha256=sha,
        rights_status=rights_status,
        rights_cleared=rights_cleared,
        license_evidence=license_evidence,
    )


def _write_mini_qul_fixture(root: Path) -> None:
    """Write a complete 2-surah, 4-ayah, 10-token (6 words + 4 end markers) fixture."""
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
        "1": {"id": 1, "surah_number": 1, "ayah_number": 1, "verse_key": "1:1", "words_count": 2, "text": "w1 w2"},
        "2": {"id": 2, "surah_number": 1, "ayah_number": 2, "verse_key": "1:2", "words_count": 1, "text": "w3"},
        "3": {"id": 3, "surah_number": 2, "ayah_number": 1, "verse_key": "2:1", "words_count": 2, "text": "۞ w4 w5"},
        "4": {"id": 4, "surah_number": 2, "ayah_number": 2, "verse_key": "2:2", "words_count": 1, "text": "w6"},
    }
    # Note token 3 ("۞ w4") deliberately contains an internal space to prove no whitespace splitting!
    wbw = {
        "1:1:1": {"id": 1, "surah": "1", "ayah": "1", "word": "1", "location": "1:1:1", "text": "بِسۡمِ"},
        "1:1:2": {"id": 2, "surah": "1", "ayah": "1", "word": "2", "location": "1:1:2", "text": "ٱللَّهِ"},
        "1:1:3": {"id": 3, "surah": "1", "ayah": "1", "word": "3", "location": "1:1:3", "text": "١"},
        "1:2:1": {"id": 4, "surah": "1", "ayah": "2", "word": "1", "location": "1:2:1", "text": "ٱلۡحَمۡدُ"},
        "1:2:2": {"id": 5, "surah": "1", "ayah": "2", "word": "2", "location": "1:2:2", "text": "٢"},
        "2:1:1": {"id": 6, "surah": "2", "ayah": "1", "word": "1", "location": "2:1:1", "text": "۞ الٓمٓ"},
        "2:1:2": {"id": 7, "surah": "2", "ayah": "1", "word": "2", "location": "2:1:2", "text": "ذَٰلِكَ"},
        "2:1:3": {"id": 8, "surah": "2", "ayah": "1", "word": "3", "location": "2:1:3", "text": "١"},
        "2:2:1": {"id": 9, "surah": "2", "ayah": "2", "word": "1", "location": "2:2:1", "text": "ٱلۡكِتَٰبُ"},
        "2:2:2": {"id": 10, "surah": "2", "ayah": "2", "word": "2", "location": "2:2:2", "text": "٢"},
    }
    juz = {"1": {"juz_number": 1, "verses_count": 4, "first_verse_key": "1:1", "last_verse_key": "2:2"}}
    hizb = {
        "1": {"hizb_number": 1, "verses_count": 2, "first_verse_key": "1:1", "last_verse_key": "1:2"},
        "2": {"hizb_number": 2, "verses_count": 2, "first_verse_key": "2:1", "last_verse_key": "2:2"},
    }
    rub = {
        "1": {"rub_number": 1, "verses_count": 2, "first_verse_key": "1:1", "last_verse_key": "1:2"},
        "2": {"rub_number": 2, "verses_count": 2, "first_verse_key": "2:1", "last_verse_key": "2:2"},
    }
    manzil = {"1": {"manzil_number": 1, "verses_count": 4, "first_verse_key": "1:1", "last_verse_key": "2:2"}}
    ruku = {
        "1": {"ruku_number": 1, "surah_ruku_number": 1, "verses_count": 2, "first_verse_key": "1:1", "last_verse_key": "1:2"},
        "2": {"ruku_number": 2, "surah_ruku_number": 1, "verses_count": 2, "first_verse_key": "2:1", "last_verse_key": "2:2"},
    }
    sajda = {"1": {"sajdah_number": 1, "verse_key": "2:2", "sajdah_type": "optional"}}

    files = {
        "quran-metadata-surah-name.json": surahs,
        "quran-metadata-ayah.json": ayahs,
        "qpc-hafs-word-by-word.json": wbw,
        "quran-metadata-juz.json": juz,
        "quran-metadata-hizb.json": hizb,
        "quran-metadata-rub.json": rub,
        "quran-metadata-manzil.json": manzil,
        "quran-metadata-ruku.json": ruku,
        "quran-metadata-sajda.json": sajda,
    }
    for filename, payload in files.items():
        (root / filename).write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")


class DatabaseSafetyTests(TestCase):
    def test_blocks_repository_original_sqlite_paths(self):
        repo_root = Path(__file__).resolve().parents[2]
        for candidate in (
            str(repo_root / "db.sqlite3"),
            str(repo_root / "db_backup.sqlite3"),
            str(repo_root / "backend" / "db.sqlite3"),
            str(repo_root / "scratch_inside_repo.sqlite3"),
        ):
            protected, reason = is_protected_sqlite_path(candidate)
            self.assertTrue(protected, f"Expected {candidate} to be protected")
            self.assertTrue(reason)

    def test_allows_memory_and_external_disposable_sqlite(self):
        self.assertEqual(is_protected_sqlite_path(":memory:")[0], False)
        self.assertEqual(is_protected_sqlite_path("file:memorydb_default?mode=memory&cache=shared")[0], False)
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(is_protected_sqlite_path(str(Path(tmp) / "disposable.sqlite3"))[0], False)

    @override_settings(PRODUCTION=True)
    def test_blocks_production_mode(self):
        with self.assertRaises(UnsafeDatabaseTargetError) as caught:
            assert_disposable_database()
        self.assertEqual(caught.exception.code, "PRODUCTION_MODE")

    def test_blocks_non_local_postgres_host(self):
        fake_conn = mock.Mock()
        fake_conn.settings_dict = {
            "ENGINE": "django.db.backends.postgresql",
            "NAME": "prod_db",
            "HOST": "10.20.30.40",
        }
        with mock.patch("quran_core.safety.connections", {"default": fake_conn}):
            with self.assertRaises(UnsafeDatabaseTargetError) as caught:
                assert_disposable_database()
        self.assertEqual(caught.exception.code, "NON_LOCAL_HOST")


class CanonicalConstraintsAndValidationTests(TestCase):
    def setUp(self):
        self.sv = _make_source_version("qul-canon-test", "v1", "1" * 64)
        self.corpus_a = QuranCorpus.objects.create(
            code="test-corpus-a",
            name_arabic="تجريبي أ",
            name_english="Test Corpus A",
            expected_surah_count=1,
            expected_ayah_count=2,
            expected_token_count=5,
            expected_semantic_word_count=3,
            is_default=True,
        )
        self.corpus_b = QuranCorpus.objects.create(
            code="test-corpus-b",
            name_arabic="تجريبي ب",
            name_english="Test Corpus B",
            expected_surah_count=1,
            expected_ayah_count=1,
            expected_token_count=2,
            expected_semantic_word_count=1,
            is_default=False,
        )
        self.surah_a = Surah.objects.create(
            corpus=self.corpus_a,
            surah_number=1,
            legacy_surah_id=1,
            name_arabic="الفاتحة",
            name_without_tashkeel="الفاتحة",
            name_simple="Al-Fatihah",
            name_transliterated="Al-Fātiĥah",
            revelation_place="makkah",
            revelation_order=1,
            verses_count=2,
            bismillah_pre=False,
            source_version=self.sv,
        )
        self.ayah_a1 = Ayah.objects.create(
            corpus=self.corpus_a,
            surah=self.surah_a,
            number_in_surah=1,
            number_in_corpus=1,
            verse_key="1:1",
            legacy_verse_pk="S1V1",
            legacy_verse_id=1,
            semantic_words_count=2,
            juz_number=1,
            hizb_number=1,
            rub_number=1,
            manzil_number=1,
            ruku_number=1,
            source_version=self.sv,
        )
        self.ayah_a2 = Ayah.objects.create(
            corpus=self.corpus_a,
            surah=self.surah_a,
            number_in_surah=2,
            number_in_corpus=2,
            verse_key="1:2",
            legacy_verse_pk="S1V2",
            legacy_verse_id=2,
            semantic_words_count=1,
            juz_number=1,
            hizb_number=1,
            rub_number=1,
            manzil_number=1,
            ruku_number=1,
            source_version=self.sv,
        )
        QuranToken.objects.bulk_create([
            QuranToken(corpus=self.corpus_a, ayah=self.ayah_a1, global_token_index=1, position_in_ayah=1, location="1:1:1", token_kind="word", source_version=self.sv),
            QuranToken(corpus=self.corpus_a, ayah=self.ayah_a1, global_token_index=2, position_in_ayah=2, location="1:1:2", token_kind="word", source_version=self.sv),
            QuranToken(corpus=self.corpus_a, ayah=self.ayah_a1, global_token_index=3, position_in_ayah=3, location="1:1:3", token_kind="end_marker", source_version=self.sv),
            QuranToken(corpus=self.corpus_a, ayah=self.ayah_a2, global_token_index=4, position_in_ayah=1, location="1:2:1", token_kind="word", source_version=self.sv),
            QuranToken(corpus=self.corpus_a, ayah=self.ayah_a2, global_token_index=5, position_in_ayah=2, location="1:2:2", token_kind="end_marker", source_version=self.sv),
        ])
        for div_type in ("juz", "hizb", "rub", "manzil", "ruku"):
            QuranDivision.objects.create(
                corpus=self.corpus_a,
                division_type=div_type,
                number=1,
                first_ayah=self.ayah_a1,
                last_ayah=self.ayah_a2,
                verses_count=2,
                source_version=self.sv,
            )

    def test_ayah_has_no_legacy_page_field(self):
        field_names = {f.name for f in Ayah._meta.get_fields()}
        self.assertNotIn("page", field_names)
        self.assertNotIn("legacy_page", field_names)
        self.assertNotIn("legacy_page_number", field_names)

    def test_valid_corpus_passes_validation(self):
        report = validate_corpus_integrity(self.corpus_a, strict_expected_counts=True)
        self.assertEqual(report["status"], "PASS", report["errors"])

    def test_multi_corpus_scoped_identifiers_coexist_without_collision(self):
        surah_b = Surah.objects.create(
            corpus=self.corpus_b,
            surah_number=1,
            legacy_surah_id=None,
            name_arabic="الفاتحة",
            name_without_tashkeel="الفاتحة",
            name_simple="Al-Fatihah",
            name_transliterated="Al-Fatihah",
            revelation_place="makkah",
            revelation_order=1,
            verses_count=1,
            bismillah_pre=False,
            source_version=self.sv,
        )
        ayah_b = Ayah.objects.create(
            corpus=self.corpus_b,
            surah=surah_b,
            number_in_surah=1,
            number_in_corpus=1,
            verse_key="1:1",
            legacy_verse_pk=None,
            legacy_verse_id=None,
            semantic_words_count=1,
            juz_number=1,
            hizb_number=1,
            rub_number=1,
            manzil_number=1,
            ruku_number=1,
            source_version=self.sv,
        )
        QuranToken.objects.create(
            corpus=self.corpus_b,
            ayah=ayah_b,
            global_token_index=1,
            position_in_ayah=1,
            location="1:1:1",
            token_kind="word",
            source_version=self.sv,
        )
        QuranToken.objects.create(
            corpus=self.corpus_b,
            ayah=ayah_b,
            global_token_index=2,
            position_in_ayah=2,
            location="1:1:2",
            token_kind="end_marker",
            source_version=self.sv,
        )
        self.assertNotEqual(self.ayah_a1.id, ayah_b.id)
        self.assertEqual(Ayah.objects.filter(verse_key="1:1").count(), 2)

    def test_db_uniqueness_and_check_constraints(self):
        # Duplicate end marker on same Ayah
        with self.assertRaises(IntegrityError), transaction.atomic():
            QuranToken.objects.create(
                corpus=self.corpus_a,
                ayah=self.ayah_a1,
                global_token_index=99,
                position_in_ayah=4,
                location="1:1:4",
                token_kind="end_marker",
                source_version=self.sv,
            )
        # Invalid token kind
        with self.assertRaises(IntegrityError), transaction.atomic():
            QuranToken.objects.create(
                corpus=self.corpus_a,
                ayah=self.ayah_a1,
                global_token_index=100,
                position_in_ayah=5,
                location="1:1:5",
                token_kind="invalid",
                source_version=self.sv,
            )
        # Invalid position 0
        with self.assertRaises(IntegrityError), transaction.atomic():
            QuranToken.objects.create(
                corpus=self.corpus_a,
                ayah=self.ayah_a1,
                global_token_index=101,
                position_in_ayah=0,
                location="1:1:0",
                token_kind="word",
                source_version=self.sv,
            )
        # Duplicate verse_key in same corpus
        with self.assertRaises(IntegrityError), transaction.atomic():
            Ayah.objects.create(
                corpus=self.corpus_a,
                surah=self.surah_a,
                number_in_surah=3,
                number_in_corpus=3,
                verse_key="1:1",
                semantic_words_count=1,
                juz_number=1,
                hizb_number=1,
                rub_number=1,
                manzil_number=1,
                ruku_number=1,
                source_version=self.sv,
            )
        # Duplicate legacy_verse_pk across corpora
        surah_b = Surah.objects.create(
            corpus=self.corpus_b,
            surah_number=1,
            name_arabic="س",
            name_without_tashkeel="س",
            name_simple="S",
            name_transliterated="S",
            revelation_place="makkah",
            revelation_order=1,
            verses_count=1,
            bismillah_pre=False,
            source_version=self.sv,
        )
        with self.assertRaises(IntegrityError), transaction.atomic():
            Ayah.objects.create(
                corpus=self.corpus_b,
                surah=surah_b,
                number_in_surah=1,
                number_in_corpus=1,
                verse_key="1:1",
                legacy_verse_pk="S1V1",
                semantic_words_count=1,
                juz_number=1,
                hizb_number=1,
                rub_number=1,
                manzil_number=1,
                ruku_number=1,
                source_version=self.sv,
            )
        # Sajda number without sajda_type
        with self.assertRaises(IntegrityError), transaction.atomic():
            Ayah.objects.filter(pk=self.ayah_a1.pk).update(sajda_number=1, sajda_type="")
        # Unresolved rights cannot be marked cleared
        with self.assertRaises(IntegrityError), transaction.atomic():
            _make_source_version(
                "qul-bad-rights",
                "v1",
                "9" * 64,
                rights_status="unresolved_gate",
                rights_cleared=True,
                license_evidence="still unresolved",
            )

    def test_cross_corpus_fk_mismatch_detected_even_after_bulk_create(self):
        surah_b = Surah.objects.create(
            corpus=self.corpus_b,
            surah_number=1,
            name_arabic="ب",
            name_without_tashkeel="ب",
            name_simple="B",
            name_transliterated="B",
            revelation_place="makkah",
            revelation_order=1,
            verses_count=1,
            bismillah_pre=False,
            source_version=self.sv,
        )
        # Bypass model.clean() with bulk_create: Ayah claims corpus_a but points to surah_b!
        Ayah.objects.bulk_create([
            Ayah(
                corpus=self.corpus_a,
                surah=surah_b,
                number_in_surah=1,
                number_in_corpus=3,
                verse_key="99:1",
                semantic_words_count=1,
                juz_number=1,
                hizb_number=1,
                rub_number=1,
                manzil_number=1,
                ruku_number=1,
                source_version=self.sv,
            )
        ])
        report = validate_corpus_integrity(self.corpus_a, strict_expected_counts=False)
        codes = {e["code"] for e in report["errors"]}
        self.assertEqual(report["status"], "FAIL")
        self.assertIn("AYAH_CROSS_CORPUS_SURAH", codes)

    def test_corrupted_token_and_division_invariants_detected(self):
        # Corrupt semantic_words_count on ayah_a1 (says 3 instead of 2)
        Ayah.objects.filter(pk=self.ayah_a1.pk).update(semantic_words_count=3)
        report = validate_corpus_integrity(self.corpus_a, strict_expected_counts=False)
        codes = {e["code"] for e in report["errors"]}
        self.assertIn("AYAH_WORD_TOKEN_COUNT_MISMATCH", codes)
        self.assertIn("TOKEN_END_MARKER_WRONG_POS", codes)

        # Restore ayah_a1, delete end_marker on ayah_a2
        Ayah.objects.filter(pk=self.ayah_a1.pk).update(semantic_words_count=2)
        QuranToken.objects.filter(ayah=self.ayah_a2, token_kind="end_marker").delete()
        report = validate_corpus_integrity(self.corpus_a, strict_expected_counts=False)
        codes = {e["code"] for e in report["errors"]}
        self.assertIn("AYAH_END_MARKER_CARDINALITY", codes)

        # Corrupt division coverage (juz only covers ayah_a1, leaving ayah_a2 uncovered)
        QuranDivision.objects.filter(corpus=self.corpus_a, division_type="juz").update(
            last_ayah=self.ayah_a1,
            verses_count=1,
        )
        report = validate_corpus_integrity(self.corpus_a, strict_expected_counts=False)
        codes = {e["code"] for e in report["errors"]}
        self.assertIn("DIVISION_INCOMPLETE_COVERAGE", codes)


class VersioningAndReleaseImmutabilityTests(TestCase):
    def setUp(self):
        self.corpus = QuranCorpus.objects.create(
            code="ver-test-corpus",
            name_arabic="اختبار الإصدارات",
            name_english="Versioning Test Corpus",
            expected_surah_count=1,
            expected_ayah_count=1,
            expected_token_count=2,
            expected_semantic_word_count=1,
        )
        self.sv1 = _make_source_version(
            "qul-mutashabihat",
            "2024-08-02",
            "a" * 64,
            resource_kind="mutashabihat",
            rights_status="cleared_with_attribution",
            rights_cleared=True,
            license_evidence="Cleared test fixture",
        )
        self.sv2 = _make_source_version(
            "qul-mutashabihat",
            "2026-12-01",
            "b" * 64,
            resource_kind="mutashabihat",
            rights_status="cleared_with_attribution",
            rights_cleared=True,
            license_evidence="Cleared test fixture v2",
        )

    def test_version_coexistence_and_duplicate_detection(self):
        self.assertEqual(SourceVersion.objects.filter(resource=self.sv1.resource).count(), 2)
        # Duplicate archive SHA for same resource fails
        with self.assertRaises(IntegrityError), transaction.atomic():
            _make_source_version("qul-mutashabihat", "2027-01-01", "a" * 64)
        # Duplicate version label for same resource fails
        with self.assertRaises(IntegrityError), transaction.atomic():
            _make_source_version("qul-mutashabihat", "2024-08-02", "c" * 64)

        # AssetPack (code, version) coexistence
        pack_v1 = AssetPack.objects.create(
            code="font-digital-khatt-v2",
            version="2.0.0",
            pack_tier="tier2_mushaf",
            file_count=1,
            total_raw_bytes=100,
            total_transfer_bytes=50,
            manifest_sha256="d" * 64,
            source_version=self.sv1,
            distribution_approved=True,
        )
        pack_v2 = AssetPack.objects.create(
            code="font-digital-khatt-v2",
            version="2.1.0",
            pack_tier="tier2_mushaf",
            file_count=1,
            total_raw_bytes=120,
            total_transfer_bytes=60,
            manifest_sha256="e" * 64,
            source_version=self.sv2,
            distribution_approved=True,
        )
        self.assertEqual(AssetPack.objects.filter(code="font-digital-khatt-v2").count(), 2)
        self.assertNotEqual(pack_v1.id, pack_v2.id)

    def test_raw_evidence_and_editorial_correction_isolation(self):
        batch = SourceImportBatch.objects.create(
            slug="batch-mut-v1",
            source_version=self.sv1,
            status="staged",
        )
        raw = RawSourceRecord.objects.create(
            import_batch=batch,
            record_kind="mutashabihat_phrase",
            external_key="phrase:4970",
            payload_json={"source": {"key": "48:10", "from": 24, "to": 28}},
            anomaly_flags=["source_oob_hits_end_marker"],
        )
        original_sha = raw.raw_payload_sha256
        self.assertEqual(len(original_sha), 64)

        # Updating or deleting RawSourceRecord is strictly blocked (single + bulk!)
        raw.payload_json = {"mutated": True}
        with self.assertRaises(ImmutableRecordError):
            raw.save()
        with self.assertRaises(ImmutableRecordError):
            raw.delete()
        with self.assertRaises(ImmutableRecordError):
            RawSourceRecord.objects.filter(pk=raw.pk).update(external_key="mutated")
        with self.assertRaises(ImmutableRecordError):
            RawSourceRecord.objects.filter(pk=raw.pk).delete()

        # EditorialCorrection never mutates RawSourceRecord and protects evidence fields
        corr = EditorialCorrection.objects.create(
            source_resource=self.sv1.resource,
            source_version=self.sv1,
            target_entity="mutashabihat_phrase",
            target_key="phrase:4970",
            original_value_json={"from": 24, "to": 28},
            action="replace_range",
            replacement_value_json={"from": 24, "to": 27},
            reason="Exclude end marker at word 28",
            supporting_evidence="Verified against 48:10 semantic_words_count=27",
            review_status="needs_review",
        )
        raw.refresh_from_db()
        self.assertEqual(raw.raw_payload_sha256, original_sha)
        corr.replacement_value_json = {"from": 24, "to": 26}
        with self.assertRaises(ImmutableRecordError):
            corr.save()

    def test_release_immutability_post_publish_isolation_and_rollback(self):
        corr = EditorialCorrection.objects.create(
            source_resource=self.sv1.resource,
            source_version=self.sv1,
            target_entity="mutashabihat_phrase",
            target_key="phrase:1782",
            original_value_json={"source_included": False},
            action="include_source_occ",
            replacement_value_json={"source_included": True},
            reason="Include omitted source occurrence",
            supporting_evidence="Audit ledger Phrase 1782",
            reviewer_id="scholar-1",
            review_status="needs_review",
        )
        pack = AssetPack.objects.create(
            code="font-dk-v2",
            version="2.0.0",
            pack_tier="tier2_mushaf",
            file_count=1,
            total_raw_bytes=521832,
            total_transfer_bytes=218592,
            manifest_sha256="f" * 64,
            source_version=self.sv1,
            distribution_approved=True,
        )
        afile = AssetFile.objects.create(
            pack=pack,
            relative_path="fonts/DigitalKhattV2.otf",
            media_type="font/otf",
            byte_length=521832,
            sha256="f" * 64,
        )

        r1 = ContentRelease.objects.create(release_id="2026-12-r1", corpus=self.corpus)
        pin_source_version(r1, self.sv1)
        pin_asset_pack(r1, pack)

        # Unapproved correction cannot be pinned!
        with self.assertRaises(ValidationError):
            pin_editorial_correction(r1, corr)

        # Approve correction and pin it
        corr.review_status = "approved"
        corr.save()
        pin_editorial_correction(r1, corr)

        # Invalid jump draft -> published is blocked
        r1.status = "published"
        with self.assertRaises(ReleaseLifecycleError):
            r1.save()
        r1.refresh_from_db()

        channel = ReleaseChannel.objects.create(code="staging", corpus=self.corpus)
        validate_release(r1, require_public_rights=True, validate_corpus=False)
        approve_release(r1)
        publish_release(r1, channel=channel, actor="release-bot", require_public_rights=True, validate_corpus=False)
        r1.refresh_from_db()
        r1_manifest_sha = r1.manifest_sha256
        self.assertEqual(r1.status, "published")
        self.assertEqual(len(r1_manifest_sha), 64)

        # Locked release rejects mutations, deletion, pin changes, and pinned asset mutations
        r1.manifest_sha256 = "0" * 64
        with self.assertRaises(ImmutableRecordError):
            r1.save()
        r1.refresh_from_db()
        with self.assertRaises(ImmutableRecordError):
            r1.delete()
        with self.assertRaises(ImmutableRecordError):
            pin_source_version(r1, self.sv2)
        with self.assertRaises(ImmutableRecordError):
            r1.source_pins.first().delete()
        with self.assertRaises(ImmutableRecordError):
            afile.delete()

        # CRITICAL: Later approval-state change on EditorialCorrection does NOT alter published r1!
        corr.review_status = "reverted"
        corr.save()
        repro = verify_release_reproducibility(r1)
        self.assertEqual(repro["manifest_sha256"], r1_manifest_sha)

        # Publish r2 (with sv2) -> r1 becomes superseded, channel moves to r2
        r2 = ContentRelease.objects.create(release_id="2026-12-r2", corpus=self.corpus, predecessor=r1)
        pin_source_version(r2, self.sv2)
        validate_release(r2, require_public_rights=True, validate_corpus=False)
        approve_release(r2)
        publish_release(r2, channel=channel, actor="release-bot", require_public_rights=True, validate_corpus=False)
        r1.refresh_from_db()
        r2.refresh_from_db()
        channel.refresh_from_db()
        self.assertEqual(r1.status, "superseded")
        self.assertEqual(r2.status, "published")
        self.assertEqual(channel.active_release_id, r2.id)

        # Roll back channel to r1 without re-import
        rollback_channel(channel, r1, actor="owner", reason="Revert regression")
        r2.refresh_from_db()
        channel.refresh_from_db()
        self.assertEqual(r2.status, "rolled_back")
        self.assertEqual(channel.active_release_id, r1.id)

        # Create restorative release r3 cloning r1's frozen pins -> identical manifest_sha256 even though corr is now 'reverted'!
        r3 = create_restorative_release(r1, "2026-12-r3-restore", predecessor=r2)
        validate_release(r3, require_public_rights=True, validate_corpus=False)
        approve_release(r3)
        publish_release(r3, channel=channel, actor="owner", require_public_rights=True, validate_corpus=False)
        r3.refresh_from_db()
        self.assertEqual(r3.restored_from_id, r1.id)
        self.assertEqual(r3.manifest_sha256, r1_manifest_sha)

    def test_public_rights_gate_blocks_unresolved_sources_and_unapproved_packs(self):
        unresolved_sv = _make_source_version(
            "qul-qpc-v2-font",
            "2024-10-15",
            "7" * 64,
            resource_kind="font_binary",
            rights_status="unresolved_gate",
            rights_cleared=False,
            license_evidence="Test Font, KFGQPC — no grant",
        )
        gated_pack = AssetPack.objects.create(
            code="font-qpc-v2",
            version="2024.10.15",
            pack_tier="tier3_optional",
            file_count=0,
            total_raw_bytes=100,
            total_transfer_bytes=100,
            manifest_sha256="7" * 64,
            source_version=unresolved_sv,
            distribution_approved=False,
        )
        rel = ContentRelease.objects.create(release_id="2026-12-gated", corpus=self.corpus)
        pin_source_version(rel, unresolved_sv)
        pin_asset_pack(rel, gated_pack)
        with self.assertRaises(ReleaseLifecycleError):
            validate_release(rel, require_public_rights=True, validate_corpus=False)

    def test_published_release_resolved_inputs_isolated_from_live_mutations(self):
        """Changing live review_status/rights after publish must not alter resolved release inputs."""
        corr = EditorialCorrection.objects.create(
            source_resource=self.sv1.resource,
            source_version=self.sv1,
            target_entity="mutashabihat_phrase",
            target_key="phrase:4970:source",
            original_value_json={"ayah": "48:10", "from": 24, "to": 28},
            action="replace_range",
            replacement_value_json={"ayah": "48:10", "from": 24, "to": 27},
            reason="Exclude end marker at position 28",
            supporting_evidence="48:10 semantic_words_count=27",
            reviewer_id="scholar-1",
            review_status="approved",
        )
        pack = AssetPack.objects.create(
            code="font-dk-v2-iso",
            version="2.0.0",
            pack_tier="tier2_mushaf",
            file_count=1,
            total_raw_bytes=521832,
            total_transfer_bytes=218592,
            manifest_sha256="f" * 64,
            source_version=self.sv1,
            distribution_approved=True,
        )
        AssetFile.objects.create(
            pack=pack,
            relative_path="fonts/DigitalKhattV2.otf",
            media_type="font/otf",
            byte_length=521832,
            sha256="f" * 64,
        )

        r1 = ContentRelease.objects.create(release_id="2026-12-iso-r1", corpus=self.corpus)
        pin_source_version(r1, self.sv1)
        pin_editorial_correction(r1, corr)
        pin_asset_pack(r1, pack)
        validate_release(r1, require_public_rights=True, validate_corpus=False)
        approve_release(r1)
        publish_release(r1, require_public_rights=True, validate_corpus=False)

        resolved_before = resolve_release_inputs(r1)
        self.assertEqual(len(resolved_before["effective_corrections"]), 1)
        self.assertEqual(resolved_before["effective_corrections"][0]["review_status"], "approved")
        self.assertEqual(
            resolved_before["effective_corrections"][0]["replacement_value_json"],
            {"ayah": "48:10", "from": 24, "to": 27},
        )
        self.assertEqual(resolved_before["effective_corrections"][0]["reviewer_id"], "scholar-1")
        self.assertTrue(resolved_before["sources"][0]["rights_cleared"])
        self.assertTrue(resolved_before["asset_packs"][0]["distribution_approved"])

        # Mutate live review_status, reviewer, reason, rights_cleared, and pack approval AFTER publication
        corr.review_status = "reverted"
        corr.reviewer_id = "later-reviewer"
        corr.reason = "Reverted after r1 was published"
        corr.save()

        self.sv1.rights_cleared = False
        self.sv1.rights_status = "unresolved_gate"
        self.sv1.save()

        pack.distribution_approved = False
        pack.save()

        # Confirm live rows actually mutated in DB
        self.assertEqual(EditorialCorrection.objects.get(pk=corr.pk).review_status, "reverted")
        self.assertFalse(SourceVersion.objects.get(pk=self.sv1.pk).rights_cleared)
        self.assertFalse(AssetPack.objects.get(pk=pack.pk).distribution_approved)

        # Re-resolve actual effective inputs for published r1 -> MUST be deeply identical!
        resolved_after = resolve_release_inputs(r1)
        self.assertEqual(resolved_after, resolved_before)
        self.assertEqual(resolved_after["effective_corrections"][0]["review_status"], "approved")
        self.assertEqual(
            resolved_after["effective_corrections"][0]["replacement_value_json"],
            {"ayah": "48:10", "from": 24, "to": 27},
        )
        self.assertEqual(resolved_after["effective_corrections"][0]["reviewer_id"], "scholar-1")
        self.assertEqual(resolved_after["effective_corrections"][0]["reason"], "Exclude end marker at position 28")
        self.assertTrue(resolved_after["sources"][0]["rights_cleared"])
        self.assertTrue(resolved_after["asset_packs"][0]["distribution_approved"])

    def test_bulk_operations_and_cascading_deletes_cannot_alter_protected_records(self):
        """Verify bulk ORM updates, bulk deletes, M2M clears, and cascading deletes cannot alter protected data."""
        batch = SourceImportBatch.objects.create(slug="batch-bulk-guard", source_version=self.sv1, status="validated")
        raw = RawSourceRecord.objects.create(
            import_batch=batch,
            record_kind="mutashabihat_phrase",
            external_key="phrase:4970",
            payload_json={"from": 24, "to": 28},
            anomaly_flags=["source_oob_hits_end_marker"],
        )
        corr = EditorialCorrection.objects.create(
            source_resource=self.sv1.resource,
            source_version=self.sv1,
            target_entity="mutashabihat_phrase",
            target_key="phrase:4970",
            original_value_json={"from": 24, "to": 28},
            action="replace_range",
            replacement_value_json={"from": 24, "to": 27},
            reason="Verified fix",
            supporting_evidence="WBW lattice",
            reviewer_id="scholar-1",
            review_status="approved",
        )
        pack = AssetPack.objects.create(
            code="font-bulk-guard",
            version="1.0.0",
            pack_tier="tier2_mushaf",
            file_count=1,
            total_raw_bytes=100,
            total_transfer_bytes=80,
            manifest_sha256="e" * 64,
            source_version=self.sv1,
            distribution_approved=True,
        )
        afile = AssetFile.objects.create(
            pack=pack,
            relative_path="fonts/test.woff2",
            media_type="font/woff2",
            byte_length=100,
            sha256="e" * 64,
        )
        r1 = ContentRelease.objects.create(release_id="2026-12-bulk-r1", corpus=self.corpus)
        pin_sv = pin_source_version(r1, self.sv1)
        pin_corr = pin_editorial_correction(r1, corr)
        pin_pack = pin_asset_pack(r1, pack)
        validate_release(r1, require_public_rights=True, validate_corpus=False)
        approve_release(r1)
        publish_release(r1, require_public_rights=True, validate_corpus=False)

        # 1. RawSourceRecord bulk_update / update / delete
        raw.external_key = "tampered"
        with self.assertRaises(ImmutableRecordError):
            RawSourceRecord.objects.bulk_update([raw], ["external_key"])
        with self.assertRaises(ImmutableRecordError):
            RawSourceRecord.objects.filter(pk=raw.pk).update(external_key="tampered")
        with self.assertRaises(ImmutableRecordError):
            RawSourceRecord.objects.filter(pk=raw.pk).delete()

        # 2. SourceVersion & SourceImportBatch & SourceResource cascade/bulk protection
        with self.assertRaises(ImmutableRecordError):
            SourceVersion.objects.filter(pk=self.sv1.pk).update(archive_sha256="0" * 64)
        self.sv1.archive_sha256 = "0" * 64
        with self.assertRaises(ImmutableRecordError):
            SourceVersion.objects.bulk_update([self.sv1], ["archive_sha256"])
        self.sv1.refresh_from_db()
        with self.assertRaises(ImmutableRecordError):
            SourceVersion.objects.filter(pk=self.sv1.pk).delete()
        with self.assertRaises(ImmutableRecordError):
            self.sv1.delete()
        with self.assertRaises(ProtectedError):
            self.sv1.resource.delete()
        with self.assertRaises(ImmutableRecordError):
            SourceImportBatch.objects.filter(pk=batch.pk).update(slug="tampered")
        with self.assertRaises(ImmutableRecordError):
            SourceImportBatch.objects.filter(pk=batch.pk).delete()
        with self.assertRaises(ImmutableRecordError):
            batch.delete()

        # 3. EditorialCorrection bulk/delete protection
        with self.assertRaises(ImmutableRecordError):
            EditorialCorrection.objects.filter(pk=corr.pk).update(replacement_value_json={"from": 1, "to": 1})
        with self.assertRaises(ImmutableRecordError):
            EditorialCorrection.objects.bulk_update([corr], ["action"])
        with self.assertRaises(ImmutableRecordError):
            EditorialCorrection.objects.filter(pk=corr.pk).delete()
        with self.assertRaises(ImmutableRecordError):
            corr.delete()

        # 4. Locked ContentRelease bulk update / lifecycle bypass / delete
        with self.assertRaises(ReleaseLifecycleError):
            ContentRelease.objects.filter(pk=r1.pk).update(status="draft")
        with self.assertRaises(ImmutableRecordError):
            ContentRelease.objects.filter(pk=r1.pk).update(manifest_sha256="0" * 64)
        with self.assertRaises(ImmutableRecordError):
            ContentRelease.objects.bulk_update([r1], ["manifest_sha256"])
        with self.assertRaises(ImmutableRecordError):
            ContentRelease.objects.filter(pk=r1.pk).delete()

        # 5. Locked release pin bulk updates, deletes, and M2M clear/remove
        with self.assertRaises(ImmutableRecordError):
            ContentReleaseSourceVersion.objects.filter(pk=pin_sv.pk).update(pinned_archive_sha256="0" * 64)
        with self.assertRaises(ImmutableRecordError):
            ContentReleaseSourceVersion.objects.bulk_update([pin_sv], ["pinned_archive_sha256"])
        with self.assertRaises(ImmutableRecordError):
            ContentReleaseSourceVersion.objects.filter(pk=pin_sv.pk).delete()
        with self.assertRaises(ImmutableRecordError), transaction.atomic():
            r1.pinned_source_versions.clear()

        with self.assertRaises(ImmutableRecordError):
            ContentReleaseCorrection.objects.filter(pk=pin_corr.pk).update(pinned_reviewer_id="other")
        with self.assertRaises(ImmutableRecordError):
            ContentReleaseCorrection.objects.filter(pk=pin_corr.pk).delete()
        with self.assertRaises(ImmutableRecordError), transaction.atomic():
            r1.pinned_corrections.remove(corr)

        with self.assertRaises(ImmutableRecordError):
            ContentReleaseAssetPack.objects.filter(pk=pin_pack.pk).update(pinned_pack_version="9.9.9")
        with self.assertRaises(ImmutableRecordError):
            ContentReleaseAssetPack.objects.filter(pk=pin_pack.pk).delete()
        with self.assertRaises(ImmutableRecordError), transaction.atomic():
            r1.pinned_asset_packs.clear()

        # 6. Pinned AssetPack & AssetFile bulk update / cascade delete protection
        with self.assertRaises(ImmutableRecordError):
            AssetPack.objects.filter(pk=pack.pk).update(manifest_sha256="0" * 64)
        with self.assertRaises(ImmutableRecordError):
            AssetPack.objects.bulk_update([pack], ["manifest_sha256"])
        with self.assertRaises(ImmutableRecordError):
            AssetPack.objects.filter(pk=pack.pk).delete()
        with self.assertRaises(ImmutableRecordError):
            pack.delete()
        with self.assertRaises(ImmutableRecordError):
            AssetFile.objects.filter(pk=afile.pk).update(sha256="0" * 64)
        with self.assertRaises(ImmutableRecordError):
            AssetFile.objects.bulk_update([afile], ["sha256"])
        with self.assertRaises(ImmutableRecordError):
            pack.files.all().delete()

        # 7. Confirm unpinned draft AssetPack and draft release pins remain editable/deletable
        draft_pack = AssetPack.objects.create(
            code="font-draft-ok",
            version="0.1.0",
            pack_tier="tier3_optional",
            file_count=1,
            total_raw_bytes=10,
            total_transfer_bytes=10,
            manifest_sha256="c" * 64,
            source_version=self.sv2,
            distribution_approved=False,
        )
        AssetFile.objects.create(
            pack=draft_pack, relative_path="tmp.woff2", media_type="font/woff2", byte_length=10, sha256="c" * 64
        )
        draft_pack.files.all().delete()
        draft_pack.delete()
        self.assertFalse(AssetPack.objects.filter(code="font-draft-ok").exists())


class FoundationImporterTests(TestCase):
    def test_deterministic_import_idempotency_and_no_whitespace_splitting(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _write_mini_qul_fixture(root)

            first = import_hafs_foundation(
                root,
                corpus_code="mini-hafs",
                imported_by="unit-test",
                strict_expected_counts=False,
            )
            self.assertEqual(first["status"], "PASS")
            self.assertEqual(first["action"], "imported")
            self.assertEqual(first["validation"]["counts"]["surahs"], 2)
            self.assertEqual(first["validation"]["counts"]["ayahs"], 4)
            self.assertEqual(first["validation"]["counts"]["tokens_total"], 10)
            self.assertEqual(first["validation"]["counts"]["semantic_words"], 6)
            self.assertEqual(first["validation"]["counts"]["end_markers"], 4)
            self.assertEqual(SourceImportBatch.objects.filter(status="validated").count(), 9)
            self.assertGreaterEqual(RawSourceRecord.objects.count(), 10)

            # Repeat import is idempotent and preserves surrogate PKs
            ayah_ids_before = list(Ayah.objects.order_by("id").values_list("id", flat=True))
            second = import_hafs_foundation(
                root,
                corpus_code="mini-hafs",
                imported_by="unit-test",
                strict_expected_counts=False,
            )
            self.assertEqual(second["status"], "PASS")
            self.assertEqual(second["action"], "noop_idempotent")
            self.assertEqual(
                list(Ayah.objects.order_by("id").values_list("id", flat=True)),
                ayah_ids_before,
            )

    def test_corrupted_fixtures_reject_and_rollback_cleanly(self):
        # Case 1: Non-digit end marker
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _write_mini_qul_fixture(root)
            wbw_path = root / "qpc-hafs-word-by-word.json"
            wbw = json.loads(wbw_path.read_text(encoding="utf-8"))
            wbw["1:1:3"]["text"] = "NOT_AN_END_MARKER"
            wbw_path.write_text(json.dumps(wbw, ensure_ascii=False), encoding="utf-8")
            with self.assertRaises(FoundationImportError):
                import_hafs_foundation(root, corpus_code="bad-end", strict_expected_counts=False)
            self.assertEqual(QuranCorpus.objects.count(), 0)
            self.assertEqual(QuranToken.objects.count(), 0)

        # Case 2: Incomplete division coverage
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _write_mini_qul_fixture(root)
            juz_path = root / "quran-metadata-juz.json"
            juz_path.write_text(
                json.dumps({"1": {"juz_number": 1, "verses_count": 3, "first_verse_key": "1:1", "last_verse_key": "2:1"}}),
                encoding="utf-8",
            )
            with self.assertRaises(FoundationImportError):
                import_hafs_foundation(root, corpus_code="bad-div", strict_expected_counts=False)
            self.assertEqual(QuranCorpus.objects.count(), 0)

        # Case 3: Mid-transaction failure rolls back all persisted rows atomically
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _write_mini_qul_fixture(root)
            with mock.patch(
                "quran_core.services.importer.assert_corpus_integrity",
                side_effect=FoundationImportError("Injected post-insert validation failure"),
            ):
                with self.assertRaises(FoundationImportError):
                    import_hafs_foundation(root, corpus_code="rollback-test", strict_expected_counts=False)
            self.assertEqual(QuranCorpus.objects.count(), 0)
            self.assertEqual(Surah.objects.count(), 0)
            self.assertEqual(Ayah.objects.count(), 0)
            self.assertEqual(QuranToken.objects.count(), 0)
            self.assertEqual(SourceImportBatch.objects.count(), 0)

    def test_source_version_label_collision_with_different_digest_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _write_mini_qul_fixture(root)
            import_hafs_foundation(root, corpus_code="col-a", strict_expected_counts=False)

            # Mutate surah file content while keeping same ResourceSpec.version_label
            surah_path = root / "quran-metadata-surah-name.json"
            data = json.loads(surah_path.read_text(encoding="utf-8"))
            data["1"]["name_simple"] = "Al-Fatiha-Modified"
            surah_path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")

            with self.assertRaises(SourceVersionConflictError):
                import_hafs_foundation(root, corpus_code="col-b", strict_expected_counts=False)
            self.assertFalse(QuranCorpus.objects.filter(code="col-b").exists())

    def test_37_130_upstream_anomaly_preserved_without_splitting_or_reinterpretation(self):
        """37:130 ('إِلۡ يَاسِينَ') preserves WBW 3-word + 1-end-marker identity and verbatim raw anomaly."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            # Single-surah fixture with surah 37 containing ayah 37:130 mapped as contiguous 1..1 for minimal test
            # Use surah 1..37 would be verbose; stage with 37 surahs? Better: verify via exact 37:130 record
            surahs = {
                str(n): {
                    "id": n,
                    "name": f"Surah-{n}",
                    "name_simple": f"Surah-{n}",
                    "name_arabic": f"سورة-{n}",
                    "revelation_order": n,
                    "revelation_place": "makkah",
                    "verses_count": 130 if n == 37 else 1,
                    "bismillah_pre": True,
                }
                for n in range(1, 38)
            }
            ayahs = {}
            wbw = {}
            seq = 0
            tok_id = 0
            raw_37_130_text = "سَلَٰمٌ عَلَىٰٓ إِلۡ يَاسِينَ\xa0١٣٠"
            for n in range(1, 38):
                vcount = 130 if n == 37 else 1
                for a in range(1, vcount + 1):
                    seq += 1
                    vk = f"{n}:{a}"
                    if vk == "37:130":
                        ayahs[str(seq)] = {
                            "id": seq,
                            "surah_number": 37,
                            "ayah_number": 130,
                            "verse_key": "37:130",
                            "words_count": 4,
                            "text": raw_37_130_text,
                        }
                        for pos, txt in enumerate(["سَلَٰمٌ", "عَلَىٰٓ", "إِلۡ يَاسِينَ", "١٣٠"], start=1):
                            tok_id += 1
                            wbw[f"37:130:{pos}"] = {
                                "id": tok_id,
                                "surah": "37",
                                "ayah": "130",
                                "word": str(pos),
                                "location": f"37:130:{pos}",
                                "text": txt,
                            }
                    else:
                        ayahs[str(seq)] = {
                            "id": seq,
                            "surah_number": n,
                            "ayah_number": a,
                            "verse_key": vk,
                            "words_count": 1,
                            "text": "كلمة\xa0١",
                        }
                        for pos, txt in enumerate(["كلمة", "١"], start=1):
                            tok_id += 1
                            wbw[f"{vk}:{pos}"] = {
                                "id": tok_id,
                                "surah": str(n),
                                "ayah": str(a),
                                "word": str(pos),
                                "location": f"{vk}:{pos}",
                                "text": txt,
                            }
            total_ayahs = seq
            single_div = {"1": {"verses_count": total_ayahs, "first_verse_key": "1:1", "last_verse_key": "37:130"}}
            (root / "quran-metadata-surah-name.json").write_text(json.dumps(surahs, ensure_ascii=False), encoding="utf-8")
            (root / "quran-metadata-ayah.json").write_text(json.dumps(ayahs, ensure_ascii=False), encoding="utf-8")
            (root / "qpc-hafs-word-by-word.json").write_text(json.dumps(wbw, ensure_ascii=False), encoding="utf-8")
            for name, key in [
                ("quran-metadata-juz.json", "juz_number"),
                ("quran-metadata-hizb.json", "hizb_number"),
                ("quran-metadata-rub.json", "rub_number"),
                ("quran-metadata-manzil.json", "manzil_number"),
                ("quran-metadata-ruku.json", "ruku_number"),
            ]:
                payload = {"1": {key: 1, **single_div["1"]}}
                (root / name).write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
            (root / "quran-metadata-sajda.json").write_text(
                json.dumps({"1": {"sajdah_number": 1, "verse_key": "1:1", "sajdah_type": "optional"}}),
                encoding="utf-8",
            )

            report = import_hafs_foundation(root, corpus_code="anom-37-130", strict_expected_counts=False)
            self.assertEqual(report["status"], "PASS")
            self.assertEqual(len(report["anomalies"]), 1)
            self.assertEqual(report["anomalies"][0]["external_key"], "37:130")
            self.assertEqual(report["anomalies"][0]["upstream_words_count"], 4)
            self.assertEqual(report["anomalies"][0]["verified_wbw_semantic_words_count"], 3)

            ayah_obj = Ayah.objects.get(corpus__code="anom-37-130", verse_key="37:130")
            self.assertEqual(ayah_obj.semantic_words_count, 3)
            toks = list(ayah_obj.tokens.order_by("position_in_ayah").values_list("location", "token_kind"))
            self.assertEqual(
                toks,
                [
                    ("37:130:1", "word"),
                    ("37:130:2", "word"),
                    ("37:130:3", "word"),
                    ("37:130:4", "end_marker"),
                ],
            )
            raw_rec = RawSourceRecord.objects.get(record_kind="ayah_metadata_anomaly", external_key="37:130")
            self.assertEqual(raw_rec.payload_json["words_count"], 4)
            self.assertEqual(raw_rec.payload_json["text"], raw_37_130_text)
            self.assertEqual(raw_rec.anomaly_flags, ["upstream_ayah_words_count_mismatch_wbw"])


class LegacyCompatibilityTests(TestCase):
    def test_audio_reused_without_duplication_and_legacy_untouched(self):
        sv = _make_source_version("qul-legacy-compat", "v1", "5" * 64)
        corpus = QuranCorpus.objects.create(
            code="hafs-asim-kufi",
            name_arabic="حفص",
            name_english="Hafs",
            expected_surah_count=1,
            expected_ayah_count=1,
            expected_token_count=2,
            expected_semantic_word_count=1,
        )
        cs = Surah.objects.create(
            corpus=corpus,
            surah_number=1,
            legacy_surah_id=1,
            name_arabic="الفاتحة",
            name_without_tashkeel="الفاتحة",
            name_simple="Al-Fatihah",
            name_transliterated="Al-Fatihah",
            revelation_place="makkah",
            revelation_order=1,
            verses_count=1,
            bismillah_pre=False,
            source_version=sv,
        )
        ca = Ayah.objects.create(
            corpus=corpus,
            surah=cs,
            number_in_surah=1,
            number_in_corpus=1,
            verse_key="1:1",
            legacy_verse_pk="S1V1",
            legacy_verse_id=1,
            semantic_words_count=1,
            juz_number=1,
            hizb_number=1,
            rub_number=1,
            manzil_number=1,
            ruku_number=1,
            source_version=sv,
        )

        ls = LegacySurah.objects.create(id=1, name="الفَاتِحَة", name_without_tashkeel="الفاتحة")
        audio = LegacyAudio.objects.create(name="Reciter 1", url="https://example.invalid/001001.mp3")
        lv = LegacyVerse.objects.create(
            id=1,
            verse_pk="S1V1",
            page=1,
            the_quarter=1,
            juz=1,
            surah=ls,
            verse="بِسْمِ",
            verse_without_tashkeel="بسم",
            number_in_surah=1,
            number_in_quran=1,
            is_sajda=False,
        )
        lv.audio.add(audio)

        # Reconcile on synthetic 1-verse subset (legacy_surahs_total/verses_total checks expect 114/6236 in full DB,
        # so assert matched counts & direct Audio FK reuse!)
        report = reconcile_legacy_mapping(corpus, sync_audio=False, sync_surah_tashkeel=False)
        self.assertEqual(report["matched_surahs"], 1)
        self.assertEqual(report["matched_verses"], 1)
        self.assertEqual(report["mapped_audio_links"], 1)

        # Link audio directly onto canonical Ayah and confirm existing verses.Audio is reused (count stays 1)
        ca.audio.add(audio)
        self.assertEqual(LegacyAudio.objects.count(), 1)
        self.assertEqual(ca.audio.count(), 1)
        self.assertEqual(ca.audio.first().pk, audio.pk)
        lv.refresh_from_db()
        self.assertEqual(lv.page, 1)


class QuranCoreAdminTests(TestCase):
    def setUp(self):
        User = get_user_model()
        self.admin_user = User.objects.create_superuser("qa-admin", "qa@example.invalid", "StrongPass!123")
        self.client = Client()
        self.client.force_login(self.admin_user)

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _write_mini_qul_fixture(root)
            import_hafs_foundation(root, corpus_code="admin-corpus", strict_expected_counts=False)
        self.corpus = QuranCorpus.objects.get(code="admin-corpus")

    def test_admin_changelists_render_and_respect_immutability(self):
        models_to_check = [
            "sourceresource",
            "sourceversion",
            "sourceimportbatch",
            "rawsourcerecord",
            "editorialcorrection",
            "qurancorpus",
            "surah",
            "ayah",
            "qurantoken",
            "qurandivision",
            "assetpack",
            "contentrelease",
            "releasechannel",
        ]
        for model_name in models_to_check:
            url = reverse(f"admin:quran_core_{model_name}_changelist")
            resp = self.client.get(url)
            self.assertEqual(resp.status_code, 200, f"Admin changelist failed for {model_name}")

        # Bounded query count on QuranToken changelist
        token_url = reverse("admin:quran_core_qurantoken_changelist")
        with CaptureQueriesContext(connection) as ctx:
            resp = self.client.get(token_url)
        self.assertEqual(resp.status_code, 200)
        self.assertLessEqual(len(ctx), 10, f"Too many queries on QuranTokenAdmin changelist: {len(ctx)}")

        # RawSourceRecordAdmin forbids add and delete
        raw = RawSourceRecord.objects.first()
        self.assertEqual(self.client.get(reverse("admin:quran_core_rawsourcerecord_add")).status_code, 403)
        self.assertEqual(
            self.client.post(reverse("admin:quran_core_rawsourcerecord_delete", args=[raw.pk])).status_code,
            403,
        )

        # Locked ContentRelease forbids deletion in Admin
        sv = SourceVersion.objects.first()
        rel = ContentRelease.objects.create(release_id="admin-locked-r1", corpus=self.corpus)
        pin_source_version(rel, sv)
        validate_release(rel, require_public_rights=False, validate_corpus=False)
        approve_release(rel)
        publish_release(rel, require_public_rights=False, validate_corpus=False)
        self.assertEqual(
            self.client.post(reverse("admin:quran_core_contentrelease_delete", args=[rel.pk])).status_code,
            403,
        )
