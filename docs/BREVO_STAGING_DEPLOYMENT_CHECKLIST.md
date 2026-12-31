# BE-LogBook — Brevo Staging Deployment Checklist

**Prepared on branch `be-log-otp`** (checked out; identical tip to `main` at preparation time: `d5022e0`). Changes are in the working tree, **uncommitted and not pushed** — staging deploy awaits explicit approval. Production (`main` + production Render service) is untouched.

## Pre-deployment gates (all executed)

| # | Check | Result |
|---|---|---|
| 1 | Full working-tree diff reviewed (21 modified files + 3 new: `docs/BREVO_*.md` ×3 incl. this checklist's predecessors, `tests/brevo-email.test.ts`) | ✅ Scope is Brevo email only: config/transporter/wrappers (+web mirror), auth error strings, diagnose script, env examples, `render.yaml`, README, nodemailer dep removal, tests. No auth-flow, schema, or Firebase changes. |
| 2 | `git diff --check` | ✅ exit 0 (only LF→CRLF advisories) |
| 3 | Brevo tests | ✅ **23/23 passed** (`tests/brevo-email.test.ts`, mocked fetch) |
| 4 | Typecheck web + api | ✅ |
| 5 | Builds: API (`api:build`) + Web (`next build`, canary key in env) | ✅ |
| 6 | Lint | ✅ no warnings/errors |
| 7 | Frontend API-key isolation scan (repeat) | ✅ Canary key value, `api.brevo.com`, and `BREVO_API_KEY` identifier in **0 files** under `apps/web/.next/static` (168), `.next/server` (300), and anywhere in `.next`. API `dist` contains only the env-var name + Brevo URL (runtime lookup). |
| 8 | DB-free auth tests (email-config, role permissions) | ✅ 2 passed |
| 9 | DB-backed auth suites | ⏸ Still blocked locally (no test DB / `.env.test.local`) — run in CI/staging before production |
| 10 | `APP_ENV` staging behaviour (`NODE_ENV=production`) | ✅ Unit tests + **live sandbox probe**: `APP_ENV=staging` accepted (dropped, messageId returned); `APP_ENV=production` refuses sandbox with a clear error. Nothing was delivered by either probe. |
| 11 | `render.yaml` production settings | ✅ `NODE_ENV=production`, `APP_ENV=production` pinned for the production service; all secrets `sync: false` (names only) |
| 12 | Secrets in git | ✅ `git grep xkeysib` over tracked files: none. Untracked docs mention only the `xkeysib-` *prefix format*, no credential. `.env` git-ignored, values never printed. Local `.env` still holds legacy `SMTP_*` entries — ignored by code, delete locally at leisure. |
| 13 | Prisma migration required? | ✅ **No** — zero changes under `prisma/` |

## Commit readiness

- **Branch:** `be-log-otp` (local tip `d5022e0`, same as `main`; remote `origin/be-log-otp` exists but does **not** yet contain these changes).
- **State:** 21 modified files + untracked `docs/BREVO_EMAIL_INTEGRATION_REPORT.md`, `docs/BREVO_FIREBASE_AUTHENTICATION_AUDIT.md`, `docs/BREVO_PRE_DEPLOYMENT_AUDIT.md`, this checklist, `tests/brevo-email.test.ts`. All gates above pass; the tree is ready for a single commit, e.g. `feat(email): replace Gmail SMTP with Brevo Transactional API + production provider enforcement`.
- **Not done (pending explicit approval):** commit, push to `origin/be-log-otp`, any deployment. Nothing has been merged toward `main`/production.
- Note: `render.yaml`'s production service deploys branch `main` — the staging service (below) must explicitly deploy branch **`be-log-otp`**. That blueprint setting stays unchanged.

## Required Render environment variables — STAGING service

Create/select a separate staging service for `be-logbook-api` from branch `be-log-otp`, then set in the dashboard (values via dashboard only, never git):

| Key | Staging value | Why |
|---|---|---|
| `APP_ENV` | **`staging`** (override the blueprint's `production`) | Identifies staging on Render; enables sandbox validation + live-send tests while keeping brevo-api-only enforcement |
| `NODE_ENV` | `production` (from blueprint) | Normal for Render; safe because `APP_ENV` discriminates |
| `EMAIL_PROVIDER` | `brevo-api` | Required in deployed environments; `console`/`noop` are rejected |
| `BREVO_API_KEY` | staging Brevo v3 key (secret) | Sends via `POST /v3/smtp/email` |
| `BREVO_SENDER_EMAIL` | Brevo-verified sender (prefer domain w/ SPF+DKIM) | Mandatory; unverified senders are rejected by Brevo |
| `BREVO_SENDER_NAME` | `Digital BE Project Logbook` | Display name |
| `BREVO_SANDBOX` | `true` first, then `false` for live test | `true`=validate-only (dropped); `false`=real delivery to controlled inbox |
| `DATABASE_URL`, `DIRECT_URL` | staging DB / staging schema | Never production credentials on staging if avoidable |
| `API_INTERNAL_SECRET` | staging value, must match the staging web app | Web→API HMAC trust |
| `API_ALLOWED_ORIGINS` | staging web origin | CORS allow-list |
| `WEB_URL` | staging web URL | Link/base resolution |
| `REQUIRE_EMAIL_VERIFICATION`, `ALLOWED_EMAIL_DOMAIN` | as desired for staging (`ALLOWED_EMAIL_DOMAIN` may need clearing/adjusting so your controlled test inbox can register) | Auth rules |
| `NEXTAUTH_SECRET`, `SUPABASE_*`, Firebase Admin trio | staging values as already configured | Unchanged by this feature |

**Vercel (staging web):** deploy branch `be-log-otp` as the staging/preview deployment; set **no** `BREVO_*` variables there (remove if present); `NEXTAUTH_URL`=staging URL, `API_BASE_URL`/`API_SERVICE_URL`=staging Render URL.

## Staging deployment sequence (after approval to commit + push)

1. Commit on `be-log-otp`, push `origin/be-log-otp`. (Do not merge to `main`.)
2. Render staging service: branch `be-log-otp`, env per table above with `BREVO_SANDBOX=true`. Deploy API.
3. Sandbox probe: `npx tsx scripts/diagnose-email.ts <your-inbox>` → expect `SANDBOX ACCEPTED (not delivered)`. (Ignore `/v3/account` 403 for scoped keys — judge by the send.)
4. Live delivery: `BREVO_SANDBOX=false` → diagnose send to your controlled inbox → confirm arrival + Brevo transactional log shows delivered.
5. End-to-end: throwaway staging signup with the controlled inbox → OTP verify → login → wrong/reused OTP → 60s resend cooldown → forgot/reset. Clean up the throwaway user on staging DB.
6. Failure drill: blank `BREVO_API_KEY` on staging → deploy/restart → signup must fail cleanly (no account left, clear error), then restore. Proves no console/noop/SMTP fallback.
7. Run DB-backed test suite (`npm test` with staging `.env.test.local`) in CI or locally against a test schema.
8. Production remains untouched (`main`, `APP_ENV=production`, sandbox refused). Production rollout is a separate, later approval: set prod `BREVO_*` + verified sender, `BREVO_SANDBOX=false`, deploy from `main` after merge.

## Remaining blockers / notes

- **Approval gate:** commit + push + staging deploy not performed (awaiting explicit approval).
- **Live delivery unproven** until step 4 above (sandbox acceptance ≠ delivery). Current locally configured sender is a free-mail address — for staging/prod, prefer a domain sender with DKIM/SPF alignment.
- **DB-backed suites** not run locally (no test database available); required before production (step 7).
- Render build filter (`render.yaml` `buildFilter.paths`) includes `apps/api/**`, `prisma/**`, `package.json`, `package-lock.json`, `render.yaml` — this change touches those, so the staging service will rebuild on push. Web-only mirror changes ride along in the same commit.
- Rollback on staging: redeploy previous `be-log-otp` commit, or revert branch; production unaffected throughout.
