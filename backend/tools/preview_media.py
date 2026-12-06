"""Prepare private playback metadata and art for a local UI preview."""
import argparse
import hashlib
import json
import re
import sqlite3
from pathlib import Path
from urllib.parse import urlsplit

from PIL import Image, ImageOps


def public_url(value, hosts):
    url = urlsplit(value)
    if (url.scheme == 'https' and url.netloc.lower() in hosts and not url.query
            and not url.fragment and url.path.startswith('/')):
        return value
    return None


def prepare(snapshot, export, media, output):
    manifest = json.loads((export / 'manifest.json').read_bytes())
    raw = (export / (manifest['sha256'] + '.json')).read_bytes()
    digest = hashlib.sha256(raw).hexdigest()
    if digest != manifest['sha256'] or manifest['source'] != 'local-snapshot':
        raise ValueError('Expected a verified private export')
    library = json.loads(raw)
    if any((p / '.git').exists() for p in (output.resolve(), *output.resolve().parents)):
        raise ValueError('Choose a new private directory outside Git')
    output.mkdir(mode=0o700, parents=True, exist_ok=False)
    art = json.loads((Path(__file__).resolve().parents[1] / 'radio/image_manifest.json').read_bytes())['images']
    with sqlite3.connect(snapshot.resolve(strict=True).as_uri() + '?mode=ro&immutable=1', uri=True) as db:
        radio = {i: (slug, description, public_url(url, {'qurango.net', 'backup.qurango.net'}))
                 for i, slug, description, url in db.execute('SELECT id,slug,description,stream_url FROM radio_radio')}
        audio = {i: public_url(url, {'cdn.islamic.network', 'cdn.alquran.cloud'})
                 for i, url in db.execute('SELECT id,url FROM verses_audio')}
        routes = {'radio:radios_list': '/radio/', 'verses:quran_search': '/verses/search/',
                  'verses:quran_mushaf': '/verses/mushaf/'}
        social_hosts = {'github.com', 'www.linkedin.com', 'www.facebook.com',
                        'blog.marwanfazora.com', 'marwanfazora.com'}
        navigation = {}
        visible = {link['id'] for link in library['navigation']}
        for key, dest, external in db.execute(
                'SELECT id,destination,is_external FROM core_navlink WHERE is_active=1'):
            if key not in visible:
                continue
            url = urlsplit(dest)
            if external and url.scheme == 'https' and url.netloc.lower() in social_hosts:
                navigation[key] = dest
            elif not external and dest in routes:
                navigation[key] = routes[dest]
    stations = {}
    for row in library['stations']:
        slug, description, url = radio[row['id']]
        if slug != row['slug']:
            raise ValueError('Station identity mismatch')
        entry = stations[row['id']] = dict(description=description, url=url)
        key = row['image']
        if not key or key not in art or not re.fullmatch(r'radio/[^/]+', key):
            continue
        source = (media / key).resolve()
        if not source.is_relative_to(media.resolve()) or not source.is_file():
            continue
        if hashlib.sha256(source.read_bytes()).hexdigest() != art[key]['source']['sha256']:
            raise ValueError('Station image digest mismatch')
        with Image.open(source) as original:
            for kind, size in [('thumb', 128), ('artwork', 768)]:
                image = ImageOps.exif_transpose(original).convert('RGBA')
                image.thumbnail((size, size), Image.Resampling.LANCZOS)
                image.info.clear()
                name = f"{row['id']}-{kind}.webp"
                image.save(output / name, quality=84)
                entry[kind] = '/local-media/' + name
    catalog = dict(revision=digest, navigation=navigation, stations=stations, audio={r['id']: audio[r['id']] for r in library['audio']})
    (output / 'catalog.json').write_text(json.dumps(catalog, ensure_ascii=False, separators=(',', ':')))
    print(f"{len(stations)} stations; {len(catalog['audio'])} audio references; {len(list(output.glob('*.webp')))} images")


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ('snapshot', 'export', 'media', 'output'):
        parser.add_argument(arg, type=Path)
    args = parser.parse_args()
    prepare(args.snapshot, args.export, args.media, args.output)
