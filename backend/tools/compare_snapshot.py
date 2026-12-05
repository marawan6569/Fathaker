"""Print comparison hashes from a local read-only snapshot and a specified Django checkout."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import sys
from urllib.parse import unquote

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('application', type=Path, help='Directory containing manage.py')
parser.add_argument('snapshot', type=Path)
args = parser.parse_args()
application = args.application.resolve(strict=True)
snapshot = args.snapshot.resolve(strict=True)
os.environ.update(DATABASE_URL='', SQLITE_PATH=snapshot.as_uri()+'?mode=ro', DEBUG='0',
                  DEBLOYED='0', K_SERVICE='', DJANGO_SETTINGS_MODULE='fathaker.settings',
                  ALLOWEDHOSTS='localhost', SECRETKEY='disposable-local-review')
os.chdir(application)
sys.path.insert(0, str(application))
import django
django.setup()
from django.db import connection
from django.db.migrations.loader import MigrationLoader
from django.test import Client
from django.urls import resolve, reverse
from radio.models import Radio
from verses.models import Phrase


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, default=str).encode()).hexdigest()


with connection.cursor() as cursor:
    cursor.execute('PRAGMA integrity_check')
    assert cursor.fetchall() == [('ok',)]
    cursor.execute('PRAGMA foreign_key_check')
    assert not cursor.fetchall()
    cursor.execute('SELECT type,name,sql FROM sqlite_master ORDER BY type,name')
    print('schema', digest(cursor.fetchall()))
    for name in sorted(connection.introspection.table_names()):
        cursor.execute('SELECT * FROM ' + connection.ops.quote_name(name) + ' ORDER BY 1')
        rows = cursor.fetchall()
        print(name, len(rows), digest(rows))
loader = MigrationLoader(connection)
print('graph', digest(sorted((key, sorted(p.key for p in node.parents))
                             for key, node in loader.graph.node_map.items())))
routes = []
for slug in Radio.objects.order_by('id').values_list('slug', flat=True):
    url = reverse('radio:radio_detail', kwargs={'slug':slug})
    assert resolve(unquote(url)).kwargs['slug'] == slug
    routes.append(url)
print('radio routes', len(routes), digest(routes))
client = Client(HTTP_HOST='localhost')
phrase = Phrase.objects.order_by('pk').first()
paths = ['/', '/radio/', '/verses/mushaf/', '/verses/search/', '/admin/',
         '/verses/api/verse/1/1/', '/verses/api/mushaf-page/?page=1',
         '/verses/api/range/1/10/', f'/verses/api/mutashabihat/phrase/{phrase.phrase_id}/']
for url in paths:
    response = client.get(url)
    assert response.status_code == (302 if url in ('/', '/admin/') else 200)
    print(url, response.status_code, response.get('Location'),
          hashlib.sha256(response.content).hexdigest() if '/api/' in url else '')
