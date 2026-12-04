/**
 * Seed: HOD and system templates (schedule, activity templates, review templates + questions).
 * Run with: npm run db:seed
 */
import { loadEnvFile } from "node:process";
import { PrismaClient } from "@prisma/client";
import { hashPassword } from "../apps/api/src/password";
import { SCHEDULE_SEED } from "./seed-data/schedule";
import { ACTIVITY_SEED } from "./seed-data/activity";
import { REVIEW_SEED } from "./seed-data/reviews";
import { resolveSeedConfig } from "./seed-config";

try {
  loadEnvFile(".env");
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}

const seedConfig = resolveSeedConfig(process.env, process.argv.slice(2));
const prisma = new PrismaClient({
  datasourceUrl: seedConfig.databaseUrl,
});

async function main() {
  console.log(
    `[seed] Starting idempotent seed (env=${seedConfig.environment} ref=${seedConfig.projectRef ?? "custom"})`,
  );

  if (seedConfig.hod) {
    const passwordHash = await hashPassword(seedConfig.hod.password);
    const now = new Date();

    await prisma.user.upsert({
      where: { email: seedConfig.hod.email },
      update: {
        name: seedConfig.hod.name,
        role: "HOD",
        mobile: seedConfig.hod.mobile,
        passwordHash,
        active: true,
        emailVerified: true,
        emailVerifiedAt: now,
      },
      create: {
        name: seedConfig.hod.name,
        email: seedConfig.hod.email,
        role: "HOD",
        mobile: seedConfig.hod.mobile,
        passwordHash,
        emailVerified: true,
        emailVerifiedAt: now,
        createdVia: "HOD_CREATED",
        active: true,
      },
    });
    console.log(`[seed] HOD upserted: ${seedConfig.hod.email}`);
  } else {
    console.log("[seed] Skipping HOD account creation (SEED_SKIP_HOD=true).");
  }

  // ------------------------------------------------------------------ schedule
  for (const row of SCHEDULE_SEED) {
    await prisma.scheduleItem.upsert({
      where: { term_sortOrder: { term: row.term, sortOrder: row.sortOrder } },
      update: { description: row.description },
      create: { term: row.term, sortOrder: row.sortOrder, description: row.description },
    });
  }

  // ------------------------------------------------------------------ activity
  for (const row of ACTIVITY_SEED) {
    await prisma.activityTemplate.upsert({
      where: { month_sortOrder: { month: row.month, sortOrder: row.sortOrder } },
      update: { text: row.text },
      create: { month: row.month, sortOrder: row.sortOrder, text: row.text },
    });
  }

  // ------------------------------------------------------------------ reviews
  for (const template of REVIEW_SEED) {
    const saved = await prisma.reviewTemplate.upsert({
      where: { reviewType: template.reviewType },
      update: { title: template.title, term: template.term, order: template.order, hasDateColumn: template.hasDateColumn },
      create: {
        term: template.term,
        reviewType: template.reviewType,
        title: template.title,
        order: template.order,
        hasDateColumn: template.hasDateColumn,
      },
    });
    for (let index = 0; index < template.questions.length; index += 1) {
      const text = template.questions[index]!;
      await prisma.reviewQuestion.upsert({
        where: { templateId_questionNo: { templateId: saved.id, questionNo: index + 1 } },
        update: { text },
        create: { templateId: saved.id, questionNo: index + 1, text },
      });
    }
  }

  console.log(
    `[seed] Seeding complete (env=${seedConfig.environment} ref=${seedConfig.projectRef ?? "custom"}${seedConfig.hod ? ` hod=${seedConfig.hod.email}` : ""})`,
  );
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
