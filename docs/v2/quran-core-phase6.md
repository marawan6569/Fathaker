# Fathaker V2 — Phase 6: Final Integration & Qualification

## Subphase Progress Ledger

| Subphase | Scope | Status |
|---|---|---|
| **6A — Product Integration & Feature Parity Audit** | Integrate Quran Core, MushafReader, Search Worker, Mutashabihat, Radio, Audio, Favorites/Bookmarks, Offline Installer, Sources & Credits into actual SvelteKit product (`:4200`), and resolve all UI/UX regressions against the owner-approved `6659a76` (`d3ef348`) baseline | **CORRECTED — AWAITING OWNER RE-REVIEW (NOT ACCEPTED YET)** |
| **6B — Migration & Offline Reliability** | Full schema-v1 user-data migration, idempotent journals, multi-tab leases, GC safety, storage-pressure eviction, incomplete-install `SIGKILL` | **NOT STARTED (Deferred)** |
| **6C — Security & Publishing** | Ed25519 manifest/channel signing, pinned public keys, replay/rollback policy, PG DB-level immutability, Capacitor `tar` remediation | **NOT STARTED (Deferred)** |
| **6D — Mobile & Platform Qualification** | Capacitor Android APK, embedded WebView, native Media3 background audio, physical Android/iOS, live screen-reader audit | **NOT STARTED (Deferred)** |
| **6E — Release Candidate** | Final SEO/sitemap qualification, release cohesion, deployment & rollback runbooks | **NOT STARTED (Deferred)** |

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
   - Restored byte-faithful `<mark>` result highlighting (`highlightV2DisplayText()` preserving every canonical `qpc_hafs` code point), fixed the `"Fathaker-UthmanicHafsV22"` font-family typo + background font warming, added `offset` pagination across all 6,236 ayahs (removing the 120-hit cap), cleaned card actions (Play/Heart/Copy icons in header + approved 2-button `متشابهات` / `في المصحف` footer), and restored SvelteKit `snapshot()` with plain non-proxied query objects so Browser Back/Forward preserves search results cleanly.

2. **Search Profile Semantics (Matching Behavior vs. Displayed Script Separated):**

   | Profile | UI Presentation | Normalization Semantics | Default |
   |---|---|---|---|
   | `uthmani_folded` + `norm-v1` | Default (implicit in primary UI; *البحث القرآني الميسّر (الافتراضي)* in Advanced Search) | Composes NFD hamza carriers, strips `Mn` diacritics & Quranic pauses/ornaments, folds Alef/Alef-Wasla/Alef-Maqsura/Taa-Marbuta/Hamza carriers; preserves standalone Hamza (`ء`). | **Yes (Default)** |
   | `legacy_compat` | Advanced Search: *البحث بالرسم الإملائي المعتاد* | Matches preserved legacy Imla'i display/plain strings (e.g. «الصلاة» = `61`, «العالمين» = `61`) while displaying canonical `qpc_hafs` Unicode; 340/340 oracle parity. | Opt-in |
   | `uthmani_no_tashkeel` | Advanced Search: *مطابقة الحروف دون تشكيل (دقيقة)* | Strips diacritics & ornaments only; preserves Alef/Hamza/Taa-Marbuta/Alef-Maqsura distinctions. | Opt-in |
   | `uthmani_folded` + `norm-v2` | Advanced Search: *توسيع مطابقة الهمزة المفردة (خيار متقدم)* | Experimental opt-in extending `norm-v1` by stripping standalone Hamza (`ء`); never silently activated. | Experimental Opt-in |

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

Build and serve commands (outside Git):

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
| `npm test` (unit + full-corpus oracles) | **PASS** | `19 / 19` PASS (`604/604` 1421H pages, `9,046` lines, `114` headings, `112` Basmallahs, `83,668` tokens, `296/296` text oracle, `604/604` page oracle, `43/43` historical page audit [37 identical + 6 expected 1421H shifts], Phrase #50 private PASS & public fail-closed `0`, plus contains/prefix/suffix/exact/diacritics/cross-ayah/combined/pagination/byte-faithful highlight tests) |
| `npm run build` (legacy v1 neutral) | **PASS** | All 7 static routes prerendered cleanly |
| `npm run test:pwa` & `WEB_LOCKS=1 npm run test:pwa` | **PASS** | Both schema-v1 PWA regression suites PASS (`oracles: 3`, cold starts `228–266 ms`) |
| `FULL_604=1 tests/v2-product-integration.mjs` (`:4200`, 7 real-browser gates) | **PASS** | Cold auto-install (`1,133.1 ms`, `shellVerified: true`, `storage: 8,747,849 B`), **ALL 604/604 integrated Mushaf pages** (`9,046` lines, `114` Madani Cartouche headings, `112` Basmallahs, `83,668` tokens, `0` overflows, `P50 20.79 ms`, `P95 28.37 ms`), On-tap Ayah Action Bar + `similar-sheet` Mutashabihat modal + Flexible mode + Favorites/Bookmarks, Search parity (`contains=23`, `prefix=6`, `suffix=33`, `exact=1`, `p533=28`, `range 1..7=7`, `imlaei الصلاة=61`, `<mark>` highlights, pagination beyond 12, Browser Back `snapshot()` PASS), Mutashabihat/Settings/Sources (`0` overflows, `0` raw enums), Persistent Audio continuity Mushaf→Radio→Detail (`verse-v2-1:1` + `163` stations using **controlled `/tone.wav` loopback fixture** — explicitly distinguished from live external streams), Real `context.setOffline(true)` reload (`78.6 ms`) + offline Search + Dark theme + Mobile `390×844` & `360×800` (`0` overflow), `0` console/page errors, `20` comparison screenshots captured |
| `tests/v2-public-failclosed.mjs` (Production-configured browser check) | **PASS** | `clientMode: "production"` build pointed at `private-dev` manifest with `?preview=1&mode=private_development` hard-rejected private manifest (`ready: false`, `0` IDB releases, `0` IDB packs, `hasDevHook: false`, `0` Mutashabihat cards) |
| Interactive report `#p6` (`http://127.0.0.1:4195/#p6`) | **PASS** | Complete 24-area parity matrix, 3-way visual comparisons, `20/20` images verified loaded (`0` broken, `0` errors) |
| Backend Django suite (SQLite & PG17) | **REUSED (Phase 5)** | Zero backend files modified in Phase 6A; `126 / 126` PASS baseline preserved |

### Protected Checksums Verified Unchanged

- Original `db.sqlite3`: `2e2eb2d1392b9d3ac7b7b3cf889c0c22afd02865d06f6255fcf5b42f0a962523`
- Original `qul-bundle.zip`: `1693551e0d338a783e0f8b1f01e8fd3b9c11b900e23f224b97ebec685980a9e3`
- Phase 4 review archive: `e5eef7e2966cfd7a49fd90cb425af4a4b8c61ef0e23ca1c64630c9331a3f317f`
- Phase 5 review archive: `c27abd91f842f93664305c46c0d84a2e444099bd7725b6e0fc6e270837e45256`
- Production `main`: `fc5c3b3aba3b5133faa396701731f66426c08c0b`
- Remote `origin/v2`: `3b2bab011afe86378fa3e86d5687d7b8c15bb422` (unpushed)
