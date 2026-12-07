# Fathaker V2 Antigravity handoff

Start in this repository on `v2`. The verified implementation base is `3a0f8ab6993419c9fc0d6156ee8943dc630bab8c`. Run `git rev-parse HEAD` for the consolidation tip. Planning, foundation, UI migration, parity, readiness and Android polish are all ancestors. Their branches remain recovery references.

## Priority 1 · Android Quran reader freeze

Owner report: Opening the Quran reader and selecting any ayah causes the Android application to become unresponsive.

Reproduce on the current debug build with an approved device or emulator and diagnose before changing code. Capture logcat and the WebView console or performance trace around the tap. Candidate investigation areas include the selection handler, reader action sheet/dialog lifecycle, native WebView and pointer events, reactive updates, main-thread blocking or loops, and any ensuing native audio bridge call. These are hypotheses. Preserve the Quran text, visual identity and offline behavior. The owner will provide additional observations later.

The owner physically accepted the improved splash and confirmed notification and lock-screen artwork are resolved. Stabilization is the current scope.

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

Capacitor CLI archive-extraction dependency audit, remaining physical Android qualification, iOS qualification, legacy recitation provider failures, unresolved Mutashabihat alignment conventions, and applicable media and font redistribution rights. Use the existing isolated Android debug builder. Production main remains the production line.
