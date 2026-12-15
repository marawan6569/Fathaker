# Fathaker hosting migration

Run Django commands, backend Docker builds and Python media or rehearsal tools from the `backend/` directory. Paths to repository-level operations are relative to the repository root. Historical commands below refer to their recorded checkout.

This is the migration procedure; completed provisioning and database-import results
are recorded in PROVISIONING.md. DNS changes and deployment remain separate steps.
Never run the old `backup.py` or `import_mutashabihat` as a restore.

For the provisioned project, resource names, media verification, and exact remaining
commands, see [PROVISIONING.md](PROVISIONING.md).

## Runtime

Python 3.12; Django 5.2.19 LTS; Cloud Run in `us-east1`; Neon in AWS
`us-east-1` if available. The Docker image serves static assets with WhiteNoise;
media goes to GCS using the attached Cloud Run service account. No Nginx, mounted
media filesystem, VPC connector, or database migration on container startup.

Set these on Cloud Run (values below are placeholders, not credentials):

| Variable | Value |
| --- | --- |
| `DEBLOYED` | `1` (legacy spelling retained) |
| `DEBUG` | `0` |
| `SECRETKEY` | Secret Manager reference to a strong Django secret |
| `DATABASE_URL` | Secret Manager reference to the Neon **pooled** PostgreSQL connection URL for the **least-privilege, non-owner runtime role**, including `sslmode=require` and Neon-provided TLS options (never use the Neon DB/table owner or `neon_superuser` role for runtime) |
| `GS_BUCKET_NAME` | The public media bucket name, without `gs://` |
| `ALLOWEDHOSTS` | `fathaker.com;www.fathaker.com;ACTUAL_SERVICE_HOST.run.app;PROJECT.web.app;PROJECT.firebaseapp.com` |
| `TRUSTEDORIGINS` | The same selected hosts as full `https://` origins, separated by `;` |

Use exact hosts from the provisioned services, not the illustrative hostnames.
`PORT` comes from Cloud Run; do not set `GOOGLE_APPLICATION_CREDENTIALS`. The runtime
service account needs bucket-level `roles/storage.objectUser` and
`roles/secretmanager.secretAccessor` on the two referenced secrets. No project-wide
storage role or service-account key file is needed.

Start with request-based billing, minimum instances 0, maximum instances 2,
1 vCPU, 512 MiB, concurrency 4. Gunicorn runs one worker/four threads. Verify
cold-start latency and memory before increasing capacity. Use an Artifact Registry
repository for the image; a local Docker build/push avoids adding a build service.
Set budget alerts; they are not spending caps.

Production fails without its required database, bucket, hosts, origins, or secret;
`K_SERVICE` also forces production mode. PostgreSQL connections close after each
request and server-side cursors are disabled for Neon's transaction pooler.

## Local development and image checks

From the repository root, copy `deployment/.env.example` to `backend/.env` for optional local settings. Without
`DATABASE_URL`, local mode uses SQLite; `SQLITE_PATH` selects a disposable database
or snapshot. Production never falls back to SQLite. `DATABASE_URL` only accepts
PostgreSQL URLs. `load_dotenv` never overrides supplied environment variables.

```sh
python -m pip install -r requirements.txt
DEBLOYED=0 DATABASE_URL='' SQLITE_PATH=:memory: python manage.py test --noinput
DEBLOYED=0 DATABASE_URL='' SQLITE_PATH=:memory: python manage.py check
DEBLOYED=0 DATABASE_URL='' SQLITE_PATH=:memory: python manage.py makemigrations --check --dry-run
DEBLOYED=0 DEBUG=0 DATABASE_URL='' SQLITE_PATH=:memory: python manage.py collectstatic --noinput
docker build -t fathaker:local .
```

The image collects static files without credentials or a database connection.
`static/` is the source and `staticfiles/` the build output. Non-manifest compressed
storage deliberately tolerates the existing absent Bootstrap source map.

Run Compose at the repository root. Set `FATHAKER_SQLITE_FILE` to an existing disposable SQLite copy when working with snapshot data. The default preserves the historical SQLite and media mounts.
It serves port 8000 on the host, 8080 in the container. It does not run migrations
implicitly. For an explicit management command, the entrypoint forwards arguments:
`docker run --rm ... fathaker:local python manage.py check`.
Do not use the production database for local checks/tests.

## GCS: first provisioning and media copy

1. Confirm all files intended for this bucket are public website media. Keep database
   snapshots and exports in private backup storage, never in this public bucket.
2. Create one **Standard**, regional `us-east1` bucket with uniform bucket-level
   access. Public access prevention must not be enforced on this public-media bucket
   or by an ancestor policy. Grant `allUsers` `roles/storage.objectViewer` on it and
   grant the runtime identity `roles/storage.objectUser` on this bucket only.
3. Make a verified off-server media backup. Copy the **contents** of the source
   media directory, retaining all keys, including unreferenced files:

   ```sh
   gcloud storage rsync --recursive /verified-snapshot/media/ gs://YOUR_BUCKET/
   gcloud storage rsync --recursive --checksums-only --dry-run /verified-snapshot/media/ gs://YOUR_BUCKET/
   ```

   Do not use a destination `media/` prefix or deletion flags. Compare the complete
   inventory, byte sizes, and checksums. Test unauthenticated reads of representative
   image URLs, including Unicode names, before switching storage.
4. Configure `GS_BUCKET_NAME` on the new service. Existing `Radio.image` names such
   as `radio/example.jpg` remain unchanged. `file_overwrite=False` preserves local
   collision behavior for future uploads; a reused filename gets a new key.
5. For cutover, freeze content edits/uploads on the old service and repeat the sync.
   Verify every nonempty image field maps to an object. Test one new admin upload
   after the new service is approved; restarting it must not lose that upload.

No CORS configuration is needed for ordinary image display. `Audio.url` and
`Radio.stream_url` are URLFields, not stored files: inspect snapshot values for
old-host URLs, local media URLs, and HTTP-only sources separately. The storage
backend cannot rewrite these. If old `/media/...` URLs have external consumers,
add a targeted redirect to the corresponding GCS object before retiring the old host.

## SQLite to PostgreSQL

### Prepare and rehearse

- Record the production code revision, dependency versions, and applied migration
  history. Confirm parity with the export code. Files under `radio/migrations/old/`
  are archived, not part of the active graph. Never fake migrations to hide a mismatch.
- Obtain a consistent SQLite backup using SQLite's online backup facility or a
  stopped writer. Copying only a live SQLite file can omit WAL data. Preserve an
  untouched original off-server; work on a separate copy.
- If the source schema is older, apply the necessary migrations to a disposable
  working copy first and compare content. The taggit upgrade has its own migrations;
  include those when bringing the working copy and empty target to matching state.
- Inspect string lengths/types, invalid null characters, uniqueness, foreign keys,
  image names, custom permissions, and any absolute media URLs. PostgreSQL enforces
  constraints more strictly than SQLite. Verify all radios have nonempty unique
  slugs and ranks; `loaddata` bypasses `Radio.save()`.

### Export the working snapshot

Run in a shell with **no** `K_SERVICE`, `DEBLOYED=0`, `DEBUG=0`,
`DATABASE_URL=''`, and `SQLITE_PATH` set to the absolute working snapshot path.
Use a private directory outside the repository/image context (`umask 077`).

```sh
python manage.py showmigrations
python manage.py dumpdata --all --natural-foreign \
  --exclude contenttypes --exclude auth.permission --exclude sessions.session \
  --output /private/export/migration.json
python manage.py dumpdata auth.permission --all --natural-foreign --natural-primary \
  --output /private/export/permissions.json
```

The main fixture retains numeric primary keys; **do not** add `--natural-primary`
to it. It includes users/password hashes, groups, admin logs, navigation, radios,
tags/tagged items, surahs, verses, audio M2M links, phrases, and phrase occurrences.
`verses.models` explicitly registers both mutashabihat models for management commands.
Check these model labels in the export: `verses.phrase`, `verses.phraseoccurrence`.
Zero rows are acceptable only if the verified source has zero rows.

Content types and default permissions are regenerated by migrations. The separate
permission fixture uses natural primary keys to merge default permissions and
preserve custom permissions before user/group assignments load. If custom permissions
or admin logs refer to obsolete content types, preserve those content types in a
separate natural-key fixture and load it first; do not silently discard records.
Sessions are intentionally omitted (users sign in again). Fixtures contain sensitive
account data and must not enter Git, images, logs, or the public media bucket.

### Import into the verified empty Neon database

Use the **direct** Neon URL, including TLS options, from the operator environment.
For this CLI operation `DEBLOYED=0 DEBUG=0` permits local storage without GCS
credentials; the explicitly supplied `DATABASE_URL` selects PostgreSQL. Loading
image fields imports names only and does not upload files. Inspect the target
hostname/database privately before running commands; never print credentials.

```sh
python manage.py migrate --noinput
python manage.py loaddata /private/export/permissions.json /private/export/migration.json
python manage.py check
python manage.py makemigrations --check --dry-run
```

Run all migrations before importing; do not create a replacement superuser or seed
content beforehand. Never use `--ignorenonexistent`. Failed rehearsals should be
retried in a fresh disposable database, not merged into an active database.
`loaddata` restores relationships and resets PostgreSQL sequences for loaded models.
Check sequences for automatic M2M tables as well as ordinary model tables before
acceptance; don't blindly run sequence-reset SQL on production.

### Actual-source rehearsal considerations

The November 2026 source contains three obsolete radio-category tables outside
Django's model registry. Native `dumpdata` cannot export these: preserve their
schema and rows separately and retain them in the same database's
`fathaker_legacy` archive schema. Do not silently omit unmodeled content.
Export the obsolete content types as well, using
`dumpdata contenttypes --all --natural-foreign --natural-primary`, and load that
fixture before permissions and application data.

For a high-latency direct connection, load fixtures into a disposable local
PostgreSQL instance first. Verify all modeled source columns and relationships,
then transfer those rows with COPY to the migrated, verified empty Neon schema in
one transaction. Replace only known migration-generated content types/permissions,
never unknown user records. Validate exact table hashes, deferred foreign keys,
generic tag references, and sequence state. Recheck the committed data read-only.

Django JSON fixtures truncate datetimes to milliseconds and regenerate implicit
join-row IDs. If exact preservation is required, restore those values in staging
from the untouched snapshot after verifying the logical relationships. Content-type
and permission IDs may change, so resolve those through natural keys. Compare the
actual source values, not just two serialized fixture files.

### Acceptance

Compare source/target per-model counts and PK-ordered content (canonical JSON or
hashes), excluding only sessions/regenerated identifiers and explicitly accepted
counter differences. Validate:

- Quran text, verse identifiers, surah relationships, audio links, phrases and
  occurrences; source completeness, not just a presumed verse count.
- Radio slugs/ranks/tags, taggit generic content-type/object-ID references, and images.
- Users/password hashes, group memberships, custom permissions, admin logs, NavLinks.
- Arabic searches with/without tashkeel, Unicode radio routes, mushaf and phrase APIs.
- New records receive IDs greater than existing maxima; disposable inserts exercise
  sequences. A synthetic SQLite-to-PostgreSQL rehearsal is available as
  `deployment/rehearse_migration.py` (see its usage).
- Every media key exists, checksums match, streams/audio play, and admin login works.

For final export, freeze content edits/uploads through verification and DNS cutover;
a few like/view writes may be lost. Keep the old service and untouched backups.
Once new content writes resume, rollback must also preserve those new records/files.

## Firebase Hosting and DNS (after Cloud Run verification)

`deployment/firebase/firebase.json` rewrites all paths to Cloud Run service
`fathaker` in `us-east1`; adjust the service ID if necessary. The empty Hosting public
directory deliberately leaves static serving to WhiteNoise. Select the GCP/Firebase
project explicitly with the Firebase CLI. This is Firebase Hosting, not App Hosting.
Enable the billing plan required for the Cloud Run integration.

Allow unauthenticated Cloud Run invocation for the public website. Add the Firebase
preview hosts to `ALLOWEDHOSTS` and `TRUSTEDORIGINS`. Test through Hosting before
attaching `fathaker.com` and `www.fathaker.com`. Follow Firebase's domain-verification
and DNS records in Cloudflare with **DNS-only** records initially; wait for its
certificate and verify HTTPS before cutover. Do not point a bare CNAME at `run.app`.

Firebase forwards only `__session`: production settings use that session cookie,
session-backed CSRF and messages. Templates already send CSRF tokens to AJAX likes.
Dynamic responses are `private, no-store`; WhiteNoise handles static cache headers.
Test admin login/logout, authenticated and anonymous likes, admin forms/uploads,
and messages with the proxy's cookie filtering. Hosting has a 60-second request
limit; browser radio streams go directly to their URL and are not proxied by Django.

Run production `check --deploy` with runtime variables. HSTS starts at one hour;
include-subdomains and preload are intentionally off pending domain-wide review.
No Cloudflare CDN tuning is required for this migration.

## Code-phase validation

Validated on Python 3.12 with disposable SQLite and PostgreSQL 17: all 30 tests
pass on each database. The synthetic cross-database rehearsal preserved all 14
records across 12 exported models exactly, including custom permission assignments,
taggit references, mutashabihat, audio M2M links, and Unicode media names. All
populated integer sequences (including automatic M2M tables) passed checks.

`pip check`, Django system checks, migration drift checks, static collection,
Compose validation, and Docker build passed. The image served static files with
`DEBUG=0` on a custom `PORT=9090`, honored forwarded HTTPS, redirected HTTP,
and returned dynamic `private, no-store` headers. Image inspection found no `.env`,
SQLite database, media directory, or Git history. GCS upload behavior was mocked;
no cloud or production data was used.

`check --deploy` has no errors but reports five warnings: three drf-spectacular
warnings for missing API response serializer annotations (MushafPageAPI,
MutashabihatByAyah, MutashabihatSearch), and the two intentionally disabled HSTS
include-subdomains/preload options. API annotation cleanup is outside this migration.
Live Neon TLS/pooling, GCS IAM/public access, Firebase certificates and proxy behavior,
production content completeness, and upload persistence still need provisioning-phase
verification. Local tests simulate Firebase cookie filtering; they do not replace
that live smoke test.

References: [Cloud Run contract](https://cloud.google.com/run/docs/container-contract),
[Firebase cookies](https://firebase.google.com/docs/hosting/manage-cache),
[GCS storage options](https://django-storages.readthedocs.io/en/latest/backends/gcloud.html),
[Neon Django](https://neon.com/docs/guides/django).

## Deployed Hosting/CDN update

Firebase Hosting is now active on the existing project's default domains, with
selective anonymous JSON caching and private HTML/session/auth behavior. See
[FIREBASE.md](FIREBASE.md) for the actual URLs, audited cache inventory, TTL/rollback,
CDN evidence and pending manual authenticated checks. Custom-domain attachment,
final content/media reconciliation and DNS cutover remain separately approved tasks.

## PostgreSQL Role Separation & Phase 6C Immutability Runbook

Starting with Fathaker V2 Phase 6C (`quran_core` migrations `0007` and `0008`),
published Quran content and release pin tables are protected at the PostgreSQL layer by
**32 immutability triggers** invoking **21 trigger functions** and **9 helper functions**
(**30 functions** total) isolated in schema `quran_core_guard` (`SECURITY DEFINER SET
search_path = pg_catalog, pg_temp`, explicit schema-qualified table/function references).

Because PostgreSQL superusers and table/database owners can execute
`ALTER TABLE ... DISABLE TRIGGER` or modify `quran_core_guard`, database-level
immutability is **only enforceable when the runtime Django connection uses a separate
non-owner, non-superuser role**.

### 1. Role Separation & Credential / Secret-Management Model

| Role | Intended Use | Required Privileges | Connection Endpoint & Secret Storage |
| --- | --- | --- | --- |
| **Migration / Owner Role** (e.g., Neon DB owner `fathaker_owner` / `neondb_owner`) | Operator-run Django migrations (`manage.py migrate`), schema DDL, and initial privilege provisioning only | Owns `fathaker_db`, schema `public`, schema `quran_core_guard`, all application tables/sequences, and guard functions | **Direct** Neon TLS URL held strictly in operator-controlled offline/CLI secret storage (or a dedicated operator-only secret with **no** `roles/secretmanager.secretAccessor` binding for the Cloud Run runtime service account). Never mounted on Cloud Run web containers. |
| **Runtime Application Role** (e.g., `fathaker_app_runtime`) | Cloud Run Django / Gunicorn web service and routine editorial/admin requests | `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT`; `CONNECT` on DB; `USAGE` on `public`; `SELECT, INSERT, UPDATE, DELETE` on application tables; `USAGE, SELECT` on sequences. **No** ownership, **no** `CREATE`/`TEMP` on DB, **no** `CREATE` on `public`, **no** `TRUNCATE`/`TRIGGER`/`REFERENCES`, **no** access to `quran_core_guard`. | **Pooled** Neon TLS URL stored as a dedicated Secret Manager version of `fathaker-database-url` (read by `fathaker-runtime@fathaker-quran.iam.gserviceaccount.com` only). Rotate/revoke the previous owner-credential secret version after verified cutover. |
| **Maintenance / Reporting Roles** *(if any)* | Out-of-band backups, `pg_dump`, analytics, or DBA jobs sharing `fathaker_db` | Explicit least-privilege grants per workload; if a maintenance/reporting role legitimately needs temporary tables, grant `TEMP` to that specific role only | Operator-managed; never shared with the Cloud Run runtime service account. |

### 2. Provisioning Database & Schema Privileges (Separate from Application Migrations)

Application migration `0008_phase6c_pg_immutability_hardening` intentionally limits itself
to `quran_core_guard` and `quran_core_*` triggers; it does **not** mutate database-wide
`TEMP` or shared `public` schema `CREATE` ACLs so that application migrations never fail
silently under non-owner roles, never disrupt sibling workloads, and never broaden
pre-existing privileges on reversal.

Before cutover to Phase 6C in PostgreSQL, run the following DBA provisioning SQL once as
the **database/schema owner** over the **direct** connection (substituting real role and
database names and a strong generated password outside Git/shell history):

```sql
-- 1. Create the dedicated non-owner runtime role (if not yet provisioned)
CREATE ROLE fathaker_app_runtime
    LOGIN
    PASSWORD '<strong-generated-password>'
    NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT;

-- 2. Enforce database & shared-schema least privilege
REVOKE CREATE ON DATABASE fathaker_db FROM PUBLIC, fathaker_app_runtime;
REVOKE TEMP ON DATABASE fathaker_db FROM PUBLIC, fathaker_app_runtime;
REVOKE CREATE ON SCHEMA public FROM PUBLIC, fathaker_app_runtime;

-- If any separate maintenance/reporting role legitimately requires temp tables,
-- grant TEMP explicitly to that role only (never to PUBLIC or fathaker_app_runtime):
-- GRANT TEMP ON DATABASE fathaker_db TO <maintenance_role>;

-- 3. Grant minimal runtime DML privileges on the application schema
GRANT CONNECT ON DATABASE fathaker_db TO fathaker_app_runtime;
GRANT USAGE ON SCHEMA public TO fathaker_app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO fathaker_app_runtime;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO fathaker_app_runtime;
REVOKE TRUNCATE, TRIGGER, REFERENCES ON ALL TABLES IN SCHEMA public FROM PUBLIC, fathaker_app_runtime;

-- 4. Ensure future tables/sequences created by the migration owner inherit the same DML grants
ALTER DEFAULT PRIVILEGES FOR ROLE <migration_owner_role> IN SCHEMA public
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO fathaker_app_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE <migration_owner_role> IN SCHEMA public
    GRANT USAGE, SELECT ON SEQUENCES TO fathaker_app_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE <migration_owner_role> IN SCHEMA public
    REVOKE TRUNCATE, TRIGGER, REFERENCES ON TABLES FROM PUBLIC, fathaker_app_runtime;

-- 5. Keep the isolated immutability guard schema completely inaccessible to runtime & PUBLIC
REVOKE ALL ON SCHEMA quran_core_guard FROM PUBLIC, fathaker_app_runtime;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA quran_core_guard FROM PUBLIC, fathaker_app_runtime;
```

### 3. Neon Deployment & Existing Workload Considerations

- **Neon default roles:** Neon provisions a database owner role (typically a member of
  `neon_superuser` with `CREATEDB`, `CREATEROLE`, `BYPASSRLS`, and DB/table ownership).
  Use that role **only** via the direct endpoint for migrations and privilege provisioning.
  Create `fathaker_app_runtime` as a standard non-owner SQL role (not a member of
  `neon_superuser` or `pg_database_owner`), and point the Cloud Run pooled secret at
  `fathaker_app_runtime`.
- **Connection pooling (`PgBouncer`):** Keep `CONN_MAX_AGE=0` and
  `DISABLE_SERVER_SIDE_CURSORS=True` on the pooled runtime URL. Run migrations and DBA
  `REVOKE`/`GRANT` statements over the **direct** (non-pooled) endpoint.
- **Existing database workloads & `fathaker_legacy`:** Standard Django ORM queries,
  Django Admin, `verses`, `radio`, `core`, and `quran_core` editorial workflows do not
  require `TEMP` tables, `CREATE` on `public`, `TRUNCATE`, `TRIGGER`, or `REFERENCES`.
  The archived `fathaker_legacy` schema (3 obsolete unmodeled radio tables) requires no
  grants for `fathaker_app_runtime`. Any separate DBA/analytics role that creates temp
  tables on `fathaker_db` must receive an explicit `GRANT TEMP ON DATABASE fathaker_db TO
  <role>` rather than relying on `PUBLIC`.
- **Neon verification status:** All migration, role-separation, least-privilege, and
  preflight checks have been verified on **disposable local PostgreSQL 17** containers.
  Live execution on production Neon PostgreSQL 18.7 (`fathaker_db`) remains **unverified**
  pending explicit owner approval and maintenance-window execution.

### 4. Pre-Deployment Verification (Fail-Closed Preflight)

Run the built-in deployment preflight command **before** promoting any Cloud Run revision
or production cutover:

```sh
# A. From the migration/owner connection, inspect the provisioned runtime role and catalog:
DEBLOYED=0 DEBUG=0 DATABASE_URL="<direct-migration-owner-url>" \
  python manage.py check_pg_runtime_security --role fathaker_app_runtime

# B. From the pooled runtime connection itself (verifies actual runtime identity & DML):
DEBLOYED=0 DEBUG=0 DATABASE_URL="<pooled-runtime-role-url>" \
  python manage.py check_pg_runtime_security --json
```

`check_pg_runtime_security` exits non-zero and prints explicit error codes + remediation
steps if the runtime role has `SUPERUSER`/`BYPASSRLS`/`CREATEROLE`/`CREATEDB`, inherits
ownership of the database/schemas/`quran_core_*` tables/`quran_core_guard` functions,
retains `TEMP` or `CREATE` (directly or via `PUBLIC`), holds `TRUNCATE`/`TRIGGER`/
`REFERENCES` or `quran_core_guard` access, lacks required DML/sequence grants, or if the
`quran_core_guard` catalog deviates from **32 enabled triggers**, **21 trigger functions**,
**9 helper functions** (**30 total**, all `SECURITY DEFINER SET search_path = pg_catalog,
pg_temp`, `0` legacy `public.quran_core_*` functions).

### 5. Safe Rollback Procedures

- **Application / Cloud Run rollback:** Roll back traffic to the previous immutable Cloud
  Run revision without altering database roles or Secret Manager role separation.
- **Schema migration rollback (`0008 → 0007` or `0007 → 0006`):** Always take a Neon
  branch/snapshot first and run migration reversal over the **direct** migration-owner
  connection. Reversing `0008` drops `quran_core_guard` and restores `0007` triggers
  **without** executing `GRANT TEMP ON DATABASE ... TO PUBLIC` or modifying `public`
  schema ACLs, preserving any pre-existing privilege restrictions.
- **Privilege rollback caution:** Never execute `GRANT TEMP ON DATABASE ... TO PUBLIC` or
  `GRANT CREATE ON SCHEMA public TO PUBLIC` during an incident rollback, and never revert
  Cloud Run's `DATABASE_URL` back to the Neon owner role once Phase 6C is live.
