# BE-LogBook — Staging Environment Setup Guide

Complete staging setup and environment-import instructions for **BE-LogBook** (`apps/web` Next.js 14 on Vercel + `apps/api` Node `node:http` backend on Render + isolated Staging Supabase & `be-logbook-staging` Firebase).

> **Important:** Production infrastructure and credentials must remain completely separate. Never copy production Supabase, Firebase Admin, Upstash Redis, or internal secrets into `.env.staging.vercel` or `.env.staging.render`.

---

## 1. Where to Obtain Every Required Value

| Value Group | Exact Dashboard Location | Staging Target |
|---|---|---|
| **Staging Frontend URL** | Your staging Vercel project domain | `https://new-log-web-j5n9.vercel.app` |
| **Staging Backend API URL** | Your new staging Render Web Service URL (e.g. `https://<service>.onrender.com`) | Pending until Render staging service is created |
| **Supabase Project Ref & URL** | Staging Supabase -> **Project Settings -> General -> Reference ID** & **API -> Project URL** | `STAGING_SUPABASE_REF`, `SUPABASE_URL` |
| **Supabase `DATABASE_URL` (`:6543`)** | Staging Supabase -> **Project Settings -> Database -> Connection string -> Transaction pooler** (append `?pgbouncer=true&connection_limit=5&pool_timeout=30&sslmode=require`) | Shared by Render + Vercel |
| **Supabase `DIRECT_URL` (`:5432`)** | Staging Supabase -> **Project Settings -> Database -> Connection string -> Session pooler / Direct** (append `?sslmode=require`) | Render + Vercel build / Prisma Migrate |
| **Supabase `SUPABASE_SERVICE_ROLE_KEY`** | Staging Supabase -> **Project Settings -> API -> Service Role / Secret Key** | Server-side only on Render + Vercel |
| **Supabase Storage Buckets** | Staging Supabase -> **Storage -> New bucket** (set **Public = OFF** on all 3): `logbook-uploads`, `logbook-private-uploads`, `logbook-pdfs` | `SUPABASE_BUCKET`, `SUPABASE_PRIVATE_BUCKET`, `SUPABASE_PDF_BUCKET` |
| **Firebase Client (`NEXT_PUBLIC_FIREBASE_*`)** | Firebase Console (`be-logbook-staging`) -> **Project Settings -> General -> Your apps (Web)** | Pre-populated in `.env.staging.vercel` |
| **Firebase Admin (`FIREBASE_*`)** | Firebase Console (`be-logbook-staging`) -> **Project Settings -> Service accounts -> Generate new private key** | Server-side only on Render + Vercel |
| **`API_INTERNAL_SECRET`** | Generate in PowerShell (`>= 32` chars; see below) | Identical in Render + Vercel |
| **`NEXTAUTH_SECRET`** | Generate in PowerShell (`>= 32` chars; see below) | Vercel only |
| **Upstash Redis (`UPSTASH_REDIS_REST_*`)** | Upstash Console -> REST URL & Token | Optional on Vercel Preview; required if targeting Vercel Production |
| **Email Provider (`BREVO_*` / `SMTP_*` / `RESEND_API_KEY`)** | Brevo / SMTP / Resend dashboard (only if disabling `EMAIL_PROVIDER=console`) | Render (`apps/api`) only |

### Generate Random Secrets in PowerShell

```powershell
# 1. Shared API_INTERNAL_SECRET (copy exact same string to BOTH Render and Vercel)
-join ((1..32) | ForEach-Object { '{0:x2}' -f (Get-Random -Maximum 256) })

# 2. Vercel NEXTAUTH_SECRET (unique to Vercel Staging)
[Convert]::ToBase64String((1..32 | ForEach-Object { [byte](Get-Random -Maximum 256) }))
```

---

## 2. Which Variables Belong Where

### A. Vercel Only (`apps/web` — `.env.staging.vercel`)
- `NODE_ENV=production` *(auto-managed by Vercel; included for clarity)*
- `DEPLOY_ENV=staging`
- `API_BASE_URL` *(Render staging backend URL — server-side proxy in `apps/web/lib/backend-api.ts`; preferred over `NEXT_PUBLIC_API_URL`)*
- `NEXTAUTH_URL=https://new-log-web-j5n9.vercel.app`
- `ALLOWED_ORIGINS=https://new-log-web-j5n9.vercel.app`
- `NEXTAUTH_SECRET`
- `DISABLE_AUTH=false`
- `NEXT_PUBLIC_FIREBASE_API_KEY`, `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN`, `NEXT_PUBLIC_FIREBASE_PROJECT_ID`, `NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET`, `NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID`, `NEXT_PUBLIC_FIREBASE_APP_ID`
- `SUPABASE_PDF_BUCKET=logbook-pdfs` *(used by `/api/groups/[groupId]/pdf` & `/api/pdf/[exportId]`)*
- Optional: `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `CHROME_PATH`

### B. Render Only (`apps/api` — `.env.staging.render`)
- `NODE_ENV=production`
- `DEPLOY_ENV=staging`
- `PORT` / `API_PORT` *(Render automatically injects `PORT`; do not hardcode `PORT` in Render's env list. `Dockerfile` defaults `PORT=10000` only for container runs.)*
- `API_ALLOWED_ORIGINS=https://new-log-web-j5n9.vercel.app`
- `WEB_URL=https://new-log-web-j5n9.vercel.app`
- `ALLOWED_EMAIL_DOMAIN`
- `EMAIL_PROVIDER=console` *(or `brevo` / `smtp` / `resend`)*
- `EMAIL_FROM`
- Optional when live email is enabled: `BREVO_API_KEY`, `BREVO_SMTP_HOST`, `BREVO_SMTP_PORT`, `BREVO_SMTP_USER`, `BREVO_SMTP_PASSWORD`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `RESEND_API_KEY`
- CLI migration/seed guards (`npm run db:deploy:staging` / `npm run db:seed:staging`): `STAGING_SUPABASE_REF`, `PRODUCTION_SUPABASE_REF`, plus temporary `SEED_HOD_NAME`, `SEED_HOD_EMAIL`, `SEED_HOD_PASSWORD`

### C. Shared Variables (Must Match Across Render and Vercel)

| Variable | Requirement |
|---|---|
| `API_INTERNAL_SECRET` | **Exact identical value** (`>= 32` chars) on Render and Vercel; used to sign/verify internal server-to-server HMAC headers |
| `DATABASE_URL` | **Same staging Supabase pooler URL** (`:6543`, `?pgbouncer=true`) |
| `DIRECT_URL` | **Same staging Supabase direct/session URL** (`:5432`) |
| `SUPABASE_URL` | **Same staging Supabase URL** (`https://<STAGING_SUPABASE_REF>.supabase.co`) |
| `SUPABASE_SERVICE_ROLE_KEY` | **Same staging Supabase Service Role key** (server-side only; never `NEXT_PUBLIC_*`) |
| `SUPABASE_PRIVATE_BUCKET` & `SUPABASE_BUCKET` | **Same bucket names** (`logbook-private-uploads`, `logbook-uploads`) |
| `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY` | **Same `be-logbook-staging` Service Account**, matching `NEXT_PUBLIC_FIREBASE_PROJECT_ID=be-logbook-staging` |
| `REQUIRE_EMAIL_VERIFICATION` | Set identically (`true`) in both services |
| Staging Frontend Origin | Vercel `NEXTAUTH_URL` / `ALLOWED_ORIGINS` (`https://new-log-web-j5n9.vercel.app`) must match Render `WEB_URL` and be listed in `API_ALLOWED_ORIGINS` |

---

## 3. Configuring Firebase & Admin SDK Securely

1. In Firebase Console for **`be-logbook-staging`**:
   - **Authentication -> Sign-in method**: enable **Email/Password**.
   - **Authentication -> Settings -> Authorized domains**: add **`new-log-web-j5n9.vercel.app`**.
2. Go to **Project Settings -> Service accounts -> Generate new private key** and download the JSON locally (never commit this JSON file).
3. Extract:
   - `project_id` -> `FIREBASE_PROJECT_ID=be-logbook-staging`
   - `client_email` -> `FIREBASE_CLIENT_EMAIL`
   - `private_key` -> `FIREBASE_PRIVATE_KEY` (keep single-line `\n` escape sequences intact, e.g. `"-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"`). Both `apps/web/lib/firebase-admin.ts` and `apps/api/src/firebase-admin.ts` normalize `\r\n`, `\\r\\n`, and `\\n`.
4. Never place `FIREBASE_PRIVATE_KEY`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_SERVICE_ACCOUNT_KEY`, or `SUPABASE_SERVICE_ROLE_KEY` in any `NEXT_PUBLIC_*` variable.

---

## 4. Obtaining Supabase Pooled & Direct Strings + Storage Setup

1. Create a new Supabase project (`be-logbook-staging`) completely separate from production.
2. Under **Project Settings -> Database -> Connection string**:
   - **Transaction pooler (Port 6543)** -> `DATABASE_URL`:
     `postgresql://postgres.<STAGING_REF>:<STAGING_PW>@aws-0-<region>.pooler.supabase.com:6543/postgres?pgbouncer=true&connection_limit=5&pool_timeout=30&sslmode=require`
   - **Session pooler or Direct (Port 5432)** -> `DIRECT_URL`:
     `postgresql://postgres.<STAGING_REF>:<STAGING_PW>@aws-0-<region>.pooler.supabase.com:5432/postgres?sslmode=require`
3. Under **Storage -> New bucket**, manually create all three buckets with **Public bucket = OFF**:
   - `logbook-uploads`
   - `logbook-private-uploads`
   - `logbook-pdfs`

---

## 5. Redis & Email Configuration

- **Redis (Vercel only)**: `apps/web/lib/rate-limit.ts` uses `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`. On Vercel Preview (`VERCEL_ENV=preview`), Upstash is optional and falls back safely; on Vercel Production (`VERCEL_ENV=production`), sensitive auth routes fail closed without Upstash. If provisioning staging Redis, use a separate Upstash database.
- **Email (`apps/api` only)**: Set `EMAIL_PROVIDER=console` for initial staging so verification/password-reset links log to Render stdout instead of emailing test addresses. To send real staging test mail later, configure `EMAIL_PROVIDER=brevo` (with `BREVO_API_KEY` or `BREVO_SMTP_*`), `EMAIL_PROVIDER=resend` (`RESEND_API_KEY`), or `EMAIL_PROVIDER=smtp` (`SMTP_*`) and a verified `EMAIL_FROM` on Render only.

---

## 6. Importing `.env.staging.render` into Render (Step-by-Step)

1. Replace all `REPLACE_WITH_*` placeholders locally in `.env.staging.render`.
2. Run `npm run env:validate:staging` to verify placeholders, consistency, and zero production leakage.
3. In **Render Dashboard -> New -> Web Service**, connect the repo on branch **`staging`** with:
   - **Root Directory**: `.` (empty / repository root)
   - **Build Command**: `npm ci && npx prisma generate && npm run api:build`
   - **Start Command**: `npm run api:start`
   - **Health Check Path**: `/health`
4. Open the new Render service's **Environment** tab, click **Add from .env** (or **Secret Files / Import .env**), paste `.env.staging.render`, verify `PORT` is not hardcoded, and save.
5. Deploy and verify `GET https://<your-staging-api>.onrender.com/health` returns `200`. Copy that exact URL for Vercel's `API_BASE_URL`.

---

## 7. Configuring `.env.staging.vercel` in Vercel (Step-by-Step)

1. Put the new Render staging URL into `API_BASE_URL` in `.env.staging.vercel` and verify all `REPLACE_WITH_*` values are filled.
2. Run `npm run env:validate:staging` again cleanly (`Exit code: 0`).
3. Create the staging Vercel project linked to branch `staging` matching [vercel.json](file:///D:/be/vercel.json):
   - **Framework Preset**: `Next.js`
   - **Root Directory**: `.` *(repository root — do NOT set `apps/web`)*
   - **Install Command**: `npm ci && npx prisma generate`
   - **Build Command**: `npm run build`
   - **Output Directory**: `apps/web/.next`
4. Add environment variables from `.env.staging.vercel` in **Vercel -> Project Settings -> Environment Variables** (or via CLI):
   - For a shared repo project using Vercel Preview on branch `staging`, scope these variables strictly to **Preview**.
   - Multiline/escaped values like `FIREBASE_PRIVATE_KEY` are safest when entered individually in the Dashboard or via Vercel CLI:
     ```powershell
     # Authenticate and link project first: npx vercel link
     npx vercel env add FIREBASE_PRIVATE_KEY preview
     ```
5. Trigger a fresh Vercel deployment after setting all variables.

---

## 8. Which Variables Require Redeployment After Changes

| Variables Changed | Service | Action Required |
|---|---|---|
| `NEXT_PUBLIC_FIREBASE_*` (all 6) | **Vercel** | **Full rebuild & redeploy mandatory** — Next.js inlines `NEXT_PUBLIC_*` into client JS bundles at `npm run build` time |
| `API_BASE_URL`, `API_INTERNAL_SECRET`, `NEXTAUTH_*`, `ALLOWED_ORIGINS`, `DATABASE_URL`, `FIREBASE_*`, `SUPABASE_*`, `UPSTASH_*` | **Vercel** | **Redeploy** required for serverless functions/middleware to load updated runtime environment variables |
| Any variable in Render (`DATABASE_URL`, `API_INTERNAL_SECRET`, `API_ALLOWED_ORIGINS`, `WEB_URL`, `FIREBASE_*`, `SUPABASE_*`, `EMAIL_*`) | **Render** | **Manual Deploy / Restart** required (`allowedOrigins` Set and env checks initialize on server boot) |
| `STAGING_SUPABASE_REF`, `PRODUCTION_SUPABASE_REF`, `SEED_HOD_*` | **Local/CI CLI** | Applies immediately to your current shell when running `npm run db:deploy:staging` / `npm run db:seed:staging` |

---

## 9. Final Verification After Replacing Placeholders

```powershell
# 1. Validate both staging files locally (fails non-zero on missing/placeholder/leak/mismatch)
npm run env:validate:staging

# 2. Run staging DB migrations & initial seed (with staging DB vars loaded)
npm run db:deploy:staging
npm run db:seed:staging
```
