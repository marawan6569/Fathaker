# Fathaker V2 — Phase 6: Final Integration & Qualification

## Subphase Progress Ledger

| Subphase | Scope | Status |
|---|---|---|
| **6A — Product Integration, Feature Parity & Unified Search** | Integrate Quran Core, MushafReader, Search Worker, Mutashabihat, Radio, Audio, Favorites/Bookmarks, Offline Installer, Sources & Credits into actual SvelteKit product (`:4200`); resolve all 24-surface UI/UX regressions; implement partial-diacritic exact highlighting and unified Uthmani + Imla'i default search | **OWNER ACCEPTED — CLOSED** (checkpointed on `origin/v2` @ `925a94e`; `main` unchanged; public deployment NOT authorized) |
| **6B — Offline Reliability & Content Lifecycle (Revised Scope)** | Production `main` local-storage audit; zero stray v1 DB; atomic install/activation; resumable pack+font recovery; safe updates & offline rollback; cross-tab pinning, Web-Lock-backed live leases & atomic GC; storage quota management; missing/corrupted asset self-healing (incl. canonical pack SHA-256); atomic multi-tab personal writes; fenced fallback locks across IDB & async Cache Storage GC; app-shell/release compatibility; real POSIX `SIGKILL` mid-install & mid-update recovery *(schema-v1 migration removed per owner)* | **OWNER ACCEPTED — CLOSED** (checkpointed on `origin/v2`; `main` unchanged; public deployment NOT authorized) |
| **6C — Security, Content Authenticity & Publishing** | Detached Ed25519 signing (`fathaker-sig-v1`), pinned trust roots + `@noble/ed25519` WebView 91 fallback, monotonic anti-replay & authenticated rollback (existing channel + target manifest), single-read verified content consumption & compile-time trust-domain isolation, PostgreSQL DB-level immutability (`0007` + `0008`: `32` triggers, `21` trigger + `9` helper functions in `quran_core_guard`), `check_pg_runtime_security` preflight, Neon role-separation runbooks, Capacitor CLI `tar@8.1.8` remediation, CSP/SW hardening, fail-closed rights audit, 13-gate Chromium + PG17 + API 31 emulator qualification | **OWNER ACCEPTED — CLOSED** (checkpointed on `origin/v2`; `main` unchanged; live Neon, production keys, rights clearance, scholarly approval remain pending; public deployment NOT authorized) |
| **6D — Mobile & Platform Qualification** | Capacitor 8.7.1 / AGP 8.13.0 / Gradle 8.14.3 / SDK 36 / minSdk 24 upgrade (zero `tar` overrides, `0` npm vulns); integrated schema-v2 Android APK with bundled signed core library (Strategy A vs B benchmarked); Cache Storage offline font loader; edge-to-edge safe areas & WebView 91 visual fixes; autonomous Media3 full-queue playback (`120`-track emulator / `6,236`-track unit); immersive printed Mushaf (`+24.4%` font size, `100%` usable height, `0.0 px` zero-reflow overlays, 3s auto-hide, native system bars), reversed RTL swipe (`LEFT->RIGHT` next, `RIGHT->LEFT` prev), pinned private signing cert (`1d8a24ea...`), strict Surah/Ayah action-panel mutual exclusion (`vc4`), and strict 5-level Android Back hierarchy with zero Mushaf page turns & Search snapshot preservation (`vc5`); `12/12` embedded WebView emulator gates + **physical Samsung Galaxy S24 Ultra owner acceptance (`versionCode 5`)**; iOS/WebKit readiness audit (`UNRUN`) | **OWNER ACCEPTED — CLOSED (Implemented Android Scope, checkpointed on `origin/v2`)** (`main` unchanged; iOS/Xcode, live TalkBack, production update channel, store signing, live Neon, prod keys, rights, scholarly approval & deferred external ayah audio remain explicitly open/unrun) |
| **6E.0 — Project Separation, Licence Reassessment & Release Roadmap Reset** | Officially removed QQL, QME, linguistic search, and morphology reconciliation from active Fathaker V2 roadmap (future independent projects); permanently archived experiment on `experimental/quran-morphology` (`3d15f5f`, `ARCHIVED — EXPERIMENTAL / NOT OWNER ACCEPTED / PENDING SECOND INDEPENDENT AUDIT / NOT PART OF FATHAKER V2 RELEASE`) + verified offline Git bundle (`3d813b57...`); restored local `v2` to accepted Phase 6D (`d2693bf`); verified `0` experimental dependencies; assessed standalone portability of `H6`/`M6`/`L2` (scheduled for `6E.0B`); reassessed all Phase 6D resources against live primary-source QUL `?tab=licence` pages & font name tables (`2026-12-22`); verified restored baseline across SQLite (`145` ran), isolated PG17 (`145/145`), Node (`24/24` incl. 296/604/83,668 oracles), PWA + Web Locks, and real Chromium (`6A`/`6B`/`6C`/fail-closed) | **OWNER ACCEPTED — CLOSED** (authorized non-force closure push to `origin/v2` only; `main` untouched; experimental branch unpushed) |
| **6E.0B — Focused Release Integrity Hardening** | Clean, morphology-free implementation of `H6` (authenticated build-time packaging, `verify-v2-bundle.mjs`, optional-pack eligibility, source-attribution closure, atomic staging, Android `build-debug.sh` gate), `M6` (exact 32-trigger / 30-function Phase 6D `0008` PG preflight inventory), and `L2` (effective PG `HOST`/`PORT`/`OPTIONS` socket resolution & advisory-lock cluster-identity proof); early licence follow-ups scheduled before `6E.3` (`quran-search.legacyCompat`, `qul-quran-metadata-sajda`, KFGQPC derived-search-index review) | **NOT ACCEPTED — SUPERSEDED BY 6E.0B-R1** *(independent audit: `H6` BLOCKED, `M6` PASS, `L2` BLOCKED)* |
| **6E.0B-R1 — Independent Audit Remediation & Release Integrity Qualification** | Addresses every audited `H6` and `L2` defect and the two `M6` follow-ups: content-free shells, one verified snapshot from repository to APK, publication policy read from the records, working direct-manifest installs, clean-checkout builds, one source for the Android client mode, and PostgreSQL targets that must be declared disposable. Every negative test asserts its exact rejection reason and has a valid control. Qualified from a clean clone of commit `b1088b9` ([security document, §11](quran-core-phase6c-security.md)) | **NOT ACCEPTED — COMPLETED BY 6E.0B-R2** *(second independent audit: `H6.3` and `L2.2` BLOCKED, all other findings PASS)* |
| **6E.0B-R2 — Final Focused Remediation** | Corrects the two findings that the second audit blocked, and one concern from its source review: approved Mutashabihat ranges must be canonical words of the same release (`H6.3`), every Django connection of a disposable run uses exactly the validated PostgreSQL endpoint (`L2.2`), and a web build replaces only an output that a build wrote completely. Qualified from a clean clone of commit `762f2b3` ([security document, §11](quran-core-phase6c-security.md)) | **NOT ACCEPTED — COMPLETED BY 6E.0B-R3** *(independent audit: `H6.3` and `L2.2` PASS, deletion of replaced web outputs BLOCKED)* |
| **6E.0B-R3 — Focused Filesystem Remediation** | The web builder no longer deletes a replaced output. It keeps it beside the new one and reports the path, so a directory that changes during the replacement cannot redirect a deletion. Checked from clean clones of commit `feec984` ([security document, §11](quran-core-phase6c-security.md)) | **IMPLEMENTED — PENDING FOCUSED INDEPENDENT VERIFICATION** *(local-only on `v2` above `origin/v2@3dec490`; NOT pushed)* |
| **6E.1–6F — Active Fathaker V2 Release Roadmap** | `6E.1` Live Radio Services · `6E.2` Unified Analytics (`G-6NHQ4PT7XH` prod / separate staging) · `6E.3` Isolated Staging & E2E Qualification (`com.fathaker.app.staging`, precedes 6E.4) · `6E.4` Dedicated Fathaker Recitation System · `6E.5` Integrated Release Qualification · `6E.6` Release Candidate · `6E.7` Google Play Testing · `6E.8` Production Launch · `6F` Post-Launch | **PLANNED — ZERO DEPENDENCY ON QQL / QME / MORPHOLOGY** (see [Phase 6E Master Release Roadmap](phase6e-master-plan.md)) |

---

## Owner Acceptance Disposition (Phase 6A Closure)

| Scope Item | Final Disposition | Notes |
|---|---|---|
| **Phase 6A** | **OWNER ACCEPTED — CLOSED** | Approved after owner personal review of live integrated product (`http://127.0.0.1:4200/`) and interactive report (`http://127.0.0.1:4195/#p6`). Authorized for checkpoint push to `origin/v2` only (`main` untouched; no public deployment). |
| **UI/UX and feature parity** | **ACCEPTED** | All 24 product surfaces verified against approved `6659a76` (`d3ef348`) baseline on top of preserved schema-v2 Quran Core + Digital Khatt V2 + Madani Cartouche. |
| **Unified Uthmani and Imla'i search** | **ACCEPTED** | Default `norm-v1` transparently queries both `qpc_hafs` and `legacyCompat.display` (`0` extra pack bytes), deduplicated by canonical ayah ID, `norm-v2` strictly opt-in, `296/296` historical oracles preserved on `legacy_compat`. |
| **Partial-diacritic matching and precise highlighting** | **ACCEPTED** | Order-independent partial-diacritic constraints, strict sukun vs. KFGQPC Sifr Mustadir separation, 6,236/6,236 DP token alignment + >97.9% strict Quranic character alignment, and shaping-safe `CSS.highlights` sub-ligature highlighting. |
| **Real external Quran audio verification** | **DEFERRED BY OWNER** | **NOT passed / NOT claimed as passed.** Browser suite verifies playback UI & cross-route player continuity strictly via a controlled `/tone.wav` loopback fixture; live external audio URL availability is explicitly deferred by the owner. Existing audio architecture, canonical ayah mappings, reciter identities, playback controls, and downloaded-audio compatibility are preserved untouched. |
| **Dedicated Fathaker Recitation System** | **FUTURE DEVELOPMENT** | Planned future milestone replacing reliance on external third-party Quran audio hosts. |

### Phase 6A Commit Ledger on `v2` (from `3b2bab011afe86378fa3e86d5687d7b8c15bb422`)

| Commit | Change |
|---|---|
| `eabe254` | Integrate schema-v2 runtime, offline provider, and `MushafReader` into product routes |
| `673a913` | Integrate schema-v2 search worker, Mutashabihat, homepage, favorites/bookmarks, and offline sources |
| `b70c77d` | Add integrated v2 product build, preview server (`:4200`), worker isolation, and Playwright qualification suite |
| `4087b03` | Initial Phase 6A checkpoint (rejected by owner; preserved in history) |
| `41da45c` | Restore complete-ayah `contains`/`prefix`/`suffix`/`exact` matching, highlighting, and approved search UI |
| `4938f79` | Restore approved Mushaf product shell (`variant="product"`), Ayah Action Bar, Mutashabihat modal, and whole-product UX parity |
| `7f747ff` | Add Quran search parity oracles, full 604-page product suite, and production fail-closed browser test |
| `c5255a7` | Record Phase 6A feature parity audit, UI/UX regression corrections, and re-review handoff |
| `0b64901` | Implement diacritic-aware partial search, authoritative `matchRanges`, and shaping-safe `CSS.highlights` |
| `c62a47e` | Add independent diacritic-aware partial search and sub-ligature highlighting regression tests |
| `8d7ce39` | Document Phase 6A diacritic-aware search, exact highlighting, and verification evidence |
| `a942ab1` | Unify Uthmani and Imla'i default search, separate sukun/Sifr Mustadir, and add verified token/char alignment |
| `6260f39` | Add full-corpus unified Uthmani+Imla'i, partial alignment, and sukun/Sifr Mustadir regression tests |
| `277a76a` | Document unified Uthmani+Imla'i Quran search, corpus audit, and Phase 6A verification evidence |
| Closing commit | Final Phase 6A owner acceptance closure, dispositions, portable review archive reference, and Phase 6B readiness (resolve exact SHA with `git rev-parse HEAD`). |

---

## Owner Feedback & Regression Audit Baseline

- **Owner-approved UI/UX baseline:** `6659a761a0f4ebd72f931e599b941926a911f5e5` (runtime commit `d3ef3489c68320fc237f294e0416bd31fdcbea27`).
- **Initial Phase 6A checkpoint (rejected by owner):** `4087b037f783e67f3243422568fee1b4ee31dda2`.
- **Audit scope:** All 24 user-facing product surfaces compared across the approved `6659a76` baseline, schema-v1 compatibility build, rejected `4087b03`, and corrected schema-v2 integrated product. Full 24-area matrix and 3-way visual comparisons are published in `http://127.0.0.1:4195/#p6`.

### Root Causes Identified & Corrected (Preserving Quran Core Schema-V2 Architecture)

1. **Quran Search — Restored Complete-Ayah Matching & Simplified UI (`src/lib/v2/search.ts`, `src/lib/v2/search.worker.ts`, `src/routes/verses/search/+page.svelte`):**
   - Removed the confusing 3-option technical selector (`عثماني مطوّع` / `دون تشكيل` / `إملائي`) and developer `(X ms)` latency counter from the primary UI.
   - Implemented complete-ayah `matchMode: "contains" | "prefix" | "suffix" | "exact"` across ALL search profiles (`uthmani_folded` [`norm-v1` / opt-in `norm-v2`], `uthmani_no_tashkeel`, `legacy_compat`) — strictly against single complete ayahs with zero per-word splitting and zero cross-ayah matches.
   - Restored the approved 3-option primary segmented bar (`تحتوي على` / `تبدأ بـ` / `تنتهي بـ`) with dynamic placeholders, clear input button, Enter-to-search, and `norm-v1` as recommended default (never silently activating experimental `norm-v2`).
   - Restored Advanced Search Ayah Range (`نطاق الآيات`: `من آية` – `إلى آية`), combined seamlessly with Surah, Canonical 1421H Page (`1..604`), Juz (`1..30`), Sajda-only, optional whole-ayah exact match (`مطابقة نص الآية كاملاً` — documented enhancement), Clear/Reset, and plain-Arabic matching precision options (zero internal algorithm names in the primary UI).
   - Restored byte-faithful exact substring highlighting and intelligent partial-diacritic matching (owner follow-up above `c5255a7`), fixed the `"Fathaker-UthmanicHafsV22"` font-family + background font warming, added `offset` pagination across all 6,236 ayahs (removing the 120-hit cap), cleaned card actions (Play/Heart/Copy icons in header + approved 2-button `متشابهات` / `في المصحف` footer), and restored SvelteKit `snapshot()` with plain non-proxied query objects so Browser Back/Forward preserves search results cleanly.

2. **Diacritic-Aware Partial Search & Shaping-Safe Exact Substring Highlighting (Owner Follow-Up Above `c5255a7`):**
   - **Root causes fixed:**
     1. *Whole-word over-highlighting:* `highlightV2DisplayText()` previously expanded every match span to full display word boundaries and ran independently in the UI; moreover, inline `<mark>` tags break partial highlighting inside multi-letter OpenType GSUB ligatures such as `بِسۡمِ` in `UthmanicHafs_V22.woff2`.
     2. *Explicit query diacritics ignored:* `searchV2Corpus()` previously stripped all Unicode `\p{Mn}` combining marks before matching against pre-stripped arrays, making `بِ`, `بَ`, `بُ`, `بْ`, and `ب` return identical results.
   - **Matching algorithm (`tokenizeSearchUnits()` & `searchV2Corpus()` in `src/lib/v2/search.ts`):**
     - Segments canonical `qpc_hafs` text and queries into profile-normalized base units with order-independent 16-bit diacritic bitmasks (`MARK_FATHA`, `MARK_KASRA`, `MARK_DAMMA`, `MARK_SUKUN`, `MARK_SHADDA`, `MARK_FATHATAN`, `MARK_DAMMATAN`, `MARK_KASRATAN`, `MARK_DAGGER_ALIF`, `MARK_MADDAH`) and exact UTF-16 `[start, end)` grapheme-cluster spans covering every base letter + all attached combining marks.
     - Verified **0 diffs across all 6,236 ayahs** between `tokenizeSearchUnits().map(u => u.base).join("")` and pre-indexed `uthmaniFoldedByAlgorithm["norm-v1"]`, `["norm-v2"]`, and `uthmaniNoTashkeel`.
     - Zero extra content-pack bytes: unvocalized queries run purely on pre-indexed base arrays (`< 1.5 ms` engine / `9–30 ms` browser E2E) and extract exact `[start, end)` spans only for the 12 paginated hits; vocalized queries pre-filter on base arrays and match `(src.marks & qry.marks) === qry.marks` against lazily cached per-ayah `Uint16Array` bitmasks (~400 KB RAM in Web Worker; `66.3 ms` cold on `بِ`, `12–27 ms` warm browser E2E across all single-char queries).
   - **Source-backed Quranic diacritic equivalence policy (audited across all 83,668 `qpc_hafs` tokens):**
     - *Short vowels (`َ`, `ِ`, `ُ`):* Enforced when explicitly typed; unconstrained when omitted; distinct from tanween/sukun.
     - *Sukun (`ْ` `U+0652` ↔ `ۡ` `U+06E1`) vs. KFGQPC Sifr Mustadir (`MARK_SILENT_ZERO`):* Full-corpus audit proved `qpc_hafs` `U+06E1` (`37,148` occurrences) matches `legacyCompat.display` `U+0652` (`37,148` occurrences) **1-to-1 across the entire Quran**, whereas `qpc_hafs` `U+0652` (`3,988` occurrences) occurs **100% exclusively on silent `ا` (3,722), `و` (255), or `ي` (11)** (KFGQPC Sifr Mustadir, e.g. `أُوْلَٰٓئِكَ`, `ءَامَنُواْ`, `0` occurrences in `legacyCompat.display`). They are therefore **strictly separated** into `MARK_SUKUN` vs. `MARK_SILENT_ZERO`: ordinary keyboard `وْ` matches only genuine pronounced sukuns (`2,097` ayahs) and **excludes silent `أُوْلَٰٓئِكَ` (`2:5`)**, while pasted KFGQPC text containing `U+06E1` (`تُفۡسِدُواْ`) treats `U+0652` on `ا/و/ي` as a non-blocking silent-letter annotation so canonical copy-paste searches still match cleanly.
     - *Tanween (`ً`/`ٌ`/`ٍ`):* Maps standard izhar (`U+064B/4C/4D`), KFGQPC idgham/ikhfa open tanween (`U+0657` `هُدٗى`, `U+065E` `غِشَٰوَةٞ`, `U+0656` `ظُلُمَٰتٖ`), Unicode open tanween (`U+08F0..F2`), and Iqlab tanween (`َ+ۢ` `أَبَدَۢا`, `ُ+ۢ` `أَلِيمُۢ`, `ِ+ۭ` `كَافِرِۭ` — upgrading and clearing the plain vowel bit so plain `أَلِيمُ` does not falsely match tanween `أَلِيمُۢ`).
     - *Shadda, dagger alif (`ٰ`), maddah (`ٓ`):* Enforced when typed (order-independent: `\u0651\u0650` === `\u0650\u0651`), unconstrained when omitted (`رَبّ` matches `رَبِّ` and `رَبَّ`; `الرَّحْمَنِ` matches `ٱلرَّحۡمَٰنِ`).
     - *Non-vowel Quranic annotations, tatweel & CGJ:* Waqf/recitation marks (`U+06D6..DB`, `U+06DC`, `U+06DF`, `U+06E0`, `U+06E4`, `U+06EA`, `U+06EC`) and `U+034F` CGJ never block vowel matching and remain attached to their base cluster (zero detached diacritics). Tatweel carriers (`ـٔ`, `ـۧ`, `ـۨ` in `بِـَٔايَٰتِ`) never leak vowels onto preceding letters; visual kashida vowel (`كـَلَّا`) binds cleanly to `ك`.

3. **Unified Uthmani + Imla'i Default Search & Verified Orthographic Highlighting (Owner Follow-Up Above `8d7ce39`):**
   - **Root cause fixed:** Searching ordinary Arabic Imla'i spellings (`الصلاة`, `الزكاة`, `الحياة`, `الربا`, `الكتاب`, `السماوات`, `العالمين`, `القرآن`, `يا أيها الذين آمنوا`) returned `0` results under default search because default search only queried Uthmani-derived `uthmaniFoldedByAlgorithm["norm-v1"]`.
   - **Full-corpus orthographic audit (all 6,236 ayahs / 77,432 semantic words):**
     - `5,869` ayahs have 1-to-1 word correspondence between `qpc_hafs` and `legacyCompat.display` (containing **`6,730` divergent word occurrences across `2,054` unique word pairs** such as `ٱلصَّلَوٰةَ`↔`الصَّلَاةَ`, `ٱلزَّكَوٰةَ`↔`الزَّكَاةَ`, `ٱلۡحَيَوٰةِ`↔`الْحَيَاةِ`, `ٱلرِّبَوٰاْ`↔`الرِّبَا`, `ٱلۡكِتَٰبُ`↔`الْكِتَابُ`, `ٱلسَّمَٰوَٰتِ`↔`السَّمَاوَاتِ`, `ٱلۡقُرۡءَانُ`↔`الْقُرْآنُ`, `ءَامَنُواْ`↔`آمَنُوا`).
     - `367` ayahs have deterministic token splits/merges (`346` vocative `يَٰٓأَيُّهَا`/`وَيَٰقَوۡمِ` ↔ `يَا أَيُّهَا`/`وَيَا قَوْمِ`, `4` `هَٰٓأَنتُمۡ` ↔ `هَا أَنتُمْ`, `3` `بَعۡدَ مَا` ↔ `بَعْدَمَا`, `1` `يَبۡنَؤُمَّ` ↔ `يَا ابْنَ أُمَّ`, etc.).
     - `legacyCompat.display` already bundled in `quran-search` has full standard Arabic vocalization with exact diacritic parity to `qpc_hafs` (`37,148` sukuns === `37,148` `U+06E1`, `22,678` shaddas === `22,678`, `2,519` dammatans === `2,519`, `2,633` kasratans === `2,633`).
   - **Unified default search (`profileMode: "uthmani_folded"`, `algorithmVersion: "norm-v1"`):**
     - Queries **BOTH** canonical Uthmani (`qpc_hafs`) and verified Imla'i (`legacyCompat.display`, lazily folded with zero-regex `foldStandardArabicFast()` and lazy `Uint16Array` diacritic bitmasks — **0 extra content-pack bytes**) using the exact same `norm-v1` base folding and explicit partial-diacritic constraints.
     - Deduplicates by canonical `numberInCorpus` (`1..6236`), preserving canonical ordering, accurate counts, pagination, and zero unsafe global `و↔ا` replacements. Experimental `norm-v2` remains strictly opt-in; `296/296` historical text oracles remain 100% PASS on `legacy_compat`.
   - **Verified Token & Character Orthographic Alignment (`alignAyahWordSequences()` + `alignGroupUnitsStrict()`):**
     - Monotonic DP token aligner aligns **6,236 / 6,236 ayahs (100%, 0 failures)** with a strict similarity gate (`maxGroupCost <= 0.45`).
     - Strict character-level Quranic orthographic aligner (using ONLY verified Quranic rules: dagger-alif `Cَٰ↔Cا`, alif-on-waw/ya `وٰ/يٰ↔ا`, silent-zero `MARK_SILENT_ZERO`, `ءَا↔آ`, `لَّ↔لل`, `لَّٰ↔للا`, tatweel carriers `ـٔ/ـۧ/ـۨ`, small waw/yeh `U+06E5/06E6`, `ؤ↔أ/ء`, `ي↔يي`, `صۜ↔س`, zero wildcards) aligns partial-word Imla'i queries to exact canonical `qpc_hafs` substrings (`صلا` → `صَّلَوٰ`, `صلاة` → `صَّلَوٰةَ`, `كتاب` → `كِتَٰبُ`, `آمنوا` → `ءَامَنُواْ`, `يا أيها الذين آمنوا` → `يَٰٓأَيُّهَا ٱلَّذِينَ ءَامَنُواْ`), tagging provenance as `"exact"`, `"char_orthographic"`, `"token_orthographic"`, or `"unmapped"` (never fabricating a range when no verified rule applies).
   - **Before vs. After Default Search Counts (`norm-v1`):**
     - `الصلاة`: `0` → **`61`** (`=== الصلوٰة 61`; `الصَّلَاةِ` = `16`, `الصَّلَاةَ` = `44`; `2:238` highlights ONLY `ٱلصَّلَوٰةِ`, never `ٱلصَّلَوَٰتِ`; `صلا` = `86` highlighting `صَّلَوٰ`).
     - `الزكاة`: `0` → **`28`** (`=== الزكوٰة 28`).
     - `الحياة`: `0` → **`64`** (`=== الحيوٰة 64`).
     - `الربا`: `0` → **`7`** (`الرِّبَا` = `5` exact; `2:275` highlights all 3 occurrences `ٱلرِّبَوٰاْ`).
     - `الرحمن`: **`48`** (`1:1` exact `ٱلرَّحۡمَٰنِ`).
     - `الكتاب`: `0` → **`162`** (`=== الكتب 162`; `كتاب` = `232` highlighting `كِتَٰبُ`; `الْكِتَابُ` = `8`).
     - `السماوات`: `0` → **`183`**; `العالمين`: `0` → **`61`**; `القرآن`: `0` → **`50`**; `يا أيها الذين آمنوا` (prefix): `0` → **`88`** (`11` in Surah 2).
   - **Authoritative ranges & shaping-safe highlighting (`SearchHitV2.matchRanges` + `CSS.highlights`):**
     - Every `SearchHitV2` returns authoritative `matchRanges: Array<[number, number]>` and `matchRangeMapping`.
     - The search UI (`routes/verses/search/+page.svelte`) renders each ayah as a **single unsplit DOM text node** and registers `hit.matchRanges` via the **CSS Custom Highlight API** (`CSS.highlights.set("fathaker-v2-match", ...)`), automatically falling back to zero-inline-padding `<mark>` on engines without `CSS.highlights`.
     - Verified live on `1:1` (`بِسۡمِ`, `UthmanicHafs_V22.woff2`): `ب` / `بِ` highlights `["بِ"]` (`11.34 px`), `سْ` highlights mid-ligature `["سۡ"]` (`11.34 px`), `بِس` highlights `["بِسۡ"]` (`22.67 px`), `بسم` highlights `["بِسۡمِ"]` (`34.00 px`), `بَ` returns `0` matches on `1:1` (`2:2` `رَيۡبَۛ` first).
   - **Historical oracle compatibility & intentional default-mode difference:** All `296/296` canonical text oracles remain 100% PASS under `legacy_compat` without modifying oracle expectations. Under unified default `norm-v1`, vocalized queries enforce explicit diacritics across both representations and ordinary Imla'i spellings match without switching profiles.

4. **Search Profile Semantics (Matching Behavior vs. Displayed Script Separated):**

   | Profile | UI Presentation | Normalization & Diacritic Semantics | Default |
   |---|---|---|---|
   | `uthmani_folded` + `norm-v1` | Default (implicit in primary UI; *البحث القرآني الميسّر (الافتراضي)* in Advanced Search) | Unified canonical Uthmani (`qpc_hafs`) + verified Imla'i (`legacyCompat.display`) with `norm-v1` base folding, deduplicated by canonical ayah ID, **enforcing explicitly entered diacritics while leaving unspecified diacritics unconstrained**. | **Yes (Default)** |
   | `legacy_compat` | Advanced Search: *البحث بالرسم الإملائي المعتاد* | Literal compatibility mode matching preserved legacy display/plain strings; 296/296 historical text oracle parity preserved untouched. | Opt-in |
   | `uthmani_no_tashkeel` | Advanced Search: *مطابقة الحروف دون تشكيل (دقيقة)* | Strict Uthmani base distinctions (Alef/Hamza/Taa-Marbuta/Alef-Maqsura); ignores Quranic diacritics when unvocalized and enforces any explicitly entered diacritics. | Opt-in |
   | `uthmani_folded` + `norm-v2` | Advanced Search: *توسيع مطابقة الهمزة المفردة (خيار متقدم)* | Experimental opt-in extending `norm-v1` on Uthmani by omitting standalone Hamza (`ء`) with explicit-diacritic awareness; never silently activated. | Experimental Opt-in |

3. **Mushaf Reader — Serene Product Shell Wrapping Approved 1421H Renderer (`MushafReader.svelte`, `MushafNavBar.svelte`, `MushafPrintedPage.svelte`, `MushafFlexibleReader.svelte`, `mushaf.css`, `routes/verses/mushaf/+page.svelte`):**
   - Added `variant="product"` (leaving `variant="harness"` intact for Phase 4 `:4196` & Phase 5 `:4197`).
   - Replaced the permanent 360px developer inspector sidebar, 7-button developer toolbar (duplicate theme toggle, `ضبط السطر (jalt)` button), top ASCII stepper, English `Digital Khatt V2` page footer, and forced auto-highlight of word #1 with the approved centered 760px calm Fathaker Mushaf shell, single-row toolbar (`السورة ⌄`, `الصفحة`, `الجزء ⌄` -> Division & Ayah Navigator `<dialog>`, `⚙` Settings popover), bottom 2+1 actions (`استماع للسورة`, `حفظ الموضع`, `#restore-reading`), and bottom RTL stepper (`<i class="fa-chevron-right"></i> السابقة`, `١ / ٦٠٤`, `التالية <i class="fa-chevron-left"></i>`).
   - Added a sleek, non-intrusive on-tap **Ayah Action Bar** (Play/Pause, Mutashabihat modal with count, Copy Canonical Unicode, Favorite, Bookmark recording actual active mode, Dismiss) with zero layout shift inside the Mushaf lines.
   - Restored `Space` / `Escape` audio shortcuts, fixed touch swipe direction, restored automatic page-follow during ayah audio playback, persisted `showMutashabihat` (default `false`) and `fontScale` preferences, preserved `history.state` on hash updates, and eliminated route-return loading/skeleton flashes via synchronous `MushafFontManager.getLoadedState()` + `ExtendedOfflineMushafProvider.getCached*()` hydration.

4. **Mutashabihat Modal, Homepage, Library & Sources (`MutashabihatModal.svelte`, `+page.svelte`, `verses/mutashabihat/+page.svelte`, `المكتبة/+page.svelte`, `المصادر/+page.svelte`):**
   - Restyled `MutashabihatModal.svelte` to the approved `dialog.similar-sheet` design with blurred backdrop, click-outside & Escape close, Arabic Surah+Ayah title, `"Fathaker-UthmanicHafsV22"` font, and in-place Mushaf jump.
   - Restored Homepage above-fold balance (2 primary tool cards + compact quick-link pills for Mutashabihat & Favorites so featured stations sit above desktop fold), formatted saved ayahs/bookmarks cleanly in Arabic (no raw `1:1` or `(page:2)` keys), removed dev badge from homepage bar.
   - Fixed `/المصادر/` raw `unresolved_gate` enum label (`قيد التحقق من حقوق النشر`), fixed long SHA-256 hex card overflow (`overflow-wrap: anywhere`), and styled the release tag with design tokens.

---

## Live Private Product Preview (`http://127.0.0.1:4200/`) & Interactive Report (`http://127.0.0.1:4195/#p6`)

Build and serve commands (outside Git). The builder refuses to replace a site from before Phase 6E.0B-R1, such as an existing `phase6a_scratch/product_site`, because it has no complete build record. Build into a new directory and serve that one:

```bash
export PATH="$HOME/fathaker-phase0-FO0IJBtD/B/runtime/bin:$PATH"

# Build corrected integrated private product
node "$HOME/Documents/work/Fathaker/frontend/scripts/build-v2-product.mjs" \
  "$HOME/fathaker-quran-core-discovery-private/phase6a_scratch/product_site" \
  "$HOME/fathaker-quran-core-discovery-private/phase5_scratch/published_repo" \
  "$HOME/fathaker-parity-local.EJvz6Ewz/media" \
  private_development \
  channels/private-dev.json

# Start/recreate transient systemd user unit on :4200
systemd-run --user --collect --unit=fathaker-p6a-product-preview \
  "$HOME/fathaker-phase0-FO0IJBtD/B/runtime/bin/node" \
  "$HOME/Documents/work/Fathaker/frontend/scripts/serve-v2-product.mjs" \
  "$HOME/fathaker-quran-core-discovery-private/phase6a_scratch/product_site" \
  "$HOME/fathaker-quran-core-discovery-private/phase5_scratch/published_repo" \
  4200
```

Existing services (`4195`, `4196`, `4197`) remain preserved untouched.

---

## Verification & Performance Measurements

### Automated Qualification Matrix

| Check / Suite | Result | Evidence |
|---|---|---|
| `npm run check` (`svelte-check`) | **PASS** | `0` errors, `0` warnings |
| `npm test` (unit + full-corpus oracles) | **PASS** | `20 / 20` PASS (`604/604` 1421H pages, `9,046` lines, `114` headings, `112` Basmallahs, `83,668` tokens, `296/296` text oracle preserved on `legacy_compat`, `604/604` page oracle, `43/43` historical page audit [37 identical + 6 expected 1421H shifts], `6,236/6,236` tokenizer parity invariant [`0` diffs], Phrase #50 private PASS & public fail-closed `0`, plus independent diacritic-aware partial search, Quranic orthography, exact `matchRanges`, zero detached marks, and `legacy_compat` unmapped divergence tests) |
| `npm run build` (legacy v1 neutral) | **PASS** | All 7 static routes prerendered cleanly |
| `npm run test:pwa` & `WEB_LOCKS=1 npm run test:pwa` | **PASS** | Both schema-v1 PWA regression suites PASS (`oracles: 3`, cold starts `226–247 ms`) |
| `tests/v2-product-integration.mjs` (`:4200`, 7 real-browser gates + Gate 4g & 4h) | **PASS (audio continuity via loopback fixture; external Quran audio DEFERRED BY OWNER)** | Cold auto-install (`1,358.1 ms`, `storage: 8,780,715 B`), Mushaf qualification (`604/604` verified @ `c5255a7`, `9`-page regression re-verified `P50 23.12 ms`, `0` overflows), On-tap Ayah Action Bar + `similar-sheet` Mutashabihat modal + Flexible mode + Favorites/Bookmarks, Search parity (`contains=23`, `prefix=6`, `suffix=33`, `exact=1`, `p533=28`, `range 1..7=7`, `imlaei الصلاة=61`, Browser Back `snapshot()` PASS) + **Gate 4g diacritic-aware partial search & sub-ligature exact highlighting** (`CSS.highlights`, single unsplit text node, `ب` `4,607` / `بِ` `2,947` / `بَ` `2,416` [excludes `1:1`] / `بِس` `51` / `سْ` `1,083` / `حَمْ` `55` / `الحمدُ` `28` / `الحمدِ` `0`; live `UthmanicHafs_V22` sub-ligature widths `بِ 11.34 px < بِسۡ 22.67 px < بِسۡمِ 34.00 px`, `سۡ 11.34 px`) + **Gate 4h unified Uthmani+Imla'i default search** (`الصلاة` `61` === `الصلوٰة` `61`, `صلا` `86` [`صَّلَوٰ`], `الصَّلَاةِ` `16`, `الزكاة` `28`, `الحياة` `64`, `الربا` `7`, `الكتاب` `162`, `كتاب` `232` [`كِتَٰبُ`], `يا أيها الذين آمنوا` `89`, `وْ` excludes `2:5`, offline `الصلاة` `27.7 ms`), Persistent Audio continuity verified strictly with controlled `/tone.wav` loopback fixture (real external Quran audio verification explicitly **DEFERRED BY OWNER**), Real Offline reload (`61.7 ms`) + Dark + Mobile `390×844` & `360×800` (`0` overflow), `0` console/page errors |
| `tests/v2-public-failclosed.mjs` (Production-configured browser check) | **PASS** | `clientMode: "production"` build pointed at `private-dev` manifest with `?preview=1&mode=private_development` hard-rejected private manifest (`ready: false`, `0` IDB releases, `0` IDB packs, `hasDevHook: false`, `0` Mutashabihat cards) |
| Interactive report `#p6` (`http://127.0.0.1:4195/#p6`) | **PASS** | Complete 24-area parity matrix, 3-way visual comparisons, `P6A.8` diacritic-aware exact search & `P6A.9` unified Uthmani+Imla'i report (`42/42` images verified loaded, `0` errors) |
| Real external Quran audio stream verification | **DEFERRED BY OWNER** | Explicitly deferred until Dedicated Fathaker Recitation System (Future Development); existing audio architecture, canonical ayah mappings, reciter identities, playback controls, and downloaded-audio compatibility preserved untouched |
| Backend Django suite (SQLite & PG17) | **REUSED (Phase 5)** | Zero backend files modified in Phase 6A; `126 / 126` PASS baseline preserved |

### Protected Checksums Verified Unchanged

- Original `db.sqlite3`: `2e2eb2d1392b9d3ac7b7b3cf889c0c22afd02865d06f6255fcf5b42f0a962523`
- Original `qul-bundle.zip`: `1693551e0d338a783e0f8b1f01e8fd3b9c11b900e23f224b97ebec685980a9e3`
- Phase 4 review archive: `e5eef7e2966cfd7a49fd90cb425af4a4b8c61ef0e23ca1c64630c9331a3f317f`
- Phase 5 review archive: `c27abd91f842f93664305c46c0d84a2e444099bd7725b6e0fc6e270837e45256`
- Production `main`: `fc5c3b3aba3b5133faa396701731f66426c08c0b` (untouched)
- Remote `origin/v2`: checkpointed at Phase 6A closure (`git rev-parse origin/v2` === `git rev-parse HEAD`)

---

## Phase 6B — Offline Reliability & Content Lifecycle (Revised Scope — OWNER ACCEPTED — CLOSED)

Started from closed Phase 6A checkpoint `925a94e5146ca45a9062c4e43f9787e0c634372c` (`origin/v2`). **OWNER ACCEPTED — CLOSED** and checkpointed on `origin/v2` — **NOT deployed publicly**, **`main` untouched (`fc5c3b3aba3b5133faa396701731f66426c08c0b`)**, **Phase 6C READY — NOT STARTED**, and **real external Quran audio verification remains DEFERRED BY OWNER** until the future Dedicated Fathaker Recitation System.

### Phase 6B Commit Ledger on `v2` (from `925a94e5146ca45a9062c4e43f9787e0c634372c`)

| Commit | Change |
|---|---|
| `b63a771` | Harden schema-v2 offline lifecycle, Web-Lock-backed live leases, atomic GC, quota management, self-healing, SW verify/repair, and zero stray v1 DB |
| `430857a` | Add 10-gate Phase 6B real-browser reliability, lease/GC, corruption, and POSIX `SIGKILL` qualification suite |
| `12e335c` | Document revised Phase 6B offline reliability, production `main` audit, and owner-review checkpoint |
| `818a3aa` | Enforce canonical JSON pack SHA-256 (`9/9` byte-exact), atomic `mutatePersonal()`, anti-resurrection fallbacks, and fenced fallback locks |
| `4308987` | Add Gates 11–14 (schema-valid Quran diacritic mutation, concurrent personal writes, Cache Storage OTF GC, fallback lock fencing) |
| `af1224e` | Record Phase 6B pre-closure verification and 3-tier qualification transparency matrix |
| `5b18758` | Fence async Cache Storage GC (`canDeleteUnreferencedAsset()`) against mid-GC fallback lock expiry and newly referenced assets |
| Closing commit | Final Phase 6B owner acceptance closure, portable review archive reference, and Phase 6C readiness (resolve exact SHA with `git rev-parse HEAD`). |

### 1. Scope Simplification & Production Website (`main`) Local Storage Audit

Per owner clarification, the development schema-v1 SPA has never been publicly released, so development schema-v1 → schema-v2 user-data migration, migration journals/recovery, legacy downloaded-audio migration, migration conflict resolution, and migration fault-injection tests were removed from Phase 6B.

**Audit of the actual currently deployed production website (`main` @ `fc5c3b3aba3b5133faa396701731f66426c08c0b`):**
- **IndexedDB / Cache Storage / Service Workers / `sessionStorage` / custom user cookies:** **None** (only Django admin `__session` / `csrftoken`).
- **`localStorage` keys (exact inventory — 3 keys total):**
  1. `fathaker-theme` (`"light"` | `"dark"`) — `static/brand/theme.js`
  2. `fathaker-reading-page` (`"1"`..`"604"`) — `static/verses/js/mushaf.js`
  3. `fathaker_liked_radios` (JSON array of station slugs) — `static/radio/js/radios.js`, `static/radio/js/radio_detail.js`

**Resulting cleanup (zero speculative migration machinery):**
- Eliminated all stray opens of `fathaker-library-v1` when `IS_V2_PRODUCT === true` across `stations.ts`, `+layout.svelte`, `verses/mushaf/+page.svelte`, and `المكتبة/+page.svelte`.
- Consolidated 100% of user-owned data (`favorites`, `favoriteStations`, `bookmarks`, `readingPosition`, `theme`, `showMutashabihat`, `fontScale`, `paused`, `audioPreferences`) into `V2_DB_NAME`'s isolated `personal` store tagged with `personalSchemaVersion: 1` (independent of content releases and ready for future versioned upgrades when genuinely needed).
- Retained lightweight non-destructive read-only fallback for the 3 real production `main` `localStorage` keys when the corresponding V2 `personal` key is unset. Verified `indexedDB.databases() === ["fathaker-product-v2"]` (0 stray v1 DBs).

### 2. Implemented Hardening Across All 10 Revised Phase 6B Areas

1. **Atomic installation & activation (`db.ts`, `installer.ts`):** `commitActiveRelease()` enforces `targetRel.status !== "staged"` and atomically clears `meta.stagingInstall` inside the same strict-durability IndexedDB transaction (`stagingReq.onsuccess` ordering verified). `installOrUpdate()` serializes concurrent callers via `activeTaskPromise` and resets transfer counters on `resolving_release`.
2. **Resumable downloads & interrupted install recovery (`installer.ts`, `db.ts`):** Per-pack AND per-font artifact verification during `checking_existing_packs` accurately reuses completed fonts & JSON packs across multi-stage drops, while recording `meta.stagingInstall` for clean interrupted-state reporting on restart.
3. **Safe content updates without losing user-owned data (`runtime.ts`, `stations.ts`, `المكتبة/+page.svelte`):** All personal state isolated in `personal` store with cross-tab `BroadcastChannel` sync; unchanged content-addressed packs (`8/10`, `9,016,883 B`) reused across `R1 → R2`.
4. **Previous-release preservation & offline rollback (`installer.ts`, `runtime.ts`, `المكتبة/+page.svelte`):** `rollbackToPreviousRelease()` executes under the installer lock, deep-verifies (`AJV` + font `SHA-256`) the rollback target first, commits atomically offline, and exposes a clean UI control in `/المكتبة/` only when an intact previous release exists.
5. **Cross-tab installer coordination & release leases (`db.ts`, `mushafProvider.ts`, `runtime.ts`, `verses/search/+page.svelte`):**
   - `runtime.ts` pins each open tab (`v2PinnedReleaseId`) across both `MushafProvider` and `search.worker.ts` without hijacking active tabs when another tab activates a new release (`v2PendingReleaseId` surfaced cleanly).
   - `updateClientLease()` executes atomically in a single strict-durability transaction; `MushafProvider` holds a **Web-Lock-backed live lease** (`fathaker-v2-lease:<db>:<tabId>`) plus periodic heartbeat and `pagehide`/`beforeunload` cleanup so tab close or `SIGKILL` is detected immediately via `navigator.locks.query()` (with TTL fallback when Web Locks are unavailable).
   - Cross-tab installer coordination uses `navigator.locks.request()` when available and falls back to an **atomic IndexedDB lease lock** (`meta.installerLock` with heartbeat renewal & stale-lock takeover) when Web Locks are absent.
6. **Reference-aware atomic garbage collection (`db.ts`):** `gcUnreferencedPacks()` computes the full protection set (`activeReleaseId`, `previousReleaseId`, live `clientLeases`, and active `stagingInstall`) and performs all IDB deletions inside ONE atomic `readwrite` transaction, never touching `personal` or app-shell caches.
7. **Storage quota management (`installer.ts`):** `ensureStorageQuotaForDownload()` checks headroom, automatically reclaims unreferenced/expired packs via reference-aware GC before failing, optionally reclaims an unleased `previousReleaseId` only under genuine update shortage, cleanly enters `insufficient_storage` preserving `activeReleaseId` & `personal`, and requests best-effort `navigator.storage.persist()` after verified installation.
8. **Missing or corrupted asset self-healing (`db.ts`, `installer.ts`, `build-v2-product.mjs`):**
   - `inspectStoredPack()` validates metadata + optional AJV schema (`validatePackObject`); `inspectCachedAsset()` validates **real Web Crypto SHA-256** on cached font binaries (catching same-size 1-byte bit flips).
   - Missing/corrupted derived `indexes` rebuild locally **offline with 0 network requests**.
   - `verifyAndRepair()` surgically re-downloads ONLY corrupted/missing packs, fonts, or SW shell entries (`sw.js` `"verify"` & SHA-256-checking `"repair"`), and supports safe offline rollback to an intact `previousReleaseId` when active release is damaged offline.
9. **App-shell & content-release compatibility (`integrity.ts`, `installer.ts`, `build-v2-product.mjs`):** Enforces both `minAppSchemaVersion`/`maxAppSchemaVersion` AND `SUPPORTED_READER_CONTRACTS` (`"fathaker-v2.0"`), embeds `appSchemaVersion` / `readerContractVersion` in `sw.js` (`"meta"` query), and observes `reg.waiting` (`shellUpdateWaiting`) without forced `skipWaiting()`.
10. **Real browser termination & offline recovery qualification (`frontend/tests/v2-phase6b-reliability.mjs`):** All **14 / 14 real-Chromium gates PASS** against the real integrated V2 product (`analysis/phase6b_reliability_qualification.json`):
    - Gate 1 (Atomic install, zero stray v1 DB, production `main` 3-key `localStorage` fallback): **PASS**
    - Gate 2 (2-stage mid-font + mid-pack network drop & resume reusing 5/10 packs / `3,190,137 B`): **PASS**
    - Gate 3 (`R1 → R2` reusing 8/10 packs + 100% offline UI rollback `R2 → R1` with all user data intact): **PASS**
    - Gate 4 (3-release `R1 → R2 → R3` cross-tab pinning, live Web-Lock lease protection, instant reclaim on tab close): **PASS**
    - Gate 5 (Dual-tab coordination with Web Locks ON & OFF → atomic IDB lock fallback): **PASS**
    - Gate 6 (Quota exhaustion clean handling + pre-download orphan reclamation): **PASS**
    - Gate 7 (7a offline index rebuild, 7b same-size font bit-flip SHA-256 repair, 7c IDB pack corruption repair, 7d SW shell tamper repair, 7e offline damaged-active fallback rollback): **PASS**
    - Gate 8 (SW `meta`, `minAppSchemaVersion: 99` & `readerContractVersion: "fathaker-v99.0"` clean rejection): **PASS**
    - Gate 9 (Real POSIX `SIGKILL` mid-initial-install → 5/10 packs reused → dead-server offline Mushaf boot in `287.9 ms`): **PASS**
    - Gate 10 (Real POSIX `SIGKILL` mid-update `R1 → R2` + dead server → intact `R1` offline boot in `325.85 ms` with 100% user data preserved → server restart resumes `R2` reusing 9/10 packs, downloading only 1 pack): **PASS**
    - Gate 11 (Pre-closure — Stored Quran content integrity: single-diacritic schema-valid same-byte-length mutation `بِسۡمِ → بَسۡمِ` in `quran-script-qpc-hafs` caught via deterministic canonical JSON SHA-256 [`9/9` packs byte-exact to publisher `decodedSha256`] & surgically repaired with `9/10` packs reused, restoring canonical `بِسۡمِ`): **PASS**
    - Gate 12 (Pre-closure — Concurrent multi-tab personal writes via single-tx atomic `mutatePersonal()` merge without loss; deleted favorite ayah, deleted bookmark, removed liked station, and cleared reading position are NEVER resurrected by production `localStorage` on reload): **PASS**
    - Gate 13 (Pre-closure — Cache Storage asset lifecycle GC: `R1-otf` `DigitalKhattV2.otf` preserved while leased by Tab A [`5` assets] and reclaimed from Cache Storage once Tab A closes [`deletedAssets: 1`], keeping all `4` active/rollback WOFF2 assets intact): **PASS**
    - Gate 14 (Pre-closure + final check — Fallback IndexedDB lock fencing across BOTH IDB and async Cache Storage deletion: expired holder `stale-owner-A` rejected atomically with `InstallerLockLostError` on fenced `commitActiveRelease()` & `gcUnreferencedPacks()`; mid-Cache-GC expiring owner `expiring-gc-owner-C` rejected by `canDeleteUnreferencedAsset()` with `InstallerLockLostError` before `cache.delete(req)` after newer installer `newer-installer-owner-D` takes over, keeping the asset intact until `newer-installer-owner-D` runs fenced GC): **PASS**

### 3. Qualification Methodology & Transparency Classification

| Category | Exercised In Phase 6B | Explicit Boundary |
|---|---|---|
| **Real OS / Browser Process Tests** | Real persistent Chromium PIDs killed with POSIX `SIGKILL` during incomplete initial install (Gate 9) and mid-update `R1→R2` (Gate 10) + stopped HTTP server; real IndexedDB strict-durability transactions, Cache Storage, Service Worker `sw.js`, `BroadcastChannel`, Web Locks | Desktop Linux Chromium (Playwright) over loopback `127.0.0.1` |
| **Controlled Fault Injection / Simulated Conditions** | Stubbed `navigator.storage.estimate()` quota pressure & orphan reclamation (Gate 6); Playwright `context.route` mid-font/mid-pack drops (Gate 2); programmatic font bit-flip, IDB schema-valid Quran diacritic mutation, IDB schema corruption, SW shell tamper (Gates 7 & 11); `navigator.locks = undefined` override & short-TTL expired IDB lock fencing (Gates 5 & 14); synthetic `R3` & incompatible manifests (Gates 4 & 8); controlled loopback `/tone.wav` player continuity (Phase 6A Gate 6) | Deterministically verifies real recovery paths without filling host workstation disk |
| **Explicitly Unrun / Deferred (NOT Claimed Passed)** | Real OS-level browser storage eviction under physical disk exhaustion; real external third-party Quran audio streaming (**DEFERRED BY OWNER** until Dedicated Fathaker Recitation System); physical Android/iOS OS eviction, Capacitor WebView & live screen readers (Phase 6D); detached Ed25519 manifest signing & PG DB-level immutability (Phase 6C) | Tracked explicitly in Phase 6C/6D & Future Development |

### 4. Regression & Compatibility Verification (Post-Phase 6B Pre-Closure)

- `npm run check`: **PASS** (`0` errors, `0` warnings)
- `npm test` (with full-corpus 604p / 83,668 tokens / 296 text oracles / 604 page oracles / 43 historical page scenarios / unified Uthmani+Imla'i / diacritic-aware highlighting / Phase 6B contract, schema & canonical SHA-256 mutation checks): **20 / 20 PASS**
- `npm run build` (neutral v1): **PASS**
- `npm run test:pwa` & `WEB_LOCKS=1 npm run test:pwa`: **PASS**
- `tests/v2-public-failclosed.mjs`: **PASS** (hard rejection in `production` mode)
- `tests/v2-product-integration.mjs` on `http://127.0.0.1:4200/`: **7 / 7 PASS** (offline reload `79.2 ms`, `0` overflow, controlled `/tone.wav` audio continuity; real external Quran audio remains **DEFERRED BY OWNER**)
- Backend Django suite: **REUSED (Phase 5)** (`0` backend files modified)

Interactive Phase 6B section, transparency matrix & captures live at `http://127.0.0.1:4195/#p6b` (`http://127.0.0.1:4200/` updated with final Phase 6B build). Portable Phase 6B review archive path, size, and SHA-256 recorded in gitignored `HANDOFF.local.md`.

### 5. Readiness for Phase 6C (READY — NOT Started; Awaiting Separate Authorization)

Phase 6B is **OWNER ACCEPTED — CLOSED** and checkpointed on `origin/v2`. A new agent resuming for **Phase 6C — Security & Publishing** should start from `origin/v2`, preserve the accepted Phase 6A & 6B implementations untouched, keep real external Quran audio deferred for the future Dedicated Fathaker Recitation System, and address:
1. Detached Ed25519 manifest and channel pointer signing, pinned client verification key(s), anti-replay/rollback protection, and publisher key-rotation/revocation runbook.
2. PostgreSQL DB-level immutability enforcement (triggers/constraints + restricted DB roles) for locked releases and canonical corpus tables beyond Django ORM guards.
3. Capacitor CLI `tar` build-dependency security audit and remediation.

Do NOT start Phase 6C, merge into `main`, or deploy publicly until separately authorized by the owner.

---

## Phase 6C — Security, Content Authenticity & Publishing (OWNER ACCEPTED — CLOSED on `origin/v2`)

Full architecture, threat model, signing-byte contract (`fathaker-sig-v1`), key-management & recovery runbook, anti-replay/rollback policy, PostgreSQL DB-level immutability coverage matrix, dependency remediation report, publication eligibility matrix, and adversarial qualification evidence are documented in **[`docs/v2/quran-core-phase6c-security.md`](quran-core-phase6c-security.md)**.

### Key Phase 6C Highlights

1. **Detached Ed25519 Signatures (`fathaker-sig-v1`) & Cross-Language Parity:** Implemented across `shared/contracts/v2/{signature,channel,manifest}.schema.json`, `backend/quran_core/services/{signing,publisher}.py` (`cryptography==51.0.1`), and `frontend/src/lib/v2/{signing,trustRoots,db,integrity,installer,mushafProvider,search.worker,runtime}.ts` (native Web Crypto Ed25519 with transparent strict RFC 8032 `@noble/ed25519@3.3.0` fallback). Fail-closed with zero unsigned fallback and zero query/runtime bypass.
2. **Trust Domain Isolation & Production Bundle Hygiene:** `PRODUCTION_TRUST_ROOTS = []` (no real production keys generated); dev public keys (`fathaker-dev-2026-k1`, `fathaker-dev-2026-k2`) and `__FATHAKER_V2_PRODUCT__` are stripped at compile time from `production` builds (`0` hits across 33 audited JS bundles; `0` private keys in Git or bundles).
3. **Anti-Replay & Authorized Rollback:** Persisted monotonic `ChannelTrustState` (`highWaterChannelSequence`, `highWaterReleaseSequence`, `highWaterManifestSha256`) atomically in IndexedDB; distinguishes network downgrade (blocked), Phase 6B local offline rollback (allowed without lowering network high-water mark), and publisher-authorized emergency rollback (`publish_authorized_channel_rollback` at strictly higher `channelSequence`, cryptographically authenticating **both** the existing signed channel pointer and the target release manifest + detached signatures against trusted keys, identity, environment trust domain, and revocation/retirement policy before authorizing or writing channel files).
4. **PostgreSQL DB-Level Immutability & Least-Privilege Preflight (`0007` + `0008_phase6c_pg_immutability_hardening`, `check_pg_runtime_security`):** **32** reversible triggers invoking **21 trigger functions** and **9 helper functions** (**30 `SECURITY DEFINER` functions** total) inside isolated schema `quran_core_guard` (`SET search_path = pg_catalog, pg_temp`, explicit schema-qualified tables/functions, `REVOKE ALL ON SCHEMA/FUNCTION quran_core_guard FROM PUBLIC`, direct locked-status `INSERT` blocked, canonical deadlock-free lock hierarchy `QuranCorpus -> SourceVersion/EditorialCorrection/AssetPack -> ContentRelease -> ReleaseChannel`). Database-wide (`TEMP`) and shared-schema (`CREATE ON SCHEMA public`) privileges are separated into `deployment/MIGRATION.md` & `deployment/PROVISIONING.md` so migration reversal (`0008 → 0007`) never broadens pre-existing privileges, and enforced pre-cutover by `python manage.py check_pg_runtime_security`. Verified against **disposable local PostgreSQL 17** (`145/145` tests, 0 skipped, `0008 → 0007 → 0006 → 0007 → 0008` reversibility with pre-existing `TEMP` restriction preserved, Neon-like owner-vs.-runtime role separation, maintenance role `TEMP` compatibility, full Django ORM editorial workflow under runtime role, 2 real 2-thread race tests, and `pg_temp`/custom-schema `search_path` hijacking regressions). Live Neon PostgreSQL 18.7 remains **unverified** pending owner approval.
5. **Verification-to-Use Integrity (`db.ts`, `mushafProvider.ts`, `search.worker.ts`, `installer.ts`):** Unified `readAndVerifyStoredPack` / `loadVerifiedReleasePack` reads each stored JSON pack **once** from IndexedDB, verifies schema, canonical byte length, and canonical SHA-256 against the Ed25519-authenticated manifest, and consumes that exact in-memory object with zero secondary `getPack()` reads; both Mushaf reader and search worker derive `PreparedReleaseIndexes` directly from the verified packs rather than trusting unauthenticated IndexedDB `indexes`.
6. **Application Security & Capacitor CLI `tar` Remediation:** Scoped `"overrides": { "@capacitor/cli": { "tar": "8.1.8" } }` on `@capacitor/{core,android,cli}@7.6.11` (`npm audit`: `0 vulnerabilities`; isolated offline Docker APK `build-debug.sh`: `BUILD SUCCESSFUL in 14s`, `65 actionable tasks`). Added hash-based CSP (`0` `'unsafe-inline'` scripts), HTTP security headers (`X-Frame-Options: DENY`, `CSP frame-ancestors 'none'`, `Referrer-Policy: no-referrer`, `Permissions-Policy`), SW same-origin/path-allowlist hardening, `redirect: "error"`, and `safeHref` URL guard.
7. **Qualification & Regressions:**
   - Backend Django: **145/145 PASS** on disposable PostgreSQL 17 (0 skipped; `26/26` in `test_phase6c_security.py`) & **145 ran PASS** on SQLite `:memory:` (4 PG-only skipped); `manage.py check`, `makemigrations --check --dry-run`, `collectstatic --noinput`, `tools/test_export.py` all PASS.
   - Phase 6C real-Chromium adversarial suite (`frontend/tests/v2-phase6c-security.mjs`, verified at `89f628e`; zero frontend files changed since): **13 / 13 PASS** (`S1..S13`, 0 unexpected console errors, 0 CSP violations).
   - Real **Android API 31 Emulator (`Fathaker` AVD, WebView 91.0.4472.114 / Chrome 91.0.4472.114)** (verified at `0e70585`; zero Android/Ed25519 engine files changed since): confirmed `NotSupportedError` on native Ed25519 and live verification of Python-signed `2026-12-10-p5-r1` via strict RFC 8032 `@noble/ed25519` fallback (`reconcile=406.3 ms`, canonical `بِسۡمِ`, adversarial unsigned channel rejected).
   - Regressions (verified at `89f628e`; zero frontend files changed since): Phase 6A **7/7 PASS**, Phase 6B **14/14 PASS**, production fail-closed **PASS**, `npm run check` (`0` errors/`0` warnings), `npm test` (`24/24` with full-corpus oracles + Python↔TS parity + active TOCTOU single-read unit tests) **PASS**, `npm run build` + `npm run test:pwa` + `WEB_LOCKS=1 npm run test:pwa` **PASS**.
8. **Live Surfaces & Portable Review Archive:** Updated interactive report (`:4195/#p6c`), machine-readable summaries (`phase6c_implementation_summary.json`, `phase6c_security_qualification.json`), and negatively-audited portable Phase 6C review archive (`Fathaker-V2-Quran-Core-Phase6C-Review.zip`) recorded in gitignored `HANDOFF.local.md`; protected artifacts `db.sqlite3`, `qul-bundle.zip`, and `main` verified SHA-256 unchanged.

### Phase 6C Closure Disposition & Remaining Open Gates

- **Phase 6C Implementation:** **OWNER ACCEPTED — CLOSED** (pushed to `origin/v2`; `main` untouched at `fc5c3b3aba3b5133faa396701731f66426c08c0b`).
- **Live Neon role provisioning & security preflight:** **PENDING** (verified on disposable local PostgreSQL 17 only).
- **Production signing key ceremony:** **PENDING** (`PRODUCTION_TRUST_ROOTS = []`).
- **Content rights clearance:** **PENDING** (`public_eligible` remains fail-closed).
- **Mutashabihat scholarly approval:** **PENDING** (`0 / 814` approved).
- **Physical Android / iOS qualification:** **Phase 6D (READY — NOT STARTED)**.
- **Real external Quran audio verification:** **DEFERRED BY OWNER** until the dedicated Fathaker Recitation System.

Do NOT merge into `main`, deploy publicly, touch live Neon, generate real production keys, or start Phase 6D until separately authorized by the owner.
