# BE-LogBook — Authentication & Email System Audit (Firebase + Brevo)

- **Type:** READ-ONLY audit. No source code, schema, dependencies, env vars, or Git history were modified. No production data was accessed. No secrets are reproduced in this report (variable *names* only).
- **Branch audited:** `main` @ `d5022e0` (`fix: render.yaml env vars for Gmail SMTP and Supabase`), working tree clean at audit time.
- **Scope inspected:** `apps/web/**`, `apps/api/**`, `prisma/schema.prisma` + migrations, `package.json` (root/web/api), `.env.example` files, `render.yaml`, `vercel.json` (root + `apps/web/vercel.json`), `scripts/diagnose-email.ts`, `tests/auth.test.ts`, and full Git history (`git log --all`, `git log -S`, `git show`).

> **Correction to the assumed backend stack:** the API is **not Fastify**. It is a raw Node `http` server (`createServer`, `apps/api/src/server.ts:1186`), with no `fastify` dependency in `apps/api/package.json`. All "backend route" work below means adding routes to that hand-rolled router in `apps/api/src/server.ts`.

---

## A. Current architecture (how authentication actually works today)

### A1. Topology

```
Browser (Next.js, Vercel)
  └─ NextAuth v4 credentials ──> apps/web/lib/services/auth.ts:authenticate()
                                   ├─ primary: POST /v1/auth/login to Fastify-less API
                                   │           (apps/api/src/server.ts:414) via HMAC internal token
                                   └─ fallback: direct Prisma + bcryptjs in the web app
                                                 (apps/web/lib/services/auth.ts:94-131)
API (apps/api, Render) ── Prisma ──> Supabase PostgreSQL
  └─ /v1/auth/* requires ONLY the internal HMAC identity (apps/api/src/server.ts:402-406)
  └─ all other /v1/* routes accept internal HMAC OR Firebase (apps/api/src/auth.ts:113-120)
```

Passwords are managed **in the application database, not Firebase**: `User.passwordHash` (bcryptjs, 10 rounds — `apps/api/src/password.ts:3-11`) is the sole credential store for the active login path. GUIDE accounts are created by the HOD with an HOD-chosen password hashed the same way (`apps/api/src/modules/admin.ts:171-185`); the seeded HOD likewise (`prisma/seed.ts:29`).

### A2. Feature flows (current, verified in code)

1. **Registration (STUDENT only).** `components/auth/signup-form.tsx:46` → server action `signUpAction` (`apps/web/lib/actions/auth.ts:29`) → web service → `POST /v1/auth/signup` → `signupStudent()` (`apps/api/src/modules/auth.ts:181`). Role is hard-forced to `STUDENT` server-side (`modules/auth.ts:223`); any client-sent `role` is stripped by the Zod schema (asserted in `tests/auth.test.ts:70-80`). Email domain restriction via `ALLOWED_EMAIL_DOMAIN` (`modules/auth.ts:62-71,197-199`). Creates user + SHA-256-hashed 6-digit OTP row (`EmailVerificationToken`, 10-min TTL — `apps/api/src/tokens.ts:14-22`) in one transaction, **then emails the OTP; if the email send throws, the user + token + audit rows are rolled back and signup fails** (`modules/auth.ts:268-289`). If `REQUIRE_EMAIL_VERIFICATION=false`, the user is auto-verified and no OTP is stored (`modules/auth.ts:210-211,225-240`).
2. **Email verification.** OTP + email + password → `verifyEmailOtp()` (`modules/auth.ts:300-431`): verifies bcrypt password, single-use consumption, 5-attempt cap, expiry, sets both `emailVerified` and `emailVerifiedAt`. UI: `components/auth/verify-email-view.tsx`.
3. **Resend verification.** `resendVerificationEmail()` (`modules/auth.ts:434-528`): enumeration-safe generic response, 60-second cooldown (`OTP_RESEND_COOLDOWN_MS`), invalidates prior tokens. UI present in verify-email view, login form, and forgot-password form (all show success/error alerts + 60s button cooldown).
4. **Login.** `components/auth/login-form.tsx:84` → `signIn("credentials")` → NextAuth `authorize` (`apps/web/lib/auth.ts:24-58`) → `authenticate()` bcrypt check (`apps/api/src/modules/auth.ts:531-559`), blocking unverified students (`EMAIL_NOT_VERIFIED`) and inactive accounts. **Staff (GUIDE/HOD/`HOD_CREATED`) are exempt from the email-verified gate in the password path** (`modules/auth.ts:544-547`) — but **not** in the Firebase session path (see §B).
5. **Sessions.** NextAuth JWT strategy (`apps/web/lib/auth.ts:13-16`, handler `app/api/auth/[...nextauth]/route.ts:4`). The JWT callback re-reads `tokenVersion` + `active` from Prisma on refresh and invalidates the token if either mismatches (`apps/web/lib/auth.ts:96-113`), so a password reset (which increments `tokenVersion`, `modules/auth.ts:763`) kills existing NextAuth sessions. No DB session model exists (stateless JWT). `maxAge` is not set in `authOptions` (NextAuth v4 default applies — *unverified value, not read from a live session*).
6. **Web → API trust.** The web app never forwards the user's password/token to the API. `apps/web/lib/backend-api.ts:17-30` mints a 60-second HMAC-SHA256 token `{sub, aud:"be-logbook-api", exp}` signed with `API_INTERNAL_SECRET`; the API verifies it in `readInternalIdentity()` (`apps/api/src/auth.ts:19-51`). Auth endpoints themselves are called with `sub:"system"` (`backend-api.ts:109-111`).
7. **Logout.** NextAuth only: `signOut({redirect:false})` then hard redirect to `/login` (`apps/web/components/app/app-header.tsx:22-29`). **It does not clear the Firebase `__session` cookie and does not call Firebase client `signOut`** (that dual logout existed in `adbf142` and was removed in `2973e70`). If a `__session` cookie is present, `getCurrentUser()` will resurrect the user from it after NextAuth logout (`apps/web/lib/permissions.ts:44-50`) — a live dual-session bug today, not a migration concern.
8. **Forgot password / reset.** `requestPasswordReset()` (`modules/auth.ts:566-663`): enumeration-safe, 60s cooldown, max 5/day, emails a 6-digit OTP. `resetPassword()` (`modules/auth.ts:669-799`): email + OTP + new password; updates `passwordHash`, increments `tokenVersion`, audit-logs `PASSWORD_RESET`, and best-effort `revokeRefreshTokens()` for legacy Firebase-linked users (`modules/auth.ts:786-793`). UI: `forgot-password-form.tsx`, `reset-password-form.tsx` (OTP model, no links/tokens in URL).
9. **Authorization (roles).** Server-side everywhere: `apps/web/lib/permissions.ts` (`getCurrentUser`, `requireRole`, `canEnterMarks` = assigned guide only, `canUnlockMarks`/`canManageUsers` = HOD) used by every server component/action; API modules re-check `actor.role` (e.g. `assertHod`, `apps/api/src/modules/admin.ts:136-140`). Edge middleware (`apps/web/middleware.ts`) checks cookie presence + NextAuth role routing only, by design (`middleware.ts:8-12`).
10. **Kill-switches.** `TEMP_DISABLE_EMAIL_VERIFICATION=true` disables verification + email recovery entirely (`apps/web/lib/auth-policy.ts:9-25`, mirrored in `apps/api/src/auth-policy.ts`); `DISABLE_AUTH=true` bypasses auth in middleware/permissions for dev/tests. Both must be confirmed OFF in production before any Firebase cut-over (§I).

### A3. Hard-coded fallback secrets found (flagged, values not reproduced)

- `API_INTERNAL_SECRET` fallback literal in `apps/api/src/auth.ts:8-11` **and** `apps/web/lib/backend-api.ts:17-20` (same value in two files — rotation requires changing both).
- Dev fallback for `NEXTAUTH_SECRET` in `apps/web/lib/auth.ts:14` and `apps/web/middleware.ts:25`.
- Hard-coded Firebase web config fallbacks in `apps/web/lib/firebase.ts:4-11` (public web identifiers, but they silently mask missing env vars).

---

## B. Firebase status

**Classification: Partially implemented (dormant) in the current tree — and the previously complete client-auth implementation is Removed but recoverable from Git history (§F).**

### B1. What exists today

| Piece | Evidence | Reachable / active? |
|---|---|---|
| Deps | `firebase@^13.4.0` root + `apps/web`; `firebase-admin@^14.5.1` in `apps/web` **and** `apps/api` | Installed (lockfile present) |
| Client init | `apps/web/lib/firebase.ts:1-22` (`initializeApp`, `getAuth`, `onIdTokenChanged` sync helpers) | **Dead code** — nothing imports `@/lib/firebase` (zero importers in current tree) |
| Admin init (API) | `apps/api/src/firebase-admin.ts` (sync `initializeApp`/`cert`, `verifyIdToken`, `verifySessionCookie`, `createUser`/`updateUser`/`deleteUser` helpers) | Verify helpers used; create/update/delete helpers exported but **unused** |
| Admin init (web) | `apps/web/lib/firebase-admin.ts` (lazy dynamic import, `createSessionCookie`) | Used by session route + `lib/session.ts` |
| Session-cookie exchange | `POST/DELETE /api/auth/firebase-session` (`apps/web/app/api/auth/firebase-session/route.ts`): verifies ID token, 5-min freshness, atomic account linking by email gated on Firebase `email_verified`, creates 5-day `__session` cookie | Reachable if called, but **no UI calls it** (only dead `syncFirebaseSession` would) |
| Web session fallback | `getFirebaseSessionUser()` (`apps/web/lib/session.ts`) → `getCurrentUser()` fallback (`permissions.ts:44-50`) | Active code path whenever a valid `__session` cookie exists |
| API identity fallback | `readFirebaseIdentity()` (`apps/api/src/auth.ts:57-106`): Bearer ID token or `__session` cookie → Prisma user by `firebaseUid` | Active as fallback after internal HMAC on non-auth routes |
| Password-reset hook | `revokeRefreshTokens` best-effort on OTP reset (`modules/auth.ts:786-793`) | Active, no-op for unlinked users |
| DB field | `User.firebaseUid String? @unique` (`prisma/schema.prisma:31`, migration `20261118000000_add_firebase_uid`) | Present; **whether any production rows have it populated is unverified** (production DB not queried) |

### B2. What does **not** exist today

- No `createUserWithEmailAndPassword`, `signInWithEmailAndPassword`, `sendEmailVerification`, or Firebase `sendPasswordResetEmail` anywhere in current app code (grep: 0 hits outside history).
- No Admin `generateEmailVerificationLink` / `generatePasswordResetLink` in current code (the former existed in `adbf142`, see §F; the latter has **never** existed in any commit — `git log -S generatePasswordResetLink` is empty).
- No `applyActionCode` / `confirmPasswordReset` / `verifyPasswordResetCode` in current code or history.
- No Firebase user creation on signup or guide creation today; Admin `createFirebaseUser` is dead code.

**Conclusion:** Firebase was previously used for real user authentication (identity + password + verification), not email-only. Today only its *verification/session plumbing* survives; the *identity lifecycle* (create/sign-in/verify/reset) was removed. Frontend and backend both default to the same Firebase project id (`.env.example:30`, `apps/api/.env.example:14`, code defaults in both admin modules) — **whether the actual Vercel/Render env values match is unverified** (dashboards not accessed).

---

## C. Email system status

**Classification: Gmail SMTP via Nodemailer is fully implemented today. Brevo is Removed but recoverable from Git history (§F). Resend is configured-but-unused today (historical code removed).**

1. **Active path:** `apps/api/src/email/transporter.ts:90-103` — `sendEmail()` dispatches to `noop` (`EMAIL_PROVIDER=noop`, tests), `console` (dev, prints mail), or Gmail (`nodemailer.createTransport({service:"gmail",…})`, `transporter.ts:29-44`). Provider selection in `apps/api/src/email/config.ts:24-41`: `noop` only if explicitly set; Gmail if `SMTP_USER`+`SMTP_PASS` set; in production with no credentials it still selects `gmail` and then throws "Missing Gmail SMTP credentials" at send time (`config.ts:47-58`). There is no `smtp.gmail.com` literal and no host/port config anymore — `render.yaml:42-47` still declares `SMTP_HOST/PORT/SECURE` env vars that **current code never reads**.
2. **Callers:** signup OTP (`modules/auth.ts:269`), resend OTP (`:512`), forgot-password OTP (`:644`), and in-app notification emails (`apps/api/src/modules/notifications.ts:43`). Verification and reset emails **are** sent (when SMTP env is configured — *production env values unverified*). On signup, send failure rolls back the account (§A2.1).
3. **Templates (reusable):** `apps/api/src/email/templates.ts` — `buildVerificationEmail` / `buildPasswordResetEmail` produce subject + text + styled HTML (OTP-centric: the code block replaces cleanly with a button/link). The web app contains a **bit-for-bit duplicate** of the whole email module (`apps/web/lib/email/**`, re-exported by `apps/web/lib/email.ts:1`) that production code never imports — only `tests/auth.test.ts:7-8` exercises it. It should be deleted or generated from one source during the Brevo work.
4. **Brevo today:** no `@getbrevo/brevo` dependency (never existed — the historical implementation used raw `fetch`, §F), no `BREVO_*` reads in app code. The only current Brevo references are **diagnostic**: `scripts/diagnose-email.ts:40-62` probes `https://api.brevo.com/v3/account` if `BREVO_API_KEY` is set (and prints the first 10 chars of the key to stdout — do not run it with real keys), and lines 65-91 largely describe the removed Brevo-SMTP era. The script is also **stale/broken**: line 68-69 reads `config.host`/`config.port` from `getSmtpConfig()`, which now returns only `{user, pass}` (`config.ts:47-58`) — it will print `undefined:undefined`.
5. **Resend today:** `RESEND_API_KEY` is declared in `render.yaml:52` and mentioned in `README.md:586-633`, but no current code reads it. `EMAIL_PROVIDER=resend` silently behaves as Gmail/console per §C1.
6. **Delivery logging:** no email-delivery model/table. Observability is console-only (`provider`, `durationMs`, domain-only recipient logging in `send-verification.ts`/`send-password-reset.ts`) plus `AuditLog` rows for signup/verify/reset. No bounce/complaint handling.
7. **Frontend messaging:** signup/verify/resend/forgot/reset forms all display server success and failure messages inline (e.g. `verify-email-view.tsx:147-157`, `forgot-password-form.tsx:91-99`), including the password-recovery-disabled state when `TEMP_DISABLE_EMAIL_VERIFICATION` is on.

---

## D. Authentication feature matrix

| Feature | Current status | Existing file | Missing work |
|---|---|---|---|
| Registration | Implemented (STUDENT-only, bcrypt + OTP email, rollback on send failure) | `apps/api/src/modules/auth.ts:181`, `components/auth/signup-form.tsx` | Firebase client account creation; Admin link generation; Brevo transport |
| Login | Implemented (NextAuth credentials → bcrypt; direct-DB fallback in web) | `apps/web/lib/auth.ts:24`, `apps/api/src/modules/auth.ts:531` | Firebase sign-in (`signInWithEmailAndPassword` → ID token → NextAuth/provider or `/firebase-session`) |
| Logout | Partially implemented — NextAuth only; Firebase cookie/client sign-out missing (dual-session resurrection possible) | `components/app/app-header.tsx:22` | Clear `__session` + Firebase `signOut` alongside NextAuth (code existed in `adbf142`, removed in `2973e70`) |
| Email verification | Implemented (6-digit OTP + password, 10 min, 5 attempts) | `apps/api/src/modules/auth.ts:300`, `components/auth/verify-email-view.tsx` | Firebase `email_verified` claim check / Admin verification link via Brevo |
| Resend verification | Implemented (60s cooldown, enumeration-safe) | `apps/api/src/modules/auth.ts:434` | `auth.generateEmailVerificationLink` + Brevo send (existed in `adbf142`) |
| Forgot password | Implemented (OTP request, enumeration-safe, 5/day) | `apps/api/src/modules/auth.ts:566`, `components/auth/forgot-password-form.tsx` | `auth.generatePasswordResetLink` (never implemented — new) + Brevo send |
| Password reset | Implemented (OTP + new password, `tokenVersion++`, session invalidation) | `apps/api/src/modules/auth.ts:669`, `components/auth/reset-password-form.tsx` | Firebase `oobCode` handling (`applyActionCode`/`confirmPasswordReset` client-side) or link-only landing → Firebase reset → re-login |
| Email delivery | Implemented via Gmail SMTP (`noop`/`console` fallbacks); Brevo removed but recoverable | `apps/api/src/email/transporter.ts:90`, `config.ts:24` | Restore Brevo REST sender (`sendViaBrevoApi`, §F); set `EMAIL_PROVIDER=brevo-api`, `BREVO_API_KEY`; verify sender domain |
| Role authorization | Implemented (server-side, STUDENT/GUIDE/HOD) | `apps/web/lib/permissions.ts`, `apps/api/src/modules/admin.ts:136` | None for Firebase per se — but account linking must never carry role from client/token (see §I) |

---

## E. Database compatibility (`prisma/schema.prisma`)

**Verdict: the schema can support Firebase Authentication additively, with one constraint (the non-nullable `passwordHash`). No destructive migration is required for a transitional/hybrid rollout.**

Reusable as-is:

- `User.firebaseUid String? @unique` (`schema.prisma:31`) — the Firebase link column already exists (migration `20261118000000_add_firebase_uid` used `ADD COLUMN IF NOT EXISTS`, safe for existing rows).
- `User.emailVerified DateTime?` **and** `emailVerifiedAt DateTime?` (`:32-33`) — redundant pair kept in sync by current code; either/both can mirror the Firebase `email_verified` claim (the `/firebase-session` route already does this on linking, `route.ts:203`).
- `User.tokenVersion Int @default(0)` (`:34`) — already invalidates NextAuth JWTs on reset; keep as the app-session revocation lever during transition.
- `EmailVerificationToken` / `PasswordResetToken` (`:61-87`, with `attempts`, `expiresAt`, `usedAt`) — keep dormant during transition for rollback; drop only in a later, separate migration.
- `AuditLog` (`:531-546`) and `Notification` (`:518-529`) — sufficient for auth-event audit and user notices; an email-delivery log would be a *new* model if wanted (not required for cut-over).
- `role`, `createdVia`, `active`, unique `email`/`rollNo` — unchanged; Firebase must never become the source of `role` (Prisma stays authoritative, which is exactly how `lib/session.ts:53-85` already resolves users).

Constraints / decisions required:

1. **`passwordHash String` is NOT NULL** (`:30`). A Firebase-only user needs *something* there. Least-disruptive: store an unusable placeholder (bcrypt hash of a random secret generated at link time) — zero migration, and the existing bcrypt compares fail closed. Making it nullable is cleaner long-term but is a schema change requiring explicit approval (per project rules) and a prod migration.
2. **Dual-verification duplication:** during transition a user can be "verified" in Firebase, in `emailVerified[At]`, or both. The session route already reconciles on linking (`route.ts:188-248`); the login path must apply the same rule (staff exemption currently differs between password path and Firebase path — §A2.4 vs `lib/session.ts:73-78` — unify before cut-over).
3. **No NextAuth adapter models** (`Account`/`Session`/`VerificationToken`) — JWT strategy only. If NextAuth is retired later, nothing in Prisma blocks removing it; if it is kept as in §G, nothing needs adding.
4. **Collision rules already encoded:** unique `email` + unique `firebaseUid` + atomic `updateMany({firebaseUid:null})` linking (`route.ts:197-218`) prevent two Prisma rows claiming one Firebase UID. Orphaned Firebase users (created client-side, Prisma row failed) need the rollback/cleanup path that existed in `adbf142` (`deleteFirebaseUser`, still present unused in `apps/api/src/firebase-admin.ts:305-313`).

---

## F. Git history findings

All recoverable **without checkout** via `git show <rev>:<path>` / `git show <rev>` (read-only). Nothing was restored during this audit.

| Commit | Date* | What it did | Recoverable pieces |
|---|---|---|---|
| `9e09840` | Nov 7 2026 | Brevo REST delivery + link-token emails ("production-ready email verification, password reset, and Brevo delivery") | `sendViaBrevoApi()` — raw `fetch` POST to `https://api.brevo.com/v3/smtp/email` with `api-key` header, 15s timeout, `{sender,to[],subject,textContent,htmlContent}` payload (in `apps/api/src/email/transporter.ts`); provider auto-detection + `getBrevoApiConfig()` in `email/config.ts`; Brevo SMTP + Resend transports; link templates `buildVerificationEmail({verificationUrl})` / `buildPasswordResetEmail({resetUrl})`; `scripts/diagnose-email.ts` origin |
| `52ea6bc` | Nov 11 2026 | Brevo REST fallback polish + SMTP diagnostics (525/535/550 guidance) | Error-mapping messages in `getEmailDeliveryErrorMessage`; diagnose-script Brevo account check |
| `adbf142` | Nov 18 2026 | **Full Firebase Authentication integration** (24 files, +4956/−362) | Client: `createUserWithEmailAndPassword` + orphan recovery via `signInWithEmailAndPassword`, `sendEmailVerification`, `sendPasswordResetEmail` (client SDK), dual logout `Promise.allSettled([firebaseSignOut, clearFirebaseSession, nextAuthSignOut])`. Server: `signupStudentFirebase(idToken,…)`, `authenticateWithFirebase(idToken)`, `syncEmailVerification(idToken)`, `resendFirebaseVerificationEmail` using **`auth.generateEmailVerificationLink(email)`**, lazy-migration in `authenticate()` (create/link Firebase user on valid legacy login, `MIGRATED_TO_FIREBASE` lockout thereafter), `firebaseUid` migration, tests `tests/firebase-auth.test.ts` (953 lines, since deleted) |
| `53ba956`, `52bd0e4`, `0a3feee` | Nov–Dec 2026 | Deployment fixes around the Firebase integration (webpack/prerender fallbacks, lazy Admin init, direct-DB auth fallback) | Current `lib/firebase.ts` prerender guard and lazy `lib/firebase-admin.ts` are descendants of these |
| `0d837ea` | Dec 2026 | Added `POST/DELETE /api/auth/firebase-session` (session-cookie exchange + account linking), fixed `/api/auth/session` route conflict | Current `app/api/auth/firebase-session/route.ts` (origin checks, freshness, linking gates) |
| `2973e70` | Dec 5 2026 | **Removed client-side Firebase dependency** from all auth forms + app-header dual logout; added `disableFirebaseMigration` escape hatch; backend Firebase functions retained | Diff shows exactly which UI lines to re-add (signup/login/forgot/reset/verify forms, header) — but against the pre-OTP token-link UI |
| `3665470` (merged via PR #2, `070935c`) | Dec 11 2026 | **The removal commit.** Replaced token-links with 6-digit OTP everywhere; deleted Brevo/Resend/generic-SMTP transporter (−283 lines in `transporter.ts`) in favour of Gmail-only; deleted `tests/firebase-auth.test.ts` and `tests/firebase-session.test.ts`; rewrote `apps/api/src/modules/auth.ts` and `tokens.ts` (OTP semantics) | Parent `011b7af` is the last pre-removal tree containing Brevo transporter + Firebase backend + link templates simultaneously |
| `d5022e0` (HEAD) | Dec 11 2026 | `render.yaml`: Gmail SMTP + Supabase env vars for Render | Current Render env surface (§Phase 6 below) |

\* Repo commit dates are as recorded in Git.

**Recoverability assessment:**

- **Brevo sender: cleanly recoverable.** `sendViaBrevoApi` + `getBrevoApiConfig` + provider detection from `011b7af`/`9e09840` drop into the current `SendEmailInput`/`sendEmail` interface (`apps/api/src/email/transporter.ts:4-16,90`) with no caller changes. No SDK dependency is needed (historical code used `fetch`).
- **Firebase client flows: recoverable with adaptation, not cherry-pickable wholesale.** `adbf142` was built on the *token-link* model (own `generateToken`/`hashToken`, `verificationUrl`, no `tokenVersion`, no OTP, different `modules/auth.ts` shape). `3665470` changed the schema (`attempts`, `tokenVersion`), the auth module, forms, and tests. Port the *patterns* (client create/sign-in, ID-token → session exchange, dual logout, linking gates, orphan cleanup) onto today's OTP-era code shapes; do not resurrect `adbf142:modules/auth.ts` verbatim.
- **Never existed (must be written new):** `generatePasswordResetLink`, `applyActionCode`, `confirmPasswordReset`, `verifyPasswordResetCode`, any `@getbrevo/brevo` usage, any `sendBrevoEmail` export (historical name was internal `sendViaBrevoApi`).
- **Deleted tests** `tests/firebase-auth.test.ts` / `tests/firebase-session.test.ts` are recoverable from `011b7af` as a starting point for §H.6.

---

## G. Recommended integration architecture (least disruptive)

**Principle: Firebase becomes the identity/password authority; Brevo becomes the mail transport; Prisma + NextAuth remain the application authorization/session authority during transition.** This mirrors the proven `adbf142` design, adapted to today's code, and avoids a big-bang session replacement.

1. **Keep** `getCurrentUser()`/`requireRole()` (`apps/web/lib/permissions.ts`), Prisma `role`, the internal-HMAC web→API channel, and CORS as-is. No role ever comes from a Firebase token claim.
2. **Identity:** client uses Firebase Auth (Email/Password) for sign-up/sign-in. The client sends the Firebase **ID token** to the existing `POST /api/auth/firebase-session` (already implemented: verify → freshness → link-or-load Prisma user → `__session` cookie) — *or*, preferably for a single app cookie, to a new NextAuth credentials branch that verifies the ID token server-side (Admin SDK, already present in `apps/web/lib/firebase-admin.ts`) and returns the Prisma `SessionUser`. Either way the App Router session the rest of the app reads does not change.
3. **Dual-session hygiene (fix while integrating):** logout must do all three — Firebase client `signOut`, `DELETE /api/auth/firebase-session` (clear `__session`), NextAuth `signOut` — i.e. restore `adbf142`'s `Promise.allSettled` logout in `app-header.tsx`. Until then a leftover `__session` resurrects sessions (§A2.7).
4. **Verification/reset links:** server generates links with Admin SDK — `generateEmailVerificationLink(email, actionCodeSettings)` and `generatePasswordResetLink(email, actionCodeSettings)` (the latter is new code) with `continueUrl` pointing at the app origin (allow-listed), then mails the link **via Brevo** using new link variants of the current templates (§C3). This matches the stated split (Firebase generates, Brevo sends) and keeps branding/deliverability in-app. Alternative considered: Firebase-hosted `sendEmailVerification`/`sendPasswordResetEmail` (as in `adbf142` client) — simpler, but then Brevo sends nothing for auth and Firebase's hosted pages/control the copy; only choose this if the team accepts Firebase-branded mail.
5. **Mail transport:** restore `sendViaBrevoApi` (fetch, no new dependency) inside `apps/api/src/email/transporter.ts`, selected by `EMAIL_PROVIDER=brevo-api` + `BREVO_API_KEY`, with Gmail (`service:"gmail"`) retained as an env-switchable fallback. Delete the duplicate `apps/web/lib/email/**` copy (or generate it) so there is one transporter. All current callers (signup/resend/forgot/notifications) benefit unchanged because the `sendEmail` interface is untouched.
6. **Migration of existing users (lazy, no mass reset):**
   - Students: on first successful legacy bcrypt login, create/link the Firebase user with the same password (the `adbf142` migration pattern), then treat Firebase as sole password authority for linked users (fail closed in the direct-DB fallback — never bcrypt-compare a placeholder hash into a session). Unlinked users keep today's OTP flow until they migrate or an admin forces a reset link.
   - GUIDE/HOD: HOD-created guides (`modules/admin.ts:159`) should be created as Firebase users via Admin `createUser` (helper exists, `apps/api/src/firebase-admin.ts:271-284`) and sent a Brevo-delivered password-setup/reset link instead of an HOD-chosen password — or keep HOD-set passwords with Firebase users created/migrated the same lazy way. Decide explicitly; do not leave two password truths.
   - `passwordHash` stays populated with an unusable random bcrypt placeholder for Firebase-only rows (§E.1) — **no schema change needed for rollout**.

---

## H. Exact implementation plan

### H1. Firebase integration
1. Confirm in Firebase console (project `be-log-8f474` per env examples): Email/Password provider enabled, app origin(s) + `continueUrl` domain authorized. *(Unverified today.)*
2. Client (`apps/web`): revive `lib/firebase.ts` usage — `createUserWithEmailAndPassword` (signup), `signInWithEmailAndPassword` (login), error mapping (`auth/email-already-in-use` orphan recovery as in `adbf142`), `signOut` on logout. Remove/replace hard-coded config fallbacks (`lib/firebase.ts:4-11`) with env-only config that fails loudly.
3. Server (web): extend `POST /api/auth/firebase-session` usage or add ID-token branch to NextAuth `authorize` (`apps/web/lib/auth.ts:24`) — verify with `verifyFirebaseIdToken(...,true)`, load/link Prisma user (reuse linking gates in `route.ts:170-248`: verified-claim required, no UID takeover, `active` check), return `SessionUser` with Prisma `id/role/tokenVersion`.
4. Server (API): add `POST /v1/auth/signup-firebase` (verify ID token, forced `STUDENT`, roll/email uniqueness, placeholder `passwordHash`, `firebaseUid`) and link-aware branches in `authenticate()`; wire `generateEmailVerificationLink` / `generatePasswordResetLink` (new) behind the resend/forgot endpoints. Keep internal-HMAC guard on `/v1/auth/*` (`server.ts:402`).
5. Lazy migration (above §G.6) + orphan cleanup via existing `deleteFirebaseUser` helper on Prisma-transaction failure.

### H2. Brevo integration
1. Port `sendViaBrevoApi` + `getBrevoApiConfig` + provider values (`brevo-api`/`smtp`/`resend` detection) from `011b7af` into `apps/api/src/email/config.ts` + `transporter.ts`; keep Gmail as fallback provider. No new npm dependency (plain `fetch`, as historically).
2. Add link templates: `buildVerificationLinkEmail({name,url})`, `buildPasswordResetLinkEmail({name,url})` in `apps/api/src/email/templates.ts` (reuse HTML shell, button instead of OTP block).
3. Fix `scripts/diagnose-email.ts` (remove key-prefix logging, fix `host/port` staleness) or retire it in favour of `verifySmtpHealth`-equivalent for Brevo (`/v3/account` probe returns account info — historical code at `diagnose-email.ts:44-55`).

### H3. Backend routes (`apps/api/src/server.ts`, raw `http` router — not Fastify)
- Modify: `POST /v1/auth/resend-verification` → Firebase link + Brevo (keep enumeration-safe generic response and 60s cooldown semantics).
- Modify: `POST /v1/auth/forgot-password` → `generatePasswordResetLink` + Brevo (keep generic response; replace OTP daily-cap logic or retain as rate limit).
- Add: `POST /v1/auth/signup-firebase`; link/migration branches in `POST /v1/auth/login` handling (decision: ID-token login stays web-side per §G.2, API verifies tokens only via existing `readFirebaseIdentity`).
- Keep: `POST /v1/auth/verify-email`, `/reset-password` OTP endpoints **dormant** (not deleted) until migration completes, for rollback.
- Env-guarded feature flag (e.g. reuse style of `getAuthPolicy`) so link flow can be disabled without redeploy.

### H4. Frontend changes
- `signup-form.tsx`: Firebase create → ID token → session exchange; show "verification link sent" state (Brevo) instead of OTP view.
- `login-form.tsx`: Firebase sign-in → ID token → NextAuth/session; map Firebase errors; remove OTP-resend UI or repoint to link resend.
- `verify-email-view.tsx` / `reset-password-form.tsx`: replace OTP forms with link-landing handling (`oobCode` → `applyActionCode`/`confirmPasswordReset` client-side, or informational "link sent, open your email" screens if using Admin-generated links + Firebase-hosted action pages — pick one model, §G.4).
- `app-header.tsx`: restore triple logout (§G.3).
- `middleware.ts` / `lib/session.ts` / `lib/permissions.ts`: keep; ensure `DISABLE_AUTH` and `TEMP_DISABLE_EMAIL_VERIFICATION` paths are untouched by the new flow and stay off in prod.

### H5. Database changes — only if necessary
- **Rollout: none required.** `firebaseUid`, `emailVerified[At]`, token tables all exist (§E). Placeholder-hash approach avoids touching the NOT NULL `passwordHash`.
- **Later, separately approved (not part of cut-over):** nullable `passwordHash`; drop OTP token tables; optional `EmailDeliveryLog` model. Each needs explicit approval + migration per project rules.

### H6. Automated testing
- Restore/adapt `tests/firebase-auth.test.ts` + `tests/firebase-session.test.ts` from `011b7af`; keep current `tests/auth.test.ts` OTP suite green until OTP endpoints are retired.
- New cases: Brevo sender payload/timeout/error mapping (mock `fetch`); link generation via mocked Admin `auth`; linking gates (unverified claim cannot claim existing incl. GUIDE/HOD accounts; UID mismatch rejected); migrated user cannot bcrypt-login; dual logout clears both cookies; role never taken from client/token; regression: existing OTP users can still log in pre-migration.
- Run lint + typecheck + full Vitest suite before declaring done (project rule).

### H7. Staging deployment
- Firebase: separate staging project **or** same project with staging authorized domains — decide; never test link generation against prod users.
- Brevo: staging sender/domain verification (SPF/DKIM), test sends to team inboxes, check Brevo dashboard delivery logs.
- Render (API): set `EMAIL_PROVIDER=brevo-api`, `BREVO_API_KEY`, verified `EMAIL_FROM`, Firebase Admin vars (§Phase 6 list below); Vercel (web): `NEXT_PUBLIC_FIREBASE_*`, `NEXTAUTH_URL` = staging URL. Confirm `TEMP_DISABLE_EMAIL_VERIFICATION`/`DISABLE_AUTH` unset.
- UAT: student signup→Brevo link→login, guide/HOD created accounts, logout clears both sessions, password reset end-to-end, rollback drill (flip `EMAIL_PROVIDER`/feature flag back to OTP/Gmail).

### H8. Production deployment
- Same env set on Render (`apps/api`) + Vercel (`apps/web`); add Firebase authorized domains for prod web origin; Brevo sender verified for prod `EMAIL_FROM` domain.
- Deploy API first, then web; smoke-test with a dedicated test student; monitor Brevo delivery + API logs (`[AUTH]`, `[EMAIL_BREVO_API_ERROR]` historical log tags) for the first cohort.
- Announce lazy migration; keep OTP endpoints + Gmail fallback available for rollback until migration completes. Rotate the hard-coded fallback secrets (§A3) as a separate change.

**Environment variables required (names; values never printed):**
- Web/Vercel: `NEXT_PUBLIC_FIREBASE_API_KEY`, `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN`, `NEXT_PUBLIC_FIREBASE_PROJECT_ID`, `NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET`, `NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID`, `NEXT_PUBLIC_FIREBASE_APP_ID`, `NEXTAUTH_URL`, `NEXTAUTH_SECRET`, `API_BASE_URL`/`API_SERVICE_URL`, `API_INTERNAL_SECRET`, `ALLOWED_EMAIL_DOMAIN`, `REQUIRE_EMAIL_VERIFICATION`.
- API/Render: `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY` (or `FIREBASE_SERVICE_ACCOUNT_KEY`), `BREVO_API_KEY`, `EMAIL_PROVIDER=brevo-api`, `EMAIL_FROM`, `API_INTERNAL_SECRET`, `API_ALLOWED_ORIGINS` (CORS, `server.ts:184-189`), `WEB_URL` (link `continueUrl`/base), `ALLOWED_EMAIL_DOMAIN`, `REQUIRE_EMAIL_VERIFICATION`, `DATABASE_URL`, `DIRECT_URL`. (`SMTP_USER`/`SMTP_PASS` only remain needed if Gmail fallback stays enabled.)
- Current `render.yaml:26-63` already declares the Firebase Admin trio and generic mail vars but **not** `BREVO_API_KEY` — it must be added there when Brevo returns. Root `vercel.json` uses service bindings (`API_SERVICE_URL`); `apps/web/vercel.json` is framework-only. Auth callback/redirect handling today is NextAuth's (`apps/web/lib/auth.ts:62-86`, same-origin only) — no Firebase `continueUrl`/authorized-domain config exists in code; that is console/actions-settings work in H1.1.

---

## I. Regression risks

| Area | Risk | Evidence / mitigation |
|---|---|---|
| Existing student accounts | Lazy migration diverges passwords (Prisma bcrypt vs Firebase) → lockout if a linked user later uses the old password path. `adbf142` solved this with `MIGRATED_TO_FIREBASE`; `2973e70`'s `disableFirebaseMigration` shows how easily it regresses | Fail closed for linked users in **both** API `authenticate()` and the web direct-DB fallback (`apps/web/lib/services/auth.ts:107` currently bcrypt-compares unconditionally) |
| Faculty (GUIDE) accounts | HOD-set passwords (`admin.ts:171`) have no Firebase counterpart until migrated; staff currently exempt from email-verification on password login but **not** on Firebase session login (`lib/session.ts:73-78`) — cut-over could lock guides out | Decide staff model explicitly (§G.6); preserve or deliberately change the exemption, with a comms + forced-reset plan |
| HOD accounts | Single seeded HOD (`prisma/seed.ts`, `scripts/upsert-hod.js` bcrypt) — a botched link/placeholder write could lock out the only admin | Migrate HOD last, manually verified; keep a break-glass DB procedure outside this change |
| Passwords & login | Placeholder `passwordHash` (§E.1) must never validate; Firebase password policy ≠ app policy (min 8/max 72 in Zod vs Firebase defaults) — align validation or accept Firebase errors surfaced to UI | Map `auth/weak-password` etc. in forms (pattern existed in `adbf142` signup-form) |
| NextAuth sessions | Dual-session resurrection already possible today (§A2.7); adding Firebase login without triple logout worsens it. `tokenVersion` invalidation covers NextAuth JWTs but **not** Firebase `__session` cookies (mitigated by `checkRevoked=true` + 5-min freshness in the session route) | Restore triple logout; keep `verifyIdToken(idToken, true)` / `verifySessionCookie(..., true)` revocation checks |
| Role permissions | Account-linking by email is the classic privilege-escalation vector: an unverified Firebase account claiming a GUIDE/HOD email. Current route blocks this (`route.ts:188-195`) — any new signup/link endpoint must keep the verified-claim gate and take `role` only from Prisma | Security tests in H6 for: unverified claim, follower-role injection, UID mismatch, inactive account |
| Production database records | Unique collisions (`email`, `rollNo`, `firebaseUid`); orphan Firebase users when Prisma tx fails after client create; partial migration state if deploy interrupted | Atomic linking pattern already in `route.ts:197-218`; orphan cleanup (`deleteFirebaseUser`); feature-flagged, reversible rollout (H7/H8) |
| Email deliverability | Unverified Brevo sender/domain → silent drops (signup would succeed but no mail arrives; note today's OTP signup rolls back on send failure, link flow must decide same-or-not). Brevo SMTP 525 IP-block only affects the SMTP fallback — REST (443) avoids it, which is why it was chosen historically | Verify sender + SPF/DKIM before prod; keep Gmail fallback env-switchable; watch Brevo logs at launch |
| Config drift | Same Firebase project on Vercel vs Render vs code defaults (`be-log-8f474`); hard-coded secret fallbacks (§A3) silently mask missing env vars and diverge between the two files that share `API_INTERNAL_SECRET` | Verify both dashboards match before cut-over (currently **unverified**); remove fallbacks in the same change window or ticket them explicitly |
| Auth kill-switches left on | `TEMP_DISABLE_EMAIL_VERIFICATION=true` or `DISABLE_AUTH=true` in prod would silently bypass the new verification/link flows | Assert unset in staging/prod env review (H7) |

---

## Unverified items (explicitly not confirmed in this audit)

1. Actual env values on Vercel/Render (including whether Firebase/Brevo/Gmail credentials are set at all) — dashboards and secret files were not read for values.
2. Firebase console state: Email/Password provider enabled, authorized domains, project consistency across tiers.
3. Brevo account state: sender/domain verification, API key existence, IP-blocking settings.
4. Production DB contents: how many users (if any) have `firebaseUid` populated or divergent verification states.
5. Live email deliverability of the current Gmail path in production.
6. NextAuth JWT default `maxAge` in the deployed build (not set in `authOptions`, §A2.5).

*End of audit. No code was changed; the next step is approval of §G/H before any implementation.*
