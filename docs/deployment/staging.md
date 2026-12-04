# Staging Deployment Guide (Vercel Preview + Render Staging)

This guide defines an isolated staging environment that cannot connect to or mutate production data.

For full step-by-step setup and variable definitions, also see:
- [Supabase Staging Setup Guide](./supabase-staging.md)
- [Staging Environment Variables & Deployment Reference](./staging-environment-variables.md)

## 1. Environment Isolation Matrix

Never reuse production secrets, databases, or buckets in staging:

| Resource | Render Staging (`apps/api`) | Vercel Preview (`apps/web`) |
|---|---|---|
| Git Branch | `staging` (or dedicated staging branch) | `staging` / Preview branches |
| Database | Separate Staging Supabase project (`DATABASE_URL`, `DIRECT_URL`) | **Same** Staging Supabase project (`DATABASE_URL`, `DIRECT_URL`) |
| Storage | Staging Supabase Storage buckets (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_*_BUCKET`) | **Same** Staging Supabase Storage credentials |
| Internal Auth | Unique Staging `API_INTERNAL_SECRET` (64+ hex chars) | Exact match Staging `API_INTERNAL_SECRET` |
| Backend URL | `https://<your-staging-api>.onrender.com` | `API_BASE_URL=https://<your-staging-api>.onrender.com` |
| NextAuth | `WEB_URL=https://<your-staging-web>.vercel.app` | Unique `NEXTAUTH_SECRET`, `NEXTAUTH_URL=https://<your-staging-web>.vercel.app` |
| Firebase | Dedicated Staging Firebase Project (recommended) | Matching Staging `NEXT_PUBLIC_FIREBASE_*` + Admin creds |
| Auth Bypass | Not applicable | `DISABLE_AUTH` unset (`false`); ignored if `NODE_ENV=production` |

## 2. Database & Migration Setup (Staging Only)

1. Create a dedicated Supabase project for staging (for example, ref `staging_ref`).
2. Create three buckets in Staging Supabase Storage: `logbook-uploads`, `logbook-private-uploads`, `logbook-pdfs` (private).
3. Run migrations with the staging guard enabled so production can never be targeted:

```bash
DEPLOY_ENV=staging \
STAGING_SUPABASE_REF="<staging_ref>" \
PRODUCTION_SUPABASE_REF="<production_ref>" \
DATABASE_URL="<staging_pooler_url>" \
DIRECT_URL="<staging_direct_url>" \
npm run db:deploy:staging
```

`scripts/migrate-deploy.js` aborts with a non-zero exit code if:
- `DATABASE_URL` is missing,
- `DATABASE_URL` or `DIRECT_URL` matches `PRODUCTION_DATABASE_URL` / `PRODUCTION_SUPABASE_REF`, or
- `STAGING_SUPABASE_REF` / `EXPECTED_DB_HOST` does not match the connection string.

## 3. Firebase Staging Configuration

- **Recommended**: Create a separate Firebase project (`be-log-staging`) with **Email/Password** enabled.
- Add your fixed Vercel Preview alias (for example `be-logbook-staging.vercel.app`) to **Firebase Console -> Authentication -> Settings -> Authorized domains**.
- Generate a Firebase Admin Service Account key for the staging Firebase project and confirm `FIREBASE_PROJECT_ID` equals `NEXT_PUBLIC_FIREBASE_PROJECT_ID`.

## 4. Render Staging Setup (`apps/api`)

1. Create a new Render Web Service pointing to your `staging` branch (do not reuse production's `main` service).
2. Keep Root Directory at repository root (`.`):
   - **Build Command**: `npm ci && npx prisma generate && npm run api:build`
   - **Start Command**: `npm run api:start`
   - **Health Check Path**: `/health`
3. Configure all Staging environment variables from `apps/api/.env.example`:
   - `NODE_ENV=production`
   - `DATABASE_URL`, `DIRECT_URL` (Staging Supabase)
   - `API_INTERNAL_SECRET` (Staging only)
   - `API_ALLOWED_ORIGINS=https://be-logbook-staging.vercel.app`
   - `WEB_URL=https://be-logbook-staging.vercel.app`
   - `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`
   - `UPLOAD_PROVIDER=supabase`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_BUCKET`, `SUPABASE_PRIVATE_BUCKET`, `SUPABASE_PDF_BUCKET`
   - `REQUIRE_EMAIL_VERIFICATION=true`

## 5. Vercel Preview Setup (`apps/web`)

1. Root `vercel.json` configures Vercel to deploy **only** the Next.js frontend (`npm ci && npx prisma generate`, `npm run build`, output `apps/web/.next`).
2. In **Vercel -> Project Settings -> Environment Variables**, scope all staging variables strictly to **Preview**:
   - `DATABASE_URL`, `DIRECT_URL` (Staging Supabase)
   - `API_BASE_URL=https://<your-staging-api>.onrender.com`
   - `API_INTERNAL_SECRET` (matches Render Staging)
   - `NEXTAUTH_SECRET`, `NEXTAUTH_URL=https://be-logbook-staging.vercel.app`
   - `ALLOWED_ORIGINS=https://be-logbook-staging.vercel.app`
   - `NEXT_PUBLIC_FIREBASE_*` (6 vars) + `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`
   - `UPLOAD_PROVIDER=supabase`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_BUCKET`, `SUPABASE_PRIVATE_BUCKET`, `SUPABASE_PDF_BUCKET`
   - Optional on Preview: `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` (Preview `VERCEL_ENV=preview` allows fallback; Production requires Upstash).
3. Assign a stable domain alias (`be-logbook-staging.vercel.app`) to the `staging` branch Preview deployment so Firebase Authorized Domains and CORS match deterministically.
