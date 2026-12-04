# Supabase Staging Setup Guide

This guide configures an **isolated Supabase project** (PostgreSQL + Private Storage) for the BE-LogBook `staging` environment without touching production Supabase.

---

## 1. Create a Separate Supabase Staging Project

1. Sign in to the Supabase Dashboard and open your organization.
2. Click **New project**.
3. Use a distinct name such as `be-logbook-staging` and choose a strong unique database password (never reuse the production database password).
4. Record the new project's **Project Reference ID** (20-character identifier visible under **Project Settings -> General -> Reference ID**). Keep this as `STAGING_SUPABASE_REF`.
5. Keep your existing **production** Supabase project reference separately as `PRODUCTION_SUPABASE_REF` so staging migration and seed guards can actively block accidental production access.

---

## 2. Obtain `DATABASE_URL` and `DIRECT_URL`

Open **Project Settings -> Database -> Connection string** in the **staging** Supabase project:

1. **Application runtime URL (`DATABASE_URL`)** — choose **Transaction pooler** (port `6543`, username `postgres.<STAGING_SUPABASE_REF>`):
   ```text
   postgresql://postgres.<STAGING_SUPABASE_REF>:<STAGING_DB_PASSWORD>@aws-0-<region>.pooler.supabase.com:6543/postgres?pgbouncer=true&connection_limit=5&pool_timeout=30&sslmode=require
   ```
   - `pgbouncer=true` disables PostgreSQL prepared-statement caching that breaks behind PgBouncer transaction pooling.
   - `connection_limit=5` avoids exhausting pooler slots on Render and serverless Vercel functions.

2. **Direct/session URL (`DIRECT_URL`)** — choose **Session pooler** or **Direct connection** (port `5432`):
   ```text
   postgresql://postgres.<STAGING_SUPABASE_REF>:<STAGING_DB_PASSWORD>@aws-0-<region>.pooler.supabase.com:5432/postgres?sslmode=require
   ```
   - Used by `prisma/schema.prisma` (`directUrl = env("DIRECT_URL")`) and `scripts/migrate-deploy.js` (`pg_advisory_lock(72707369)` cleanup and `prisma migrate deploy`).

> **Check:** Both URLs must contain `<STAGING_SUPABASE_REF>` (or `db.<STAGING_SUPABASE_REF>.supabase.co`). Never mix a staging `DATABASE_URL` with a production `DIRECT_URL`.

---

## 3. Obtain `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`

Open **Project Settings -> API** (or **Data API** + **API Keys**) in the **staging** Supabase project:

- `SUPABASE_URL`: `https://<STAGING_SUPABASE_REF>.supabase.co`
- `SUPABASE_SERVICE_ROLE_KEY`: Secret service-role / `sb_secret_...` server key.

**Never** expose `SUPABASE_SERVICE_ROLE_KEY` via any `NEXT_PUBLIC_*` variable or client-side bundle. Only Render (`apps/api`) and Next.js server routes (`apps/web/lib/upload.ts`) read it.

---

## 4. Create Required Private Storage Buckets (Manual Dashboard Action)

The application deliberately does **not** auto-create buckets or switch buckets to public visibility. In **Storage -> New bucket** inside the **staging** Supabase project, create all three buckets manually with **Public bucket = OFF (unchecked)**:

| Bucket Name | Environment Variable | Purpose | Access |
|---|---|---|---|
| `logbook-uploads` | `SUPABASE_BUCKET` | Legacy upload compatibility fallback | Private |
| `logbook-private-uploads` | `SUPABASE_PRIVATE_BUCKET` | Student photos, competition certificates, paper PDFs, sponsor seals | Private (proxied by `/api/files/[fileRef]`) |
| `logbook-pdfs` | `SUPABASE_PDF_BUCKET` | Final generated logbook PDF archives | Private (proxied by `/api/pdf/[exportId]` & `/api/groups/[groupId]/pdf`) |

Recommended settings when creating each bucket:
- **Public bucket**: **OFF**
- Do not add anonymous `SELECT` / `INSERT` / `UPDATE` storage policies (`apps/api` and `apps/web` authenticate through backend ownership checks and access Storage strictly with the server-side `SUPABASE_SERVICE_ROLE_KEY`).

---

## 5. Required Staging Environment Variables

Configure the same **staging** Supabase project in both services:

- **Render Staging (`apps/api`)**:
  - `DATABASE_URL`, `DIRECT_URL`
  - `UPLOAD_PROVIDER=supabase`
  - `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`
  - `SUPABASE_BUCKET=logbook-uploads`
  - `SUPABASE_PRIVATE_BUCKET=logbook-private-uploads`
- **Vercel Staging (`apps/web`)**:
  - `DATABASE_URL`, `DIRECT_URL`
  - `UPLOAD_PROVIDER=supabase`
  - `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`
  - `SUPABASE_BUCKET=logbook-uploads`
  - `SUPABASE_PRIVATE_BUCKET=logbook-private-uploads`
  - `SUPABASE_PDF_BUCKET=logbook-pdfs`

See [staging-environment-variables.md](./staging-environment-variables.md) for the complete Render & Vercel variable matrix.

---

## 6. Run Staging Migrations Safely

Never run `npx prisma migrate deploy` directly without the staging guard when deploying to staging. Always run:

```powershell
$env:DEPLOY_ENV = "staging"
$env:STAGING_SUPABASE_REF = "<STAGING_SUPABASE_REF>"
$env:PRODUCTION_SUPABASE_REF = "<PRODUCTION_SUPABASE_REF>"
$env:DATABASE_URL = "<STAGING_DATABASE_URL>"
$env:DIRECT_URL = "<STAGING_DIRECT_URL>"

npm run db:deploy:staging
```

`scripts/migrate-deploy.js --staging`:
1. Requires both `DATABASE_URL` and `DIRECT_URL`.
2. Ensures both URLs belong to the same project ref and rejects any match against `PRODUCTION_DATABASE_URL`, `PRODUCTION_DIRECT_URL`, or `PRODUCTION_SUPABASE_REF`.
3. Requires `STAGING_SUPABASE_REF` and rejects `STAGING_SUPABASE_REF === PRODUCTION_SUPABASE_REF`.
4. Logs only the sanitized environment and project ref (never passwords, keys, or connection strings).
5. Clears any idle Prisma advisory lock (`72707369`) via `DIRECT_URL` before invoking `npx prisma migrate deploy`, exiting non-zero on failure.

---

## 7. Initialize Staging Seed Data Safely (`npm run db:seed:staging`)

`prisma/seed.ts` has no hardcoded default password or production HOD fallback. It creates/updates one dedicated staging HOD account from explicit environment variables and upserts schedule items, activity templates, and review templates/questions idempotently without deleting existing records.

Generate a unique staging HOD password in PowerShell, then seed staging:

```powershell
$env:DEPLOY_ENV = "staging"
$env:STAGING_SUPABASE_REF = "<STAGING_SUPABASE_REF>"
$env:PRODUCTION_SUPABASE_REF = "<PRODUCTION_SUPABASE_REF>"
$env:DATABASE_URL = "<STAGING_DATABASE_URL>"
$env:DIRECT_URL = "<STAGING_DIRECT_URL>"
$env:SEED_HOD_NAME = "Staging Test HOD"
$env:SEED_HOD_EMAIL = "staging-hod@example.edu"
$env:SEED_HOD_PASSWORD = "ReplaceWithStrongUniquePassword123!"

npm run db:seed:staging
```

- Staging seed mode rejects `rama.gaikwad@abmspcoerpune.org`, rejects passwords under 8 characters, rejects retired hardcoded defaults, and enforces the same `STAGING_SUPABASE_REF` vs `PRODUCTION_SUPABASE_REF` isolation guard.
- Re-running `npm run db:seed:staging` refreshes reference templates without duplicating users or deleting groups.
- Set `SEED_SKIP_HOD=true` if you want to seed only schedule/activity/review templates without modifying any HOD record.

---

## 8. Verify Staging Database & Storage Connectivity

1. Run `npm run env:validate:staging` locally against `.env.staging.render` and `.env.staging.vercel` before importing/saving variables.
2. Verify staging schema status (with staging `DATABASE_URL` / `DIRECT_URL` loaded):
   ```powershell
   npx prisma migrate status
   ```
3. Verify the 3 private buckets exist in the staging Supabase project:
   ```powershell
   npm exec -- tsx scripts/check-supabase.ts
   ```
4. Once Render & Vercel staging are deployed, test:
   - Staging HOD login (plus Firebase signup/login flow)
   - Student photo upload (`group-members/...`) -> stored in staging `logbook-private-uploads` and served only to authorized group members via `/api/files/[fileRef]`
   - Competition/paper document upload -> stored in staging `logbook-private-uploads`
   - Final PDF generation -> stored in staging `logbook-pdfs` (`supabase-pdf://logbook-pdfs/...`) and downloaded via `/api/pdf/[exportId]`

---

## 9. Common Prisma & Supabase Errors

| Symptom / Code | Cause | Resolution |
|---|---|---|
| `Missing DATABASE_URL` / `Missing DIRECT_URL` | Runtime or migration env var unset | Set both `DATABASE_URL` (`:6543`) and `DIRECT_URL` (`:5432`) for the staging project |
| `prepared statement "s0" already exists` | `DATABASE_URL` missing `?pgbouncer=true` on port `6543` | Add `?pgbouncer=true&connection_limit=5&pool_timeout=30&sslmode=require` to `DATABASE_URL` |
| `Error: P1002` / `pg_advisory_lock(72707369)` timeout | Previous migration session left idle lock or ran against `:6543` | Run migrations through `npm run db:deploy:staging` with direct `DIRECT_URL` (`:5432`) |
| `UPLOAD_BUCKET_MISSING` / `Configured Supabase bucket "..." was not found` | One of the 3 buckets was not created in Staging Storage | Create `logbook-uploads`, `logbook-private-uploads`, and `logbook-pdfs` manually with Public OFF |
| `UPLOAD_NOT_CONFIGURED` | `UPLOAD_PROVIDER` not `"supabase"` or missing `SUPABASE_*` vars | Verify `UPLOAD_PROVIDER=supabase`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and bucket env vars |

---

## 10. Confirming Production Isolation

- **Zero shared databases**: Staging `DATABASE_URL` / `DIRECT_URL` reference `<STAGING_SUPABASE_REF>`, never `<PRODUCTION_SUPABASE_REF>`.
- **Zero shared storage**: Staging `SUPABASE_URL` & `SUPABASE_SERVICE_ROLE_KEY` belong solely to the staging Supabase project.
- **No fallback code paths**: `apps/web/lib/prisma.ts`, `apps/api/src/db.ts`, `apps/web/lib/upload.ts`, `apps/api/src/storage.ts`, `scripts/migrate-deploy.js`, and `prisma/seed-config.ts` fail fast with configuration errors rather than defaulting to production databases, URLs, or buckets.
- **Manual Supabase dashboard checklist**:
  - [ ] Create new `be-logbook-staging` Supabase project
  - [ ] Copy `:6543` pooler URL (`DATABASE_URL`) and `:5432` direct URL (`DIRECT_URL`)
  - [ ] Copy Project URL (`SUPABASE_URL`) and Service Role Key (`SUPABASE_SERVICE_ROLE_KEY`)
  - [ ] Create private buckets `logbook-uploads`, `logbook-private-uploads`, `logbook-pdfs` (**Public = OFF**)
