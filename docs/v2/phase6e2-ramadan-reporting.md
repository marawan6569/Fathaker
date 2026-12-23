# Comparing Ramadan seasons in GA4

For the owner. It needs only Google Analytics and a spreadsheet. The setup is in the [GA4 blueprint](phase6e2-ga4-blueprint.md).

## The one habit that matters

**Export the numbers in the second week after each Ramadan** and keep the files. Not earlier: Google needs one to two days, and late events can be added for some days more. The export is done by hand and is optional; nothing in Fathaker does it. Standard reports keep sums beyond the 14 months, but Google does not say for how long custom dimensions such as station or Surah stay in them, and Explorations end after 14 months. A saved file does not depend on that.

Production keeps detailed data for 14 months, staging for 2. Explorations of one Ramadan can therefore still be opened during the next one, about 354 days later, and for roughly two months after it. That is the only time to compare two seasons in full detail.

## Dates

Calculated with the Umm al-Qura calendar, for planning only. **For the report use the days that were really observed** and write them down.

- Countries can begin a day apart and have 29 or 30 days. Take the dates of the country with most visitors for the whole report. For another country make a second report with its own dates and the filter Country. Never mix two calendars in one figure.
- GA4's days run from midnight to midnight in the time zone of the property, for every visitor. A night of Ramadan is split over two days, and visitors far away appear at the property's hour. Look at iftar and suhur only per country. Do not change the time zone between two seasons.

| Ramadan | First day | Last day | Days |
|---|---|---|---|
| 1447 | 18 February 2026 | 19 March 2026 | 30 |
| 1448 | 8 February 2027 | 8 March 2027 | 29 |
| 1449 | 28 January 2028 | 25 February 2028 | 29 |
| 1450 | 16 January 2029 | 13 February 2029 | 29 |
| 1451 | 5 January 2030 | 3 February 2030 | 30 |
| 1452 | 26 December 2030 | 23 January 2031 | 29 |
| 1453 | 16 December 2031 | 13 January 2032 | 29 |

2030 has two Ramadans, and from 1452 on a season crosses into a new year. So name them by the Hijri year. 1447 was before V2 and cannot be compared with it (see "What spoils a comparison").

## Procedure

1. **Mark the dates** in GA4 with annotations: first day, last day, start of the last ten, and every release or outage. A title may have 60 characters.
2. **Choose the exact range** of the season as a custom date range. Do not use "Previous year": it compares the same Gregorian dates, and Ramadan moves by 10 to 12 days. GA4 offers no free second range in standard reports, so run each report once per season.
3. **Export** each report of the table below as CSV, once for the season and once for the 30 days before Shaban. The second is the ordinary level. Shaban itself already rises.
4. **Divide by the days,** because a season has 29 or 30:
   - Events, sessions, listening time: total ÷ days.
   - Average daily active users: add up the users of each day, then ÷ days.
   - Different people of the season: take GA4's number for the whole range. **Never add up daily users** to get it: someone who came on 20 days would count 20 times.
5. **Build rates from totals.** Success rate of the season = all successful searches ÷ all searches. Not the average of 29 daily rates, because a quiet day would then weigh as much as a busy one. The same for listening per start and for website and Android together.
6. **Compare two figures:** the daily average against last season, and the season against its own ordinary level. The second is fairer when the number of visitors has changed in general.
7. **Look through the next section** before writing down a conclusion.

**Example with invented numbers.** 1448: 58,000 hours in 29 days = 2,000 a day. 1451: 66,000 hours in 30 days = 2,200 a day. Growth is 10 %, not the 14 % of the totals.

## Parts of the month

| Part | Range |
|---|---|
| First ten | Day 1 to 10 |
| Last ten days | The last ten days that were observed: day 20 to 29, or 21 to 30. Always ten, so the two parts compare directly |
| The last ten nights | They begin with the evening before day 21, so in a month of 29 there are nine. Use the same choice every year |
| Fridays | Four or five. Use the average per Friday, against the average of the other days |

## What spoils a comparison

| Reason | What to do |
|---|---|
| **V1 against V2.** V1 counted everybody, V2 only those who agree | Do not compare across that line |
| **Share of people who agree.** It is not measured, because that would mean collecting before consent. If it changes, numbers change without any change in use | Compare rates and daily figures per user rather than totals. Note every change of the question |
| **V2 or Android begins during the season** | Compare only complete days after the start with the same days of the other season, and say so |
| **Outage or wrong setup** | Leave those days out of the total and of the number of days. Do not fill them with guesses |
| **Another version of the app** | Look at the report by App version. A new event has no past |
| **Website and Android** measure differently ([blueprint](phase6e2-ga4-blueprint.md), N) | Compare each with itself |
| **Search terms** | Only texts that passed the filter, and rare ones may be in "(other)" or withheld. A longer range hides more. Compare the ranks of the frequent ones and note the share of suppressed texts. Take totals from `search` without the terms |
| **Small numbers** | GA4 withholds rows with few users. A missing station does not mean zero |

## Which report for which question

"Standard" remains available after 14 months. "Custom" needs the definitions registered beforehand.

| Question | Where | Needs |
|---|---|---|
| Daily active and total users | Standard: Acquisition or Engagement overview, by date | nothing |
| New and returning users | Standard: Retention overview | nothing |
| Sessions, engagement | Standard: Engagement, Traffic acquisition | nothing |
| Website against Android | Standard: add the dimension Platform | nothing |
| Tab against installed web app | Standard, own report by App mode | custom `app_mode` |
| Searches | Standard: Events, `search` | nothing |
| Success, suppressed texts | Standard, own reports | custom `results`, `term_status` |
| Frequent search terms, found or not | Standard, own report by GA4's Search term. Exploration for detail | nothing; `results` for "not found" |
| Surahs, Ayahs | Standard, own reports | custom `surah_id`, `ayah_number` |
| Use of the Mushaf | Standard: Events, `mushaf_open` | nothing |
| Reading time | Standard, own report | custom metric `reading_seconds` |
| Popular stations | Standard, own report | custom `station_id` |
| Total listening, and per start | Standard, own report; sum of seconds ÷ count of `radio_play` | custom metric `listen_seconds` |
| Ready offline | Standard, own report by users | custom `library` |
| First against last ten days | The same reports with those ranges | as above |
| Fridays, hours of the day | Exploration with day of week and hour, or standard by date and a spreadsheet | within 14 months |
| Coming back to open the Mushaf, or to read | Cohort Exploration with `mushaf_open`, or with `mushaf_reading` | within 14 months |
| Longer, shorter or freer analysis | Exploration | within 14 months, sampled for very large numbers |

## Sheet to keep

One row per season and platform:

`hijri_year, calendar_country, first_day, last_day, days, days_left_out, platform, season_users, sum_daily_active_users, sessions, engagement_seconds, radio_request, radio_play, listen_seconds, background_seconds, mushaf_open, reading_seconds, searches, searches_without_result, searches_text_suppressed, searches_with_text, search_result_first, library_ready_users, library_status_users, app_versions, consent_question, exported_on, notes`

And one file each for stations, Surahs and search terms, with event count, users and listening time.

No Hijri calendar was added to the app for this. The dates are needed once a year and only in the reports.
