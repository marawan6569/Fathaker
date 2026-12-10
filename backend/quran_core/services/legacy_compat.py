"""Deterministic legacy Verse/Surah/Audio mapping & compatibility verification.

Never mutates legacy `verses_*` tables. Reuses existing `verses.Audio` rows
without duplicating audio files or altering recitation behavior.
"""

from __future__ import annotations

import sqlite3
from pathlib import Path

from django.db import transaction

from verses.models import Audio as LegacyAudio
from verses.models import Surah as LegacySurah
from verses.models import Verse as LegacyVerse

from ..models import Ayah, QuranCorpus, Surah


def reconcile_legacy_mapping(
    corpus: QuranCorpus,
    *,
    sync_audio: bool = False,
    sync_surah_tashkeel: bool = False,
) -> dict:
    """Verify 1-to-1 legacy Surah/Verse/Audio compatibility against live legacy tables."""
    errors: list[str] = []

    legacy_surahs = {
        row["id"]: row
        for row in LegacySurah.objects.all().values("id", "name", "name_without_tashkeel")
    }
    legacy_verses = list(
        LegacyVerse.objects.all()
        .order_by("number_in_quran")
        .values(
            "id",
            "verse_pk",
            "surah_id",
            "number_in_surah",
            "number_in_quran",
            "juz",
            "the_quarter",
            "is_sajda",
        )
    )
    legacy_audio_count = LegacyAudio.objects.count()
    through_model = LegacyVerse.audio.through
    legacy_links = list(through_model.objects.all().values_list("verse_id", "audio_id"))

    canonical_surahs = {s.surah_number: s for s in Surah.objects.filter(corpus=corpus)}
    canonical_ayahs_by_legacy_pk = {
        a.legacy_verse_pk: a
        for a in Ayah.objects.filter(corpus=corpus).select_related("surah")
        if a.legacy_verse_pk
    }
    canonical_ayahs_by_legacy_id = {
        a.legacy_verse_id: a
        for a in Ayah.objects.filter(corpus=corpus).select_related("surah")
        if a.legacy_verse_id
    }

    if len(legacy_surahs) != 114:
        errors.append(f"Expected 114 legacy Surahs, found {len(legacy_surahs)}.")
    if len(legacy_verses) != 6236:
        errors.append(f"Expected 6,236 legacy Verses, found {len(legacy_verses)}.")

    matched_surahs = 0
    surahs_to_update: list[Surah] = []
    for sid, ls in legacy_surahs.items():
        cs = canonical_surahs.get(sid)
        if cs is None or cs.legacy_surah_id != sid:
            errors.append(f"Legacy Surah id={sid} not mapped cleanly to canonical Surah.")
            continue
        matched_surahs += 1
        if sync_surah_tashkeel and cs.name_arabic_tashkeel != ls["name"]:
            cs.name_arabic_tashkeel = ls["name"]
            surahs_to_update.append(cs)

    matched_verses = 0
    rub_differences: list[dict] = []
    juz_differences: list[dict] = []
    sajda_differences: list[dict] = []
    legacy_verse_id_to_canonical_ayah_id: dict[int, int] = {}

    for lv in legacy_verses:
        ca_pk = canonical_ayahs_by_legacy_pk.get(lv["verse_pk"])
        ca_id = canonical_ayahs_by_legacy_id.get(lv["id"])
        if ca_pk is None or ca_id is None or ca_pk.id != ca_id.id:
            errors.append(f"Legacy Verse id={lv['id']} pk={lv['verse_pk']} failed deterministic lookup.")
            continue
        if (
            ca_pk.surah.surah_number != lv["surah_id"]
            or ca_pk.number_in_surah != lv["number_in_surah"]
            or ca_pk.number_in_corpus != lv["number_in_quran"]
        ):
            errors.append(f"Legacy Verse {lv['verse_pk']} coordinate mismatch with canonical {ca_pk.verse_key}.")
            continue
        matched_verses += 1
        legacy_verse_id_to_canonical_ayah_id[lv["id"]] = ca_pk.id

        if ca_pk.rub_number != lv["the_quarter"]:
            rub_differences.append({
                "verse_key": ca_pk.verse_key,
                "legacy_verse_pk": lv["verse_pk"],
                "legacy_the_quarter": lv["the_quarter"],
                "canonical_rub_number": ca_pk.rub_number,
            })
        if ca_pk.juz_number != lv["juz"]:
            juz_differences.append({
                "verse_key": ca_pk.verse_key,
                "legacy_juz": lv["juz"],
                "canonical_juz": ca_pk.juz_number,
            })
        if bool(ca_pk.sajda_number) != bool(lv["is_sajda"]):
            sajda_differences.append({
                "verse_key": ca_pk.verse_key,
                "legacy_is_sajda": bool(lv["is_sajda"]),
                "canonical_sajda_number": ca_pk.sajda_number,
            })

    # Verify all legacy verse/audio links map cleanly to canonical Ayah IDs
    mapped_audio_pairs: list[tuple[int, int]] = []
    unmapped_audio_links = 0
    for verse_id, audio_id in legacy_links:
        ca_id = legacy_verse_id_to_canonical_ayah_id.get(verse_id)
        if ca_id is None:
            unmapped_audio_links += 1
        else:
            mapped_audio_pairs.append((ca_id, audio_id))
    if unmapped_audio_links:
        errors.append(f"{unmapped_audio_links} legacy verse/audio links could not be mapped.")

    synced_audio_links = 0
    if sync_audio and not errors:
        ayah_audio_through = Ayah.audio.through
        with transaction.atomic():
            if surahs_to_update:
                Surah.objects.bulk_update(surahs_to_update, ["name_arabic_tashkeel"], batch_size=200)
            existing_pairs = set(
                ayah_audio_through.objects.filter(ayah__corpus=corpus).values_list("ayah_id", "audio_id")
            )
            missing_pairs = [
                ayah_audio_through(ayah_id=aid, audio_id=aud_id)
                for aid, aud_id in mapped_audio_pairs
                if (aid, aud_id) not in existing_pairs
            ]
            if missing_pairs:
                ayah_audio_through.objects.bulk_create(missing_pairs, batch_size=2000)
            synced_audio_links = ayah_audio_through.objects.filter(ayah__corpus=corpus).count()
    elif sync_surah_tashkeel and surahs_to_update and not errors:
        Surah.objects.bulk_update(surahs_to_update, ["name_arabic_tashkeel"], batch_size=200)

    canonical_audio_link_count = Ayah.audio.through.objects.filter(ayah__corpus=corpus).count()
    if sync_audio and canonical_audio_link_count != len(legacy_links):
        errors.append(
            f"Canonical ayah/audio link count ({canonical_audio_link_count}) != legacy ({len(legacy_links)})."
        )

    return {
        "status": "PASS" if not errors else "FAIL",
        "corpus_code": corpus.code,
        "legacy_surahs_total": len(legacy_surahs),
        "matched_surahs": matched_surahs,
        "legacy_verses_total": len(legacy_verses),
        "matched_verses": matched_verses,
        "legacy_audio_rows": legacy_audio_count,
        "legacy_verse_audio_links": len(legacy_links),
        "mapped_audio_links": len(mapped_audio_pairs),
        "canonical_ayah_audio_links": canonical_audio_link_count,
        "synced_audio": sync_audio,
        "synced_audio_links": synced_audio_links,
        "audio_rows_duplicated": 0,
        "juz_differences": juz_differences,
        "sajda_differences": sajda_differences,
        "rub_differences": rub_differences,
        "errors": errors,
    }


def rehearse_from_legacy_sqlite(corpus: QuranCorpus, legacy_sqlite_path: Path) -> dict:
    """Read-only rehearsal against a disposable copy of the legacy SQLite database."""
    resolved = Path(legacy_sqlite_path).expanduser().resolve(strict=True)
    uri = resolved.as_uri() + "?mode=ro"
    errors: list[str] = []

    with sqlite3.connect(uri, uri=True) as conn:
        conn.row_factory = sqlite3.Row
        legacy_surahs = [dict(r) for r in conn.execute("SELECT id, name, name_without_tashkeel FROM verses_surah ORDER BY id")]
        legacy_verses = [
            dict(r)
            for r in conn.execute(
                "SELECT id, verse_pk, surah_id, number_in_surah, number_in_quran, juz, the_quarter, is_sajda "
                "FROM verses_verse ORDER BY number_in_quran"
            )
        ]
        legacy_audio_count = conn.execute("SELECT count(*) FROM verses_audio").fetchone()[0]
        legacy_links = conn.execute("SELECT verse_id, audio_id FROM verses_verse_audio").fetchall()

    canonical_by_pk = {
        a.legacy_verse_pk: a
        for a in Ayah.objects.filter(corpus=corpus).select_related("surah")
        if a.legacy_verse_pk
    }
    canonical_surah_ids = set(Surah.objects.filter(corpus=corpus).values_list("legacy_surah_id", flat=True))

    matched_surahs = sum(1 for s in legacy_surahs if s["id"] in canonical_surah_ids)
    matched_verses = 0
    rub_diffs: list[dict] = []
    valid_verse_ids: set[int] = set()

    for lv in legacy_verses:
        ca = canonical_by_pk.get(lv["verse_pk"])
        if (
            ca is None
            or ca.legacy_verse_id != lv["id"]
            or ca.number_in_corpus != lv["number_in_quran"]
            or ca.surah.surah_number != lv["surah_id"]
            or ca.number_in_surah != lv["number_in_surah"]
        ):
            errors.append(f"Mismatch on legacy verse {lv['verse_pk']} (id={lv['id']}).")
            continue
        matched_verses += 1
        valid_verse_ids.add(lv["id"])
        if ca.rub_number != lv["the_quarter"]:
            rub_diffs.append({
                "verse_key": ca.verse_key,
                "legacy_verse_pk": lv["verse_pk"],
                "legacy_the_quarter": lv["the_quarter"],
                "canonical_rub_number": ca.rub_number,
            })

    mapped_audio_links = sum(1 for verse_id, _ in legacy_links if verse_id in valid_verse_ids)
    if matched_surahs != 114:
        errors.append(f"Matched {matched_surahs}/114 surahs.")
    if matched_verses != 6236:
        errors.append(f"Matched {matched_verses}/6236 verses.")
    if mapped_audio_links != len(legacy_links):
        errors.append(f"Mapped {mapped_audio_links}/{len(legacy_links)} audio links.")

    return {
        "status": "PASS" if not errors else "FAIL",
        "source_sqlite": str(resolved),
        "corpus_code": corpus.code,
        "legacy_surahs_total": len(legacy_surahs),
        "matched_surahs": matched_surahs,
        "legacy_verses_total": len(legacy_verses),
        "matched_verses": matched_verses,
        "legacy_audio_rows": legacy_audio_count,
        "legacy_verse_audio_links": len(legacy_links),
        "mapped_audio_links": mapped_audio_links,
        "rub_differences": rub_diffs,
        "errors": errors,
    }
