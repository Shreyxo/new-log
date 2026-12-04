import { PrismaClient } from "@prisma/client";

/**
 * Validates and returns DATABASE_URL without any hardcoded production fallback.
 */
export function getDatabaseUrl(): string {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) {
    throw new Error(
      "Missing DATABASE_URL environment variable. Configure an explicit PostgreSQL connection string; refusing to fall back to any default database.",
    );
  }
  return url;
}

/**
 * Validates and returns DIRECT_URL for direct/migration connections without any
 * hardcoded fallback.
 */
export function getDirectUrl(): string {
  const url = process.env.DIRECT_URL?.trim();
  if (!url) {
    throw new Error(
      "Missing DIRECT_URL environment variable. Configure an explicit direct PostgreSQL connection string for Prisma migrations.",
    );
  }
  return url;
}

/**
 * Prisma singleton. Next.js hot-reloads modules in development, which would
 * otherwise open a new pool on every reload. Instantiation is deferred until
 * first use so static build analysis does not fail before runtime env injection.
 */
const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

export function getPrismaClient(): PrismaClient {
  const datasourceUrl = getDatabaseUrl();

  if (globalForPrisma.prisma) {
    return globalForPrisma.prisma;
  }

  const client = new PrismaClient({
    datasourceUrl,
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });

  if (process.env.NODE_ENV !== "production") {
    globalForPrisma.prisma = client;
  }

  return client;
}

export const prisma: PrismaClient = new Proxy({} as PrismaClient, {
  get(_target, prop, receiver) {
    const client = getPrismaClient();
    const value = Reflect.get(client, prop, receiver);
    return typeof value === "function" ? value.bind(client) : value;
  },
});
