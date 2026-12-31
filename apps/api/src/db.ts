import { PrismaClient } from "@prisma/client";

const defaultDbUrl =
  "postgresql://postgres.zhlsxqbdrdctiwdaeuuq:Shreyas%40311238@aws-0-eu-west-1.pooler.supabase.com:6543/postgres?pgbouncer=true&connection_limit=5&pool_timeout=30&sslmode=require";

if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = defaultDbUrl;
}

const globalPrisma = globalThis as typeof globalThis & { beApiPrisma?: PrismaClient };

export const prisma =
  globalPrisma.beApiPrisma ??
  new PrismaClient({
    datasourceUrl: process.env.DATABASE_URL || defaultDbUrl,
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });

if (process.env.NODE_ENV !== "production") globalPrisma.beApiPrisma = prisma;
