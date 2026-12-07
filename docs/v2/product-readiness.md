# Product Readiness and Mobile Integration

Local owner review on `feature/fathaker-v2-product-readiness`, based on functional parity commit `f5c16c6827c2065781eb3be0e0d2553c2e9c483f`. The private review directory is `~/fathaker-readiness-private/`. The planning, foundation, UI and functional-parity worktrees retain their original commits.

[Open the local product](http://127.0.0.1:4185/) · [Compare the screenshots](http://127.0.0.1:4189/) · [Device acceptance and build instructions](android-acceptance.md)

## Product review

The Arabic root page provides crawlable reader, search and directory links, ranked station links from the actual build catalog and a canonical URL. A saved reading position changes the reader action to a direct page link. Favorites replace the featured stations when available. Settings report library readiness. Browsers with an install prompt can offer app installation separately.

The Django base template and brand styles supplied the two-column footer, responsive logos, description, invitation for suggestions, prayer, social icons, navigation lists and copyright. The snapshot has five social entries and zero ordinary footer-menu entries. Their original destinations and accessible names are present in static HTML. The gallery shows the original Django footer beside the restored footer in both themes. Audio remains mounted in the root layout across navigations. A synthetic tone button is available to automated tests through the explicit sessionStorage flag `fathaker-audio-test=1`.

The library notice occupies document flow below the header. It can be dismissed while installation continues. App files and content report progress separately. Settings expose pause, resume, available storage usage and repair. A verified completion notice expires after 4.5 seconds and is remembered per content revision. Pause, notices and personal data survive reopening. A missing cached route, constrained connection, low storage and interrupted or corrupt replacement have distinct recovery paths. A waiting worker can activate after the old clients close. Browser installation, offline-library initialization and live streaming have separate controls.

| Surface | Web and installed PWA | Android |
|---|---|---|
| Navigation | Public URLs, browser history, site header, three mobile links, web footer | Packaged home, five persistent destinations, system Back, compact header, About and licenses in More |
| Storage | Verified service-worker shell and atomic IndexedDB content activation | Android installs an immutable, app-private APK asset bundle. A native bridge reads its content revision. The same digest, schema, verse count and reference checks precede atomic activation in the WebView's private IndexedDB. Personal records use a separate store. Ready requires the active revision to match the package. |
| Data updates | Same-origin worker replacement and content manifest | A replacement APK supplies a new immutable manifest and content object. An interrupted content transaction keeps the last committed library. A restart retries from packaged assets. |
| Playback | One HTML audio element and the browser Media Session | One Media3 ExoPlayer and MediaSessionService. WebView controls attach through a MediaController. The service owns focus, noisy-route handling, notification and background playback. |
| Sharing and installation | Web Share or copy link, browser install prompt or iOS instructions | Android Share Sheet exposes the public station URL. The native UI omits PWA prompts. Verified Android App Links require later domain and signing configuration. |

A separate SQLite search engine would duplicate the qualified worker and IDB transactions for this 5.25 MB corpus. The APK supplies durable content and app-private WebView storage supplies the searchable copy. Uninstalling the app removes its local personal data. There is no backend dependency during native initialization.

## Toolchain and security decision

**FAIL for a production Android build or release.** Registry metadata for CLI 7.6.11, 8.6.3 and 9.1.0 each declares `tar ^7.5.3`. The latest compatible 7.x found was 7.5.24. The locked dependency audit recorded 19 high and one moderate advisory against tar. The runtime-only package audit returned zero. The reachable build operation is extraction of the bundled Cordova template during normal `cap sync android`. The newer patched tar major falls outside the CLI's declared range. The audit and package metadata were rechecked independently of the Phase 0 debug build. [Capacitor CLI registry metadata](https://registry.npmjs.org/@capacitor%2fcli) · [node-tar upstream security advisories](https://github.com/isaacs/node-tar/security/advisories)

Local debug qualification used the matched CLI, core and Android 7.6.11 set, Node 24.13.0, JDK 21, Gradle 8.11.1, AGP 8.7.2, compile/target SDK 35, min SDK 23 and Media3 1.5.1. Only the Phase 0 probe had an app ID in the inspected project material. **`com.fathaker.app` is provisional for owner review.** The release variant is disabled. The APK signature verified with v1 and v2 and one signer. All 559 files in the reviewed static site matched the assets inside the APK byte for byte.

The Android installer ran in an unprivileged Ubuntu container with a new home, no inherited host credentials, dropped capabilities and no Docker socket. CLI extraction and Gradle compilation ran with networking disabled. Build inputs comprised staged sources, the explicit private web bundle and dedicated tool caches. The only signing identity was a local debug key generated in this builder. The isolated builder lockfile is separate from the web lockfile. No forced dependency override or advisory suppression was used. See `builder/app/audit.json`, `qualified-build.log` and `qualified-repeat.log` in the private directory.

## Content provenance and alignment

The owner confirms that the current Quran database derives from an earlier database they personally created. This establishes the stated origin of the structure and compilation. The underlying Quran text, a particular digital edition's glyphs and orthography, the compilation and its two stored text representations, font software, recorded performances, artwork and provider streams each require their own attribution and rights evaluation. The local production snapshot remains the primary source. Its SHA-256 before and after was `2e2eb2d1392b9d3ac7b7b3cf889c0c22afd02865d06f6255fcf5b42f0a962523` over 5,959,680 bytes. The core export digest is `441214733ec69d0d0ba23abca9d62f28d212ac79dc74bccbcc81eb45b3f99731`.

The checked-in importer, phrases asset and inverse ayah index agree on all 814 groups and 3,558 occurrence references. The nearby `aya_pos_for_fathaker` experiment draws ayah segments on page images. Its page-10 file uses surah and ayah identifiers and geometry. It supplies neither the original text importer nor a phrase word-alignment table. The precise earlier edition and original word-token source remain unidentified.

The existing audit was reproduced byte for byte. It found 1,365 literal span matches after mark stripping, 2,190 differing spans and three occurrences of the unusable source range. Of the 2,190, 887 have different space-delimited token counts. Five match when spaces are removed, and four match using an exploratory alif/maqsurah fold. Those observations do not establish editorial equivalence. Phrase 7138 still declares source words 17–21 in S48V24, whose display string contains 20 space-delimited words. Unsupported highlights remain withheld. Stored scripture, ranges and declared counts retain their original values.

## Measured delivery

Both sites were served over loopback by the same compressed static server and loaded in fresh Chromium profiles. Encoded-body figures include HTML and resource bodies through the page load boundary. Request counts continue through verified Ready. Required installation bytes are the uncompressed core, manifest, verified shell objects and worker. Desktop timing samples are distinct from AVD or physical-device performance.

| Measure | Functional parity | Readiness |
|---|---:|---:|
| Initial page, compressed body | 562,764 B | 323,299 B |
| Initial JavaScript, compressed body | 60,186 B | 64,385 B |
| Initial UI font | 460,667 B | 210,896 B |
| Required offline installation | 10,297,076 B | 9,905,636 B |
| Fresh requests / distinct paths | 627 / 552 | 453 / 404 |
| First search to rendered results | 52.9 ms | 43 ms |
| Warm search to render P95 | 33.5 ms | 33.5 ms |
| Offline cold usable reader P95, 30 launches | 380.8 ms | 380.6 ms |
| Sampled search-worker JS heap | 8,096,132 B | 8,213,488 B |

The original 555,100 B figure was an estimated gzip body size. Pinning the unused UI font width axis at 100% and retaining the weight axis reduced the font payload. The bundled Noto license permits modification and redistribution with its notice. The original character map and glyph order match. HarfBuzz produced identical glyph IDs, clusters, advances and offsets for all 6,236 marked verses at weights 400, 600 and 700. Amiri Quran remained byte-identical. One route-scoped station index replaces 163 per-station data files. All station HTML routes remain available offline. The corresponding initial Resource Timing transfer estimates including headers were 572,064 B before and 336,799 B after. The network run is in `m-before/landing.json` and `m-after/landing.json`. Timing is sensitive to concurrent load. An earlier concurrent run measured 590.2 ms cold P95 and 35.6 ms warm-render P95.

## Acceptance ledger

| Status | Check | Evidence or limitation |
|---|---|---|
| PASS | Django | 55 tests each on disposable SQLite and PostgreSQL 17, system check, migration drift, static collection, exporter contract, 14-record migration rehearsal, local container build and admin/static smoke |
| PASS | Web build and units | Zero Svelte warnings/errors, six unit tests, neutral and private prerender, 163 station routes |
| PASS | Web reader and search | 604 pages, 6,236 display strings, 114 surah headings, 340 ordered Django comparisons online and another 340 offline, six modes, results and history |
| PASS | Web reader preferences, bookmarks, favorites, filters, sorting, related verses | `qual-ui.log`, `qual-journey.log`, `qual-pages.log`. Reference navigation, escaped rendering, persisted font setting, theme, source failure and player continuity |
| PASS | Web/PWA installation | Delayed shell, pause mid-transfer, resume, Web Locks and transaction fallback, storage shortage, Save-Data, dismiss and allow completion, ready deduplication, shell eviction, corrupt manifests/objects, interrupted transactions, stopped-origin launches, preserved personal records |
| PASS | Same-origin replacement | Old audio continued while the replacement waited. Closing the last old client let it activate. Cold relaunch retained the digest and saved favorite. `upgrade.log` and `upgrade-final.log` |
| PASS | PWA affordance | Automated platform-event simulation exercised a single explicit prompt, plus a real manifest and brand icons. Actual system-level PWA install on physical mobile hardware remains UNRUN. |
| PASS | Private Android build | Locally packaged assets, debug APK signature verification and isolated repeat build. See the device guide for the exact hash. |
| PASS | Native offline and personal records | Dedicated API 31 emulator, WebView 91. Cold airplane-mode initialization without an active service worker, all 604 rendered pages and 340 ordered offline worker comparisons on the AVD, related navigation, actual station favorites, theme, saved position and process restart. `qualified-update.log` records an aborted native content update, last-good digest and offline restart after replacing the APK. |
| PASS | Native media and navigation | Deterministic local audio, single OS session, foreground notification, pause and resume from the Android notification shade, play and pause from the emulator swipe lock screen, active playback while the emulator display slept, injected noisy-route broadcast, independent app taking focus, destroyed activity, reattachment, stop and service cleanup. Both real radio hosts also played, switched, survived navigation and recovered following a network interruption with user retry. |
| PASS | Android platform interactions | The station share action opened the system chooser. A tap on search opened the Android input method. Rotation retained accessible navigation and fit the landscape viewport. `qualified-platform.log` |
| PASS / FAIL | Actual web providers | Both sampled radio hosts returned audio and kept playing across navigation. The sampled cdn.islamic.network recording returned 206 and played. The sampled cdn.alquran.cloud recording failed DNS resolution. `providers.log`; other recordings were unprobed. |
| UNRUN | Physical-device qualification | No personal device installation or changes were authorized. Hardware lock screen, wired/Bluetooth routes, telephony interruptions, device power management and TalkBack await owner testing. |
| UNRUN | iOS build/device, store registration, production signing and public rollout | Outside the qualified environment and release authorization |
| PENDING | Visual and editorial owner acceptance | 49 locally viewable captures including seven original Django references. Private asset rights, source alignment and builder security remain release gates. |

The test suite uses a deterministic audio interception only in its reproducible web journeys. Public-provider runs used the stored media URLs. Emulator tests exercised a real native process and media service. The gallery captions identify the platform and the audio source category.

## Evidence and review boundary

The private artifact directory contains the original qualification output. `qual-check.log`, `qual-unit.log`, `qual-neutral.log` and `qual-private.log` cover builds and units. `qual-real.log` covers the ordered Django oracle. `qual-corpus-shared.log` records the exhaustive offline browser check. `qual-readiness.log`, `qual-slow.log`, `qual-locks.log`, `qual-ui.log` and `qual-journey.log` cover installation, routes, accessibility assertions and playback. `django.log`, `pg.log` and `rehearsal.log` cover backend verification. `metrics.json` contains the performance comparison.

On the review APK, `android-final-all.log` records the successful combined full-corpus, media, personal data, focus, navigation and real-station replay. `qualified-lock-screen.log` and the independent harness replay in `android-lock-replay.log` record pause and resume from the emulator swipe lock screen. Early attempts using generic ADB media-key injection failed to produce the expected state change with the screen off. The successful replay activated the visible notification actions and read Fathaker’s own MediaSession state after each tap. Screen-off playback was tested separately with the activity in the background. `qualified-update.log` and `qualified-platform.log` record native content replacement and system interactions. The physical-device checklist covers lock-screen actions, a hardware headset and manufacturer-specific interruption behavior.

The milestone stops at local product review. The security gate, individual media and edition rights, owner visual acceptance and physical device qualification remain open. One sampled legacy audio provider failed. No public distribution, production cutover or store signing was performed. The branch ledger and private build restart instructions are in the [handoff](HANDOFF.md) and [device guide](android-acceptance.md).
