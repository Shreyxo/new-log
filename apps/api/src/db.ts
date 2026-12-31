import { PrismaClient } from "@prisma/client";

// No hard-coded fallback connection string: DATABASE_URL must be configured
// explicitly per deployment (see apps/web/lib/prisma.ts). A silent fallback
// to another project's database can split users across databases.

const globalPrisma = globalThis as typeof globalThis & { beApiPrisma?: PrismaClient };

export const prisma =
  globalPrisma.beApiPrisma ??
  new PrismaClient({
    datasourceUrl: process.env.DATABASE_URL,
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });

if (process.env.NODE_ENV !== "production") globalPrisma.beApiPrisma = prisma;
