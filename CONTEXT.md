# Project context

Running notes on the state of the project. Update after every significant change.

## Architecture

`apps/web` (Next.js 14, Vercel) -> signed server-to-server requests -> `apps/api` (Node, Render)
-> Supabase PostgreSQL through Prisma. Every page read costs at least one web -> API call, and every
query costs several API -> database round trips, so the number of queries dominates page time.

## 2026-12-30: performance pass (branch `perf/optimize-website`)

No schema, permission, audit-log or UI change.

- **Sheets are read first and written only when rows are missing.** Activity charts, reviews, mark
  sheets, checklists and content pages used to upsert each row on every view. Missing rows are now
  created with one `createMany({ skipDuplicates: true })`.
- **Saving a review draft** sends one `UPDATE` per distinct set of values instead of one per question.
- **Recent activity** resolves its group scope with one raw `UNION ALL` query instead of 15 queries.
  A new entity that belongs to a group and is audited must be added to `GROUP_ENTITIES` in
  `apps/api/src/modules/activity.ts`.
- **Notification emails** are sent after the response; inbox rows are still awaited. Shutdown waits
  for queued emails (`flushEmails`). When the API runs on Vercel (`VERCEL` set) they are awaited.
  Sign-up and password-reset emails are still awaited everywhere.
- **The bell and the activity panel** poll `GET /api/notifications` and `GET /api/activity`. Do not
  move them back to server actions: Next.js queues those, so a poll delays the user's own saves.

### Open items (need a decision)

- Runtime `DATABASE_URL` uses the transaction pooler with `pgbouncer=true`, which adds round trips
  to every query. The session pooler (port 5432) was 2-4x faster on warm reads in a local benchmark.
- Possible indexes: `Group.guideId`, `GroupMember.userId`, `Competition.groupId`,
  `PaperPublication.groupId`, `PdfExport.groupId`.
- 12 tests fail on `main` and equally on this branch (completion, sponsored, auth, notifications,
  group-info, signoff, schedule). `activity-chart.test.ts` can also fail at random when two
  generated templates get the same `sortOrder`.
