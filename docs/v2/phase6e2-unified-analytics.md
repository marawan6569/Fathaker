# Phase 6E.2 — Unified analytics

**Status:** PHASE 6E.2-R1 — IMPLEMENTED — PENDING INDEPENDENT REVIEW. Nothing is deployed, no Google resource was created, and no event has reached Google.

Usage statistics are optional. They are off in every build that does not ask for them, and in a build that has them nothing starts before the visitor agrees. This document is the contract. Code comments explain the details. The settings in Google Analytics are in the [GA4 blueprint](phase6e2-ga4-blueprint.md), the comparison of Ramadan seasons in [its own guide](phase6e2-ramadan-reporting.md).

| Part | Where |
|---|---|
| Events and their values | `frontend/src/lib/analytics/events.ts`, `search-terms.ts` |
| Consent, `track`, choice of adapter | `frontend/src/lib/analytics/index.ts` |
| Website adapter and its frame | `frontend/src/lib/analytics/web.ts`, `frontend/scripts/analytics-frame.mjs` |
| App-wide events and listening time | `frontend/src/lib/analytics/{observe,listening}.ts` |
| Notice and settings | `frontend/src/lib/ui/Analytics{Notice,Settings}.svelte` |
| Build rules | `frontend/scripts/analytics-config.mjs`, `v2-product-site.mjs`, `android-toolchain/build-debug.sh`, `android/app/build.gradle` |
| Android | `Analytics.java`, `FathakerAnalytics.java`, `ListeningMeter.java`, `PlaybackService.java`, `src/firebase/` |
| Tests | `frontend/tests/v2-analytics-{unit,e2e}.mjs`, `tests/fixtures/listening.json` |

## 1. Decisions

- **One function.** Components call `track(name, params)` and never wait for it. It cannot throw. Only the adapters know Google.
- **One source per platform.** The website uses GA4 through Google's tag. The Android app uses Firebase Analytics natively and never loads the tag. Radio listening is measured by the web page on the website and by the playback service on Android, never by both.
- **Google's tag runs in its own hidden page.** We tested the real tag on the app's page. Even with `send_page_view: false` and a fixed `page_location`, it sent the Arabic search text and the full address with verse and page: "enhanced measurement" is switched on in the live property and reads the address itself. In a frame of our own there is no address, title, link or field to read. The security policy of the app's own pages stays as it was. Removing the frame stops the tag.
- **Native Firebase on Android, without a plugin.** See §8.
- **GA4 is the only analytics platform** (owner decision, R1). No own server, tables, dashboard, warehouse or identifier, no BigQuery, and no link between a person's devices. The radio counters of Phase 6E.1 are a feature of the product and do not depend on any of this.

## 2. Events

A value is one of a fixed list, a whole number with a limit, or the number of a station, Surah or Ayah. There is no kind for free text. An event with an unknown name, parameter or value is dropped as a whole. A test compares this table with the code.

All events need consent. "Class" is **U** for general use, **S** for use of a station, **D** for technical diagnosis. Every event is a key event only if the owner marks it so in GA4.

| Event | When | Parameters | Once per | Class | Use in GA4 |
|---|---|---|---|---|---|
| `page_view` | A page was opened. On Android sent as `screen_view` | `route`: a fixed page name; `app_mode`: browser, installed, android | change of page; not for `?…` or `#…` | U | Standard page and screen reports |
| `app_ready` | At a start, if the visitor had agreed before it | `startup_time`: under_1s, 1_3s, 3_10s, over_10s; `network`: online, offline | start of the app | D | Share of slow and offline starts |
| `library_status` | Analytics is active and the library was looked at: 3 seconds after a start, or when the visitor agrees later | `library`: ready, not_ready | start of the page or app | D | Share of users who can use the app offline |
| `pwa_install` | The browser reports the installation | none | installation | U | Installations of the web app |
| `connection_restored` | The connection returned | `offline_time`: under_1m, 1_10m, 10_60m, over_60m | interruption | D | How long people are offline |
| `radio_open` | A station page was opened | `station_id` | opening, like the public view counter | S | Interest in stations |
| `radio_favorite` | The heart of a station | `station_id`; `change`: added, removed | change | S | Favorites by station |
| `radio_request` | Someone asked for sound | `station_id` | attempt | S | Base for the success rate |
| `radio_play` | Sound started | `station_id`; `wait_time`: under_1s, 1_3s, 3_10s, over_10s | attempt | S | Real starts and waiting time |
| `radio_resume` | Sound again after a pause | `station_id` | resumption | S | Returning listeners |
| `radio_error` | No sound, or sound stopped by itself | `station_id`; `error_type`: offline, missing, source, interrupted | failed attempt | D | Broken stations |
| `radio_listen` | A part of the listening ended | `station_id`; `listen_seconds`: 0–3600; `background_seconds`: 0–3600; `listen_end`: paused, switched, stopped, ended, error, interval, page_closed | part; parts add up | S | Sum of `listen_seconds` by station |
| `mushaf_open` | The Mushaf was opened | `reading_mode`: printed, flexible | opening | U | Use of the reader |
| `surah_open` | A Surah, or an Ayah of it, was chosen in the Mushaf's navigation | `surah_id` | choice; not for pages that show it, page turns, or continuing | U | Surahs opened most |
| `mushaf_mode` | The mode was changed | `reading_mode`: printed, flexible | change | U | Preferred mode |
| `mushaf_immersive` | Full-screen reading by the reader's own choice | `immersive`: entered, exited | change | U | Use of the feature |
| `mushaf_reading` | The Mushaf was left or hidden after at least 5 seconds | `reading_seconds`: 0–3600; `page_turns`: 0, 1, 2_5, 6_20, over_20; `reading_mode`: printed, flexible | visible stretch | U | Reading time |
| `quran_search` | A search found something | `match_mode`: contains, prefix, suffix, exact; `match_style`: default, imlaei, strict_no_tashkeel, broad_hamza; `search_scope`: text, filters, text_and_filters; `results`: 1, 2_10, 11_50, 51_200, over_200; `quran_term`: a name of the list in §6, unlisted, no_text | search; not for "more results" or going back | U | Modes and listed words |
| `quran_search_empty` | A search found nothing | `match_mode`: contains, prefix, suffix, exact; `query_length`: 0, 1_5, 6_15, 16_40, over_40 | search | U | Success rate |
| `search_result_open` | A result was opened in the Mushaf | `surah_id`; `ayah_number`; `selection`: first, further | opening | U | Ayahs opened most; searches that led somewhere |
| `mutashabihat_open` | Similar verses were opened | `open_source`: search, mushaf; `surah_id` | opening | U | Use of the feature |
| `bookmark` | A bookmark | `change`: added, removed | change | U | Use of the feature |
| `ayah_favorite` | A favorite verse | `change`: added, removed | change | U | Use of the feature |
| `library_install` | Download of the offline library | `install_kind`: first, update; `install_result`: started, completed, network, storage, verification, incompatible | step | D | Success rate, reasons for failure |
| `library_action` | A button in the library settings | `library_action`: pause, resume, verify, rollback, apply_update; `action_result`: done, failed | press | D | Repairs and rollbacks |

`station_id` is sent as `station_30`, because GA4 treats plain numbers as measurements. It is the public number of a radio station and not personal data. In the same way a Surah is sent as `surah_002` and an Ayah as `ayah_255`.

**No double counting.** Opening a result is only a `search_result_open`, not also a `surah_open`. Both carry `surah_id`, so one report shows all explicit openings. `search_result_open` with `first` counts a search once, however many results are opened.

**Page names:** `/`, `/radio/`, `/radio/station/`, `/verses/mushaf/`, `/verses/search/`, `/verses/mutashabihat/`, `/library/`, `/sources/`, `/other/`.

**Not tracked:** single page turns, words, volume, scrolling, and recorded recitation. The recitation system of Phase 6E.4 will define its own events.

**Volume.** An hour of radio is about 9 `radio_listen` events. An ordinary visit with a search and a few stations is 10 to 25 events. These are estimates, not measurements.

## 3. Listening time

- Only sound counts. Connecting, buffering, pauses and an interrupted audio focus do not.
- On the website the time is the smaller of clock time and progress of the audio element, so a computer that slept adds nothing.
- On Android the service listens to its own player and uses a clock that runs on in standby. It works with the screen off and after the app was swiped away. It does not influence playback.
- `background_seconds` is the part of `listen_seconds` that was heard while the app was not on the screen: another tab or app, or the screen off. On Android the activity tells the service. It is part of the whole and must not be added to it.
- Parts are reported after 1, 2, 4 and 8 minutes and then every 10, and at a pause, change, stop or error.
- **Known loss:** if the app is killed, everything since the last part is missing: less than half of a short session and at most about 10 minutes of a long one. The same usually holds for closing the browser tab. Chromium drops what a page under a service worker sends while it closes; we measured this. Reported time is therefore a lower limit.
- On Android a station that is chosen without a connection never reaches the service, so it gives no `radio_request` and no `radio_error`.
- When another program takes over the audio on the website, this is reported as `radio_error` with `interrupted`.

## 4. Consent

| State | What happens |
|---|---|
| No answer yet | Nothing is loaded, stored or sent. A notice asks once the library is ready. It is not shown over the Mushaf and blocks nothing. Both answers look the same. |
| Agreed | `library_status` says how the library is now, then collection starts with the next event. Nothing from before is sent: running listening and reading times start again at zero. |
| Refused | As before the answer. Google cookies of the previous website are deleted as well. |
| Changed later, under **المكتبة ← إحصاءات الاستخدام** | The tag is switched off, its frame removed, its cookies deleted. Events that were waiting are lost. All open tabs follow. On Android collection is switched off and `resetAnalyticsData()` is called. |

**The question names what is collected**, including that it can show religious interests. It has a version. Whoever answered an earlier, shorter question is asked again, and until then nothing is collected. The texts are in `Analytics{Notice,Settings}.svelte`.

**The first installation of the library is usually missing.** New visitors are asked when it is ready, and nothing from before is sent. `library_install` with `first` therefore comes only from people who agreed earlier. `library_status` shows how many have it now. It never says that something was installed, and comes once per start, so count its users and not its events. People are asked once the library is ready, so those whose installation fails are underrepresented.

The choice is kept on the device (`fathaker-analytics-consent-2` in the browser storage; on Android also in the app's own settings for the playback service). It is read again for every event. If the browser storage is blocked, the choice lasts for that page only.

What was sent before a withdrawal stays with Google until its retention period ends. The settings say so.

## 5. What is never sent

What someone typed, Quran text, page numbers, the reading position, Ayahs other than an opened search result, the content of bookmarks and favorites, addresses with query or fragment, page titles, the previous page, stream addresses, error messages, tokens, and the queue of the radio counters.

This rests on five layers: the catalog has no free text; a search is only compared with the list of §6, on the device; `page_view` takes a fixed name for the route; the tag runs where it cannot see the app; and on Android a second check accepts only short lowercase names and numbers.

**Processed by Google automatically.** This is not anonymous. It is pseudonymous: there is no name, but the random identifier connects the events of one browser or app, for as long as it exists. An event that holds no identifier itself gets one from the tag or SDK. Truly anonymous are only the sums in the reports.

| | Website | Android |
|---|---|---|
| Identifier | Random client ID in the cookies `_ga` and `_ga_<ID>`, here for 13 months | Random app-instance ID |
| Session | Number and start, first visit, time in front | The same, plus `first_open`, app update, system update, removal |
| Device | Browser, system, screen size, language | Model, system, language, app version |
| Place | Approximate, from the IP address | The same |
| Advertising ID, Google Signals, ad personalization | Off in the configuration, ad consent denied | Off in the manifest, permissions removed, ad consent denied |

The previous page is not sent, so GA4 shows visits to V2 as "Direct". The live property has enhanced measurement and automatic detection of user-provided data switched on. In the frame there is nothing for them to find, but the owner should switch them off for V2 (§10).

## 6. Content that is reported, and why

The owner asked which words, Surahs and Ayahs are used most. We read Google's current policies on 2026-12-23 (§15) and compared each wish with them.

**What the policies say.** We found no rule against such events in plain analytics. There are three limits. Personal data must never be sent, and people type it into search fields. Data that shows sensitive interests, religious belief among them, must not serve interest-based advertising. Google Play wants pseudonymous data declared as well. So these measurements are possible with consent and without advertising. This is our reading, not legal advice.

| Wish | Decision |
|---|---|
| Surahs opened | **Built.** 114 fixed values, only for a choice in the list of Surahs or a result that was opened |
| Ayahs opened from the search | **Built**, as Surah and number of the Ayah. Only from a search result. Two values with at most 114 and 286 steps instead of one with 6,236 |
| Surah of similar verses | **Built.** The Surah, not the Ayah |
| Words and phrases searched | **Built as a short list** of 74 entries, below. Every other search is reported as `unlisted` |
| Searches without a result | **Built.** Mode and rough length, nothing else |
| Searches of names, and any other text | **Not built.** A name in the Quran is also the name of a visitor. This leaves a gap: searches for the prophets' names cannot be ranked |
| Return to reading | **Without an own event.** GA4 counts it from `mushaf_open` ([blueprint](phase6e2-ga4-blueprint.md), G). An own measurement would need the time of the last reading |
| Pages, reading position, bookmarks, favorite Ayahs | **Not built.** They would be a reading diary |
| User properties, audiences, advertising from any of this | **Not built, and not to be set up in GA4 either** |

**The list.** It lives in `search-terms.ts` and needs the owner's approval. It is a choice of common words for product statistics, not a scholarly index. The comparison happens on the device with the search's own spelling rules, for the whole input only. What is sent is the English name on the left. Each entry has to follow three rules:

1. It stands in the verified text. A test checks this against the private release.
2. It is no first name. Many Arabic words are, such as نور, هدى, إيمان, آية and رمضان. Of these only the form with the article is listed, or none.
3. It does not point to someone's own situation: no illness, marriage, divorce, debt or death.

Adding or removing a word is a change of code and of this table. Reports show the English names, so keep this table beside them.

| Name | Searches |
|---|---|
| `allah` | الله |
| `rahman` | الرحمن |
| `rahim` | الرحيم |
| `mercy` | الرحمة |
| `forgiveness` | مغفرة، المغفرة |
| `repentance` | توبة، التوبة |
| `patience` | الصبر، صبر، الصابرين |
| `supplication` | الدعاء |
| `remembrance` | ذكر، الذكر |
| `prayer` | صلاة، الصلاة |
| `zakah` | زكاة، الزكاة |
| `charity` | صدقة، الصدقات |
| `fasting` | صيام، الصيام |
| `hajj` | الحج |
| `quran` | قرآن، القرآن |
| `book` | كتاب، الكتاب |
| `paradise` | الجنة، جنات، الفردوس |
| `fire` | نار، النار، جهنم |
| `resurrection` | القيامة، يوم القيامة |
| `hereafter` | الآخرة |
| `worldly_life` | الدنيا، الحياة الدنيا |
| `reckoning` | حساب، الحساب |
| `balance` | الميزان |
| `light` | النور |
| `guidance` | الهدى |
| `path` | صراط، الصراط، الصراط المستقيم |
| `knowledge` | علم، العلم |
| `wisdom` | الحكمة |
| `heart` | قلب، القلوب |
| `piety` | التقوى، المتقين |
| `faith` | الإيمان |
| `believers` | المؤمنين |
| `islam` | الإسلام |
| `truth` | الحق |
| `justice` | عدل، القسط |
| `righteousness` | البر |
| `good` | خير، الخير |
| `provision` | رزق، الرزق |
| `tranquility` | السكينة |
| `peace` | السلام |
| `victory` | النصر، الفتح |
| `sky` | السماء، السماوات |
| `earth` | الأرض |
| `sun` | الشمس |
| `moon` | القمر |
| `night` | الليل |
| `day` | النهار |
| `dawn` | الفجر |
| `sea` | البحر |
| `mountains` | الجبال |
| `angels` | الملائكة |
| `satan` | الشيطان |
| `parents` | الوالدين، بالوالدين |
| `night_of_decree` | ليلة القدر |
| `month_of_ramadan` | شهر رمضان |
| `phrase_basmala` | بسم الله الرحمن الرحيم |
| `phrase_praise` | الحمد لله، الحمد لله رب العالمين |
| `phrase_you_alone_we_worship` | إياك نعبد وإياك نستعين |
| `phrase_say_he_is_one` | قل هو الله أحد |
| `phrase_no_god_but_he` | لا إله إلا هو |
| `phrase_throne_verse` | الله لا إله إلا هو الحي القيوم |
| `phrase_o_believers` | يا أيها الذين آمنوا |
| `phrase_o_people` | يا أيها الناس |
| `phrase_with_the_patient` | إن الله مع الصابرين |
| `phrase_with_hardship_ease` | إن مع العسر يسرا، فإن مع العسر يسرا |
| `phrase_increase_me_in_knowledge` | رب زدني علما |
| `phrase_remember_me` | فاذكروني أذكركم |
| `phrase_call_upon_me` | ادعوني أستجب لكم |
| `phrase_god_suffices_us` | حسبنا الله ونعم الوكيل |
| `phrase_good_in_this_world` | ربنا آتنا في الدنيا حسنة |
| `phrase_no_soul_burdened` | لا يكلف الله نفسا إلا وسعها |
| `phrase_forgiving_merciful` | غفور رحيم |
| `phrase_able_to_do_all` | على كل شيء قدير |
| `phrase_glory_to_god` | سبحان الله |

## 7. Environments

| `FATHAKER_ANALYTICS` | Where events go | Allowed in |
|---|---|---|
| unset or `off` | Nowhere. The site contains no Google address | every build; the default |
| `debug` | Memory and console (Android: device log) | private development builds |
| `staging` | The staging property | website with its own ID and exact origin; Android as `com.fathaker.app.staging` |
| `production` | `G-6NHQ4PT7XH` or the live Firebase app | production builds; the website only on `https://fathaker.com` and `https://www.fathaker.com` |

`FATHAKER_ANALYTICS_TARGET` is `web` or `android`. Staging websites also need `FATHAKER_ANALYTICS_ID` and `FATHAKER_ANALYTICS_ORIGIN`. Isolation is checked at four points:

1. **Before the build:** missing, unknown or contradictory settings stop it (`ANALYTICS_CONFIG_INVALID`). A private build can never name the live property, and staging can never use its ID or its website.
2. **In the finished site:** its record names the environment. The verifier refuses Google's address outside the frame, the live ID outside a production website, and a frame that differs from the record.
3. **When packaging the app:** the setting is taken from the site, so the two cannot differ. A website build is refused, and so is production in a debug APK. Staging needs `FATHAKER_GOOGLE_SERVICES`, and Gradle refuses a file for another app or one that contains both the staging and the live app.
4. **At run time:** the app and the frame both compare the origin. A copy of the live site on another host stays silent.

**Hosting.** The site refuses to be framed. Only `/analytics/frame.html` needs `X-Frame-Options: SAMEORIGIN` and `frame-ancestors 'self'`. The preview server does this. Firebase Hosting must do the same.

## 8. Android

| | Native Firebase SDK, own thin bridge (chosen) | Google's tag in the WebView | Community plugin `@capacitor-firebase/analytics` |
|---|---|---|---|
| Listening after the app was swiped away | Yes, the service calls it | No, the page is gone | Not documented |
| Google's documented way for apps | Yes | No, WebView events should be passed to the native SDK | Wraps it |
| Capacitor 8 | Independent | Independent | Version 8 is deprecated, the current one needs Capacitor 9 |
| Added code | Three small classes | The website adapter | A package and its updates |

- `firebase-analytics:24.0.0` is only linked in staging and production builds. **The default APK has no new dependency.** The Google Services Gradle plugin is not used: Gradle reads the four values it needs.
- Firebase does not start by itself. It starts after consent, with everything denied by default in the manifest.
- **Added by the SDK itself:** the permission `com.google.android.finsky.permission.BIND_GET_INSTALL_REFERRER_SERVICE`, with which Google Play can tell it where an installation came from, and the components `AppMeasurementReceiver`, `AppMeasurementService` and `AppMeasurementJobService`. Seen in the merged manifest of the trial build. The store disclosures have to cover the install source.
- **Licences:** Firebase's own repository is Apache-2.0 but excludes Analytics from it. The Analytics SDK is under the Android Software Development Kit licence and Google's terms. That is acceptable for a linked SDK, but belongs in the notices of a release. Google's tag is loaded from Google and not part of the site.
- iOS will need a third adapter with the same two functions, `consent` and `log`. Nothing else depends on the platform.

## 9. Without a connection, blocked or broken

- **Website:** Google documents no offline storage for its tag. An event without a connection is dropped. Keeping it would mean a second store of what someone did. Events of the first moments wait in memory for the frame, 20 at most.
- **So the website never reports being offline while it is offline:** `network: offline` and `error_type: offline` can only arrive from Android. `connection_restored` is sent afterwards and works on both.
- **Android:** the SDK stores events and sends them later; Google ignores those older than about three days. After a withdrawal the reset deletes them. This needs checking on a real property (§11).
- **Blocked or broken tag:** the frame is removed and tried again after five minutes at the earliest. The app does not notice.
- The radio counters of Phase 6E.1 have their own queue and work the same with and without analytics.

## 10. Settings in GA4

They are in the [GA4 blueprint](phase6e2-ga4-blueprint.md): 27 custom dimensions, of which 17 are needed at the launch, 3 custom metrics, retention, reports and checks. Nothing in Google Analytics was changed. The page name is not a custom dimension: it is sent as the page title and as the screen name, and GA4 joins the two in "Page title and screen name".

## 11. Phase 6E.3 checklist

Nothing here has been created.

- [ ] A separate Google Cloud and Firebase project for staging, not a second app in the live one. Gradle refuses the latter.
- [ ] A separate GA4 staging property with a web stream and an Android stream for `com.fathaker.app.staging`. A place for iOS later.
- [ ] The settings of the [blueprint](phase6e2-ga4-blueprint.md) in that property, before the first event.
- [ ] Build the website with the staging ID and the exact staging origin. Build the APK with `FATHAKER_GOOGLE_SERVICES`. Keep that file out of Git.
- [ ] Firebase Hosting headers for `/analytics/frame.html` as in §7, and `noindex` for the whole site.
- [ ] Realtime and DebugView: every event of §2 once from the website and once from the app, each parameter filled, no duplicates.
- [ ] Look at the raw requests of the staging site and app for Arabic text and verse numbers.
- [ ] The live property shows no event from staging.
- [ ] Withdraw consent offline on Android and connect again: nothing may arrive.
- [ ] Check that the four Firebase values come from the staging project and that no advertising ID is collected.
- [ ] From Phase 6E.1: route `/radio/api/` and measure `TRUSTED_PROXY_COUNT`, add the Hosting rewrite to `/station-shell.html`.
- [ ] Samsung Galaxy S24 Ultra: an hour of radio with the screen off, with calls and Bluetooth, compared with a stopwatch. Battery use with and without consent.

## 12. Privacy policy and stores

For the release phase. Automated tests do not prove legal compliance; the texts need a legal review.

- [ ] Privacy policy: purpose, consent as the basis, Google as the processor, transfer to other countries, the identifiers of §5, retention, withdrawal, contact.
- [ ] Google's data processing terms accepted in the GA4 account.
- [ ] Google Play Data safety: approximate location, app interactions, in-app search history (the listed words), diagnostics, "device or other IDs" (app-instance ID). Decide on "political or religious beliefs"; Google leaves that to the developer, and declaring it is the careful choice. Collected, optional, for analytics, encrypted in transit, not sold. Answer "no" for the advertising ID only after checking the final manifest.
- [ ] Apple, later: Analytics data in the privacy label, not used for tracking.
- [ ] Whether listening to, searching and reading the Quran can reveal religious belief, which many laws protect specially. This is the main reason why nothing is collected without consent.
- [ ] Children: whether the target audience in the Play Console includes them.

## 13. Cost

| Compressed with gzip | Before 6E.2 | Analytics off | Production website |
|---|---|---|---|
| All JavaScript of the site | 216.8 KB | 223.1 KB | 226.1 KB |
| JavaScript of the radio page | 125.9 KB | 130.4 KB | 133.0 KB |
| Frame | none | none | 1.3 KB, after consent |
| Google's tag, from Google | none | none | 183 KB, after consent |

R1 added about 2.5 KB of this, mostly the list of search terms and the text of the question.

- **Loading**, measured before R1: the radio page in Chromium on a workstation, median of 10: first paint 52 ms in both cases; ready after 391 ms without analytics and 441 ms with it and consent. The tag came from the same machine, so a real network adds its own time, but nothing waits for it.
- **Android, debug APK:** 8,032,525 bytes with analytics off, 8,035,585 with the debug collector. A trial build with Firebase had 10,083,091, so the SDK adds about 2.0 MB before any shrinking.
- **While listening:** one short timer every 15 seconds. It runs only while a station plays. Battery use was not measured.

## 14. Evidence

**R1:** commit `9da8ede0bc883ddd0b9507debb69c907f58f106c`, tree `398755208d266e07dfa3651b91bff4bc19827bf7`, in clean clones on 2026-12-23. Later commits only change documentation.

| Check | Result |
|---|---|
| `npm run check`, `npm test` | pass; 171 passed, 30 of them for analytics |
| `npm run test:analytics-e2e`, stand-in tag | 12 passed |
| The same with Google's real tag, every request answered on this machine | 12 passed |
| Android 12 emulator with WebView 91, debug analytics | pass at the second attempt; the first ended at once, because the emulator had not been started |
| Heard with the screen off and the app swiped away | 61 seconds, 60 of them reported as background |
| Trial build with the real Firebase SDK and no configuration | compiles; never run |
| Radio counters end to end | 26 passed |
| Whole product with all 604 pages: search, Mushaf, playback, offline | pass |
| Website of V1 | builds |

Not repeated, because R1 does not touch them: first installation, delivery queue, fail-closed, V1 PWA, Phase 6B and 6C, backend. Their results are those of 6E.2:

**6E.2:** commit `59f6f2b3353219d9dcafa1e0d704b12e91ee991b`, tree `8061687663ce5997c7d2fd705837e80ac189c022`, in clean clones on 2026-12-23.

| Check | Result |
|---|---|
| `npm run check`, `npm test` | pass; 165 passed, 24 of them for analytics |
| `npm run test:analytics-e2e`, stand-in tag | 10 passed |
| The same with Google's real tag, every request answered on this machine | 10 passed |
| Android 12 emulator with WebView 91, debug analytics | pass |
| Trial build with the real Firebase SDK and no configuration | compiles; no advertising permissions, no automatic start |
| Live radio end to end, queue, first installation | 26, 39 and 9 passed |
| Whole product with all 604 pages, fail-closed, V1 PWA, Phase 6B and 6C | pass |

The stand-in tag is greedy on purpose: it reports the address, title and links it can see and every change of the history. Everything the browser sends to another host is recorded by a local server and searched for Arabic letters, verse numbers and queries, also after decoding up to four times.

**Not executed**

- Any event to Google, Realtime, DebugView, reports, custom dimensions. No property for tests exists yet.
- Firebase running with a real configuration. Its offline storage, its reset after a withdrawal and its data in GA4 are known from its documentation only.
- A physical device, calls and Bluetooth during listening, battery use.
- Safari, Firefox, screen readers.
- Firebase Hosting with the header for the frame.
- The hosted GitHub workflows for these commits, because they are not pushed. The backend is unchanged, so its suites were not repeated.

## 15. Google's documentation used

- Website: [page views and enhanced measurement](https://developers.google.com/analytics/devguides/collection/ga4/views), [enhanced measurement settings](https://support.google.com/analytics/answer/9216061), [content security policy](https://developers.google.com/tag-platform/security/guides/csp), [switching the tag off](https://developers.google.com/tag-platform/security/guides/privacy), [consent mode](https://developers.google.com/tag-platform/security/concepts/consent-mode)
- Data: [reserved names](https://support.google.com/analytics/answer/13316687), [personal information](https://support.google.com/analytics/answer/6366371)
- Android: [apps with a WebView](https://firebase.google.com/docs/analytics/webview), [late events](https://support.google.com/analytics/answer/11198161), [data collected automatically](https://support.google.com/analytics/answer/11582702), [advertising ID](https://support.google.com/googleplay/android-developer/answer/6048248)
