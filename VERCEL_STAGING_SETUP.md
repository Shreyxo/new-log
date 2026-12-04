# BE-LogBook — Vercel Staging Deployment Setup Guide

Complete setup guide for deploying the **`apps/web`** Next.js 14 App Router frontend to the dedicated **`be-logbook-staging-web`** Vercel project on branch **`staging`**, completely isolated from production.

- **Vercel Project**: `be-logbook-staging-web`
- **GitHub Branch**: `staging`
- **Staging Frontend URL**: `https://new-log-web-j5n9.vercel.app`
- **Firebase Staging Project**: `be-logbook-staging`
- **Supabase Staging Ref**: `qbuheynmymqfoitcllnc`
- **Render Staging API**: Pending (`API_BASE_URL=REPLACE_WITH_STAGING_RENDER_API_URL` until your Render staging service URL exists)

> **Codebase accuracy notes:** `apps/web/lib/backend-api.ts` proxies backend API calls server-side using `API_BASE_URL` and `API_INTERNAL_SECRET` (`NEXT_PUBLIC_API_URL` is only an optional fallback and is **not** needed when `API_BASE_URL` is configured). Outbound emails (`EMAIL_*`, `BREVO_*`, `SMTP_*`, `RESEND_API_KEY`) and `WEB_URL` run only in `apps/api` (Render) and must **not** be duplicated into Vercel.

---

## 1. Vercel Monorepo Build Configuration

Keep the existing root [`vercel.json`](file:///D:/be/vercel.json) untouched. It deploys **only** the Next.js frontend and never builds or starts `apps/api`:

| Vercel Setting | Exact Value | Why |
|---|---|---|
| **Framework Preset** | `Next.js` | Matches `apps/web` Next.js 14 |
| **Root Directory** | **`.` (Repository root)** | Root `vercel.json`, `prisma/schema.prisma`, `scripts/run-web.js`, and hoisted workspace `node_modules` live at the repo root *(Note: [`apps/web/next.config.mjs`](file:///D:/be/apps/web/next.config.mjs) sets `outputFileTracingRoot` to `../..`. Do not switch Root Directory to `apps/web` while root `vercel.json` is active, because `apps/web` does not contain `scripts/run-web.js` or `prisma/schema.prisma` directly.)* |
| **Install Command** | `npm ci && npx prisma generate` | Installs monorepo deps and generates `@prisma/client` from root `prisma/schema.prisma` |
| **Build Command** | `npm run build` | Executes `node scripts/run-web.js build` (`next build apps/web`) — does not run `apps/api` |
| **Output Directory** | `apps/web/.next` | Exact Next.js build output location |
| **Node.js Version** | `24.x` | Matches `.node-version`, `.nvmrc`, and `engines.node` |

---

## 2. Complete Vercel Environment Variable Reference

| Variable | Public / Secret | Req / Opt | Where to Obtain / Current Staging Value |
|---|---|---|---|
| `NODE_ENV` | Public Config | Auto (`production`) | Managed automatically by Vercel (`production`) |
| `DEPLOY_ENV` | Public Config | Required | `staging` |
| `API_BASE_URL` | Server Config | **Required** | Your **new Render staging API URL** (currently `REPLACE_WITH_STAGING_RENDER_API_URL`) |
| `API_INTERNAL_SECRET` | **Secret** (Server) | **Required (Shared)** | Same `>= 32`-char secret configured on Render Staging |
| `NEXTAUTH_URL` | Public Config | **Required** | `https://new-log-web-j5n9.vercel.app` |
| `ALLOWED_ORIGINS` | Public Config | **Required** | `https://new-log-web-j5n9.vercel.app` |
| `NEXTAUTH_SECRET` | **Secret** (Server) | **Required** | Unique staging random secret (`>= 32` chars) |
| `DISABLE_AUTH` | Config | Safety Guard | `false` *(ignored in `NODE_ENV=production`)* |
| `REQUIRE_EMAIL_VERIFICATION` | Config | Optional (`true`) | `true` *(matches Render Staging)* |
| `DATABASE_URL` | **Secret** (Server) | **Required (Shared)** | Staging Supabase `qbuheynmymqfoitcllnc` `:6543` transaction pooler (`?pgbouncer=true&connection_limit=5&pool_timeout=30&sslmode=require`) |
| `DIRECT_URL` | **Secret** (Server) | **Required (Shared)** | Staging Supabase `qbuheynmymqfoitcllnc` `:5432` direct URL (`?sslmode=require`) |
| `NEXT_PUBLIC_FIREBASE_API_KEY` | **Public** (Browser) | **Required** | Firebase Console (`be-logbook-staging`) -> Web App config |
| `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN` | **Public** (Browser) | **Required** | `be-logbook-staging.firebaseapp.com` |
| `NEXT_PUBLIC_FIREBASE_PROJECT_ID` | **Public** (Browser) | **Required** | `be-logbook-staging` |
| `NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET` | **Public** (Browser) | **Required** | `be-logbook-staging.firebasestorage.app` |
| `NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID` | **Public** (Browser) | **Required** | Firebase Console (`be-logbook-staging`) -> Web App config |
| `NEXT_PUBLIC_FIREBASE_APP_ID` | **Public** (Browser) | **Required** | Firebase Console (`be-logbook-staging`) -> Web App config |
| `FIREBASE_PROJECT_ID` | Server Config | **Required (Shared)** | `be-logbook-staging` *(must match `NEXT_PUBLIC_FIREBASE_PROJECT_ID`)* |
| `FIREBASE_CLIENT_EMAIL` | **Secret** (Server) | **Required (Shared)** | Service account email from `be-logbook-staging` |
| `FIREBASE_PRIVATE_KEY` | **Secret** (Server) | **Required (Shared)** | Service account PEM key from `be-logbook-staging` (`\n` escapes preserved) |
| `UPLOAD_PROVIDER` | Server Config | **Required (Shared)** | `supabase` |
| `SUPABASE_URL` | Server Config | **Required (Shared)** | `https://qbuheynmymqfoitcllnc.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | **Secret** (Server) | **Required (Shared)** | Staging Supabase secret key *(NEVER expose via `NEXT_PUBLIC_*`)* |
| `SUPABASE_BUCKET` | Server Config | Compatibility (Shared) | `logbook-uploads` *(private bucket)* |
| `SUPABASE_PRIVATE_BUCKET` | Server Config | **Required (Shared)** | `logbook-private-uploads` *(private bucket)* |
| `SUPABASE_PDF_BUCKET` | Server Config | **Required** | `logbook-pdfs` *(private bucket for PDF archives)* |
| `UPSTASH_REDIS_REST_URL` | Server Config | Optional (Preview) | Blank on Preview, or dedicated staging Upstash URL |
| `UPSTASH_REDIS_REST_TOKEN` | **Secret** (Server) | Optional (Preview) | Blank on Preview, or dedicated staging Upstash token |
| `CHROME_PATH` | Server Config | Optional | Blank *(primary PDF export uses client React-PDF upload -> Supabase)* |

---

## 3. Shared Variables (Must Match Render Staging)

- `API_INTERNAL_SECRET` *(exact match)*
- `DATABASE_URL` and `DIRECT_URL` *(same `qbuheynmymqfoitcllnc` staging DB)*
- `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_BUCKET`, `SUPABASE_PRIVATE_BUCKET`
- `FIREBASE_PROJECT_ID` (`be-logbook-staging`), `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`
- `REQUIRE_EMAIL_VERIFICATION` (`true`)
- Frontend origin `https://new-log-web-j5n9.vercel.app` (Vercel `NEXTAUTH_URL` / `ALLOWED_ORIGINS` matches Render `WEB_URL` / `API_ALLOWED_ORIGINS`)

---

## 4. Configuring Staging Branch, Domain & Importing Environment Variables

### Step A — Branch & Staging Domain in `be-logbook-staging-web`
1. In **Vercel Dashboard**, open project **`be-logbook-staging-web`** (do not modify your production Vercel project).
2. Under **Settings -> Git -> Production Branch** (or **Branch Domains**):
   - If **`be-logbook-staging-web` is a dedicated staging-only project**, set its **Production Branch** to `staging` (and target environment **Production** OR **All Environments** — **wait:** note that `apps/web/lib/rate-limit.ts` checks `VERCEL_ENV !== "preview"` and fails closed on sensitive auth rate limits if Upstash Redis is missing! Therefore, either:
     - **Option 1 (Recommended without Upstash):** Keep `staging` as a **Preview** branch on the Vercel project (for example Production Branch = `main` unused, Preview Branch = `staging` aliased to `new-log-web-j5n9.vercel.app`), and scope these env vars to **Preview** (`VERCEL_ENV=preview`), **OR**
     - **Option 2 (If `staging` is the project's Production Branch):** Provision a free staging Upstash Redis database and set `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN`, otherwise login/signup rate-limiting will fail closed (`503`/rate-limited)!).
3. Under **Settings -> Domains**, assign `new-log-web-j5n9.vercel.app` cleanly to the `staging` branch deployment.
4. In **Firebase Console (`be-logbook-staging`) -> Authentication -> Settings -> Authorized domains**, add `new-log-web-j5n9.vercel.app` and enable **Email/Password** sign-in.

### Step B — Render Staging API URL
1. Create your Render staging service per [`RENDER_STAGING_SETUP.md`](file:///D:/be/RENDER_STAGING_SETUP.md) and verify `GET https://<your-staging-api>.onrender.com/health` returns `200`.
2. Put that exact URL into `API_BASE_URL` inside `.env.staging.vercel` (never use the production Render URL).
3. Validate locally before importing:
   ```powershell
   npm run env:validate:vercel
   npm run env:validate:staging
   ```

### Step C — Importing `.env.staging.vercel` into Vercel
- **Dashboard method**:
  1. Open **Vercel -> `be-logbook-staging-web` -> Settings -> Environment Variables**.
  2. Select the target environment (`Preview` for Option 1 above, or `Production` for Option 2 with Upstash).
  3. Paste clean key/value lines or add variables individually. Verify `FIREBASE_PRIVATE_KEY` preserves escaped `\n` newlines (no extra surrounding quotes if pasting into a single value box — test both or use Vercel CLI below).
- **CLI method (Recommended for `FIREBASE_PRIVATE_KEY`)**:
  ```powershell
  npx vercel login
  npx vercel link   # select be-logbook-staging-web
  # Add secrets safely via stdin (specify preview or production matching Step A):
  npx vercel env add API_BASE_URL preview
  npx vercel env add FIREBASE_PRIVATE_KEY preview
  ```

---

## 5. Redeployment Rules After Variable Changes

- **Full rebuild + redeploy mandatory** if you change any `NEXT_PUBLIC_*` variable (`NEXT_PUBLIC_FIREBASE_*`), because Next.js inlines them at build time (`npm run build`).
- **Redeploy required** after changing server runtime variables (`API_BASE_URL`, `API_INTERNAL_SECRET`, `NEXTAUTH_*`, `ALLOWED_ORIGINS`, `DATABASE_URL`, `FIREBASE_*`, `SUPABASE_*`, `UPSTASH_*`).

---

## 6. Post-Deploy Verification Checklist

1. Deploy branch `staging` on `be-logbook-staging-web` and open `https://new-log-web-j5n9.vercel.app/login`.
2. Open Browser DevTools -> verify Firebase initializes against `be-logbook-staging` (`be-logbook-staging.firebaseapp.com`) with zero console errors.
3. Sign in with your seeded Staging Test HOD account (from `npm run db:seed:staging`) -> verify `/api/auth/firebase-session` returns `200` and sets the HTTP-only session cookie.
4. Test a backend-proxied API action (e.g. creating a guide or viewing schedule) -> confirm requests hit the staging Render API via `API_BASE_URL` and persist only in Supabase `qbuheynmymqfoitcllnc`.
5. Test private photo/document upload -> confirm upload lands in staging `logbook-private-uploads` and streams cleanly through `/api/files/[fileRef]`.
