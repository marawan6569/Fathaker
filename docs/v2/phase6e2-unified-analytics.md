# Phase 6E.2 — Unified analytics

**Status:** PHASE 6E.2-R5 — OWNER ACCEPTED FOR REFERENCE on 2026-12-25, with the limits in §20. The developer checked R5; an independent check did not take place. V2 is [archived](V2_FINAL_REFERENCE.md), so the steps planned here for 6E.3 are superseded. Nothing is deployed, no Google resource was created, and no event has reached Google.

Usage statistics are optional. They are off in every build that does not ask for them, and in a build that has them nothing starts before the visitor agrees. This document is the contract. Code comments explain the details. The settings in Google Analytics are in the [GA4 blueprint](phase6e2-ga4-blueprint.md), the comparison of Ramadan seasons in [its own guide](phase6e2-ramadan-reporting.md). R2 corrects the findings of the independent audit of R1 (§16), R3 those of the audit of R2 (§17), R4 those of the audit of R3 (§18), R5 the one finding of the audit of R4 (§19).

| Part | Where |
|---|---|
| Events and their values | `frontend/src/lib/analytics/events.ts` |
| Which search text may be sent | `frontend/src/lib/analytics/search-term.ts` |
| Consent, permits, `track`, choice of adapter | `frontend/src/lib/analytics/index.ts`, `consent.ts` |
| Website adapter and its frame | `frontend/src/lib/analytics/web.ts`, `frontend/scripts/analytics-frame.mjs` |
| App-wide events, listening and reading time | `frontend/src/lib/analytics/{observe,listening,reading}.ts` |
| Notice, settings, privacy policy | `frontend/src/lib/ui/Analytics{Notice,Settings,Disclosure,Problem}.svelte`, `src/routes/الخصوصية/` |
| Build rules | `frontend/scripts/analytics-config.mjs`, `v2-product-site.mjs`, `android-toolchain/build-debug.sh`, `android/app/build.gradle` |
| Android | `Analytics.java`, `AnalyticsCatalog.java` (written by `scripts/android-catalog.mjs`), `FathakerAnalytics.java`, `ListeningMeter.java`, `PlaybackService.java`, `src/firebase/` |
| Tests | `frontend/tests/v2-analytics-{unit,e2e,consent-e2e}.mjs`, `v2-consent-order.mjs` (simulated tabs), `tests/fixtures/listening.json`, `tests/support/android/` (doubles of Android classes) |
| What the search page shows, which the events of the search describe | `frontend/src/lib/v2/search-session.ts`, `tests/v2-search-{session,e2e}.mjs` |

## 1. Decisions

- **One function.** Components call `track(name, params)` and never wait for it. It cannot throw. Only the adapters know Google.
- **One source per platform.** The website uses GA4 through Google's tag. The Android app uses Firebase Analytics natively and never loads the tag. Radio listening is measured by the web page on the website and by the playback service on Android, never by both.
- **Google's tag runs in its own hidden page.** We tested the real tag on the app's page. Even with `send_page_view: false` and a fixed `page_location`, it sent the Arabic search text and the full address with verse and page: "enhanced measurement" is switched on in the live property and reads the address itself. In a frame of our own there is no address, title, link or field to read. The security policy of the app's own pages stays as it was. Removing the frame stops the tag.
- **Native Firebase on Android, without a plugin.** See §8.
- **GA4 is the only analytics platform** (owner decision, R1). No own server, tables, dashboard, warehouse or identifier, no BigQuery, and no link between a person's devices. The radio counters of Phase 6E.1 are a feature of the product and do not depend on any of this.

## 2. Events

A value is one of a fixed list, a whole number with a limit, or the number of a station, Surah or Ayah. Only `search_term` is text (§6). An event with an unknown name, parameter or value is dropped as a whole, on the website and again in the Android app. A test compares this table, the code and the Android list.

**Every event also carries** `route`, the fixed name of the page it happened on, and `app_mode`: browser, installed, android. On the website the page is sent as address and title too.

All events need consent. "Class" is **U** for general use, **S** for use of a station, **D** for technical diagnosis. Every event is a key event only if the owner marks it so in GA4.

| Event | When | Parameters | Once per | Class | Use in GA4 |
|---|---|---|---|---|---|
| `page_view` | A page was opened. On Android sent as `screen_view` or `route_view` (§8) | none | change of page; not for `?…` or `#…` | U | Standard page and screen reports |
| `app_ready` | At a start, if the visitor had agreed before it | `startup_time`: under_1s, 1_3s, 3_10s, over_10s; `network`: online, offline | start of the app | D | Share of slow and offline starts |
| `library_status` | How the library is, 3 seconds after a start or when the visitor agrees later. `unknown` if it could not be looked at | `library`: ready, not_ready, unknown | start and consent | D | Share of users who can use the app offline |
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
| `mushaf_reading` | The Mushaf was left or hidden after at least 5 seconds | `reading_seconds`: 0–14400; `page_turns`: 0, 1, 2_5, 6_20, over_20; `reading_mode`: printed, flexible | visible stretch | U | Reading time |
| `search` | A search was completed, with or without a result. A standard event of GA4 | `search_term`; `term_status`: sent, withheld, too_long, no_text; `results`: 0, 1, 2_10, 11_50, 51_200, over_200; `match_mode`: contains, prefix, suffix, exact; `match_style`: default, imlaei, strict_no_tashkeel, broad_hamza; `search_scope`: text, filters, text_and_filters; `search_step`: first, new_text, new_options, repeated | completed search | U | Terms, success, modes |
| `search_result_open` | A result was opened in the Mushaf | `surah_id`; `ayah_number`; `selection`: first, further, uncounted | opening | U | Ayahs opened most; searches that led somewhere |
| `mutashabihat_open` | Similar verses were opened | `open_source`: search, mushaf; `surah_id` | opening | U | Use of the feature |
| `bookmark` | A bookmark | `change`: added, removed | change | U | Use of the feature |
| `ayah_favorite` | A favorite verse | `change`: added, removed | change | U | Use of the feature |
| `library_install` | Download of the offline library | `install_kind`: first, update; `install_result`: started, completed, network, storage, verification, incompatible | step | D | Success rate, reasons for failure |
| `library_action` | An action in the library settings has ended. Not the press | `library_action`: pause, resume, check_update, verify, rollback, apply_update; `action_result`: done, failed | end | D | Repairs and rollbacks |

`station_id` is sent as `station_30`, because GA4 treats plain numbers as measurements. It is the public number of a radio station and not personal data. In the same way a Surah is sent as `surah_002` and an Ayah as `ayah_255`.

**No double counting.** Opening a result is only a `search_result_open`, not also a `surah_open`. Both carry `surah_id`, so one report shows all explicit openings. `search_result_open` with `first` comes once for each reported search, however many results are opened and whatever the visitor does in between. `uncounted` means that the search itself was not reported, for example because it was made before consent, offline or before a reload.

**What belongs together.** An action that takes time receives a permit when it begins. Its event is sent only if consent was not interrupted since. This covers searches, favorites, bookmarks, library actions, station pages and page changes.

**Page names:** `/`, `/radio/`, `/radio/station/`, `/verses/mushaf/`, `/verses/search/`, `/verses/mutashabihat/`, `/library/`, `/sources/`, `/privacy/`, `/other/`, and `/background/` for the radio of the Android app when its page is gone.

**A search is counted** when its answer is shown. Typing, "more results", an answer that a newer search replaced, a failed search, highlighting, a reload, and going back or forward are not searches. A search in the address (`?q=`) counts when that address is first opened. `search_step` compares a search with the one before it on the same page: other text, only other options, or the same again.

**Reading** is measured in stretches: visible, in one mode, and until five minutes after the last touch. A stretch below 5 seconds is dropped and never added to the next.

**Not tracked:** single page turns, words, volume, scrolling, and recorded recitation. The recitation system of Phase 6E.4 will define its own events.

**Volume.** An hour of radio is about 9 `radio_listen` events. An ordinary visit with a search and a few stations is 10 to 25 events. These are estimates, not measurements.

## 3. Listening time

- Only sound counts. Connecting, buffering, pauses and an interrupted audio focus do not.
- On the website the time is the smaller of clock time and progress of the audio element, so a computer that slept adds nothing.
- On Android the service listens to its own player and uses a clock that runs on in standby. It works with the screen off and after the app was swiped away. It does not influence playback.
- `background_seconds` is the part of `listen_seconds` that was heard while the app was not on the screen: another tab or app, or the screen off. On Android the activity tells the service. It is part of the whole and must not be added to it.
- Parts are reported after 1, 2, 4 and 8 minutes and then every 10, and at a pause, change, stop or error.
- **Known loss:** if the app is killed, everything since the last part is missing: usually less than half of a short session and up to about 10 minutes of a long one. That is typical and no guaranteed maximum, because browsers slow down hidden pages and events can be lost on the way. The same usually holds for closing the browser tab. Chromium drops what a page under a service worker sends while it closes; we measured this. Reported time is therefore a lower limit.
- A pause before the first sound ends the request. The next attempt is a new request with its own waiting time. A phone call before the first sound has the same effect.
- When consent is given or withdrawn, everything measured so far is forgotten. A request that was still waiting then gets no `radio_play` and no `radio_error`.
- On Android a station that is chosen without a connection never reaches the service, so it gives no `radio_request` and no `radio_error`.
- When another program takes over the audio on the website, this is reported as `radio_error` with `interrupted`.

## 4. Consent

| State | What happens |
|---|---|
| No answer yet | Nothing is loaded, stored or sent, and no cookie is deleted. A notice asks once the library is ready. It is not shown over the Mushaf and blocks nothing. Both answers have the same size and style. |
| Agreed | `library_status` says how the library is now, then collection starts with the next event. Nothing from before is sent. |
| Refused | As before the answer. The two Google cookies of this environment are deleted. |
| Changed later, under **المكتبة ← إحصائيات الاستخدام** | The tag is switched off, its frame removed, its two cookies deleted if the browser allows it. Events that were waiting are lost. All open tabs follow. On Android collection is switched off and `resetAnalyticsData()` is called. |

**The question** is the owner's text of R2. It names search terms, durations, Surahs and opened Ayahs, and links to the privacy policy in the app. The settings show the same disclosure above their switch. That the data can show religious interests, how Google processes it, which identifiers exist and what a withdrawal cannot undo is explained in the policy and no longer in the notice.

**The number of the question** is `CONSENT_CONTRACT`, now 3, on both sides. An answer to an earlier question is deleted and never read. On Android the SDK is not started for it; what the SDK kept is reset when the user agrees again (§8).

**Which choice counts: the latest.** Every press of a button is a choice of its own, also if it repeats the last answer. It gets a revision: the time in milliseconds, or one more than the highest revision that its page has come across, if the clock says less. The page remembers that highest number for itself, whether or not the choice counted there, and every message between tabs carries it. A page that hears a lower one from another answers with its own. A grant that is not used because the cookies cannot be read is still a grant that a refusal has to end. The revision is stored on the device and passed between the tabs of one browser. It is never sent, and it is no identifier of a visitor.

**A refusal in a page that cannot read the storage has no revision.** Nobody can say yet what it has to be later than, and no invented number can stand for that (§19). The page stops at once and keeps the refusal as *pending*. It tells the other tabs a random name for it, how long ago the click was, by a timer that does not follow the clock, and what the clock said. A page that knows of a pending refusal sends nothing, whatever is stored. Only three things end that:

| What ends it | Then |
|---|---|
| A page that can read the storage has asked the others and waited 0.3 seconds, and none knew better | It gives the refusal the time of the click, or one more than the highest revision that is stored or that it has heard of, whichever is higher. It stores it and tells the others. Two pages that do this in the same moment arrive at the same revision. The refusing page does it too, once it finds that it can read again. It looks before every event and whenever it comes to the front, and need not be loaded again |
| The visitor agrees in a page that knows of the refusal | The consent is later and counts |
| The visitor had agreed in a page that did not know of the refusal yet, and by that timer more than 0.3 seconds after it | The consent counts, and that page tells the others so |

So storage that works again never allows anything by itself. A page that slept, in the background or in the history of its tab, asks again before it does what it was about to do. Names and times are only in these messages. They are not stored and never sent to anybody.

**The page is the authority,** on the website and in the Android app. It keeps the latest choice in the browser storage (`fathaker-analytics-consent-3`, as `granted:<revision>`), and compares itself with it before every event, on every message and whenever it comes back to the front.

| What a page finds | What it does |
|---|---|
| A refusal in the storage, whatever its revision | Stops. Whoever refused may not have known how late the grant is dated |
| The cookie of a refusal beside a grant | Stops, and does not go by that grant while the cookie is there. If the cookie goes, a grant later than its own choice counts: while one is being stored, the cookie of the refusal before it is still there for a moment |
| A message about a refusal that is not older than its own choice | Stops. If the sender could not store the refusal, this page does |
| A message about a refusal without a revision | Stops, whatever is stored, until that refusal is settled as above |
| A message about a grant | Nothing but remembering the revision. A grant is only taken from the storage |
| A stored grant, while the page has no answer, an older refusal or another grant | Takes it. Time measured before it is dropped, because there may have been a refusal in between |
| A stored grant that is not later than its own refusal | Stays off. If the refusal was given here, or left to this page by a message, it is written again a moment later, unless the page has heard of a later grant by then |
| Its grant has disappeared | Stops |
| The storage or the cookies cannot be read | Sends nothing until they can, and keeps what it knows |

**Only the visitor's click writes a grant.** Until R3 a page wrote its own grant again when it found something older, and that could undo a refusal.

**When parts of the browser fail.** One tab holds a grant, another refuses. Reading the storage, writing it, reading cookies and writing them fail in that second tab in every combination, from its start or only later, with its clock right, an hour behind or an hour ahead, and its messages arrive in time, late or never: 288 cases, in `tests/v2-consent-order.mjs`.

| In the tab of the refusal | Its messages arrive, however late | They never arrive |
|---|---|---|
| The storage or the cookies can still be written | Every tab stops and stays off, also after a restart | The same |
| Neither can be written | The same. Another open tab stores the refusal | The refusal holds in its own tab, which says that it may not last. The others go on. **Nothing can know of it once that tab is closed** |

In all of them the visitor can agree again afterwards. Two more tests are not limited to cases that somebody thought of:

- **Every order of events.** Two tabs and up to two that open later refuse, agree, report, and see the storage, the cookies and the messages in any order, while something fails in the second tab. The second tab can start to work again, and the clocks can be set back. All sequences of up to three steps with each fault run with every `npm test`, all 1,061,140 of up to four steps with all 32 combinations of faults in the qualification. Somebody clicks in a tab only after it has heard what was clicked before. Then the last click counts in every tab. The fault leaves two exceptions. After a consent, its tab may send nothing, because it sends only what it can check. And a choice that this tab can neither save nor pass on does not reach the others; the tab says so. If the clocks are then set back before the visitor agrees elsewhere, that consent may not count.
- **Random courses** with up to four tabs, clocks that jump, and parts that break and work again. In one kind it is refused without readable storage and allowed again, over and over. In another, pages sleep for a while, in the background or in the history of their tabs, and miss what is said. What has to happen is worked out from the order of the clicks alone and not from revisions. No refusal is ever undone, also when somebody clicks faster than anything arrives, unless its tab said that it may not last. After every step, a tab that says nothing must be right: the next start would find no consent. Where every tab hears of every click, no consent is lost either.

- **Agreeing counts only if it can be read back.** Otherwise analytics stays off and a message says so.
- **A refusal counts at once, in memory.** Storing it, stopping the tag, deleting cookies, telling the app, the other tabs and the meters are separate steps, and none can prevent another by failing. If the refusal cannot be written, the old answer is removed. If that fails too, a cookie outranks it. The website's server sees that cookie, so it holds only the fact (`fathaker-analytics-refused=1`) and no time. The cookie would end after 400 days, so 0.3 seconds after the next start the refusal is written down properly, if that works again by then. If nothing works, analytics stays off for this page, other open tabs try to store it, saving is tried again with every event, and a message says that the old choice may return after a restart. The message disappears once any of them has stored it, or with a new choice.
- **What holds in every case, and what cannot.** The page in which it was refused stops at once, and no consent from before that starts it again, whenever it finds one in the storage. Every other page stops as soon as it is told, or sees the refusal in the storage or the cookie. If the storage, the cookies and the messages all fail in the refusing tab, the refusal holds in that tab only, and the tab says that it may not last. The others go on, because nothing can reach them. The message stays until that tab knows that a refusal is stored; if the visitor tries to agree again and that cannot be saved, the message about that takes its place. Once the storage works again in that tab, the refusal counts everywhere. If the tab is closed before, nothing in the browser knows of the refusal, and the next start goes by the old consent. Only a server that recognises the visitor could change that, and we do not want one.
- **On Android two locks have to be open.** The app keeps a copy of a grant in its own settings. That copy can prevent and never allow: in every process Firebase is created only after the page has said that consent is given and the copy agrees. A copy that could not be deleted is therefore harmless, and so is a page that has lost a refusal which the app has stored. A page that only starts cannot grant anything. Only a pressed button can. If the two disagree, the visitor is asked again.
- **While only the playback service runs** and no page has spoken in that process, nothing is measured. The radio does not depend on it. When the app is swiped away while the radio plays, the process and its consent live on, and listening is counted as before.

**The first installation of the library is usually missing.** New visitors are asked when it is ready, and nothing from before is sent. `library_install` with `first` therefore comes only from people who agreed earlier. `library_status` shows how many have it now. It never says that something was installed; count its users and not its events. Those whose installation fails are underrepresented.

What was sent before a withdrawal stays with Google until its retention period ends. The settings say so.

## 5. What is never sent

Page numbers, the reading position, Ayahs other than an opened search result, the content of bookmarks and favorites, addresses with query or fragment, page titles, the previous page, stream addresses, error messages, tokens, and the queue of the radio counters. The text of a search is sent under the limits of §6.

This rests on four layers: apart from the search term the catalog has no text; pages have fixed names; the tag runs where it cannot see the app; and the Android app checks every event against the same list again.

**Processed by Google automatically.** This is not anonymous. It is pseudonymous: there is no name, but the random identifier connects the events of one browser or app, for as long as it exists. An event that holds no identifier itself gets one from the tag or SDK. Truly anonymous are only the sums in the reports.

| | Website | Android |
|---|---|---|
| Identifier | Random client ID in the cookies `_ga` and `_ga_<ID>`, here for 13 months. Staging uses `fathaker_staging_ga…` | Random app-instance ID. Also a Firebase installation ID (§8) |
| Session | Number and start, first visit, time in front | The same, plus `first_open`, app update, system update, removal |
| Device | Browser, system, screen size, language | Model, system, language, app version |
| Place | Approximate, from the IP address | The same |
| Advertising ID, Google Signals, ad personalization | Off in the configuration, ad consent denied | Off in the manifest, permissions removed, ad consent denied |

The previous page is not sent, so GA4 shows visits to V2 as "Direct". The live property has enhanced measurement and automatic detection of user-provided data switched on. In the frame there is nothing for them to find, but the owner should switch them off for V2 (§10).

## 6. Content that is reported, and why

The owner asked which words, Surahs and Ayahs are used most, and in R2 for the widest useful coverage of searches. We read Google's policies on 2026-12-23 and 24 (§15).

**What the policies say.** Search terms are a normal use: GA4 has the event `search` and the dimension "Search term" for them. Personal data must never be sent, and Google names search boxes as a place where people type it: "Be sure to remove PII from user-entered information before it is sent to Analytics." Google counts full names, addresses, telephone numbers and user names as such data. Data that shows religious belief must not serve interest-based advertising. Google Play wants in-app search history declared. This is our reading, not legal advice.

| Wish | Decision |
|---|---|
| Surahs opened | 114 fixed values, only for a choice in the list of Surahs or a result that was opened |
| Ayahs opened from the search | Surah and number of the Ayah, as two values with at most 114 and 286 steps instead of one with 6,236 |
| Surah of similar verses | The Surah, not the Ayah |
| Words and phrases searched, found or not | **The text itself,** after the filter below. No list, no vocabulary |
| Return to reading | Without an own event. GA4 counts it from `mushaf_open` ([blueprint](phase6e2-ga4-blueprint.md), G) |
| Pages, reading position, bookmarks, favorite Ayahs | **Not built.** They would be a reading diary |
| User properties, audiences, advertising from any of this | **Not built, and not to be set up in GA4 either** |

**What happens to a search text**, on the device and before any adapter sees it:

| Input | Sent |
|---|---|
| One word, names included: الرحمن، محمد، نور، الطلاق، زينب | the text |
| Several words that the Quran has | the text |
| Several words without a result, misspelled ones included | the text, unless it looks personal |
| **Whatever was found:** the name of a secret or an account with anything beside it (كلمة المرور …، رمز التحقق …، رمز المصادقة …، الرقم السري …، password, PIN, verification code) | `withheld` |
| **Whatever was found:** رمز، كود or "code" with any number; رقم، التحقق or المصادقة with a number in groups, unless a Surah, Ayah, page or Juz is named | `withheld` |
| **Whatever was found:** a postal address: a number anywhere beside a word for a street, a house or a box (شقة 5، ميدان الكناري 17، 17 Canary Circle, P O Box), شارع …، عنوان المنزل …; the abbreviation ش with a point, a number or another place (١٧ ش الكناري); or a number with a street of two words and, after a comma, a place (17 canary holm, testville) | `withheld` |
| **Whatever was found:** a telephone or e-mail word with a number or a name | `withheld` |
| **Whatever was found:** two clear given names in a row; two capitalised Latin words with nothing but spaces, signs or initials between them (Quillcrest, Zelvia). Surah, Ayah and the article of Al-Baqarah do not count as such words | `withheld` |
| Without a result: a given name with another word after it, فلان بن فلان, «اسمي …», «زوجي …», «رقم …» unless it is that of a Surah, Ayah, page or Juz, more than 8 words | `withheld` |
| Anything with `@ / \ _ = & % # + < >`, a point inside a word, letters and digits in one word, capitals inside a word, a word of more than 20 letters | `withheld` |
| Four digits in a row or five in total, Latin, Arabic or Persian; three groups of digits in a row; a number above 604, the last page; digits of another script; more than four numbers in words | `withheld` |
| More than 100 characters after the tidying below, or more than 2,000 as typed, which are not looked at | `too_long`. Never cut, because a cut text looks like another search |
| Filters only | `no_text` |

- **One form for every check.** The text is tidied once, and all rules read that form. Only for names it still has its capitals. So nothing depends on which spaces or digits were typed, or on how many spaces.
- **Spelling.** Diacritics, Quranic marks, tatweel, invisible signs and spare spaces are removed, ٱ becomes ا, digits become Latin and capitals small. Everything else stays, so الرحمة and الرحمه are two rows. Otherwise misspellings could not be seen.
- **Suppressed searches still count.** The event is sent without the text, with `term_status`, the mode and the number of results in steps. The exact number is not sent, because it could tell which text was withheld. Nothing withheld is logged or hashed, and the statistics keep no copy of it. **The application itself does keep the search as it was typed:** in the state of the history entry (`sessionStorage`, on this device, until the tab is closed), so that going back shows the same search again. Until R3 a second, tidied copy for the statistics lay beside it.
- **What the filter cannot do.** It works with rules and short lists of names and words. It does not recognise personal text as such.
  - **These can pass:** a single name; a rare full name in small letters or in Arabic letters, or with a small word between its parts (van, bin); a nickname; a secret without its name; an address without a number and a word like street, one with a single word before the place (17 canary, testville; ١٧ الكناري، الزهور), or with words that are streets only in addresses (17 canary walk); one with an ordinary word like برج or حارة whose number stands elsewhere (برج الكناري ١٧), or with a word that the filter does not know (زقاق); the letter ش alone before a name; a story in ordinary words.
  - **These are withheld although they are harmless:** a name with a common word («أحمد نور»); a question about a word like «كلمة السر»; two English words with capitals (The Cave, Ayatul Kursi, Ali 'Imran, Al Baqarah 255; not "Surah Al Baqarah" or "Al-Baqarah 255"); a number with two words and another after a comma («3 آل عمران، الصبر»); references with five digits (10:110), a slash (2/255) or a curly apostrophe (Al-’Asr); long phrases with a mistake in them. Such a search still counts, only its text is missing.
  - **Measured.** Of 975,556 phrases of 1 to 12 words from the Quran in two spellings, as if found, 975,486 are sent, 60 are too long and 10 consist of marks only. None that contains a letter is withheld. As if nothing had been found, 231,243 would be withheld, 228,900 of them because they have more than 8 words. Every phrase is decided as in R3 in both cases. Of 98,673 ways to look up a Surah or an Ayah, by name, number or topic, in Arabic and English, 80,273 are sent if something is found and 80,117 if not. Newly withheld are 66 of those with a result, 54 of them with "Ali 'Imran", and 11 without one; newly sent are 500 and 3,231. Of 114,051 phrases with one typing mistake 4 are newly withheld.
  - **It lowers the risk and is no guarantee.** The policy tells visitors so.
- **It cannot disturb the search.** The search runs in its own worker and knows nothing of the filter. The filter runs after the results are set, only while events may be sent, and an error in it goes nowhere. On a workstation it takes about 0.01 ms for an ordinary search and at most about 2 ms for anything, also for a megabyte. In R3 the whole Quran, pasted, held up its result for 16 to 43 ms, and a megabyte of ligatures for 0.8 seconds.
- **Google's own limits.** 100 characters for a value. Google adds that "the encoded URL character length is used when counting character limits", without saying whether that includes search terms. An Arabic letter has six characters in that form, so terms of more than about 16 letters might be cut or dropped. **Check this in staging** (§11) before trusting long terms.

## 7. Environments

| `FATHAKER_ANALYTICS` | Where events go | Allowed in |
|---|---|---|
| unset or `off` | Nowhere. The site contains no Google address | every build; the default |
| `debug` | Memory and console (Android: device log) | private development builds |
| `staging` | The staging property | website with its own ID and exact origin; Android as `com.fathaker.app.staging` |
| `production` | `G-6NHQ4PT7XH` or the live Firebase app | production builds; the website only on `https://fathaker.com` and `https://www.fathaker.com` |

`FATHAKER_ANALYTICS_TARGET` is `web` or `android`. Staging websites also need `FATHAKER_ANALYTICS_ID` and `FATHAKER_ANALYTICS_ORIGIN`. A staging website may not be on `fathaker.com` or below it: use the address that Firebase Hosting gives. Its cookies have their own names and belong to that host only, so the cookies of a parent domain are neither read nor changed. Production keeps `_ga` and `_ga_6NHQ4PT7XH` of V1, so a returning visitor stays one user. Isolation is checked at four points:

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
- **Page views.** Firebase takes a `screen_view` only from an activity that it has seen come to the front, and only while that is there. It is created when the page has confirmed the consent (§4), and by then the activity is in front. **So at every start of the app the pages are sent as the ordinary event `route_view`,** with the same parameters, until the app has been left and opened again, or something else has made Android bring the activity to the front anew. From then on they are `screen_view`. Each page gives one of the two, never both. GA4 does not count `route_view` in "Views".
- **What waiting for the page costs.** The start of the app is not measured by the SDK itself: its engagement time begins when the app is brought to the front the next time. Our own durations (`reading_seconds`, `listen_seconds`) and events are complete, because the page sends them after it has spoken. Radio that runs in a new process without any page is not measured until the app is opened. R2 started Firebase from the stored copy before the page could speak, and that is what the audit found (§17, F3).
- **Identifiers after a withdrawal.** `resetAnalyticsData()` deletes the app-instance ID and what was not sent. Firebase's installation ID is a separate one. Google says that deleting it does not delete Analytics data, and does not say that the reset renews it. We do not delete it, so it may remain until the app's data is deleted. **We do not claim that every identifier disappears.** The reset is part of the withdrawal, so a new consent has a new identifier. Only if Firebase was not running and so could not be told, as with an answer to an earlier question, the reset is done when the user agrees again. That is not done every time, because Google Play services that have only just started carry out the reset after the first new events and delete them. In that rare case the first events after agreeing can be lost. `setAnalyticsCollectionEnabled(false)` stays in force over restarts if the SDK could store it; if not, it does not matter, because the app does not start the SDK without a consent.
- **The radio without its page** reports `/background/` as its page. With the app merely hidden it reports the last page.
- iOS will need a third adapter with the same two functions, `consent` and `log`. Nothing else depends on the platform.

## 9. Without a connection, blocked or broken

- **Website:** Google documents no offline storage for its tag. An event without a connection is dropped. Keeping it would mean a second store of what someone did. Events of the first moments wait in memory for the frame, 20 at most. A tag that has not come after 20 seconds, or arrives emptied by a blocker, counts as failed.
- **So the website never reports being offline while it is offline:** `network: offline` and `error_type: offline` can only arrive from Android. `connection_restored` is sent afterwards and works on both.
- **Android:** the SDK stores events and sends them later; Google ignores those older than about three days. After a withdrawal the reset deletes them. This needs checking on a real property (§11).
- **Not more than Google's tag takes:** it passes on 20 events at once, then 5 a second, and 5,000 a day on one page. What is above that is dropped without a sign. This is in the tag's code, not in Google's documentation, and an experiment confirmed the first two. Nobody uses the app that fast; one of our tests did (§14).
- **Blocked or broken tag:** the frame is removed and tried again after five minutes at the earliest. The app does not notice.
- The radio counters of Phase 6E.1 have their own queue and work the same with and without analytics.

## 10. Settings in GA4

They are in the [GA4 blueprint](phase6e2-ga4-blueprint.md): 28 custom dimensions, of which 18 are needed at the launch, 3 custom metrics, retention, reports and checks. The search term needs none. Nothing in Google Analytics was changed.

## 11. Phase 6E.3 checklist

Nothing here has been created.

- [ ] A separate Google Cloud and Firebase project for staging, not a second app in the live one. Gradle refuses the latter.
- [ ] A separate GA4 staging property with a web stream and an Android stream for `com.fathaker.app.staging`. A place for iOS later.
- [ ] The settings of the [blueprint](phase6e2-ga4-blueprint.md) in that property, before the first event.
- [ ] Build the website with the staging ID and the exact staging origin. Build the APK with `FATHAKER_GOOGLE_SERVICES`. Keep that file out of Git.
- [ ] Firebase Hosting headers for `/analytics/frame.html` as in §7, and `noindex` for the whole site.
- [ ] Realtime and DebugView: every event of §2 once from the website and once from the app, each parameter filled, no duplicates.
- [ ] Search for a phrase of 20, 50 and 100 Arabic letters and see whether "Search term" shows it whole.
- [ ] Look at the raw requests of the staging site and app: Arabic text only as `search_term`, no verse numbers, no address.
- [ ] Android: `route_view` after every start until the app is left, `screen_view` afterwards. Compare the sum with "Views", which has only the second.
- [ ] Android: refuse, end the app, start it again and watch DebugView: nothing, also no `first_open`, `session_start` or `user_engagement`.
- [ ] The `search` event without `search_term` (`term_status` = withheld, too_long, no_text) is counted. Google's description of the event calls the parameter required.
- [ ] The live property shows no event from staging.
- [ ] Withdraw consent offline on Android and connect again: nothing may arrive.
- [ ] Check that the four Firebase values come from the staging project and that no advertising ID is collected.
- [ ] From Phase 6E.1: route `/radio/api/` and measure `TRUSTED_PROXY_COUNT`, add the Hosting rewrite to `/station-shell.html`.
- [ ] Samsung Galaxy S24 Ultra: an hour of radio with the screen off, with calls and Bluetooth, compared with a stopwatch. Battery use with and without consent.

## 12. Privacy policy and stores

For the release phase. Automated tests do not prove legal compliance; the texts need a legal review.

- [ ] Privacy policy. A draft in Arabic is in the app at `/الخصوصية/` and says that it is one. **It must not be published as it is.** Open, marked with square brackets there: who is responsible and how to reach them; hosting provider and its logs; legal basis, data processing agreement and transfer to other countries; rights and how to use them without a known identity; children; date.
- [ ] Data safety form of Google Play. Our reading of the categories, for the owner to confirm:

  | Category | Collected | Why |
  |---|---|---|
  | App interactions | yes, optional | pages, stations, Surahs, durations |
  | In-app search history | yes, optional | search terms |
  | Political or religious beliefs | the careful answer is yes | can be concluded from the use of a Quran app |
  | Device or other IDs | yes, optional | app-instance ID, Firebase installation ID. No advertising ID |
  | Approximate location | yes, optional | concluded by Google from the IP address |
  | Diagnostics | yes, optional | start time, playback and library failures |
  | Name, address, e-mail, telephone, exact location, messages, files | no, **to be confirmed** | never asked; typed ones are filtered, without a guarantee. A declaration does not permit sending them |

  Purpose: analytics. Not sold, not shared for advertising; Google acts as a service provider. Encrypted in transit. The app cannot delete at Google on request, because nobody can be recognized. The radio counters hold no identifier.
- [ ] Listening in the background. The policy names it. The short notice says «مدة الاستماع» and not that this includes the background; its wording is the owner's. Google Play asks for a prominent disclosure of collection that users may not expect, so this belongs in the review.
- [ ] Say in the policy only what is set up by then: 14 months, no advertising features and the terms are planned and not yet configured.
- [ ] Google's data processing terms accepted in the GA4 account.
- [ ] Apple, later: Analytics data in the privacy label, not used for tracking.
- [ ] Whether listening to, searching and reading the Quran can reveal religious belief, which many laws protect specially. This is the main reason why nothing is collected without consent.
- [ ] Children: whether the target audience in the Play Console includes them.

## 13. Cost

| Compressed with gzip | Before 6E.2 | R3, production website | R4, analytics off | R4, production website |
|---|---|---|---|---|
| All JavaScript of the site | 216.8 KB | 233.3 KB | 231.3 KB | 234.3 KB |
| JavaScript of the radio page | 125.9 KB | 133.9 KB | 131.2 KB | 134.2 KB |
| Frame | none | 1.4 KB | none | 1.4 KB, after consent |
| Google's tag, from Google | none | 183 KB | none | 183 KB, after consent |

R2 added about 5 KB to R1, mostly the privacy filter, the policy page and the safer consent. R3 added the order of the choices and more rules of the filter, R4 the rest of both and the record of the search page. R5 adds 0.6 KB for refusals without a revision. None of them has a new dependency.

- **Loading**, measured before R1: the radio page in Chromium on a workstation, median of 10: first paint 52 ms in both cases; ready after 391 ms without analytics and 441 ms with it and consent. The tag came from the same machine, so a real network adds its own time, but nothing waits for it.
- **Search:** from the click until the rows are shown, in Chromium on a workstation with the whole Quran, 15 words 12 times in each of eight runs: median 8.7 ms in R3 and 8.6 ms in R4, and 6.2 and 6.1 ms for more results. In such a quick series, nine to ten searches a second, the slowest twentieth is slower in R4: it takes at least 22.9 ms, and 18.5 ms in R3. A search is not more work than in R3: when the browser is made to clean up between them, the mean is 4.8 ms in R3 and 4.2 ms in R4. But R4 leaves less garbage, so the browser cleans up later, and until then every row that was replaced slows down the next search. The cause is older than this phase: the highlighting of the found words uses live ranges. With fixed ones a search takes 3 to 4 ms in both. This is an optional improvement and was not made.
- **Android, debug APK:** 8,054,515 bytes with analytics off, 8,057,867 with the debug collector, 10,077,771 with Firebase. The SDK adds about 2.0 MB before any shrinking.
- **While listening:** one short timer every 15 seconds. It runs only while a station plays. Battery use was not measured.

## 14. Evidence

**R5:** commit `1f62474403b3caec83301d5b9fe09dcef544815c`, tree `949e840b8b7423c427f65f3a558d3f32e70f89b8`, in clean clones on 2026-12-24. The code is still the same: `41c1873` changed it and was taken back by the next commit, and the others only change documentation.

| Check | Result |
|---|---|
| Type check, `npm test` | pass; 282 passed |
| Order of choices in several tabs: 288 cases of failing parts, 1,061,140 sequences of up to four steps with all 32 combinations of faults, 600,000 random courses of six kinds | in every sequence the last click counts, with the exceptions of §4; no refusal undone that its tab had not warned of |
| Built website in Chromium with a stand-in tag | 54 passed |
| The same with Google's real tag, without a way out of the computer | 54 passed |
| The five scripts of the audit that found R4-A, unchanged, with Google's real tag. One judges what it sees and rejects R4 | pass |
| Android 12 emulator with the real Firebase SDK and an invented configuration: every kind of start, and a refusal while the storage cannot be read, after which it works again | pass, judged by the SDK's log and the events it stored |

The three audit cases of the browser tests fail on R4 as the audit describes: both tabs go back to "allowed", the frame is there, and «مريم» is sent, with the stand-in and with Google's tag.

Not repeated, because R5 changes nothing that they test: the search page, the search filter with its 975,556 phrases, the radio counters and their queue, first installation, the whole product with 604 pages, Phase 6B and 6C, V1, the other checks on the emulator, and everything on the server. Their results are those of R4 and before.

One earlier run is not used. Of the 13 checks of `0feeef8` 12 passed, among them both runs of the built website, the emulator and the scripts of the audit. In two of its 600,000 random courses something was wrong. One is the last point of the list in §19. In the other our own rule for what a tab may show was too strict.

**R4:** commit `cc419f473984afaaa1879c2981738e1e03edc864`, tree `cfb707ae9fcad251a46b7d2a459165ceb6e22a27`, in clean clones on 2026-12-24. Later commits only change documentation.

| Check | Result |
|---|---|
| Type check, `npm test` | pass; 245 passed |
| Order of choices in several tabs: 288 cases of failing parts, every order of four events with all 32 combinations of faults, 300,000 random courses | in every order the last click counts; no refusal undone in any course |
| Search page in Chromium with the real worker: neutral words, and the whole Quran. Every row is compared with the expected ayah | 14 and 15 passed |
| Built website in Chromium with a stand-in tag | 45 passed |
| The same with Google's real tag, without a way out of the computer | 45 passed |
| The scripts of the audit that found R3-A to R3-C, unchanged, and a judgement of what they print | right |
| Search filter: 975,556 phrases of the Quran, as found and as not found | decided as in R3; none with a letter withheld among those found |
| Search filter: names, addresses and codes in 798 variants, 98,673 references, the 84 texts of the audits, time | as §6 says |
| Android 12 emulator with the real Firebase SDK and an invented configuration: every kind of start watched throughout, storage faults, page views, playback service, 122 searches with and without real results, two searches and "more" at once | pass, judged by the SDK's log and the events it stored |
| The same two search checks on an APK of R3 | find R3-B and R3-C, as they should |
| The same emulator with debug analytics: radio with the screen off and the app swiped away, search, Mushaf | pass |
| Whole product with all 604 pages and analytics off: search, Mushaf, playback, offline | pass |
| First installation; offline reliability (6B); browser security (6C); refusal of unsigned content | 9 passed; pass |
| Website of V1, whose search page is in the same file | builds; its two browser tests pass |

Not repeated, because R4 changes nothing that they test: backend, PostgreSQL and security suites of the server, the radio counters end to end and their queue, delivery. Their results are those of R3 and 6E.2.

Two earlier runs are not used. Both were stopped by hand after failures, and what they showed is corrected:

- `abd4e00`: six of 31 checks failed, through faults of our own tests. Three did not start, or not completely, in a checkout where nothing had been built yet: `npm test` and the two runs of the search page. The Android check of the searches took a word of the SDK's own messages for a leak. In the two runs of the built website one or two of thirty searches were missing.
- `5e6fa9a`: two of 18 checks failed, the same two runs, with one search missing in each. The page had handed over all thirty. Google's tag dropped the last one, because the test made them in two seconds (§9). While looking for this we found the defect of our own in §18, about a grant that another tab misses.

**A correction to the tables of 6E.2, R1, R2 and R3 below:** the row "with a stand-in tag" was a second run with Google's real tag. The setting that names the real tag's file applied to the whole qualification, and both runs took the same time. The stand-in had only run during development. It is greedier than Google's tag on purpose, so it can show a leak that the real one does not. R4 is the first phase whose qualification includes it. The output of the tests now says which tag it was.

The scripts of the audits only print what they see and never fail. So we judge what they print, and the same judgement rejects R3.

**R3:** commit `ae4836ea278b0a59873ce556d4ea85bef9cde7a0`, tree `ad4e41a6e557970056a360886478a466984e8e20`, in clean clones on 2026-12-24. Later commits only change documentation.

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

Not repeated, because R3 does not touch them: backend, PostgreSQL and security suites, delivery, fail-closed, V1 PWA, Phase 6B and 6C.

Two earlier runs are not used. `b351901` was stopped after five failed checks; one of them was the defect of our own in §17. In `165fcb6` four of 21 checks failed: a browser test that did not wait for the tag (twice), a case of the Android check that did not create a new activity, and the radio counters while other browser suites ran on the same computer. Alone, the counters passed on the same commit. **The check of R2 "activity destroyed and created again" had not created a new activity either;** it does now.

**R2:** commit `9c33dfba10a7fa4177f412a9d81a2250af780f27`, tree `20a05f7f7b00621cbcff77f55ad688c1a8e3f790`, in clean clones on 2026-12-24. Later commits only change documentation.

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

Not repeated, because R2 does not touch them: backend, delivery, fail-closed, V1 PWA, Phase 6B and 6C. An earlier complete run (`cb5c836`) failed in three browser checks and is not used. The causes: a test that did not wait for a page; a container of another project on the same computer, whose restarts make Chromium abort requests; a second load test of ours; and one missing part of the listening, which led to the defect in §16. The browsers now run in a network of their own.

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
- Firebase with a real project. What Google does with the events, and that the reset after a withdrawal keeps unsent ones from arriving, are known from its documentation only.
- A physical device, calls and Bluetooth during listening, battery use.
- Safari, Firefox, screen readers.
- Firebase Hosting with the header for the frame.
- The hosted GitHub workflows for these commits, because they are not pushed. The backend is unchanged, so its suites were not repeated.

## 15. Google's documentation used

- Website: [page views and enhanced measurement](https://developers.google.com/analytics/devguides/collection/ga4/views), [enhanced measurement settings](https://support.google.com/analytics/answer/9216061), [content security policy](https://developers.google.com/tag-platform/security/guides/csp), [switching the tag off](https://developers.google.com/tag-platform/security/guides/privacy), [consent mode](https://developers.google.com/tag-platform/security/concepts/consent-mode)
- Data: [reserved names](https://support.google.com/analytics/answer/13316687), [personal information](https://support.google.com/analytics/answer/6366371)
- Android: [apps with a WebView](https://firebase.google.com/docs/analytics/webview), [late events](https://support.google.com/analytics/answer/11198161), [data collected automatically](https://support.google.com/analytics/answer/11582702), [advertising ID](https://support.google.com/googleplay/android-developer/answer/6048248)

## 16. The audit of R1 and its corrections

The independent audit (`2a1f157`) blocked R1 with eight findings. Each was reproduced on an unmodified copy of R1 before it was corrected.

| | Reproduced on R1 | Cause | Correction | Tests |
|---|---|---|---|---|
| **M1** Withdrawal undone | With a full storage, the frame, the cookies and a `page_view` came back on the next page | The storage was the only authority and was read again for every event | Completed by R3 (§17, F1 to F3). The page decides, the storage only remembers. Refusal: overwrite, remove, or a cookie that outranks the grant. Channel between tabs. On Android confirmed storing with a second way (§4) | Broken writing, removing, reading, cookies; several tabs; restart; loading tag; frozen page; Android settings that cannot be written |
| **M2** Search from before consent sent | A slow search was reported after the visitor agreed | Consent was checked when the result came, not when the search began | Permits: consent without interruption since the action began | Slow search and slow favorite across consent, withdrawal and new consent |
| **M3** Staging used cookies of `fathaker.com` | The real tag took over the client ID `111111.222222` of the parent domain | Same cookie names, automatic domain | Own names and own host for staging, staging below `fathaker.com` refused, only our two cookies are removed and only on refusal | Real tag on invented HTTPS hosts with cookies of parent, sibling and other sites; client IDs in the requests |
| **M4** No page views on Android | 0 of 4 `screen_view` accepted, "app is in the background" | Firebase was created after the activity was in front and never saw it start | R2: created before the activity is in front, `route_view` where that is impossible. Changed by R3 (§17, F3) | The real SDK in an emulator without a network, judged by the events it stored |
| **M5** Second search had no first selection | Search A, B, back to A, open: `further` | One flag for all searches | The state belongs to each search and goes into its history entry. Completed by R3 (§17, F5) | Interleaved searches, returning, reload, search from before consent |
| **M6** Events with the wrong page | `mushaf_open` was sent with the page of the search | The page was only known after the event | The page is entered just before it is drawn; every event carries `route` | All ways between pages, back, forward, direct entry, media |
| **M7** 3 + 3 seconds became a reading | One `mushaf_reading` of 7 seconds | Short stretches were added up | Each stretch is judged alone | 3 + 3 none, 4 + 5 the second only, modes, consent, idle |
| **M8** Radio starts | A request from before consent got its `radio_play` after it; a cancelled request lived on | No state for "asked, but not told" and none for "given up" | Both states exist in the web page and the service, and share one set of cases | 0, 11.5 and 11.6 seconds, pause before sound, change of station, consent in every state |

**Also corrected (Part 12 of the brief):** time in front starts at zero with every consent; the consent of the app has a number; the app checks events against the list of the website; station numbers up to 2,147,483,647; library actions are reported at their end; an unknown library state is said to be unknown; a tag that does not come is given up after 20 seconds; Firebase is not enabled by an event that arrives after a withdrawal; an activity that stops late does not count as the app being hidden.

**Found by ourselves in R2, corrected and tested:** a tab that had heard of an unstored refusal wrote it over a later grant. On the website, up to 15 seconds of listening were lost when a station was changed or failed before the first count, if its sound had begun at position 0; R1 and 6E.2 had this too.

## 17. The audit of R2 and its corrections

The second audit (`9c33dfb`) confirmed six of the eight findings as resolved and blocked R2 with five. Each was reproduced on an unmodified copy of R2 before it was corrected.

| | Reproduced on R2 | Cause | Correction (R3) | Tests |
|---|---|---|---|---|
| **F1** A late message reverses a newer choice | An old "allowed" cleared a later refusal that could not be stored, and the next page started the tag. An old refusal overwrote a later stored grant | Messages said what was chosen, not when | Every choice has a revision; only a later one counts; a grant is only taken from the storage. Completed by R4 (§18, R3-A) | Messages held back in both orders, repeated grants, refusals without storage, repair, reload |
| **F2** An error while deleting a cookie loses the refusal | With a cookie setter that throws, the refusal was not stored, no message appeared, and the next page started the tag | Deleting cookies, storing and telling others were one chain | Refusal in memory first, then separate steps (§4) | Setter, getter, both, and both with a broken storage |
| **F3** Firebase ran from an old grant | After a refusal that Android could not store, the next start created Firebase with the old grant and measured for about 4 seconds, until the page spoke | The copy in the app could allow by itself | It can only prevent. Firebase is created after the page has confirmed (§4, §8) | The audit's fault with the real SDK, watched all the time: log and both tables of Play services. Also other starts, the service alone, earlier contracts, a page that lost its storage. The rules as Java cases with a disk that fails |
| **F4** Addresses and secrets passed the filter | «عنوان المنزل 12 …», «كلمة مرور …», «رمز التحقق 12 34», a name with a street address were sent on both platforms | Personal text was only looked for without a result, and by single words | Addresses, contacts, named secrets, grouped digits and clear names are withheld whatever was found. Completed by R4 (§18, R3-B) | 62 invented texts with and without a result; 40 ordinary ones; the requests of the real tag; the events in the SDK |
| **F5** A restored search took over the selection of the one before | Search A, start B, leave, go back, open a result of B: `first`, although B was never reported | "Last search" and "last counted search" were stored side by side | One record names the search it belongs to. A search that was still running is restored as `uncounted` (§2) | B after A with and without results, errors, a running search, Back, Reload |

**Found by ourselves in R3, before its qualification:** an earlier state of this correction reset Firebase at every new consent, and lost the first events when Play services started at that moment (§8). A probe now ends them just before the answer.

**Also corrected:** the tidied copy of the search text in the history entry is gone; a warning ends when another tab has stored the refusal; the policy names listening in the background and the event for a favorite station, and says what is planned instead of set up.

## 18. The audit of R3 and its corrections

The third audit (`ae4836e`) found all five reproductions of the second one corrected, and blocked R3 with three findings. Each was reproduced on an unmodified copy of R3 before it was corrected.

| | Reproduced on R3 | Cause | Correction (R4) | Tests |
|---|---|---|---|---|
| **R3-A** A refusal undone by an older grant | A new tab that cannot read cookies, with its clock an hour behind, refuses: the first tab writes its grant again and goes on sending, also after a restart. The same happened in 24 of the 288 cases of §4, with cookies or the storage unreadable from the start | A grant that did not count because something could not be read was not remembered at all. The refusal was therefore dated before it, and the tab with the grant took it for the older choice | The highest revision is remembered whether or not the choice counts. Only a click writes a grant. A stored refusal counts whatever its revision (§4) | The case of the audit in two real tabs, for cookies and for the storage; the 288 cases; late messages in both directions; the same moment; random courses |
| **R3-B** Names, addresses and codes with other spaces or spellings | Two spaces or a nonbreaking space in a full name, "17 canary circle, testville", «١٧ ش الكناري، …», «رمز المصادقة ٣٤ ٥٦» were sent on both platforms, with and without a result | Capitals were looked for in the text as typed, everything else in the tidied text. The rules for addresses knew few suffixes and no abbreviation, and authentication was missing | One form for every check; numbers with a street and a place by their structure; ش and other abbreviations; codes by their label (§6) | The same decision for every kind of space and digit; 30 searches, 15 of them with real results, in the browser and in the Android app; the texts of all audits; the corpus and references of §6 |
| **R3-C** Results of two searches in one list | After الصلاة, a search for موسى and «المزيد» at once: heading and total of موسى, twelve ayahs of الصلاة, then موسى from its 13th result. Opening one of these was reported as the first selection for الصلاة | Heading, total, rows and the next rows were separate variables. «المزيد» took the text of the new search and the offset of the old one | One record holds what is shown and is replaced as a whole. «المزيد» is off while an answer is awaited, belongs to the search that is shown, and only the awaited answer counts (`search-session.ts`) | The case of the audit with the real buttons, with analytics off, allowed and refused; every ayah compared with the expected list, in the whole Quran too; random courses |

**Found by ourselves in R4, corrected and tested:**

- **A tab could miss a new grant.** A refusal that cannot be stored leaves a cookie, and the cookie goes when the visitor agrees again. Another open tab could see the new grant just before the cookie was gone. It took the refusal for the later choice and reported nothing until the next choice or a reload, in 3 of 16 rounds of a browser test under load. A page that was only just opening at that moment could even write the refusal over the grant. Nothing was ever sent against a refusal (§4).
- An Arabic word for a street or a house had to have its number right beside it, so «ميدان الكناري ١٧، الزهور» was sent.
- **R3-C could replace the whole page by an error.** If the two searches had an ayah in common, as عيسى and موسى have, the list had it twice, and the page showed "500 Internal Error". The audit saw that this case did not finish and left the cause open.
- An option changed while the first search was running was ignored. A search whose field had been cleared still showed its results.
- An error inside the filter reached the page as an uncaught error. The results were shown all the same.
- «رقم» kept references like «آية رقم 255» out of the reports.

Two commit messages are not exact. `352af67` says that a pasted book held up its result for most of a second. That is only true for a megabyte of ligatures; the right figures are in §6. `caad852` gives the waiting for the frame as the reason for the missing search. The real one is Google's limit (§9), as `cc419f4` says.

## 19. The audit of R4 and its correction

The fourth audit (`cc419f4`) confirmed the corrections of the search page and of the filter, and blocked R4 with one finding. The auditor's own scripts reproduced it on an unmodified copy of R4 before anything was changed.

| | Reproduced on R4 | Cause | Correction (R5) | Tests |
|---|---|---|---|---|
| **R4-A** The second refusal undone by an older grant | A new tab that cannot read the storage refuses, and it is allowed again in the first tab. The clock is set back by 15 seconds or an hour. Another such tab refuses. The first tab goes on. When the storage of the refusing tab works again, that tab takes the stored grant as well, and a search for مريم is sent | Such a refusal was dated 100,000,000,000,000 milliseconds ahead, to be later than any grant. But the consent after it was dated one later still. From then on both had such numbers, and only the clock told them apart | A refusal without a revision stays pending until a page that can read dates it, or a later click on "agree" ends it (§4). The high number is gone | The sequence of the audit with both clocks, one that stands still and one that is right; ten times in new tabs; answers that are late or lost; tabs that close; every order of arrival; the same moment. In real tabs with both tags, and the first of them in the Android app |

The random courses of R4 did not show this, because they allowed only one refusal without readable storage. That exception is gone, and the courses now repeat exactly this. The same 120,000 of them undo a refusal, lose a consent that every tab heard of, or leave out the message that a refusal may not last, in 552 cases on R4 and in none now.

**Changed on the way:** the message that a refusal may not last now stays until its tab knows that one is stored, and disappears then. In R4 it stayed too long in a tab that could not see that, and it vanished when another tab told of a refusal, stored or not, also after an attempt to agree that could not be saved.

**Found by ourselves while correcting it, and corrected and tested too.** In none of these was anything sent against a refusal. The first three were never in R4.

- Two pages that dated the same refusal could give it different revisions, and the higher one could end a consent given half a second later.
- A page that slept while a refusal was pending could do the same long afterwards.
- What is reported in the moment of agreeing was lost if the tab had refused without readable storage just before.
- A page that did not know how late another refusal was dated could date the next consent before it, if the clock was set back. The visitor then had to agree twice. The first qualification run found this in one of 100,000 courses in which pages sleep.

## 20. What remains

- **Android names most page views `route_view`,** so GA4's "Views" shows too little there. The combined count is complete (§8, [blueprint](phase6e2-ga4-blueprint.md), F).
- If neither storage nor cookies can be written, on Android also not the settings of the app, and no other tab can do it, a refusal holds only until the page or app is started again. The visitor is told.
- Google's tag sends in groups, about every 5 seconds. An event in the last seconds before a reload, a closed tab or a withdrawal can be lost.
- If a tab is behind, cannot store and hears nothing, two tabs can disagree for the moment until one of them looks at the storage. Each looks before every event.
- Sometimes nobody can know which of two choices was the first. Then the refusal counts, in all tabs. The settings show it, and agreeing once more ends it. This happens
  - if a tab hears of a refusal without a revision only after the visitor has agreed again, because it slept, and the tab that refused is closed or sleeps itself. Then nobody can say how old that refusal is;
  - if a tab that knows of such a refusal slept while the visitor agreed again, and the tab of that consent is closed or loaded again before it can be asked;
  - if the two clicks are less than 0.3 seconds apart, if a message takes longer than that, for example because a tab is busy, or if the visitor agrees within the very milliseconds in which another tab dates or stores the refusal;
  - if a refusal has a revision but is not in the storage, because it could not be stored or because a failed attempt to agree removed it, the tabs that know of it sleep or are busy, and the clock is set back before the visitor agrees.

  In random courses made to break everything at once, messages too, this happened to 232 of 2,780 consents, and to 649 of 2,778 with R4. Where every tab hears of every click it happened to none.
- **Known and not corrected in R5,** found after its qualification. Neither sends anything against a refusal, and R4 has both. The private record holds a correction that has not been qualified.
  - A later consent can also be lost although its tab could say that it came later, if only a sleeping tab knows of the earlier refusal: after a failed attempt to agree in the refusing tab and a clock set back, or if the disk is full and the visitor confirms a consent that is already stored. Agreeing once more ends it.
  - After a failed attempt to agree, the message that analytics stayed off can stay although the consent from before counts again.
- A tab that is opened while a refusal is not stored yet may send for some milliseconds, until another one has told it. That takes longer if the only page that knows of the refusal is asleep or busy.
- The message that a refusal may not last can stay although it need not. If the tab that dates the refusal cannot store it and a third one does, it stays until the refusing tab can read again. If two tabs store their choices before either has seen the other's, it can stay until the next choice.
- If the visitor deletes the data of the website, an open tab that goes by a refusal tells it to new tabs. So nobody is asked again as long as such a tab is open. A consent is never passed on like that.
- A refusal without a revision makes every open tab that can read the storage ask all others once. With 30 other tabs these were 957 short messages in a simulation, with two nine.
- Not tested in a browser: a page change that takes long while the consent changes. It rests on the same code as tested cases.
