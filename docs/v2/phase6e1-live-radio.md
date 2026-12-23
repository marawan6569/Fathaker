# Phase 6E.1 — Live radio services

**Status:** IMPLEMENTED — PENDING INDEPENDENT REVIEW. Local commits on `v2`. Nothing is deployed.

The app shows its stations at once from what it already has, refreshes them in the background, and reports views and likes that survive being offline. This document is the contract. Code comments explain the details.

| Part | Where |
|---|---|
| API | `backend/radio/live_api.py`, models in `backend/radio/models.py`, migration `0011` |
| Contracts | `shared/contracts/live/*.schema.json` |
| Durable state and queue | `frontend/src/lib/v2/radioQueue.ts` |
| Delivery and refresh | `frontend/src/lib/v2/radioSync.ts` |
| Validation and merge with the signed catalog | `frontend/src/lib/v2/radioLive.ts` |
| Tests | `backend/radio/test_live_api.py`, `frontend/tests/v2-radio-{live,sync,e2e}.mjs` |

## 1. Decisions

- **Two new endpoints.** No existing endpoint could be reused. V1 puts its station list into the HTML page, its detail page counts a view on every `GET`, and its like endpoint adds one on every call, so a retry would count twice. All V1 URLs, answers and counters keep working and add to the same totals.
- **One endpoint for metadata and counters.** The planned `/radio/api/stats/` is not built, because the catalog carries the counters.
- **Live data is separate from the signed library.** It is never written into a release, and it cannot change Quran content, signing policy or code. It decides which stations exist, their names, streams, artwork, tags and counts. Categories and navigation still come from the signed catalog.
- **The queue uses the existing database.** Events live in the `personal` store beside the favorites, so a favorite and its like are saved in one transaction. The database version is unchanged.
- **`FATHAKER_RADIO_API` is off by default.** Such a build shows the signed catalog, and records and requests nothing.

## 2. API

Both endpoints are anonymous. They read and set no cookies.

### `GET /radio/api/catalog/`

Every active station. The list is complete, so a missing station was disabled or removed.

```json
{
  "schema": 1,
  "revision": "0f3c…32 hex characters",
  "stations": [{
    "id": 4, "name": "إذاعة …", "slug": "إذاعة-…", "description": "…",
    "streamUrl": "https://qurango.net/radio/sahabah",
    "image": "radio/radio-004.png", "thumbUrl": "https://…-thumb.webp", "artworkUrl": "https://…-artwork.webp",
    "rank": 1, "viewsCount": 78, "likesCount": 4, "tagIds": [21]
  }],
  "tags": [{"id": 21, "name": "…", "slug": "…"}]
}
```

- `If-None-Match: W/"<revision>"` gives `304` when nothing changed, counters included.
- A stream or artwork address is an `https` URL without credentials, or `null`. A station with an unusable address stays listed and cannot be played.
- The 163 real stations take 108 kB, or 23 kB compressed.

### `POST /radio/api/events/`

At most 50 events and 16 KiB.

```json
{"schema": 1, "events": [
  {"eventId": "5f0c1d5e-8a53-4c1b-9a53-0d6f7f1f2a01", "type": "view", "stationId": 4},
  {"eventId": "0b8d3c52-3f0e-4c55-8a39-6e1f6f6c7b02", "type": "like", "stationId": 4,
   "installationId": "9d2f7a10-5b7e-4b7c-8f44-2f1f0a3c9e03"}
]}
```

```json
{"schema": 1,
 "results": [
   {"eventId": "5f0c…", "status": "accepted"},
   {"eventId": "0b8d…", "status": "duplicate"}],
 "stations": [{"id": 4, "viewsCount": 79, "likesCount": 4}]}
```

There is one result per event, in the order sent. All three are final, and the client forgets the event:

| Status | Meaning |
|---|---|
| `accepted` | Counted now. |
| `duplicate` | This event was counted before, or this installation already liked this station. |
| `rejected` | Can never be counted. `code` is `invalid_event`, `unsupported_type` or `unknown_station`. The other events of the batch are not affected. |

Any other answer counted nothing, and has the form `{"schema": 1, "error": "<code>"}`:

| HTTP | Code | Client |
|---|---|---|
| 400, 413 | `invalid_json`, `invalid_batch`, `payload_too_large`, `batch_too_large` | Splits the batch until the bad event is alone, then drops that one. |
| 400 | `unsupported_schema` | Keeps the events and retries later. |
| 429 | `rate_limited` | Waits for `Retry-After`. |
| 503 | `temporarily_unavailable` | Waits for `Retry-After`. The transaction was rolled back. |

An error that does not have this form, for example from a proxy, never costs an event.

## 3. What is counted

**Views.** Each time someone enters a station page is one view: by link, Back or Forward, reload, or its address. Five openings are five views, also of the same station within a minute. Not counted: rerenders, hydration, link prefetching, browser prerendering of a page that is never shown, returning to the tab, a data refresh, a change of the anchor, and playback.

**Likes.** The first time an installation adds a station to its favorites is one like. Removing the favorite changes only the device. Adding it again sends nothing. The server enforces this with a unique constraint on installation and station.

**Existing favorites are not reported.** All favorites that exist when the app is updated, and all stations in the V1 list `fathaker_liked_radios` on the same origin, count as liked already. V1 sent its likes at once. For V2 favorites made before this phase nothing was ever sent, and we do not invent that history. So a station that was a V2 favorite before the update never adds a like, even if it is removed and added again.

**Displayed count** = last count from the server + own events not yet confirmed. An event leaves the queue in the same transaction that stores the counters including it. While the result of a delivery is unknown, the station keeps its previous server count, because the new one may already include the events.

**Disabled stations** (`Radio.is_active`) leave the catalog and the V1 pages. Events recorded before still count. Favorites stay stored and reappear with the station.

## 4. Life of an event

1. It is written to IndexedDB with a random ID. The page does not wait for this.
2. About a second later, or at the next start, reconnection, return to the tab or timer, one tab takes the oldest 50 events, marks them as tried and sends them. Tabs take turns under a Web Lock, or an IndexedDB lease of 45 seconds without Web Locks.
3. With a final result it is removed. Otherwise it stays, with the same ID.
4. After a failure the pause grows from 1–2 seconds to at most 7.5–15 minutes, with random variation. A pause caused by the network ends when the browser reports a connection, the app starts or the tab is shown again. A pause requested by the server does not, and it survives a restart. It is limited to one hour.

There is no limit on the number or age of waiting events, except one: a **view** that was sent, never confirmed and is older than **150 days** is dropped, because the server may have forgotten its receipt and could count it twice. Attempts made while the browser reports being offline do not start this clock. Likes are never dropped.

Views are lost only if the browser refuses or deletes its storage, or if the page closes before the write in step 1 ends.

## 5. Database

Migration `0011_live_radio_services` only adds:

| Change | Purpose |
|---|---|
| `Radio.is_active`, default true, also in the database | Disable a station without deleting its history. A release from before the migration can still insert stations. |
| `RadioInstallationLike(installation_id, radio, created_at)`, unique together | One like per installation and station. Kept permanently. |
| `RadioViewReceipt(event_id, received_at)` | Makes a repeated view harmless. |

IDs, slugs, counters and all other columns stay as they are. On a migrated copy of the real database the totals were unchanged: 163 stations, 5,487 views, 45 likes.

**Deployment order:** migrate, then start the new code. Rolling back the code needs no database change. Undoing the migration deletes likes and receipts but no counter. After that, repeated deliveries could count again. The runtime role needs the usual rights on the two new tables; the default privileges in `deployment/MIGRATION.md` cover them if the migration owner runs the migration.

**Receipts** take roughly 100 bytes each with their index, so a million views are about 100 MB. Pruning is optional:

```
python manage.py prune_radio_receipts --dry-run      # older than 180 days; less is refused
```

It changes no counter. The 180 days must stay longer than the client's 150.

**Concurrency.** The station rows of a batch are locked in ID order. Two deliveries of one event name the same station, so the second waits and then sees the first. SQLite has no row locks; there a lost race gets 503 and is retried.

## 6. Privacy and abuse

- An installation is a random UUID, made when the first like is recorded. It is sent only with likes. It uses no hardware or advertising identifier.
- Views carry no identity. A receipt stores neither station nor installation, so there is no viewing history to read. A batch can hold likes and views together; the application does not store that they arrived together. The hosting platform's own request logs are outside this code.
- Client addresses are kept hashed, in the memory of the server process, for the rate limits.
- Limits per address: 60 deliveries and 120 catalog reads per minute (`RADIO_EVENTS_RATE`, `RADIO_CATALOG_RATE`).
- **These counters are not proof of people.** Clearing storage, reinstalling, another browser or another device makes a new identity, which can like again. Anyone can write a program that sends new IDs. The rate limits slow that down and nothing more:
  - They count per process. Several Cloud Run instances multiply them.
  - Until `TRUSTED_PROXY_COUNT` is set, a client can avoid them by sending its own `X-Forwarded-For`. The right number depends on Firebase Hosting and Cloud Run and has to be measured in staging (6E.3). A wrong number would make many visitors share one limit.

## 7. Environments

| | Build | Server |
|---|---|---|
| Development | `FATHAKER_RADIO_API=same-origin`, then `serve-v2-product.mjs <site> <content> 4200 http://127.0.0.1:8000` | Django on a disposable database |
| Website | `same-origin` if Hosting forwards `/radio/api/**` to Django, else `https://<api host>` | With another host: add the website to `RADIO_API_ALLOWED_ORIGINS` |
| Android | `https://<api host>`. `same-origin` has no server there and turns live radio off. | `https://localhost`, the app's origin, is allowed by default |
| Staging (6E.3) | its own `https://` host | its own database and list of origins |

- The build accepts `off`, `same-origin` or one exact `https` origin. Plain `http` works for loopback in private development only. The page's CSP gets that one origin added to `connect-src`.
- `RADIO_API_ALLOWED_ORIGINS` takes exact `https` origins and refuses wildcards. No answer allows credentials, and no other endpoint got CORS.
- The service worker does not touch `/radio/api/`. The client requests it with `no-store`.
- `media-src` and `img-src` already allowed any `https` host, which stations from new providers need. Neither was widened.

**Stations added after a build** have no generated page. The build now has a `station-shell.html` that finds the station in the live catalog. The service worker uses it for unknown `/radio/<slug>/` addresses, also offline. **The web host needs the same rule for a first visit**: rewrite `/radio/*/` without a file to `/station-shell.html`. `deployment/firebase/firebase.json` still serves V1 and was not changed.

## 8. Limits and open points

- The Android app was not built or run in this phase. Its case, an API on another origin with CORS and CSP, was tested in desktop Chromium. A device test needs an `https` API host, because the app refuses plain `http`.
- On Android, reloading the page of a station that is newer than the app opens the bundled start page, because the packaged web server has no such rule. The app itself never reloads. Normal navigation to such a station uses the same code as the web.
- The lock screen shows the app's own artwork for stations added after the build, since the native player loads bundled images only.
- A disabled station is still in the signed catalog of the next release (`publisher.py` was not changed). An app that never reached the API shows it until its first refresh.
- Safari and Firefox were not tested.
