"""Live radio catalog and anonymous counter increments for the Fathaker V2 clients.

Contracts: `shared/contracts/live/`. Semantics: `docs/v2/phase6e1-live-radio.md`.
The V1 pages and `RadioLike` keep their own behaviour and add to the same counters.
"""
import hashlib
import json
import re
from urllib.parse import urlsplit

from django.conf import settings
from django.core.cache import caches
from django.db import OperationalError, transaction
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
from .models import Radio

SCHEMA = 1
MAX_ENTRIES = 50
MAX_VIEWS = 100  # of one station in one request; a client with more sends several
MAX_BODY_BYTES = 4 * 1024
BUSY_RETRY_SECONDS = 2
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
        if isinstance(exc, OperationalError):
            # Locked, deadlocked or unreachable. Nothing was counted, so the client can try again.
            return Response({'schema': SCHEMA, 'error': 'temporarily_unavailable'}, status=503,
                            headers={'Retry-After': str(BUSY_RETRY_SECONDS)})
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


def station_id(value):
    """The number if it can be a station ID, otherwise None. Larger ones are not exact in JavaScript."""
    return value if type(value) is int and 0 < value < 2 ** 53 else None


@transaction.atomic
def add_deltas(views, likes):
    """Add the increments to the stations. Returns (current counters, entries that can never be counted).

    Every addition happens inside the database, so parallel requests, V1 included, cannot overwrite each
    other. Stations are updated in one order, so requests that name the same ones cannot deadlock.
    """
    deltas, rejected = {}, []

    def reject(kind, station, code):
        rejected.append({'type': kind, 'stationId': station, 'code': code})

    for key, number in views.items():
        station = station_id(int(key)) if key.isascii() and key.isdigit() and key[0] != '0' else None
        if station is None or type(number) is not int or not 0 < number <= MAX_VIEWS:
            reject('view', station, 'invalid_entry')
        else:
            deltas.setdefault(station, {})['views'] = number
    for value in likes:
        station = station_id(value)
        if station is None:
            reject('like', None, 'invalid_entry')
        else:
            deltas.setdefault(station, {})['likes'] = 1  # naming it twice is still one like

    for station, delta in sorted(deltas.items()):
        if not Radio.count(pk=station, **delta):
            for name in delta:
                reject(name.removesuffix('s'), station, 'unknown_station')
    counters = Radio.objects.filter(pk__in=deltas).order_by('pk').values_list('pk', 'views_count', 'likes_count')
    return [{'id': pk, 'viewsCount': v, 'likesCount': n} for pk, v, n in counters], rejected


class RadioEvents(RadioApiView):
    throttle_scope = 'events'
    cors_methods = 'POST'

    @extend_schema(
        summary='Add radio views and likes',
        description=(
            f'Increments for the cumulative counters: views per station (1 to {MAX_VIEWS}), and stations that were '
            f'liked. At most {MAX_ENTRIES} entries and {MAX_BODY_BYTES // 1024} KiB. A 200 answer is final for the '
            'whole request: everything was counted except the entries in `rejected`, which never can be. Any other '
            'answer from this API counted nothing. **Requests are not deduplicated: sending an accepted request '
            'again adds its increments again.**'
        ),
        request=OpenApiTypes.OBJECT,
        responses={200: OpenApiTypes.OBJECT},
        examples=[OpenApiExample('Increments', request_only=True, value={'views': {'1': 5, '7': 3, '12': 8}, 'likes': [1, 7]})],
    )
    def post(self, request):
        try:
            length = int(request.META.get('CONTENT_LENGTH') or 0)
        except ValueError:
            length = 0
        if length > MAX_BODY_BYTES:
            raise BatchError('payload_too_large', 413)
        data = request.data
        if not isinstance(data, dict) or not data.keys() <= {'views', 'likes'}:
            raise BatchError('invalid_batch', 400)
        views, likes = data.get('views', {}), data.get('likes', [])
        if not isinstance(views, dict) or not isinstance(likes, list) or not (views or likes):
            raise BatchError('invalid_batch', 400)
        if len(views) + len(likes) > MAX_ENTRIES:
            raise BatchError('batch_too_large', 413)
        stations, rejected = add_deltas(views, likes)
        return Response({'schema': SCHEMA, 'stations': stations, 'rejected': rejected})
