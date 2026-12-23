# Phase 6E.1 — Live radio services

**Status:** PHASE 6E.1 — OWNER ACCEPTED — CLOSED on 2026-12-23, with R1 and R2. Nothing is deployed.

The app shows its stations at once from what it already has, refreshes them in the background, and reports views and likes that survive being offline. This document is the contract. Code comments explain the details.

**The counters are approximate, cumulative engagement numbers.** They are not unique people, and delivery is not exactly-once. The owner chose this in R1 in exchange for a much smaller system. §9 compares it with the first version.

| Part | Where |
|---|---|
| API | `backend/radio/live_api.py`, `Radio.count` in `backend/radio/models.py`, migration `0011` |
| Contracts | `shared/contracts/live/*.schema.json` |
| Durable state | `frontend/src/lib/v2/radioQueue.ts` |
| Delivery and refresh | `frontend/src/lib/v2/radioSync.ts` |
| Validation and merge with the signed catalog | `frontend/src/lib/v2/radioLive.ts` |
| Tests | `backend/radio/test_live_api.py`, `frontend/tests/v2-radio-{live,sync,e2e}.mjs` |

## 1. Decisions

- **Counters live on the station.** `Radio.views_count` and `Radio.likes_count` are the only record of engagement. No table grows with views or likes.
- **The client collects, the server adds.** The app keeps one small record of pending numbers and sends increments, never totals. The database does the addition, so parallel requests cannot overwrite each other.
- **"One like per device" is a rule of the client.** The server does not know devices, and no identifier exists.
- **Two endpoints beside V1.** V1 puts its station list into the HTML page and counts on every `GET`. All V1 URLs, answers and counters keep working and add to the same totals.
- **Live data is separate from the signed library.** It is never written into a release, and it cannot change Quran content, signing policy or code. It decides which stations exist, their names, streams, artwork, tags and counts. Categories and navigation still come from the signed catalog.
- **`FATHAKER_RADIO_API` is off by default.** Such a build shows the signed catalog, records and requests nothing, and ignores live data that an earlier build stored.

## 2. API

Both endpoints are anonymous. They read and set no cookies.

### `GET /radio/api/catalog/`

Every active station. The list is complete, so a missing station was disabled or removed. It can be empty.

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

Increments: openings per station, and stations that were liked. At least one of the two fields, at most 50 entries together and 4 KiB.

```json
{"views": {"1": 5, "7": 3, "12": 8}, "likes": [1, 7]}
```

```json
{"schema": 1,
 "stations": [{"id": 1, "viewsCount": 5492, "likesCount": 46}, {"id": 7, "viewsCount": 210, "likesCount": 9}],
 "rejected": [{"type": "view", "stationId": 12, "code": "unknown_station"}]}
```

- Views are whole numbers from 1 to 100 per station and request. A station named twice in `likes` is one like.
- **A 200 answer is final.** Everything was added in one transaction, except the entries in `rejected`, which can never be counted: `unknown_station` (deleted) or `invalid_entry`. The other entries are not affected.
- **Requests are not deduplicated.** Sending an accepted request again adds its numbers again.
- A disabled station still takes increments: they were recorded while it was available.
- A counter stops at 2,147,483,647, the largest value of its column, and does not fail.

Any other answer added nothing, and has the form `{"schema": 1, "error": "<code>"}`:

| HTTP | Code | Client |
|---|---|---|
| 400, 413 | `invalid_json`, `invalid_batch`, `payload_too_large`, `batch_too_large` | Sends smaller parts until the bad entry is alone, then drops that one. |
| 429 | `rate_limited` | Keeps everything and waits for `Retry-After`. |
| 503 | `temporarily_unavailable` | The same. The transaction was rolled back. |

After an answer that does not have this form, for example from a proxy, the client keeps everything and tries again later.

## 3. What is counted

**Views.** Each time someone enters the page of an available station is one view: by link, Back or Forward, reload, or its address. Five openings are five views. Not counted: rerenders, hydration, link prefetching, browser prerendering of a page that is never shown, returning to the tab, a data refresh, a change of the anchor, playback, and the page of a disabled or unknown station.

**A visit belongs to one station.** The page decides once which station it shows, after the local catalog is loaded: the station that has this address now, otherwise the one the page was built for. Views and likes go to that ID. If a refresh gives the address to another station while the page is open, the page stays with its station. The next visit is about the new one.

**Likes.** The device keeps two lists: the current favorites, and every station that ever was one.

| Action | Favorites | Ever liked | Sent |
|---|---|---|---|
| Added for the first time | added | added | one like |
| Removed | removed | stays | nothing |
| Added again | added | stays | nothing |

**Existing favorites are not reported.** All favorites that exist at the update, and all stations in the V1 list `fathaker_liked_radios` on the same origin, count as liked already. V1 sent its likes at once. For earlier V2 favorites nothing was ever sent, and we do not invent that history. A like for any other station is counted normally.

**A V1 favorite whose station is unknown**, for example disabled, waits and returns with its station. Removing it afterwards is final.

**Displayed count** = last count from the server + own pending numbers. Confirmed numbers leave the pending record in the transaction that stores the counters including them, so they are never shown twice.

**Disabled stations** (`Radio.is_active`) leave the catalog and the V1 pages. Favorites stay stored and reappear with the station.

### Accepted inaccuracies

- **A lost answer counts twice.** If the server added a request but its answer never arrives, the client sends the numbers again. This affects at most what one request holds, for each lost answer.
- Clearing storage, reinstalling, another browser or another device can like again.
- Without Web Locks, a tab that was frozen for more than 45 seconds in the middle of a delivery can cause a repetition.
- Views are lost if the browser refuses or deletes its storage, or if the page closes before the number is stored.

## 4. Local data

Everything is in the existing IndexedDB database `fathaker-v2…`. Its version is unchanged.

| Store, key | Content |
|---|---|
| `personal` `radioPending` | `{"views": {"<station>": n}, "likes": [station]}`: one record, whatever the number of openings |
| `personal` `favoriteStations`, `radioLikedStations` | Current favorites, ever liked |
| `personal` `radioV1Favorites` | V1 addresses that wait for their station. Deleted when empty. |
| `meta` `radioLiveCatalog`, `radioCounters` | Last valid catalog and counters |
| `meta` `radioRetry:<lane>`, `radioLastSent`, `radioSyncLease` | Retry times, whose turn it is, and the lease for browsers without Web Locks |

1. An opening adds 1 to the pending number. A first favorite writes both lists and the pending like in one transaction. The page waits for neither.
2. About three seconds later, or at the next start, reconnection, return to the tab or timer, one tab sends up to 50 entries. Tabs take turns under a Web Lock, or an IndexedDB lease of 45 seconds without Web Locks.
3. After a confirmed answer the client subtracts exactly what it sent. Five sent and two added meanwhile leaves two.
4. After any other answer the numbers stay. The pause grows from 1–2 seconds to at most 7.5–15 minutes, with random variation. A pause caused by the network ends when the browser reports a connection, the app starts or the tab is shown again. A pause requested by the server does not, and it survives a restart. It is limited to one hour.

Pending numbers do not expire. A damaged entry is ignored, and the valid ones are sent. There is no limit on waiting openings below JavaScript's largest exact integer, 9,007,199,254,740,991 per station. An opening beyond it is refused with an error, and the stored number stays.

**Large numbers take several requests.** One request holds at most 100 views of a station, and each confirmed part is subtracted before the next is sent. With more than 50 stations waiting, they take turns: a request continues after the station that was sent last, also after a restart. Likes go first. At 60 requests per minute, 10,000 waiting views of one station take a little over a minute.

**Migration of earlier builds.** Development builds of Phase 6E.1 stored one record per event (`radioEvent:*`) and a random `radioInstallationId`. The first delivery turns valid events into pending numbers and deletes the records and the ID, in one transaction. Events that such a build had sent without an answer may be counted again. This has no effect on public users, since no such build was published. A build with live radio off leaves all of this untouched.

## 5. Database

Migration `0011_radio_is_active` adds one column, `Radio.is_active`, default true, also in the database. A release from before the migration can still insert stations. It adds no table.

It replaces `0011_live_radio_services`, which was never pushed. **A development database that applied the old one** must be recreated, or first migrated back with the old code: `migrate radio 0010`.

IDs, slugs, counters and all other columns stay as they are. On a copy of the real database the totals were unchanged in both directions: 163 stations, 5,487 views, 45 likes.

**Deployment order:** migrate, then start the new code. Rolling back the code needs no database change. Undoing the migration removes only the column, so disabled stations would be visible again.

**Who may write the counters.** Only `Radio.count`, with one `UPDATE … SET views_count = views_count + n`. V1 pages, the V1 like and the new API all use it, in ascending station order. Saving a station, in the Admin or in code, leaves both counters out, so a form that was opened earlier cannot undo views. To set a counter on purpose, use a queryset `update()` or `save(update_fields=[…])`. Changing the rank writes only the rank.

## 6. Privacy and abuse

- Nothing identifies a person, device or installation, in the client or on the server. There is no viewing history on the server.
- Client addresses are kept hashed, in the memory of the server process, for the rate limits. The hosting platform's own request logs are outside this code.
- Limits per address: 60 deliveries and 120 catalog reads per minute (`RADIO_EVENTS_RATE`, `RADIO_CATALOG_RATE`).
- **Anyone can write a program that raises these counters.** One request can add 100 views to each of 50 stations. The rate limits slow that down and nothing more:
  - They count per process. Several Cloud Run instances multiply them.
  - Until `TRUSTED_PROXY_COUNT` is set, a client can avoid them by sending its own `X-Forwarded-For`. The right number depends on Firebase Hosting and Cloud Run and has to be measured in staging (6E.3). A wrong number would make many visitors share one limit.

## 7. Environments

| | Build | Server |
|---|---|---|
| Development | `FATHAKER_RADIO_API=same-origin`, then `serve-v2-product.mjs <site> <content> 4200 http://127.0.0.1:8000` | Django on a disposable database |
| Website | `same-origin` if Hosting forwards the API to Django (see below), else `https://<api host>` | With another host: add the website to `RADIO_API_ALLOWED_ORIGINS` |
| Android | `https://<api host>`. `same-origin` has no server there and turns live radio off. | `https://localhost`, the app's origin, is allowed by default |
| Staging (6E.3) | its own `https://` host | its own database and list of origins |

- The build accepts `off`, `same-origin` or one exact `https` origin. Plain `http` works for loopback in private development only. The page's CSP gets that one origin added to `connect-src`.
- `RADIO_API_ALLOWED_ORIGINS` takes exact `https` origins and refuses wildcards. No answer allows credentials, and no other endpoint got CORS.
- The service worker does not touch anything below `/radio/api/`. The client requests it with `no-store`.
- **Forward only `/radio/api/catalog/` and `/radio/api/events/`**, and V1's `/radio/api/<slug>/like/` where V1 is served. `/radio/api/` itself is the page of a station whose address is `api`.
- `media-src` and `img-src` already allowed any `https` host, which stations from new providers need. Neither was widened.

**Stations added after a build** have no generated page. The build now has a `station-shell.html` that finds the station in the live catalog. The service worker uses it for unknown `/radio/<slug>/` addresses, also offline. **The web host needs the same rule for a first visit**: rewrite `/radio/*/` without a file to `/station-shell.html`. `deployment/firebase/firebase.json` still serves V1 and was not changed.

## 8. Limits and open points

- The Android app was not built or run in this phase. Its case, an API on another origin with CORS and CSP, was tested in desktop Chromium. A device test needs an `https` API host, because the app refuses plain `http`.
- On Android, reloading the page of a station that is newer than the app opens the bundled start page, because the packaged web server has no such rule. The app itself never reloads. Normal navigation to such a station uses the same code as the web.
- The lock screen shows the app's own artwork for stations added after the build, since the native player loads bundled images only.
- A disabled station is still in the signed catalog of the next release (`publisher.py` was not changed). An app that never reached the API shows it until its first refresh.
- A V2 development profile that had already lost a hidden V1 favorite cannot get it back: it looks the same as one the user removed.
- Station IDs above 4,294,967,294 can wait longer for their turn, because JavaScript lists such object keys in the order of insertion. All views still arrive. Sorting the IDs as numbers would remove this. Likes always go before views.
- Safari and Firefox were not tested.

## 9. What R1 changed

The first version counted exactly once: every event had a UUID, every device an ID, and the server kept a receipt for each. An independent audit of `5fd25c6` found nine material problems. The owner then chose approximate counters.

| | First version (`5fd25c6`) | R1 |
|---|---|---|
| Tables for engagement | 2: a receipt per view, a row per device and like | none |
| Database growth | about 92 bytes per view | none |
| Migration `0011` | 1 column, 2 tables | 1 column |
| Identifiers | UUID per event, UUID per installation | none |
| Maintenance | command to prune receipts | none |
| Request | up to 50 events in 16 KiB | up to 5,000 views in 4 KiB |
| Client queue | one record per event, 150-day limit for unconfirmed views | one record of numbers, no limit |
| A repeated request | counted once | counted again |

| Audit finding | Status |
|---|---|
| F1 Saving a station from an old Admin form, or changing its rank, erased views and likes | **Corrected.** Saving leaves the counters out; the rank is written alone. |
| F2 A later refusal hid that an event may have been counted, so it could count twice after pruning | **Superseded.** Receipts, pruning and expiry are gone. A repetition after a lost answer is accepted. Its effect on the displayed count is corrected: pending numbers are always shown once. |
| F3 One damaged event blocked all later ones | **Corrected.** Damaged entries are left out, here and in the migration. |
| F4 Opening an address directly could credit the wrong or a disabled station | **Corrected.** A visit is bound to one station, after the catalog is known. |
| F5 Disabling every station left the old ones visible | **Corrected.** An empty catalog is valid. |
| F6 A V1 favorite of a disabled station was lost at the first import | **Corrected.** It waits for its station. |
| F7 A build with live radio off still showed stored live stations | **Corrected.** Such a build reads none of it. |
| F8 The page of a station named `api` was taken for the API | **Corrected** in the service worker and the preview server. Hosting must follow the rule in §7. |
| F9 The PostgreSQL browser test checked its database in one process and connected from others | **Corrected.** Every process checks and pins its own target before it connects. |
| R1-01 (found in R1) Views above 10,000 waiting ones of a station were lost without an error | **Corrected in R2.** What may wait is no longer limited by what one request holds. |
