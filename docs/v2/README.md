# Fathaker V2 · architecture review

> **V2 is an archived engineering reference** since 2026-12-25. Start with the [V2 final reference](V2_FINAL_REFERENCE.md). The text below is from the planning of V2.

The current local milestone is [Product Readiness and Mobile Integration](product-readiness.md). The [handoff](HANDOFF.md) records the implementation branch, evidence and review boundary. The [functional parity review](functional-parity.md#review-result) and [foundation report](foundation.md) cover earlier checkpoints. The architecture and future product direction below are historical planning material.

**Review outcome.** The owner provisionally accepts Django/DRF, the monorepo split, SvelteKit/TypeScript with Nuxt fallback, Firebase Hosting, a local search worker and Capacitor with platform-owned audio. Web, installed PWA and Android lead delivery. iOS keeps the same content and playback contracts and has its own build, device and release gate. Existing URLs, APIs, migrations and visual identity are compatibility requirements. The next authorization requested is for disposable Phase 0 research and experiments.

**Product direction.** The V2 homepage will introduce the reader, search, Azkar and radio using the existing brand. Keep the current root redirect during migration and retain direct links to existing pages after homepage launch. Favorites and progress are local. Preserve historical radio counters. Core use requires no account. Same-origin rewrites are the default for online endpoints.

**Why this design fits Fathaker.** The local checkout contains all 6,236 verses. Two text fields for the entire corpus compress to about 0.50 MB. A simple desktop scan already resolves substring queries in milliseconds. Conversely, a radio detail GET currently writes to PostgreSQL. Separating those two workloads matters more for cost and reliability than changing the backend language.

**Release contract.** After automatic core installation reaches Ready, disconnect the device, terminate the app, open an unvisited reader page, read and search the whole corpus, follow a similar phrase, complete an Azkar repetition and Tasbeeh session, restore a favorite and play a downloaded track. Repeat after an interrupted update. Use the same tests with the network enabled and Django unavailable. During online playback the user can navigate between any internal pages with a single continuing playback session. Web offline availability depends on the browser retaining origin storage. Show that distinction before a user relies on it.

| Read in order | Purpose |
|---|---|
| [Baseline and parity](baseline.md) | Verified checkout, live observations, feature and route inventory |
| [Technology decision](technology.md) | Stable-release snapshot, weighted alternatives and approval gates |
| [Client and content](offline.md) | Install, persistence, personal records, Quran correctness and device search |
| [Playback and mobile](media.md) | Native boundaries, catalog, licensing and interruption behavior |
| [Publishing and delivery](delivery.md) | Monorepo, API, static routes, infrastructure, security and cost |
| [Execution and release](roadmap.md) | Priorities, experiments, budgets, risks, owner decisions and rollback |

The baseline distinguishes observations from historical reports. Design sections describe recommendations. Numeric budgets are proposed acceptance thresholds unless labeled measured. Actual device, editorial, billing and store evidence must be collected at the relevant platform or publication gate.

| Stage | Smallest useful scope |
|---|---|
| Phase 0 | Local static pages, synthetic or authorized fixtures, worker scan, automatic core install, one fault-injection case and separate native playback probes. Single producer, local HTTP origin, fixture checksum. No CMS or public release |
| First production release | Cleared and reviewed sources, deterministic signed manifest, staged atomic activation, readiness and recovery, one offline library, coordinated public HTML/manifest release, independently tested platform players. Start with a single publisher workflow and full replacement of changed shards |
| Later, triggered by evidence | Admin publishing enhancements after the workflow stabilizes; add selective prerendering only if build cost warrants it. Consider sync only for demonstrated account demand, binary deltas for excessive update bytes and additional CDN/services for measured delivery cost. Avoid speculative storage engines and general-purpose adapter frameworks |
