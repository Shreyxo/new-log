# Staging Environment Variables & Deployment Reference (Vercel, Render, Supabase)

Complete variable inventory derived directly from the BE-LogBook source code (`apps/web`, `apps/api`, `prisma`, `scripts`).

> **Architecture note:** `apps/api` runs Node's built-in `node:http` server (`apps/api/src/server.ts`), not Fastify. Email delivery (`apps/api/src/email/config.ts`) runs inside `apps/api`; `apps/web` proxies backend mutations/auth/emails to `apps/api` via `API_BASE_URL` and `API_INTERNAL_SECRET`.

---

## 1. Generating Random Secrets (PowerShell)

Never reuse production secrets in staging or commit generated secrets to Git. Run these in PowerShell to create unique staging secrets:

```powershell
# Shared 64-hex secret for API_INTERNAL_SECRET (set identically on Render Staging AND Vercel Staging)
-join ((1..32) | ForEach-Object { '{0:x2}' -f (Get-Random -Maximum 256) })

# NextAuth JWT signing secret for NEXTAUTH_SECRET (Vercel Staging only)
[Convert]::ToBase64String((1..32 | ForEach-Object { [byte](Get-Random -Maximum 256) }))
```

---

## 2. Intentionally Shared Variables (Render Staging <-> Vercel Staging)

| Variable | Why Shared | Must Match Exactly? |
|---|---|---|
| `API_INTERNAL_SECRET` | `apps/web/lib/backend-api.ts` signs proxied user requests with HMAC-SHA256; `apps/api/src/auth.ts` verifies signatures using the same secret (`>= 32` chars) | Yes (unique to staging; never reuse production's secret) |
| `DATABASE_URL` | `apps/api` and Next.js server routes (`apps/web/lib/prisma.ts`, NextAuth/Firebase session sync, permissions) query the same staging Supabase database | Yes (same staging Supabase project) |
| `DIRECT_URL` | Referenced by `prisma/schema.prisma` (`directUrl = env("DIRECT_URL")`) and staging migrations | Yes (same staging Supabase project) |
| `SUPABASE_URL` | `apps/api` writes uploaded member photos/docs/seals; `apps/web` streams private files (`/api/files/[fileRef]`) and archives/downloads PDFs (`/api/groups/[groupId]/pdf`, `/api/pdf/[exportId]`) | Yes (same staging Supabase project) |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-side Supabase Storage access for both `apps/api` and `apps/web` (never exposed as `NEXT_PUBLIC_*`) | Yes (same staging Supabase project) |
| `SUPABASE_PRIVATE_BUCKET` | Bucket name (`logbook-private-uploads`) shared between `apps/api` writers and `apps/web` readers | Yes |
| `SUPABASE_BUCKET` | Legacy upload compatibility bucket name (`logbook-uploads`) | Yes |
| `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY` | Both `apps/web` (`/api/auth/firebase-session`, `lib/services/auth.ts`) and `apps/api` (`src/modules/auth.ts`) verify/manage Firebase users against the same staging Firebase project | Yes (must also match `NEXT_PUBLIC_FIREBASE_PROJECT_ID`) |
| Staging Frontend Origin (`NEXTAUTH_URL` / `ALLOWED_ORIGINS` on Vercel <-> `API_ALLOWED_ORIGINS` / `WEB_URL` on Render) | CSRF origin validation on Vercel & CORS / email verification redirect validation on Render | Yes (exact scheme + host, no trailing `/`) |

---

## 3. Complete Environment Variable Inventory

### A. Render Staging (`apps/api` — `.env.staging.render`)

| Variable | Req/Opt | Visibility | Format | Where to Obtain | Staging-Specific | Shared |
|---|---|---|---|---|---|---|
| `NODE_ENV` | Required | Config | `production` | Literal string | No (`production` on Render) | Both |
| `DEPLOY_ENV` | Required | Config | `staging` | Literal string (`scripts/migrate-deploy.js`, `prisma/seed-config.ts`) | Yes | Both |
| `PORT` / `API_PORT` | Auto / Opt | Config | Integer port (Render injects `PORT`) | Render runtime injects `PORT`; leave `PORT` & `API_PORT` unset on Render | No | Render |
| `DATABASE_URL` | Required | Secret | `postgresql://postgres.<ref>:<pw>@...:6543/postgres?pgbouncer=true&connection_limit=5&pool_timeout=30&sslmode=require` | Staging Supabase -> Database -> Transaction pooler | Yes | Yes |
| `DIRECT_URL` | Required | Secret | `postgresql://postgres.<ref>:<pw>@...:5432/postgres?sslmode=require` | Staging Supabase -> Database -> Session/Direct | Yes | Yes |
| `STAGING_SUPABASE_REF` | Required (CLI) | Config | 20-char Supabase ref | Staging Supabase -> Project Settings -> General | Yes | CLI/Render |
| `PRODUCTION_SUPABASE_REF` | Recommended Guard | Config | 20-char Prod Supabase ref | Production Supabase -> Project Settings -> General (guard only; refuses prod target) | Guard | CLI/Render |
| `API_INTERNAL_SECRET` | Required | Secret | Random hex/string (`>= 32` chars) | PowerShell generator above | Yes | Yes |
| `API_ALLOWED_ORIGINS` | Required | Config | Comma-separated origin(s), e.g. `https://<staging>.vercel.app` | Staging Vercel URL once created | Yes | Matches Vercel `NEXTAUTH_URL` |
| `WEB_URL` | Required | Config | `https://<staging>.vercel.app` | Staging Vercel URL once created | Yes | Matches Vercel `NEXTAUTH_URL` |
| `FIREBASE_PROJECT_ID` | Required | Config | Firebase project ID string | Staging Firebase -> Project Settings | Yes | Yes |
| `FIREBASE_CLIENT_EMAIL` | Required* | Secret | Service account email (`...@<project>.iam.gserviceaccount.com`) | Staging Firebase -> Service accounts JSON (*unless using `FIREBASE_SERVICE_ACCOUNT_KEY`) | Yes | Yes |
| `FIREBASE_PRIVATE_KEY` | Required* | Secret | PEM key with escaped `\n` newlines (*unless using `FIREBASE_SERVICE_ACCOUNT_KEY`) | Staging Firebase -> Service accounts JSON | Yes | Yes |
| `FIREBASE_SERVICE_ACCOUNT_KEY` | Optional alt | Secret | Single-line service account JSON string | Alternative to separate email/private key | Yes | Yes |
| `ALLOWED_EMAIL_DOMAIN` | Optional | Config | Domain without `@` or blank `""` | Leave blank for open staging test emails | Optional | Render |
| `REQUIRE_EMAIL_VERIFICATION` | Optional (`true`) | Config | `"true"` or `"false"` | `"true"` recommended | Config | Both |
| `UPLOAD_PROVIDER` | Required | Config | `"supabase"` | Literal string | No (`supabase` in cloud) | Both |
| `SUPABASE_URL` | Required | Config | `https://<staging-ref>.supabase.co` | Staging Supabase -> Project Settings -> API | Yes | Yes |
| `SUPABASE_SERVICE_ROLE_KEY` | Required | Secret | Service role / `sb_secret_...` key | Staging Supabase -> Project Settings -> API | Yes | Yes |
| `SUPABASE_BUCKET` | Compatibility | Config | `logbook-uploads` | Staging Supabase -> Storage (create private) | Yes | Yes |
| `SUPABASE_PRIVATE_BUCKET` | Required | Config | `logbook-private-uploads` | Staging Supabase -> Storage (create private) | Yes | Yes |
| `EMAIL_PROVIDER` | Required | Config | `console`, `brevo`, `smtp`, or `resend` | Start with `console` for safe initial staging | Config | Render |
| `EMAIL_FROM` | Required | Config | `Name <email@domain>` | Verified sender or placeholder when `EMAIL_PROVIDER=console` | Yes | Render |
| `BREVO_API_KEY` / `BREVO_SMTP_*` / `SMTP_*` / `RESEND_API_KEY` | Optional | Secret | Provider API key / SMTP host/port/user/password | Required only when `EMAIL_PROVIDER` != `console` | Yes | Render |
| `SEED_HOD_NAME`, `SEED_HOD_EMAIL`, `SEED_HOD_PASSWORD` | CLI Seed Only | Secret | Dedicated non-prod test HOD credentials (`>= 8` char password) | Run temporarily with `npm run db:seed:staging` | Yes | CLI |

### B. Vercel Staging (`apps/web` — `.env.staging.vercel`)

| Variable | Req/Opt | Visibility | Format | Where to Obtain | Staging-Specific | Shared |
|---|---|---|---|---|---|---|
| `NODE_ENV` | Auto (`production`) | Config | `production` | Managed automatically by Vercel | No | Both |
| `DEPLOY_ENV` | Required | Config | `staging` | Literal string | Yes | Both |
| `API_BASE_URL` | Required | Config | `https://<staging-api>.onrender.com` | Staging Render URL once created (server-side proxy; preferred over `NEXT_PUBLIC_API_URL`) | Yes | Points to Render |
| `API_INTERNAL_SECRET` | Required | Secret | Random hex/string (`>= 32` chars) | Same staging value as Render | Yes | Yes |
| `NEXTAUTH_URL` | Required | Config | `https://<staging-web>.vercel.app` | Staging Vercel URL once created | Yes | Matches Render `WEB_URL` |
| `ALLOWED_ORIGINS` | Required | Config | Comma-separated staging frontend origin(s) | Staging Vercel URL (and custom preview alias if any) | Yes | Matches Render CORS |
| `NEXTAUTH_SECRET` | Required | Secret | Base64/random string (`>= 32` chars) | PowerShell generator above | Yes | Vercel only |
| `DISABLE_AUTH` | Safety Guard | Config | `"false"` | Literal `"false"` (always ignored when `NODE_ENV=production`) | No | Vercel only |
| `REQUIRE_EMAIL_VERIFICATION` | Optional (`true`) | Config | `"true"` or `"false"` | `"true"` recommended | Config | Both |
| `DATABASE_URL` | Required | Secret | `postgresql://postgres.<ref>:<pw>@...:6543/postgres?pgbouncer=true&...` | Staging Supabase -> Database -> Transaction pooler | Yes | Yes |
| `DIRECT_URL` | Required | Secret | `postgresql://postgres.<ref>:<pw>@...:5432/postgres?sslmode=require` | Staging Supabase -> Database -> Session/Direct | Yes | Yes |
| `NEXT_PUBLIC_FIREBASE_API_KEY` | Required | Public | Firebase Web API key | Staging Firebase -> Web App SDK config | Yes | Vercel client |
| `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN` | Required | Public | `<project>.firebaseapp.com` | Staging Firebase -> Web App SDK config | Yes | Vercel client |
| `NEXT_PUBLIC_FIREBASE_PROJECT_ID` | Required | Public | Firebase project ID | Staging Firebase -> Web App SDK config | Yes | Matches `FIREBASE_PROJECT_ID` |
| `NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET` | Required | Public | `<project>.firebasestorage.app` | Staging Firebase -> Web App SDK config | Yes | Vercel client |
| `NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID` | Required | Public | Numeric sender ID | Staging Firebase -> Web App SDK config | Yes | Vercel client |
| `NEXT_PUBLIC_FIREBASE_APP_ID` | Required | Public | `1:...:web:...` | Staging Firebase -> Web App SDK config | Yes | Vercel client |
| `FIREBASE_PROJECT_ID` | Required | Config | Must equal `NEXT_PUBLIC_FIREBASE_PROJECT_ID` | Staging Firebase -> Service accounts | Yes | Yes |
| `FIREBASE_CLIENT_EMAIL` | Required* | Secret | Service account email (*unless using `FIREBASE_SERVICE_ACCOUNT_KEY`) | Staging Firebase -> Service accounts | Yes | Yes |
| `FIREBASE_PRIVATE_KEY` | Required* | Secret | PEM key with `\n` (*unless using `FIREBASE_SERVICE_ACCOUNT_KEY`) | Staging Firebase -> Service accounts | Yes | Yes |
| `UPLOAD_PROVIDER` | Required | Config | `"supabase"` | Literal string | No | Both |
| `SUPABASE_URL` | Required | Config | `https://<staging-ref>.supabase.co` | Staging Supabase -> API | Yes | Yes |
| `SUPABASE_SERVICE_ROLE_KEY` | Required | Secret | Service role / `sb_secret_...` key (NEVER `NEXT_PUBLIC_`) | Staging Supabase -> API | Yes | Yes |
| `SUPABASE_BUCKET` | Compatibility | Config | `logbook-uploads` | Staging Supabase -> Storage (private) | Yes | Yes |
| `SUPABASE_PRIVATE_BUCKET` | Required | Config | `logbook-private-uploads` | Staging Supabase -> Storage (private) | Yes | Yes |
| `SUPABASE_PDF_BUCKET` | Required | Config | `logbook-pdfs` | Staging Supabase -> Storage (private) | Yes | Vercel PDF routes |
| `UPSTASH_REDIS_REST_URL` | Opt Preview / Req Prod | Config | `https://...upstash.io` or blank | Upstash console (optional for Preview, fail-closed in non-preview Production) | Optional | Vercel only |
| `UPSTASH_REDIS_REST_TOKEN` | Opt Preview / Req Prod | Secret | Upstash REST token or blank | Upstash console | Optional | Vercel only |
| `CHROME_PATH` | Optional | Config | Executable path or blank | Leave blank (React-PDF upload flow does not require Chrome) | No | Vercel only |

---

## 4. Exact Staging Deployment Workflow (Steps 1–15)

1. **Create Supabase staging project**: Create `be-logbook-staging` in Supabase and note its Reference ID (`STAGING_SUPABASE_REF`).
2. **Obtain PostgreSQL URLs**: Copy Transaction Pooler URL (`:6543` + `?pgbouncer=true&connection_limit=5&pool_timeout=30&sslmode=require`) as `DATABASE_URL`, and Session/Direct URL (`:5432` + `?sslmode=require`) as `DIRECT_URL`.
3. **Create Storage buckets**: Manually create `logbook-uploads`, `logbook-private-uploads`, and `logbook-pdfs` with **Public bucket OFF**.
4. **Obtain Storage API credentials**: Copy `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`.
5. **Configure Firebase staging project**: Create a staging Firebase project (e.g., `be-logbook-staging`), enable **Email/Password** sign-in, copy the 6 Web SDK values (`NEXT_PUBLIC_FIREBASE_*`), and generate a Service Account JSON for `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, and `FIREBASE_PRIVATE_KEY`.
6. **Create Render staging service**: Create a new **Web Service** linked to branch `staging` (do not modify production's `main` service).
7. **Set Render build/start settings** (repository root `.`):
   - **Root Directory**: *(leave empty / `.`)*
   - **Build Command**: `npm ci && npx prisma generate && npm run api:build`
   - **Start Command**: `npm run api:start`
   - **Health Check Path**: `/health`
8. **Populate `.env.staging.render` & import into Render**: Replace all `REPLACE_WITH_*` placeholders locally in `.env.staging.render` (keep temporary URL placeholders until step 12 or set tentative Render/Vercel URLs), validate with `npm run env:validate:staging`, then use Render Dashboard -> **Environment -> Add from .env** (multiline `FIREBASE_PRIVATE_KEY` with `\n` escapes imports directly via `.env`).
9. **Create Vercel staging project**: Create a separate Vercel project connected to the repo (or Preview deployment for branch `staging`) without modifying production's Vercel project.
10. **Verify Vercel project settings** (matching root `vercel.json`):
    - **Framework Preset**: Next.js
    - **Root Directory**: `.` (repository root — do NOT set `apps/web`)
    - **Install Command**: `npm ci && npx prisma generate`
    - **Build Command**: `npm run build`
    - **Output Directory**: `apps/web/.next`
11. **Configure `.env.staging.vercel` in Vercel**:
    - **Important:** While Vercel Dashboard supports pasting `.env` contents into the **Key** field on new projects, complex multiline/escaped keys like `FIREBASE_PRIVATE_KEY` and strict **Preview vs Production** scoping are safest via Vercel CLI (`vercel env add <NAME> preview`) or individual Dashboard **Environment Variables** entries.
    - Note that in Vercel **Settings -> Environment Variables**, variables intended for branch `staging` on an existing project use the **Preview** scope (or all scopes on a dedicated staging-only Vercel project). `VERCEL_ENV` is injected by Vercel automatically (`preview` on previews, `production` on the project's production branch).
12. **Finalize cross-service URLs**: Once Render gives `https://<staging-api>.onrender.com` and Vercel gives `https://<staging-web>.vercel.app`:
    - Update `API_BASE_URL` on Vercel to the Render staging URL.
    - Update `NEXTAUTH_URL` and `ALLOWED_ORIGINS` on Vercel and `API_ALLOWED_ORIGINS` and `WEB_URL` on Render to the exact Vercel staging domain.
    - Add the Vercel staging hostname to **Firebase Console -> Authentication -> Settings -> Authorized domains**.
    - Re-run `npm run env:validate:staging` locally and redeploy both services so updated env vars take effect.
13. **Deploy staging**: Deploy Render (`staging` branch) and Vercel (`staging` branch).
14. **Run staging migrations & seed (never production)**:
    ```powershell
    # Load staging DB vars + STAGING_SUPABASE_REF + PRODUCTION_SUPABASE_REF first
    npm run db:deploy:staging
    npm run db:seed:staging
    ```
15. **Verify live staging**:
    - `GET https://<staging-api>.onrender.com/health` -> `200 {"status":"ok","service":"be-logbook-api"}`
    - Open Vercel staging URL, sign in as Staging Test HOD, create a guide/student test flow, upload a student photo (`group-members`), upload a PDF/document, and generate/download a final logbook PDF.
    - Confirm new rows/objects appear ONLY in the staging Supabase DB & staging Storage buckets.
