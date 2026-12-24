# Phase 6E.2-R2 — GA4 blueprint

What to set up in Google Analytics during Phase 6E.3 and before the launch. **Nothing of this has been done.** The events and the reasons behind them are in the [contract](phase6e2-unified-analytics.md). Facts about GA4 were read in Google's documentation on 2026-12-23 and 24 (links at the end). What Google does not state is marked as such.

**Before the first real event, because it cannot be made up for later:**

1. Register the 18 dimensions and 3 metrics marked "launch" in B and C. Parameters are collected without this, but cannot be reported. Google does not promise that data from before the registration appears, so assume that it is lost.
2. Mark the key events (H). This does not change the past.
3. Set the time zone (A). A later change only affects new data.
4. Set retention to 14 months (I).
5. Decide about Enhanced Measurement (J).

Ramadan 1448 begins around 8 February 2027. If V2 is live with this setup before then, that season can be the first to compare with.

## A. Account and streams

| | Staging, Phase 6E.3 | Production |
|---|---|---|
| Property | New, separate | The existing one stays |
| Web stream | New, with its own ID | The existing one, `G-6NHQ4PT7XH` |
| Android stream | `com.fathaker.app.staging`, own Firebase project | `com.fathaker.app`, added at the app's release |
| iOS | Later, a stream in the same property | The same |
| Time zone | As production | Keep the present one if it is right for most visitors. All days and hours in the reports follow it |
| Links to Google Ads, BigQuery and others | None | None |

One property with several streams makes the comparison of platforms possible. A person with a phone and a computer counts as two users. That is intended.

## B. Custom dimensions

**Admin → Data display → Custom definitions → Create custom dimension.** Scope: **Event** for all. The event parameter is the name in the first column, exactly. A standard property has 50 such places; 28 are used at most. The search term needs none: `search_term` of the event `search` fills GA4's own dimension **Search term**. No user-scoped dimension: it would attach a religious interest to a person.

| Parameter | English name and description | Arabic name | When |
|---|---|---|---|
| `app_mode` | App mode. Browser tab, installed web app or Android. Sent with every event | طريقة الفتح | launch |
| `route` | Page. Fixed name of the page an event happened on. Sent with every event | صفحة الحدث | launch |
| `library` | Offline library. Ready, not ready or unknown, at this start | حالة المكتبة | launch |
| `station_id` | Station. Number of the radio station | الإذاعة | launch |
| `error_type` | Playback error. Why there was no sound | سبب تعطل البث | launch |
| `change` | Change. Added or removed (favorites, bookmarks) | إضافة أو إزالة | launch |
| `surah_id` | Surah. Opened by choice or from a search result | السورة | launch |
| `ayah_number` | Ayah in its Surah. Only opened search results | رقم الآية | launch |
| `reading_mode` | Reading mode. Printed or flexible Mushaf | طريقة عرض المصحف | launch |
| `immersive` | Full-screen reading. Entered or left | القراءة بملء الشاشة | launch |
| `match_mode` | Search mode. Contains, prefix, suffix, exact | طريقة البحث | launch |
| `term_status` | Search text. Sent, withheld, too long or none | حالة نص البحث | launch |
| `results` | Number of results, in steps. 0 is a search without a result | عدد النتائج | launch |
| `selection` | Result opened. First of this search, a further one, or of a search that was not reported | أول نتيجة تُفتح | launch |
| `open_source` | Similar verses opened from search or Mushaf | مصدر فتح المتشابهات | launch |
| `install_kind` | Library download. First or update | نوع تنزيل المكتبة | launch |
| `install_result` | Library download. Step or reason of failure | نتيجة تنزيل المكتبة | launch |
| `startup_time` | Time to start, in steps | زمن البدء | if needed |
| `network` | Online or offline at the start | الاتصال عند البدء | if needed |
| `offline_time` | Length of an interruption, in steps | مدة الانقطاع | if needed |
| `wait_time` | Time from request to sound, in steps | زمن انتظار الصوت | if needed |
| `listen_end` | Why a part of the listening ended | سبب انتهاء الاستماع | if needed |
| `page_turns` | Pages turned in a reading, in steps | عدد الصفحات المقلوبة | if needed |
| `match_style` | Spelling rule of the search | قاعدة الرسم في البحث | if needed |
| `search_scope` | Search with text, filters or both | نطاق البحث | if needed |
| `search_step` | First search, new text, new options or repeated | تسلسل البحث | launch |
| `library_action` | Finished action in the library settings | إجراء المكتبة | if needed |
| `action_result` | Whether that action worked | نتيجة الإجراء | if needed |

"If needed" are for finding faults. They cost nothing until registered, but their history starts only then.

**Number of values.** Google calls more than 500 different values a day "high cardinality". When a report has too many rows, GA4 puts the rest into "(other)". Fixed lists are safe: at most 286 Ayah numbers, about 163 stations, 114 Surahs. A table with Surah and Ayah together can have up to 6,236 rows.

**"Search term" is open and will pass 500 values.** Popular terms stay visible, rare ones may move into "(other)", and rows with search text may be withheld when they come from too few users. So: read it as "most frequent terms", choose shorter ranges when "(other)" appears, use an Exploration for detail, and take all totals from the event count without this dimension.

**Removed since R1:** `quran_term` and `query_length`. **Added:** `route`, `term_status`, `search_step`.

## C. Custom metrics

Same place, tab **Custom metrics**, scope Event, unit **Seconds**. 50 places. Always use the sum.

| Parameter | English name and description | Arabic name | When |
|---|---|---|---|
| `listen_seconds` | Listening time. Sound that was really played | مدة الاستماع | launch |
| `background_seconds` | Of which in the background. Part of the above, never add the two | الاستماع في الخلفية | launch |
| `reading_seconds` | Reading time in the Mushaf | مدة القراءة | launch |

## D. Events and parameters

The [table in the contract](phase6e2-unified-analytics.md) (§2) is the only list, and a test compares it with the code. On Android `page_view` arrives as `screen_view`, and as `route_view` after every start of the app, until it has been left and opened again. `search` and `page_view` are standard names of GA4, all others are our own. GA4 adds `session_start`, `first_visit` or `first_open`, `user_engagement`, and on Android updates and removals.

## E. Descriptions

The names and descriptions of B and C can be copied into the forms. Keep a list of the station names by number, and one of the Surahs, beside the reports: only numbers are sent.

## F. Standard reports

**Reports → Library → Create collection**, one collection "فذكر" with these topics. Only editors and administrators can publish it. Limits: 7 collections, 5 topics each, 10 reports each, 12 metrics in a detail report.

| Topic | Report | Made from | Dimension | Metrics | Filter |
|---|---|---|---|---|---|
| Use | Pages by name. **On Android without `route_view`, so far too low** | Pages and screens | Page title and screen name | Views, active users | none |
| | Tab, installed, Android | Events | App mode | Active users, event count | Event name = `page_view`, `screen_view`, `route_view` |
| | **All pages on all platforms** | Events | Page | Event count | the same three |
| Radio | Stations heard | Events | Station | Listening time, background part, active users | `radio_listen` |
| | Stations opened and played | Events | Station, second: event name | Event count, active users | `radio_open`, `radio_request`, `radio_play` |
| | Faults | Events | Station, second: playback error | Event count | `radio_error` |
| Mushaf | Surahs opened | Events | Surah | Event count, active users | `surah_open`, `search_result_open` |
| | Reading | Events | Reading mode | Reading time, active users | `mushaf_reading` |
| Search | Terms | Events | Search term | Event count, active users | `search` |
| | Terms without a result | Events | Search term | Event count, active users | `search`, number of results = 0 |
| | Searches without a text | Events | Search text | Event count | `search` |
| | Ayahs opened | Events | Surah, second: Ayah | Event count | `search_result_open` |
| | Success and modes | Events | Number of results, second: search mode | Event count | `search` |
| Library | Ready offline | Events | Offline library | Active users | `library_status` |

Build each once in the staging property and check there that GA4 offers the custom dimension as main dimension and the metric as a sum. Google's pages say "any dimension" but do not name custom ones.

**Formulas.** Count means event count, sums are of custom metrics. Divide by hand or in a spreadsheet. For several days or platforms add the numerators and the denominators first and divide once. Never average percentages.

| Question | Calculation |
|---|---|
| Pages opened, in all or by page or app mode | count of `page_view` + `screen_view` + `route_view`. Not "Views", which leaves out `route_view`, and do not add the two |
| Completed searches | count of `search` |
| Success rate | count of `search` with results other than 0 ÷ count of `search` |
| Zero-result rate | count of `search` with results = 0 ÷ count of `search` |
| Searches that led to an opened result | `search_result_open` with `first` ÷ `search` with results other than 0 |
| The same for all searches | `search_result_open` with `first` ÷ count of `search` |
| Share of suppressed texts | `search` with `withheld` or `too_long` ÷ `search` with a status other than `no_text` |
| Most frequent terms, and those not found | `search` by Search term; the same with results = 0. Only texts that passed the filter |
| Modes and spelling rules | `search` by `match_mode`, by `match_style` |
| Popular stations | sum of `listen_seconds` by station, beside its users and `radio_play` |
| Starts, and share of attempts that gave sound | count of `radio_play`; ÷ `radio_request` |
| Listening hours | sum of `listen_seconds` ÷ 3600 |
| Listening per observed start | sum of `listen_seconds` ÷ count of `radio_play` |
| Share heard in the background | sum of `background_seconds` ÷ sum of `listen_seconds` |
| Reading hours, reading per user | sum of `reading_seconds` ÷ 3600; ÷ users of `mushaf_reading` |
| Library ready | users of `library_status` with `ready` ÷ users with `ready` or `not_ready` |

**Read them correctly:**

- **A `radio_listen` is a part and not a session.** GA4's average of `listen_seconds` is the length of a part. Listening per start is not the length of a session either: a pause and return adds time without a new start, and listening that ran when someone agreed has no start.
- **Library ready counts people, not events.** Someone who had no library in the morning and had it in the evening is in both groups, so the two together can exceed the number of users. For a clean figure take one day or the newest week.
- **"Views", views per user, screen paths and time per screen leave out `route_view`.** That is most of the Android use, because it follows every start. Use the event report by "Page" instead. Our own times (`reading_seconds`, `listen_seconds`) are not affected.
- **Counts and rates answer different questions.** Show the count beside each rate. Below about 100 events a rate says little.
- **Nobody can say how much is missing.** Only those who agreed are counted, blockers and lost events reduce the numbers, and GA4 estimates users.

## G. Explorations

They reach back only as far as the retention (I). For questions of the moment, not for history.

| Name | Type | Setup |
|---|---|---|
| Station details | Free form | Rows: station. Columns: event name. Values: event count, listening time |
| Openers who come back | Cohort | First and return criterion: event `mushaf_open`, by week |
| Readers who come back | Cohort | The same with `mushaf_reading`: at least 5 seconds of reading |
| Return to radio | Cohort | The same with `radio_play` |
| Search path | Funnel | `search` → `search_result_open` → `mushaf_reading` |
| Terms in detail | Free form | Rows: Search term. Columns: number of results. Values: event count, active users |
| Hours of the day | Free form | Rows: hour. Columns: day of week. Values: active users, listening time |

Limits: 20 dimensions and 20 metrics, 10 filters per tab, sampling above 10 million events in a query.

## H. Key events

Three are enough, of 30 possible: `radio_play`, `mushaf_reading` (a stretch of at least 5 seconds) and `search_result_open`. They stand for the three uses of Fathaker. Use them for reports only, never for advertising.

## I. Retention and privacy

This is what is to be set up. Nothing of it has been configured yet, in neither property.

| Setting | Production | Staging |
|---|---|---|
| Event data retention | **14 months** | **2 months** |
| User data retention | **14 months** | **2 months** |
| Reset user data on new activity | Off is stricter: an identifier then expires 14 months after it was first seen. Owner's choice | Off |
| Google Signals | Off | Off |
| User-provided data collection | Off | Off |
| Ads personalization | Off everywhere | Off everywhere |
| Data sharing with Google products and others | Off | Off |
| Audiences and user properties from Quran, search or radio events | None | None |

**Two kinds of data.** Detailed events and user data are deleted after the retention period. Explorations and funnels need them. The standard reports work with sums, and Google says the retention does not affect them, including secondary dimensions and comparisons. That is not a promise for ever. Google also does not say how long custom dimensions stay in them. So export what matters (M). Raising the retention later also covers data that still exists. If Google classes the property as large, it lowers the retention of events to 2 months by itself.

The app deletes nothing at Google on a schedule. The cookie of the website lives 13 months. "Reset user data on new activity" does not change that cookie.

## J. Enhanced Measurement

**Admin → Data streams → the web stream → Enhanced measurement.**

- **Staging:** off from the start.
- **Production:** off during the move to V2, not before. V1 uses the same stream, and switching it off changes the V1 reports. Google lists page views as an option that always stays on.
- **Site search inside it stays off in any case.** It would send `view_search_results` beside our `search` and count twice.
- V2 does not rely on this switch. The tag runs in a page of its own and finds no search text, address, link or form there. Tested with the real tag and everything switched on.

## K. Realtime and DebugView

In the staging property only. Staging web builds send `debug_mode`. For Android: `adb shell setprop debug.firebase.analytics.app com.fathaker.app.staging`.

- [ ] Before consent: nothing appears, on both platforms.
- [ ] After consent: `library_status` once, then every event of the contract once, with every parameter.
- [ ] A search for الرحمة and one for a misspelled word appear in "Search term". A made-up telephone number arrives as `search` with `withheld` and without a text.
- [ ] A phrase of 20, 50 and 100 Arabic letters arrives whole. Google does not say how it counts them.
- [ ] No event has an address with `?` or `#`, or a page number. Arabic text is only in `search_term`.
- [ ] Android: `route_view` after every start, `screen_view` after leaving and returning. Never both for one page. The moment of the change may differ; that every page has exactly one is what matters.
- [ ] `search` with `withheld`, `too_long` and `no_text`, so without `search_term`, is counted. Google describes the parameter as required for this event.
- [ ] `page_view` and `screen_view` meet in one row of "Page title and screen name".
- [ ] After withdrawal nothing more arrives, also after a restart and after being offline.
- [ ] The production property shows nothing of this.

## L. Checks of the data

Weekly in the first month, then monthly:

| Check | Expected |
|---|---|
| "(not set)" in a custom dimension | Only for events that do not have that parameter |
| `radio_play` ≤ `radio_request` | Nearly always. More means a fault |
| First results opened ≤ `search` with a result | The same |
| Background part ≤ listening time | Always |
| Share of `withheld` | Steady. A jump means a new way of searching or a fault of the filter |
| "Search term", read through once | Personal data in it means that the filter needs another rule. Google has data deletion requests for such text |
| Event names that are not in the contract | None except those in D |
| "(other)" or a warning of withheld data | Choose a longer period or fewer dimensions |

Google needs 24 to 48 hours to process data, and it can still change after that. Late events can be added for some days; Google's pages differ about how long, between about three days and seven. **Read a period a week after its end.**

## M. Ramadan

See the [guide for comparing Ramadan seasons](phase6e2-ramadan-reporting.md).

## N. Differences between the platforms

| | Website and installed web app | Android |
|---|---|---|
| Without a connection | Events are lost | Kept and sent later. Google ignores those that are too old, about three days |
| Listening with the screen off | Measured while the browser keeps playing | Measured by the playback service |
| End of a listening | Usually lost when the tab closes, typically since the last part (1, 2, 4, 8, then 10 minutes) | Lost only when the system ends the app |
| Page views | `page_view` | `route_view` after every start, `screen_view` once the app has been left and opened again. GA4's "Views" counts only the second |
| Time in front, as GA4 measures it | From the consent or the start | Only from the first return to the app |
| Page of an event | The page it happened on | The same; `/background/` for radio after the app was closed |
| Users | Per browser. A cleared browser is a new user | Per installation |
| Offline at the start, `offline` errors | Never reported | Reported |
| Installed web app | Recognized from its window. The same browser as a tab is the same user | not applicable |

Compare trends within a platform. Differences between platforms are partly differences of measurement.

## O. What cannot be seen

- **Only those who agreed.** V1 counts without this question, so **V1 and V2 numbers cannot be compared.** Mark the change with an annotation. A change in the share of people who agree also looks like growth or decline, and that share itself is not measured, because it would mean collecting before consent.
- **Texts that the filter withheld**, and which filters were used. Their number is known.
- **Every rare term.** See B.
- **Surahs that someone reaches by turning pages** or by continuing to read. "Surahs opened" are choices, not reading.
- **Time heard and read is a lower limit,** and nobody can say by how much.
- **Small numbers.** GA4 withholds rows with too few users. This cannot be switched off.
- **Installations that fail before the question** are missing from the share of offline-ready users.
- **Approximate numbers.** GA4 is for trends. The public view and like counters are separate and will not agree with it.

## Sources

[Retention](https://support.google.com/analytics/answer/7667196) · [custom definitions](https://support.google.com/analytics/answer/14240153) · [parameters and registration](https://developers.google.com/analytics/devguides/collection/ga4/event-parameters) · [limits of a property](https://support.google.com/analytics/answer/11202874) · [limits of events](https://support.google.com/analytics/answer/9267744) · [many values](https://support.google.com/analytics/answer/12226705) · [(other)](https://support.google.com/analytics/answer/13331684) · [withheld data](https://support.google.com/analytics/answer/9383630) · [explorations](https://support.google.com/analytics/answer/7579450) · [cohorts](https://support.google.com/analytics/answer/9670133) · [report library](https://support.google.com/analytics/answer/10460557) · [key events](https://support.google.com/analytics/answer/13128484) · [time zone](https://support.google.com/analytics/answer/9304153) · [date comparison](https://support.google.com/analytics/answer/13412290) · [Enhanced Measurement](https://support.google.com/analytics/answer/9216061) · [search event](https://support.google.com/analytics/answer/9267735) · [late events](https://support.google.com/analytics/answer/11198161) · [annotations](https://support.google.com/analytics/answer/15884203) · [dimensions and metrics](https://support.google.com/analytics/answer/9143382) · [dimensions of the API](https://developers.google.com/analytics/devguides/reporting/data/v1/api-schema)
