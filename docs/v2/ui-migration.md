# Local UI migration

Branch `feature/fathaker-v2-ui-migration` starts at foundation `a63e2cb`. Private evidence lives under `~/fathaker-foundation-local.AKUHlBBH/ui-evidence/`.

## Installation

The old page abandoned the first install after 15 seconds. Chromium on the original production static build with 65 ms added to each local station request still had 269 shell assets staged after 16 seconds. At 32 seconds the worker had activated with 364 assets. IndexedDB had no active dataset. The same delay after the repair produced an active revision and offline-ready UI automatically. The console recorded no errors and both runs returned exclusively HTTP 200. See `installation-before.json` and `installation-after.json`. These runs reproduce one cause of the owner's message. The owner's original browser profile was not used.

The page observes the worker state, reports staging and can abort on pause. An already active worker can claim an uncontrolled tab again. Browser-managed waiting continues to protect playback across replacement.
