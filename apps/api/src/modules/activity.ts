import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";

/**
 * Recent activity feed (F7+). Reads the AuditLog, scoped to what each role may
 * see:
 *   - HOD   -> the whole system
 *   - GUIDE -> the groups assigned to them (plus their own actions and schedule)
 *   - STUDENT -> their own group (plus their own actions and schedule)
 *
 * The AuditLog stores a bare entity/entityId, so group scoping resolves the
 * actor's groups, then their members and invites, and matches those ids.
 */

export type ActivityActor = { id: string; role: string };

export type ActivityItem = {
  id: string;
  action: string;
  entity: string;
  actorName: string;
  /** Human-readable phrase, e.g. "submitted the group for approval". */
  summary: string;
  /** ISO timestamp. */
  at: string;
};

const ACTION_LABELS: Record<string, string> = {
  USER_SIGNUP: "signed up",
  EMAIL_VERIFIED: "verified their email",
  PASSWORD_RESET: "reset their password",
  GUIDE_CREATE: "created a guide account",
  GUIDE_UPDATE: "updated a guide account",
  USER_ACTIVATE: "activated a user",
  USER_DEACTIVATE: "deactivated a user",
  GROUP_CREATE: "created a group",
  GROUP_INVITE: "invited a member",
  GROUP_INVITE_DECLINE: "declined an invitation",
  GROUP_MEMBER_REMOVE: "removed a member",
  GROUP_SUBMIT: "submitted the group for approval",
  GROUP_APPROVE: "approved the group",
  GROUP_REJECT: "rejected the group",
  GROUP_ASSIGN_GUIDE: "assigned a guide",
  GROUP_REASSIGN_GUIDE: "reassigned the guide",
  RULES_ACK: "acknowledged the rules",
  UNDERTAKING_ACCEPT: "accepted the undertaking",
  COVER_UPDATE: "updated the cover sheet",
  MEMBER_UPDATE: "updated group information",
  MEMBER_PHOTO_UPDATE: "updated a member photo",
  SCHEDULE_UPDATE: "updated the schedule",
  TOPIC_SAVE: "saved a project topic",
  TOPIC_SUBMIT: "submitted a project topic",
  TOPIC_SCORE: "scored a project topic",
  TOPIC_APPROVE: "approved a project topic",
  TOPIC_REJECT: "rejected a project topic",
  ENTRY_CONFIRM: "confirmed an activity row",
  ENTRY_VERIFY: "verified an activity row",
  REVIEW_SAVE: "edited a review draft",
  REVIEW_SUBMIT: "submitted a review",
  REVIEW_APPROVE: "approved a review",
  REVIEW_UNLOCK: "unlocked a review",
  MOCK_SAVE: "edited the mock table",
  MOCK_SUBMIT: "submitted the mock table",
  MOCK_APPROVE: "approved the mock table",
  MOCK_UNLOCK: "unlocked the mock table",
  FINAL_SAVE: "edited the final table",
  FINAL_SUBMIT: "submitted the final table",
  FINAL_APPROVE: "approved the final table",
  FINAL_UNLOCK: "unlocked the final table",
  EXAMINER_SAVE: "recorded examiner feedback",
  COMPETITION_CREATE: "added a competition",
  COMPETITION_UPDATE: "updated a competition",
  COMPETITION_DELETE: "deleted a competition",
  COMPETITION_CERTIFICATE: "uploaded a competition certificate",
  PAPER_CREATE: "added a paper",
  PAPER_UPDATE: "updated a paper",
  PAPER_DELETE: "deleted a paper",
  PAPER_FILE: "uploaded a paper file",
  CHECKLIST_SAVE: "updated a checklist",
  CONTENT_SAVE: "updated a content page",
  CONTENT_FILE: "uploaded a content file",
  NOTE_CREATE: "added a note",
  NOTE_UPDATE: "updated a note",
  NOTE_DELETE: "deleted a note",
  GROUP_SPONSORED: "toggled the sponsored flag",
  GROUP_PDF_ALLOW: "allowed PDF generation",
  GROUP_PDF_REVOKE: "revoked PDF permission",
  PDF_GENERATE: "generated the final PDF",
  MEETING_CREATE: "logged a sponsor meeting",
  MEETING_UPDATE: "updated a sponsor meeting",
  MEETING_DELETE: "deleted a sponsor meeting",
  MEETING_SIGN: "signed a sponsor meeting",
  MEETING_GUIDE_SIGN: "countersigned a sponsor meeting",
  MEETING_EXTERNAL_SIGN: "recorded an external guide signature",
  SPONSOR_FEEDBACK_SAVE: "saved the sponsor feedback",
  SPONSOR_SEAL: "uploaded the sponsor seal",
};

function summarise(action: string): string {
  return ACTION_LABELS[action] ?? action.toLowerCase().replace(/_/g, " ");
}

/** Tables whose audit rows belong to a group through their `groupId` column. */
const GROUP_ENTITIES = [
  "GroupMember",
  "GroupInvite",
  "ActivityEntry",
  "TopicProposal",
  "ReviewForm",
  "MarksSheet",
  "ExaminerFeedback",
  "Competition",
  "PaperPublication",
  "Checklist",
  "ContentPage",
  "SponsoredMeeting",
  "SponsorFeedback",
  "PdfExport",
] as const;

/** Builds the Prisma `where` clause that scopes the audit trail to `actor`. */
async function activityWhere(actor: ActivityActor): Promise<Prisma.AuditLogWhereInput> {
  if (actor.role === "HOD") return {};

  // One round trip for every id in the actor's groups: this feed is polled by each open dashboard.
  const myGroups =
    actor.role === "GUIDE"
      ? Prisma.sql`SELECT "id" FROM "Group" WHERE "guideId" = ${actor.id}`
      : Prisma.sql`SELECT "groupId" AS "id" FROM "GroupMember" WHERE "userId" = ${actor.id}`;
  const selects = [
    Prisma.sql`SELECT 'Group' AS "entity", "id" FROM my_groups`,
    ...GROUP_ENTITIES.map((entity) => {
      // Table names come from the constant list above, never from input.
      const table = Prisma.raw(`"${entity}"`);
      return Prisma.sql`SELECT ${Prisma.raw(`'${entity}'`)}, "id" FROM ${table} WHERE "groupId" IN (SELECT "id" FROM my_groups)`;
    }),
  ];
  const rows = await prisma.$queryRaw<{ entity: string; id: string }[]>(
    Prisma.sql`WITH my_groups AS (${myGroups}) ${Prisma.join(selects, " UNION ALL ")}`,
  );

  const idsByEntity = new Map<string, string[]>();
  for (const { entity, id } of rows) {
    const ids = idsByEntity.get(entity);
    if (ids) ids.push(id);
    else idsByEntity.set(entity, [id]);
  }

  return {
    OR: [
      { userId: actor.id },
      { entity: "ScheduleItem" },
      ...Array.from(idsByEntity, ([entity, ids]) => ({ entity, entityId: { in: ids } })),
    ],
  };
}

/** Newest-first activity the actor may see. */
export async function listRecentActivity(actor: ActivityActor, limit = 12): Promise<ActivityItem[]> {
  const take = Math.min(Math.max(limit, 1), 50);

  const logs = await prisma.auditLog.findMany({
    where: await activityWhere(actor),
    orderBy: { timestamp: "desc" },
    take,
    include: { user: { select: { name: true } } },
  });

  return logs.map((log) => ({
    id: log.id,
    action: log.action,
    entity: log.entity,
    actorName: log.user?.name ?? "System",
    summary: summarise(log.action),
    at: log.timestamp.toISOString(),
  }));
}
