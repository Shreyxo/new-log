import { PrismaClient } from "@prisma/client";

// No hard-coded fallback connection string: DATABASE_URL must be configured
// explicitly per deployment (staging web must point at the same staging
// project as the staging API). A silent fallback to another project's
// database broke login-after-verification (NextAuth JWT validation and the
// direct-DB login fallback looked in the wrong database). Missing env now
// fails loudly via Prisma instead of silently using the wrong database.

/**
 * Prisma singleton. Next.js hot-reloads modules in development, which would
 * otherwise open a new pool on every reload.
 */
const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    datasourceUrl: process.env.DATABASE_URL,
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
