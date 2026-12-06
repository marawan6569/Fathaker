"""Emit private QA cases from actual local DRF responses; run via manage.py shell."""
import json
import os
from pathlib import Path

from django.db import connection
from django.test import Client
from verses.models import Verse, Phrase

if connection.vendor != 'sqlite' or not Path(connection.settings_dict['NAME']).is_file():
    raise RuntimeError('Use a disposable local SQLite copy')
destination = Path(os.environ['ORACLE_OUTPUT']).resolve()
if destination.is_relative_to(Path.cwd().parent):
    raise ValueError('Write the private oracle outside the worktree')
client = Client(HTTP_HOST='localhost')
ids = dict(Verse.objects.values_list('verse_pk', 'id'))
cases = []


def add(label, path, query, **params):
    response = client.get('/verses/api/' + path, params)
    assert response.status_code == 200
    rows = response.json()
    cases.append({'label': label, 'query': query, 'ids': [ids[row['verse_pk']] for row in rows]})


for n in sorted({1, 23, 122, 600, 1800, 3200, 6200, 6236, *range(19, 6236, 197)}):
    verse = Verse.objects.get(number_in_quran=n)
    words = verse.verse_without_tashkeel.split()
    for mode, endpoint, q in [
        ('contains', 'search/', words[0]), ('contains', 'search/', ' '.join(words[:2])),
        ('contains', 'search/', verse.verse.split()[0]), ('prefix', 'starts-with/', words[0]),
        ('suffix', 'ends-with/', words[-1]),
    ]:
        add(mode, endpoint, {'text': q, 'mode': mode}, q=q)
    add('surah', f'surah/{verse.surah_id}/', {'text': words[0], 'mode': 'contains', 'surah': verse.surah_id}, q=words[0])
    # VersesList exposes page filtering with the same ordered queryset.
    add('page', 'verses_list', {'text': '', 'mode': 'contains', 'page': verse.page}, page=verse.page)
    add('range', f'range/{n+2}/{n}/', {'text': '', 'mode': 'contains', 'range':[n+2,n]})
for q in ["", "xyz-missing", "م", "الرحمن"]:
    for mode, endpoint in [("contains", "search/"), ("prefix", "starts-with/"), ("suffix", "ends-with/")]:
        add("boundary", endpoint, {"text": q, "mode": mode}, q=q)
for page in [1, 604, 605]:
    add("page bound", "verses_list", {"text": "", "mode": "contains", "page": page}, page=page)
for sid in [1, 2, 114]:
    add("whole surah", f"surah/{sid}/", {"text":"","mode":"contains","surah":sid})
phrase = Phrase.objects.order_by('id').first()
detail = client.get(f'/verses/api/mutashabihat/phrase/{phrase.phrase_id}/').json()
verse_keys = {row['verse']['verse_pk'] for row in detail['occurrences']}
cases.append({'label':'phrase occurrences in reading order', 'query':{'text':'','mode':'contains','phrase': phrase.id},
              'ids':list(Verse.objects.filter(verse_pk__in=verse_keys).order_by('number_in_quran').values_list('id',flat=True))})
# Derive the repeated-word case directly from an existing source representation.
for line in Verse.objects.order_by('number_in_quran').values_list('verse_without_tashkeel',flat=True):
    words = line.split()
    pair = next((a+' '+b for a,b in zip(words,words[1:]) if a==b),None)
    if pair:
        add('repeated word', 'search/', {'text':pair,'mode':'contains'}, q=pair)
        break
destination.write_text(json.dumps(cases,ensure_ascii=False))
print('Comparison cases',len(cases))
