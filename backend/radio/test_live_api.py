import json
import os
import subprocess
import sys
import threading
import uuid
from datetime import timedelta
from io import StringIO
from pathlib import Path
from unittest import mock, skipUnless

from django.conf import settings
from django.core.cache import caches
from django.core.management import CommandError, call_command
from django.db import IntegrityError, OperationalError, connection, connections, transaction
from django.db.migrations.executor import MigrationExecutor
from django.test import Client, TestCase, TransactionTestCase, override_settings
from django.urls import reverse
from django.utils import timezone
from jsonschema import Draft202012Validator

from core.models import NavLink
from .models import Radio, RadioInstallationLike, RadioViewReceipt

CONTRACTS = Path(settings.BASE_DIR).parent / 'shared/contracts/live'
CATALOG, EVENTS = '/radio/api/catalog/', '/radio/api/events/'
APP = 'https://localhost'
RATES = {'catalog': '1000/min', 'events': '1000/min'}


def contract(name, data):
    schema = json.loads((CONTRACTS / f'{name}.schema.json').read_text())
    # Python's `re` has no \p classes. \w covers the same letters, marks and digits closely enough here.
    text = json.dumps(schema).replace(r'\\p{L}\\p{M}\\p{N}_', r'\\w\\u0300-\\u036f\\u0610-\\u065f')
    Draft202012Validator(json.loads(text)).validate(data)
    return data


def new_id():
    return str(uuid.uuid4())


def view(station, event_id=None):
    return {'eventId': event_id or new_id(), 'type': 'view', 'stationId': getattr(station, 'pk', station)}


def like(station, installation, event_id=None):
    return {**view(station, event_id), 'type': 'like', 'installationId': installation}


@override_settings(RADIO_API_RATES=RATES)
class LiveApiCase(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.first = Radio.objects.create(
            name='إذاعة القرآن', stream_url='https://Qurango.net/radio/first', rank=1, image='radio/new image.png',
            description='وصف', views_count=5487, likes_count=45)
        cls.second = Radio.objects.create(name='إذاعة ثانية', stream_url='https://qurango.net/radio/second', rank=2)
        cls.first.tags.add('تلاوات')

    def setUp(self):
        caches['radio-throttle'].clear()

    def send(self, *events, status=200, **extra):
        response = self.client.post(EVENTS, {'schema': 1, 'events': list(events)}, content_type='application/json', **extra)
        self.assertEqual(response.status_code, status, response.content)
        return contract('radio-events-result', response.json()) if status == 200 else response.json()

    def statuses(self, *events):
        return [r['status'] + (f":{r['code']}" if 'code' in r else '') for r in self.send(*events)['results']]

    def counters(self, radio):
        return Radio.objects.values_list('views_count', 'likes_count').get(pk=radio.pk)


class CatalogTests(LiveApiCase):
    def catalog(self, **headers):
        response = self.client.get(CATALOG, headers=headers)
        self.assertEqual(response.status_code, 200)
        return contract('radio-catalog', response.json())

    def test_catalog_holds_fresh_metadata_and_counters_in_rank_order(self):
        with self.assertNumQueries(2):
            data = self.catalog()
        self.assertEqual([s['id'] for s in data['stations']], [self.first.pk, self.second.pk])
        first = data['stations'][0]
        tag = self.first.tags.get()
        self.assertEqual((first['name'], first['slug'], first['streamUrl'], first['description']),
                         ('إذاعة القرآن', self.first.slug, 'https://Qurango.net/radio/first', 'وصف'))
        self.assertEqual((first['viewsCount'], first['likesCount'], first['tagIds']), (5487, 45, [tag.pk]))
        self.assertEqual(data['tags'], [{'id': tag.pk, 'name': 'تلاوات', 'slug': tag.slug}])
        self.assertEqual(first['image'], 'radio/new image.png')
        Radio.objects.filter(pk=self.first.pk).update(views_count=6000, name='اسم جديد')
        self.assertEqual([(s['name'], s['viewsCount']) for s in self.catalog()['stations']][0], ('اسم جديد', 6000))

    def test_artwork_is_absolute_https_or_missing(self):
        self.assertIsNone(self.catalog()['stations'][0]['thumbUrl'])  # the test server speaks http
        response = self.client.get(CATALOG, secure=True)
        first, second = contract('radio-catalog', response.json())['stations']
        self.assertEqual(first['thumbUrl'], 'https://testserver/media/radio/new%20image.png')
        self.assertEqual((second['image'], second['thumbUrl'], second['artworkUrl']), (None, None, None))

    def test_unusable_stream_addresses_are_withheld_without_losing_the_station(self):
        for url in ('http://qurango.net/a', 'https://user:pass@qurango.net/a', 'ftp://qurango.net/a', '',
                    'https://qurango.net:bad/a', 'javascript:alert(1)', 'https://qurango.net/a"b'):
            with self.subTest(url):
                Radio.objects.filter(pk=self.first.pk).update(stream_url=url)
                self.assertIsNone(self.catalog()['stations'][0]['streamUrl'])

    def test_conditional_refresh(self):
        response = self.client.get(CATALOG)
        etag = response['ETag']
        self.assertEqual(etag, f'W/"{response.json()["revision"]}"')
        same = self.client.get(CATALOG, headers={'if-none-match': f'"other", {etag}'})
        self.assertEqual((same.status_code, same.content, same['ETag']), (304, b'', etag))
        self.send(view(self.second))
        self.assertEqual(self.client.get(CATALOG, headers={'if-none-match': etag}).status_code, 200)

    def test_disabled_and_removed_stations_leave_the_catalog(self):
        Radio.objects.filter(pk=self.first.pk).update(is_active=False)
        self.assertEqual([s['id'] for s in self.catalog()['stations']], [self.second.pk])
        added = Radio.objects.create(name='إذاعة جديدة', stream_url='https://example.test/new', rank=3)
        self.second.delete()
        self.assertEqual([s['id'] for s in self.catalog()['stations']], [added.pk])

    def test_reading_the_catalog_writes_nothing_and_opens_no_session(self):
        response = self.client.get(CATALOG)
        self.assertEqual(self.counters(self.first), (5487, 45))
        self.assertFalse(response.cookies)
        self.assertEqual(response['Cache-Control'], 'no-store')


class EventTests(LiveApiCase):
    def test_five_openings_are_five_views_and_the_replay_adds_none(self):
        batch = [view(self.first) for _ in range(5)] + [like(self.first, new_id())]
        contract('radio-events', {'schema': 1, 'events': batch})
        result = self.send(*batch)
        self.assertEqual([r['eventId'] for r in result['results']], [e['eventId'] for e in batch])
        self.assertEqual({r['status'] for r in result['results']}, {'accepted'})
        self.assertEqual(result['stations'], [{'id': self.first.pk, 'viewsCount': 5492, 'likesCount': 46}])
        # The first answer was lost, so the client sends the same batch again, twice.
        for _ in range(2):
            replay = self.send(*batch)
            self.assertEqual({r['status'] for r in replay['results']}, {'duplicate'})
            self.assertEqual(replay['stations'], result['stations'])
        self.assertEqual(self.counters(self.first), (5492, 46))
        self.assertEqual(self.counters(self.second), (0, 0))

    def test_partly_repeated_batch_counts_only_the_new_events(self):
        old = view(self.first)
        self.send(old)
        fresh = view(self.first)
        self.assertEqual(self.statuses(old, fresh, fresh), ['duplicate', 'accepted', 'duplicate'])
        self.assertEqual(self.counters(self.first)[0], 5489)

    def test_one_like_per_installation_and_station(self):
        one, two = new_id(), new_id()
        self.assertEqual(self.statuses(like(self.first, one), like(self.first, one), like(self.second, one)),
                         ['accepted', 'duplicate', 'accepted'])
        # Removed and added again later: a new event, but the same installation and station.
        self.assertEqual(self.statuses(like(self.first, one), like(self.first, two)), ['duplicate', 'accepted'])
        self.assertEqual((self.counters(self.first), self.counters(self.second)), ((5487, 47), (0, 1)))
        with self.assertRaises(IntegrityError), transaction.atomic():
            RadioInstallationLike.objects.create(installation_id=one, radio=self.first)

    def test_invalid_events_do_not_block_valid_ones(self):
        bad = [
            (None, 'invalid_event'), ('view', 'invalid_event'), ({}, 'invalid_event'),
            ({**view(self.first), 'eventId': 'not-a-uuid'}, 'invalid_event'),
            ({**view(self.first), 'eventId': '6ba7b810-9dad-11d1-80b4-00c04fd430c8'}, 'invalid_event'),  # version 1
            ({**view(self.first), 'eventId': 5}, 'invalid_event'),
            ({**view(self.first), 'type': 'play'}, 'unsupported_type'),
            ({**view(self.first), 'type': ['view']}, 'unsupported_type'),
            ({**view(self.first), 'stationId': str(self.first.pk)}, 'invalid_event'),
            ({**view(self.first), 'stationId': True}, 'invalid_event'),
            ({**view(self.first), 'stationId': 2 ** 70}, 'invalid_event'),
            ({**view(self.first), 'type': 'like'}, 'invalid_event'),
            (like(self.first, 'device-serial'), 'invalid_event'),
            (view(999999), 'unknown_station'), (like(999999, new_id()), 'unknown_station'),
        ]
        batch = [view(self.first), *(event for event, _ in bad), like(self.first, new_id())]
        self.assertEqual(self.statuses(*batch), ['accepted', *(f'rejected:{code}' for _, code in bad), 'accepted'])
        self.assertEqual(self.counters(self.first), (5488, 46))
        self.assertEqual((RadioViewReceipt.objects.count(), RadioInstallationLike.objects.count()), (1, 1))

    def test_events_queued_before_a_station_was_disabled_still_count(self):
        Radio.objects.filter(pk=self.first.pk).update(is_active=False)
        self.assertEqual(self.statuses(view(self.first), like(self.first, new_id())), ['accepted', 'accepted'])
        self.assertEqual(self.counters(self.first), (5488, 46))

    def test_batch_limits_and_malformed_requests(self):
        self.assertEqual(self.statuses(*[view(self.first) for _ in range(50)]), ['accepted'] * 50)
        largest = {'schema': 1, 'events': [like(2 ** 53, new_id()) for _ in range(50)]}
        self.assertLess(len(json.dumps(largest)), 16 * 1024)

        def refused(body, content_type='application/json'):
            response = self.client.post(EVENTS, body, content_type=content_type)
            return response.status_code, response.json()

        for body, status, code in (
            ({'schema': 1, 'events': [view(self.first) for _ in range(51)]}, 413, 'batch_too_large'),
            ({'schema': 1, 'events': []}, 400, 'invalid_batch'), ({'schema': 1}, 400, 'invalid_batch'),
            ([view(self.first)], 400, 'invalid_batch'), ({'schema': 1, 'events': {}}, 400, 'invalid_batch'),
            ({'schema': 2, 'events': [view(self.first)]}, 400, 'unsupported_schema'),
            ({'schema': True, 'events': [view(self.first)]}, 400, 'unsupported_schema'),
            ('{"schema": 1, "events": [', 400, 'invalid_json'), ('{"schema": NaN}', 400, 'invalid_json'),
            (json.dumps({'schema': 1, 'events': [view(self.first)], 'pad': 'x' * 17000}), 413, 'payload_too_large'),
        ):
            with self.subTest(code=code):
                self.assertEqual(refused(body), (status, {'schema': 1, 'error': code}))
        self.assertEqual(refused('a=1', 'application/x-www-form-urlencoded')[1]['error'], 'unsupported_media_type')
        self.assertEqual(self.client.get(EVENTS).json()['error'], 'method_not_allowed')
        self.assertEqual(self.counters(self.first)[0], 5537)

    def test_a_failure_rolls_everything_back_and_asks_for_the_same_batch_again(self):
        batch = [view(self.first), like(self.first, new_id())]
        for failure in (OperationalError('database is locked'), IntegrityError('lost race')):
            with mock.patch.object(RadioInstallationLike.objects, 'bulk_create', side_effect=failure):
                response = self.client.post(EVENTS, {'schema': 1, 'events': batch}, content_type='application/json')
            self.assertEqual((response.status_code, response.json()['error'], response['Retry-After']),
                             (503, 'temporarily_unavailable', '2'))
            self.assertEqual((self.counters(self.first), RadioViewReceipt.objects.count()), ((5487, 45), 0))
        self.assertEqual(self.statuses(*batch), ['accepted', 'accepted'])

    @override_settings(RADIO_API_RATES={'catalog': '2/min', 'events': '1/min'})
    def test_rate_limit_counts_nothing_and_says_when_to_retry(self):
        self.send(view(self.first))
        event = view(self.first)
        response = self.client.post(EVENTS, {'schema': 1, 'events': [event]}, content_type='application/json',
                                    headers={'origin': APP})
        self.assertEqual((response.status_code, response.json()), (429, {'schema': 1, 'error': 'rate_limited'}))
        self.assertTrue(0 < int(response['Retry-After']) <= 60)
        # Without these, the Android app could not see the answer at all.
        self.assertEqual((response['Access-Control-Allow-Origin'], response['Access-Control-Expose-Headers']),
                         (APP, 'Retry-After'))
        self.assertEqual(self.counters(self.first)[0], 5488)
        self.assertEqual([self.client.get(CATALOG).status_code for _ in range(3)], [200, 200, 429])

    def test_no_identity_is_stored_with_views(self):
        self.send(view(self.first))
        self.assertEqual({f.name for f in RadioViewReceipt._meta.get_fields()}, {'event_id', 'received_at'})
        self.assertFalse(RadioInstallationLike.objects.exists())

    def test_v1_counters_keep_working_and_share_the_totals(self):
        NavLink.objects.create(name='radios_list', display_name='Radio', destination='radio:radios_list')
        detail = reverse('radio:radio_detail', kwargs={'slug': self.first.slug})
        self.assertEqual(self.client.get(detail).status_code, 200)
        liked = self.client.post(reverse('radio:radio_like', kwargs={'slug': self.first.slug}))
        self.assertEqual(liked.json(), {'likes_count': 46})
        self.send(view(self.first))
        self.assertEqual(self.counters(self.first), (5489, 46))
        Radio.objects.filter(pk=self.first.pk).update(is_active=False)
        self.assertEqual(self.client.get(detail).status_code, 404)
        self.assertEqual([r.pk for r in self.client.get('/radio/').context['radios']], [self.second.pk])
        self.assertEqual(self.counters(self.first), (5489, 46))


class CrossOriginTests(LiveApiCase):
    def test_only_the_listed_origins_are_answered_and_never_with_credentials(self):
        for origin, allowed in ((APP, True), ('https://evil.test', False), ('null', False), ('http://localhost', False),
                                ('https://localhost.evil.test', False)):
            for response in (self.client.get(CATALOG, headers={'origin': origin}),
                             self.client.options(EVENTS, headers={'origin': origin, 'access-control-request-method': 'POST'})):
                with self.subTest(origin=origin, status=response.status_code):
                    self.assertEqual(response.get('Access-Control-Allow-Origin'), origin if allowed else None)
                    self.assertNotIn('Access-Control-Allow-Credentials', response)
                    self.assertIn('Origin', response['Vary'])

    def test_preflight(self):
        response = self.client.options(CATALOG, headers={'origin': APP})
        self.assertEqual((response.status_code, response['Access-Control-Allow-Methods'], response['Access-Control-Allow-Headers']),
                         (204, 'GET', 'Content-Type, If-None-Match'))

    def test_other_endpoints_stay_same_origin(self):
        response = self.client.post(reverse('radio:radio_like', kwargs={'slug': self.first.slug}), headers={'origin': APP})
        self.assertNotIn('Access-Control-Allow-Origin', response)

    def test_events_need_no_csrf_token(self):
        client = Client(enforce_csrf_checks=True)
        response = client.post(EVENTS, {'schema': 1, 'events': [view(self.first)]}, content_type='application/json')
        self.assertEqual(response.status_code, 200)


class ReceiptPruningTests(LiveApiCase):
    def test_old_receipts_go_and_counters_stay(self):
        batch = [view(self.first) for _ in range(4)]
        self.send(*batch, like(self.first, new_id()))
        RadioViewReceipt.objects.filter(pk__in=[e['eventId'] for e in batch[:3]]).update(
            received_at=timezone.now() - timedelta(days=181))

        def prune(*args):
            out = StringIO()
            call_command('prune_radio_receipts', *args, stdout=out)
            return out.getvalue().strip()

        self.assertEqual(prune('--dry-run'), '3 receipts would be deleted.')
        self.assertEqual(prune('--batch-size', '2'), '3 receipts deleted.')
        self.assertEqual((RadioViewReceipt.objects.count(), RadioInstallationLike.objects.count()), (1, 1))
        self.assertEqual(self.counters(self.first), (5491, 46))
        with self.assertRaises(CommandError):
            prune('--older-than-days', '179')


class LiveMigrationTests(TransactionTestCase):
    def test_existing_stations_keep_identity_and_counters(self):
        before, after = [('radio', '0010_alter_radio_slug_unique')], [('radio', '0011_live_radio_services')]
        executor = MigrationExecutor(connection)
        executor.migrate(before)
        self.addCleanup(lambda: MigrationExecutor(connection).migrate(after))
        OldRadio = executor.loader.project_state(before).apps.get_model('radio', 'Radio')
        old = OldRadio.objects.create(id=4, name='قديمة', slug='قديمة', rank=1, views_count=5487, likes_count=45,
                                      stream_url='https://qurango.net/a', image='radio/a.png')
        executor = MigrationExecutor(connection)
        executor.migrate(after)
        row = Radio.objects.get()
        for field in OldRadio._meta.concrete_fields:
            self.assertEqual(getattr(row, field.attname), getattr(old, field.attname), field.name)
        self.assertIs(row.is_active, True)
        # A rolled-back release does not know the new column and must still be able to add a station.
        with connection.cursor() as cursor:
            cursor.execute("INSERT INTO radio_radio (name, stream_url, rank, likes_count, views_count, slug) "
                           "VALUES ('b', 'https://qurango.net/b', 2, 0, 0, 'b')")
        self.assertIs(Radio.objects.get(slug='b').is_active, True)


@skipUnless(connection.vendor == 'postgresql', 'Row locks need PostgreSQL.')
@override_settings(RADIO_API_RATES=RATES)
class ConcurrentDeliveryTests(TransactionTestCase):
    """Real parallel requests on separate connections.

    Each must succeed at its first attempt. Without the row locks the unique constraints would still
    prevent double counting, but the losers would get 503 and have to retry.
    """

    def setUp(self):
        caches['radio-throttle'].clear()
        self.stations = [Radio.objects.create(name=f's{n}', stream_url='https://x.test', rank=n, views_count=100, likes_count=7)
                         for n in range(1, 5)]

    def deliver(self, batches):
        barrier, answers = threading.Barrier(len(batches)), [None] * len(batches)

        def run(index, batch):
            try:
                client = Client()
                barrier.wait(10)
                response = client.post(EVENTS, {'schema': 1, 'events': batch}, content_type='application/json')
                answers[index] = (response.status_code, response.json())
            finally:
                connections.close_all()

        threads = [threading.Thread(target=run, args=pair) for pair in enumerate(batches)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(60)
        self.assertEqual({answer and answer[0] for answer in answers}, {200})
        return [answer[1] for answer in answers]

    def test_the_same_batch_delivered_by_many_workers_counts_once(self):
        installation = new_id()
        batch = [view(s) for s in self.stations for _ in range(5)] + [like(s, installation) for s in self.stations]
        answers = self.deliver([batch] * 8)
        accepted = [r['eventId'] for a in answers for r in a['results'] if r['status'] == 'accepted']
        self.assertEqual(sorted(accepted), sorted(e['eventId'] for e in batch))
        self.assertEqual(set(Radio.objects.values_list('views_count', 'likes_count')), {(105, 8)})

    def test_overlapping_stations_in_opposite_order_do_not_deadlock_or_lose_updates(self):
        batches = [[view(s) for s in (self.stations if n % 2 else self.stations[::-1]) for _ in range(10)] for n in range(8)]
        self.deliver(batches)
        self.assertEqual(set(Radio.objects.values_list('views_count', flat=True)), {180})

    def test_one_installation_liking_from_many_connections(self):
        installation = new_id()
        self.deliver([[like(self.stations[0], installation)] for _ in range(8)])
        self.assertEqual(Radio.objects.get(pk=self.stations[0].pk).likes_count, 8)
        self.assertEqual(RadioInstallationLike.objects.count(), 1)


class SettingsTests(TestCase):
    def test_only_exact_origins_can_be_configured(self):
        def check(origins, production):
            env = {**os.environ, 'RADIO_API_ALLOWED_ORIGINS': origins, 'DEBUG': '0', 'DEBLOYED': '1' if production else '0',
                   'SECRETKEY': 'x' * 60, 'ALLOWEDHOSTS': 'a.test', 'TRUSTEDORIGINS': 'https://a.test', 'GS_BUCKET_NAME': 'none',
                   'DATABASE_URL': 'postgresql://nobody@127.0.0.1:1/none' if production else ''}
            code = 'from fathaker import settings; print(sorted(settings.RADIO_API_ALLOWED_ORIGINS))'
            done = subprocess.run([sys.executable, '-c', code], cwd=settings.BASE_DIR, env=env, capture_output=True, text=True)
            return done.stdout.strip() if done.returncode == 0 else done.stderr.strip().splitlines()[-1]

        self.assertEqual(check('https://localhost; https://app.example.org', True), "['https://app.example.org', 'https://localhost']")
        self.assertEqual(check('http://127.0.0.1:4311', False), "['http://127.0.0.1:4311']")
        for origins in ('*', 'https://*', 'https://*.example.org', 'https://a.test/', 'null', 'http://127.0.0.1:4311', 'http://a.test'):
            with self.subTest(origins):
                self.assertIn('ImproperlyConfigured', check(origins, True))
