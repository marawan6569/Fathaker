"""CI rehearsal with a clean SQLite schema and neutral rows, outside the checkout."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

from export_library import CONTRACTS, export


class ExportTest(unittest.TestCase):
    def test_local_projection_and_determinism(self):
        fixture = json.loads((CONTRACTS / 'neutral.json').read_text())
        with TemporaryDirectory() as temp:
            root = Path(temp)
            db = root / 'fixture.sqlite3'
            env = dict(os.environ, DATABASE_URL='', SQLITE_PATH=str(db), K_SERVICE='',
                       DEBLOYED='0', DEBUG='0')
            manage = [sys.executable, 'manage.py']
            subprocess.run(manage + ['migrate', '--noinput'], env=env, check=True,
                           stdout=subprocess.DEVNULL)
            seed = """
import json,sys
from django.contrib.auth.models import User
from verses.models import Surah,Verse
data=json.load(sys.stdin)
Surah.objects.bulk_create([Surah(**r) for r in data['surahs']])
Verse.objects.bulk_create([Verse(**r) for r in data['verses']])
User.objects.create_user('private-test-account',email='private@example.invalid')
"""
            subprocess.run(manage + ['shell', '-c', seed], env=env, check=True,
                           input=json.dumps(fixture), text=True, stdout=subprocess.DEVNULL)
            export(db, root/'a')
            export(db, root/'b')
            left = (root/'a/manifest.json').read_bytes()
            self.assertEqual(left, (root/'b/manifest.json').read_bytes())
            manifest = json.loads(left)
            name = manifest['sha256']+'.json'
            data = (root/'a'/name).read_bytes()
            self.assertEqual(data, (root/'b'/name).read_bytes())
            self.assertEqual(hashlib.sha256(data).hexdigest(), manifest['sha256'])
            self.assertEqual(json.loads(data), fixture)


if __name__ == '__main__':
    unittest.main()
