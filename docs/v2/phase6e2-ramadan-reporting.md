# Comparing Ramadan seasons in GA4

For the owner. It needs only Google Analytics and a spreadsheet. The setup is in the [GA4 blueprint](phase6e2-ga4-blueprint.md).

## The one habit that matters

**Export the numbers in the week after each Ramadan** and keep the files. Standard reports keep sums beyond the 14 months, but Google does not say for how long custom dimensions such as station or Surah stay in them, and Explorations end after 14 months. A saved file does not depend on that.

Explorations of one Ramadan can still be opened during the next one, about 354 days later, and for roughly two months after it. That is the only time to compare two seasons in full detail.

## Dates

Calculated with the Umm al-Qura calendar. Countries that decide by sighting can differ by a day. **Use the dates that applied to most of your visitors and write them down.**

| Ramadan | First day | Last day | Days |
|---|---|---|---|
| 1447 | 18 February 2026 | 19 March 2026 | 30 |
| 1448 | 8 February 2027 | 8 March 2027 | 29 |
| 1449 | 28 January 2028 | 25 February 2028 | 29 |
| 1450 | 16 January 2029 | 13 February 2029 | 29 |
| 1451 | 5 January 2030 | 3 February 2030 | 30 |
| 1452 | 26 December 2030 | 23 January 2031 | 29 |
| 1453 | 16 December 2031 | 13 January 2032 | 29 |

2030 has two Ramadans, and from 1452 on a season crosses into a new year. So name them by the Hijri year. 1447 was before V2 and cannot be compared with it (step 6).

## Procedure

1. **Mark the dates** in GA4 with annotations: first day, last day, start of the last ten, and every release or outage. A title may have 60 characters.
2. **Choose the exact range** of the season as a custom date range. Do not use "Previous year": it compares the same Gregorian dates, and Ramadan moves by 10 to 12 days. GA4 offers no free second range in standard reports, so run each report once per season.
3. **Export** each report of the table below as CSV, once for the season and once for the 30 days before Shaban. The second is the ordinary level. Shaban itself already rises.
4. **Divide by the days,** because a season has 29 or 30:
   - Events, sessions, listening time: total ÷ days.
   - Daily active users: add up the users of each day, then ÷ days.
   - Users of the whole season: take GA4's number for the range. **Never add up daily users** to get it.
5. **Compare two figures:** the daily average against last season, and the season against its own ordinary level. The second is fairer when the number of visitors has changed in general.
6. **Check what else changed:** a new app, a changed consent question, an outage, other stations. V1 counted everybody, V2 only those who agree. Do not compare across that line.

**Example with invented numbers.** 1448: 58,000 hours in 29 days = 2,000 a day. 1451: 66,000 hours in 30 days = 2,200 a day. Growth is 10 %, not the 14 % of the totals.

## Parts of the month

| Part | Range |
|---|---|
| First ten | Day 1 to 10 |
| Last ten | Day 21 to the last day: 9 days in a month of 29, 10 in one of 30. Always divide |
| Fridays | Four or five. Use the average per Friday, against the average of the other days |

GA4's days run from midnight to midnight in the time zone of the property. A night of Ramadan is split over two days, and visitors in other countries appear at the property's hour. The hours around iftar and suhur therefore blur when visitors come from many countries. Filter by country for a clear picture.

## Which report for which question

"Standard" remains available after 14 months. "Custom" needs the definitions registered beforehand.

| Question | Where | Needs |
|---|---|---|
| Daily active and total users | Standard: Acquisition or Engagement overview, by date | nothing |
| New and returning users | Standard: Retention overview | nothing |
| Sessions, engagement | Standard: Engagement, Traffic acquisition | nothing |
| Website against Android | Standard: add the dimension Platform | nothing |
| Tab against installed web app | Standard, own report by App mode | custom `app_mode` |
| Searches and their success | Standard: Events, three event names | nothing |
| Listed search terms, Surahs, Ayahs | Standard, own reports | custom `quran_term`, `surah_id`, `ayah_number` |
| Use of the Mushaf | Standard: Events, `mushaf_open` | nothing |
| Reading time | Standard, own report | custom metric `reading_seconds` |
| Popular stations | Standard, own report | custom `station_id` |
| Total and average listening | Standard, own report, then ÷ `radio_play` | custom metric `listen_seconds` |
| Ready offline | Standard, own report by users | custom `library` |
| First against last ten days | The same reports with those ranges | as above |
| Fridays, hours of the day | Exploration with day of week and hour, or standard by date and a spreadsheet | within 14 months |
| Several visits to the Mushaf | Cohort Exploration | within 14 months |

## Sheet to keep

One row per season and platform:

`hijri_year, first_day, last_day, days, platform, total_users, sum_daily_active_users, sessions, engagement_seconds, radio_play, listen_seconds, background_seconds, mushaf_open, reading_seconds, quran_search, quran_search_empty, search_result_first, library_ready_users, library_status_users, app_version, notes`

And one file each for stations, Surahs and terms, with event count, users and listening time.

No Hijri calendar was added to the app for this. The dates are needed once a year and only in the reports.
