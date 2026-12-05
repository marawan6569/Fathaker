"""Export allowlisted public content from a read-only local SQLite copy for private QA."""
import argparse
import hashlib
import json
import os
import sqlite3
from pathlib import Path
from tempfile import TemporaryDirectory

from jsonschema import Draft202012Validator

ROOT = Path(__file__).resolve().parents[2]
CONTRACTS = ROOT / 'shared/contracts/v1'
# Selected columns are fixed by the reviewed schema. URL-bearing audio and stream
# fields stay on the server until provider access and redistribution are reviewed.
TABLES = {
    'surahs': 'verses_surah', 'verses': 'verses_verse', 'phrases': 'verses_phrase',
    'occurrences': 'verses_phraseoccurrence', 'audio': 'verses_audio',
    'verse_audio': 'verses_verse_audio', 'stations': 'radio_radio',
    'categories': 'radio_category', 'station_categories': 'radio_radiocategoriesm2m',
    'tags': 'taggit_tag', 'station_tags': 'taggit_taggeditem', 'navigation': 'core_navlink',
}
FILTERS = {
    'station_tags': " WHERE content_type_id IN (SELECT id FROM django_content_type WHERE app_label='radio' AND model='radio')",
    'navigation': ' WHERE is_active=1',
    'tags': " WHERE id IN (SELECT tag_id FROM taggit_taggeditem" +
            " WHERE content_type_id IN (SELECT id FROM django_content_type WHERE app_label='radio' AND model='radio'))",
}
ORDER = {'verses': 'number_in_quran', 'stations': 'rank'}


def schema(name):
    return json.loads((CONTRACTS / (name + '.schema.json')).read_text())


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode()


def check_references(library):
    ids = {name: {row['id'] for row in rows} for name, rows in library.items()}
    if any(len(ids[name]) != len(rows) for name, rows in library.items()):
        raise ValueError('Duplicate primary key')
    for name, fields in json.loads((CONTRACTS / 'references.json').read_text()).items():
        for field, target in fields.items():
            if any(row[field] not in ids[target] for row in library[name]):
                raise ValueError(f'Broken exported reference {name}.{field}')
    verses = library['verses']
    numbers = [v['number_in_quran'] for v in verses]
    if numbers != sorted(set(numbers)) or len({v['verse_pk'] for v in verses}) != len(verses):
        raise ValueError('Invalid verse ordering or identity')


def export(source, destination):
    destination = destination.resolve()
    if destination.is_relative_to(ROOT) or any((p / '.git').exists() for p in (destination, *destination.parents)):
        raise ValueError('Choose a private output directory outside the worktree')
    contract = schema('library')
    library = {}
    with sqlite3.connect(source.resolve(strict=True).as_uri() + '?mode=ro', uri=True) as db:
        db.row_factory = sqlite3.Row
        db.execute('BEGIN')
        if db.execute('PRAGMA foreign_key_check').fetchone():
            raise ValueError('Broken source relationship')
        present = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        legacy = {TABLES['categories'], TABLES['station_categories']}
        if present & legacy and not legacy <= present:
            raise ValueError('Incomplete legacy radio category tables')
        for name, table in TABLES.items():
            # Clean Django databases use taggit. Older snapshots also retain ranked categories.
            if table in legacy and table not in present:
                library[name] = []
                continue
            fields = contract['properties'][name]['items']['required']
            query = f" FROM {table}" + FILTERS.get(name, '')
            rows = [dict(row) for row in db.execute(
                f"SELECT {','.join(fields)}" + query + ' ORDER BY ' + ORDER.get(name, 'id'))]
            if len(rows) != db.execute('SELECT count(*)' + query).fetchone()[0]:
                raise ValueError('Record count mismatch in ' + name)
            library[name] = rows
    for row in library['verses']:
        row['is_sajda'] = bool(row['is_sajda'])
    Draft202012Validator(contract).validate(library)
    check_references(library)
    data = encode(library)
    digest = hashlib.sha256(data).hexdigest()
    manifest = dict(schema=1, sha256=digest, bytes=len(data), verses=len(library['verses']), source='local-snapshot')
    Draft202012Validator(schema('manifest')).validate(manifest)
    destination.mkdir(parents=True, mode=0o700, exist_ok=True)
    with TemporaryDirectory(dir=destination) as stage:
        staged = Path(stage) / 'library.json'
        staged.write_bytes(data)
        immutable = destination / (digest + '.json')
        try:
            os.link(staged, immutable)
        except FileExistsError:
            if immutable.is_symlink() or immutable.read_bytes() != data:
                raise ValueError('Existing immutable object does not match its digest')
        pointer = Path(stage) / 'manifest.json'
        pointer.write_bytes(encode(manifest))
        pointer.replace(destination / 'manifest.json')
    print(json.dumps(manifest))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('copy', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    export(args.copy, args.output)
