# Fathaker V2 Antigravity handoff

Start in this repository on `v2`. Prior consolidation baseline was `965630a1e8fadf5c3df959479d1b23a1d2ee7a48` (implementation base `3a0f8ab6993419c9fc0d6156ee8943dc630bab8c`). Run `git rev-parse HEAD` for the current tip. Planning, foundation, UI migration, parity, readiness and Android polish are all ancestors. Their branches remain recovery references.

## Priority 28 · V2 archived as an engineering reference (OWNER DECISION, 2026-12-25)

- **PHASE 6E.1 — OWNER ACCEPTED — CLOSED**
- **PHASE 6E.2-R5 — OWNER ACCEPTED FOR REFERENCE**
- **FATHAKER V2 — ARCHIVED ENGINEERING REFERENCE**
- **PHASE 6E.3 AND LATER — NOT STARTED — SUPERSEDED BY FUTURE PLANNING**

Start with the **[V2 final reference](docs/v2/V2_FINAL_REFERENCE.md)**: architecture, milestones, tests, build, limitations, reusable parts.

- The owner evaluated the Android app and decided to keep all of V2 as a permanent reference. The unified Fathaker product will be developed separately, from a new architecture. That work has not begun.
- **Acceptance for reference is not an independent qualification.** R5 passed the developer's 13 checks on `1f62474`. The independent check planned in Priority 27 was called off. It is also no approval of a release, of legal questions or of using analytics.
- **Nothing was corrected for the archive.** The known limitations are in the final reference, §7. The correction kept privately was not applied.
- Tags: `v2-pre-analytics` on `a4abeb3d94927d7564268c18df3232a9880ec0aa`, and `v2-final-reference` on the final documentation commit. Neither is a release.
- `main` stays at `fc5c3b3aba3b5133faa396701731f66426c08c0b`. Nothing was merged or deployed.

The sections below are history and keep the status they had when they were written.

**Next action:** none for V2. Changes need a new decision of the owner.

## Priority 27 · Phase 6E.2-R5 — Consent ordering correction (OWNER ACCEPTED FOR REFERENCE — SEE PRIORITY 28)

> **Read this section as history.** "Pending" and "next action" below are from before the owner's decision.

**Status:** **PHASE 6E.1 — OWNER ACCEPTED — CLOSED** · **PHASE 6E.2-R5 — IMPLEMENTED — PENDING FOCUSED INDEPENDENT VERIFICATION** · **PHASE 6E.3 — NOT STARTED**.

It corrects the one finding of the audit of Priority 26, R4-A. Of the code only `consent.ts` and `index.ts` in `frontend/src/lib/analytics/` changed. With the finding, the message that a refusal may not last was corrected, which stayed too long or vanished too early. Still local, nothing pushed, no Google setting changed, no event sent to Google. Description: [contract](docs/v2/phase6e2-unified-analytics.md), §4 and §19.

- **The fault:** a tab that cannot read the storage dated its refusal far in the future. After a second such refusal only the clock told it apart from the consent in between. With the clock set back, the older consent counted again and events were sent.
- **The correction:** such a refusal now has no date. It stops every tab that knows of it, until a tab that can read the storage dates and stores it, or the visitor agrees again. Storage that works again allows nothing by itself.
- **The tests:** the random courses left out exactly this case. They no longer do, and judge by the order of the clicks alone.

Checked on `1f62474403b3caec83301d5b9fe09dcef544815c` (tree `949e840b8b7423c427f65f3a558d3f32e70f89b8`), in clean clones. The code is still the same: `41c1873` changed it and was taken back by the next commit.

| Check | Result |
|---|---|
| Type check, `npm test` | pass; 282 passed |
| Order of choices in several tabs: 288 cases of failing parts, 1,061,140 sequences of up to four steps with all 32 combinations of faults, 600,000 random courses of six kinds | in every sequence the last click counts, with the exceptions of §4; no refusal undone that its tab had not warned of |
| Built website in Chromium with a stand-in tag | 54 passed |
| The same with Google's real tag, without a way out of the computer | 54 passed |
| The five scripts of the audit that found R4-A, unchanged, with Google's real tag. One judges what it sees and rejects R4 | pass |
| Android 12 emulator with the real Firebase SDK and an invented configuration: every kind of start, and a refusal while the storage cannot be read, after which it works again | pass, judged by the SDK's log and the events it stored |

**Inherited from Priority 26, not repeated:** search page and filter, radio counters, first installation, whole product, Phase 6B and 6C, V1, server.

**Owner to decide:** as in Priorities 24 to 26: the open points of the policy, the data safety form, whether the short notice should name listening in the background, and whether the limits of the search filter are acceptable. New: whether two small findings made after the run are worth another one of about 11 minutes. They are in the contract, §20, "Known and not corrected in R5"; a correction is kept in the private record.

**Not executed:** anything that reaches Google; a physical device; Safari, Firefox, iOS.

**Next action:** focused independent verification of R5. Phase 6E.3 starts only after owner acceptance.

## Priority 26 · Phase 6E.2-R4 — Focused acceptance remediation (AUDITED: BLOCKED BY R4-A — CORRECTED BY PRIORITY 27)

**Status:** **PHASE 6E.1 — OWNER ACCEPTED — CLOSED** · **PHASE 6E.2-R4 — IMPLEMENTED — PENDING INDEPENDENT VERIFICATION** · **PHASE 6E.3 — NOT STARTED**.

It corrects the three findings of the audit of Priority 25 and a few defects in the same code that we found on the way. Still local, nothing pushed, no Google setting changed, no event sent to Google. Matrix: [contract](docs/v2/phase6e2-unified-analytics.md), §18.

- **Search page (R3-C):** heading, total, rows and "more results" now belong to one search (`frontend/src/lib/v2/search-session.ts`). Before, two quick clicks could mix the results of two searches, or replace the whole page by "500 Internal Error" if both had an ayah in common. This was a defect of the product and did not need analytics.
- **Consent (R3-A):** a refusal is always later than every choice its tab has come across, also one that it could not use. Only the visitor's click writes a consent. While testing this we found and corrected a defect of our own: another open tab could miss a new consent and report nothing until it was loaded again.
- **Search terms (R3-B):** names, addresses and codes are judged in one tidied form, whatever spaces, digits and abbreviations were typed. The filter is no guarantee; its limits are in §6.

Checked on `cc419f473984afaaa1879c2981738e1e03edc864` (tree `cfb707ae9fcad251a46b7d2a459165ceb6e22a27`), in clean clones:

| Check | Result |
|---|---|
| Type check, `npm test` | pass; 245 passed |
| Order of choices in several tabs: 288 cases of failing parts, every order of four events with all 32 combinations of faults, 300,000 random courses | in every order the last click counts; no refusal undone in any course |
| Search page in Chromium with the real worker: neutral words, and the whole Quran. Every row is compared with the expected ayah | 14 and 15 passed |
| Built website in Chromium with a stand-in tag | 45 passed |
| The same with Google's real tag, without a way out of the computer | 45 passed |
| The scripts of the audit that found R3-A to R3-C, unchanged, and a judgement of what they print | right |
| Search filter: 975,556 phrases of the Quran, as found and as not found | decided as in R3; none with a letter withheld among those found |
| Search filter: names, addresses and codes in 798 variants, 98,673 references, the 84 texts of the audits, time | as the contract says |
| Android 12 emulator with the real Firebase SDK and an invented configuration: every kind of start watched throughout, storage faults, page views, playback service, 122 searches with and without real results, two searches and "more" at once | pass, judged by the SDK's log and the events it stored |
| The same two search checks on an APK of R3 | find R3-B and R3-C, as they should |
| The same emulator with debug analytics: radio with the screen off and the app swiped away, search, Mushaf | pass |
| Whole product with all 604 pages and analytics off: search, Mushaf, playback, offline | pass |
| First installation; offline reliability (6B); browser security (6C); refusal of unsigned content | 9 passed; pass |
| Website of V1, whose search page is in the same file | builds; its two browser tests pass |

**Correction to Priorities 22 to 25:** their check "with a stand-in tag" was a second run with Google's real tag, because a setting applied to the whole qualification. The stand-in had only run during development. R4 is the first qualification that includes it.

**Owner to decide:** as in Priorities 24 and 25: the open points of the policy, the data safety form, whether the short notice should name listening in the background, and whether the limits of the search filter are acceptable.

**Not executed:** anything that reaches Google; a physical device; Safari, Firefox, iOS.

**Next action:** see Priority 27.

## Priority 25 · Phase 6E.2-R3 — Final analytics remediation (AUDITED: BLOCKED — CORRECTED BY PRIORITY 26)

**Status:** **PHASE 6E.1 — OWNER ACCEPTED — CLOSED** · **PHASE 6E.2-R3 — IMPLEMENTED — PENDING INDEPENDENT VERIFICATION** · **PHASE 6E.3 — NOT STARTED**.

It corrects the five findings (F1 to F5) of the audit of Priority 24 and nothing else. Still local, nothing pushed, no Google setting changed, no event sent to Google. Matrix: [contract](docs/v2/phase6e2-unified-analytics.md), §17.

- **Consent:** every choice has a revision and only a later one counts. A message can refuse, never grant. Stopping, storing, cleaning up and telling others are separate steps.
- **Android:** Firebase starts only after the page has confirmed the consent, at every start of the app. The price: pages are `route_view` until the app has been left and opened again. GA4's "Views" leaves those out, so use the combined count in the [blueprint](docs/v2/phase6e2-ga4-blueprint.md), F. Radio in a new process without the page is not measured.
- **Search:** addresses, contacts, named secrets and clear full names are withheld whatever was found. The filter is no guarantee.
- **Opened results:** one record says which search they belong to.

Checked on `ae4836ea278b0a59873ce556d4ea85bef9cde7a0` (tree `ad4e41a6e557970056a360886478a466984e8e20`), in clean clones:

| Check | Result |
|---|---|
| Type check, `npm test` | pass; 205 passed |
| Built website in Chromium with a stand-in tag | 42 passed |
| The same with Google's real tag, without a way out of the computer | 42 passed |
| Android 12 emulator with the real Firebase SDK and an invented configuration: every kind of start watched throughout, storage faults, page views, playback service, 48 searches | pass, judged by the SDK's log and the events it stored |
| The same start probe on the APK of R2 | finds the fault F3, as it should |
| Search filter against 975,556 phrases of the Quran | none with a letter withheld |
| The same emulator with debug analytics: radio with the screen off and the app swiped away, search, Mushaf | pass |
| Radio counters end to end, their queue, first installation | 26, 39 and 7 passed |
| Whole product with all 604 pages: search, Mushaf, playback, offline | pass |
| Website of V1 | builds |

**Owner to decide:** as in Priority 24, and whether the short notice should say that listening in the background is measured. The draft policy says it. The approved wording was not changed.

**Not executed:** anything that reaches Google; a physical device; Safari, Firefox, iOS.

**Next action:** see Priority 26.

## Priority 24 · Phase 6E.2-R2 — Audit remediation and search terms (AUDITED: BLOCKED — CORRECTED BY PRIORITY 25)

**Status:** **PHASE 6E.1 — OWNER ACCEPTED — CLOSED** · **PHASE 6E.2-R2 — IMPLEMENTED — PENDING INDEPENDENT VERIFICATION** · **PHASE 6E.3 — NOT STARTED**.

It replaces the event list and the consent of Priority 23. Still local, nothing pushed, no Google setting changed, no event sent to Google.

- **Corrected:** the eight findings M1 to M8 of the independent audit of `2a1f157`. Each was reproduced on R1 first. Matrix: [contract](docs/v2/phase6e2-unified-analytics.md), §16.
- **Search:** the list of 74 terms is gone. Every completed search is GA4's `search` event, with its text unless a filter on the device finds it personal, too long or empty. The filter lowers the risk and is no guarantee.
- **Consent:** the owner's text, a new number (3), so everybody is asked again. A privacy policy in Arabic is in the app at `/الخصوصية/`. **It is a draft and must not be published before its open points are decided.**
- **Android:** page views are `screen_view`, and `route_view` in the visit in which someone agrees. Changed by Priority 25.
- **Read:** [contract](docs/v2/phase6e2-unified-analytics.md), [GA4 blueprint](docs/v2/phase6e2-ga4-blueprint.md) with all formulas, [Ramadan guide](docs/v2/phase6e2-ramadan-reporting.md).

Checked on `9c33dfba10a7fa4177f412a9d81a2250af780f27` (tree `20a05f7f7b00621cbcff77f55ad688c1a8e3f790`), in clean clones:

| Check | Result |
|---|---|
| Type check, `npm test` | pass; 195 passed |
| Built website in Chromium with a stand-in tag | 29 passed |
| The same with Google's real tag, without a way out of the computer | 29 passed |
| Android 12 emulator with the real Firebase SDK and an invented configuration: page views, playback service, storage faults, consent | pass, judged by the events the SDK stored |
| The same emulator with debug analytics: radio with the screen off and the app swiped away, search, Mushaf | pass |
| Radio counters end to end, their queue, first installation | 26, 39 and 7 passed |
| Whole product with all 604 pages: search, Mushaf, playback, offline | pass |
| Website of V1 | builds |

**Owner to decide:** the open points of the policy with a professional (responsible person and contact, hosting, legal basis, transfer, children); the data safety form of Google Play (§12, "political or religious beliefs" recommended); whether the limits of the search filter are acceptable.

**Not executed:** anything that reaches Google, so also whether GA4 shows long Arabic terms whole; a physical device; Safari and Firefox.

**Next action:** see Priority 25.

## Priority 23 · Phase 6E.2-R1 — Owner decisions and measurement expansion (AUDITED: BLOCKED — REPLACED BY PRIORITY 24)

**Status:** **PHASE 6E.1 — OWNER ACCEPTED — CLOSED** · **PHASE 6E.2-R1 — IMPLEMENTED — PENDING INDEPENDENT REVIEW** · **PHASE 6E.3 — NOT STARTED**.

It continues Priority 22 and replaces its event list. Still local, nothing pushed, no Google setting changed, no event sent to Google.

- **Decided:** GA4 is the only analytics platform. Production keeps its property and `G-6NHQ4PT7XH`, 14 months; staging is separate, 2 months. Enhanced Measurement is switched off for V2 at the move, not before.
- **New in the reports:** Surahs chosen, Ayahs opened from the search, 74 listed search terms, searches without a result, listening in the background, tab against installed app, library ready now.
- **Never sent:** anything else someone types, pages, the reading position, saved places. The question names the new categories, so earlier answers no longer count.
- **Read:** [contract](docs/v2/phase6e2-unified-analytics.md) (§6 policies and list), [GA4 blueprint](docs/v2/phase6e2-ga4-blueprint.md), [Ramadan guide](docs/v2/phase6e2-ramadan-reporting.md).

| Checked on `9da8ede0bc883ddd0b9507debb69c907f58f106c` (tree `398755208d266e07dfa3651b91bff4bc19827bf7`), in clean clones | Result |
|---|---|
| Type check, `npm test` | pass, 171 passed |
| Built website in Chromium, every other host answered locally | 12 passed with a stand-in tag, the same 12 with Google's real tag |
| Android 12 emulator, debug analytics | pass at the second attempt; for the first the emulator had not been started |
| Trial build with the Firebase SDK, no configuration | compiles |
| Radio counters end to end, whole product with 604 pages | pass |

**Corrected:** the page name was listed as a custom dimension, but is not sent as one. It would have stayed empty.

**Owner to decide:** approve the list of search terms; whether Google Play's "political or religious beliefs" is declared (recommended).

**Not executed:** as in Priority 22.

**Next action:** independent review of 6E.2 with R1. Phase 6E.3 starts only after owner acceptance.

## Priority 22 · Phase 6E.2 — Unified Analytics (REPLACED BY PRIORITIES 23 AND 24)

**Status:** **PHASE 6E.1 — OWNER ACCEPTED — CLOSED** · **PHASE 6E.2 — IMPLEMENTED — PENDING INDEPENDENT REVIEW** · **PHASE 6E.3 — NOT STARTED**.

All commits above `a4abeb3` are **local and not pushed**. No Google resource was created, no event reached Google, nothing is deployed. The [contract](docs/v2/phase6e2-unified-analytics.md) has all 22 events, the consent rules, the limits and the checklist for 6E.3.

- **Default:** no build has analytics unless it asks for it, and then nothing starts before the visitor agrees. The question is in Arabic, both answers look the same, and the choice can be changed under المكتبة.
- **Website:** Google's tag runs in a hidden page of its own. On the app's page the real tag sent search text and verse addresses by itself.
- **Android:** listening is measured in `PlaybackService`, also after the app was swiped away. Firebase is only compiled into a staging or production build. The default APK has no new dependency.
- **Isolation:** `G-6NHQ4PT7XH` can only be in a production build of the public website. Checked before the build, in the finished site, when packaging and at run time.

| Checked on `59f6f2b3353219d9dcafa1e0d704b12e91ee991b` (tree `8061687663ce5997c7d2fd705837e80ac189c022`), in clean clones | Result |
|---|---|
| Type check, `npm test` | pass, 165 passed, 24 of them new |
| Built website in Chromium, every other host answered locally | 10 passed with a stand-in tag, and the same 10 with Google's real tag |
| Android 12 emulator, debug analytics | pass: consent, listening with the screen off and the app swiped away, withdrawal |
| Live radio, queue, first installation, whole product with 604 pages, fail-closed, V1 PWA, 6B, 6C | pass |

**Known limits:** time heard is a lower limit, because the last part is usually lost when a tab is closed. A new visitor's first library installation is not reported. Website events without a connection are dropped.

**Not executed:** GA4 Realtime and DebugView, a Firebase build with a real configuration, a physical device, Safari, Firefox, the hosted workflows for these commits.

**Next action:** independent review of Phase 6E.2. Phase 6E.3 starts only after owner acceptance.

## Priority 21 · Phase 6E.1 — Closure (OWNER ACCEPTED — CLOSED)

**Status:** **PHASE 6E.1 — OWNER ACCEPTED — CLOSED** (with R1 and R2, on 2026-12-23) · Phase 6E.2: see Priority 22.

The final independent review of `8e20f305e2d7493d4b5ea3e6f8007608a85d69ad` (tree `9f428b6df8b27b19059efd415c127ce285a542ee`) returned `PASS — READY FOR OWNER ACCEPTANCE` without material blockers. The reviewer wrote 10,002 views offline, restarted the browser twice and met a real rate limit: all 10,002 arrived. This closure was pushed to `origin/v2`. Nothing was merged into `main`, deployed or published.

**Accepted:** the counters are approximate. A lost answer can count twice, another device or cleared storage can like again, and a program can raise the numbers. All limits are in the [contract, §3, §6 and §8](docs/v2/phase6e1-live-radio.md).

**Future improvements, not blocking:**
- Stations take turns in the order in which JavaScript lists object keys. Above ID 4,294,967,294 that is the order of insertion, so such a station can wait longer. Everything still arrives. Real IDs are far smaller. Sorting the IDs as numbers would remove the limit.
- Likes always go before views. A constant stream of 50 new likes per request could delay views.

**Before a deployment:** apply migration `0011` first, add the Hosting rewrite to `/station-shell.html`, forward only the real API paths, and measure `TRUSTED_PROXY_COUNT`.

## Priority 20 · Phase 6E.1-R2 — Pending Views Above 10,000 (ACCEPTED WITH PRIORITY 21)

The R1 re-audit accepted the architecture and all nine earlier findings, and found one new defect, **R1-01**: 10,002 stored offline views gave 10,000 delivered ones, without an error.

- **Cause:** `cleanPending` in `radioQueue.ts` cut each station's number to 10,000, and it runs at every read, also before adding a view.
- **Commit:** `8e20f305e2d7493d4b5ea3e6f8007608a85d69ad`, tree `9f428b6df8b27b19059efd415c127ce285a542ee`. Documentation follows.
- **Now:** a number is kept up to JavaScript's largest exact integer. A view beyond it is refused with a `RangeError`, and the stored number stays. One request still holds at most 100 views per station and 50 entries.
- **Stations take turns.** Before, the 50 lowest IDs were always sent first, so large numbers there held up all other stations and likes. The new key `radioLastSent` in `meta` keeps the turn over a restart.
- **Unchanged:** API, server, migrations, database version, retry, Web Locks and lease.
- **Limit:** at 60 requests per minute and address, 10,000 waiting views of one station take a little over a minute.

| Checked on that commit, in clean clones | Result |
|---|---|
| Type check, `npm test` | pass, 141 passed |
| Queue and delivery in Chromium | 39 passed, 12 of them new |
| Built app against real Django on SQLite | 26 passed, and the same 26 at the default limit of 60 requests per minute |
| First installation and offline restart | 9 passed |

10 of the 12 new tests fail on `718ef3f`. The two at 9,999 and 10,000 pass there. The backend is unchanged, so its suites, PostgreSQL, Android and Phases 6B and 6C were not repeated.

## Priority 19 · Phase 6E.1-R1 — Approximate Radio Counters and Audit Remediation (ACCEPTED WITH PRIORITY 21)

**Status:** **PHASE 6E.0B — OWNER ACCEPTED — CLOSED** · **PHASE 6E.1 — OWNER ACCEPTED — CLOSED**, see Priority 21.

An independent audit blocked `5fd25c6` with nine findings. The owner then replaced exactly-once counting by approximate cumulative counters. [Contract, semantics, accepted inaccuracies and the finding table](docs/v2/phase6e1-live-radio.md).

| Commit | Content |
|---|---|
| `a8ed6158bd0a1fc3275051db8ecfe5124963e2f4` | API, counters, migration, contracts, backend tests |
| `dcf10becc1efb55a5b901df545bbb44734dd33f6` | Service worker and preview server: a station named `api` |
| `10e894762053a5c28406b1958486f66bc745721c` | Client: pending numbers, visits bound to a station, favorites, empty catalog |
| `3043b98df3e05e1d44e9f1f25cf807801df4fc16` | Tests, and a database check in every Django process |
| `718ef3f6df52b914b6bbda1c98063a6b88ea1108` | A visit that ends early is counted. **The qualified commit** (tree `b8b94395fb7f85c9a42f97840b966c54a399cc33`) |
| last | Documentation only |

- **Server:** views and likes are two columns on `Radio`. The tables for receipts and likes and the prune command are gone. Migration `0011_radio_is_active` adds one column.
- **API:** `POST /radio/api/events/` takes `{"views": {"1": 5}, "likes": [1]}`. No ID of an event or a device. A repeated request counts again.
- **Client:** one record of pending numbers instead of one record per event. A confirmed request subtracts exactly what it sent.
- **Counters are written only by `Radio.count`.** Saving a station leaves them out. To set one on purpose, use `update()` or `save(update_fields=…)`.
- **The old `0011_live_radio_services` was never pushed.** A development database that applied it must be recreated, or migrated back to `radio 0010` with the old code first.
- **Before deployment:** apply migration `0011` first, add the Hosting rewrite to `/station-shell.html`, forward only the real API paths, and measure `TRUSTED_PROXY_COUNT`.

Qualification of `718ef3f`, each lane in a clean clone:

| Area | Result |
|---|---|
| Backend, whole suite | PostgreSQL 17: 215 passed, none skipped. SQLite: 202 passed, 13 PostgreSQL-only skipped. |
| Project check, migration drift, export | pass |
| Migrations with the 163 real stations: from zero, forward, backward, database growth | pass on PostgreSQL 17 and SQLite |
| Type check, `npm test` | pass, 141 passed |
| Queue and delivery in Chromium, with and without Web Locks | 27 passed |
| Built app against real Django | 24 passed on PostgreSQL 17, the same 24 on SQLite |
| Clean builds: V1 site, private with and without live radio, production shell | pass |
| First installation and offline restart | 9 passed |
| Whole product: search, Mushaf, playback, offline | pass with live radio on (163 real stations from Django, all 604 Mushaf pages) and off (9 sample pages) |
| Production client refuses development content | pass |
| Phase 6B reliability, 6C security, with live radio on | pass |
| V1 PWA, slow installation and Web Locks | pass |

**Found by the first qualification run:** on `3043b98` the SQLite browser test lost one of five views under load. A visitor who left before the stored catalog was read was not counted. The last code commit corrects this, with a test that failed before it. Everything was then run again.

**Not executed:** the GitHub workflows, an APK build, an emulator, a physical device, Safari, Firefox, live Neon, Firebase Hosting.

## Priority 18 · Phase 6E.1 — Live Radio Services (AUDITED: BLOCKED — REPLACED BY PRIORITY 19)

> **Read this section as history.** Receipts, device IDs and exactly-once counting no longer exist.

**Status:** **PHASE 6E.0B — OWNER ACCEPTED — CLOSED** · **PHASE 6E.1 — IMPLEMENTED — PENDING INDEPENDENT REVIEW** · **PHASE 6E.2 — NOT STARTED**. All commits above `5f605690a12448eaae50c7d538d6ad025c21d758` (`origin/v2`) are local. Nothing was pushed, merged, deployed or published.

The app shows its stations at once, refreshes them and their counters from Django in the background, and delivers views and likes that were recorded offline. [Contract, semantics and limits](docs/v2/phase6e1-live-radio.md).

| Commit | Content |
|---|---|
| `fb9f9ff139b835966082992e93eebfc71137b795` | API, models, migration `0011`, contracts |
| `5b87e4feb8716f12c344672f071df3aec5a0d9a4` | Client: live catalog, durable queue, delivery, page for new stations |
| `dd6fa4298d4d4b64aeca10a94952fa7d0b91cced` | The local preview server forwards `/radio/api/` to Django |
| `db24c1d403ed7ba8475bf1840c2ddb1351b1e559` | Example settings. **The qualified commit** (tree `608c28cbf4d0c96a07257434fe7cb16107ec98d7`) |
| next | CI only: installs Python for the signature test |
| last | Documentation only |

- **Off by default.** `FATHAKER_RADIO_API=same-origin` or an exact `https` origin turns live radio on in a build.
- **Run it locally:** migrate a disposable database, start Django on port 8000, build with `same-origin`, then `node scripts/serve-v2-product.mjs <site> <content> 4200 http://127.0.0.1:8000`.
- **Tests:** `npm run test:radio` (queue and delivery in Chromium) and `FATHAKER_PYTHON=<python> npm run test:radio-e2e` (built app against real Django).
- **Before deployment:** apply migration `0011` first, add the Hosting rewrite to `/station-shell.html`, and measure `TRUSTED_PROXY_COUNT`.

Qualification of `db24c1d`, each lane in its own clean clone:

| Area | Result |
|---|---|
| Backend, whole suite | PostgreSQL 17: 208 passed, none skipped. SQLite: 196 passed, 12 PostgreSQL-only skipped. |
| Project check, migration drift, export | pass |
| Type check, `npm test` | pass, 141 passed |
| Queue and delivery in Chromium, with and without Web Locks | 20 passed |
| Built app against real Django | 11 passed on PostgreSQL 17, the same 11 on SQLite |
| Clean builds: V1 site, private with and without live radio, production shell | pass |
| First installation and offline restart | 9 passed |
| Whole product: search, Mushaf, playback, offline | pass with live radio on (163 real stations from Django, all 604 Mushaf pages) and off (9 sample pages) |
| Production client refuses development content | pass |
| Phase 6B reliability, 6C security, with live radio on | pass |
| V1 PWA, slow installation and Web Locks | pass |

**Found on the way: Frontend CI on GitHub was already failing**, for the closure commit `5f60569` and for every earlier `v2` push that was looked at (`d2693bf`, `e9b8658`). A signature test expected Python at a path that exists only on the owner's computer. The product was not affected, but the build and browser steps after `npm test` never ran there. The local CI commit corrects this. Locally, with a home directory that lacks that path, the signature test fails without the correction and `npm test` passes 140/140 with it (one test needs private content). It takes effect with the next authorized push.

**Not executed:** the changed GitHub workflow, an APK build, an emulator, a physical device, Safari, Firefox, live Neon, Firebase Hosting.

**Next Action:** independent review of Phase 6E.1. Phase 6E.2 starts only after owner acceptance.

## Priority 17 · Phase 6E.0B-R3 — Focused Filesystem Remediation (OWNER ACCEPTED — PHASE 6E.0B CLOSED)

**Status:** **PHASE 6E.0 — OWNER ACCEPTED — CLOSED** · **PHASE 6E.0B — OWNER ACCEPTED — CLOSED** (with R1, R2 and R3, on 2026-12-23) · **PHASE 6E.1 — AUTHORIZED, LOCAL ONLY**. The final independent review returned `PASS — READY FOR OWNER ACCEPTANCE` without material blockers. This closure was pushed to `origin/v2`. Nothing was merged into `main`, deployed or published.

The independent audit of 6E.0B-R2 passed `H6.3` and `L2.2`. It blocked one issue: while deleting a replaced web output, the builder could follow a nested directory that had just become a link and delete an identical file elsewhere.

- **Executable commit:** `feec98445bfba43e371def90e9a576ea223f7799`, tree `37a7e11191c6798210556673320d3e43b0eeacc5`. Changed: `frontend/scripts/{output-dir,build-v2-product}.mjs` and `frontend/tests/{v2-output-directory,v2-release-builds}.mjs`. A documentation-only commit follows.
- **Now:** a replaced output is never deleted. It stays in `.<name>.build-XXXXXX/previous`, and the build reports the path. An empty output is replaced by the rename alone. The unfinished site of a failed build is deleted from inside the verified private directory, which closes the same kind of gap there.
- **Changed for daily work:** every replacement leaves one more copy beside the output (about 2 MB for an empty shell, 15 MB with bundled content). Remove old copies by hand.
- **Checked on that commit, each lane in its own clean clone:** output directory and release policy 82/82, release builds 15/15, packaging and Android packaging 13/13, `npm run check`, one clean production shell and two repeated replacements. The reported case with a real site: 45 attempted deletions outside the backup with 762f2b3, none now. The shell equals the one from 762f2b3 except for values derived from the app version.
- **Inherited, not repeated:** all other results of Priority 16.
- **Limits:** [security document, §11](docs/v2/quran-core-phase6c-security.md).

**Accepted, non-blocking limitations:** kept outputs accumulate until removed by hand, a crash between the two renames can need a manual rename, other build tools work by path in the private directory, and build records are unsigned.

## Priority 16 · Phase 6E.0B-R2 — Final Focused Remediation Following Independent Re-Audit (ACCEPTED WITH PRIORITY 17)

> **Read this section as history.** The independent audit passed `H6.3` and `L2.2`. The deletion of a replaced output described here no longer exists.

**Status when written:** **PHASE 6E.0 — OWNER ACCEPTED — CLOSED** · **PHASE 6E.0B-R2 — IMPLEMENTED — PENDING INDEPENDENT VERIFICATION** · **PHASE 6E.1 — NOT STARTED**. The commits are local on `v2`. Nothing was pushed, merged, deployed or published.

The second independent audit passed Phase 6E.0B-R1 except for `H6.3` and `L2.2`, and raised a concern about how the web builder replaces its output. This phase corrects those three and nothing else.

| | Before | Now |
|---|---|---|
| **`H6.3`** | A signed production release could declare a phrase source that runs backwards. | Phrase and occurrence ranges must be words of an ayah in the release's own core pack, as the backend models require. |
| **`L2.2`** | The guard trimmed a socket path and approved it, but Django used the original one. | Values that would need cleaning up are refused. The validated endpoint replaces Django's settings before the first connection, and the driver arguments are compared with it. |
| **Web output** | A marker in `sw.js` was enough to delete a whole directory. | An output is replaced only if a build wrote every file in it. Working directories are created exclusively, and the old output is deleted file by file. |

- **Commits above `90086cc`:**
  - `94e4c300180bc6c7e00f08fdab5ae2e29ccd589d` — `H6.3`.
  - `452e01c3bcf9b1a5d3940f7a6df00f0098e7e4a2` — `L2.2`.
  - `10b1acec8f00dea1d12506c3a7ceea7525d09755` — web output directory.
  - `762f2b3156b4545aacc2e3b4ad1c8d8bad28bd51` — regression tests. **This is the last executable commit, and the one that was qualified** (tree `b825299b4733dd136b4dd1dbd6834ff007ca1a52`).
  - A documentation-only commit follows. `git diff 762f2b3 HEAD -- backend frontend shared .github` prints nothing.
- **Guarantees, limits and gaps:** [security document, §11](docs/v2/quran-core-phase6c-security.md). **Owner decisions of 2026-12-23** on licence placeholders, attribution URLs, additional packs and direct manifests: [master plan, §5](docs/v2/phase6e-master-plan.md).
- **Changed for daily work:** `build-v2-product.mjs` refuses to replace a site from before Phase 6E.0B-R1, or one in which a file was added or edited. Build into a new directory. A killed build leaves `.<name>.build-*` beside its output, and after a crash the previous site may be in there.

Qualification of `762f2b3` from a clean clone:

| Area | Result |
|---|---|
| Backend | 182 unique tests, 11 of them new. SQLite: 173 passed, 9 PostgreSQL-only skipped. Project check and migration drift pass. |
| Backend on PostgreSQL 17 | 182/182 with none skipped, on each of loopback TCP, a private socket in `HOST`, one in `OPTIONS` without a port, and a link to one with two parallel workers. |
| Runtime preflight, CI-equivalent run | Both pass. CI: PostgreSQL 182/182 and the rehearsal, SQLite 183 tests (9 skipped) with the container build and smoke test. |
| Frontend | `npm run check` and `npm run build` pass. `npm test` 130/130, compared with 107 in R1. Clean builds: production shell, private bundled, direct manifest. |
| Chromium | First install 9/9 from a channel and from a manifest, including offline restart. Production fail-closed. 6A product suite with the search and 604-page oracles. |
| Android packaging | A private scratch APK from the new builder's site: independent check and all gate cases pass. It is not for distribution. |
| Compared with `b1088b9` | The new tests fail there in exactly the listed cases, and their positive controls pass. Built sites are the same apart from the app version, which the builder derives from its own scripts. |

**Not repeated**, because everything these suites run on is unchanged since R1: the PWA suite, 6B reliability and 6C security. The export tests ran only as part of the SQLite CI leg. **Not executed:** the GitHub workflow itself, an emulator, a physical device. `versionCode` is still 5. Evidence and the review archive are listed in the gitignored `HANDOFF.local.md`.

## Priority 15 · Phase 6E.0B-R1 — Independent Audit Remediation & Release Integrity Qualification (ACCEPTED WITH PRIORITY 17)

> **Read this section as history.** The second independent audit passed everything here except `H6.3` and `L2.2`.

**Status when written:** **PHASE 6E.0 — OWNER ACCEPTED — CLOSED** · **PHASE 6E.0B-R1 — IMPLEMENTED — PENDING INDEPENDENT RE-AUDIT** · **PHASE 6E.1 — NOT STARTED**. The commits are local on `v2`. Nothing was pushed, merged, deployed or published, and no production database, signing key or analytics property was used.

The independent audit of Phase 6E.0B returned `H6` **BLOCKED** (six findings), `L2` **BLOCKED** (two findings) and `M6` **PASS** (two follow-ups). This phase addresses all of them.

- **Commits above `46bbefa`:**
  - `9a93c32f94938013f98be8db935cc8e2450527ca` — `H6`: verified packaging, publication policy, direct manifests, Android mode.
  - `52229a8b7a195f7a5b3d73929911036d98241f27` — `L2` and `M6`: declared disposable PostgreSQL targets, CI port, literal name prefixes.
  - `a6409201438323fbec1713c89da0a1e97028c4b4` — regression tests.
  - `3efc8a1b24e112cc22ddb2fdb128783d41314cff` — corrections from a final review: release content in the schema-v1 build, trust roots supplied by the caller, a misleading build failure, and Node in the Django workflow.
  - `904035b920241765f9710699d85f5cd71967a4e7` — their tests, and tests for the remaining refusal codes.
  - `6fcb3c29d834e820b29fb78ade5c535668a22113` — documentation only.
  - `f309f6e6491b6f3474615a6f4d1f322b9e721429` — corrections from a further internal review: a stray file in `static/` could ship under a name like that of a generated file, and Android packaging did not notice when the site itself had changed since its build.
  - `57a9266df3afee2d73bc96c7fc61b267a2ed2450` — their tests, and one for links and special files in a release.
  - `e0a140db29210a727866a87686b507f5eb90a283` — removes a file name from the path policy that no build uses.
  - `c5eec90da544b4b04bbfb5a55435e41fa8fee800` — documentation only.
  - `3d24d1fabbc8ea919b8e50c44638c6ae6ea66e00` — corrections from the last internal review. Four places still judged a file by its name alone: a leftover library in `static/content/`, station images and the catalog from the media directory, and the two files that Capacitor adds to the APK.
  - `b1088b91693f6803658764222dc620e02d34c881` — their tests. **This is the last executable commit, and the one that was qualified** (tree `6d3b118bd95dd90031a5f1fb3c759dd838713ac2`).
  - A documentation-only commit follows. `git diff b1088b9 HEAD -- backend frontend shared .github` prints nothing.
- **Guarantees, supported PostgreSQL configurations, limits and open gaps:** [security document, §11](docs/v2/quran-core-phase6c-security.md).
- **Commands that changed:** PostgreSQL tests and the migration rehearsal need `FATHAKER_DISPOSABLE_PG_TARGET` ([foundation](docs/v2/foundation.md)). The Android build takes its mode from the site ([rebuild steps](docs/v2/android-acceptance.md)). `npm test` prepares generated files itself, and `npm run test:first-install` is new.

Qualification of `b1088b9` from a clean clone. Every log carries the commit, the tree and its own hash:

| Area | Result |
|---|---|
| Backend on SQLite | 171 tests: 163 passed, 8 PostgreSQL-only skipped. Project check, migration drift and export tests pass. |
| Backend on PostgreSQL 17.12 | 171/171 with none skipped, on each of loopback TCP, a private socket in `HOST` and a private socket in `OPTIONS`. |
| Runtime preflight | After the published runbook SQL it passes from the owner and from the runtime role (32/32 triggers, 21 + 9 functions). Each control fails with its expected code. |
| CI-equivalent run | Both legs of `django.yml`, each from a bare clone that installs its own dependencies: PostgreSQL 171/171 and the rehearsal; SQLite 172 tests (8 skipped), container build and smoke test. The workflow has not run on GitHub. |
| Frontend | `npm run check` clean. `npm test` 107/107 with the corpus fixtures: 296 text oracles, 604 page oracles, 83,668 tokens. `npm run build` passes. |
| Clean checkouts | Preparation, verifier, production shell, private bundled, direct bundled and Android site verification, each in its own clone. |
| Chromium | First install 9/9. PWA plain, with Web Locks and with a slow install. Production fail-closed. 6A 9/9 gates over all 604 pages, 6B 14/14, 6C 13/13. 6B reads the page state 250 ms after a navigation, so run it without other heavy work. In the run of `904035b` it failed once for that reason. |
| Android packaging | A private scratch APK was built with the pinned toolchain and debug key. Its 585 web files equal the verified site, 17 of them release content, and its certificate matches `vc5`. 29/29 gate cases give their own reason. |
| Before and after | The audited defects still reproduce on `46bbefa` and no longer occur on `b1088b9` (37/37 checks). |

No emulator or physical device was used. The scratch APK is not for distribution, and `versionCode` is still 5. All protected archives, databases, keys, the accepted `vc5` APK and every protected Git reference are unchanged. Evidence and the review archive are listed in the gitignored `HANDOFF.local.md`.

**Deletion rule from the owner (2026-12-23):** never delete recursively through a variable that could be empty, least of all in an `EXIT` trap. Delete only the exact temporary directory you created, after checking its canonical path and owner, and delete nothing if a check fails.

## Priority 14 · Phase 6E.0B — Focused Release Integrity Hardening (`H6`, `M6`, `L2`) (ACCEPTED WITH PRIORITY 17)

> **Read this section as history.** The independent audit returned `H6` BLOCKED, `M6` PASS and `L2` BLOCKED. The logs cited below predate the last executable commit and do not record which revision they tested. The "atomic" output swap covers ordinary failures only, not a crash.

**Status when written:** **PHASE 6E.0 — OWNER ACCEPTED — CLOSED** (pushed to `origin/v2` @ `3dec490c394d42c0783bf2462061057c86fc1c92`) · **PHASE 6E.0B — IMPLEMENTED — PENDING OWNER REVIEW** *(local-only commits on `v2` above `origin/v2@3dec490c394d42c0783bf2462061057c86fc1c92`; **NOT pushed**; `main` & `origin/main` untouched @ `fc5c3b3aba3b5133faa396701731f66426c08c0b`; `experimental/quran-morphology` isolated & unpushed @ `3d15f5ffd86ebf7d11f632ce36a0a35dbcdb975c`; NO deployment, NO cloud provisioning, NO live Neon access, NO production signing keys, NO APK publication; **Phase 6E.1 — NOT STARTED**).*
- **Commits on local `v2` (above `origin/v2@3dec490c394d42c0783bf2462061057c86fc1c92`):**
  - `20f2da54b7f6db78d83bc8034ae288999fc32eed` — `H6`, `M6`, and `L2` implementation (`7` files, zero morphology dependencies, zero new packages, zero new migrations; `PRODUCTION_TRUST_ROOTS = []` preserved).
  - `cffd7e3fe4cabf76c5d8ca097720a3e0c93fb36c` — `backend/quran_core/test_phase6e0b_hardening.py` + `frontend/tests/v2-packaging-hardening.mjs` + `frontend/package.json`.
  - `62b5c0af7e73a13c9a67b2a52579d73ce484742b` — fix `shellTotalBytes` variable shadowing in `build-v2-product.mjs`.
  - Documentation closing commit — updates `HANDOFF.md`, `docs/v2/phase6e-master-plan.md`, `docs/v2/quran-core-phase6.md`, `docs/v2/quran-core-phase6c-security.md`, and `deployment/PROVISIONING.md` (resolve SHA with `git rev-parse HEAD`).
- **Implemented Hardening Summary:**
  - **`H6` — Authenticated Production Content Packaging:** New `frontend/scripts/verify-v2-bundle.mjs` reusing `frontend/src/lib/v2/{integrity,signing,trustRoots}.ts` directly (zero duplicate crypto); enforces channel + direct-manifest Ed25519 authentication, trust domain, `publicationMode`, `signingKeyIds`, revocation/sequence policy, required **and** optional pack/artifact `distributionEligible === true`, `.gz`/`.br` sidecars, `mutashabihat` public invariants, complete `source-attribution` rights closure, recursive unlisted-file directory checks (`--staged-dir`), production `_app` leak scan, atomic `stageDir` swap with prior-output rollback preservation in `build-v2-product.mjs`, and pre-Docker staged `content-v2` verification in `frontend/android-toolchain/build-debug.sh`.
  - **`M6` — Exact PostgreSQL Security Preflight Inventory:** `backend/quran_core/services/pg_preflight.py` validates exact Phase 6D migration `0008` objects (`32` triggers: table, trigger name, function/signature, timing, events, `FOR EACH ROW`, enabled `O`/`A`, `tgqual IS NULL`, `cardinality(tgattr)=0`, zero unexpected `trg_qc_guard_*`; `30` `SECURITY DEFINER` functions = `21` trigger + `9` helper: signature, return type, `search_path=pg_catalog, pg_temp`, non-runtime owner, zero `PUBLIC`/runtime `EXECUTE`, zero unexpected functions, zero legacy `public.quran_core_*` functions).
  - **`L2` — Safe PostgreSQL Test Connection Resolution:** `backend/quran_core/safety.py` + `backend/quran_core/test_phase6c_security.py` resolve effective `HOST`/`PORT`/`OPTIONS` (supporting private Unix socket dirs via `HOST` and `OPTIONS['host']`), reject conflicting/ambiguous/default `:5432`/hidden-remote/`service` overrides, and verify secondary runtime-role connections with `(current_database(), pg_postmaster_start_time())` plus live shared-memory `pg_try_advisory_lock` contention proof.
- **Early Licence Follow-Up Items Scheduled (Docs Only — Before Phase 6E.3 Where Feasible):**
  1. Establish exact original source & redistribution evidence for `quran-search.legacyCompat` (`verses_verse`).
  2. Complete missing `qul-quran-metadata-sajda` attribution coverage in `source-attribution`.
  3. Retain KFGQPC derived-search-index licensing review.
- **Final-Code Qualification Results (`62b5c0a`):**
  - **Backend SQLite `:memory:`:** `check` (`0` issues), `makemigrations --check --dry-run` (`No changes detected`), `manage.py test --noinput` (**`155` ran / `148` OK / `7` PG-only skipped**, `33.730 s`), `tools/test_export.py` (**PASS**).
  - **Isolated Docker PostgreSQL `17.12`:** Run 1 TCP `127.0.0.1:60319` (**`155/155` PASS, `0` skipped, `43.169 s`** incl. `17`-case `M6` misconfiguration suite & `L2` advisory-lock checks); Run 2 live private Unix socket via `OPTIONS['host']` (`HOST=''`) `check_pg_runtime_security --json` (**PASS**, `32/32` triggers, `21` trigger + `9` helper = `30` functions, `0` legacy, `0` errors) + `test_phase6e0b_hardening` (**`10/10` PASS, `0` skipped**); Run 3 live URL-encoded `HOST` Unix socket `check_pg_runtime_security --role fathaker_app_rt --json` (**PASS**) + `test_phase6e0b_hardening` (**`10/10` PASS, `0` skipped**).
  - **Frontend, Oracles & PWA (Node `v24.13.0`):** `npm run check` (`0` errors/warnings), `npm test` (**`29/29` PASS** incl. `296/296` text oracles, `604/604` page oracles, `83,668` tokens, and `5/5` `H6` packaging tests covering `22` adversarial rejections + real `build-v2-product.mjs` atomic swap/rollback), `npm run build` (**PASS**), `npm run test:pwa` (**PASS**), `WEB_LOCKS=1 npm run test:pwa` (**PASS**).
  - **Real Chromium:** `v2-public-failclosed` (**PASS** — hard-rejected `private-dev` served at `/content-v2/channels/public.json`, `hasDevHook: false`, `0` IDB packs), **Phase 6A (`9/9` gates PASS, cold install `1,501.6 ms`, Mushaf P50 `24.74 ms`, offline `81.5 ms`, ordinary search `contains=23`, `prefix=6`, `suffix=33`, `exact=1`, `p533=28`, `range=7`, `imlaei=61`, `163` stations)**, **Phase 6B (`14/14` PASS)**, **Phase 6C (`13/13` PASS, `34` prod JS audited, `0` leaks)**.
  - **Private Isolated Android Scratch Packaging (`H6`):** 3 negative `build-debug.sh` gates **PASS** (untrusted prod `content-v2`, unlisted file, `_app` dev key leak rejected before Gradle); positive scratch debug APK (`20,261,071` B, **NOT** published/distributed, `versionCode` unchanged, cleaned up after check) **PASS** (`BUILD SUCCESSFUL in 18s`, `17/17` `assets/public/content-v2/` exact 1:1 match, `0` forbidden entries, cert SHA-256 `1d8a24ea...` matches accepted `vc5` APK).
  - **Protected Checksums Unchanged:** `qul-bundle.zip` (`1693551e...`), `qul-bundle-2.zip` (`2ba1e4a1...`), `db.sqlite3` (`2e2eb2d1...`), `Fathaker-v2-phase6d-vc5-debug.apk` (`80d2be54...`), `fathaker-experimental-quran-morphology.bundle` (`3d813b57...`).
  - **Private Evidence & Portable Review Archive:** See gitignored `HANDOFF.local.md` (`phase6e0b_hardening/`, `#p6e0b` report, `Fathaker-V2-Phase6E0B-Release-Integrity-Hardening-Review.zip`).

**Next Action:** Superseded by Priority 15.

## Priority 13 · Phase 6E.0 — Project Separation, Licence Reassessment & Release Roadmap Reset (OWNER ACCEPTED — CLOSED)

**Status:** **PHASE 6E.0 — OWNER ACCEPTED — CLOSED** (formally accepted by owner on `v2` above Phase 6D `d2693bffe84c16fc50d23584d256aaa5681cce70` and checkpoint `530e73c98f55c54fcf43626dc138ceb90517168b`; authorized non-force closure push targets `origin/v2` ONLY — `main` & `origin/main` untouched @ `fc5c3b3aba3b5133faa396701731f66426c08c0b`; experimental branches remain strictly local, unpushed, and isolated; NO deployment, NO cloud provisioning, NO production keys, NO external outreach; **Phase 6E.0B authorized locally next; Phase 6E.1 NOT started**).
- **Strategic Direction (`2026-12-22`):** Advanced Quran Search (**QQL**), Quran Morphology Engine (**QME**), linguistic search, and morphological reconciliation are officially **removed from the active Fathaker V2 release roadmap** and preserved as **future independent projects** to prioritize V2 completion and public release. Ordinary Quran search remains 100% intact.
- **Experimental Archival (Preserved & Isolated):**
  - Branch `experimental/quran-morphology` @ `3d15f5ffd86ebf7d11f632ce36a0a35dbcdb975c` preserves complete ancestry (`planning/phase6e0-master-plan` `22171e7` -> `v2@2b00341` -> `fix/phase6e1a-audit-remediation` `4a9c1b9` -> `docs/v2/EXPERIMENTAL_MORPHOLOGY_HANDOFF.md` & `docs/v2/FUTURE_QQL_QME_SPECIFICATION.md`). Official status: `ARCHIVED — EXPERIMENTAL · NOT OWNER ACCEPTED · PENDING SECOND INDEPENDENT AUDIT · NOT PART OF FATHAKER V2 RELEASE`.
  - Verified offline Git bundle backup outside Git: `~/fathaker-quran-core-discovery-private/archives/fathaker-experimental-quran-morphology.bundle` (`3,448,832` B, SHA-256 `3d813b577d1a7f88928347c66f087fcd8d55d70264abfb84234635fd3900449a`).
- **Active `v2` Baseline Restoration & Isolation:** Local `v2` restored to accepted Phase 6D baseline `d2693bffe84c16fc50d23584d256aaa5681cce70` (zero diff outside `HANDOFF.md` and `docs/v2/*.md`); `0` experimental migrations (`0009`–`0012` absent), `0` morphology schemas, `0` generated symbols, `0` references in Phase 6C/6D private repos.
- **Deliverables:**
  - **[Phase 6E Master Release Roadmap (`6E.0`–`6F`) & Portability Assessment](docs/v2/phase6e-master-plan.md)** — schedules clean, morphology-free **`H6`**, **`M6`**, and **`L2`** in **Phase 6E.0B — Focused Release Integrity Hardening**; resets active roadmap to `6E.0B` -> `6E.1` Live Radio -> `6E.2` Unified Analytics (`G-6NHQ4PT7XH`) -> `6E.3` Isolated Staging (`com.fathaker.app.staging`, precedes 6E.4) -> `6E.4` Dedicated Fathaker Recitation System -> `6E.5` Integrated Qualification -> `6E.6` Release Candidate -> `6E.7` Google Play Testing -> `6E.8` Production Launch -> `6F` Post-Launch.
  - **[Primary-Source Licence Reassessment & Attribution Strategy (`2026-12-22` UTC)](docs/v2/phase6e0-licence-reassessment.md)** — resource-by-resource matrix after QUL `#1239#issuecomment-7913025533` (`#1238` still open, `0` comments): **`header-surah-name` & `header-juz` `VERIFIED FOR INTENDED USE` (CC BY 4.0)**; **`DigitalKhattV2` `CONDITIONAL` (now confirmed `SIL OFL 1.1` on QUL + embedded font `nameID=13`, zero RFN — bundle verbatim OFL file)**; **`UthmanicHafs_V22` & `qpc-hafs-wbw` `CONDITIONAL` (`KFGQPC EULA` — unmodified font/text, NOT CC BY 4.0)**; **`digital-khatt-v2-wbw`, `digital-khatt-15-lines`, 8 metadata datasets (incl. missing `sajda` attribution gap!), `mutashabihat` (CC BY 4.0; scholarly gate open)**; **legacy `verses_verse` `UNCONFIRMED` (verify vs official Tanzil)**; **all 6 separated morphology datasets `RESTRICTED` (`GNU GPL + Corpus terms`)**.
  - **[Updated Phase 6 Ledger](docs/v2/quran-core-phase6.md)** · Private interactive report (`#p6e0-reset`), JSON summaries & portable negatively audited review archive recorded in gitignored `HANDOFF.local.md`.
- **Restored Phase 6D Baseline Verification (`d2693bf`):** SQLite `:memory:` (`check`, `makemigrations --check --dry-run`, `collectstatic`, `145` ran / `141` OK / `4` PG-only skipped, `test_export.py` **PASS**); Isolated Docker PG `17.12` (`127.0.0.1:55439`, target safety **PASS**, **`145/145` PASS, `0` skipped, `42.72 s`**; socket-via-`OPTIONS` deferred to `6E.0B` `L2`); Node `v24.13.0` (`npm run check` `0` errors/warnings, `npm test` **`24/24` PASS** incl. `296/296` text oracles, `604/604` page oracles, `83,668` tokens, `npm run build`, `test:pwa` + `WEB_LOCKS=1 test:pwa` **PASS**); Real-Chromium **`v2-public-failclosed` PASS**, **Phase 6A (`7/7` console gates, cold install `1,374.6 ms`, Mushaf P50 `26.6 ms`, offline `90.3 ms`, ordinary search `contains=23`, `prefix=6`, `suffix=33`, `exact=1`, `p533=28`, `range=7`, `imlaei=61`, `163` radio stations) PASS**, **Phase 6B (`14/14`) PASS**, **Phase 6C (`13/13`, `34` prod JS audited, `0` leaks) PASS** (zero perpetual background processes retained).
- **Protected Checksums Verified Unchanged:** `qul-bundle.zip` (`1693551e...`), `qul-bundle-2.zip` (`2ba1e4a1...`), `db.sqlite3` (`2e2eb2d1...`), `audits/phase6e1a/AUDIT.md` (`abc0693c...`), remediation review ZIP (`e5353d1c...`), Phase 6D `vc5` APK (`80d2be54...`).
- **Retained Open Release Gates:** Resource licensing & redistribution clearance (`quran-search.legacyCompat`, `sajda` attribution, KFGQPC derived-search-index review, OFL/EULA notices), Mutashabihat scholarly review (`#1238`), production Ed25519 trust roots (`PRODUCTION_TRUST_ROOTS = []`), live Neon PG18 provisioning & preflight, secure native remote content updates, Android store signing, physical iOS/Xcode qualification, live TalkBack accessibility, and deferred real external Ayah audio verification.

**Next Action:** Push this accepted Phase 6E.0 closure commit to `origin/v2` (single authorized non-force push), then implement **Phase 6E.0B — Focused Release Integrity Hardening (`H6`, `M6`, `L2`)** locally on `v2`.

## Priority 12 · Quran Core Engine — Phase 6D Mobile & Platform Qualification (OWNER ACCEPTED — CLOSED FOR IMPLEMENTED ANDROID SCOPE, Checkpointed on `origin/v2`)

**Status:** **OWNER ACCEPTED — CLOSED (Implemented Android Scope)** on `v2` (pushed to `origin/v2` above Phase 6C baseline `e9b86584499d9c9643244b993ec44988b39b5cdc`; **NOT merged** into `main` [`fc5c3b3aba3b5133faa396701731f66426c08c0b` untouched]; **NOT publicly deployed**; **Phase 6E READY — NOT STARTED**; planned new search feature awaiting separate owner instructions). The owner tested **`versionCode 5`** (`Fathaker-v2-phase6d-vc5-debug.apk`, `20,261,499` B / `19.32 MiB`, APK SHA-256 `80d2be542c34d3bf496e08298a39edcf5e4df52fa9ae6bcbe71aa92afcd12634`, signing cert SHA-256 `1d8a24ea72b30faabb0da0bf750d51be52dc2b991d7f70c97740ebd40064e5ec` / SHA-1 `cd17c17603b86ad87006e332ecbb73e4c8b33192`) on a physical **Samsung Galaxy S24 Ultra** and accepted the complete Android acceptance checklist: immersive printed Mushaf reading, reversed RTL page turns, action-panel mutual exclusion, radio navigation, reading-position persistence, Search restoration, in-place APK updates, and Android Back button/gesture behavior. Physical iOS/Xcode qualification, live TalkBack accessibility testing, and all other independent release gates remain explicitly **UNRUN / PENDING / DEFERRED**. See **[Phase 6D Mobile & Platform Qualification](docs/v2/quran-core-phase6d-mobile.md)**, **[Private Android Acceptance & S24 Ultra Guide](docs/v2/android-acceptance.md)**, and **[Quran Core Phase 6 Integration](docs/v2/quran-core-phase6.md)**.
**Final Accepted Private Debug APK & Portable Review Archive:** Exact paths, sizes, and SHA-256 digests are recorded in gitignored `HANDOFF.local.md` (APK, pinned private debug keystore, Ed25519 keys, restricted fonts/assets, private content packs, databases, and media strictly preserved outside Git and the negatively audited portable review archive).

**Implemented Phase 6D Changes:**
1. **Android Toolchain Upgrade (`frontend/android-toolchain/{package.json,package-lock.json,build-debug.sh}`, `frontend/android/{build.gradle,variables.gradle,app/build.gradle,gradle/wrapper/gradle-wrapper.properties}`, `frontend/capacitor.config.json`):**
   - Upgraded `@capacitor/{core,android,cli}` from `7.6.11` to **`8.7.1`** and **removed the temporary scoped `tar` override** (`tar@8.1.9` resolves natively; `npm audit --audit-level=low` = **`0` vulnerabilities** in both `frontend/android-toolchain` and `frontend/`).
   - Upgraded AGP `8.7.2 → 8.13.0`, Gradle `8.11.1 → 8.14.3` (SHA-256 pinned), `compileSdk/targetSdk 35 → 36`, `minSdk 23 → 24`, AndroidX to Capacitor 8.7.1 template versions, and preserved Media3 `1.5.1` and OpenJDK `21.0.13.1`. Release variant remains disabled (`variant.enable = false`). Isolated unprivileged offline Docker builder (`--cap-drop ALL --security-opt=no-new-privileges --network none`) verified **bit-for-bit reproducible** (`BUILD SUCCESSFUL in 15s`; APK Signature Scheme v2 verified; `versionCode 2` / `versionName "2.0.0-dev"`).
2. **Schema-V2 Native Offline Bootstrap & Cache Storage Font Loader (`frontend/scripts/build-v2-product.mjs`, `frontend/vite.config.js`, `frontend/src/lib/v2/{installer,runtime}.ts`, `frontend/src/lib/mushaf/fonts.ts`, `frontend/android/.../FathakerDevice.java`):**
   - Evaluated **Strategy A (bundled signed core library inside APK)** vs. **Strategy B (remote download on first launch)** on `emulator-5594`: Strategy A adds only `+3.01 MiB` (`20,251,626` B / `19.31 MiB` vs `17,096,653` B / `16.30 MiB`), stays strictly same-origin (`https://localhost/content-v2/`, `connect-src 'self'`), and passes full cold airplane-mode bootstrap (`1,566.6 ms` installer time, `29.15 MiB` installed footprint) through the identical Ed25519 + SHA-256 + schema + compatibility + atomic-activation pipeline. Strategy B fails offline on first launch (`interrupted`) and triggers `resolveSafeContentUrl` cross-origin rejection unless an explicit HTTPS + CORS allowlist is provisioned.
   - Updated `MushafFontManager` to read verified font `ArrayBuffer` bytes directly from Cache Storage (`V2_ASSET_CACHE`) into `FontFace`, ensuring offline rendering of both bundled and future OTA-updated font hashes without a Service Worker.
3. **Mobile UI/UX & WebView 91 Hardening (`frontend/android/.../MainActivity.java`, `frontend/src/lib/AudioPlayer.svelte`, `frontend/src/routes/shell.css`, `frontend/src/lib/mushaf/mushaf.css`):**
   - Configured `SystemBars.insetsHandling = "disable"` and implemented unified Android 7–16 (`API 24–36`) edge-to-edge `WindowCompat.setDecorFitsSystemWindows(false)` + theme-matched decor background + single `OnApplyWindowInsetsListener` (`systemBars | displayCutout | ime`), enhanced Android Back hierarchy, and non-blocking Android 13+ `POST_NOTIFICATIONS` request.
   - Fixed Chrome/WebView 91 `<svg>` intrinsic grid width bug on `.mushaf-v2-madani-cartouche` (verified symmetrical on both Printed 1421H and Flexible modes), added `html.has-player` and `100vh` fallbacks for WebView 91, explicit `margin: auto` on `dialog.similar-sheet`, and `min-height: 44px` on mobile search/page inputs.
4. **Native Media3 Autonomous Queue & Playback Hardening (`frontend/android/.../{PlaybackService,FathakerAudio}.java`, `frontend/android/.../AndroidManifest.xml`, `frontend/src/lib/{nativeAudio,audio,playback}.ts`):**
   - Eliminated the 32-track WebView-refill limitation: `AndroidAudioController` hands off up to `512` tracks in `select` (covering every surah in the Quran) and eagerly drains any remaining chunks immediately in the background (`6,236`-track unit test PASS; `120`-track emulator autonomous queue PASS).
   - Added native `seek`, `next`, `previous` actions, enriched `MediaMetadata`, `C.WAKE_MODE_NETWORK` (`WAKE_LOCK`), `sessionActivity` `PendingIntent`, explicit `onTaskRemoved` (keeps active playback alive across Recents removal; stops idle service), and `POST_NOTIFICATIONS` permission.
5. **Owner Feedback Polish (`versionCode 3` / `2.0.0-dev.2` — above `5b3ed16`):**
   - **Immersive Printed Mushaf (`MushafReader.svelte`, `MushafPrintedPage.svelte`, `MushafNavBar.svelte`, `mushaf.css`, `shell.css`, `+layout.svelte`, `MainActivity.java`, `FathakerDevice.java`):** Auto-enters full-viewport immersive reading on mobile/native in printed 1421H mode (preserving flexible mode and desktop); hides header, bottom nav, toolbar, page nav, offline notice, and Android system bars (while respecting `displayCutout()`); reveals controls as zero-reflow fixed overlays (`0.0 px` geometry delta) on neutral tap without accidental verse selection; auto-hides after `3 s`, resets on interaction, and suspends while menus/settings/dialogs/Ayah Action Bar are open; long-press (`420 ms`) selects a verse cleanly; provides accessible focus-reveal and exit/re-enter toolbar toggle; respects `prefers-reduced-motion`. Measured Page 50 gains: S24 Ultra `412×915` usable height `71.3% → 100.0%` (`652.8 → 915.0 px`), lines width `86.9% → 96.1%`, font size `17.72 → 22.04 px` (`+24.4%`, min `21.77 px`, `0 px` overflow); `390×844` `16.77 → 20.86 px` (`+24.4%`); `360×640` `15.48 → 19.26 px` (`+24.4%`); landscape `915×412` centered `660 px` sheet (`25.0 px`).
   - **Owner-Verified Reversed RTL Swipe:** Finger **LEFT → RIGHT** advances next page (`50 → 51`); **RIGHT → LEFT** returns previous page (`50 → 49`), with direction-matched slide transitions, `>= 56 px` / `1.45x` axis-ratio diagonal rejection, Page `1` & `604` boundary clamping, and `28 px` edge exclusion preserving Android system Back gestures.
   - **Stable Private APK Signing (`build-debug.sh`, `build.gradle`):** Retained the exact signing keystore used for the owner's installed APKs (SHA-256 `1d8a24ea72b30faabb0da0bf750d51be52dc2b991d7f70c97740ebd40064e5ec`) outside Git and portable archives, added `FATHAKER_DEBUG_KEYSTORE` + fail-closed `FATHAKER_EXPECTED_SIGNING_SHA256` verification in `build-debug.sh`, and verified bit-for-bit reproducible offline rebuilds and in-place `adb install -r` upgrades preserving personal data.
6. **Physical-Device Bug Fix (`versionCode 4` / `2.0.0-dev.3` — above `9ca0289`):**
   - **Root Cause & Fix (`MushafReader.svelte`, `MushafPrintedPage.svelte`, `verses/mushaf/+page.svelte`, `+page.svelte`, `mushaf.css`, `shell.css`):** Resolved simultaneous/overlapping Surah (`استماع للسورة`, `حفظ الموضع`) and Ayah (`سورة البقرة · الآية ٢٠`) action panels seen on Galaxy S24 Ultra after Radio playback via strict DOM mutual exclusion, `beforeNavigate` cleanup, page+mode-only persisted `readingPosition`, and active-playing auto-follow guard. Confirmed resolved by owner on physical S24 Ultra.
7. **Final Android Back Navigation Fix (`versionCode 5` / `2.0.0-dev.4` — above `2d07220`):**
   - **Root Cause & Fix (`frontend/src/lib/backNavigation.ts`, `MainActivity.java`, `+layout.svelte`, `+layout.ts`, `MushafReader.svelte`, `verses/mushaf/+page.svelte`):** Resolved Android Back turning Mushaf pages (`6 -> 5`) while leaving immersive controls visible. Switched internal Mushaf reading-position hash updates in `variant === "product"` to `window.history.replaceState(...)`; unified Android button & gesture Back (`OnBackPressedCallback` / `OnBackInvokedDispatcher`) onto a single JS handler `window.__FATHAKER_HANDLE_BACK__(canGoBack, nonMushafBackSteps)` enforcing the strict 5-level priority order (1. topmost `<dialog>`/`<details>`, 2. Ayah action panel & transient selection, 3. hide visible immersive controls while staying on current page, 4. exit Mushaf to actual previous app screen via exact `WebBackForwardList` negative delta skipping same-Mushaf entries, 5. navigate to Home `/` on direct Mushaf entry); added CSP-compliant `Object.hasOwn` polyfill in `+layout.ts` so SvelteKit 2.50 Search snapshots restore cleanly on WebView 91 as well as modern WebViews.
   - Built reproducible `Fathaker-v2-phase6d-vc5-debug.apk` (`20,261,499` B / `19.32 MiB`, APK SHA-256 `80d2be542c34d3bf496e08298a39edcf5e4df52fa9ae6bcbe71aa92afcd12634`, signing cert SHA-256 `1d8a24ea72b30faabb0da0bf750d51be52dc2b991d7f70c97740ebd40064e5ec`).

**Verified Qualification Results:**
- **Android API 31 Emulator (`emulator-5594`, WebView `91.0.4472.114`, `frontend/tests/v2-phase6d-android.mjs` — distinct from physical device):** **ALL GATES PASS** (`A2..A12` on `versionCode 5` + unchanged Strategy B `A1` benchmark = `12 / 12`): airplane-mode cold first launch with strict `@noble/ed25519` fallback, cold offline restarts, 7 unvisited routes offline, all `604` Mushaf pages / `83,668` tokens / `6,236` ayahs / `114` surahs, immersive auto-entry (`sheetTop=0`, `0` overflow, `0.0 px` tap-reveal delta, 3s auto-hide, exit/re-entry), reversed RTL swipe (`LEFT→RIGHT` `1→2`, `RIGHT→LEFT` `2→1`, Page `1` & `604` clamped), unified search with `<mark>` fallback, IME keyboard, 71-occ Mutashabihat modal + Back, dark mode + landscape rotation + persistence across `am force-stop`, `120`-track autonomous Media3 playback across background/screen-off/notification/recents removal + clean stop, embedded WebView adversarial security (`r1→r2` update + offline rollback), accessibility (`0` unlabeled controls, `0` overflow at `font_scale=1.3`, WebView AX tree), **in-place upgrade `versionCode 4 → 5` (`adb install -r` = `Success`) preserving dark theme, reading page `50`, favorite `2:255`, bookmark (p.42), and `fontScale=115`**, **Gate A11** (3-cycle Mushaf ↔ Radio lifecycle & strict Surah/Ayah mutual exclusion + intentional Ayah auto-follow Page `2 → 3`), and **Gate A12** (5-level Android Back hierarchy: Radio→Mushaf p5→p6→p7→controls→Back hides controls on p7→Back returns to Radio preserving radio audio & p7; Surah/Settings/Mutashabihat/Ayah dismissal order; Search→Ayah→Mushaf→swipe→Back preserving `الرحمن` snapshot on WebView 91; gestural mode `navigation_mode=2` left/right edge-swipe exclusion & unified `OnBackPressedDispatcher`; direct Mushaf entry→Back navigates to `/`).
- **Modern Chromium & Frontend Regressions:** `npm run check` (`0` errors/`0` warnings); `npm test` (`24 / 24` PASS); `npm run build` + `npm run test:pwa` + `WEB_LOCKS=1 npm run test:pwa` PASS; Phase 6A (`7/7` PASS on final `vc5` `product_site`, `CSS.highlights` verified, Mushaf P50 `27.1 ms`, offline reload `65.1 ms`); Phase 6B (`14/14` PASS, incl. POSIX `SIGKILL`); Phase 6C (`13/13` PASS, `33` production JS bundles audited with `0` dev hooks/keys). Backend untouched in Phase 6D (`145/145` verified in Phase 6C).
- **Protected Artifacts Verified Unchanged:** `db.sqlite3` (`2e2eb2d1392b9d3ac7b7b3cf889c0c22afd02865d06f6255fcf5b42f0a962523`), `qul-bundle.zip` (`1693551e0d338a783e0f8b1f01e8fd3b9c11b900e23f224b97ebec685980a9e3`), `main` (`fc5c3b3aba3b5133faa396701731f66426c08c0b`).
- **Physical Android Owner Acceptance (Samsung Galaxy S24 Ultra, `versionCode 5` — `Fathaker-v2-phase6d-vc5-debug.apk`):** **OWNER ACCEPTED — CLOSED (Implemented Android Scope)** confirming immersive Mushaf reading, reversed RTL page turns, action-panel mutual exclusion, radio navigation, reading-position persistence, Search restoration, in-place APK updates (`vc4 → vc5`), and Android Back button/gesture behavior.
- **Explicitly Retained Independent Release Gates (NOT Waived / NOT Claimed Passed):**
  - Physical iOS and Xcode qualification (WKWebView, CoreText, Swift AVAudioSession/MediaPlayer, physical iPhone): **UNRUN** (Linux workstation; no macOS/Xcode).
  - Live TalkBack accessibility testing (and VoiceOver on iOS): **UNRUN / PENDING**.
  - Production mobile content-update channel (HTTPS signed OTA delivery): **PENDING**.
  - Production / store signing (Play App Signing / Apple distribution; release Gradle variant disabled): **PENDING**.
  - Live Neon PG18 provisioning, secret rotation, migration & `check_pg_runtime_security` preflight: **PENDING**.
  - Production Ed25519 signing keys (`PRODUCTION_TRUST_ROOTS = []`, fail-closed): **PENDING**.
  - Content rights & licensing clearance (11 QUL `licence: null` datasets, Digital Khatt `OFL.txt`, Uthmanic Hafs KFGQPC terms): **PENDING**.
  - Mutashabihat scholarly approval (`0/814`): **PENDING**.
  - Real external Quran Ayah audio verification: **DEFERRED BY OWNER** until Dedicated Fathaker Recitation System.

**Next Action:** Phase 6D is **OWNER ACCEPTED — CLOSED (Implemented Android Scope)** and checkpointed on `origin/v2`. **Phase 6E (Release Candidate)** is **READY — NOT STARTED**; the owner's planned new search feature awaits separate instructions. Do NOT merge into `main`, deploy publicly, touch live Neon, generate production keys, implement the planned search feature, or start Phase 6E until separately authorized.

## Priority 11 · Quran Core Engine — Phase 6C Security, Content Authenticity & Publishing (OWNER ACCEPTED — CLOSED, Checkpointed on `origin/v2`)

**Status:** **OWNER ACCEPTED — CLOSED** on `v2` (pushed to `origin/v2` from closed Phase 6B checkpoint `f75e2155b3d30d613f74058f0809dbb766b7c741`; implementation milestones `0e70585` → `89f628e` → `687cf26` → final closure commit at `git rev-parse HEAD`; **NOT merged** into `main` [`fc5c3b3aba3b5133faa396701731f66426c08c0b` untouched], **NOT publicly deployed**, **NO live Neon changes**, **NO real production signing keys generated**, **Phase 6D READY — NOT started**). See **[Phase 6C Security & Publishing Architecture](docs/v2/quran-core-phase6c-security.md)**, **[Quran Core Phase 6 Integration](docs/v2/quran-core-phase6.md)**, **[Deployment Migration Runbook](deployment/MIGRATION.md)**, and **[Provisioning Record](deployment/PROVISIONING.md)**.
**Portable Phase 6C Review Archive:** Path, size, and SHA-256 recorded in gitignored `HANDOFF.local.md` (private signing keys, secrets, restricted fonts/assets, private content packs, databases, and media strictly excluded and negatively audited).

**Defensive Security & Operational Corrections Above `0e70585091799e56dbfd018755827b24d4731928` (All Audit & Conditional-Pass Items Resolved):**
1. **PostgreSQL Immutability Hardening & Operational Privilege Separation (`backend/quran_core/migrations/0008_phase6c_pg_immutability_hardening.py`, `backend/quran_core/services/releases.py`, `backend/quran_core/services/pg_preflight.py`, `backend/quran_core/management/commands/check_pg_runtime_security.py`, `deployment/{MIGRATION,PROVISIONING}.md`):**
   - *Verified gap:* Migration `0007` installed `SECURITY INVOKER` functions in `public` without `SET search_path` or schema qualification; direct `INSERT` into locked `ContentRelease` was unguarded; single-tx create+publish could race with `QuranToken` updates; and initial `0008` executed database-wide `REVOKE TEMP`/`GRANT TEMP` inside the application migration without deployment runbook coverage or preflight enforcement.
   - *Remediation:* Migration `0008` isolates all **30 `SECURITY DEFINER` functions** (**21 trigger functions** + **9 helper functions**, backing **32 triggers** across `quran_core_*` tables) in dedicated schema `quran_core_guard` (`SET search_path = pg_catalog, pg_temp`, 100% explicit schema qualification, `REVOKE ALL ON SCHEMA/FUNCTION quran_core_guard FROM PUBLIC`, legacy `public.quran_core_*` dropped); extends `ContentRelease` trigger to `BEFORE INSERT OR UPDATE OR DELETE`; enforces canonical deadlock-free lock hierarchy `QuranCorpus → SourceVersion/EditorialCorrection/AssetPack → ContentRelease → ReleaseChannel`. Database-wide `REVOKE TEMP ON DATABASE` and `REVOKE CREATE ON SCHEMA public` are separated into DBA provisioning runbooks (`deployment/MIGRATION.md`, `deployment/PROVISIONING.md`) so migration reversal (`0008 → 0007`) **never broadens pre-existing database privileges**. Added fail-closed preflight `python manage.py check_pg_runtime_security` checking role attributes, inherited owner/admin membership (`pg_database_owner`/`neon_superuser`), DB/schema/table/function ownership, `TEMP`/`CREATE`/`TRUNCATE`/`TRIGGER`/`REFERENCES`/`quran_core_guard` privileges, DML/sequence readiness, and exact `32` triggers / `21` trigger functions / `9` helper functions catalog integrity.
   - *Regression proof (Disposable Local PG17):* Verified fresh migration as Neon-like non-superuser DB owner (`fathaker_migrator`), `0008 → 0007 → 0006 → 0007 → 0008` reversibility preserving pre-existing `TEMP` restriction (`public_temp=false`), `check_pg_runtime_security` failing closed on owner role and passing on provisioned least-privilege runtime role from both migration and runtime URLs, separate maintenance role explicit `TEMP` compatibility, full Django ORM editorial workflows & publication under the runtime role, active `pg_temp` & custom-schema `search_path` hijacking blocked with `DB_IMMUTABLE`, and 2 real 2-thread concurrency race tests. **Live Neon PostgreSQL 18.7 (`fathaker_db`) remains unverified pending owner approval.**
2. **Authorized Rollback Authenticity — Existing Channel & Target Release (`backend/quran_core/services/publisher.py::publish_authorized_channel_rollback`, `backend/quran_core/test_phase6c_security.py`):**
   - *Remediation:* Added explicit `trust_roots` policy (fail-closed on empty list), safe path-segment & root-confinement checks, cryptographic Ed25519 authentication of **both** the existing signed channel pointer (`channels/<name>.json` + `.sig.json` at `prior_seq`) AND the target release manifest (`releases/<id>/manifest.json` + `.sig.json` at `next_seq`) against trusted keys, subject/artifactType/trustDomain/publicationMode/releaseId/`trustModel` bindings, and revocation/retirement policy BEFORE authorizing or mutating channel state; verified newly signed channel before and after atomic promotion.
   - *Regression proof:* Added 16-case target-auth suite + 11-case existing-channel-auth suite (`test_authorized_rollback_authenticates_existing_channel_before_authorizing_new_state`) proving corrupted, missing-sig, tampered, rogue-key, cross-domain, wrong-type, wrong-subject, or revoked existing channels and targets are rejected with disk state untouched while valid key-rotation rollback passes.
3. **Verification-to-Use Single-Read Integrity (`frontend/src/lib/v2/{db,mushafProvider,search.worker,installer,runtime}.ts`, `frontend/tests/{v2-offline,v2-phase6c-security}.mjs`):**
   - *Remediation:* Unified `readAndVerifyStoredPack()` / `loadVerifiedReleasePack()` in `db.ts` reads each JSON pack **once** from IndexedDB, verifies descriptor digest, AJV schema, strict canonical UTF-8 byte length, and canonical SHA-256 in memory, and consumes that exact verified object with zero secondary `getPack()` reads; pinned `mushafProvider.ts` and `search.worker.ts` default `clientMode` to compile-time `__FATHAKER_CLIENT_MODE__`; derived `PreparedReleaseIndexes` deterministically in memory from verified packs rather than trusting unauthenticated IndexedDB `indexes`.
   - *Regression proof (verified at `89f628e`; zero frontend files modified since):* Active TOCTOU single-read unit test in `v2-offline.mjs` + real-Chromium Gate `S13_verificationToUseSingleReadIntegrity` (`maxPackReadCount === 1`, `indexReadCount === 0`, offline search immunity to poisoned IDB `indexes`, fail-closed rejection of tampered `quran-search`).

**Implemented Phase 6C Security Controls (Preserved & Hardened):**
- **Detached Ed25519 Signing Contract (`fathaker-sig-v1`):** `shared/contracts/v2/{signature,channel,manifest}.schema.json`, `backend/quran_core/services/{signing,publisher}.py` (`cryptography==51.0.1`), `frontend/src/lib/v2/{signing,trustRoots,db,integrity,installer,mushafProvider,search.worker,runtime}.ts`. Dual-engine verification (native Web Crypto Ed25519 + strict RFC 8032 `@noble/ed25519@3.3.0` `zip215: false` fallback for Android WebView 91), cross-language canonical JSON parity, zero unsigned production fallback, zero query/runtime bypass.
- **Trust Domain Isolation & Key Management:** `PRODUCTION_TRUST_ROOTS = []` (fail-closed until owner authorizes offline production key ceremony); dev-only keys stored outside Git (`0700`/`0600`) and stripped completely from `production` builds (`0` dev keys, `0` dev hooks, `0` private keys across 33 audited JS bundles); key rotation and revocation runbook documented.
- **Anti-Replay & Authorized Rollback:** Persisted monotonic `ChannelTrustState` atomically in IndexedDB; rejects replayed channels, same-sequence substitutions, and unauthorized downgrades; preserves Phase 6B local offline rollback WITHOUT resetting `highWaterChannelSequence`; cryptographically authenticates both existing channel and rollback target in `publish_authorized_channel_rollback`.
- **PostgreSQL DB-Level Immutability & Preflight (`0007` + `0008`, `check_pg_runtime_security`):** **32** hardened triggers invoking **21 trigger functions** + **9 helper functions** (**30 `SECURITY DEFINER` functions** total) in isolated schema `quran_core_guard` + canonical lock hierarchy + Neon role-separation runbooks (`deployment/MIGRATION.md`, `deployment/PROVISIONING.md`) + fail-closed deployment preflight.
- **Application Security & Capacitor CLI `tar` Remediation:** Scoped `"overrides": { "@capacitor/cli": { "tar": "8.1.8" } }` on `@capacitor/{core,android,cli}@7.6.11` (`npm audit`: `0 vulnerabilities`), hash-based CSP, HTTP security headers, SW allowlist hardening, `redirect: "error"`, `safeHref` URL allowlist.
- **Publication Eligibility & Rights (Fail-Closed Preserved):** Real QUL SQLite `public_eligible` publish fails closed; 11 QUL `licence: null` datasets, Digital Khatt `OFL.txt`, Uthmanic Hafs KFGQPC conditions, and Mutashabihat scholarly approval (`0/814`) remain open owner gates. Real external Quran audio remains **DEFERRED BY OWNER**.

**Verified Qualification & Regressions (Final Owner-Review Checkpoint):**
- **Backend Django (Disposable Local PostgreSQL 17 & SQLite `:memory:`):** **145 / 145 PASS** on PG17 (0 skipped; `26/26` in `test_phase6c_security.py`, `0008→0007→0006→0007→0008` reversibility preserving pre-existing `TEMP` restriction, migration-vs.-runtime role separation, `check_pg_runtime_security` preflight, maintenance role `TEMP` compatibility, full ORM editorial workflow under runtime role, `pg_temp`/custom-schema hijacking regressions, 2 concurrency race tests); **145 ran PASS** on SQLite (4 PG-only skipped); `manage.py check`, `makemigrations --check --dry-run`, `collectstatic --noinput`, `tools/test_export.py` all PASS.
- **Phase 6C Real-Browser Adversarial Suite (`frontend/tests/v2-phase6c-security.mjs`, verified at `89f628e`; zero frontend changes since):** **13 / 13 PASS** (`S1..S13`, 0 unexpected console errors, 0 CSP violations, 33 production JS bundles audited with 0 dev hooks/keys).
- **Frontend Regressions (verified at `89f628e`; zero frontend changes since):** Phase 6A (`v2-product-integration.mjs`) **7 / 7 PASS** (Mushaf P50 `22.97 ms`, 0 overflows, offline reload `81.5 ms`); Phase 6B (`v2-phase6b-reliability.mjs`) **14 / 14 PASS** (incl. real POSIX `SIGKILL`); production fail-closed (`v2-public-failclosed.mjs`) **PASS**; `npm run check` (`0` errors/`0` warnings); `npm test` (`24 / 24 PASS` with `P5_PUBLISHED_REPO` full-corpus oracles + RFC 8032 + Python↔TS parity + active TOCTOU single-read tests); `npm run build` + `npm run test:pwa` + `WEB_LOCKS=1 npm run test:pwa` **PASS**.
- **Protected Artifacts Verified Unchanged:** `db.sqlite3` (`2e2eb2d1392b9d3ac7b7b3cf889c0c22afd02865d06f6255fcf5b42f0a962523`), `qul-bundle.zip` (`1693551e0d338a783e0f8b1f01e8fd3b9c11b900e23f224b97ebec685980a9e3`), `main` (`fc5c3b3aba3b5133faa396701731f66426c08c0b`).
- **Explicitly Pending / Deferred Production & Platform Gates (NOT Waived by Phase 6C Closure):**
  - Live Neon PostgreSQL 18.7 (`fathaker_db`) role provisioning, secret rotation, migration, and security preflight: **PENDING** (verified on disposable local PG17 only).
  - Production Ed25519 signing key ceremony: **PENDING** (`PRODUCTION_TRUST_ROOTS = []`, fail-closed).
  - Content rights & licensing clearance (11 QUL `licence: null` datasets, Digital Khatt `OFL.txt`, Uthmanic Hafs KFGQPC terms): **PENDING**.
  - Mutashabihat scholarly approval (`0 / 814` phrases): **PENDING**.
  - Physical Android / iOS device qualification, Capacitor 8 / Gradle / AGP / SDK 36 upgrade, live screen-reader audit, and store signing: **Phase 6D (READY — NOT STARTED)**.
  - Real external Quran audio verification: **DEFERRED BY OWNER** until the dedicated Fathaker Recitation System.
  - Known trust boundaries: PostgreSQL superuser/table-owner DDL bypass; web-origin app-shell compromise, first-install TOFU/cleared-storage, and key revocation latency until app-shell update; Android API 31 emulator & isolated Docker APK build verified at `0e70585` (zero Android/Gradle/Ed25519-engine files changed since).

**Next Action:** Phase 6C is **CLOSED** on `origin/v2`. **Phase 6D (Mobile & Platform Qualification)** is **READY — NOT STARTED** pending explicit owner kickoff. Do not touch live Neon, generate production keys, deploy publicly, merge to `main`, or begin Phase 6D without explicit owner authorization.

## Priority 10 · Quran Core Engine — Phase 6B Offline Reliability & Content Lifecycle (OWNER ACCEPTED — CLOSED, Checkpointed on `origin/v2`)

**Status:** **OWNER ACCEPTED — CLOSED** on `v2` (pushed to `origin/v2`; **NOT merged** into `main`, **NOT publicly deployed**, **Phase 6C READY — NOT started**). See [Quran Core Phase 6 Integration](docs/v2/quran-core-phase6.md).
**Portable Phase 6B Review Archive:** Path, size, and SHA-256 recorded in gitignored `HANDOFF.local.md` (restricted fonts, private content packs, databases, media, and secrets strictly excluded).

**Scope Simplification & Production Website (`main` @ `fc5c3b3`) Audit:**
- Removed development schema-v1 → schema-v2 user-data migration, migration journals, legacy downloaded-audio migration, migration conflict resolution, and migration fault-injection tests per owner clarification.
- Inspected deployed production `main` (`fc5c3b3aba3b5133faa396701731f66426c08c0b`): stores **ONLY 3 `localStorage` keys** (`fathaker-theme`, `fathaker-reading-page`, `fathaker_liked_radios`) and zero IndexedDB/Cache/SW/sessionStorage/custom user cookies.
- Eliminated all stray `fathaker-library-v1` DB opens from the schema-v2 product (`stations.ts`, `+layout.svelte`, `verses/mushaf/+page.svelte`, `المكتبة/+page.svelte`), consolidated all user-owned state into `V2_DB_NAME`'s `personal` store (`personalSchemaVersion: 1`) independent of content releases, and preserved lightweight non-destructive read-only fallback for the 3 real production `localStorage` keys.
- Real external Quran audio verification remains **DEFERRED BY OWNER** until the future Dedicated Fathaker Recitation System; existing audio architecture preserved untouched.

**Implemented Hardening (`frontend/src/lib/v2/{db,integrity,installer,mushafProvider,runtime}.ts`, `frontend/scripts/build-v2-product.mjs`, `frontend/src/routes/المكتبة/+page.svelte`, `verses/search/+page.svelte`, `frontend/tests/v2-phase6b-reliability.mjs`):**
- Atomic activation (`status !== "staged"` guard, atomic `stagingInstall` clear, serialized `installOrUpdate` task queueing, reset counters on `resolving_release`).
- Per-pack & per-font resumable downloads with exact byte reuse across multi-stage interruptions.
- Cross-tab tab-level release pinning (`v2PinnedReleaseId` shared across `MushafProvider` & `search.worker.ts`, non-disruptive `v2PendingReleaseId`), atomic `updateClientLease()`, **Web-Lock-backed instant live leases** (`navigator.locks.query()` + heartbeat + `pagehide`/`beforeunload` + TTL fallback), and **atomic IndexedDB lease lock fallback** (`meta.installerLock`) when `navigator.locks` is unavailable.
- Single-transaction reference-aware atomic GC (`gcUnreferencedPacks` protecting `activeReleaseId`, `previousReleaseId`, live leases, and active `stagingInstall`; never touching `personal`).
- Storage quota headroom checks with automatic pre-download orphan reclamation & best-effort `navigator.storage.persist()`.
- Deep integrity & surgical self-healing: real Web Crypto SHA-256 verification on cached fonts (detecting same-size 1-byte flips), AJV schema verification on stored IDB packs (`validatePackObject`), offline zero-network derived index rebuild, SW `"verify"` / SHA-256 `"repair"` / `"meta"` / `shellUpdateWaiting`, and lock-protected offline rollback (`verifyAndRepair`, `/المكتبة/` UI rollback button).
- Full app-shell & release compatibility (`minAppSchemaVersion`/`maxAppSchemaVersion` + `SUPPORTED_READER_CONTRACTS = {"fathaker-v2.0"}`).

**Pre-Closure Review Hardening (Above `12e335c`):**
- **Stored Quran content integrity (`db.ts`, `installer.ts`):** Verified `sha256Hex(UTF8(canonicalJsonString(pack))) === decodedSha256` byte-exact across all `9/9` published JSON packs; added canonical JSON SHA-256 verification inside `inspectStoredPack(..., { deepVerify: true })` plus automatic `deepVerify` on `verifyAndRepair()`, `rollbackToPreviousRelease()`, and interrupted-install resume so schema-valid single-diacritic Quran text mutations (`بِسۡمِ → بَسۡمِ`) are detected and surgically repaired.
- **Concurrent personal writes & zero resurrection (`db.ts`, `runtime.ts`):** Added single-transaction atomic `mutatePersonal()` in `db.ts` and routed all personal mutations through it (eliminating cross-tab stale RMW clobbering); gated production `localStorage` fallback strictly on `key === undefined` and added `clearV2ReadingPosition()` so deleted favorites/bookmarks/stations or cleared reading positions are never resurrected.
- **Cache Storage lifecycle & fallback lock fencing (`db.ts`, `installer.ts`):** Normalized Cache Storage asset path matching and proved unreferenced `DigitalKhattV2.otf` reclamation (`deletedAssets: 1`) while preserving active/rollback/staged/leased assets; added `InstallerLockLostError` + atomic `expectedLockOwnerId` fencing inside BOTH `commitActiveRelease()` and `gcUnreferencedPacks()`, PLUS `canDeleteUnreferencedAsset()` re-verifying fallback lock ownership and current active/previous/staged/leased release references immediately before every async `cache.delete(req)` so an expired GC owner can never delete an asset referenced by a newer installer.

**Verified Qualification (All PASS — Transparency Classified):**
- `frontend/tests/v2-phase6b-reliability.mjs`: **14 / 14 real-Chromium gates PASS** (Gates 1–10 lifecycle + real POSIX `SIGKILL` mid-initial-install [`287.9 ms` dead-server boot] & mid-update [`325.85 ms` dead-server boot, `9/10` packs reused on resume]; Gate 11 schema-valid `بِسۡمِ → بَسۡمِ` Quran text mutation caught & surgically repaired; Gate 12 concurrent multi-tab personal writes merged + zero `localStorage` resurrection; Gate 13 Cache Storage `deletedAssets: 1` reclaiming unreferenced OTF while preserving 4 WOFF2 fonts; Gate 14 expired fallback IDB lock holder blocked with `InstallerLockLostError` on activation, IDB GC, AND mid-Cache-GC lock expiry before `cache.delete(req)`).
- Explicit qualification boundaries: real POSIX `SIGKILL` + dead-server tests ran on Linux Chromium; quota pressure (`navigator.storage.estimate` stub), network drops, bit-flips, and lock overrides were controlled fault injections; real OS physical disk-exhaustion eviction, real external Quran audio streaming (**DEFERRED BY OWNER**), mobile OS eviction (Phase 6D), and Ed25519 manifest signing (Phase 6C) remain unrun/deferred.
- Full regressions: `npm run check` (`0` errors/`0` warnings), `npm test` with full-corpus oracles (`20/20` PASS), `npm run build` PASS, `npm run test:pwa` & `WEB_LOCKS=1 npm run test:pwa` PASS, `tests/v2-public-failclosed.mjs` PASS, `tests/v2-product-integration.mjs` (`7/7` PASS, offline reload `79.2 ms`, `0` overflow). Backend tests REUSED from Phase 5 (`0` backend files modified).
- Live private preview updated at `http://127.0.0.1:4200/` and interactive report extended at `http://127.0.0.1:4195/#p6b`.

**Next Phase Scope — Phase 6C: Security & Publishing (READY — NOT started; awaiting separate owner authorization):**
Phase 6B is **CLOSED** and checkpointed on `origin/v2`. Do NOT start Phase 6C, merge into `main`, or deploy publicly until separately authorized. When authorized, Phase 6C covers detached Ed25519 manifest/channel signing & pinned client verification keys, anti-replay/rollback policy, PostgreSQL DB-level immutability guards, and Capacitor CLI `tar` security remediation.

## Priority 9 · Quran Core Engine — Phase 6A Product Integration, Feature Parity & Unified Search (OWNER ACCEPTED — CLOSED, Checkpointed on `origin/v2`)

**Status:** **OWNER ACCEPTED — CLOSED** on `v2` (pushed to `origin/v2`; **NOT merged into `main`**, **NOT publicly deployed**, **Phase 6B–6E NOT started**). See [Quran Core Phase 6 Integration](docs/v2/quran-core-phase6.md).

**Owner Acceptance Dispositions:**
- **Phase 6A:** **OWNER ACCEPTED — CLOSED**
- **UI/UX and feature parity:** **ACCEPTED**
- **Unified Uthmani and Imla'i search:** **ACCEPTED**
- **Partial-diacritic matching and precise highlighting:** **ACCEPTED**
- **Real external Quran audio verification:** **DEFERRED BY OWNER** (explicitly NOT claimed as passed; browser playback continuity was verified strictly via controlled `/tone.wav` loopback fixture; existing audio architecture, canonical ayah mappings, reciter identities, playback controls, and downloaded-audio compatibility preserved untouched)
- **Dedicated Fathaker Recitation System:** **FUTURE DEVELOPMENT**

**Live Integrated Private Product Preview:** `http://127.0.0.1:4200/` (`fathaker-p6a-product-preview.service`, serving `phase6a_scratch/product_site` + `phase5_scratch/published_repo`).
**Live Interactive Audit & Comparison Report:** `http://127.0.0.1:4195/#p6` (`fathaker-quran-core-report.service`, with 24-area parity matrix, 3-way comparisons, `P6A.8`, and `P6A.9`; ports `4196`, `4197` untouched).
**Portable Phase 6A Review Archive:** Path, size, and SHA-256 recorded in gitignored `HANDOFF.local.md` (restricted fonts, private content packs, databases, media, and secrets strictly excluded).

**Key Corrections Completed Above `4087b03` (Preserving Schema-V2 Quran Core):**
- **Quran Search Restoration, Unified Uthmani+Imla'i Default Search & Diacritic-Aware Exact Highlighting (`src/lib/v2/search.ts`, `search.worker.ts`, `routes/verses/search/+page.svelte`):** Removed technical 3-mode selector and `(X ms)` latency; implemented complete-ayah `contains` / `prefix` / `suffix` / `exact` across all profiles; **unified default `norm-v1` search across BOTH canonical Uthmani (`qpc_hafs`) and verified Imla'i (`legacyCompat.display`, 0 extra pack bytes, deduplicated by canonical `numberInCorpus`, zero unsafe global `و↔ا` rules, `norm-v2` strictly opt-in)** so `الصلاة` (`61`), `الزكاة` (`28`), `الحياة` (`64`), `الربا` (`7` / `الرِّبَا` `5`), `الرحمن` (`48`), `الكتاب` (`162`), `السماوات` (`183`), `العالمين` (`61`), `القرآن` (`50`), and `يا أيها الذين آمنوا` (`89`) work out of the box alongside Uthmani spellings (`الصلوٰة`, `الزكوٰة`, `الحيوٰة`, `الكتب`); separated genuine phonetic sukun (`U+06E1` `37,148` === `legacyCompat.display` `U+0652` `37,148`) from KFGQPC Sifr Mustadir (`U+0652` on silent `ا/و/ي`, `3,988` occurrences, so `وْ` excludes `2:5` `أُوْلَٰٓئِكَ` while pasted KFGQPC text still matches cleanly); implemented order-independent partial-diacritic bitmasks + verified 6,236/6,236 monotonic DP token correspondence + strict Quranic orthographic character alignment (`صلا` → `صَّلَوٰ`, `كتاب` → `كِتَٰبُ`, `آمنوا` → `ءَامَنُواْ`, refusing to fabricate unmapped ranges); highlighted authoritative worker `matchRanges` via **shaping-safe CSS Custom Highlight API (`CSS.highlights`)** on a single unsplit DOM text node (with zero-inline-padding `<mark>` fallback); restored pagination via `offset` and SvelteKit `snapshot()` for Browser Back/Forward.
- **Mushaf & Whole-Product UI/UX Restoration (`MushafReader.svelte`, `MushafNavBar.svelte`, `MushafPrintedPage.svelte`, `MushafFlexibleReader.svelte`, `mushaf.css`, `MutashabihatModal.svelte`, `routes/`):** Added `variant="product"` preserving 100% of Digital Khatt V2 + Madani Cartouche + Flexible Unicode while replacing the developer harness chrome (360px inspector sidebar, duplicate theme button, `jalt` toggle, top ASCII stepper, English `Digital Khatt V2` footer, auto-selected word #1) with the approved serene 760px centered shell, single-row toolbar, Settings popover, Division Navigator `<dialog>`, sleek on-tap Ayah Action Bar, bottom 2+1 actions & RTL stepper, restored `Space`/`Escape`/swipe & audio auto-page-follow, and zero-flash route return via synchronous provider/font caches. Restyled `MutashabihatModal` to approved `dialog.similar-sheet` with backdrop dismiss; restored Homepage above-fold featured stations; fixed `/المصادر/` `unresolved_gate` label & SHA-256 card overflow; formatted bookmarks & favorites cleanly in Arabic.
- **Full Regression Qualification (`tests/v2-offline.mjs`, `tests/v2-product-integration.mjs`, `tests/v2-public-failclosed.mjs`):** Added independently verified diacritic-aware partial search, Quranic orthography, exact `matchRanges`, and sub-ligature browser assertions alongside full-Quran match-mode tests, 604-page Mushaf qualification, and production-configured browser fail-closed verification.

**Verified Results:**
- `npm run check` (`0` errors, `0` warnings), `npm test` with full-corpus oracles (`20/20` PASS: 604p, 9,046 lines, 114 headings, 112 Basmallahs, 83,668 tokens, 296/296 text oracle preserved on `legacy_compat`, 604/604 page oracle, 43/43 historical page scenarios, 6,236/6,236 tokenizer parity invariant [`0` diffs], Phrase #50, diacritic-aware partial search & exact substring ranges), `npm run build` PASS, `npm run test:pwa` PASS, `WEB_LOCKS=1 npm run test:pwa` PASS.
- `tests/v2-product-integration.mjs` on `http://127.0.0.1:4200/`: **7/7 PASS** (`0` console/page errors; cold auto-install `1,358.1 ms`; 604/604 Mushaf verified @ `c5255a7`, 9-page sweep re-verified `P50 23.12 ms`, `0` overflows; Ayah Action Bar + `similar-sheet` Mutashabihat modal + Flexible mode; Search parity + **Gate 4g diacritic-aware partial search & sub-ligature exact highlighting** + **Gate 4h unified Uthmani+Imla'i default search**: `الصلاة` `61` [`ٱلصَّلَوٰةَ`], `الصلوٰة` `61`, `صلا` `86` [`صَّلَوٰ`], `الصَّلَاةِ` `16`, `الزكاة` `28`, `الحياة` `64`, `الربا` `7`, `الكتاب` `162`, `كتاب` `232` [`كِتَٰبُ`], `يا أيها الذين آمنوا` `89`, `وْ` excludes `2:5` `أُوْلَٰٓئِكَ`, warm browser E2E `24–36 ms`, real offline `الصلاة` `27.7 ms`, Back `snapshot()` PASS; Persistent Audio across Mushaf→Radio→Detail using controlled `/tone.wav` loopback fixture + `163` stations; Real offline reload `61.7 ms` + Dark + Mobile `390×844` & `360×800` `0` overflow; `10` unified-search screenshots + `12` exact-search screenshots verified).
- `tests/v2-public-failclosed.mjs`: **PASS** (`clientMode: "production"` hard-rejected private manifest with `?preview=1&mode=private_development`, `0` IDB releases/packs, `hasDevHook: false`, `0` Mutashabihat cards).
- Interactive report `http://127.0.0.1:4195/#p6`: **PASS** (`24` parity rows + `P6A.8` diacritic-aware exact search + `P6A.9` unified Uthmani+Imla'i report, `42/42` images loaded, `0` errors).
- Protected artifacts (`db.sqlite3`, `qul-bundle.zip`, Phase 4 & 5 archives, `main`, `origin/v2`) all verified SHA-256 unchanged. Backend tests REUSED from Phase 5 (`126/126` SQLite & PG17; `0` backend files modified).

**Next Phase Scope — Phase 6B: Migration & Offline Reliability (READY — NOT started; awaiting separate owner authorization):**
Phase 6A is **CLOSED** and checkpointed on `origin/v2`. Do NOT start Phase 6B, merge into `main`, or deploy publicly until separately authorized. When authorized, Phase 6B covers schema-v1 → schema-v2 user-data migration (favorites, bookmarks, reading positions, preferences, downloaded-audio compatibility), idempotent migration journals, multi-tab leases & GC safety, real storage-pressure eviction, and abrupt `SIGKILL` during incomplete installation.

## Priority 1 · Android Quran reader freeze — Fixed and physically accepted

**Owner report:** Opening the Quran reader and selecting any ayah caused the Android application to become unresponsive.

**Root cause (reproduced on API 31 emulator with `Fathaker-polish-debug.apk`):**
1. Selecting an ayah in `frontend/src/routes/verses/mushaf/+page.svelte` passes all remaining verses in the Quran (`number_in_quran >= v.number_in_quran`, up to 6,236 tracks from `#S1V1`) to `play(tracks)`.
2. `AndroidAudioController.select()` sent the entire array across the Capacitor bridge in a single `FathakerAudio.command("select")` call (even when offline).
3. `FathakerAudio.apply("select")` ran synchronously on the Android main thread and called `PlaybackArtwork.apply()` for every track. Because verse tracks have no catalog artwork, `PlaybackArtwork` allocated a 384×384 `Bitmap`, rendered `R.drawable.launch_mark`, compressed it to PNG, and embedded a fresh PNG `byte[]` via `setArtworkData()` **6,236 times** on the main thread, then sent all 6,236 `MediaItem`s over Media3 Binder IPC to `PlaybackService`.
4. Before fix on API 31: `#S1V1` selection blocked the Android main thread for **38.66 s** (`Choreographer: Skipped 2294 frames`), spiked heap to 152 MB / shmem to 1.10 GB, and triggered `lowmemorykiller` SIGKILL on `com.fathaker.app`. Desktop web, mobile web and installed PWA were unaffected because web `AudioController` holds the queue in JS memory and binds one `<audio>` source at a time.

**Fix:**
- `frontend/android/app/src/main/java/com/fathaker/app/PlaybackArtwork.java`: Cache the rendered 384×384 opaque fallback PNG once per OS day/night color palette in `context.getCacheDir()` and attach a lightweight `file://` URI (`setArtworkUri`), plus cache validated station asset paths. Eliminates per-track PNG re-encoding and embedded `byte[]` IPC bloat while preserving identical branded fallback and station covers.
- `frontend/android/app/src/main/java/com/fathaker/app/FathakerAudio.java`: Build `MediaItem` lists on the Capacitor plugin background thread instead of the Android main thread, add an `append` command (`player.addMediaItems`), and guard rapid `select`/`append`/`stop` bursts with an `AtomicLong` sequence counter so superseded calls do not thrash `ExoPlayer`.
- `frontend/src/lib/nativeAudio.ts` & `frontend/src/lib/platform.ts`: Window native queues (`NATIVE_QUEUE_WINDOW = 32`, sliding-window top-up via `append` when within 10 tracks of the loaded tail), ignore superseded rapid selections via a generation counter, and handle offline non-sample selections locally with `interrupted` / offline status and explicit retry on reconnect without spinning up native playback.
- Regression tests added in `frontend/tests/audio.mjs` (unit) and `frontend/tests/android.mjs` (emulator end-to-end).

**Verification (emulator + web + physical Android acceptance, commit `edb6c30157bc80442e442c804a6306714c18ca0d`):**
- Frontend: `npm run check` (0 errors/warnings), `npm test` (9/9 unit tests pass), `npm run build`, `npm run test:pwa`, `WEB_LOCKS=1 npm run test:pwa` — all PASS.
- Private real-content web build: `WEB_LOCKS=1 ORACLE_FILE=... npm run test:pwa` (340 search oracles, 163 station routes) and `tests/parity.mjs` — PASS.
- Private debug APK (built via isolated `frontend/android-toolchain/build-debug.sh`, APK signature v1/v2 verified): 18,055,329 bytes, SHA-256 `df6e3ea3294cc00cc44945225b3c91a50b15ef6669d8c8c84862556447fd685d` (path in gitignored `HANDOFF.local.md`).
- API 31 emulator (`emulator-5594`, WebView 91) full suite with `--fresh`, `ARTWORK_CHECK=1`, `CHECK_PUBLIC_MEDIA=1`, `FOCUS_PROBE=1`, `LOCKSCREEN_CHECK=1`, 604 pages + 340 oracles: **10/10 PASS**. `#S1V1` selection latency dropped from 38.66 s + SIGKILL to **215 ms** (repro harness, 0 dropped frames) / **349 ms** (UI suite); offline selection **66 ms**; 4 rapid taps **435 ms**; Surah Al-Baqarah (286 verses) **175 ms**; post-resume selection **182 ms**; live-radio-to-ayah switch **427 ms**.
- Backend tests UNRUN (no backend files changed). Original database SHA-256 unchanged (`2e2eb2d1392b9d3ac7b7b3cf889c0c22afd02865d06f6255fcf5b42f0a962523`).
- **Physical Android acceptance (owner confirmed):** The owner physically tested the reader-fix debug APK (`df6e3ea3294cc00cc44945225b3c91a50b15ef6669d8c8c84862556447fd685d`) and confirmed the application no longer freezes when selecting an ayah. The remaining legacy audio-provider availability issue is known and deferred until the future Quran audio redesign.
- **Previously accepted items:** The improved Android splash screen and Android notification/lock-screen media artwork remain approved (re-verified on API 31 with `ARTWORK_CHECK=1`).

## Priority 2 · Approved UI/UX Implementation & Live Audit Tracker (COMPLETE — checkpointed on `origin/v2`)

**Scope:** Implemented the initial 18 owner-approved UI/UX audit findings (`UI-001`, `UI-002`, `UI-003`, `UI-005`, `UI-007`, `UI-008`, `UI-009`, `UI-010`, `UI-011`, `UI-013`, `UI-014`, `UI-016`, `UI-017`, `UI-018`, `UI-019`, `UI-020`, `UI-021`, `UI-022`) and all 4 authorized functional defects (`BUG-001`, `BUG-002`, `BUG-003`, `BUG-004`) from audit baseline `30ca6f50db753296bcc7c672ea04603df5febd76`. The remaining four proposals (`UI-004`, `UI-006`, `UI-012`, `UI-015`) were subsequently approved with revised specifications and completed under Priority 3 below.

**Commit ledger on `v2` (Batches A–D+):**
- `41c0b2ad93bf21b9f7454bf39d7b698319b14d13` — Batch A: centralized popover dismissal (`BUG-001`), `#restore-reading` ID (`BUG-002`), legacy hardcoded CSS neutralization (`BUG-003`), Expanded Player favorite sync (`BUG-004`), Mutashabihat dark/light theme & Arabic heading (`UI-001`), Expanded Player contrast/sliders/landscape layout (`UI-002`).
- `f7c205ac27601e713599a5c61d8c4b9c55bdb3c2` — Batch B: compact flexible headers (`UI-010`), unified Settings & 3-option segmented theme selector (`UI-013`), `>=44px` web / `>=48dp` native touch targets (`UI-014`), Android status/navigation bar theme sync & high-contrast `currentColor` Home icon (`UI-017`), balanced footer omitting empty column (`UI-018`), dialog-level focus + opener restoration & rounded circular focus rings (`UI-021`).
- `6f754a9b349c105f995efa1c3a27ac89424da788` — Batch C: reduced mobile/landscape chrome (`UI-003`), centered 760px single-row Mushaf toolbar with viewport-bounded popovers (`UI-005`), 2+1 Mushaf saved-reading action grid (`UI-007`), OS `WindowInsetsCompat.Type.ime()` Android soft-keyboard hiding of bottom nav & compact player without interrupting playback (`UI-008`), uniform 44px Search segmented controls (`UI-009`), symmetrical RTL pagination & Arabic-Indic digits (`UI-016`), compact Search result cards (`UI-022`).
- `bb8b5b6e61ec7affef1911a0170f6289df4691f8` — Batch D: compact Radio Detail hero & 28px tag pills bringing Play/Volume/Like/Share above the fold (`UI-011`), single-line mobile Homepage hero CTA (`UI-019`), compact bordered inline Radio sort select (`UI-020`).
- `05735fc51b0e1bc47b272a0bb74867f98c1a381b` — Batch D+ hardening: immutable per-open sequence token guards on `Similar` and `ExpandedPlayer` modals preventing an async `dialog.close()` -> immediate reopen race exposed by Android Back testing.

**Verification (commit `05735fc51b0e1bc47b272a0bb74867f98c1a381b`):**
- Frontend neutral & unit: `npm run check` (0 errors/warnings), `npm test` (9/9 PASS), `npm run build`, `npm run test:pwa`, `WEB_LOCKS=1 npm run test:pwa` — all PASS.
- Private real-content web: `WEB_LOCKS=1 ORACLE_FILE=... npm run test:pwa` (340 oracles, 163 station routes), `tests/parity.mjs`, `tests/readiness.mjs`, `tests/private-ui.mjs` (0 overflows, 0 browser errors), and `tests/corpus-pages.mjs` (604 pages, 6,236 verses, 114 surah headings, 340 offline ordered comparisons) — all PASS.
- 10-viewport × 6-route × 2-theme steady-state web audit (120 runs) + interactive modal checks: 0 horizontal overflows, 0 genuine steady-state WCAG contrast failures, 0 undersized (`<44px`) touch targets on Home, Mushaf, Search, Radio Detail, Settings, and Mutashabihat; `BUG-001`..`BUG-004` all verified PASS.
- Private debug APK (built via isolated `frontend/android-toolchain/build-debug.sh`, APK signature v1/v2 verified): 18,067,749 bytes, SHA-256 `cfb4c06e06013c8645c7d1169700b616ebb482bd34b78ce445eb8c12a641098a` (path and preview/report URLs in gitignored `HANDOFF.local.md`).
- API 31 emulator (`emulator-5594`, WebView 91) full suite (`--fresh`, `ARTWORK_CHECK=1`, `CHECK_PUBLIC_MEDIA=1`, `FOCUS_PROBE=1`, `LOCKSCREEN_CHECK=1`, 604 pages + 340 oracles): **9/9 PASS** (`offlineFirstMs: 67`, `onlineFirstMs: 322`, `rapidMs: 384`, `surahMs: 199`, `resumeMs: 174`, `radioToAyahMs: 202`). Android UI audit verified Gboard IME hiding/restoring nav & player while playback stays active, synced light/dark status bars, high-contrast dark Home icon, +188dp Mushaf portrait reading space, and landscape Mushaf visibility.
- Backend tests UNRUN (no backend files modified). Original database SHA-256 unchanged (`2e2eb2d1392b9d3ac7b7b3cf889c0c22afd02865d06f6255fcf5b42f0a962523`).

## Priority 3 · Final Responsive UI/UX Polish (`UI-006`, `UI-012`, `UI-004`, `UI-015` — COMPLETE & Closed)

**Milestone closure status:**
- **UI/UX implementation milestone:** **COMPLETE** (all 22/22 audit findings implemented and all 4/4 authorized functional bugs resolved).
- **Owner approval:** **Accepted for milestone closure and continued development** (explicitly authorized for GitHub checkpoint push to `origin/v2` only).
- **Automated verification:** Preserved as recorded below (web/PWA + Android API 31 emulator PASS; backend tests UNRUN since no backend files changed).
- **Outstanding physical-device and accessibility qualification:** **OPEN** (physical Android OEM keyboards/notches/edge-to-edge/touch ergonomics, physical iOS Safari/PWA, and live TalkBack/VoiceOver/NVDA screen-reader audits remain untested).
- **Public-release qualification:** **NOT APPROVED** (do not merge into `main`, deploy, or create a production release).

**Scope:** Implemented all four remaining previously deferred findings according to the owner's revised approved specifications (superseding the original audit mockups where revised), preserving all 18 prior UI/UX improvements and 4 functional bug fixes.

**Additional commits on `v2` (Batches E–G+):**
- `db14ada04d7af99ef4a9fe08bf2fde94315f1e20` — Batch E (`UI-006`): compact persistent audio player (62px mobile/Android, 68px desktop, 58px landscape), station artwork / Quran book icon / theme-adaptive Fathaker brand fallback, clickable artwork+title expand area with chevron cue, direct 44×44px Play/Pause and Close/Stop buttons (removing 2-tap options popover), distinct live radio vs recorded recitation status with semantic error styling, desktop Volume & Expand buttons, `body:has(#bottom-player)` layout clearance for main content and footer/social links, visible on Radio Detail, and hidden during Android IME while playback continues.
- `e22fec60d9e3bd0a0929cf38120f5a16597bfcc5` — Batch F (`UI-012`, `UI-004`): natural-height denser radio station cards (172px desktop / 153px mobile web / 152dp Android, 52/48px artwork, full untruncated titles on desktop/tablet, 3-line readable wrap on constrained mobile including the 92-char longest station, 44×44px Share/Like/Play action row); responsive Radio Categories & Tags filter switching between a viewport-bounded scrollable desktop/tablet popover (`480×480px`) and native `<dialog class="category-sheet">` modal bottom sheet on mobile/PWA/landscape/Android with separated `التصنيفات` (9) & `الوسوم` (21), 44px chips, non-overlapping trigger chip, single-tap filtering, safe-area padding, and Escape/backdrop/Android Back dismissal with focus restoration.
- `e59ab79267dcddf17ae2ee22c1f25fc92428200e` — Batch G (`UI-015`): byte-faithful Quran text preserved untouched; post-verse `.mushaf-ayah-marker` and separate compact `.mushaf-similar-btn` grouped inside nowrap `.mushaf-verse-end-group` (preventing orphan line breaks); bulky 48×48px gray Mutashabihat button replaced with subtle 24×24px warm-terracotta badge inside a 34×34px non-overlapping inline hit area with `stopPropagation()` interaction isolation.
- `d3ef3489c68320fc237f294e0416bd31fdcbea27` — Batch G+ (visual-inspection polish): mathematically centered 8-pointed Islamic geometric SVG mask rosette for `.mushaf-ayah-marker` (eliminating `Amiri Quran` `۝` ascender offset so 1-, 2-, and 3-digit Arabic-Indic numbers center identically on Chromium and Android WebView 91); rounded pill `:focus-visible` ring extended to `.ds-chip`, `.ds-button`, `.mushaf-similar-btn`, and `.ds-player-main` (eliminating square focus outlines on WebView 91).

**Verification (commit `d3ef3489c68320fc237f294e0416bd31fdcbea27`):**
- Frontend neutral & unit: `npm run check` (0 errors/warnings), `npm test` (9/9 PASS), `npm run build`, `npm run test:pwa`, `WEB_LOCKS=1 npm run test:pwa` — all PASS.
- Private real-content web: `tests/private-ui.mjs` (`stations: 163, phraseGroups: 3, readerPage: 308, overflows: 0, browserErrors: []`), `tests/parity.mjs`, `tests/readiness.mjs`, plus `WEB_LOCKS=1 ORACLE_FILE=... npm run test:pwa` (340 oracles, 163 station routes) & `tests/corpus-pages.mjs` (604 pages, 6,236 verses, 114 surah headings, 340 offline ordered comparisons) — all PASS.
- 10-viewport × 6-route × 2-theme web audit (`web_after.json`, 120 runs) + interactive modal/sheet/player/Mushaf checks: **0 horizontal overflows**, **0 steady-state WCAG contrast failures**, **0 undersized (`<44px`) touch targets across ALL 6 routes** (`home`, `mushaf`, `search`, `radio`, `radio-detail`, `settings`); footer & all 5 social links clear both fixed mobile nav and active 62px compact player (`footerBottom=656 <= playerTop=670`); `UI-015` 0 overlaps on Page 2 & Page 604 with verified tap isolation (`similarDidNotTriggerAudio=true`, `verseDidNotOpenDialog=true`, `immediateReopenOk=true`).
- Private debug APK (built via isolated `frontend/android-toolchain/build-debug.sh`, APK signature v1/v2 verified): `18,073,564` bytes, SHA-256 `edaf69ce88c935d73b007942fe17b333f250b8d32cdbefac8ae111a4222501b0` (path and loopback preview/tracker URLs in gitignored `HANDOFF.local.md`; prior `polish/`, `reader-fix/`, and `ui-impl/` APKs preserved intact).
- API 31 emulator (`emulator-5594`, WebView 91) full suite (`--fresh`, `ARTWORK_CHECK=1`, `CHECK_PUBLIC_MEDIA=1`, `FOCUS_PROBE=1`, `LOCKSCREEN_CHECK=1`, 340 oracles): **9/9 PASS** (`offlineFirstMs: 222`, `onlineFirstMs: 350`, `rapidMs: 223`, `surahMs: 201`, `resumeMs: 190`, `radioToAyahMs: 444`). Android UI audit (`android_after.json`) verified 62dp compact player, 152dp compact cards, 360×578dp CategorySheet with Android Back dismissal + focus restoration, 34dp centered geometric ayah rosette + 24dp Mutashabihat pill with 0 overlaps, and Gboard IME hiding/restoring nav & compact player without interrupting Media3 playback.
- Live interactive implementation tracker updated for milestone closure (all 22/22 Three-Way Visual Comparisons preserved with Revised Approved Specs for `UI-004`, `UI-006`, `UI-012`, `UI-015`; automated partial verification and open physical/accessibility/public-release gates preserved accurately).
- Backend tests UNRUN (no backend files modified). Original database SHA-256 unchanged (`2e2eb2d1392b9d3ac7b7b3cf889c0c22afd02865d06f6255fcf5b42f0a962523`).

## Priority 8 · Quran Core Engine — Phase 5 Immutable Offline Content Delivery (COMPLETE & Closed — Owner-Accepted for Continued Private Development)

**Status:** **COMPLETE & CLOSED** — **owner-tested and accepted for continued private development** (checkpointed on `origin/v2` above `d369ffaef6235c139a893e238aedd966e965998a`; **NOT merged into `main`**, **NOT publicly deployed**, **public release NOT authorized**; Phase 6 has NOT started). See [Quran Core Phase 5 Offline Delivery](docs/v2/quran-core-phase5.md).

**Implemented in Phase 5 (`shared/contracts/v2/`, `backend/quran_core/`, `frontend/src/lib/v2/`, `frontend/private-offline-harness/`):**
- **Schema-V2 Shared Contracts (`shared/contracts/v2/` + `frontend/scripts/prepare.mjs`):** 10 JSON Schema Draft 2020-12 contracts (`manifest`, `channel`, `quran-core`, `quran-script`, `mushaf-layout`, `quran-search`, `mutashabihat`, `render-profiles`, `radio-catalog`, `source-attribution`) driving backend validation and generated frontend TypeScript types + standalone AJV validators (`contracts.v2.generated.ts`, `validate.v2.generated.js`, `validate.v2.generated.d.ts`) while keeping schema-v1 contracts 100% untouched.
- **Deterministic Publisher & Font WOFF2 Optimization (`services/publisher.py`, `services/font_optimization.py`, `publish_quran_content_release`):** Zero new Django migrations (all 34 `quran_core` models & all 34 prior migrations byte-identical). Losslessly repackages `DigitalKhattV2.otf` (`521,832 B` / `509.60 KiB`) → `DigitalKhattV2.woff2` (`218,604 B` / `213.48 KiB`, `−303,228 B` / **`−58.11%` stored font size**; `fontTools 4.69.1` + `brotli 1.2.1`) with 100% byte-identical decompressed SFNT tables (`CFF2`, `GSUB`, `GPOS`, `GDEF`, `OS/2`, `cmap`, `name` [SIL OFL 1.1 & copyright], `post`, `hmtx`, 1,219 glyphs), registering coexisting `font-digital-khatt-v2@2025.12.09-woff2` and `madani-1421h-dk-v2@2026.12.10-v2-woff2` while preserving OTF & v1 profiles untouched. Note: while WOFF2 cuts stored Cache Storage font bytes by 58.11% and Gzip-9 transfer by `59,415 B`, aggregate Brotli-11 transfer size is nearly identical to OTF (`1,333,565 B` vs `1,333,513 B`, `+52 B`). Publishes strictly from frozen `ContentRelease` pins (`resolve_release_inputs`), produces byte-identical canonical manifests & packs across repeat runs (`7c104235…`), enforces fail-closed `public_eligible` gates (`16` violations on live DB for the 11 `licence: null` QUL datasets, while preserving resource-specific clearances: Surah & Juz header fonts are **CC BY 4.0 with attribution**, `UthmanicHafs_V22.woff2` is KFGQPC EULA byte-unmodified, `DigitalKhattV2.woff2` is SIL OFL 1.1), refuses Git output paths and silent overwrites, and cleanly isolates `private_development`.
- **Resilient V2 Storage, Installer, Offline `MushafDataProvider` & Search Worker (`frontend/src/lib/v2/`):** Versioned `fathaker-library-v2` IndexedDB (`packs`, `releases`, `indexes`, `meta`, isolated user-owned `personal`) + `fathaker-v2-assets` Cache Storage (zero double-storage of JSON packs or fonts), Web Crypto decoded SHA-256 verification, strict `clientMode: "production"` rejection of private manifests (zero query-param bypass), 17-state resilient installer with bounded retry & pack-level resume, Web Locks + BroadcastChannel + IDB strict-transaction fallback, atomic updates reusing unchanged content-addressed packs, verified rollback, `createOfflineMushafDataProvider` (`kind: "offline-indexeddb"`) plugged directly into the approved Svelte 5 `MushafReader.svelte`, and schema-v2 offline search Web Worker (`norm-v1` default, opt-in `norm-v2`, `legacy_compat`, 1421H page filters, divisions, Mutashabihat phrases).
- **Private Offline Integration Preview (`frontend/private-offline-harness/`, `scripts/sw-v2.js`, `scripts/build-offline-preview.mjs`, `scripts/serve-offline-preview.mjs`):** Live at `http://127.0.0.1:4197/` (transient systemd user unit `fathaker-p5-offline-preview.service` — recreate with `systemd-run` or run standalone after a full reboot; ports `4195` & `4196` preserved untouched; existing 5 public routes under `frontend/src/routes/` untouched).

**Phase 5 commits on `v2` (from base `d369ffaef6235c139a893e238aedd966e965998a`, pushed to `origin/v2`):**
- `dc618af` — `feat(contracts,quran_core): add schema-v2 offline contracts, font WOFF2 optimizer, and deterministic content publisher`
- `3d9727b` — `feat(frontend): implement schema-v2 integrity, IndexedDB storage, resilient installer, offline MushafDataProvider, and search worker`
- `86ffdb8` — `feat(frontend): add isolated Phase 5 private offline preview harness, verified sw-v2, and real-offline qualification suite`
- `528073b` — `docs(v2): document Quran Core Phase 5 offline delivery and update handoff`
- Closing checkpoint commit — Phase 5 closure review, IEC unit & baseline accuracy reconciliation, resource-specific rights precision, and Phase 6 handoff (resolve exact SHA with `git rev-parse HEAD`).

**Phase 5 Verification Summary (IEC binary units: `1 KiB = 1,024 B`, `1 MiB = 1,048,576 B`):**
- **Backend:** `manage.py check`, `makemigrations --check --dry-run` (0 new migrations), `collectstatic`, `tools/test_export.py` PASS; **126/126 PASS** on disposable SQLite (`28.70 s`) and **126/126 PASS** on disposable PostgreSQL 17 (`35.50 s`); legacy exporter SHA-256 `44121473…9731` byte-identical.
- **Frontend & Full-Corpus Oracles:** `npm run check` (0 errors/warnings), `npm test` (**18/18 PASS**), `npm run build` PASS, existing v1 `npm run test:pwa` & `WEB_LOCKS=1 npm run test:pwa` PASS; full-corpus offline packs verified **604/604** 1421H pages, **296/296** canonical text search cases, **43/43** historical legacy page scenarios (37 identical + 6 expected 1421H shifts), and Phrase #50 (`1/1` private_preview, `0/1` fail-closed public_eligible).
- **Size Metrics (Distinguished Across Layers vs `1,225,450 B` Phase 0 Brotli Research Baseline):**
  - **Decoded content (`R1` WOFF2 + private Mutashabihat):** `9,079,651 B` (`8.66 MiB`); approved-empty Mutashabihat (`405 B` raw / `228 B` br): `8,411,721 B` (`8.02 MiB`).
  - **Compressed transfer:** `1,333,565 B` (`1.27 MiB`) Brotli-11 payload (**`+8.82%`** vs `1,225,450 B` baseline) / `1,337,226 B` (`1.28 MiB`) actual HTTP wire (**`+9.12%`**); approved-empty Brotli-11: `1,277,143 B` (`1.22 MiB`, **`+4.22%`**); app shell (`45` files): `1,155,359 B` (`1.10 MiB`) raw / `462,627 B` (`451.78 KiB`) wire.
  - **Estimated browser storage usage (`navigator.storage.estimate()`):** `5,231,909 B` (`4.99 MiB`, vs 8–10 MiB Phase 0 estimate).
- **Real-Browser Offline Qualification (`tests/v2-offline-browser.mjs`, 8/8 PASS):** Cold online auto-install (`859.4 ms`), `context.setOffline(true)` reload + unvisited Arabic/Unicode routes (`/مصحف`, `/بحث`, `/إذاعات`, `/المصادر`, `/المكتبة`), full **604/604 offline pages on `DigitalKhattV2.woff2`** (`0.00 px` max delta vs OTF across 61 lines, `0` overflows, warm nav P50 `25.41 ms`), offline Web Worker search (P50 `1.6 ms` / P95 `9.0 ms`), atomic `R1→R2` update reusing **8/10 unchanged packs (`9,016,883 B` / `8.60 MiB` decoded)** and downloading only `62,780 B` (`61.31 KiB`) decoded / `7,564 B` (`7.39 KiB`) br, offline rollback `R2→R1` (`33.5 ms`) with personal data preserved, 6 controlled fault-recovery checks (incl. simulated `QuotaExceededError` & manual cache deletion), throttled/interrupted network-drop resume (`5` packs reused), dual-tab Web Locks ON & OFF, and real **`SIGKILL` after completed install + dead-server** cold starts (`262.6 / 259.1 / 239.1 ms`, median `259.12 ms`).
- **Protected Artifacts Verified Unchanged:** Original `db.sqlite3` (`2e2eb2d1…`), `qul-bundle.zip` (`1693551e…`), Phase 4 review archive (`e5eef7e2…`), all 34 prior migrations, and `main` (`fc5c3b3a…`).

**Next Phase Scope — Phase 6: Final Integration & Qualification (READY — NOT started; awaiting separate owner authorization):**
A new agent resuming Phase 6 should start from `origin/v2`, read `docs/v2/quran-core-phase5.md` and `HANDOFF.local.md`, and explicitly address these 10 deferred Phase 6 acceptance gates before any public rollout:
1. **Manifest & channel authenticity:** Detached Ed25519 manifest/channel signing, pinned client public key(s), anti-replay/rollback policy, and publisher key-rotation/revocation runbook.
2. **Embedded Capacitor WebView & physical mobile qualification:** Android emulator, embedded Capacitor WebView APK, physical Android, physical iOS Safari/WebKit, and live screen-reader (TalkBack/VoiceOver/NVDA) verification on schema-v2 packs.
3. **Existing v1 user-data migration:** Preserve and migrate v1 favorites, bookmarks, reading positions, preferences, and downloaded audio / offline audio metadata into schema-v2 cleanly.
4. **Application-shell & content-release compatibility:** Coherent cutover of public SvelteKit routes, static Arabic SEO pages, sitemap, redirects, compatible app shell, and safe pinning/upgrade paths for older installed clients.
5. **Cross-tab release consistency & garbage-collection safety:** Pin live reader/search tabs to one immutable release across concurrent activations and verify lease-expiry GC safety.
6. **Actual storage eviction & incomplete-install interruption recovery:** Real OS/browser storage-pressure eviction tests and **abrupt `SIGKILL` during an incomplete installation** (mid-IDB write and between Cache Storage write and IDB activation — UNRUN in Phase 5).
7. **QUL redistribution clearance & font/audio rights:** Written QUL clearance for the 11 `licence: null` datasets (Surah/Juz header fonts are already CC BY 4.0 with attribution; confirm upstream Digital Khatt `OFL.txt`; preserve KFGQPC `UthmanicHafs_V22` unmodified; keep QPC V2 private-only; verify legacy audio rights).
8. **Mutashabihat scholarly approval:** Independent scholarly approval for the `814` Mutashabihat phrase groups (currently `0/814` approved; public mode fails closed to `empty_pending_scholarly_approval`).
9. **PostgreSQL DB-level immutability & restricted roles:** Enforce locked-release and canonical-corpus immutability at the PostgreSQL layer (triggers/constraints + restricted roles) beyond Django ORM guards.
10. **Capacitor CLI `tar` security audit:** Audit and resolve the Capacitor CLI `tar` build-dependency advisory prior to public Android builds.
Do NOT begin Phase 6, merge into `main`, or deploy publicly until separately authorized by the owner.

## Priority 7 · Quran Core Engine — Phase 4 New Mushaf Reader & Rendering Engine (COMPLETE & Closed — Accepted for Continued Private Development)

**Status:** **COMPLETE & CLOSED** — **owner-accepted for continued private development** (checkpointed on `origin/v2` above `8b9e69af4cb37fe413402677ec3c9ad883024277`; **NOT publicly deployed**, **NOT merged into `main`**, **public release NOT authorized**; Phase 5 has NOT started). See [Quran Core Phase 4 Mushaf Reader](docs/v2/quran-core-phase4.md).

**Implemented & Finalized in Phase 4 (`backend/quran_core/` + `frontend/src/lib/mushaf/` + `frontend/private-harness/`):**
- **7 New Additive Models (34 total `quran_core` models; additive migration `0006_phase4_mushaf_layout_and_profiles.py`):** `MushafEdition` (`madani-1421h-15lines`, exclusive 1421H 604p/15 nominal lines), `MushafLayoutVersion` (deduplicated shared layout across row-identical Digital Khatt & QPC V2 QUL DBs via M2M `equivalent_source_versions`), `MushafPage` (`604` pages), `MushafLine` (`9,046` exact source lines = `8,820` ayah [`30` centered] + `114` surah_name + `112` basmallah, preserving raw source evidence & empty-string normalizations), `RenderProfile` (3 profiles: `madani-1421h-dk-v2`, `flexible-unicode-qpc-hafs` with `layout_version=NULL`, and `madani-1421h-qpc-v2-research` private-only), `ContentReleaseMushafLayout`, and `ContentReleaseRenderProfile` (extending locked-release ORM/queryset guards and `AssetPack`/`AssetFile` cascade protection). All 33 prior migration files remain byte-identical.
- **Backend Services, Admin & Commands:** `services/mushaf_layout.py` (deterministic transactional 1421H importer with DK == QPC V2 deduplication proof, exhaustive 604-page / 9,046-line / 83,668-token validator preserving Rub 106 @ `15:49` Page 264, deterministic query & navigation services, RenderProfile compatibility guards), `services/mushaf_search.py` (canonical 1421H page search + independent 604-page oracle + 43 historical legacy page scenario audit + 5 separated search suites), `services/mushaf_preview_data.py` (typed Reader Data Contract defaulting fail-closed to `public_eligible`), Django Admin for all 7 models (6–9 bounded queries), and 5 commands (`import_mushaf_layout`, `validate_mushaf_layout`, `register_mushaf_render_profiles`, `verify_mushaf_page_search`, `build_mushaf_preview_data`), all enforcing `assert_disposable_database()`.
- **Reusable Svelte 5 / TypeScript Reader Engine (`frontend/src/lib/mushaf/`):** `types.ts`, `engine.ts`, `fonts.ts`, `provider.ts` (`HttpMushafDataProvider` + zero-network `MemoryMushafDataProvider`), `mushaf.css`, `MushafSurahHeader.svelte` (owner-approved `madani_cartouche_font` default: lightweight inline 1421H Madani geometric cartouche + CC BY 4.0 `header-surah-name.woff2` [`62,672 B`] for Surahs 2–114 + vocalized `سُورَةُ الفَاتِحَةِ` in already-loaded `UthmanicHafs_V22.woff2` [`+0 B`] for Surah 1; temporary dev comparison selector and unused 113-file SVG pack removed from reader; historical comparison evidence preserved privately; `QCF_SurahHeader_COLOR-Regular` permanently excluded), `MushafPrintedPage.svelte` (Advanced Digital Khatt V2 with `basm=1`, safe `jalt` measuring **16.76%** average gap reduction across 8,790 justified lines, zero `shr1/shrr`, zero WASM; plus private QPC V2 comparison renderer with strict page-font matching & Unicode copy isolation; explicit font-loading/failure safe fallback), `MushafFlexibleReader.svelte`, `MushafNavBar.svelte` (RTL controls + native `<dialog>` Division Navigator), `MushafInspectorPanel.svelte` (canonical token identity, side-by-side scripts, Unicode ayah & contiguous word-range copy, overlapping Mutashabihat phrase switching, quarantined diagnostics, Phase 6 adapter callbacks), and `MushafReader.svelte`.
- **Isolated Private Preview Harness (`frontend/private-harness/` + `frontend/scripts/serve-mushaf-preview.mjs`):** Standalone Vite build refusing to output inside Git; zero presence in `frontend/src/routes/` (existing 5 public routes including `frontend/src/routes/verses/mushaf/+page.svelte` remain 100% untouched). Live loopback URLs & portable archive indexed in gitignored `HANDOFF.local.md`.

**Phase 4 commits on `v2` (from base `8b9e69af4cb37fe413402677ec3c9ad883024277`):**
- `5ee64f1` — `feat(quran_core): implement Phase 4 Mushaf layout models, importer, validator, page search, render profiles, and release pinning`
- `37fb47e` — `fix(quran_core): align 43 legacy page-query oracle evaluation and validate_mushaf_layout flag`
- `587aa56` — `feat(frontend): implement Phase 4 reusable Mushaf reader engine, flexible mode, and isolated preview harness`
- `10cb037` — `docs(v2): document Quran Core Phase 4 Mushaf reader and update handoff`
- `4e653f8` — `feat(frontend): add dev-only Surah heading comparison selector and 1421H Madani cartouche option`
- `3b0fe34` — `feat(frontend): promote approved Madani cartouche Surah heading default and remove dev selector`
- Final closure documentation commit — reconciled asset inventory, closed `docs/v2/quran-core-phase4.md`, and Phase 5 handoff (resolve with `git rev-parse HEAD`).

**Final Phase 4 Closure Verification Summary:**
- Backend: **119/119 PASS** on disposable SQLite (final closure run `28.44 s`) and **119/119 PASS** on disposable PostgreSQL 17 (`35.73 s`); `manage.py check`, `makemigrations --check --dry-run`, `tools/test_export.py` PASS; SQLite == PG17 `layout_content_sha256`, `oracle_sha256`, and `profile_sha256` 100% identical; `6,236` ayahs / `83,668` tokens / `251,004` script representations / `18,708` audio links / legacy exporter SHA-256 (`44121473...9731`) preserved; release rehearsal `R1` / restorative `R2` / rollback PASS.
- Search suites (reported separately): Canonical 1421H page search **604/604 PASS** (`54` Surah-transition pages, `0` split ayahs); canonical text search **296/296 PASS**; legacy 340-query oracle **340/340 PASS** (client-worker mirror **340/340**); Mutashabihat private-preview **1/1 PASS**; Mutashabihat public-eligible **0/1 FAIL_CLOSED_EXPECTED**. Re-evaluating the 43 historical legacy page scenarios on 1421H: **37/43** identical, **6/43** expected edition boundary shifts (`533`, `567`, `576`, `584`, `590`, `598`).
- Reconciled Font & Header Assets (SHA-256 verified on disk; zero conversion in Phase 4): `DigitalKhattV2.otf` (`521,832 B`), `UthmanicHafs_V22.woff2` (`106,856 B`), `header-surah-name.woff2` (`62,672 B`), `header-juz.woff2` (`21,320 B`) = **`712,680 B`** required production fonts; private-only `QPC V2` 604 WOFF2 fonts = `97,748,500 B` (`93.22 MiB`); excluded `QCF_SurahHeader_COLOR-Regular.woff2` (`118,424 B`); unused `header-surah-svg.zip` (`368,527 B` zip / `861,027 B` raw).
- `15:7` Digital Khatt visual review: Verified at 62 px (`DigitalKhattV2.otf` joined `81 px` vs `QPC V2 p262.woff2` 2-glyph pair `80 px` vs WBW spaced `107.63 px`); preserved both source representations & canonical 2-token WBW identity (`15:7:1` + `15:7:2`) without mutating Quran text.
- Frontend & Full 604-Page Post-Promotion Qualification: `npm run check` (`0` errors/warnings), `npm test` (**14/14 PASS**), `npm run build` (**PASS**, 5 public routes unchanged), `npm run test:pwa` & `WEB_LOCKS=1 npm run test:pwa` (**PASS**); `mushaf-preview.mjs --full-604`: **PASS** (`604/604` pages, `9,046/9,046` lines, **`114/114`** Madani cartouche Surah headings, **`112/112`** Basmallahs, `83,668/83,668` tokens, `0` console/page/request errors, `0` overflows/wraps/overlaps, `16.76%` measured `jalt` gap reduction, `0.000 px` highlight/selection drift, all 6 required Mutashabihat cases, 7 viewports × Light/Dark, zero-network fixture, font-failure safe fallback, QPC V2 mismatch rejection & Unicode copy isolation, automated a11y PASS).
- Android & Device Matrix: Android API 31 emulator (`Chrome/91.0.4472.114`, sharing Chromium 91 engine with `com.google.android.webview 91.0.4472.114`) **7/7 PASS** on actual Svelte 5 components; embedded Android System WebView APK, production Capacitor APK, physical Android/iOS, and manual TalkBack/VoiceOver/NVDA audits remain **UNRUN**.
- Original `db.sqlite3`, `qul-bundle.zip`, `main`, and all 33 prior migrations verified unchanged.

**Next Phase Scope — Phase 5: Offline Content Delivery (READY — NOT started; awaiting separate owner authorization):**
- Implement immutable `schema: 2` content packs, compact deduplicated Quran datasets, versioned script & 1421H layout packs, compatible font asset packs (evaluating SIL OFL 1.1 RFN rules if converting `DigitalKhattV2.otf` → WOFF2), source attribution metadata, release manifests & cryptographic SHA-256 integrity verification, IndexedDB installation & storage, Service Worker caching, offline `MushafDataProvider`, atomic content activation, interrupted-installation recovery, content updates & rollback, and strict `public_eligible` vs `private_preview` dataset isolation. Do NOT begin Phase 5 until separately authorized.

## Priority 6 · Quran Core Engine — Phase 3 Mutashabihat Reconstruction (COMPLETE & Closed — Accepted for Continued Private Development)

**Status:** **COMPLETE & CLOSED** — **owner-accepted for continued private development** (GitHub checkpoint pushed to `origin/v2` from starting checkpoint `bc010c0ee7982ae9e5c3591ccc9a74ea82546cba`). **Production release is NOT authorized** (do not merge into `main`, deploy, or begin Phase 4 without separate authorization). See [Quran Core Phase 3 Mutashabihat Reconstruction](docs/v2/quran-core-phase3.md).

**Implemented & Hardened in Phase 3 (`backend/quran_core/`):**
- **3 New Additive Models (27 total `quran_core` models, 28 DB tables; additive migrations `0004_phase3_mutashabihat.py` & `0005_phase3_closure_hardening.py`):**
  - `MutashabihatPhrase` (corpus + immutable `SourceVersion` + `external_phrase_id`, source `Ayah` + nullable canonical `source_start_token`/`source_end_token`, immutable original vs effective source range, upstream declared vs derived counters, `review_status` defaulting to `staged`/`needs_review`/`blocked`, `approval_source` defaulting to `unverified` with DB constraints enforcing `verified_upstream` or `local_editorial` on approval, custom permissions `review_mutashabihat`, `approve_mutashabihat`, `verify_upstream_mutashabihat`, `view_private_mutashabihat_preview`).
  - `MutashabihatOccurrence` (phrase + `Ayah` + nullable canonical `start_token`/`end_token` excluding end markers, 5-tier PK-free immutable `stable_occurrence_id` + `raw_duplicate_id` + `effective_range_id` + `editorial_revision_id` + `published_occurrence_id`, explicit `duplicate_quarantined` status isolating exact duplicates from staged/needs_review counts, `approval_source`, partial unique `uq_mut_occ_active_distinct_range`, 4 composite reverse-lookup indexes, custom permissions `review_mutashabihat_occurrence`, `approve_mutashabihat_occurrence`).
  - `ContentReleaseMutashabihat` (freezes exact approved relationships JSON incl. `stable_occurrence_id`, `published_occurrence_id`, `approval_source`, and `pinned_relationship_sha256` inside `ContentRelease.compute_input_manifest()`).
  - Extended `EditorialCorrection` actions (`confirm_source_relationship`, `verify_upstream_approval`, `confirm_source_range`, `defer_review`, `reject_relationship`, `supersede_decision`) and `"superseded"` review state. All 32 prior migration files remain byte-identical.
- **Services, Admin, & Management Commands:**
  - `services/mutashabihat_import.py`: Transactional, idempotent QUL August 2, 2024 importer (`qul-mutashabihat-ul-quran@qul-2024-08-02`) preserving both `phrases.json` & `phrase_verses.json`, raw duplicates (`duplicate_quarantined`), and all anomalies; never auto-approves.
  - `services/mutashabihat_validation.py`: Exhaustive canonical range validator + complete discrepancy reconciliation ledger reporting distinct raw, normalized, valid-on-valid-source (`3,545`), valid-on-blocked-source (`11`), structurally highlightable, private-preview, editorially approved, and public-eligible counts.
  - `services/mutashabihat_editorial.py`: Requires authenticated, active Django `reviewer_user` holding explicit Django permissions (rejecting anonymous/inactive/string-only/unprivileged/bot callers); distinguishes `verified_upstream` (`record_verified_upstream_approval()` requiring authoritative evidence and refusing bare QUL-export claims) vs `local_editorial` vs `unverified`; explicitly notes authentication != scholarly qualification.
  - `services/mutashabihat_queries.py`: Fail-closed default `visibility="public_eligible"` across all query & highlight services; `private_preview`/`all_raw` strictly gated by `assert_visibility_authorized()` & `resolve_public_api_visibility()`; blocked source ranges set `source_highlight_blocked=True` (`source_text_raw=None`); occurrences on blocked-source phrases explicitly labeled `belongs_to_blocked_source_phrase=True`.
  - `admin.py` + `mutashabihat_action_confirm.html`: Permission-gated confirmation actions bound strictly to `request.user` (HTTP 403 on unauthorized POST; spoofed form fields ignored).
  - 5 management commands (`import_mutashabihat_core`, `validate_mutashabihat_core`, `audit_mutashabihat_core`, `compare_mutashabihat_legacy`, `verify_mutashabihat_search_parity`), all enforcing `assert_disposable_database()`.

**Phase 3 commits on `v2` (from base `bc010c0ee7982ae9e5c3591ccc9a74ea82546cba`):**
- `05b9945` — `feat(quran_core): add Phase 3 Mutashabihat models, release pinning, and additive migration`
- `9d17056` — `feat(quran_core): add Mutashabihat ingestion, validation, editorial workflow, queries, admin, commands, and tests`
- `d1787f0` — `docs(v2): document Quran Core Phase 3 Mutashabihat reconstruction and update handoff`
- Closure hardening & final docs commits — editorial provenance/auth, stable 5-tier occurrence identity, fail-closed preview isolation, `duplicate_quarantined`, Playwright prototype verification, and Phase 4 handoff (resolve with `git rev-parse HEAD`).

**Final Phase 3 Verification Summary:**
- Django regression suite: **109/109 PASS** on disposable SQLite (`25.59 s`) and **109/109 PASS** on disposable PostgreSQL 17 (`29.41 s`) — 55 legacy + 22 Phase 1 + 16 Phase 2 + 16 Phase 3 tests; `manage.py check` PASS; `makemigrations --check --dry-run` PASS; `tools/test_export.py` PASS; frontend `npm run check` (0 errors/warnings) & `npm test` (9/9 PASS). PWA & Android integration tests: **UNRUN** (no production SvelteKit or Android changes).
- Exact full-corpus accounting & cross-DB equivalence (SQLite == PG17): **PASS** (`814` phrases [`693` staged, `116` needs_review, `5` blocked, `0` approved]; `3,558` raw occurrences [`3,424` staged, `132` needs_review, `1` blocked, `1` `duplicate_quarantined`]; `3,556` structurally valid distinct = `3,545` on valid-source phrases + `11` on `5` blocked-source phrases; `438` overlapping-phrase ayahs / `1,623` positions / max depth `5`; `0` approved / `0` public-eligible).
- Legacy 4-way comparison & search oracle parity: **PASS** — reproduces `1,365` highlighted + `2,190` suppressed + `3` invalid legacy source bounds (`Phrase 7138`) = `3,558`; **296/296** canonical text + **1/1** canonical Mutashabihat phrase (`Phrase #50`, `70` ayahs) in `private_preview` (`0/1` in `public_eligible` gated until review) + **43/43** deferred legacy page cases = **340/340** combined & **340/340** client-worker mirror (`search.ts`).
- Playwright E2E report & prototype verification (`http://127.0.0.1:4195/#p3` and `/prototypes/phase3_mutashabihat_canonical_prototype.html`): **PASS** (`0` console/page/request errors; all `6/6` lazy-loaded Admin screenshots verified loaded; all 6 required interactive cases `64:4`, `29:17`, `33:50`, `48:10`, `3:28`, `16:28`, 3-script switching, and review/discrepancy filters verified PASS; 4 prototype screenshots archived).
- Immutable release reproducibility & safety gates: **PASS** — frozen `ContentReleaseMutashabihat` snapshot (`R1` SHA-256 `e99d37bb700f7c1dd4dfb4e9caa55ac0875ea04296fadd13fc2d5bf5523011e5`) invariant on SQLite & PG17; `18,708/18,708` audio links & legacy `export_library.py` output (`SHA-256 441214733ec69d0d0ba23abca9d62f28d212ac79dc74bccbcc81eb45b3f99731`) byte-identical; staging DBs verified free of synthetic approvals/releases/rights clearances; original `db.sqlite3`, `qul-bundle.zip`, `main`, and all 32 prior migrations unchanged. Private interactive report (`http://127.0.0.1:4195/#p3`) and portable review archive indexed in gitignored `HANDOFF.local.md`.

**Next Phase Scope — Phase 4: New Mushaf Reader (NOT started — awaiting separate owner approval):**
- Implement exclusive **1421H Madani 15-line Mushaf edition** with shared verified **604-page / 9,046-line** layout (`MushafEdition`, `MushafLayoutVersion`, `MushafPage`, `MushafLine`, `RenderProfile`), Advanced Digital Khatt V2 renderer, flexible Unicode reading mode, Surah headings & Basmallah rendering, Quran division navigation, word-level & ayah-level interactions, canonical Mutashabihat highlighting, verified Quran text copying, responsive page rendering, visual review of the preserved `15:7` Digital Khatt spacing discrepancy, and new 1421H page-search verification. Preserve QPC V2 strictly as a private research profile until distribution clearance. Do not introduce legacy 1405H page mappings or redirects. Do not begin Phase 4 until separately authorized.

## Priority 5 · Quran Core Engine — Phase 2 Quran Scripts & Search (COMPLETE & Closed — Accepted for Continued Private Development)

**Status:** **COMPLETE & CLOSED** — **owner-accepted for continued private development** (GitHub checkpoint on `origin/v2`, starting checkpoint `fc6e00162b78b8915454311e43e3924fd3bf9a81`). **Production release is NOT authorized** (do not merge into `main`, deploy, or begin Phase 3 without separate authorization). See [Quran Core Phase 2 Scripts & Search](docs/v2/quran-core-phase2.md).

**Implemented in Phase 2 (`backend/quran_core/`):**
- **7 New Additive Models (24 total `quran_core` models, 25 DB tables; additive migrations `0002_phase2_scripts_and_search.py` & `0003_qpc_v2_glyph_encoding_terminology.py`):** `ScriptVariant` (logical `code` + immutable `version`, partial unique `is_active`, explicit `encoding_kind='page_font_glyph'` for QPC V2 Arabic Presentation Forms-A `U+FC41..U+FCFC` enforcing non-copyable/non-searchable semantics by explicit registration rather than PUA codepoint sniffing), `ScriptFontCompatibility` (explicit separation of cmap coverage, encoding compatibility, shaping verification, rendering quality, and redistribution eligibility), `TokenScriptText` (`max_length=64` vs 22-char max measured, cross-corpus validation, byte-faithful storage), `SearchProfileVersion` (versioned algorithms with `norm-v1` recommended default vs `norm-v2` experimental opt-in that never silently auto-activates), `AyahSearchProfile` (derived search-only legacy compatibility + Uthmani fields), `ContentReleaseScriptVariant` (frozen script + compatible-font snapshot pin), and `ContentReleaseSearchProfile` (frozen search profile pin). All 30 prior migration files remain byte-identical.
- **Services & Commands:** `services/scripts.py` (byte-faithful importer preserving `37:130:3`, Digital Khatt V2's 16,388 combining hamzas / 15,615 NFD hamza sequences / `U+034F` CGJ, `uthmani` provenance-only decision without duplicating unused rows, and verbatim `15:7` Digital Khatt ayah-by-ayah vs WBW spacing discrepancy preserved in `RawSourceRecord` for Phase 4 visual review; exhaustive token validator; 6,236-ayah DK ayah-by-ayah audit), `services/fonts.py` (`fontTools` positive + negative matrix across `UthmanicHafs_V22.woff2`, `DigitalKhattV2.otf`, and 604-page `QPC V2` fonts), `services/ayah_text.py` (canonical assembly, explicit glyph copy isolation, explicit fallback), `services/search.py` (legacy-compatible + Uthmani search, explicit `activate_search_profile_version()`, 340-query oracle parity), `services/releases.py` (frozen script/font/search release pinning), and commands `import_quran_scripts`, `build_quran_search_profiles`, `validate_quran_scripts`, `verify_quran_search_parity` (all enforcing `assert_disposable_database()`).
- **Django Admin:** Registered all new models with bounded queries (`5–12` queries on `251,004` `TokenScriptText` rows), `raw_id_fields`, hex codepoint display, and side-by-side script/codepoint comparison panels on `Ayah` and `QuranToken` change views.

**Phase 2 commits on `v2` (from base `fc6e00162b78b8915454311e43e3924fd3bf9a81`):**
- `6cb9f3c` — `feat(quran_core): implement Phase 2 script, font compatibility, and search models and migration`
- `035470c` — `feat(quran_core): add script ingestion, fontTools matrix, ayah assembly, search profiles, commands, admin, and tests`
- `93e4108` — `docs(v2): document Quran Core Phase 2 scripts and search and update handoff`
- `c628cff` — `fix(quran_core): clarify QPC V2 page-font glyph semantics, preserve 15:7 evidence, and guard experimental search activation`
- Closing documentation commit — final Phase 2 closure & Phase 3 handoff (resolve with `git rev-parse HEAD`).

**Final Phase 2 Verification Summary:**
- Django regression suite: **93/93 PASS** on disposable SQLite (`7.69 s`) and **93/93 PASS** on disposable PostgreSQL 17 (`9.62 s`) — 55 legacy + 22 Phase 1 + 16 Phase 2 tests; `manage.py check` PASS; `makemigrations --check --dry-run` PASS; `tools/test_export.py` PASS; frontend `npm run check` (0 errors/warnings) & `npm test` (9/9 PASS).
- Exhaustive script import & validation (SQLite & PG17): **PASS** (`251,004` `TokenScriptText` rows = `83,668 × 3` for `qpc_hafs`, `digital_khatt_v2`, `qpc_v2_glyph`; `100%` byte-for-byte source match; SQLite == PG17 `content_sha256` identical; idempotent repeat import `0` duplicates; `uthmani` provenance retained without duplication; `15:7` DK discrepancy preserved verbatim in `RawSourceRecord`).
- `fontTools` compatibility matrix: **PASS** (3 positive: `qpc_hafs × UthmanicHafs_V22` 0 missing, `digital_khatt_v2 × DigitalKhattV2.otf` 0 missing, `qpc_v2_glyph × 604/604` page fonts 0 missing with `distribution_eligible=False`; 5 negative checks including `qpc_v2_glyph × UthmanicHafs_V22` demonstrating cmap collision != script/font compatibility).
- Accurate search parity accounting (original 340-query oracle preserved intact): **296/296** canonical `AyahSearchProfile` cases (zero legacy table queries) + **44/44** legacy-dependent structural cases (43 retired legacy 1405H `page` cases replaced by exclusive 1421H `MushafPage` in Phase 4 + 1 legacy `phrase` case assigned to Phase 3 Mutashabihat) = **340/340** combined compatibility cases & **340/340** client-worker mirror (`search.ts`) on SQLite clean, SQLite upgraded live DB (live DRF **340/340**), and PostgreSQL 17 (**340/340**).
- Legacy upgrade & safety gates: **PASS** (`18,708/18,708` audio links preserved; legacy `export_library.py` output byte-identical SHA-256 `441214733ec69d0d0ba23abca9d62f28d212ac79dc74bccbcc81eb45b3f99731`; original `db.sqlite3` SHA-256 `2e2eb2d1392b9d3ac7b7b3cf889c0c22afd02865d06f6255fcf5b42f0a962523`, original `qul-bundle.zip` SHA-256 `1693551e0d338a783e0f8b1f01e8fd3b9c11b900e23f224b97ebec685980a9e3`, production `main` `fc5c3b3`, and all 30 prior migrations verified byte-identical). Private interactive report (`http://127.0.0.1:4195/#p2`) and portable Phase 2 review archive indexed in gitignored `HANDOFF.local.md`.

**Next Phase Scope — Phase 3: Mutashabihat Reconstruction (NOT started — awaiting separate authorization):**
- Build on Phase 1's canonical `QuranToken` lattice (`83,668` tokens) and Phase 2's verified `ScriptVariant` / `TokenScriptText` representations, preserving the 13-category upstream discrepancy ledger (`mutashabihat_discrepancy_ledger.json`) and all prior editorial decisions: immutable Mutashabihat source versions, token-anchored `MutashabihatPhrase` & `MutashabihatOccurrence` (default `staged`), exact semantic word-range validation (excluding end markers), multiple occurrences per ayah, overlapping phrase relationships (439 ayahs, max depth 5), reversible `EditorialCorrection` review workflows, deterministic publication eligibility (computed counts, `>= 2` approved distinct occurrences, exact-duplicate deduplication), source-backed highlighting, and legacy-versus-canonical comparison. Do not begin implementation until separately authorized.

## Priority 4 · Quran Core Engine — Phase 1 Foundation (COMPLETE & Closed — Accepted for Continued Private Development)

**Status:** **COMPLETE** and **owner-accepted for continued private development** (checkpointed to `origin/v2`). **Production release is NOT authorized** (do not merge into `main`, deploy, or begin Phase 2 without separate authorization). All **17 foundational Django models** (18 DB tables), additive migration (`quran_core.0001_initial`), safety guards, validation/immutability/release services, bulk/cascade immutability guards, `resolve_release_inputs()`, deterministic QUL importer, management commands, Django Admin, and **22 new automated tests** are implemented and verified on disposable SQLite and disposable PostgreSQL 17. See [Quran Core Phase 1 Foundation](docs/v2/quran-core-phase1.md).

**Implemented in Phase 1 (`backend/quran_core/`):**
- **Models (17 models, 18 tables):** Source provenance & editorial (`SourceResource`, `SourceVersion`, `SourceImportBatch`, `RawSourceRecord`, `EditorialCorrection`), canonical corpus-scoped identity (`QuranCorpus`, `Surah`, `Ayah`, `QuranToken`, `QuranDivision`), asset & immutable publication foundation (`AssetPack`, `AssetFile`, `ContentRelease`, `ContentReleaseSourceVersion`, `ContentReleaseCorrection`, `ContentReleaseAssetPack`, `ReleaseChannel`). Independent surrogate `BigAutoField` PKs, composite corpus-scoped natural keys, `(code, version)` coexistence on `AssetPack`, zero legacy 1405H page column on `Ayah`, and `verses.Audio` reuse via `quran_core_ayah_audio` with zero edits to `verses` or any of the 29 prior migrations.
- **Services & Commands:** `safety.py` (blocks repository `db.sqlite3`, `PRODUCTION=True`, non-local PG), `services/validation.py` (exhaustive cross-table/cross-corpus validator), `services/releases.py` (frozen input manifests, `resolve_release_inputs()` proving live post-publish edits cannot alter resolved inputs, channel & restorative rollback), `services/registry.py` (explicit attribution & 7-class licensing registry; `licence: null` never treated as cleared), `services/importer.py` (deterministic, transactional, idempotent QUL importer preserving `37:130` raw anomaly evidence without whitespace splitting), `services/legacy_compat.py` (deterministic 1-to-1 legacy mapping + 18,708 audio link preservation), and commands `import_quran_foundation`, `validate_quran_core`, `rehearse_legacy_mapping`.
- **Immutability Boundary:** DB DDL enforces all `UNIQUE`/`CHECK`/`PROTECT` FK constraints on SQLite and PostgreSQL 17; custom `QuerySet` managers and model/service/Admin guards block `.save()`, `.delete()`, `.update()`, `.bulk_update()`, M2M `.clear()`/`.remove()`, and pinned-pack cascading `AssetFile` deletes (raw SQL superuser writes remain outside ORM guards and are documented as a Phase 1 boundary).
- **Django Admin:** Registered all foundational models with bounded query counts (`5–7` queries on the 83,668-token corpus), `raw_id_fields`, read-only `RawSourceRecord` / `SourceImportBatch`, and immutability locks on published `ContentRelease` & pinned `AssetPack`s.

**Next Phase Scope (NOT started — awaiting separate authorization):**
- **Phase 2 — Quran Scripts and Search:** `ScriptVariant`, `TokenScriptText` (byte-faithful, preserving Digital Khatt V2 NFD-style hamzas), `AyahSearchProfile`, `fontTools` 0-missing-glyph matrix, and 340/340 existing DRF search oracle parity.
- **Deferred Phases 3–6:** Phase 3 Mutashabihat reconstruction & scholarly adjudication; Phase 4 exclusive 1421H Mushaf reader (`MushafEdition`, `MushafLayoutVersion`, `MushafPage`, `MushafLine`, `RenderProfile`, Advanced Digital Khatt V2); Phase 5 offline `schema: 2` delivery; Phase 6 product integration & device/accessibility qualification.

**Phase 1 commits on `v2` (from base `6659a761a0f4ebd72f931e599b941926a911f5e5`):**
- `44f9cf8` — `feat(quran_core): implement Phase 1 foundation models, constraints, and migration`
- `6553b79` — `feat(quran_core): add validation, release immutability, importer, commands, admin, and tests`
- `b94e06f` — `docs(v2): document Quran Core Phase 1 foundation and update handoff`
- `3140760` — `fix(quran_core): harden bulk/cascade immutability guards and add resolved release input API`
- Closing closure commit — final Phase 1 closure documentation & handoff (resolve with `git rev-parse HEAD`).

**Final Verification Summary:**
- Django regression suite: **77/77 PASS** on disposable SQLite (`5.98 s`) and **77/77 PASS** on disposable PostgreSQL 17 (`7.48 s`) — 55 existing legacy tests + 22 `quran_core` tests; `manage.py check` PASS; `makemigrations --check --dry-run` PASS (0 new migrations required after hardening).
- Full QUL foundation import (SQLite & PostgreSQL 17): **PASS** (`1` corpus, `114` Surahs, `6,236` Ayahs, `83,668` tokens = `77,432` semantic words + `6,236` end markers, `895` divisions = `30` Juz / `60` Hizb / `240` Rub with verified Rub 106 at `15:49` / `7` Manzil / `558` Ruku, `15` Sajdas; `37:130` verbatim anomaly preserved; SQLite/PG 100% equivalent).
- Legacy upgrade rehearsal & compatibility: **PASS** (`114/114` Surahs, `6,236/6,236` Ayahs, `18,708/18,708` Audio associations preserved with `0` duplicated `verses.Audio` rows; legacy `S15V49.the_quarter=105` untouched; `backend/tools/export_library.py` output byte-identical SHA-256 `441214733ec69d0d0ba23abca9d62f28d212ac79dc74bccbcc81eb45b3f99731` before and after upgrade; `tools/test_export.py` PASS; `collectstatic` smoke PASS; frontend `npm run check` & `npm test` 9/9 PASS).
- Remaining blockers (public release **NOT AUTHORIZED**): QUL dataset & QPC V2 font licensing (`licence: null` / `Test Font, KFGQPC`), excluded `QCF_SurahHeader_COLOR-Regular`, legacy audio provider rights, Phase 3 Mutashabihat scholarly review (all 13 discrepancy categories), Capacitor CLI `tar` build security audit, physical Android/iOS qualification, live accessibility audits (TalkBack/VoiceOver/NVDA), and production deployment approval.
- Original `db.sqlite3` SHA-256 (`2e2eb2d1392b9d3ac7b7b3cf889c0c22afd02865d06f6255fcf5b42f0a962523`), original `qul-bundle.zip` SHA-256 (`1693551e0d338a783e0f8b1f01e8fd3b9c11b900e23f224b97ebec685980a9e3`), production `main` (`fc5c3b3aba3b5133faa396701731f66426c08c0b`), and all 29 prior migration files verified byte-identical. Private report (`http://127.0.0.1:4195/#p1`) and portable review archive indexed in gitignored `HANDOFF.local.md`.

## Historical Research Milestone · Quran Core Engine Discovery & Architecture Refinement (COMPLETE)

**Status:** Complete and owner-approved (Option C: Normalized Semantic Quran Core + Immutable Matched Rendering Packs). Private research evidence and interactive report live in the private research workspace (outside Git).

## Architecture and verification

- Django/DRF in `backend/` owns the existing Admin and APIs. `shared/contracts/v1/` defines the offline content contract.
- SvelteKit in `frontend/` builds a static Arabic RTL web/PWA with a service worker, transactional IndexedDB library, separate personal records and local search worker. Current scope is reader, search, Mutashabihat, radio, persistent playback, local favorites, bookmarks, themes and offline installation.
- Capacitor in `frontend/android/` packages the static site and corpus. Native initialization uses app-private assets and verified IndexedDB activation. Media3 owns background playback and the system MediaSession.
- Prior evidence covers 604 pages, 340 ordered search comparisons, 55 Django tests on each database, PWA recovery and Android API 31 offline and media checks. See [qualification](docs/v2/product-readiness.md), [Android debug build and device tests](docs/v2/android-acceptance.md) and [historical handoff](docs/v2/HANDOFF.md). Historical commands can name old worktrees. Use this primary checkout for source paths.

## Local commands

- From `frontend/`, use Node from `.nvmrc`, then `npm ci && npm run check && npm test && npm run build`. Browser checks are `npm run test:pwa` and `WEB_LOCKS=1 npm run test:pwa`.
- From `backend/`, install `requirements.txt` in the local virtualenv. Run `DEBLOYED=0 DATABASE_URL='' SQLITE_PATH=:memory: python manage.py test --noinput` for disposable SQLite. Use a disposable database for development and exports.
- See the ignored `HANDOFF.local.md` for private setup, artifact paths, APK checksum and preview commands. The review preview and gallery use loopback ports 4185 and 4189.

## Release gates

Public-release qualification remains **NOT APPROVED**. Preserved release gates: Capacitor CLI archive-extraction dependency audit, remaining physical Android qualification, live accessibility testing (TalkBack/VoiceOver/NVDA), iOS qualification, legacy Quran recitation provider availability, native queue independence from WebView lifecycle, Mutashabihat data integrity & alignment issues (missing relationships and shifted highlighting ranges), and applicable media and font redistribution rights. Use the existing isolated Android debug builder. Production `main` remains the production line.
