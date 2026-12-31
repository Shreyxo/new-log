# BE-LogBook — Brevo Pre-Deployment Security & Staging Readiness Audit

**Scope:** verification only. No source code was modified, nothing was deployed/committed/pushed, no production data was touched, Firebase/SMTP were not restored. Live Brevo contact was limited to one **sandbox (dropped) probe** — Brevo validated it and sent nothing.
**State audited:** Brevo integration as uncommitted working-tree changes on `main` (`d5022e0` + diff). Secret *values* are never reproduced in this report.

## Executive verdict

**Ready for staging, not yet ready for production.** The key-isolation design is sound (verified in source *and* in production build output), OTP behaviour is unchanged, and a live sandbox probe was accepted by Brevo. Production is blocked on environment/sender setup and one real-delivery test (Blockers B1–B4), not on code architecture.

---

## 1. API key security — PASS (with one structural debt, S3)

| Check | Result | Evidence |
|---|---|---|
| `BREVO_API_KEY` backend-only | ✅ | Read only in `getBrevoConfig()` (`apps/api/src/email/config.ts:125-131`, mirrored in web copy) and sent as the `api-key` header in `sendViaBrevoApi` (`apps/api/src/email/transporter.ts:94-100`). The only runtime that sends mail in production is `apps/api` on Render. |
| No `NEXT_PUBLIC_*` Brevo secret | ✅ | Grep over `apps/web` finds **zero** `NEXT_PUBLIC_BREVO*` references. The only `NEXT_PUBLIC_*` vars in the web app are the pre-existing Firebase web identifiers (`apps/web/lib/firebase.ts:5-10`) — untouched by this change. |
| No frontend code calls Brevo directly | ✅ | No file under `apps/web/app` or `apps/web/components` imports the email module (grep: zero importers outside `lib/email` itself). Auth UI calls server actions (`app/api/auth/*`, `lib/actions/auth.ts`) → API `/v1/auth/*`. |
| No secret in frontend bundles | ✅ | Web production build was run with a **canary** `BREVO_API_KEY` value in its environment, then scanned: canary value, `api.brevo.com`, and the `BREVO_API_KEY` identifier occur in **0 files** under `apps/web/.next/static` (168 files), `apps/web/.next/server` (300 files), and anywhere in `apps/web/.next`. In `apps/api/dist` (36 files) only the env-var *name* and the Brevo URL appear (2 files each) — normal runtime `process.env` lookup, no value is compiled in. |
| No credentials in logs | ✅ (one pre-existing PII note, S5) | Brevo success/error logs print status/code/provider/duration/**recipient domain only** (`transporter.ts:123-124,179-185`); `send-verification.ts:14,29-31` and `send-password-reset.ts` likewise log domain only. Tests assert the OTP and the key never appear in thrown errors or captured logs. `scripts/diagnose-email.ts` prints only that the key is configured (and its length — metadata, consider removing, S4). |
| No key in tracked files | ✅ | `git grep xkeysib` over tracked files: no matches. `.env` is git-ignored (`git check-ignore .env` passes) and untracked. `.env.example` files contain `BREVO_API_KEY=""`. `render.yaml` contains key *names* only (§2). |

### Why transporter files exist in both `apps/api` and `apps/web` (investigated)

The duplication is historical: `9e09840` introduced the email module in **both** workspaces when the web app still sent mail itself; the backend split later made `apps/api` the only production sender, but the web copy was never deleted. Today:

- `apps/web/lib/email/**` has **zero production importers** — proven by the bundle scan above (the Next.js build contains no trace of it) and by import grep. Only `tests/auth.test.ts` exercises it (`sendEmailWeb`, web email-provider assertions).
- It was updated in parity during the Brevo change so those tests keep meaning something.

**Findings:** (S3, medium/structural) the web copy has **no `import "server-only"` guard** — if a future change imports it from client code, Brevo code (though not the key value, which Next never inlines for non-`NEXT_PUBLIC` vars) would enter the client bundle. Recommend deleting the web copy (and repointing its 2 test imports at the API module, as `tests/auth.test.ts` already does for most email functions) or adding the `server-only` guard, as a follow-up before production. It is not a staging blocker given today's verified bundle contents.

## 2. Configuration — PASS with notes C1–C2

| Requirement | Verdict | Evidence |
|---|---|---|
| `BREVO_API_KEY` required | ✅ | `getBrevoConfig()` throws if empty (`config.ts:127-131`) *before* any network call (unit-tested). In production `emailProvider()` selects `brevo-api` even when unset (`config.ts:66-68`) so the failure is loud, never a fallback. |
| `BREVO_SENDER_EMAIL` required in live mode | ⚠️ Mostly — see C1 | `getSenderAddress()` (`config.ts:102-123`) throws if neither `BREVO_SENDER_EMAIL` nor legacy `EMAIL_FROM` is set, and validates `@` in the Brevo address. But strictly, `BREVO_SENDER_EMAIL` alone is **not** forced: a set `EMAIL_FROM` satisfies the sender requirement. Treat `BREVO_SENDER_EMAIL` as required operationally (set it explicitly in Render) — the fallback exists only for pre-Brevo deployments. |
| `BREVO_SENDER_NAME` validated | ⚠️ Minimal — see C2 | Trimmed, defaults to `Digital BE Project Logbook` or the `EMAIL_FROM` display name (`config.ts:111-112`). No character/length validation (it is sent as a JSON string to Brevo, which does its own validation/rejection). |
| `BREVO_SANDBOX` behaves correctly | ✅ | `true/1/yes` → payload gains `headers: {"X-Sib-Sandbox": "drop"}` (`transporter.ts:72`); result/log explicitly say not delivered. Live sandbox probe in §4 confirms Brevo accepts this shape. |
| Sandbox refused in production | ✅ | `getBrevoConfig()` throws when sandbox ∧ `NODE_ENV=production` (`config.ts:134-138`); `render.yaml` pins `NODE_ENV=production`. Caveat: the guard keys off `NODE_ENV`, so any environment that forgets to set it loses this protection — Render blueprint sets it. |
| Unknown providers cannot fall back to SMTP | ✅ | `emailProvider()` throws on any non-empty unknown value (`config.ts:54-60`); `gmail`, `smtp`, `resend` are configuration errors (unit-tested). Grep finds **no** `nodemailer`/`SMTP_*`/`sendViaGmail` references left in `apps/api/src`, `apps/web/lib`, or `scripts`. The only `nodemailer` left anywhere is a transitive optional peer of `next-auth` in the lockfile (not imported by app code). |
| `render.yaml` has no secret values | ✅ | All 21 env entries are either `NODE_ENV=production` or `sync: false` placeholders (`render.yaml:19-59`), including the four `BREVO_*` keys (`:42-49`). |

**C1 (minor):** set `BREVO_SENDER_EMAIL` explicitly in every environment; do not rely on the `EMAIL_FROM` fallback.
**C2 (minor):** `BREVO_SENDER_NAME` is unvalidated beyond trim/default — keep it a plain display name (no quotes/line breaks) in Render.
**C3 (medium, operational):** explicitly setting `EMAIL_PROVIDER=console` or `noop` is honoured even in production (`config.ts:48-50`): `console` would print OTPs to Render logs and deliver nothing; `noop` would silently discard mail while signup succeeds. This is pre-existing provider design, not Brevo-specific, and was **not** changed in this audit (read-only). Staging/production must set `EMAIL_PROVIDER=brevo-api`; recommended follow-up fix: refuse `console`/`noop` when `NODE_ENV=production` (except under test).

## 3. OTP behaviour — PASS (unchanged code paths, re-verified)

Registration (`apps/api/src/modules/auth.ts:290-309` signup send) and forgot-password (`:665-683`) verified against `apps/api/src/tokens.ts` and `modules/auth.ts`:

- **Generation:** `crypto.randomInt` 6-digit, zero-padded (`tokens.ts:20-22`). ✅
- **Hashing/storage:** SHA-256 over `purpose:userId:otp`, purpose-separated (`SIGNUP`/`RESET`); only hashes persisted; `timingSafeEqual` compare (`tokens.ts:24-47`). ✅
- **Expiry:** 10 minutes; expired tokens are consumed on use. ✅
- **Single-use:** transactional `updateMany({usedAt:null})` consumption in verify/reset; reuse rejected. ✅
- **Attempt limits:** 5 attempts then the token is burned (`OTP_MAX_ATTEMPTS`, `tokens.ts:15`); per-email rate buckets around signup/verify/resend/login/reset. ✅
- **Resend cooldown:** 60s (`OTP_RESEND_COOLDOWN_MS`) enforced in resend (`modules/auth.ts:503`) and forgot-password (`:620`), plus 5 reset codes/account/day (`PASSWORD_RESET_DAILY_LIMIT`, `:640`). ✅
- **Generic responses:** resend and forgot-password return identical responses for unknown/inactive/already-verified accounts (`:480-486`, `:609-641`); forgot-password swallows non-configuration send failures behind the generic message while missing Brevo *configuration* surfaces as `EMAIL_FAILED` (`:665-683`, `isMissingEmailConfigError`). ✅
- **Brevo failure handling:** signup rolls back user+token+audit on send failure (`:290-309`, no orphan account); resend deletes the just-created token; timeouts/4xx/5xx throw from the transporter with no fallback transport. ✅
- **Acceptance ≠ delivery:** result type distinguishes `accepted` from `sandbox`; sandbox logs state "no email was delivered" (`transporter.ts:177-186`). ⚠️ One wording flaw (S4): the wrappers log `Verification OTP email sent: …` (`send-verification.ts:29-31`, mirrored reset helper) on mere API acceptance, including sandbox. Log-only inaccuracy — recommend rewording to "accepted" in the follow-up fix batch.

## 4. Testing — executed this audit

| Gate | Result |
|---|---|
| Existing Brevo tests (`tests/brevo-email.test.ts`, mocked `fetch`) | ✅ **11/11 passed** |
| Database-free auth tests (`tests/auth.test.ts`: email-config + role-permission cases) | ✅ **2 passed** (file-level failure only in `afterAll` DB cleanup against the intentionally fake test DB) |
| Database-dependent auth tests (OTP lifecycle, login/NextAuth, reset) | ⏸ **Not run — blocked:** no test database available (`TEST_DATABASE_URL`/`TEST_DIRECT_URL` unset, no `.env.test.local`; standard `vitest` config refuses to start). Run with `.env.test.local` before production (B4). No production data was touched. |
| Typecheck web + api (`npm run typecheck`) | ✅ pass |
| API build (`npm run api:build`) | ✅ pass |
| Web production build (with canary `BREVO_API_KEY`) | ✅ pass; bundle scan in §1 |
| Lint (`npm run lint`) | ✅ no warnings/errors |
| **Live Brevo sandbox probe** (real local key, `BREVO_SANDBOX=true`, dropped recipient — nothing delivered) | ✅ **Brevo accepted (201 + messageId); sender passed validation.** Two caveats: (i) this proves key+payload+sender *validation*, not delivery; (ii) `GET /v3/account` returned **403** while the send endpoint accepted — the key appears scoped to transactional sending, so `verifyBrevoHealth()`/`diagnose-email` step "[5] key check" can report failure for a perfectly send-capable key. Judge staging readiness by the sandbox *send*, not the account probe (S4). |

## 5. Staging readiness

### Exact Render instructions (staging service, or a staging env group on the API service)

In Render → the `be-logbook-api` service → **Environment**, set:

| Key | Staging value |
|---|---|
| `EMAIL_PROVIDER` | `brevo-api` (never `console`/`noop`/`gmail`/`smtp` — see C3) |
| `BREVO_API_KEY` | staging Brevo v3 API key (secret; via dashboard only, never in git) |
| `BREVO_SENDER_EMAIL` | a sender **verified in Brevo → Senders & IP** (prefer your own domain with SPF/DKIM over a free-mail address) |
| `BREVO_SENDER_NAME` | `Digital BE Project Logbook` |
| `BREVO_SANDBOX` | `true` for the first check, then `false` for the delivery test below |
| `NODE_ENV` | `production` (already set by `render.yaml` — required for the sandbox-in-production refusal) |

All other existing vars stay as-is. The blueprint (`render.yaml:42-49`) already declares the four `BREVO_*` keys as `sync: false`, so no blueprint change is needed; values entered in the dashboard persist across deploys. Frontend (Vercel) needs **no Brevo variables at all** — if a `BREVO_API_KEY` exists there, remove it. Deploy order: API first, then smoke-test; the web app is unchanged by this feature. Local `.env` still contains legacy `SMTP_*` entries — the code ignores them, but delete them locally to avoid confusion (the file is git-ignored; nothing to commit).

### Database migration

**None necessary.** `git diff` shows zero changes under `prisma/`; OTP tokens continue to use the existing `EmailVerificationToken`/`PasswordResetToken` tables. Render's start command runs no migrations, and none should be introduced for this.

### Testing actual delivery (controlled recipient)

1. **Sandbox validation first:** with `BREVO_SANDBOX=true` on staging, run `npx tsx scripts/diagnose-email.ts <your-inbox>` — expect `SANDBOX ACCEPTED (not delivered)` with a messageId. Ignore a 403 from the `/v3/account` step for scoped keys (see §4).
2. **Real delivery:** set `BREVO_SANDBOX=false`, re-run the diagnose send to an inbox **you control** (never a student's). Confirm arrival (check spam/promotions), then open Brevo → Transactional → Logs and confirm the message shows delivered (not just accepted), with no bounce/complaint.
3. **End-to-end OTP on staging:** register a throwaway student with that same controlled inbox (mind `ALLOWED_EMAIL_DOMAIN` if set on staging — either use an allowed-domain address you own or temporarily clear the variable on staging only). Verify the OTP arrives within the 10-minute window; test wrong code, reuse after success, resend before 60s (must refuse), and the forgot-password flow. Delete the throwaway staging user afterwards.
4. **Failure drill:** temporarily blank `BREVO_API_KEY` on staging → signup must fail cleanly with no account left behind and a generic user-facing error; restore the key immediately after. (This also proves there is no SMTP/console fallback.)
5. **Production gate:** repeat steps 2–3 against the production service/sender with `BREVO_SANDBOX=false`, watch Brevo logs + Render logs (`[EMAIL_BREVO] accepted…` / `[EMAIL_BREVO_API_ERROR] status=… code=…`) for the first cohort.

## Deployment blockers & follow-ups

**Blockers before production (not for staging):**

- **B1 — Render env unset:** `BREVO_API_KEY`/`BREVO_SENDER_EMAIL`/`EMAIL_PROVIDER=brevo-api` must be set in the dashboard; today the repo only declares key names. Deploying without them breaks OTP signup by design (loud failure, no fallback).
- **B2 — Real delivery unproven:** only sandbox acceptance is verified. Complete §5 step 2 (controlled inbox, `BREVO_SANDBOX=false`, Brevo log shows delivered) with a properly sender-verified/domain-aligned address — the locally configured sender is a free-mail address, whose real-world deliverability (SPF alignment/reputation) is not established.
- **B3 — Provider misconfiguration footgun (C3):** `EMAIL_PROVIDER=console|noop` in production would silently break OTP delivery. Mitigation is procedural for staging (set `brevo-api`, verify via diagnose); code guard recommended before prod.
- **B4 — DB-backed auth suite not yet run:** OTP lifecycle/login/reset cases must pass under `npm test` with a dedicated test DB/`.env.test.local` before production.

**Follow-ups (non-blocking, reported-not-fixed per read-only scope):**

- **S3:** delete `apps/web/lib/email/**` duplicate or add `server-only` guard (see §1).
- **S4:** `send-verification`/`send-password-reset` logs say "email sent" on mere acceptance (incl. sandbox) — reword to "accepted"; `verifyBrevoHealth` `/v3/account` probe misreports scoped keys — prefer a sandbox-send probe in diagnostics; drop key-length printing in `diagnose-email.ts`.
- **S5 (pre-existing):** signup-failure log line includes the full email address (`modules/auth.ts:299`) — domain-only logging would match the rest of the email code.
- **C1/C2:** treat `BREVO_SENDER_EMAIL` as mandatory operationally despite the `EMAIL_FROM` fallback; keep `BREVO_SENDER_NAME` a plain display name.

*End of audit. No source was modified; the only artefacts written are build outputs (git-ignored) and this report.*
