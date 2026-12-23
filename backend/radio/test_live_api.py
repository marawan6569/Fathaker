import json
import os
import subprocess
import sys
import threading
from functools import partial
from pathlib import Path
from unittest import mock, skipUnless

from django.apps import apps
from django.conf import settings
from django.contrib.admin import site as admin_site
from django.contrib.auth import get_user_model
from django.core.cache import caches
from django.db import OperationalError, connection, connections, transaction
from django.db.migrations.executor import MigrationExecutor
from django.test import Client, RequestFactory, TestCase, TransactionTestCase, override_settings
from django.urls import reverse
from jsonschema import Draft202012Validator

from core.models import NavLink
from .models import Radio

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

    def send(self, body):
        response = self.client.post(EVENTS, body, content_type='application/json')
        self.assertEqual(response.status_code, 200, response.content)
        return contract('radio-events-result', response.json())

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
        self.send({'views': {str(self.second.pk): 1}})
        self.assertEqual(self.client.get(CATALOG, headers={'if-none-match': etag}).status_code, 200)

    def test_disabled_and_removed_stations_leave_the_catalog(self):
        Radio.objects.filter(pk=self.first.pk).update(is_active=False)
        self.assertEqual([s['id'] for s in self.catalog()['stations']], [self.second.pk])
        added = Radio.objects.create(name='إذاعة جديدة', stream_url='https://example.test/new', rank=3)
        self.second.delete()
        self.assertEqual([s['id'] for s in self.catalog()['stations']], [added.pk])

    def test_a_catalog_without_active_stations_is_a_valid_empty_list(self):
        Radio.objects.update(is_active=False)
        data = self.catalog()
        self.assertEqual((data['stations'], data['tags']), ([], []))

    def test_reading_the_catalog_writes_nothing_and_opens_no_session(self):
        response = self.client.get(CATALOG)
        self.assertEqual(self.counters(self.first), (5487, 45))
        self.assertFalse(response.cookies)
        self.assertEqual(response['Cache-Control'], 'no-store')


class IncrementTests(LiveApiCase):
    def test_increments_of_several_stations_are_added_to_the_historical_counters(self):
        third = Radio.objects.create(name='ثالثة', stream_url='https://x.test', rank=3, views_count=10, likes_count=1)
        body = contract('radio-events', {'views': {str(self.first.pk): 5, str(self.second.pk): 3, str(third.pk): 8},
                                         'likes': [self.first.pk, self.second.pk]})
        self.assertEqual(self.send(body), {'schema': 1, 'rejected': [], 'stations': [
            {'id': self.first.pk, 'viewsCount': 5492, 'likesCount': 46},
            {'id': self.second.pk, 'viewsCount': 3, 'likesCount': 1},
            {'id': third.pk, 'viewsCount': 18, 'likesCount': 1}]})

    def test_a_repeated_request_counts_again(self):
        """Intended: the counters are approximate, and the server remembers no requests."""
        body = {'views': {str(self.first.pk): 5}, 'likes': [self.first.pk]}
        self.send(body)
        self.send(body)
        self.assertEqual(self.counters(self.first), (5497, 47))

    def test_a_station_named_twice_in_the_likes_is_one_like(self):
        self.send({'likes': [self.first.pk, self.first.pk, self.second.pk, self.first.pk]})
        self.assertEqual((self.counters(self.first), self.counters(self.second)), ((5487, 46), (0, 1)))

    def test_invalid_entries_do_not_block_valid_ones(self):
        first = str(self.first.pk)
        for number in (0, -1, 1.5, 5.0, True, None, '5', [5], {}, 101, 2 ** 31, 2 ** 70):
            with self.subTest(views=number):
                before = self.counters(self.second)[0]
                result = self.send({'views': {first: number, str(self.second.pk): 1}})
                self.assertEqual(result['rejected'], [{'type': 'view', 'stationId': self.first.pk, 'code': 'invalid_entry'}])
                self.assertEqual(self.counters(self.second)[0], before + 1)
        for key in ('', '0', '-1', '1.5', '01', ' 1', '٣', '1e3', 'x', str(2 ** 53), '9' * 300):
            with self.subTest(key=key):
                self.assertEqual(self.send({'views': {key: 1}})['rejected'], [{'type': 'view', 'stationId': None, 'code': 'invalid_entry'}])
        for value in (0, -1, 1.5, True, None, first, [self.first.pk], 2 ** 53):
            with self.subTest(like=value):
                self.assertEqual(self.send({'likes': [value]}),
                                 {'schema': 1, 'stations': [], 'rejected': [{'type': 'like', 'stationId': None, 'code': 'invalid_entry'}]})
        self.assertEqual(self.counters(self.first), (5487, 45))

    def test_unknown_stations_are_rejected_and_the_rest_counts(self):
        result = self.send({'views': {'999999': 5, str(2 ** 53 - 1): 1, str(self.first.pk): 2}, 'likes': [999999, self.first.pk]})
        self.assertEqual(result['stations'], [{'id': self.first.pk, 'viewsCount': 5489, 'likesCount': 46}])
        self.assertEqual([(r['type'], r['stationId'], r['code']) for r in result['rejected']], [
            ('view', 999999, 'unknown_station'), ('like', 999999, 'unknown_station'), ('view', 2 ** 53 - 1, 'unknown_station')])

    def test_increments_recorded_before_a_station_was_disabled_still_count(self):
        Radio.objects.filter(pk=self.first.pk).update(is_active=False)
        self.assertEqual(self.send({'views': {str(self.first.pk): 1}, 'likes': [self.first.pk]})['rejected'], [])
        self.assertEqual(self.counters(self.first), (5488, 46))

    def test_a_full_counter_stays_at_its_maximum(self):
        Radio.objects.filter(pk=self.first.pk).update(views_count=2 ** 31 - 3, likes_count=2 ** 31 - 1)
        self.send({'views': {str(self.first.pk): 100}, 'likes': [self.first.pk]})
        self.assertEqual(self.counters(self.first), (2 ** 31 - 1, 2 ** 31 - 1))

    def test_limits_and_malformed_requests(self):
        ids = [2 ** 53 - 1 - n for n in range(50)]
        largest = {'views': {str(n): 100 for n in ids[:25]}, 'likes': ids[25:]}
        self.assertLess(len(json.dumps(largest)), 4 * 1024)
        self.assertEqual(len(self.send(largest)['rejected']), 50)

        def refused(body, content_type='application/json'):
            response = self.client.post(EVENTS, body, content_type=content_type)
            return response.status_code, response.json()

        views = {str(self.first.pk): 1}
        for body, status, code in (
            ({'views': {str(n): 1 for n in range(1, 52)}}, 413, 'batch_too_large'),
            ({'views': {str(n): 1 for n in range(1, 27)}, 'likes': [1] * 25}, 413, 'batch_too_large'),
            ({}, 400, 'invalid_batch'), ({'views': {}, 'likes': []}, 400, 'invalid_batch'), ([views], 400, 'invalid_batch'),
            ({'views': [1]}, 400, 'invalid_batch'), ({'views': views, 'likes': {}}, 400, 'invalid_batch'),
            ({'views': views, 'likes': None}, 400, 'invalid_batch'),
            ({'views': views, 'viewsCount': 9}, 400, 'invalid_batch'),
            ({'schema': 1, 'events': []}, 400, 'invalid_batch'),
            ('{"views": {', 400, 'invalid_json'), ('{"views": NaN}', 400, 'invalid_json'),
            (json.dumps({'views': views, 'pad': 'x' * 5000}), 413, 'payload_too_large'),
        ):
            with self.subTest(code=code, body=str(body)[:60]):
                self.assertEqual(refused(body), (status, {'schema': 1, 'error': code}))
        self.assertEqual(refused('a=1', 'application/x-www-form-urlencoded')[1]['error'], 'unsupported_media_type')
        self.assertEqual(self.client.get(EVENTS).json()['error'], 'method_not_allowed')
        self.assertEqual(self.counters(self.first), (5487, 45))

    def test_a_failure_counts_nothing_at_all(self):
        count = Radio.count

        def fail_on_the_second(**kwargs):
            if kwargs['pk'] == self.second.pk:
                raise OperationalError('database is locked')
            return count(**kwargs)

        body = {'views': {str(self.first.pk): 5, str(self.second.pk): 1}}
        with mock.patch.object(Radio, 'count', side_effect=fail_on_the_second):
            response = self.client.post(EVENTS, body, content_type='application/json')
        self.assertEqual((response.status_code, response.json()['error'], response['Retry-After']),
                         (503, 'temporarily_unavailable', '2'))
        self.assertEqual(self.counters(self.first), (5487, 45))
        self.send(body)
        self.assertEqual(self.counters(self.first), (5492, 45))

    @override_settings(RADIO_API_RATES={'catalog': '2/min', 'events': '1/min'})
    def test_rate_limit_counts_nothing_and_says_when_to_retry(self):
        body = {'views': {str(self.first.pk): 1}}
        self.send(body)
        response = self.client.post(EVENTS, body, content_type='application/json', headers={'origin': APP})
        self.assertEqual((response.status_code, response.json()), (429, {'schema': 1, 'error': 'rate_limited'}))
        self.assertTrue(0 < int(response['Retry-After']) <= 60)
        # Without these, the Android app could not see the answer at all.
        self.assertEqual((response['Access-Control-Allow-Origin'], response['Access-Control-Expose-Headers']),
                         (APP, 'Retry-After'))
        self.assertEqual(self.counters(self.first)[0], 5488)
        self.assertEqual([self.client.get(CATALOG).status_code for _ in range(3)], [200, 200, 429])

    def test_the_database_does_not_grow_with_views_and_likes(self):
        def rows():
            return {model._meta.label: model.objects.count() for model in apps.get_models()}

        before = rows()
        body = {'views': {str(self.first.pk): 100, str(self.second.pk): 100}, 'likes': [self.first.pk, self.second.pk]}
        for _ in range(250):
            self.send(body)
        self.assertEqual((self.counters(self.first), self.counters(self.second)), ((30487, 295), (25000, 250)))
        self.assertEqual(rows(), before)
        self.assertEqual({m._meta.db_table for m in apps.get_app_config('radio').get_models()}, {'radio_radio'})

    def test_v1_counters_keep_working_and_share_the_totals(self):
        NavLink.objects.create(name='radios_list', display_name='Radio', destination='radio:radios_list')
        detail = reverse('radio:radio_detail', kwargs={'slug': self.first.slug})
        self.assertEqual(self.client.get(detail).status_code, 200)
        liked = self.client.post(reverse('radio:radio_like', kwargs={'slug': self.first.slug}))
        self.assertEqual(liked.json(), {'likes_count': 46})
        self.send({'views': {str(self.first.pk): 1}})
        self.assertEqual(self.counters(self.first), (5489, 46))
        Radio.objects.filter(pk=self.first.pk).update(is_active=False)
        self.assertEqual(self.client.get(detail).status_code, 404)
        self.assertEqual([r.pk for r in self.client.get('/radio/').context['radios']], [self.second.pk])
        self.assertEqual(self.counters(self.first), (5489, 46))


class EditingTests(LiveApiCase):
    """Editorial changes never write a counter, whatever was read before."""

    def test_a_stale_instance_keeps_newer_counters_and_saves_everything_else(self):
        stale = Radio.objects.get(pk=self.first.pk)
        self.send({'views': {str(self.first.pk): 7}, 'likes': [self.first.pk]})
        changed = {'name': 'جديد', 'stream_url': 'https://x.test/n', 'description': 'ن', 'image': 'radio/n.png', 'rank': 9, 'slug': 'n', 'is_active': False}
        for name, value in changed.items():
            setattr(stale, name, value)
        stale.save()
        fresh = Radio.objects.get(pk=self.first.pk)
        self.assertEqual({name: getattr(fresh, name) for name in changed}, changed)
        self.assertEqual({f.name for f in Radio._meta.concrete_fields}, {'id', *changed, *Radio.COUNTERS}, 'a new field needs a decision here')
        self.assertEqual(self.counters(self.first), (5494, 46))

    def test_creating_copying_partial_and_deferred_saves_still_work(self):
        made = Radio.objects.create(name='a', rank=5, views_count=3, likes_count=2)
        self.assertEqual(self.counters(made), (3, 2))
        copy = Radio.objects.get(pk=made.pk)
        copy.pk, copy.rank, copy.slug, copy._state.adding = None, 6, '', True
        copy.save()
        self.assertEqual((self.counters(copy), copy.slug), ((3, 2), 'a-1'))
        made.views_count = 50
        made.save(update_fields=['views_count'])  # said explicitly
        self.assertEqual(self.counters(made), (50, 2))
        partial = Radio.objects.defer('description', 'views_count').get(pk=made.pk)
        partial.name = 'b'
        with self.assertNumQueries(1):
            partial.save()
        self.assertEqual((Radio.objects.get(pk=made.pk).name, self.counters(made)), ('b', (50, 2)))

    def test_the_admin_form_saves_metadata_and_ignores_submitted_counters(self):
        self.client.force_login(get_user_model().objects.create_superuser('editor', password='x'))
        response = self.client.post(reverse('admin:radio_radio_change', args=[self.first.pk]), {
            'name': 'معدلة', 'stream_url': 'https://x.test', 'description': '', 'rank': 1, 'slug': self.first.slug, 'tags': 'a,b',
            'views_count': 1, 'likes_count': 1})  # is_active is missing: an unchecked box
        self.assertEqual(response.status_code, 302)
        fresh = Radio.objects.get(pk=self.first.pk)
        self.assertEqual((fresh.name, fresh.is_active, fresh.views_count, fresh.likes_count, fresh.tags.count()), ('معدلة', False, 5487, 45, 2))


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
        response = client.post(EVENTS, {'views': {str(self.first.pk): 1}}, content_type='application/json')
        self.assertEqual(response.status_code, 200)


class LiveMigrationTests(TransactionTestCase):
    before, after = [('radio', '0010_alter_radio_slug_unique')], [('radio', '0011_radio_is_active')]

    def migrate(self, target):
        executor = MigrationExecutor(connection)
        executor.migrate(target)
        return executor.loader.project_state(target).apps.get_model('radio', 'Radio')

    def test_existing_stations_keep_identity_and_counters_both_ways(self):
        OldRadio = self.migrate(self.before)
        self.addCleanup(self.migrate, self.after)
        OldRadio.objects.create(id=4, name='قديمة', slug='قديمة', rank=1, views_count=5487, likes_count=45,
                                stream_url='https://qurango.net/a', image='radio/a.png')
        old = OldRadio.objects.values().get()
        self.migrate(self.after)
        self.assertEqual(Radio.objects.values().get(), {**old, 'is_active': True})
        # A rolled-back release does not know the new column and must still be able to add a station.
        with connection.cursor() as cursor:
            cursor.execute("INSERT INTO radio_radio (name, stream_url, rank, likes_count, views_count, slug) "
                           "VALUES ('b', 'https://qurango.net/b', 2, 0, 0, 'b')")
        self.assertIs(Radio.objects.get(slug='b').is_active, True)
        Radio.count(pk=4, views=3)
        self.assertEqual(self.migrate(self.before).objects.values().get(pk=4), {**old, 'views_count': 5490})

    def test_the_phase_adds_one_column_and_no_table(self):
        loader = MigrationExecutor(connection).loader
        new = [name for app, name in loader.disk_migrations if app == 'radio' and name >= '0011']
        self.assertEqual(new, ['0011_radio_is_active'])
        operation, = loader.disk_migrations['radio', new[0]].operations
        self.assertEqual((type(operation).__name__, operation.model_name, operation.name), ('AddField', 'radio', 'is_active'))


@skipUnless(connection.vendor == 'postgresql', 'Parallel writers need PostgreSQL.')
@override_settings(RADIO_API_RATES=RATES)
class ConcurrentCountingTests(TransactionTestCase):
    """Real parallel requests on separate connections. Each must succeed at its first attempt."""

    def setUp(self):
        caches['radio-throttle'].clear()
        NavLink.objects.create(name='radios_list', display_name='Radio', destination='radio:radios_list')
        self.stations = [Radio.objects.create(name=f's{n}', stream_url='https://x.test', rank=n, views_count=100, likes_count=7)
                         for n in range(1, 5)]

    def together(self, *jobs):
        barrier, results, errors = threading.Barrier(len(jobs)), [None] * len(jobs), []

        def run(index, job):
            try:
                barrier.wait(10)
                results[index] = job()
            except Exception as error:
                errors.append(error)
            finally:
                connections.close_all()

        threads = [threading.Thread(target=run, args=pair) for pair in enumerate(jobs)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(60)
        self.assertEqual(errors, [])
        return results

    def post(self, body):
        return Client().post(EVENTS, body, content_type='application/json').status_code

    def totals(self):
        return list(Radio.objects.order_by('pk').values_list('views_count', 'likes_count'))

    def test_overlapping_stations_in_opposite_order_do_not_deadlock_or_lose_updates(self):
        ids = [s.pk for s in self.stations]
        bodies = [{'views': {str(pk): 10 for pk in order}, 'likes': order} for order in (ids, ids[::-1]) * 4]
        self.assertEqual(self.together(*[partial(self.post, body) for body in bodies]), [200] * 8)
        self.assertEqual(self.totals(), [(180, 15)] * 4)

    def test_v1_v2_admin_edits_and_rank_changes_at_the_same_time_lose_nothing(self):
        first, second = self.stations[:2]
        admin = get_user_model().objects.create_superuser('editor', password='x')
        v1_view, v1_like = (reverse(f'radio:{name}', kwargs={'slug': first.slug}) for name in ('radio_detail', 'radio_like'))

        def visitor():
            client = Client()
            for _ in range(10):
                assert client.get(v1_view).status_code == 200
                assert client.post(v1_like).status_code == 200
                assert self.post({'views': {str(first.pk): 3, str(second.pk): 1}, 'likes': [first.pk]}) == 200

        def editor(station):
            client = Client()
            client.force_login(admin)
            for n in range(15):
                rank = Radio.objects.get(pk=station.pk).rank
                response = client.post(reverse('admin:radio_radio_change', args=[station.pk]), {
                    'name': f'n{n}', 'stream_url': 'https://x.test', 'rank': rank, 'slug': station.slug, 'is_active': 'on'})
                assert response.status_code == 302, response.content[:500]

        def mover():
            client = Client()
            client.force_login(admin)
            for n in range(20):
                client.get(reverse(f"radio:radio_rank_{'down' if n % 2 else 'up'}", args=[self.stations[3].pk]))

        self.together(visitor, visitor, visitor, partial(editor, first), partial(editor, second), mover)
        self.assertEqual(self.totals()[:2], [(100 + 3 * 10 * 4, 7 + 3 * 10 * 2), (130, 7)])
        self.assertEqual(sorted(Radio.objects.values_list('rank', flat=True)), [1, 2, 3, 4])

    def test_an_admin_form_that_was_read_first_and_saved_last_erases_nothing(self):
        """Finding F1 of the independent audit, with its interleaving."""
        first = self.stations[0]
        model_admin = admin_site.get_model_admin(Radio)
        request = RequestFactory().post('/')
        request.user = get_user_model().objects.create_superuser('editor', password='x')
        with transaction.atomic():
            obj = model_admin.get_object(request, str(first.pk))
            self.assertEqual(self.together(lambda: self.post({'views': {str(first.pk): 1}, 'likes': [first.pk]})), [200])
            obj.name = 'edited'
            model_admin.save_model(request, obj, form=None, change=True)
        self.assertEqual((Radio.objects.get(pk=first.pk).name, self.totals()[0]), ('edited', (101, 8)))

    def test_rank_changes_wait_for_each_other_and_touch_no_counter(self):
        first, second = self.stations[:2]
        admin = get_user_model().objects.create_superuser('editor', password='x')

        def move(direction, station):
            client = Client()
            client.force_login(admin)
            client.get(reverse(f'radio:radio_rank_{direction}', args=[station.pk]))

        self.together(*[partial(move, d, s) for d, s in (('down', first), ('up', second), ('down', second), ('up', self.stations[3]))] * 2,
                      *[partial(self.post, {'views': {str(s.pk): 5 for s in self.stations}})] * 4)
        self.assertEqual(sorted(Radio.objects.values_list('rank', flat=True)), [1, 2, 3, 4])
        self.assertEqual(self.totals(), [(120, 7)] * 4)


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
