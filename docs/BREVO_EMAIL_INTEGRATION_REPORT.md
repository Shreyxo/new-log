# BE-LogBook — Brevo Email Integration Report

**Change:** Gmail SMTP delivery replaced with Brevo Transactional Email API over HTTPS.
**Scope kept intact:** NextAuth Credentials, bcryptjs, 6-digit OTP verification + forgot-password/reset, HMAC web→API trust, STUDENT/GUIDE/HOD authorization, Prisma schema (0 migrations), raw `node:http` server (no Fastify), frontend auth pages. **Firebase was not restored or altered.**

## Proposed changes (reported before implementation, then implemented as below)

| Area | Change |
|---|---|
| `apps/api/src/email/config.ts` | Gmail/SMTP config → Brevo config (`getBrevoConfig`, `isBrevoSandbox`, sender resolution) |
| `apps/api/src/email/transporter.ts` | Delete Nodemailer/Gmail transport; add recovered `sendViaBrevoApi` + `buildBrevoPayload` + `BrevoApiError` + `verifyBrevoHealth` |
| `apps/web/lib/email/**` | Mirror of the API email module (pre-existing duplicate), kept in parity |
| `apps/api/src/modules/auth.ts` | User-facing email error mapping: Gmail/SMTP strings → Brevo configuration/provider strings |
| `scripts/diagnose-email.ts` | Brevo-only diagnostics (was stale: read removed SMTP config shape, printed a key prefix) |
| `.env.example`, `apps/api/.env.example`, `render.yaml` | `BREVO_*` vars replace `SMTP_*`/`RESEND_API_KEY` |
| `apps/api/package.json`, `apps/web/package.json`, lockfile | Remove direct `nodemailer` + `@types/nodemailer` dependencies |
| `tests/auth.test.ts`, `tests/brevo-email.test.ts` | Updated PART 3 email-config test; new Brevo transport unit suite |
| `README.md` | Email section updated from Resend/SMTP to Brevo |

**Potential regressions identified up front:** (1) any deploy still setting `EMAIL_PROVIDER=gmail|smtp|resend` now fails loudly instead of silently using SMTP — intended, but envs must migrate; (2) production without `BREVO_API_KEY`/verified sender now fails signups (with rollback, no orphan account) instead of mailing via Gmail; (3) `BREVO_SANDBOX=true` in production is refused so OTPs can never be silently dropped there; (4) Brevo rejects unverified senders (400) — sender verification is a hard launch prerequisite.

## Files changed

```
.env.example                                   apps/api/src/email/transporter.ts
apps/api/.env.example                          apps/api/src/email/index.ts
apps/api/package.json (-nodemailer,@types)     apps/api/src/modules/auth.ts (error strings)
apps/api/src/email/config.ts                   apps/api/src/modules/notifications.ts (comment)
apps/web/lib/email/{config,transporter,index}.ts  (parity mirror)
apps/web/package.json (-nodemailer,@types)     package-lock.json (direct deps only)
render.yaml                                    scripts/diagnose-email.ts
tests/auth.test.ts                             tests/brevo-email.test.ts (new)
README.md                                      docs/BREVO_EMAIL_INTEGRATION_REPORT.md (this file)
```

Unchanged by design: `apps/api/src/server.ts`, all auth UI components, `prisma/**`, NextAuth config, Firebase code.

## Historical code recovered (Phase 1)

From `9e09840` (still present at `011b7af`, removed by `3665470`):

- `sendViaBrevoApi` core: `fetch` POST `https://api.brevo.com/v3/smtp/email`, `api-key` header, `{sender, to[], subject, textContent, htmlContent}` payload, 15s `AbortController` timeout, Brevo `messageId` on 201. No SDK was ever used; none added.
- Provider-detection idea from `config.ts` (`getBrevoApiConfig`), **simplified**: the historical SMTP/Resend branches were *not* restored (no SMTP dependency allowed); unknown providers now throw.
- `scripts/diagnose-email.ts` `/v3/account` probe idea, rewritten without the old key-prefix logging.

Improvements over the historical version: payload is a pure exported `buildBrevoPayload()` (unit-testable), errors are typed `BrevoApiError` (status/code, message sanitized — no OTP/key/body in logs or exceptions), sandbox support (below), and legacy `EMAIL_FROM` sender parsing retained as fallback.

## Environment variables

| Variable | Required | Notes |
|---|---|---|
| `BREVO_API_KEY` | Yes (real delivery) | Brevo v3 transactional API key (starts `xkeysib-`). Server-side only (Render). |
| `BREVO_SENDER_EMAIL` | Yes | Must be a **verified sender/domain** in Brevo → Senders & IP, else Brevo rejects (400). |
| `BREVO_SENDER_NAME` | No | Defaults to `Digital BE Project Logbook` (or the `EMAIL_FROM` display name). |
| `BREVO_SANDBOX` | No (`false` default) | `true` adds payload header `X-Sib-Sandbox: drop`: Brevo validates the request, returns 201 + messageId, but **sends nothing and logs nothing**. Refused when `NODE_ENV=production`. |
| `EMAIL_PROVIDER` | `brevo-api` in prod | Allowed: `brevo-api`/`brevo`, `console` (dev only), `noop` (tests). Unset + key present → brevo-api; unset in prod → brevo-api (fails loudly if unconfigured); unset in dev without key → console. `gmail`/`smtp`/`resend` are now configuration errors — **no silent fallback exists**. |
| `EMAIL_FROM` | Legacy fallback | Honoured as sender only if `BREVO_SENDER_EMAIL` is unset. |

`render.yaml` now declares `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, `BREVO_SENDER_NAME`, `BREVO_SANDBOX` (all `sync: false`) and no longer declares `SMTP_*`/`RESEND_API_KEY`. **These values must be set in the Render dashboard before deploying this change** — the blueprint alone does not create secrets.

## How delivery works now

`sendEmail()` (`apps/api/src/email/transporter.ts`) — unchanged interface for all callers (signup OTP, resend OTP, forgot-password OTP, notification mail):

- `noop` → discarded (tests). `console` → printed server-side (local dev only; production can never resolve to it).
- `brevo-api` → `POST https://api.brevo.com/v3/smtp/email` via native `fetch`, sender from `getBrevoConfig()`, existing templates unchanged (subject/text/HTML OTP mails in `email/templates.ts`).
- Result: `{ provider: "brevo-api", messageId, sandbox, accepted: true }`. **Acceptance ≠ delivery**: Brevo 201 means the send request was accepted/queued; sandbox results carry `sandbox: true` and are logged as *"no email was delivered"*. Delivery truth lives in Brevo's transactional logs (and, in sandbox, nowhere by design).
- Failures (non-2xx, timeout, network, missing config) throw; there is no fallback transport. Existing caller behaviour is preserved: signup rolls back the new account on send failure; resend deletes the just-created token; forgot-password stays enumeration-safe (generic response) except missing server configuration, which surfaces `EMAIL_FAILED`.

## OTP security verification (Phase 2/4 — reviewed, preserved)

| Control | Location | Status |
|---|---|---|
| Generation | `apps/api/src/tokens.ts:20-22` `crypto.randomInt` | ✅ cryptographically secure |
| Storage | SHA-256 `hashOtp(userId, purpose, otp)`, purpose-separated (`SIGNUP` vs `RESET`), timing-safe compare | ✅ plaintext OTP never stored |
| Expiry | 10 min (`OTP_TTL_MS`), expired tokens consumed | ✅ |
| Single-use | Transactional `updateMany(usedAt:null)` consumption; reuse rejected | ✅ |
| Attempt cap | 5 attempts (`OTP_MAX_ATTEMPTS`), then token burned | ✅ (also bounds the small 6-digit space online) |
| Resend cooldown | 60s (`OTP_RESEND_COOLDOWN_MS`) + per-email rate buckets | ✅ |
| Forgot-password limits | 60s cooldown, max 5 codes/account/day, generic response for unknown/inactive emails | ✅ enumeration-safe |
| Session invalidation on reset | `tokenVersion++` → NextAuth JWT callback invalidates old sessions | ✅ unchanged |
| Logs | Brevo errors/results log status/code/provider/domain only; no OTP, password, API key, or body in any new log line. `sendVerificationEmail`/`sendPasswordResetEmail` already logged domain only | ✅ (one pre-existing exception below) |
| HMAC web→API | `apps/api/src/auth.ts` / `apps/web/lib/backend-api.ts` untouched | ✅ |

Known pre-existing limitations (documented, not changed — minimum-correction rule):

- **Console provider prints the full mail (incl. OTP) to the server console.** It is dev-only by construction (production always resolves `brevo-api` and throws if unconfigured), and the existing test suite depends on it. Never enable it on a shared/production host.
- **Rate-limit buckets are in-memory per process** (`modules/auth.ts` `backendAuthBuckets`, plus Upstash-backed web limiter) — they reset on restart and don't span replicas. Pre-existing; unchanged.
- OTP entropy is 6 digits; safety rests on the 5-attempt cap + expiry + rate limits above, which were verified intact. No token tables or migrations were added.

## Firebase security review (Phase 6 — documented only, not changed)

No Firebase code was modified by this change. Separately noted for a future, dedicated hardening task:

1. **Leftover `__session` logout problem (live bug):** logout (`apps/web/components/app/app-header.tsx:22-29`) calls only NextAuth `signOut`. It does not clear the Firebase `__session` cookie nor call Firebase client `signOut`, while `getCurrentUser()` (`apps/web/lib/permissions.ts:44-50`) falls back to the Firebase session — so a user with a `__session` cookie can appear logged-in again after "signing out". Fix (future task): triple logout as previously implemented in `adbf142`.
2. **Firebase session exchange dependencies:** `POST/DELETE /api/auth/firebase-session` depends on `apps/web/lib/firebase-admin.ts` + `FIREBASE_*` Admin env vars, and on `lib/firebase.ts` client sync helpers that currently have **no importers** (dormant). The API-side fallback `readFirebaseIdentity()` (`apps/api/src/auth.ts:57-106`) likewise only fires when a `__session` cookie or Firebase ID token is presented. Removing any of these blindly would change `getCurrentUser()` fallback behaviour; removal, if desired, should be its own change with tests.
3. **Hard-coded secret fallbacks:** a literal fallback `API_INTERNAL_SECRET` exists in both `apps/api/src/auth.ts:8-11` and `apps/web/lib/backend-api.ts:17-20` (same value, two files), plus a dev fallback `NEXTAUTH_SECRET` in `apps/web/lib/auth.ts:14` / `apps/web/middleware.ts:25`, and hard-coded Firebase web-config fallbacks in `apps/web/lib/firebase.ts:4-11`. Values are intentionally not reproduced here. Rotating/removing these is a separate security task; this email change did not touch them.

## Test results (Phase 7)

Local environment has **no `BREVO_API_KEY`** and **no test database** (`TEST_DATABASE_URL`/`TEST_DIRECT_URL` unset, no `.env.test.local`), which bounds what could be executed here. Results, honestly mapped to the requested list:

| # | Test | Result |
|---|---|---|
| 1 | Brevo sandbox email request | ✅ Unit: payload carries `X-Sib-Sandbox: drop`; mocked-fetch sandbox send returns `sandbox:true` and is logged "no email was delivered" (`tests/brevo-email.test.ts`). Live sandbox call **blocked** — no Brevo key locally. |
| 2 | Actual verification OTP email | ✅ Unit: `sendVerificationEmail` content (subject/text/HTML with OTP) verified in the captured Brevo payload. Live send **blocked** (no key/verified sender). |
| 3–8 | OTP validation, wrong/expired/reuse rejection, resend cooldown, forgot-password email, password reset | ⏸ **Not run locally** — these live in `tests/auth.test.ts` PART 1–2 and require the dedicated test DB (`vitest.config.ts` refuses to start without it; verified: startup error "Missing TEST_DATABASE_URL/TEST_DIRECT_URL"). Code paths unchanged except the transport behind the existing `noop` mock. Must be re-run where `.env.test.local` exists. |
| 9–10 | Existing login / NextAuth session | ⏸ Same DB block as above (PART 3 login cases are DB-backed). NextAuth/bcrypt code untouched. |
| 11 | STUDENT/GUIDE/HOD permissions | ✅ The pure permission test in `auth.test.ts` ("enforces role-based route permissions…") **passed** (run DB-free via a temporary config; see note). |
| 12 | (see 11) | — |
| 13 | Brevo API failure handling | ✅ Unit: 401 → typed `BrevoApiError{status,code}`, no OTP/key in error or logs; AbortError → timeout error; missing key → throws before any fetch; unknown `EMAIL_PROVIDER=gmail/smtp` → throws; sandbox-in-production → throws. |
| 14 | Backend/frontend regression suites | Partial: `tests/brevo-email.test.ts` **11/11 passed**; `auth.test.ts` email-config test (rewritten PART 3) **passed**; full DB suites **blocked** as above. `npm run typecheck` (web **and** api) ✅, `npm run api:build` ✅, `npm run lint` ✅ (no warnings). |

Note on method: DB-free tests were run with a temporary Vitest config (no global DB setup), deleted afterwards. In the standard run (`npm test` with `.env.test.local`), `auth.test.ts`'s `afterAll` DB cleanup applies as before.

## Remaining limitations

1. **No live Brevo verification yet:** key validity, sender verification, SPF/DKIM, and inbox delivery are unproven until staging steps below are done. Acceptance (201) is not delivery.
2. **Sandbox ≠ usable OTP flow:** with `BREVO_SANDBOX=true`, signup "succeeds" at the API level but no OTP arrives (by Brevo design). Use sandbox only to validate request shape; use `false` + your own inbox for a real OTP test. Production refuses sandbox outright.
3. **Duplicate email module:** `apps/web/lib/email/**` mirrors `apps/api/src/email/**` (pre-existing). Both were updated identically; long-term there should be one source of truth.
4. **`nodemailer` still exists in the lockfile as a transitive optional peer of `next-auth`** (`npm ls nodemailer` → `next-auth → nodemailer`). It is no longer a direct dependency and nothing in app source imports it; removing the transitive copy would need override/lockfile surgery disproportionate to the risk.
5. **No delivery/bounce bookkeeping:** as before, observability is Brevo's dashboard + server logs (status/code/domain). There is no `EmailDeliveryLog` model.
6. **Historical docs** (`SYSTEM_DESIGN.md`, old audit reports) still describe Resend/Gmail — left untouched as historical records; `README.md` was updated.

## Final staging hardening (B3 + S4)

### B3 — Production provider enforcement

Deployment identity is now explicit via `APP_ENV` (or `ENVIRONMENT`), falling back to `NODE_ENV`: `appEnvironment()` in `apps/api/src/email/config.ts` (mirrored in `apps/web/lib/email/config.ts`).

- **How Render identifies deployments today:** `render.yaml` pins `NODE_ENV=production` on the single production service, and now also `APP_ENV=production`. A staging service also runs `NODE_ENV=production` on Render, so it must set **`APP_ENV=staging`** in its dashboard to be treated as staging. With `APP_ENV` unset, `NODE_ENV=production` is treated as production (safe default for the existing production service).
- **Production (`APP_ENV=production`, or unset + `NODE_ENV=production`):** `EMAIL_PROVIDER` must resolve to `brevo-api` (alias `brevo` accepted); `console`/`noop` throw (`EMAIL_PROVIDER=… is not allowed in production`), unknown values throw; `BREVO_API_KEY` mandatory; `BREVO_SENDER_EMAIL` mandatory with **no `EMAIL_FROM` fallback**; `BREVO_SANDBOX=true` is refused regardless of `NODE_ENV`. Missing configuration fails at send time with a clear error naming the variable — never a silent drop or fallback.
- **Staging (`APP_ENV=staging`):** same brevo-api-only enforcement, but sandbox is allowed (`BREVO_SANDBOX=true` for validation, `=false` for the controlled live-send test) — legitimate staging tests are not blocked by `NODE_ENV=production`.
- **Development/test:** `console`/`noop` preserved; unset provider falls back to `console` when no Brevo key is set, exactly as before.
- `render.yaml` declares `APP_ENV=production` for the production service; staging services override it to `staging` in the dashboard. `.env.example` files document the variable.

### S4 — Acceptance-vs-delivery logging

- Transporter success/sandbox logs and both OTP wrappers (`send-verification.ts`, `send-password-reset.ts`, API + web mirror) now say **"Brevo accepted email request"** (with `sandbox=` flag) instead of "email sent"/"accepted the request". Sandbox logs keep the explicit `no email was delivered` warning. Delivery (or bounce) is observable only in Brevo's transactional logs.
- Notification dispatch (`modules/notifications.ts`) had no success-claiming log; unchanged.
- User-facing generic copy ("…a 6-digit code has been sent") is intentionally unchanged: it is enumeration-safe end-user wording, not a delivery claim in logs.
- No log line includes OTPs, API keys, bodies, or tokens (asserted by tests).

### Hardening test results

- `tests/brevo-email.test.ts`: **23/23 passed** (12 new cases: production rejects `console`, `noop`, unknown providers, missing key, missing sender despite `EMAIL_FROM`, sandbox under `APP_ENV=production`; valid production config accepted; `NODE_ENV=production` without `APP_ENV` treated as production; staging sandbox + live config allowed; development `console`/`noop` preserved; acceptance logged without "sent"/"delivered" claims and without OTPs).
- DB-free `tests/auth.test.ts` cases (email config, role permissions): **2 passed** (only failure is the suite's `afterAll` DB cleanup against the intentionally fake test DB).
- `npm run typecheck` (web + api) ✅ · `npm run api:build` ✅ · `npm run build` (web) ✅ · `npm run lint` ✅. DB-backed suites remain blocked locally (no test DB), unchanged from before.
- Not deployed, committed, or pushed.

## Staging deployment instructions (no production deploy performed)

1. **Brevo account:** create/confirm the account; verify the sender (Senders & IP) — ideally a domain with SPF/DKIM aligned. Generate a v3 API key (SMTP & API → API Keys). Use a *staging* key/sender if available.
2. **Render (staging service or env override):** set `APP_ENV=staging` (required — staging runs `NODE_ENV=production` like prod; without it the sandbox refusal would block staging tests), `EMAIL_PROVIDER=brevo-api`, `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, `BREVO_SENDER_NAME`, `BREVO_SANDBOX=true` initially; remove/ignore any legacy `SMTP_*`/`RESEND_API_KEY`. Redeploy API only (frontend unchanged; `render.yaml` already declares the new vars, with `APP_ENV=production` for the production service — override it on staging).
3. **Validate the integration (sandbox):** `npx tsx scripts/diagnose-email.ts you@example.com` with sandbox on → expect "SANDBOX ACCEPTED (not delivered)". Also run `npm test` in an environment with `.env.test.local` (full auth suite, incl. OTP cases 3–10 above).
4. **Validate real delivery:** set `BREVO_SANDBOX=false` on staging, send the diagnose test and a real student signup OTP to an inbox you own; confirm arrival, then check Brevo transactional logs for acceptance/delivery/bounce status.
5. **Auth regression on staging:** signup → OTP verify → login (NextAuth), wrong/expired/reused OTP, resend cooldown, forgot/reset, GUIDE/HOD login, role-gated pages.
6. **Production (later, separate approval):** set the same vars with `BREVO_SANDBOX=false`, verified production sender, deploy API, smoke-test one signup + one reset to a controlled inbox, watch Brevo + Render logs. Rollback = redeploy previous commit (previous Gmail code path no longer exists in this tree) or point `EMAIL_PROVIDER` back only together with a code rollback — do not expect `gmail`/`smtp` values to work.
