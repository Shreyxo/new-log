import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db.js";
import { toJson } from "../json.js";
import { ApiDomainError } from "../errors.js";
import { onEntryConfirmed, onEntryVerified, triggerNotifyIfReadyForPdf } from "./notifications.js";

export const ACTIVITY_MONTHS = ["june", "july", "august", "september", "october", "november", "december", "january", "february", "march", "may-june"] as const;
export type ActivityMonth = (typeof ACTIVITY_MONTHS)[number];
const confirmEntrySchema = z.object({
  entryId: z.string().min(1),
  date: z.string().trim().max(60, "Date is too long").default(""),
  statusText: z.enum(["COMPLETE", "INCOMPLETE"]),
});
const verifyEntrySchema = z.object({ entryId: z.string().min(1) });
const updateEntryDateSchema = z.object({
  entryId: z.string().min(1),
  date: z.string().trim().max(60, "Date is too long").default(""),
});

/**
 * Activity charts (F9). One `ActivityEntry` per group per seeded template:
 *   student confirms a row (date + Complete/Incomplete) -> the assigned guide
 *   (reviewer) verifies it. Editing a guide-verified row resets it to
 *   STUDENT_CONFIRMED, clears the guide countersign and keeps a history row,
 *   so a fresh verification is required (master prompt rule 7).
 *
 * Reads and writes are permission-checked here, never in the UI.
 */

export type ActivityChartActor = { id: string; role: string };

async function logAction(
  input: { userId: string; action: string; entity: string; entityId: string; before?: unknown; after?: unknown },
  tx: Prisma.TransactionClient,
) {
  await tx.auditLog.create({
    data: {
      userId: input.userId,
      action: input.action,
      entity: input.entity,
      entityId: input.entityId,
      before: input.before === undefined ? null : toJson(input.before),
      after: input.after === undefined ? null : toJson(input.after),
    },
  });
}

export type ChartSign = { name: string | null; at: string | null };

export type ChartEntry = {
  id: string;
  sortOrder: number;
  text: string;
  date: string;
  status: string;
  statusText: "COMPLETE" | "INCOMPLETE" | null;
  studentSign: ChartSign | null;
  guideSign: ChartSign | null;
};

export type MonthChart = {
  group: {
    id: string;
    groupNo: string | null;
    status: string;
    guideId: string | null;
  };
  guideName: string | null;
  month: ActivityMonth;
  entries: ChartEntry[];
};

/** Group statuses in which charts may be confirmed or verified (rule 12: ACTIVE). */
const CHART_OPEN_STATUSES = ["ACTIVE", "READY_FOR_PDF", "PDF_ALLOWED"];

export function chartsOpen(groupStatus: string): boolean {
  return CHART_OPEN_STATUSES.includes(groupStatus);
}

export function isChartMonth(value: string): value is ActivityMonth {
  return (ACTIVITY_MONTHS as readonly string[]).includes(value);
}

function findMonthEntries(groupId: string, month: ActivityMonth) {
  return prisma.activityEntry.findMany({
    where: { groupId, month },
    include: {
      template: { select: { sortOrder: true, text: true } },
      studentConfirmedBy: { select: { name: true } },
      guideVerifiedBy: { select: { name: true } },
    },
    orderBy: { template: { sortOrder: "asc" } },
  });
}

/** The month's rows; first materializes one PLANNED entry per missing template. */
async function loadMonthEntries(groupId: string, month: ActivityMonth) {
  const [templates, entries] = await Promise.all([
    prisma.activityTemplate.findMany({
      where: { month },
      orderBy: { sortOrder: "asc" },
      select: { id: true },
    }),
    findMonthEntries(groupId, month),
  ]);
  const existing = new Set(entries.map((entry) => entry.templateId));
  const missing = templates.filter((template) => !existing.has(template.id));
  if (missing.length === 0) return entries;

  await prisma.activityEntry.createMany({
    data: missing.map((template) => ({ groupId, templateId: template.id, month, status: "PLANNED" })),
    skipDuplicates: true,
  });
  return findMonthEntries(groupId, month);
}

/** One month chart for a group, with entries and both e-signatures. */
export async function getMonthChart(actor: ActivityChartActor, groupId: string, month: ActivityMonth): Promise<MonthChart> {
  if (!isChartMonth(month)) {
    throw new ApiDomainError("INVALID_INPUT", "Unknown activity month");
  }
  const [group, membership] = await Promise.all([
    prisma.group.findUnique({
      where: { id: groupId },
      include: { guide: { select: { name: true } } },
    }),
    actor.role === "STUDENT"
      ? prisma.groupMember.findFirst({ where: { groupId, userId: actor.id }, select: { id: true } })
      : null,
  ]);
  if (!group) throw new ApiDomainError("GROUP_NOT_FOUND", "Group not found");
  if (actor.role === "STUDENT") {
    if (!membership) throw new ApiDomainError("FORBIDDEN", "You cannot view another group's activity chart");
  } else if (actor.role === "GUIDE" && group.guideId !== actor.id) {
    throw new ApiDomainError("FORBIDDEN", "Only the assigned guide can view this group's activity chart");
  } else if (!["GUIDE", "HOD"].includes(actor.role)) {
    throw new ApiDomainError("FORBIDDEN", "You cannot view activity charts");
  }

  const entries = await loadMonthEntries(groupId, month);

  return {
    group: {
      id: group.id,
      groupNo: group.groupNo ?? null,
      status: group.status,
      guideId: group.guideId ?? null,
    },
    guideName: group.guide?.name ?? null,
    month,
    entries: entries.map((entry) => ({
      id: entry.id,
      sortOrder: entry.template.sortOrder,
      text: entry.template.text,
      date: entry.date ?? "",
      status: entry.status,
      statusText: (entry.statusText as "COMPLETE" | "INCOMPLETE" | null) ?? null,
      studentSign: entry.studentConfirmedAt
        ? {
            name: entry.studentConfirmedBy?.name ?? null,
            at: entry.studentConfirmedAt.toISOString(),
          }
        : null,
      guideSign: entry.guideVerifiedAt
        ? {
            name: entry.guideVerifiedBy?.name ?? null,
            at: entry.guideVerifiedAt.toISOString(),
          }
        : null,
    })),
  };
}

/** The single group a student belongs to (charts are kept against it). */
export async function getStudentChartGroupId(actor: ActivityChartActor): Promise<string | null> {
  if (actor.role !== "STUDENT") throw new ApiDomainError("FORBIDDEN", "Only students can view the student activity chart");
  const membership = await prisma.groupMember.findFirst({
    where: { userId: actor.id },
    select: { groupId: true },
  });
  return membership?.groupId ?? null;
}

/** Assigned groups with their entries, for the guide verification index. */
export async function listGuideChartGroups(actor: ActivityChartActor) {
  if (actor.role !== "GUIDE" && actor.role !== "HOD") {
    throw new ApiDomainError("FORBIDDEN", "Only guides can view their activity groups");
  }
  return prisma.group.findMany({
    where: { guideId: actor.id },
    orderBy: { groupNo: "asc" },
    include: { activityEntries: { select: { id: true, month: true, status: true } } },
  });
}

/** Every group with its entries, for the HOD activity index. */
export async function listChartQueue(actor: ActivityChartActor) {
  if (actor.role !== "HOD") throw new ApiDomainError("FORBIDDEN", "Only the Head of Department can view the activity queue");
  return prisma.group.findMany({
    orderBy: { updatedAt: "desc" },
    include: {
      guide: { select: { name: true } },
      activityEntries: { select: { id: true, month: true, status: true } },
    },
  });
}

async function myStudentGroup(actor: ActivityChartActor) {
  if (actor.role !== "STUDENT") {
    throw new ApiDomainError("FORBIDDEN", "Only students of the group can confirm activity entries");
  }
  const membership = await prisma.groupMember.findFirst({
    where: { userId: actor.id },
    include: { group: true },
  });
  if (!membership) throw new ApiDomainError("NO_GROUP", "You are not in a group yet");
  return membership.group;
}

async function assertChartOpen(group: { status: string }) {
  if (group.status === "PDF_GENERATED") {
    throw new ApiDomainError("LOCKED", "The log book is locked after the final PDF is generated");
  }
  if (!chartsOpen(group.status)) {
    throw new ApiDomainError(
      "NOT_ACTIVE",
      "Activity charts unlock once the HOD approves the group and assigns a guide",
    );
  }
}

export type UpdateDateResult = {
  status: string;
  date: string;
  guideCleared: boolean;
};

/**
 * Persists a student's date edit without requiring Confirm on a PLANNED row.
 * If the row was already guide-verified, editing resets it to STUDENT_CONFIRMED
 * and records a history row (master rule 7).
 */
export async function updateEntryDate(actor: ActivityChartActor, input: unknown): Promise<UpdateDateResult> {
  const group = await myStudentGroup(actor);
  await assertChartOpen(group);

  const parsed = updateEntryDateSchema.safeParse(input);
  if (!parsed.success) {
    throw new ApiDomainError("INVALID_INPUT", parsed.error.issues[0]?.message ?? "Invalid input");
  }
  const { entryId, date } = parsed.data;

  const entry = await prisma.activityEntry.findUnique({ where: { id: entryId } });
  if (!entry || entry.groupId !== group.id) {
    throw new ApiDomainError("NOT_FOUND", "That activity row does not belong to your group");
  }

  const normalized = date || null;
  if ((entry.date ?? null) === normalized) {
    return { status: entry.status, date: entry.date ?? "", guideCleared: false };
  }

  const wasVerified = entry.status === "GUIDE_VERIFIED";
  const snapshot = wasVerified
    ? {
        date: entry.date,
        status: entry.status,
        statusText: entry.statusText,
        studentConfirmedAt: entry.studentConfirmedAt?.toISOString() ?? null,
        studentConfirmedById: entry.studentConfirmedById,
        guideVerifiedAt: entry.guideVerifiedAt?.toISOString() ?? null,
        guideVerifiedById: entry.guideVerifiedById,
        version: entry.version,
      }
    : null;

  const data: Prisma.ActivityEntryUpdateInput = {
    date: normalized,
    version: { increment: 1 },
    ...(wasVerified
      ? {
          status: "STUDENT_CONFIRMED",
          guideVerifiedAt: null,
          guideVerifiedById: null,
        }
      : {}),
  };

  return prisma.$transaction(async (tx) => {
    if (snapshot) {
      await tx.activityEntryHistory.create({
        data: { entryId: entry.id, snapshot: toJson(snapshot), changedById: actor.id },
      });
    }
    const updated = await tx.activityEntry.update({ where: { id: entry.id }, data });
    await logAction(
      {
        userId: actor.id,
        action: "ENTRY_DATE_UPDATE",
        entity: "ActivityEntry",
        entityId: entry.id,
        before: { date: entry.date, status: entry.status, wasVerified },
        after: { date: updated.date, status: updated.status },
      },
      tx,
    );
    return {
      status: updated.status,
      date: updated.date ?? "",
      guideCleared: wasVerified,
    };
  });
}

export type ConfirmResult = {
  status: string;
  date: string;
  studentName: string | null;
  studentConfirmedAt: string;
};

export async function confirmEntry(actor: ActivityChartActor, input: unknown): Promise<ConfirmResult> {
  const group = await myStudentGroup(actor);
  await assertChartOpen(group);

  const parsed = confirmEntrySchema.safeParse(input);
  if (!parsed.success) {
    throw new ApiDomainError("INVALID_INPUT", parsed.error.issues[0]?.message ?? "Invalid input");
  }
  const { entryId, date, statusText } = parsed.data;

  const [entry, confirmer] = await Promise.all([
    prisma.activityEntry.findUnique({ where: { id: entryId } }),
    prisma.user.findUnique({ where: { id: actor.id }, select: { name: true } }),
  ]);
  if (!entry || entry.groupId !== group.id) {
    throw new ApiDomainError("NOT_FOUND", "That activity row does not belong to your group");
  }

  const wasVerified = entry.status === "GUIDE_VERIFIED";
  const needsHistory = entry.status !== "PLANNED";
  const snapshot = needsHistory
    ? {
        date: entry.date,
        status: entry.status,
        statusText: entry.statusText,
        studentConfirmedAt: entry.studentConfirmedAt?.toISOString() ?? null,
        studentConfirmedById: entry.studentConfirmedById,
        guideVerifiedAt: entry.guideVerifiedAt?.toISOString() ?? null,
        guideVerifiedById: entry.guideVerifiedById,
        version: entry.version,
      }
    : null;

  const data = {
    date: date || null,
    statusText,
    status: "STUDENT_CONFIRMED",
    studentConfirmedAt: new Date(),
    studentConfirmedById: actor.id,
    // Editing a guide-verified row resets it and requires a fresh countersign.
    guideVerifiedAt: null,
    guideVerifiedById: null,
    version: { increment: 1 },
  };

  const result = await prisma.$transaction(async (tx) => {
    if (snapshot) {
      await tx.activityEntryHistory.create({
        data: { entryId: entry.id, snapshot: toJson(snapshot), changedById: actor.id },
      });
    }
    const updated = await tx.activityEntry.update({ where: { id: entry.id }, data });
    await logAction(
      {
        userId: actor.id,
        action: "ENTRY_CONFIRM",
        entity: "ActivityEntry",
        entityId: entry.id,
        before: {
          date: entry.date,
          status: entry.status,
          statusText: entry.statusText,
          wasVerified,
        },
        after: { date: data.date, status: data.status, statusText },
      },
      tx,
    );
    return {
      status: updated.status,
      date: updated.date ?? "",
      studentName: confirmer?.name ?? null,
      studentConfirmedAt: updated.studentConfirmedAt?.toISOString() ?? new Date().toISOString(),
    };
  });

  await onEntryConfirmed(group.id, entry.month, {
    groupNo: group.groupNo,
    guideId: group.guideId,
  });

  return result;
}

export type VerifyResult = {
  status: string;
  guideName: string | null;
  guideVerifiedAt: string;
};

export async function verifyEntry(actor: ActivityChartActor, input: unknown): Promise<VerifyResult> {
  const parsed = verifyEntrySchema.safeParse(input);
  if (!parsed.success) {
    throw new ApiDomainError("INVALID_INPUT", parsed.error.issues[0]?.message ?? "Invalid input");
  }

  if (actor.role !== "GUIDE" && actor.role !== "HOD") {
    throw new ApiDomainError("FORBIDDEN", "Only the project guide can verify an activity entry");
  }
  const entry = await prisma.activityEntry.findUnique({
    where: { id: parsed.data.entryId },
    include: {
      group: {
        select: {
          id: true,
          status: true,
          guideId: true,
          groupNo: true,
          guide: { select: { name: true } },
          members: { select: { userId: true } },
        },
      },
    },
  });
  if (!entry) throw new ApiDomainError("NOT_FOUND", "That activity row does not exist");
  if (entry.group.guideId !== actor.id) {
    throw new ApiDomainError("FORBIDDEN", "Only the project guide assigned to this group can verify its entries");
  }
  await assertChartOpen(entry.group);
  if (entry.status === "PLANNED") {
    throw new ApiDomainError("INVALID_STATE", "The student must confirm the entry before verification");
  }
  if (entry.status === "GUIDE_VERIFIED") {
    throw new ApiDomainError("INVALID_STATE", "This entry is already verified");
  }

  const guideName = entry.group.guide?.name ?? null;

  const result = await prisma.$transaction(async (tx) => {
    const updated = await tx.activityEntry.update({
      where: { id: entry.id },
      data: {
        status: "GUIDE_VERIFIED",
        guideVerifiedAt: new Date(),
        guideVerifiedById: actor.id,
        version: { increment: 1 },
      },
    });
    await logAction(
      {
        userId: actor.id,
        action: "ENTRY_VERIFY",
        entity: "ActivityEntry",
        entityId: entry.id,
        before: { status: entry.status },
        after: { status: updated.status },
      },
      tx,
    );
    return {
      status: updated.status,
      guideName,
      guideVerifiedAt: updated.guideVerifiedAt?.toISOString() ?? new Date().toISOString(),
    };
  });

  await onEntryVerified(entry.group.id, entry.month, {
    groupNo: entry.group.groupNo,
    memberIds: entry.group.members.map((member) => member.userId),
  });
  triggerNotifyIfReadyForPdf(entry.group.id);

  return result;
}
