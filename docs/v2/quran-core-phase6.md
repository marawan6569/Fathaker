# Fathaker V2 — Phase 6: Final Integration & Qualification

## Subphase Progress Ledger

| Subphase | Scope | Status |
|---|---|---|
| **6A — Product Integration** | Integrate Quran Core, MushafReader, Search Worker, Mutashabihat, Radio, Audio, Favorites/Bookmarks, Offline Installer, Sources & Credits into actual SvelteKit product (`:4200`) | **IMPLEMENTED — READY FOR OWNER REVIEW** (interactive report `#p6` section & full 604-page integrated sweep remain optional closure polish) |
| **6B — Migration & Offline Reliability** | Full schema-v1 user-data migration, idempotent journals, multi-tab leases, GC safety, storage-pressure eviction, incomplete-install `SIGKILL` | **NOT STARTED (Deferred)** |
| **6C — Security & Publishing** | Ed25519 manifest/channel signing, pinned public keys, replay/rollback policy, PG DB-level immutability, Capacitor `tar` remediation | **NOT STARTED (Deferred)** |
| **6D — Mobile & Platform Qualification** | Capacitor Android APK, embedded WebView, native Media3 background audio, physical Android/iOS, live screen-reader audit | **NOT STARTED (Deferred)** |
| **6E — Release Candidate** | Final SEO/sitemap qualification, release cohesion, deployment & rollback runbooks | **NOT STARTED (Deferred)** |

---

## Phase 6A — Product Integration Architecture & Route Map

The actual SvelteKit application (`frontend/src/routes/`) now runs on schema-v2 via build-time configuration (`FATHAKER_CONTENT_SCHEMA=v2`, `FATHAKER_CLIENT_MODE=private_development|production`), while preserving full backward compatibility for the schema-v1 neutral build and PWA regression suites.

### Product Route Integration Map

| Route | Integration Implementation | Offline Verified |
|---|---|---|
| `/` | Preserved approved Fathaker homepage connected to `v2Personal.readingPosition` (canonical resume CTA), Mutashabihat & Favorites/Bookmarks shortcuts, live saved ayahs/bookmarks section, 163-station radio favorites/featured, offline status bar, and Sources link. | **PASS** |
| `/verses/mushaf/` | Replaced obsolete v1 Mushaf renderer with approved reusable `MushafReader.svelte` + `createOfflineMushafDataProvider` (`kind: "offline-indexeddb"`, 1421H exclusive 604p, `DigitalKhattV2.woff2` + `UthmanicHafs_V22.woff2` + `header-surah-name.woff2` + `header-juz.woff2` = `409,452 B`). Real adapters wired to persistent audio (`playCanonicalAyah` / `playCanonicalSurah`), favorites, bookmarks, reading position, and global theme sync. | **PASS** |
| `/verses/search/` | Integrated schema-v2 Web Worker (`v2-search.worker.ts`) pinned to active `releaseId` (`fathaker-product-v2`). Default `norm-v1`, opt-in experimental `norm-v2`, `uthmani_no_tashkeel`, `legacy_compat`, Surah/1421H page/Juz/Sajda/Phrase filters, and per-result actions (Open in Mushaf, Play Audio, Copy Canonical Unicode, Favorite toggle, Mutashabihat modal). | **PASS** |
| `/verses/mutashabihat/` | Dedicated Mutashabihat explorer + reusable `MutashabihatModal.svelte`. Supports phrase filtering, overlapping occurrences, canonical word ranges, canonical Unicode snippets, and Mushaf deep links. Public-configured builds fail closed to an honest pending-scholarly-approval state. | **PASS** |
| `/radio/` & `/radio/[slug]/` | Bridged `catalog.ts` cleanly to schema-v2 `radio-catalog` (163 stations, 9 categories, 21 tags) + `local-media` thumbnails/artwork/stream URLs. Metadata browsable 100% offline; live streams require network and play via the unified persistent `AudioPlayer`. | **PASS** |
| `/المكتبة/` | Unified offline library status, pause/resume/update controls, theme selector, saved bookmarks & favorite ayahs management, and link to Sources & Credits. | **PASS** |
| `/المصادر/` | Offline-accessible Arabic-friendly presentation of the `source-attribution` pack (`17` resources, QUL/Tarteel contributors, font licenses, WOFF2 conversion disclosure, Fathaker-original assets, and honest unresolved redistribution status). | **PASS** |

### Storage & Isolation Boundaries

- **Isolated product namespaces:** IndexedDB `fathaker-product-v2`, Cache Storage `fathaker-product-v2-assets`, and SW shell `fathaker-product-v2-shell-<hash>` (never collides with v1 `fathaker-library-v1` or Phase 5 harness `fathaker-library-v2`).
- **Public fail-closed default:** `CLIENT_MODE` defaults to `"production"`, which hard-rejects `private_development` manifests and `containsPrivatePreviewData: true` with zero query-parameter bypass.
- **Audio integration:** Preserves all `18,708` legacy audio links mapped to canonical corpus ayahs (`1..6236`) through the existing unified persistent `<AudioPlayer>` (`playback.ts`); audio remains opt-in and excluded from core library installation.

---

## Live Private Product Preview (`http://127.0.0.1:4200/`)

Build and serve commands (outside Git):

```bash
export PATH="$HOME/fathaker-phase0-FO0IJBtD/B/runtime/bin:$PATH"

# Build integrated private product
node "$HOME/Documents/work/Fathaker/frontend/scripts/build-v2-product.mjs" \
  "$HOME/fathaker-quran-core-discovery-private/phase6a_scratch/product_site" \
  "$HOME/fathaker-quran-core-discovery-private/phase5_scratch/published_repo" \
  "$HOME/fathaker-parity-local.EJvz6Ewz/media" \
  private_development \
  channels/private-dev.json

# Start/recreate transient systemd user unit on :4200 (after reboot)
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
| `npm test` (unit tests) | **PASS** | `18 / 18` PASS (audio, mushaf, search, v2 offline & isolation) |
| `npm run build` (legacy v1 neutral) | **PASS** | All 7 static routes prerendered cleanly |
| `npm run test:pwa` & `WEB_LOCKS=1 npm run test:pwa` | **PASS** | Both schema-v1 PWA regression suites PASS (`oracles: 3`, cold starts `~240–265 ms`) |
| `tests/v2-product-integration.mjs` (`:4200`, 7 real-browser gates) | **PASS** | Cold auto-install (`1,336.2 ms`, `shellVerified: true`), 9 representative 1421H pages (`P50 25.96 ms`), Printed↔Flexible switch, Favorites/Bookmarks persistence, Search v2 worker (`"الحمد لله"` = `23`, p533 = `28`, Phrase #50 = `70`), Mutashabihat route, Persistent Audio continuity across Mushaf→Radio (`verse-v2-1:1` + `163` stations, fixture `/tone.wav` intercepted for deterministic loopback playback), Real `context.setOffline(true)` reload (`125.7 ms`) + unvisited `/المصادر/` (`17` cards) + offline Mushaf p604 + offline Search + Dark theme + Mobile `390×844` (`0` overflow) |
| Backend Django suite (SQLite & PG17) | **REUSED (Phase 5)** | Zero backend files modified in Phase 6A; `126 / 126` PASS baseline preserved |
| Interactive report `#p6` section & full 604-page integrated sweep | **UNRUN (Next step)** | 12 desktop/mobile/light/dark screenshots already captured under `report/screenshots/phase6a/`; remaining polish is wiring `#p6` into `:4195`, running full 604-page sweep + public fail-closed browser test, and generating optional portable review zip |

### Performance Comparison vs. Phase 5 Isolated Harness

| Metric | Phase 5 Isolated Harness (`:4197`) | Phase 6A Integrated Product (`:4200`) | Notes |
|---|---:|---:|---|
| Essential content library (Brotli-11) | `1,333,565 B` (`1.27 MiB`) | `1,333,565 B` (`1.27 MiB`) | Identical verified Phase 5 packs |
| App shell raw size | `1,155,359 B` (`45` files) | `5,029,037 B` (`410` files) | Full SvelteKit product + 163 prerendered station HTML/data routes + 153 station `.webp` thumbnails + full Bootstrap/Fathaker brand CSS |
| Cold online auto-install | `859.4 ms` | `1,336.2 ms` | Includes full 410-asset SvelteKit shell SHA-256 staging + 10 V2 packs |
| Offline reload | `259.12 ms` (dead-server median) | `125.7 ms` (network-disabled reload) | Served directly from verified SW + IDB |
| Warm Mushaf page navigation (P50) | `25.41 ms` | `25.96 ms` | Virtually identical (`+0.55 ms`) |
| Chromium origin storage estimate | `5,231,909 B` (`4.99 MiB`) | `8,714,442 B` (`8.31 MiB`) | Reflects full product shell + 163 station routes + station thumbs |

### Protected Checksums Verified Unchanged

- Original `db.sqlite3`: `2e2eb2d1392b9d3ac7b7b3cf889c0c22afd02865d06f6255fcf5b42f0a962523`
- Original `qul-bundle.zip`: `1693551e0d338a783e0f8b1f01e8fd3b9c11b900e23f224b97ebec685980a9e3`
- Legacy exporter output: `441214733ec69d0d0ba23abca9d62f28d212ac79dc74bccbcc81eb45b3f99731`
- Phase 4 review archive: `e5eef7e2966cfd7a49fd90cb425af4a4b8c61ef0e23ca1c64630c9331a3f317f`
- Phase 5 review archive: `c27abd91f842f93664305c46c0d84a2e444099bd7725b6e0fc6e270837e45256`
- Production `main`: `fc5c3b3aba3b5133faa396701731f66426c08c0b`
- Remote `origin/v2`: `3b2bab011afe86378fa3e86d5687d7b8c15bb422` (unpushed)
