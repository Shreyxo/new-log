# BE-LogBook — Render Staging Setup Guide

Step-by-step guide for deploying the **`apps/api`** backend service to a dedicated **Render staging Web Service** using `.env.staging.render` (git-ignored) without touching production.

> **Architecture note from codebase audit:** `apps/api/src/server.ts` runs Node's built-in `node:http` server (`createServer`), not Fastify, and handles all database writes, Firebase Admin user/token sync, private file persistence, and outbound email delivery. `UPSTASH_REDIS_*` and `NEXTAUTH_SECRET` are used only by `apps/web` (Vercel) and are not required on Render.

---

## 1. Render Service Configuration (Monorepo)

Keep production [`render.yaml`](file:///D:/be/render.yaml) (`branch: main`) untouched. Create a **new** Render Web Service manually in the Render Dashboard with these exact settings:

| Setting | Value | Source in Repository |
|---|---|---|
| **Service Type** | Web Service | `render.yaml` |
| **Branch** | `staging` | Isolated staging branch |
| **Root Directory** | `.` *(leave blank / repository root)* | Shared root `package.json`, workspaces, `prisma/` |
| **Runtime / Node Version** | Node `24` | `.node-version` (`24`), `.nvmrc` (`24`), `package.json` (`engines.node: "24.x \|\| >=22.17.0"`) |
| **Build Command** | `npm ci && npx prisma generate && npm run api:build` | Root `package.json` & `render.yaml` |
| **Start Command** | `npm run api:start` (`node apps/api/dist/server.js`) | Root `package.json` & `render.yaml` |
| **Health Check Path** | `/health` | `apps/api/src/server.ts` (`GET /health` -> `200 {"status":"ok","service":"be-logbook-api"}`) |
| **Persistent Disk** | Not required | `UPLOAD_PROVIDER=supabase` persists uploads to private Staging Supabase Storage buckets instead of Render's ephemeral disk |
| **Docker Alternative** | Root `Dockerfile` (`node:24-bookworm-slim`, `PORT=10000`, `npm run api:start`) | Optional container deploy if not using Render Node runtime |

---

## 2. Exact Render Environment Variables

| Variable | Req/Opt | Source / Value | Matches Vercel? |
|---|---|---|---|
| `NODE_ENV` | Required | `production` | Yes |
| `DEPLOY_ENV` | Required | `staging` *(enables staging checks in `migrate-deploy.js` & `seed-config.ts`)* | Yes |
| `PORT` / `API_PORT` | Auto by Render | Render dynamically injects `PORT`; omit `PORT` and `API_PORT` in Render env | Render only |
| `DATABASE_URL` | Required (Secret) | Staging Supabase `:6543` transaction pooler with `?pgbouncer=true&connection_limit=5&pool_timeout=30&sslmode=require` | **Yes** |
| `DIRECT_URL` | Required (Secret) | Staging Supabase `:5432` direct URL with `?sslmode=require` | **Yes** |
| `STAGING_SUPABASE_REF` | Required for CLI scripts | Staging Supabase 20-char Project Reference ID | Guard |
| `PRODUCTION_SUPABASE_REF` | Recommended Guard | Production Supabase Project Reference ID *(prevents accidental prod migrations/seeds)* | Guard |
| `API_INTERNAL_SECRET` | Required (Secret) | Unique `>= 32`-char secret shared between Next.js server & Render API | **Yes (exact match)** |
| `API_ALLOWED_ORIGINS` | Required | `https://new-log-web-j5n9.vercel.app` *(exact origin(s), no trailing slash)* | Must include Vercel origin |
| `WEB_URL` | Required | `https://new-log-web-j5n9.vercel.app` | Must match Vercel `NEXTAUTH_URL` |
| `FIREBASE_PROJECT_ID` | Required | `be-logbook-staging` | **Yes** |
| `FIREBASE_CLIENT_EMAIL` | Required (Secret) | Service account `client_email` from `be-logbook-staging` | **Yes** |
| `FIREBASE_PRIVATE_KEY` | Required (Secret) | Service account `private_key` from `be-logbook-staging` (`\n` escapes preserved) | **Yes** |
| `ALLOWED_EMAIL_DOMAIN` | Optional | Empty `""` to allow any domain during staging testing | Render only |
| `REQUIRE_EMAIL_VERIFICATION` | Optional (`true`) | `true` | **Yes** |
| `UPLOAD_PROVIDER` | Required | `supabase` | **Yes** |
| `SUPABASE_URL` | Required | Staging Supabase Project URL (`https://<ref>.supabase.co`) | **Yes** |
| `SUPABASE_SERVICE_ROLE_KEY` | Required (Secret) | Staging Supabase service role / secret key | **Yes** |
| `SUPABASE_BUCKET` | Compatibility | `logbook-uploads` *(create manually with Public = OFF)* | **Yes** |
| `SUPABASE_PRIVATE_BUCKET` | Required | `logbook-private-uploads` *(create manually with Public = OFF)* | **Yes** |
| `EMAIL_PROVIDER` | Required | `console` for safe staging logging *(or `brevo` / `smtp` / `resend`)* | Render only |
| `EMAIL_FROM` | Required | `Digital BE Project Logbook Staging <no-reply@staging.example.invalid>` *(or verified sender)* | Render only |
| `BREVO_*`, `SMTP_*`, `RESEND_API_KEY` | Optional (Secret) | Populate only if switching `EMAIL_PROVIDER` off `console` | Render only |

---

## 3. Importing `.env.staging.render` into Render

1. Confirm **Validate Render config only** passes locally:
   ```powershell
   npm run env:validate:render
   ```
   *(And once `API_BASE_URL` is known in `.env.staging.vercel`, run `npm run env:validate:staging` to verify both services together.)*
2. Open **Render Dashboard -> Your New Staging Web Service -> Environment**.
3. Click **Add from .env** (or **Import .env**), paste the contents of `.env.staging.render`, and click **Save Changes**.
4. Confirm `PORT` is **not** manually set in Render's Environment table so Render can bind its runtime port automatically.
5. Click **Manual Deploy -> Deploy latest commit** and wait for `/health` to return `200 OK`.

---

## 4. Supabase Migrations & Initial Staging Seed

Before testing login or uploads, create the three **private** storage buckets (`logbook-uploads`, `logbook-private-uploads`, `logbook-pdfs`, all with **Public bucket = OFF**) in your staging Supabase dashboard, then run migrations and seeding **against staging only**:

```powershell
# Load values from .env.staging.render into your PowerShell session (never load production .env)
$env:DEPLOY_ENV = "staging"
$env:PRODUCTION_SUPABASE_REF = "<YOUR_PRODUCTION_SUPABASE_REF>"   # optional extra guard
$env:SEED_HOD_NAME = "Staging Test HOD"
$env:SEED_HOD_EMAIL = "staging-hod@example.edu"
$env:SEED_HOD_PASSWORD = "<UNIQUE_STAGING_HOD_PASSWORD_MIN_8_CHARS>"

npm run db:deploy:staging
npm run db:seed:staging
```

- `scripts/migrate-deploy.js --staging` requires `DATABASE_URL`, `DIRECT_URL`, and `STAGING_SUPABASE_REF`, verifies both URLs share the same staging ref, and refuses to run if anything matches `PRODUCTION_SUPABASE_REF` or `PRODUCTION_DATABASE_URL`.
- Never load `.env` (production/dev) when executing `db:deploy:staging` or `db:seed:staging`.
