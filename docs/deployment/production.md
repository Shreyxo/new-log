# Production Deployment Guide (Vercel Production + Render Production)

## 1. Pre-Deployment Security Requirements

1. **Rotate any previously exposed secrets** (performed by the project owner in Supabase, Render, and Vercel dashboards):
   - Supabase `DATABASE_URL` / `DIRECT_URL` password
   - `API_INTERNAL_SECRET`
   - `NEXTAUTH_SECRET`
   - `SUPABASE_SERVICE_ROLE_KEY` and SMTP/Brevo credentials if previously committed or shared
2. **Never set `DISABLE_AUTH=true` in production**:
   - Even if set accidentally, `apps/web/lib/auth-env.ts` blocks `DISABLE_AUTH` when `NODE_ENV=production`.
3. **Distributed Rate Limiting is mandatory in production**:
   - Vercel Serverless Functions run across isolated ephemeral instances; an in-memory `Map` does not enforce global brute-force protection across lambdas.
   - All sensitive authentication routes (`signup`, `login`, `passwordReset`, `resendVerification`, `syncEmailVerification`) call `rateLimit(..., { sensitive: true })`, which **fails closed** in production (`NODE_ENV=production` and `VERCEL_ENV !== "preview"`) if `UPSTASH_REDIS_REST_URL` or `UPSTASH_REDIS_REST_TOKEN` is missing or unreachable.

## 2. Production Environment Variables

### Render Production (`apps/api`, `render.yaml`)
- `NODE_ENV=production`
- `DATABASE_URL` & `DIRECT_URL` (Production Supabase only)
- `FIREBASE_PROJECT_ID=be-log-8f474`
- `FIREBASE_CLIENT_EMAIL` & `FIREBASE_PRIVATE_KEY` (from `be-log-8f474` Service Account; multiline or `\n`-escaped PEM)
- `API_INTERNAL_SECRET` (unique 64+ char random secret matching Vercel Production)
- `API_ALLOWED_ORIGINS=https://be-logbook.vercel.app`
- `WEB_URL=https://be-logbook.vercel.app`
- `REQUIRE_EMAIL_VERIFICATION=true`
- `UPLOAD_PROVIDER=supabase`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_BUCKET`, `SUPABASE_PRIVATE_BUCKET`, `SUPABASE_PDF_BUCKET`
- Email provider variables (`EMAIL_PROVIDER`, `EMAIL_FROM`, `BREVO_API_KEY` / SMTP / `RESEND_API_KEY`)

### Vercel Production (`apps/web`, `vercel.json`)
Scope strictly to **Production** in Vercel Environment Variables:
- `DATABASE_URL` & `DIRECT_URL` (Production Supabase only)
- `API_BASE_URL=https://<production-render-service>.onrender.com`
- `API_INTERNAL_SECRET` (exact match to Render Production)
- `NEXTAUTH_SECRET` (`openssl rand -base64 32`)
- `NEXTAUTH_URL=https://be-logbook.vercel.app`
- `ALLOWED_ORIGINS=https://be-logbook.vercel.app`
- `NEXT_PUBLIC_FIREBASE_API_KEY`, `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN`, `NEXT_PUBLIC_FIREBASE_PROJECT_ID`, `NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET`, `NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID`, `NEXT_PUBLIC_FIREBASE_APP_ID`
- `FIREBASE_PROJECT_ID=be-log-8f474`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`
- `UPSTASH_REDIS_REST_URL` & `UPSTASH_REDIS_REST_TOKEN` (**Required** — sensitive auth endpoints fail closed without Upstash)
- `UPLOAD_PROVIDER=supabase`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_BUCKET`, `SUPABASE_PRIVATE_BUCKET`, `SUPABASE_PDF_BUCKET`
- `PDF_BASE_URL=https://be-logbook.vercel.app`
- `REQUIRE_EMAIL_VERIFICATION=true`

## 3. Database Migration Procedure

Run migrations against production explicitly before or during release:

```bash
DATABASE_URL="<prod_pooler_url>" DIRECT_URL="<prod_direct_url>" npm run db:deploy
```

- `scripts/migrate-deploy.js` clears only idle (>2 min) Prisma advisory locks and exits **non-zero** if `prisma migrate deploy` fails.
- Never run `prisma migrate reset` or `prisma db push --force-reset`.

## 4. Firebase Console Production Checklist

- Project: `be-log-8f474`
- Sign-in provider: **Email/Password** enabled
- Authorized domains: `be-logbook.vercel.app`, `be-log-8f474.firebaseapp.com`, `be-log-8f474.web.app`
- Service Account IAM active for `FIREBASE_CLIENT_EMAIL`

## 5. Post-Deploy Verification

1. Verify Render `GET https://<prod-api>/health` returns HTTP `200`.
2. Verify `/signup` creates a Firebase user + PostgreSQL `STUDENT` row and blocks login until email verification succeeds.
3. Verify `/login` authenticates verified students, guides, and HODs, sets HTTP-only `__session`, and redirects to `/student`, `/guide`, or `/hod`.
4. Verify `/forgot-password` and `/reset-password` / `/auth/action` complete password resets and allow login with the updated password.
5. Verify `/login` rejects unverified student tokens and rejects `GUIDE`/`HOD` account linking for unverified Firebase accounts.
6. Verify logout clears both Firebase client state and `__session` / NextAuth cookies.
