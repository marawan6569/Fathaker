# Fathaker V2 — Phase 6C: Security, Content Authenticity & Publishing

**Status:** **OWNER ACCEPTED — CLOSED** (checkpointed on `origin/v2` — **NOT merged to `main`**, **NOT deployed publicly**, **NO live Neon changes**, **NO production signing keys generated**, **Phase 6D READY — NOT started**)  
**Baseline:** Closed Phase 6B checkpoint `f75e2155b3d30d613f74058f0809dbb766b7c741` (protected production `main` untouched at `fc5c3b3aba3b5133faa396701731f66426c08c0b`)  
**Implementation Checkpoints:** Initial Phase 6C `0e70585091799e56dbfd018755827b24d4731928` → Defensive remediation `89f628e6d69a59977de975570c6db8b370c0e694` → Operational corrections `687cf26a4b39b9a38e3b9e66772b87517d2f4300` → Final closure commit on `origin/v2` (`git rev-parse HEAD`).  
**Scope:** Simple, auditable cryptographic content authenticity, anti-replay, PostgreSQL DB-level immutability & least-privilege preflight, single-read offline integrity binding, application/dependency security hardening, and fail-closed publishing readiness for Fathaker V2's first public release.

---

## 1. Threat Model & Trust Boundaries

Fathaker V2 has not yet been publicly released and has zero existing SPA users. Rather than introducing speculative enterprise PKI, HSM orchestration, or multi-tenant key servers, Phase 6C adopts a minimal, auditable security architecture rooted in **offline-capable Ed25519 release signing** and **database-enforced content immutability**.

### 1.1 Trust Boundaries

| Boundary | Component(s) | Trusted For | NOT Trusted For |
|---|---|---|---|
| **B1 — Editorial Database** | PostgreSQL (`backend/quran_core`) + ordinary Django DB role | Storing staged editorial drafts, canonical Quran corpus, locked snapshots, and release records; enforcing row/table immutability via triggers/constraints | Defending against PostgreSQL superuser / table-owner DDL bypass (`ALTER TABLE DISABLE TRIGGER`, `DROP TRIGGER`) |
| **B2 — Content Publisher** | Django management command + `backend/quran_core/services/publisher.py` + `signing.py` | Validating rights/scholarly eligibility (`fail-closed`), exporting deterministic canonical JSON packs, hashing SHA-256 digests, and emitting detached Ed25519 signatures | Storing production private keys inside Git, web roots, CI logs, or unencrypted backups |
| **B3 — Signing Environment & Private Keys** | Offline or isolated operator signing workstation / key file (`chmod 0600` outside Git) | Authorizing what constitutes an authentic Fathaker release manifest and channel pointer for a specific trust domain (`production` vs `private_development`) | Signing across trust domains or bypassing publication eligibility gates |
| **B4 — Static Hosting / CDN** | Static HTTP server / object storage / CDN serving `/content-v2/*` | Delivering immutable release artifacts, manifests, channel pointers, and `.sig.json` envelopes | **Untrusted for content authenticity or freshness** — CDN compromise cannot forge valid Quran text, substitute manifests, or replay older channel sequences to already-installed clients |
| **B5 — Channel & Release Manifests** | `channels/<ch>.json` + `.sig.json`, `releases/<id>/manifest.json` + `.sig.json` | Binding monotonic `channelSequence`, `releaseSequence`, `manifestSha256`, `trustDomain`, compatibility bounds, and SHA-256 hashes of every pack and font binary | Self-introducing new public signing keys (trust roots are strictly compiled into the app shell) |
| **B6 — Browser & Native Clients** | SvelteKit static app shell (`frontend/`), Service Worker, Web Worker, Android/iOS WebView wrapper | Pinning Ed25519 public trust roots, verifying signatures before trusting metadata or activating releases, enforcing monotonic anti-replay, authenticating stored Quran packs | Defending against a compromised app shell, compromised OS/browser runtime, or a compromised local user device |
| **B7 — Client Persistence** | IndexedDB (`releases`, `packs`, `meta`, `personal`, `leases`), Cache Storage (`assets`, `shell`), Service Worker | Durable offline storage and atomic activation/rollback | **Not blindly trusted for Quran text authenticity** — stored manifests are re-verified against pinned Ed25519 roots and authoritative Quran packs are re-hashed canonically against authenticated manifest digests |

### 1.2 Threat Classification

| Threat | Mechanism | Phase 6C Mitigation | Residual Risk / Boundary |
|---|---|---|---|
| **Accidental corruption** (bit-rot, truncated download, interrupted write) | Network drop, SIGKILL, disk/IDB glitch | Detached Ed25519 verification + SHA-256 wire/decoded/asset verification + Phase 6B atomic staging & surgical repair | None for undetected Quran corruption; triggers visible recovery or offline rollback |
| **Malicious content substitution** (CDN/MITM alters Quran text and recomputes SHA-256 hashes) | Attacker modifies `quran-script-*.json`, updates `manifest.json` hashes, serves unsigned or self-signed manifest | Fail-closed detached Ed25519 signature check on both channel and manifest against pinned trust roots; rejects recomputed unsigned or rogue-key manifests | Blocked unless production private key OR app shell is compromised |
| **Replay / unauthorized downgrade** | CDN replays an older validly signed `channels/public.json` (e.g. `seq=1` after `seq=2`) or substitutes a different manifest at the same sequence | Signed monotonic `channelSequence` + `releaseSequence` persisted atomically in IndexedDB `ChannelTrustState`; same-sequence digest substitution rejected; local offline rollback does NOT lower `highWaterChannelSequence` | First-install and cleared-storage clients lack prior local state (documented honestly in §4.4) |
| **Compromised static hosting / CDN** | Attacker controls `/content-v2/*` responses | Cannot forge Quran text, cannot introduce a new key, cannot downgrade existing clients, cannot serve path-traversal or unlisted assets | Can cause DoS (withholding updates / returning 404/500) or freeze a brand-new client at the oldest still-trusted release signed by a non-revoked key |
| **Compromised signing key** | Production Ed25519 private key leaked | Key rotation & explicit key revocation list (`revokedKeyIds` + `minChannelSequence` / `retiredAfterChannelSequence`) shipped via an app-shell update, followed by publisher-authorized emergency rollback if needed | Clients remain exposed until they receive the updated app shell containing the revoked key ID |
| **Privileged database access** | Direct SQL `UPDATE`/`DELETE`/bulk/M2M/cascade on published/frozen Quran tables using the application DB role | 32 PostgreSQL triggers (21 trigger functions + 9 helper functions = 30 functions in isolated schema `quran_core_guard`, migrations `0007` + `0008`) + canonical `FOR NO KEY UPDATE` / `FOR UPDATE` / `FOR SHARE` lock hierarchy + `check_pg_runtime_security` preflight | PostgreSQL superuser / table owner can disable triggers or alter schema (explicitly documented in §5.3 & `deployment/MIGRATION.md` / `deployment/PROVISIONING.md`) |
| **Local IndexedDB / Cache Storage tampering** | Malicious script or local manipulation edits stored Quran pack AND updates stored `releases` manifest SHA-256 in IndexedDB | `verifyPersistedRelease`, `MushafProvider`, and `search.worker.ts` re-verify stored `manifestSignature` against pinned Ed25519 roots AND re-hash authoritative Quran packs canonically before presenting data as verified | Blocked against non-app-shell local tampering; cannot stop an attacker who already owns arbitrary code execution inside the origin |

### 1.3 Explicit Limitations of Client-Side Verification

Client-side cryptographic verification **cannot protect against compromise of the application shell or embedded trust roots themselves**:
1. **Compromised App Shell Hosting:** In a web browser (PWA), the JavaScript bundle containing the pinned Ed25519 public keys and verifier code is delivered from the web origin. If an attacker compromises the web-shell origin (or TLS certificate) and serves a modified SvelteKit bundle with attacker-controlled trust roots or disabled signature checks, client-side verification is bypassed for users who load that malicious shell. Native mobile packages (signed Android APK/AAB and signed iOS IPA via app stores) and HTTPS/HSTS + strict CI release signing mitigate this boundary, but web delivery inherits web-origin trust.
2. **Compromised Client Device / Browser Extension:** A rooted device or malicious browser extension with access to the origin can alter DOM output or in-memory JS execution after verification completes.
3. **Key Revocation Latency:** Because untrusted channel metadata is strictly forbidden from introducing or revoking trust roots, revoking a compromised signing key requires shipping an updated app shell (or native app update).

---

## 2. Deterministic Versioned Signing-Byte Contract (`fathaker-sig-v1`)

Phase 6C uses **standard Ed25519 (RFC 8032)** exclusively — zero custom cryptographic primitives:
- **Python publisher/verifier:** `cryptography==51.0.1` (`Ed25519PrivateKey` / `Ed25519PublicKey`, OpenSSL backend, strict RFC 8032).
- **TypeScript browser/WebView verifier:** Native Web Crypto `Ed25519` (`crypto.subtle.verify("Ed25519", ...)`) when supported (modern Chromium 137+, Firefox, Safari, Node 24), with transparent automatic fallback to **`@noble/ed25519@3.3.0`** (MIT, zero dependencies, Cure53 audited) configured with **`{ zip215: false }`** for strict RFC 8032 parity on older WebViews such as Android API 31 WebView 91.

### 2.1 Canonical JSON Serialization Contract

Both `backend/quran_core/services/signing.py::canonical_json_bytes_strict` and `frontend/src/lib/v2/signing.ts::canonicalJsonBytesStrict` produce byte-identical UTF-8 JSON:
- Object keys sorted strictly by **Unicode code point** (NOT JavaScript UTF-16 code units — `compareCodePoints()` handles supplementary-plane characters `> U+FFFF` identically to Python `sort_keys=True`).
- Compact separators `","` and `":"` with zero trailing whitespace.
- `ensure_ascii=False` (raw UTF-8 Arabic & Unicode characters preserved byte-faithfully).
- Non-finite numbers (`NaN`, `Infinity`, `-Infinity`), `undefined`, `bigint`, functions, and symbols are rejected (`NON_CANONICAL_JSON`); `-0` normalizes to `0`.
- Verified cross-language parity via live Python↔TypeScript tests covering Arabic tashkeel (`بِسۡمِ`), ZWJ/ZWNJ, astral code points (`U+1F4D6` vs BMP `U+FF01`), nested objects, booleans, nulls, and integers.

### 2.2 Signing Bytes Layout

For every signature entry in a detached `.sig.json` envelope (`shared/contracts/v2/signature.schema.json`), the exact bytes signed/verified by Ed25519 are:

```text
fathaker-sig-v1\n
alg=Ed25519\n
domain=<production|private_development>\n
type=<manifest|channel>\n
subject=<releases/<releaseId>/manifest.json|channels/<channel>.json>\n
keyId=<keyId>\n
payloadSha256=<lowercase-64-hex-sha256-of-canonical-payload-bytes>\n
<exact-canonical-utf8-json-bytes-of-signed-payload>
```

Security properties enforced by this domain-separated preamble:
- **Version binding:** `fathaker-sig-v1` prevents cross-version confusion.
- **Algorithm binding:** `alg=Ed25519` prevents algorithm downgrade/confusion.
- **Trust-domain isolation:** `domain=production` vs `domain=private_development` makes signatures cryptographically non-transferable between environments.
- **Artifact-type isolation:** `type=manifest` vs `type=channel` prevents swapping a signed manifest envelope into a channel slot (or vice versa).
- **Subject path binding:** `subject=channels/<name>.json` or `subject=releases/<id>/manifest.json` prevents copying a validly signed envelope from one channel or release ID onto another.
- **Key ID binding:** `keyId=<id>` binds the signing identity into the signed message itself.
- **Strict chain binding:** Signed channel metadata binds `activeReleaseId`, `releaseSequence`, `manifestPath`, `manifestSha256`, `manifestSignaturePath`, and `trustDomain`; the signed release manifest binds `releaseId`, `releaseSequence`, `trustDomain`, `compatibility`, `signingKeyIds`, and SHA-256 digests of every content pack (`wireSha256`, `decodedSha256`) and font binary (`sha256`).

### 2.3 Fail-Closed Verification Rules

Every verification call (`verify_detached_signature` in Python and `verifyDetachedSignature` in TypeScript) fails closed on:
- Missing `.sig.json` envelope (no unsigned production fallback).
- Malformed JSON, schema violation, or non-canonical payload bytes (`canonicalBytes !== rawBytes`).
- Unsupported `sigContractVersion` or unsupported `algorithm` (e.g., `RS256`, `none`, `Ed448`).
- Malformed Base64 or wrong decoded byte length (`!== 64` bytes for signature, `!== 32` bytes for Ed25519 public key).
- Unknown `keyId`, wrong `trustDomain`, revoked `keyId`, or retired `keyId` used at `channelSequence > retiredAfterChannelSequence`.
- Mismatched `artifactType`, `subject`, or `payloadSha256`.
- Cryptographic Ed25519 verification failure on any pinned key matching `keyId`.
- Query-string or runtime config bypasses (`?preview=1`, `?mode=private_development`, `?skipSig=1`) are strictly ignored; client mode and trust roots are compile-time constants (`__FATHAKER_CLIENT_MODE__`).

---

## 3. Key Management & Compromise Recovery Runbook

### 3.1 Separation of Trust Domains

- **`private_development`:** Uses dev-only Ed25519 keys stored outside Git (`~/fathaker-quran-core-discovery-private/phase6c_keys/`, directory `0700`, private PEMs `0600`). Public keys (`fathaker-dev-2026-k1`, `fathaker-dev-2026-k2`) are compiled ONLY into `private_development` builds and **completely stripped (`0` occurrences)** from `production` builds via Vite compile-time dead-code elimination.
- **`production`:** `PRODUCTION_TRUST_ROOTS` is intentionally empty (`[]`) in Phase 6C so any `production`-configured client fails closed until the owner authorizes real production key provisioning. **Zero real production signing keys were generated during Phase 6C.**
- **Private key hygiene:** Private PEM files are never committed to Git, never placed in `frontend/`, `backend/`, build outputs, APKs, logs, content repositories, or review archives.

### 3.2 Production Key Generation & Storage Procedure (Owner-Authorized Milestone Only)

When the owner authorizes production launch:
1. Generate two Ed25519 keys (`fathaker-prod-YYYY-k1` active, `fathaker-prod-YYYY-k2` cold standby) on an offline, air-gapped or dedicated signing machine using `cryptography` (OpenSSL) with `chmod 0600` encrypted PKCS#8 PEM storage (passphrase-protected) or a hardware token/YubiKey.
2. Store encrypted offline backups of both private keys in at least two geographically separated owner-controlled vaults (e.g., encrypted hardware media / sealed physical backup + password manager recovery). Never store private keys in GitHub Secrets unless explicitly restricted to an owner-approved protected release environment with manual approval gates.
3. Commit ONLY the 32-byte Base64 public keys, `keyId`, `trustDomain: "production"`, and `status: "active"` into `frontend/src/lib/v2/trustRoots.ts` (`PRODUCTION_TRUST_ROOTS`), and mirror them in the publisher verification config.

### 3.3 Planned Key Rotation Procedure (Zero Downtime)

1. **Introduce standby/next public key (`k2`)** into `PRODUCTION_TRUST_ROOTS` with `status: "active"` in an app-shell release *before* switching primary signing.
2. **Dual-sign transition window:** Publish new releases and channel pointers signed by **both** `k1` and `k2` (`--signing-key k1:path1 --signing-key k2:path2`). Old app shells verify `k1`; new app shells verify both `k1` and `k2`.
3. **Retire `k1`:** Once old app shells have updated, publish with `k2` only and set `k1` in `trustRoots.ts` to `status: "retired"` with `retiredAfterChannelSequence: <last-k1-seq>`. Historical releases at `<= retiredAfterChannelSequence` remain verifiable for local offline rollback, while any attempt to sign a new update with `k1` at `> retiredAfterChannelSequence` is rejected.

### 3.4 Key Compromise Recovery Procedure

If a production signing key (`k1`) is suspected or confirmed compromised:
1. **Immediately halt publishing** with `k1` and preserve audit logs of published channel/manifest artifacts.
2. **Ship emergency app-shell update** marking `k1` as `status: "revoked"` in `PRODUCTION_TRUST_ROOTS` (keeping/activating uncompromised `k2` or a freshly generated `k3`). Any manifest or channel relying solely on a revoked key is immediately rejected even if its signature is mathematically valid.
3. **Advance `channelSequence` with `k2`/`k3`:** Publish a clean verified release (or a publisher-authorized emergency rollback via `publish_authorized_channel_rollback`) at a strictly higher `channelSequence` signed by the uncompromised key.
4. **If an attacker already published a malicious release at sequence $N$:** Publish the clean/rolled-back release at sequence $N+1$ (or higher) with `rollbackAuthorization` referencing the incident ID so clients move forward monotonically out of the compromised release.

---

## 4. Anti-Replay & Authorized Rollback Policy

### 4.1 Monotonic Sequencing Model

Every published release and channel carries explicit positive integer sequence numbers:
- **`manifest.releaseSequence`:** Monotonic release order within a trust domain.
- **`channel.channelSequence`:** Strictly monotonic sequence number for each signed update to a channel (`channels/<name>.json`).
- **Persisted `ChannelTrustState` (IndexedDB `meta` store):** Atomically updated inside the same strict-durability activation transaction as `activeReleaseId`:
  - `highWaterChannelSequence`
  - `highWaterReleaseSequence`
  - `highWaterReleaseId`
  - `highWaterManifestSha256`
  - `lastAuthorizedRollbackIncidentId`

### 4.2 Three Distinct Scenarios

| Scenario | Trigger | Policy & Behavior | Effect on `highWaterChannelSequence` |
|---|---|---|---|
| **1. Unauthorized network downgrade or replay** | Server serves `channelSequence < highWaterChannelSequence`, OR same `channelSequence` with different `activeReleaseId`/`manifestSha256`, OR `releaseSequence < highWaterReleaseSequence` without valid `rollbackAuthorization` | **HARD REJECT (`verification_failed`)** — active release and all user data preserved untouched | Unchanged |
| **2. Local offline rollback (Phase 6B feature)** | User explicitly triggers rollback in Library/Settings UI to the previously verified local release (`previousReleaseId`) | **ALLOWED OFFLINE** — switches `activeReleaseId` to verified `previousReleaseId` after re-checking its pinned Ed25519 signature | **MUST NOT RESET OR LOWER** `highWaterChannelSequence` or `highWaterReleaseSequence` (verified in Gate S6: replaying `seq=1` from network remains blocked after local rollback!) |
| **3. Publisher-authorized emergency rollback** | Publisher invokes `publish_authorized_channel_rollback()` emitting a newly signed channel at `channelSequence > highWaterChannelSequence` with `rollbackAuthorization: { authorized, fromReleaseId, toReleaseId, reason, incidentId }` | **ALLOWED ONLY AFTER CRYPTOGRAPHIC TARGET AUTHENTICATION** — publisher cryptographically verifies the target release's existing `manifest.json` + `manifest.sig.json` against the applicable `trust_roots` (defaulting to `[sk.to_trust_root() for sk in signing_keys]`), manifest identity (`releaseId`, `subject`, `artifactType="manifest"`), trust domain/environment (`trustDomain`, `publicationMode`), `trustModel.signingKeyIds`, and revocation/retirement policy at `next_seq`, and verifies the newly signed rollback channel before touching channel files on disk; client re-verifies all bindings and target manifest signature before activation | **ADVANCES** `highWaterChannelSequence` to the new higher value (e.g., `3`), permanently blocking replay of the broken release (`seq=2`)! |

### 4.3 Honest Documentation of Inherent Limitations

Phase 6C intentionally does **not** overclaim guarantees that client-side state alone cannot provide:
1. **First-install (TOFU / freeze risk):** A brand-new device with empty IndexedDB has no prior `ChannelTrustState`. A compromised CDN could serve an older validly signed channel (`seq=1` instead of `seq=2`) until the client observes a higher sequence or an app-shell update sets a higher minimum sequence/retires older keys.
2. **Cleared browser storage:** If the user clears site data / IndexedDB, `ChannelTrustState` is wiped and the client returns to first-install state.
3. **Offline freshness:** An offline client cannot detect whether a newer release or revocation has been published while disconnected; it continues serving its verified local release safely.
4. **Key revocation latency:** Revocations take effect when the client updates its app shell (Service Worker / native store update); untrusted channel metadata is never allowed to mutate trust roots.
5. **No trusted wall-clock assumption:** Anti-replay relies strictly on monotonic integer sequence numbers (`channelSequence`, `releaseSequence`) rather than client `Date.now()` comparisons, avoiding false failures from skewed device clocks (timestamps like `publishedAt` / `authorizedAt` are recorded for auditability only).

---

## 5. PostgreSQL Database-Level Immutability Coverage Matrix

Phase 6C preserves all historical migrations (`0001`–`0006`) untouched and adds reversible additive migrations **`backend/quran_core/migrations/0007_phase6c_pg_immutability_triggers.py`** and **`backend/quran_core/migrations/0008_phase6c_pg_immutability_hardening.py`** (no-op on SQLite; installs **32 hardened PL/pgSQL triggers** invoking **21 trigger functions** and **9 helper functions** — **30 `SECURITY DEFINER` functions total** — inside isolated schema `quran_core_guard` on PostgreSQL). Verified directly against **disposable local PostgreSQL 17** (`0008 → 0007 → 0006 → 0007 → 0008` reversibility with preservation of pre-existing `TEMP` restrictions, 30+ raw SQL/bulk/M2M/cascade/concurrency/least-privilege role tests, deployment preflight `check_pg_runtime_security`, and adversarial `pg_temp` + custom-schema `search_path` hijacking regressions). Live execution on production Neon PostgreSQL 18.7 remains **unverified** pending owner approval.

### 5.1 Protected Tables & Enforcement Rules

| Domain | Protected Tables | Frozen Condition | Blocked Operations (Raw SQL, ORM Bulk, Cascade) | Preserved Editorial Workflows |
|---|---|---|---|---|
| **Published Releases & Membership** | `quran_core_contentrelease` + all 8 `ContentRelease*` pin tables (`ContentReleaseSourceVersion`, `ContentReleaseCorrection`, `ContentReleaseAssetPack`, `ContentReleaseScriptVariant`, `ContentReleaseSearchProfile`, `ContentReleaseMutashabihat`, `ContentReleaseMushafLayout`, `ContentReleaseRenderProfile`) | `ContentRelease.status IN ('published', 'superseded', 'rolled_back')` | Direct `INSERT` into locked status, `UPDATE`/`DELETE` on locked `ContentRelease` (except allowed transition `published → superseded | rolled_back`), `INSERT`/`UPDATE`/`DELETE` on any pin table referencing a locked release, cascading delete of pinned targets | Creating/editing `draft` releases; adding/removing pin rows on `draft` releases; transitioning `draft → validated → approved → published` and `published → superseded | rolled_back` |
| **Canonical Corpus & Identities** | `quran_core_qurancorpus`, `quran_core_surah`, `quran_core_ayah`, `quran_core_qurantoken`, `quran_core_qurandivision` | Corpus referenced by any `validated`/`locked` artifact or `published` release | Raw SQL `UPDATE`/`DELETE` and cascading deletes of canonical surahs, ayahs, tokens, divisions | Initial ingestion into a fresh unvalidated/draft corpus |
| **Raw Source Provenance & Corrections** | `quran_core_rawsourcerecord`, `quran_core_editorialcorrection` | Always append-only (`RawSourceRecord`, `EditorialCorrection`) | Any `UPDATE` or `DELETE` via raw SQL or bulk ORM | `INSERT` of new raw source records and auditable correction records |
| **Source Versions** | `quran_core_sourceversion` | Referenced by any locked/validated script, layout, search profile, asset pack, or published release | Raw SQL `UPDATE`/`DELETE` mutating version/checksum/rights fields of frozen sources | Staging/updating unreferenced draft `SourceVersion` rows |
| **Token Script Representations** | `quran_core_scriptvariant`, `quran_core_tokenscripttext`, `quran_core_scriptfontcompatibility` | `ScriptVariant.validation_status IN ('validated', 'locked')` or pinned by published release | `INSERT`/`UPDATE`/`DELETE` on `TokenScriptText` or compatibility rows, or `UPDATE`/`DELETE` on frozen `ScriptVariant` | Building/editing `staged` variants; promoting `staged → validated` |
| **Mushaf Layouts & M2M** | `quran_core_mushafedition`, `quran_core_mushaflayoutversion`, `quran_core_mushafpage`, `quran_core_mushafline`, and M2M through-table `quran_core_mushaflayoutversion_equivalent_source_versions` | `MushafLayoutVersion.validation_status IN ('validated', 'locked')` or pinned by published release | `INSERT`/`UPDATE`/`DELETE` on pages, lines, layout metadata, edition identity, and M2M `equivalent_source_versions` through-table | Editing `staged` layouts and their pages/lines/M2M links |
| **Search Profiles** | `quran_core_searchprofileversion`, `quran_core_ayahsearchprofile` | `SearchProfileVersion.validation_status IN ('validated', 'locked')` or pinned by published release | `INSERT`/`UPDATE`/`DELETE` on `AyahSearchProfile` or frozen `SearchProfileVersion` | Generating/updating `staged` search profiles |
| **Asset Packs & Render Profiles** | `quran_core_assetpack`, `quran_core_assetfile`, `quran_core_renderprofile` | `AssetPack.is_locked = TRUE` or pinned by published release (`RenderProfile` pinned by published release) | `INSERT`/`UPDATE`/`DELETE` on `AssetFile`, `UPDATE`/`DELETE` on locked `AssetPack` or published `RenderProfile`, cascading deletes | Staging unlocked `AssetPack` / `AssetFile` rows and draft `RenderProfile` rows |
| **Mutashabihat Provenance** | `quran_core_mutashabihatphrase`, `quran_core_mutashabihatoccurrence` | Always preserves `raw_source_id` / provenance & prevents deletion/mutation of immutable published snapshots (`MutashabihatSnapshot` pin) | `DELETE` or tampering with pinned snapshot membership / provenance | Live scholarly editorial review (`review_status`, `approval_source`, `reviewer_notes`) on working phrases remains allowed without mutating already-published snapshots |

### 5.2 Schema Isolation, Function Resolution & Concurrency Serialization

- **Isolated `quran_core_guard` schema (`0008`):** All **30 functions** (**21 trigger functions** + **9 helper functions**, backing **32 triggers** across `quran_core_*` tables) reside exclusively in dedicated schema `quran_core_guard` owned by the migration role, with legacy unqualified `public.quran_core_*` functions dropped. `REVOKE ALL ON SCHEMA quran_core_guard FROM PUBLIC` and `REVOKE ALL ON FUNCTION quran_core_guard.* FROM PUBLIC` are enforced inside `0008`. Database-wide (`REVOKE TEMP ON DATABASE <db> FROM PUBLIC`) and shared-schema (`REVOKE CREATE ON SCHEMA public FROM PUBLIC`) privilege provisioning is deliberately separated into DBA provisioning runbooks (`deployment/MIGRATION.md`, `deployment/PROVISIONING.md`) and verified by `python manage.py check_pg_runtime_security`, ensuring application migrations never fail silently under non-owner roles, never disrupt sibling maintenance roles, and never broaden pre-existing database privileges when reversed (`0008 → 0007` preserves pre-existing `TEMP` restrictions).
- **Deterministic function/table resolution:** Every guard and helper function is declared `SECURITY DEFINER SET search_path = pg_catalog, pg_temp` with explicit schema qualification (`"<data_schema>"."<table>"`, `"quran_core_guard"."<helper>"(...)`) on every table and function reference. Even if an operator later grants `TEMP` on the database or `CREATE` on a custom schema to an ordinary role, `pg_temp` table/function shadowing and `SET search_path = pg_temp, <rogue_schema>, public` hijacking cannot bypass immutability triggers.
- **Deadlock-free total lock hierarchy:** `backend/quran_core/services/releases.py::publish_release()` (and `rollback_channel()`) and all triggers follow the canonical lock order:
  1. `QuranCorpus` (`FOR NO KEY UPDATE` in `publish_release()`, `FOR SHARE` in triggers)
  2. `SourceVersion` / `EditorialCorrection` / `AssetPack` (ordered by `id`)
  3. `ContentRelease` (ordered by `id`, `FOR UPDATE` in `publish_release()`, `FOR SHARE` in triggers)
  4. `ReleaseChannel` (`FOR UPDATE`)
  Verified with two real 2-thread PostgreSQL 17 concurrency race tests (`test_concurrent_publication_blocks_racing_pin_mutation_on_postgresql` and `test_single_transaction_create_and_publish_serializes_concurrent_token_mutation`): concurrent pin insertion and concurrent `QuranToken` mutation (even against a brand-new single-transaction create+pin+publish) are deterministically serialized and blocked with `DB_IMMUTABLE`.

### 5.3 PostgreSQL Role & Superuser Trust Boundary

- Verified with a real ordinary least-privilege PostgreSQL role (`fathaker_app_roletest` granted `CONNECT`, `USAGE ON SCHEMA public`, `SELECT, INSERT, UPDATE, DELETE` on tables, and `USAGE, SELECT` on sequences only — no `SUPERUSER`, no table ownership, no `TRUNCATE`/`TRIGGER`/`REFERENCES`, no `TEMP`, no `CREATE` on `public`, zero access to `quran_core_guard`):
  - Legitimate draft `ContentRelease` creation/pinning/deletion and live `MutashabihatPhrase.review_status` updates succeed cleanly.
  - Raw SQL mutations on frozen Quran tokens (`TokenScriptText`, `QuranToken`), published release pins, and locked `ContentRelease` rows are rejected with `CheckViolation` (`DB_IMMUTABLE`), BOTH normally AND after explicitly granting `TEMP` + a custom rogue schema to attempt `pg_temp`/custom-schema shadowing and `search_path` hijacking.
  - `CREATE TEMP TABLE` (by default), `SELECT/REPLACE` on `quran_core_guard.*`, `SET session_replication_role = 'replica'`, `ALTER TABLE ... DISABLE TRIGGER`, and `TRUNCATE TABLE` are rejected with `InsufficientPrivilege`.
- **Documented boundary & fail-closed preflight (`check_pg_runtime_security`):** A PostgreSQL `SUPERUSER` or the table/schema/database owner can disable triggers (`ALTER TABLE ... DISABLE TRIGGER`), drop triggers, or modify `quran_core_guard` directly. Production deployments MUST run Django under a non-owner, non-superuser application role without `TRUNCATE`, `TRIGGER`, `CREATE`, or `TEMP` privileges, reserving the owner/migration role strictly for reviewed migration deployments (documented end-to-end for Neon in `deployment/MIGRATION.md` and `deployment/PROVISIONING.md`). `backend/quran_core/management/commands/check_pg_runtime_security.py` (`backend/quran_core/services/pg_preflight.py`) fails closed before cutover if the runtime role holds owner/superuser attributes, inherited elevated role membership (`pg_database_owner` / `neon_superuser`), `TEMP`/`CREATE`/`TRUNCATE`/`TRIGGER`/`REFERENCES`, `quran_core_guard` access, missing DML/sequence grants, or any deviation from the exact `32` triggers / `21` trigger functions / `9` helper functions catalog.

---

## 6. Offline Integrity & Security Integration

Phase 6C integrates cleanly into the Phase 6B installer (`frontend/src/lib/v2/{db,integrity,installer,mushafProvider,search.worker,runtime}.ts`) while preserving all 14 Phase 6B reliability gates:
- **Atomic `StoredReleaseRecord` + `ChannelTrustState`:** `StoredReleaseRecord` persists `manifestSignature` (the detached Ed25519 envelope) alongside `manifest` and `manifestSha256`. Activation updates `activeReleaseId` and `ChannelTrustState` in the same strict-durability IndexedDB transaction.
- **Single-read verification-to-use integrity (`readAndVerifyStoredPack` & `loadVerifiedReleasePack` in `db.ts`):** Both `mushafProvider.ts` (`loadPinnedReleaseFromIndexedDB`) and `search.worker.ts` (`loadVerifiedSearchDataset`), as well as `installer.ts` index builders, read each required JSON pack **ONCE** from IndexedDB, validate metadata, AJV schema, canonical UTF-8 byte length, and canonical SHA-256 against the Ed25519-authenticated manifest, and consume **that exact verified in-memory object** with **zero unverified secondary `getPack()` reads**. Both consumers also default `clientMode` from compile-time `__FATHAKER_CLIENT_MODE__` (never from untrusted stored manifest fields) and derive `PreparedReleaseIndexes` deterministically in memory from the verified `(core, layout, mutashabihat)` packs rather than trusting unauthenticated `indexes` records in IndexedDB (verified in Gate `S13` and `v2-offline.mjs` active TOCTOU unit tests).
- **Defeating local IndexedDB hash forgery (Gate S9):** Modifying a Quran token (`بِسۡمِ → بَسۡمِ`) AND recomputing/forging `packSha256`, `decodedSha256`, and `releases.manifestSha256` inside IndexedDB fails pinned Ed25519 signature verification: `reconcile()` reports `readyOffline: false` (`verification_failed`), `MushafProvider` refuses to hydrate (`null`), and online `verifyAndRepair()` overwrites the tampered IndexedDB record with the server's validly signed manifest and restores canonical `بِسۡمِ`.
- **Cross-API lock & Cache Storage race boundary (preserved from Phase 6B):** IndexedDB transactions cannot span asynchronous Cache Storage API operations. Phase 6B's fenced fallback IDB lock (`expectedLockOwnerId` re-checked before async Cache Storage delete, verified in Gate 14) plus Web Locks API (`navigator.locks`) mitigate races; an abrupt browser kill between IDB commit and Cache Storage delete can leave at most an unreferenced cache entry reclaimed by the next GC pass.

---

## 7. Application Security & Dependency Remediation Report

### 7.1 Capacitor CLI Transitive `tar` Advisory Investigation & Remediation

| Item | Finding / Action |
|---|---|
| **Affected lockfile** | `frontend/android-toolchain/package-lock.json` (`frontend/package-lock.json` already had `0` vulnerabilities) |
| **Root cause** | Dev-only CLI dependency `@capacitor/cli@7.6.11` pulled in transitive `tar@7.5.24` (`"tar": "^7.5.3"`), triggering 1 high-severity audit entry covering 22 `node-tar` advisories fixed in `tar >= 8.0.2`. |
| **Runtime exposure** | **Build-time CLI only (not shipped in web bundles or Android APKs).** Verified `@capacitor/cli` only calls `tar.extract({ file, cwd })` in `dist/util/template.js` and `dist/util/spm.js`. Still remediated to keep the build toolchain clean and eliminate archive-extraction risk during builds. |
| **Why Capacitor 8.7.1 was NOT forced** | Upstream `@capacitor/cli@8.3.10` / `8.7.1` bumped `"tar": "^8.0.2"`, and `diff -ru` between `@capacitor/cli@8.3.9` and `8.3.10` confirmed **zero JavaScript code changes** around `tar` usage. However, Capacitor 8 also bumps `com.android.tools.build:gradle` from `8.7.2` to `8.13.0`, which breaks the frozen offline Gradle 8.11.1 / AGP 8.7.2 Android builder cache (separate Phase 6D milestone). |
| **Selected remediation** | Added scoped `"overrides": { "@capacitor/cli": { "tar": "8.1.8" } }` in `frontend/android-toolchain/package.json` on `@capacitor/{core,android,cli}@7.6.11` (satisfies `tar@8.1.8`'s `node >= 22` engine on builder Node `24.13.0`). Phase 6D can remove this override when upgrading Gradle/AGP/SDK 36 to Capacitor 8+. |
| **Verification** | `npm --prefix frontend/android-toolchain audit` → **`0 vulnerabilities`**; full isolated offline Docker `frontend/android-toolchain/build-debug.sh` → **`BUILD SUCCESSFUL in 14s` (`65 actionable tasks`)**! |
| **New frontend crypto dep** | Added `@noble/ed25519@3.3.0` (MIT, zero transitive dependencies, Cure53 audited) to `frontend/package.json`. `npm --prefix frontend audit` → **`0 vulnerabilities`**. |

### 7.2 Application Security Hardening Audit

- **Content Security Policy (CSP):**
  - Build-time hash-based CSP via SvelteKit (`frontend/vite.config.js`): `script-src 'self' 'sha256-...'` (zero `'unsafe-inline'` scripts, zero `'unsafe-eval'`), `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `worker-src 'self' blob:`, `connect-src 'self'`.
  - HTTP response security headers (`frontend/scripts/serve-v2-product.mjs`): `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()`, `Content-Security-Policy: frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'`.
  - Verified **0 CSP violations** across all Phase 6A, 6B, 6C, and v1 PWA browser tests.
- **XSS & Unsafe DOM Sinks:** Audited `frontend/src/` — **`0` `{@html}`**, **`0` `innerHTML`**, **`0` `eval`**, **`0` `new Function`**, **`0` `javascript:`** links. Added explicit `safeHref()` allowlist (`https://`, `http://`, `/`) in `frontend/src/lib/ui/BrandInfo.svelte`.
- **Service Worker Cache Poisoning & Path Traversal:**
  - `frontend/scripts/build-v2-product.mjs` restricts `sw.js` caching strictly to same-origin `GET`, non-opaque `status === 200` responses matching the explicit shell precache list or `/content-v2/` allowlist (rejecting `..`, `%2e`, `\\`, query-smuggled paths, and cross-origin responses).
  - `runtime.ts` enforces `redirect: "error"` on content fetches.
  - `serve-v2-product.mjs` rejects path traversal (`403`) and excluded/unlisted assets such as `QCF_SurahHeader_COLOR-Regular.otf` (`403`).
- **Production Bundle Hygiene (`public_failclosed_site` — 33 JS bundles audited):**
  - `__FATHAKER_V2_PRODUCT__`: **0 hits**
  - `fathaker-dev-2026-k1` / `fathaker-dev-2026-k2` / dev public key Base64: **0 hits**
  - Private PEM key headers: **0 hits**
- **Genuine findings vs non-applicable items:**
  - *Genuine items remediated:* Missing detached release/channel signatures, missing anti-replay sequencing, DB-level raw SQL immutability gap (Phase 2–5 ORM-only), Capacitor CLI transitive `tar` advisory, missing hash-based CSP / HTTP frame-ancestors headers, dev trust root inclusion in production bundle.
  - *Non-applicable / out-of-scope items:* External Quran audio URLs (explicitly DEFERRED BY OWNER until Dedicated Fathaker Recitation System); `style-src 'unsafe-inline'` retained only for dynamic Mushaf font-size CSS custom properties (does not allow script execution).
- **Important disclaimer:** This security audit and adversarial test suite materially raises Fathaker V2's assurance bar, but **no audit or test suite guarantees the complete absence of vulnerabilities**.

---

## 8. Publication Eligibility & Rights Matrix

Fail-closed publication enforcement (`visibility="public_eligible"` in `backend/quran_core/services/releases.py` & `publisher.py`) is **strictly preserved**:
- Verified against the disposable real QUL SQLite copy (`phase6c_dev.sqlite3`): attempting `publish_quran_content_release --visibility public_eligible` **FAILS CLOSED** with 16 rights-clearance violations.
- Verified with synthetic rights-cleared fixtures (`test_phase6c_security.py`): the full production signed publishing + channel update + authorized emergency rollback pipeline succeeds end-to-end when eligibility gates are genuinely satisfied.

| Asset / Dataset | Current Status | Blocking Gate Before Public Release |
|---|---|---|
| **QUL Core Datasets (11 of 12 have `licence: null`)** | **BLOCKED** | Written redistribution/licensing clearance from QUL / source copyright holders (never manufactured) |
| **Digital Khatt V2 Font (`DigitalKhattV2.woff2`)** | **NEEDS CONFIRMATION** | Bundled as SIL OFL 1.1 in QUL metadata; requires independent verification of upstream `OFL.txt` and reserved font name terms before public redistribution |
| **Uthmanic Hafs Font (`UthmanicHafs1Ver18.woff2`)** | **CONDITIONAL** | KFGQPC font conditions / non-alteration & attribution compliance confirmation by owner |
| **Surah & Juz Header Fonts (`SurahNames`, `JuzNames`)** | **ATTRIBUTION REQUIRED** | CC BY 4.0 attribution verified in Sources page; color `QCF_SurahHeader_COLOR-Regular.otf` remains explicitly excluded (`403`) |
| **Mutashabihat Dataset (`0 / 814` approved)** | **BLOCKED (0 approved)** | Independent qualified Islamic scholarly review & approval per phrase before public exposure (`public_eligible` exports approved phrases only) |
| **Real External Quran Audio URLs** | **DEFERRED BY OWNER** | Explicitly deferred until the future Dedicated Fathaker Recitation System — untouched in Phase 6C |
| **Production Ed25519 Trust Roots** | **PENDING OWNER AUTH** | `PRODUCTION_TRUST_ROOTS = []` until owner authorizes production key ceremony |

---

## 9. Security Qualification & Regression Evidence

### 9.1 Environment Distinction Matrix

| Environment | Real / Simulated | What Was Executed & Verified |
|---|---|---|
| **Real Chromium (Playwright)** | Real browser engine | All 13/13 Phase 6C adversarial security gates (`S1..S13`, including `S13` verification-to-use single-read integrity across Mushaf reader & offline search worker), all 7/7 Phase 6A product gates, all 14/14 Phase 6B reliability gates (including real POSIX `SIGKILL`), production fail-closed test, v1 PWA (`WEB_LOCKS=0` & `WEB_LOCKS=1`) |
| **Real PostgreSQL 17 (Docker)** | Real PG17 engine (disposable local container) | Full 145/145 Django suite (0 skipped; 26/26 in `test_phase6c_security.py`), fresh migration under Neon-like non-superuser DB owner (`fathaker_migrator`), `0008 → 0007 → 0006 → 0007 → 0008` reversibility proving pre-existing `TEMP` restriction preservation, exact catalog verification (`32` triggers, `21` trigger functions, `9` helper functions, `0` legacy functions), `check_pg_runtime_security` fail-closed owner rejection & runtime PASS from both migration and runtime URLs, separate maintenance role explicit `TEMP` compatibility, full Django ORM editorial workflow & publication under least-privilege runtime role, 2 real 2-thread concurrency race tests, and `pg_temp` & custom-schema `search_path` hijacking regressions |
| **Real Android API 31 Emulator (`Fathaker` AVD)** | Real emulator (NOT physical device; verified at `0e70585`, not re-run in remediation/ops passes) | Confirmed `com.google.android.webview` `91.0.4472.114` & `com.android.chrome` `91.0.4472.114` lack native Web Crypto Ed25519 (`NotSupportedError`); confirmed live Phase 6C signed product transparently falls back to strict RFC 8032 `@noble/ed25519@3.3.0`, verifies Python-signed `2026-12-10-p5-r1` (`reconcile=406.3 ms`, `highWaterChannelSequence=1`, canonical `بِسۡمِ`), and rejects adversarial unsigned channel |
| **Isolated Offline Docker Android Builder** | Real Gradle/JDK/Android SDK container (verified at `0e70585`; zero Android files modified) | Verified Capacitor CLI `tar@8.1.8` override builds debug APK cleanly (`BUILD SUCCESSFUL in 14s`, `65 actionable tasks`, `npm audit: 0 vulnerabilities`) |
| **Simulated Faults (inside real Chromium & Node)** | Fault-injected browser & unit tests (verified at `89f628e`; zero frontend files modified in final ops pass) | Forged manifests, recomputed unsigned Quran hashes, rogue keys, unsupported algs, malformed Base64, artifact-type swaps, channel replays, unauthorized downgrades, corrupted/unauthenticated existing channel pointers before rollback, local IDB Quran+manifest tampering, active TOCTOU 2nd-read poisoning, poisoned IDB `indexes` store, tampered `quran-search` pack, Cache Storage font poisoning, WebView 91 `NotSupportedError` simulation |
| **Unrun Scenarios (Explicitly Separate / Pending Owner Auth)** | NOT RUN in Phase 6C | Live Neon PostgreSQL 18.7 (`fathaker_db`) role provisioning / migration / preflight, physical Android device acceptance, physical iOS / Safari WKWebView acceptance, production CDN/HTTPS deployment, production key ceremony |

### 9.2 Qualification Summary

- **Backend Django (`test_phase6c_security.py` + full suite):** `145 / 145` PASS on disposable PostgreSQL 17 (0 skipped; `26/26` in `test_phase6c_security.py`, `0008 → 0007 → 0006 → 0007 → 0008` reversibility with pre-existing `TEMP` restriction preservation, migration-vs.-runtime role separation, `check_pg_runtime_security` preflight, and existing signed channel + rollback target authentication PASS); `145` ran PASS on SQLite `:memory:` (4 PG-only skipped); `manage.py check`, `makemigrations --check --dry-run`, `collectstatic --noinput`, `tools/test_export.py` all PASS.
- **Cross-language Cryptography & Frontend Unit Suite (`npm test`, verified at `89f628e`; zero frontend files changed since):** `24 / 24` PASS (with `P5_PUBLISHED_REPO`; `23 / 23` without optional corpus env) — RFC 8032 vectors verified on BOTH native Web Crypto and `@noble/ed25519` (`zip215: false`), live Python↔TypeScript canonical JSON (including astral Unicode `U+1F4D6` vs `U+FF01`) & Ed25519 signature parity PASS, full-corpus oracles PASS, and active TOCTOU single-read unit test on both `loadPinnedReleaseFromIndexedDB` and `loadVerifiedSearchDataset` PASS.
- **Phase 6C Real-Browser Adversarial Suite (`frontend/tests/v2-phase6c-security.mjs`, verified at `89f628e`; zero frontend files changed since):** **13 / 13 gates (`S1..S13`) PASS**, 0 unexpected console errors, 0 CSP violations (`S13` proves `maxPackReadCount: 1` across 8 packs, `indexReadCount: 0`, offline search immunity to poisoned IDB `indexes`, and fail-closed rejection of tampered `quran-search`).
- **Phase 6A Regression (`v2-product-integration.mjs`, verified at `89f628e`):** **7 / 7 gates PASS** (Mushaf P50 `22.97 ms`, 0 overflows, offline reload `81.5 ms`).
- **Phase 6B Regression (`v2-phase6b-reliability.mjs`, verified at `89f628e`):** **14 / 14 gates PASS** (with signed releases, anti-replay, POSIX `SIGKILL`, and rollback preserved).
- **Production Fail-Closed Browser Test (`v2-public-failclosed.mjs`, verified at `89f628e`):** **PASS** (`phase: "recovery"`, `ready: "false"`, `hasDevHook: false`, 33 audited JS bundles with 0 dev hooks/keys).
- **Android API 31 Emulator (WebView 91 / Chrome 91):** **PASS** at `0e70585` (`@noble/ed25519` fallback verified live against Python-signed release; not re-run in subsequent backend/remediation passes as zero Android/signing-engine code changed).

---

## 10. Closure Disposition — Verified Implementation vs. Remaining Open Gates

Phase 6C implementation and defensive/operational verification are **OWNER ACCEPTED — CLOSED** on `origin/v2`. Closure of Phase 6C **does not** waive or claim completion of the following independent production, scholarly, legal, or platform gates:

| Gate / Scope Item | Disposition | Details |
|---|---|---|
| **Phase 6C Implementation & Defensive Controls** | **OWNER ACCEPTED — CLOSED** | Detached Ed25519 signing (`fathaker-sig-v1`), anti-replay & authenticated rollback (existing channel + target manifest), single-read verified content consumption + compile-time trust-domain isolation, PG `0007`/`0008` (`32` triggers, `21` trigger + `9` helper functions in `quran_core_guard`), `check_pg_runtime_security` preflight, Neon role-separation runbooks, Capacitor CLI `tar@8.1.8` override, CSP/SW hardening, and fail-closed rights gates verified on disposable PG17, SQLite, Chromium (`S1..S13`), and Android API 31 emulator. |
| **Live Neon Role Provisioning & Security Preflight** | **PENDING** | Verified locally on disposable PostgreSQL 17 only. Provisioning the non-owner runtime role on live Neon PostgreSQL 18.7 (`fathaker_db`), rotating `fathaker-database-url`, applying `0007`/`0008`, and passing live `check_pg_runtime_security` remain unverified pending owner authorization. |
| **Production Signing Key Ceremony** | **PENDING** | `PRODUCTION_TRUST_ROOTS = []` (fail-closed). Zero real production Ed25519 keys generated; requires separate owner-authorized offline key ceremony. |
| **Content Rights & Licensing Clearance** | **PENDING** | 11 QUL datasets with `licence: null`, Digital Khatt `OFL.txt` verification, and Uthmanic Hafs KFGQPC conditions require owner/legal clearance (`public_eligible` remains fail-closed). |
| **Mutashabihat Scholarly Approval** | **PENDING** | Currently `0 / 814` phrases are scholarly-approved (`public_eligible` exports approved phrases only). |
| **Physical Android / iOS Qualification** | **Phase 6D (READY — NOT STARTED)** | Physical Android device, physical iOS / WKWebView, Capacitor 8 / Gradle / AGP / SDK 36 upgrade (dropping the temporary `tar@8.1.8` override), live screen-reader audit, and store signing belong to Phase 6D. |
| **Real External Quran Audio Verification** | **DEFERRED BY OWNER** | Explicitly deferred until the dedicated Fathaker Recitation System; untouched in Phase 6C. |

---

## 11. Phase 6E.0B — Focused Release Integrity Hardening (`H6`, `M6`, `L2`)

Status: **IMPLEMENTED — PENDING OWNER REVIEW** *(local-only on `v2` above `origin/v2@3dec490c394d42c0783bf2462061057c86fc1c92`; zero morphology dependencies, zero new packages, zero new migrations; `PRODUCTION_TRUST_ROOTS = []` unchanged)*.

| ID | Hardening Area | Key Invariants Implemented & Verified |
|---|---|---|
| **`H6`** | **Authenticated Production Content Packaging (`verify-v2-bundle.mjs`, `build-v2-product.mjs`, `build-debug.sh`, `integrity.ts`)** | Reuses `frontend/src/lib/v2/{integrity,signing,trustRoots}.ts` directly in Node 24 with zero duplicate crypto. Authenticates detached Ed25519 signatures for both channel pointers (`channels/*.json`) and direct manifests (`releases/<id>/manifest.json`); enforces trust domain, `publicationMode`, `signingKeyIds`, revocation/sequence policy, schema/reader contracts, required **and** optional pack/artifact `distributionEligible === true`, `.gz`/`.br` sidecar length/SHA-256 checks, `mutashabihat` public invariants, complete `source-attribution` rights closure, recursive unlisted-file directory checks (`--staged-dir`), compiled production `_app` leak scanning, and atomic `stageDir` swap with prior-output rollback preservation. Synthetic packaging test overrides are blocked unless explicitly enabled and restricted to non-QUL/KFGQPC synthetic providers. |
| **`M6`** | **Exact PostgreSQL Security Preflight Inventory (`backend/quran_core/services/pg_preflight.py`)** | Upgrades `check_pg_runtime_security` from aggregate counts to exact catalog equality against migration `0008_phase6c_pg_immutability_hardening`: **32 triggers** (table, trigger name, `quran_core_guard` function name/signature, timing, sorted event set, `FOR EACH ROW`, enabled `O`/`A`, `tgqual IS NULL`, `cardinality(tgattr) = 0`, zero unexpected `trg_qc_guard_*`) and **30 `SECURITY DEFINER` functions** (**21 trigger** + **9 helper** — exact identity args, return type, `search_path=pg_catalog, pg_temp`, non-runtime owner, zero `PUBLIC`/runtime `EXECUTE`, zero unexpected functions in `quran_core_guard`, zero legacy `public.quran_core_*` functions). |
| **`L2`** | **Safe PostgreSQL Test Connection Resolution (`backend/quran_core/safety.py`, `test_phase6c_security.py`)** | Adds `resolve_effective_pg_connection_params()`, `_is_local_pg_socket_dir()`, `build_disposable_psycopg_connect_kwargs()`, and `open_verified_secondary_pg_connection()`. Detects hidden remote `OPTIONS['host']`/`OPTIONS['hostaddr']`, conflicting `HOST`/`PORT` vs `OPTIONS`, Unix socket + TCP `hostaddr` combinations, redirect options (`service`, etc.), and implicit `:5432` / default socket fallbacks. Secondary runtime-role test connections prove live cluster & DB identity using `(current_database(), pg_postmaster_start_time())` plus shared-memory `pg_try_advisory_lock` contention (works identically inside transactions and autocommit without writes or elevated privileges). |
