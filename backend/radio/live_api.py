"""Live radio catalog and anonymous counter events for the Fathaker V2 clients.

Contracts: `shared/contracts/live/`. Semantics: `docs/v2/phase6e1-live-radio.md`.
The V1 pages and `RadioLike` keep their own behaviour and add to the same counters.
"""
from collections import Counter
import hashlib
import json
import re
import uuid
from urllib.parse import urlsplit

from django.conf import settings
from django.core.cache import caches
from django.db import DatabaseError, IntegrityError, OperationalError, transaction
from django.db.models import F
from django.http import HttpResponse
from django.utils.cache import patch_vary_headers
from django.utils.http import parse_etags
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import OpenApiExample, extend_schema
from rest_framework import exceptions
from rest_framework.parsers import JSONParser
from rest_framework.permissions import AllowAny
from rest_framework.renderers import JSONRenderer
from rest_framework.response import Response
from rest_framework.throttling import SimpleRateThrottle
from rest_framework.views import APIView

from .images import image_url
from .models import Radio, RadioInstallationLike, RadioViewReceipt

SCHEMA = 1
MAX_EVENTS = 50
MAX_BODY_BYTES = 16 * 1024
BUSY_RETRY_SECONDS = 2
UUID4 = re.compile(r'[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}')
ERROR_CODES = {400: 'invalid_json', 405: 'method_not_allowed', 406: 'not_acceptable',
               415: 'unsupported_media_type', 429: 'rate_limited'}


class BatchError(exceptions.APIException):
    """The whole request was refused and nothing in it was counted."""

    def __init__(self, code, status_code):
        self.status_code = status_code
        super().__init__(code, code)


class RadioApiThrottle(SimpleRateThrottle):
    cache = caches['radio-throttle']

    def __init__(self):
        pass  # the scope, and so the rate, belongs to the view

    def allow_request(self, request, view):
        self.scope = view.throttle_scope
        self.rate = settings.RADIO_API_RATES[self.scope]
        self.num_requests, self.duration = self.parse_rate(self.rate)
        return super().allow_request(request, view)

    def get_cache_key(self, request, view):
        ident = hashlib.sha256(self.get_ident(request).encode()).hexdigest()
        return self.cache_format % {'scope': self.scope, 'ident': ident}


class RadioApiView(APIView):
    """Anonymous JSON endpoint: no session, no cookies, exact cross-origin allowlist."""
    authentication_classes = []
    permission_classes = [AllowAny]
    parser_classes = [JSONParser]
    renderer_classes = [JSONRenderer]
    throttle_classes = [RadioApiThrottle]
    cors_methods = ''

    def dispatch(self, request, *args, **kwargs):
        preflight = request.method == 'OPTIONS'
        response = HttpResponse(status=204) if preflight else super().dispatch(request, *args, **kwargs)
        patch_vary_headers(response, ('Origin',))
        if request.headers.get('Origin') in settings.RADIO_API_ALLOWED_ORIGINS:
            response['Access-Control-Allow-Origin'] = request.headers['Origin']
            response['Access-Control-Expose-Headers'] = 'Retry-After'
            if preflight:
                response['Access-Control-Allow-Methods'] = self.cors_methods
                response['Access-Control-Allow-Headers'] = 'Content-Type, If-None-Match'
                response['Access-Control-Max-Age'] = '86400'
        response.setdefault('Cache-Control', 'no-store')
        return response

    def handle_exception(self, exc):
        if isinstance(exc, (OperationalError, IntegrityError)):
            # Locked, deadlocked, unreachable, or a lost race. The transaction was rolled back, so the
            # client can send exactly the same batch again.
            return Response({'schema': SCHEMA, 'error': 'temporarily_unavailable'}, status=503,
                            headers={'Retry-After': str(BUSY_RETRY_SECONDS)})
        if isinstance(exc, DatabaseError):
            raise exc
        response = super().handle_exception(exc)
        code = str(exc.detail) if isinstance(exc, BatchError) else ERROR_CODES.get(response.status_code, 'request_refused')
        response.data = {'schema': SCHEMA, 'error': code}
        return response


def public_https_url(url):
    """The URL if a browser on an https page may load it, otherwise None."""
    try:
        parts = urlsplit(url or '')
        usable = parts.scheme == 'https' and parts.hostname and parts.username is None and parts.password is None
        parts.port  # raises for an invalid port
    except ValueError:
        return None
    return url if usable and not re.search(r'[\s"\'<>\\@]', url) else None


def catalog_payload(request):
    stations, tags = [], {}
    for radio in Radio.objects.filter(is_active=True).order_by('rank').prefetch_related('tags'):
        station_tags = sorted(radio.tags.all(), key=lambda tag: tag.pk)
        tags.update((tag.pk, tag) for tag in station_tags)

        def artwork(variant):
            return public_https_url(request.build_absolute_uri(image_url(radio.image, variant))) if radio.image else None

        stations.append({
            'id': radio.pk, 'name': radio.name, 'slug': radio.slug, 'description': (radio.description or '')[:10000],
            'streamUrl': public_https_url(radio.stream_url),
            'image': radio.image.name if radio.image else None,
            'thumbUrl': artwork('thumb'), 'artworkUrl': artwork('artwork'),
            'rank': radio.rank, 'viewsCount': radio.views_count, 'likesCount': radio.likes_count,
            'tagIds': [tag.pk for tag in station_tags],
        })
    body = {
        'schema': SCHEMA,
        'stations': stations,
        'tags': [{'id': tag.pk, 'name': tag.name, 'slug': tag.slug} for _, tag in sorted(tags.items())],
    }
    canonical = json.dumps(body, ensure_ascii=False, separators=(',', ':'), sort_keys=True).encode()
    return {**body, 'revision': hashlib.sha256(canonical).hexdigest()[:32]}


class RadioLiveCatalog(RadioApiView):
    throttle_scope = 'catalog'
    cors_methods = 'GET'

    @extend_schema(
        summary='Live radio catalog',
        description=(
            'Every active station with its stream, artwork, tags and cumulative counters. The list is complete: '
            'a station that is missing was disabled or removed. Send `If-None-Match: W/"<revision>"` to get 304 '
            'when nothing changed, counters included.'
        ),
        responses={200: OpenApiTypes.OBJECT, 304: None},
    )
    def get(self, request):
        payload = catalog_payload(request)
        etag = f'W/"{payload["revision"]}"'
        if etag in parse_etags(request.headers.get('If-None-Match', '')):
            return Response(status=304, headers={'ETag': etag})
        return Response(payload, headers={'ETag': etag})


def parse_event(item):
    """(event, None) or (None, rejection code). The codes are permanent: a retry cannot succeed."""
    if not isinstance(item, dict) or not is_uuid4(item.get('eventId')):
        return None, 'invalid_event'
    kind, station = item.get('type'), item.get('stationId')
    if kind not in ('view', 'like'):
        return None, 'unsupported_type'
    if type(station) is not int or not 0 < station < 2 ** 63:
        return None, 'invalid_event'
    if kind == 'like' and not is_uuid4(item.get('installationId')):
        return None, 'invalid_event'
    return {'id': uuid.UUID(item['eventId']), 'kind': kind, 'station': station,
            'installation': uuid.UUID(item['installationId']) if kind == 'like' else None}, None


def is_uuid4(value):
    return isinstance(value, str) and UUID4.fullmatch(value) is not None


@transaction.atomic
def ingest(items):
    """Count each new view and each first like once. Returns (one result per item, current counters).

    The station rows are locked first, in one order. Deliveries of the same event name the same
    station, so the second one waits here and then sees the committed receipt or like of the first.
    SQLite has no row locks. There, the loser of a race fails as busy and is told to retry.
    """
    parsed = [parse_event(item) for item in items]
    wanted = {event['station'] for event, _ in parsed if event}
    known = set(Radio.objects.select_for_update(no_key=True).filter(pk__in=wanted)
                .order_by('pk').values_list('pk', flat=True))
    events = [event for event, _ in parsed if event and event['station'] in known]
    seen = set(RadioViewReceipt.objects.filter(pk__in=[e['id'] for e in events if e['kind'] == 'view'])
               .values_list('pk', flat=True))
    liked = set(RadioInstallationLike.objects.filter(
        installation_id__in={e['installation'] for e in events if e['kind'] == 'like'}, radio_id__in=known,
    ).values_list('installation_id', 'radio_id'))

    views, likes, receipts, new_likes, results = Counter(), Counter(), [], [], []
    for item, (event, code) in zip(items, parsed):
        event_id = item.get('eventId') if isinstance(item, dict) and is_uuid4(item.get('eventId')) else None
        if event and event['station'] not in known:
            code = 'unknown_station'
        if code:
            results.append({'eventId': event_id, 'status': 'rejected', 'code': code})
            continue
        if event['kind'] == 'view':
            fresh = event['id'] not in seen
            if fresh:
                seen.add(event['id'])
                receipts.append(RadioViewReceipt(event_id=event['id']))
                views[event['station']] += 1
        else:
            like = (event['installation'], event['station'])
            fresh = like not in liked
            if fresh:
                liked.add(like)
                new_likes.append(RadioInstallationLike(installation_id=like[0], radio_id=like[1]))
                likes[event['station']] += 1
        results.append({'eventId': event_id, 'status': 'accepted' if fresh else 'duplicate'})

    RadioViewReceipt.objects.bulk_create(receipts)
    RadioInstallationLike.objects.bulk_create(new_likes)
    for station in sorted(views.keys() | likes.keys()):
        Radio.objects.filter(pk=station).update(
            views_count=F('views_count') + views[station], likes_count=F('likes_count') + likes[station])
    counters = Radio.objects.filter(pk__in=known).order_by('pk').values_list('pk', 'views_count', 'likes_count')
    return results, [{'id': pk, 'viewsCount': v, 'likesCount': n} for pk, v, n in counters]


class RadioEvents(RadioApiView):
    throttle_scope = 'events'
    cors_methods = 'POST'

    @extend_schema(
        summary='Deliver radio view and like events',
        description=(
            f'At most {MAX_EVENTS} events and {MAX_BODY_BYTES // 1024} KiB. One result per event, in the same order. '
            '`accepted`: counted now. `duplicate`: counted before, or this installation already liked the station. '
            '`rejected`: can never be counted. All three are final, so the client can forget the event. Any other '
            'answer counted nothing: send the same events again, with the same IDs.'
        ),
        request=OpenApiTypes.OBJECT,
        responses={200: OpenApiTypes.OBJECT},
        examples=[OpenApiExample('Batch', request_only=True, value={'schema': 1, 'events': [
            {'eventId': '5f0c1d5e-8a53-4c1b-9a53-0d6f7f1f2a01', 'type': 'view', 'stationId': 4},
            {'eventId': '0b8d3c52-3f0e-4c55-8a39-6e1f6f6c7b02', 'type': 'like', 'stationId': 4,
             'installationId': '9d2f7a10-5b7e-4b7c-8f44-2f1f0a3c9e03'},
        ]})],
    )
    def post(self, request):
        try:
            length = int(request.META.get('CONTENT_LENGTH') or 0)
        except ValueError:
            length = 0
        if length > MAX_BODY_BYTES:
            raise BatchError('payload_too_large', 413)
        data = request.data
        if not isinstance(data, dict) or not isinstance(data.get('events'), list) or not data['events']:
            raise BatchError('invalid_batch', 400)
        if type(data.get('schema')) is not int or data['schema'] != SCHEMA:
            raise BatchError('unsupported_schema', 400)
        if len(data['events']) > MAX_EVENTS:
            raise BatchError('batch_too_large', 413)
        results, stations = ingest(data['events'])
        return Response({'schema': SCHEMA, 'results': results, 'stations': stations})
