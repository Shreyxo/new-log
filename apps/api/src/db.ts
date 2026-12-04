import { PrismaClient } from "@prisma/client";

/**
 * Validates and returns DATABASE_URL for the API service without any hardcoded
 * production fallback.
 */
export function getApiDatabaseUrl(): string {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) {
    throw new Error(
      "Missing DATABASE_URL environment variable. Configure an explicit PostgreSQL connection string for the API service.",
    );
  }
  return url;
}

/**
 * Validates and returns DIRECT_URL for direct/migration connections without any
 * hardcoded fallback.
 */
export function getApiDirectUrl(): string {
  const url = process.env.DIRECT_URL?.trim();
  if (!url) {
    throw new Error(
      "Missing DIRECT_URL environment variable. Configure an explicit direct PostgreSQL connection string.",
    );
  }
  return url;
}

const globalPrisma = globalThis as typeof globalThis & { beApiPrisma?: PrismaClient };

export function getApiPrismaClient(): PrismaClient {
  const datasourceUrl = getApiDatabaseUrl();

  if (globalPrisma.beApiPrisma) {
    return globalPrisma.beApiPrisma;
  }

  const client = new PrismaClient({
    datasourceUrl,
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });

  if (process.env.NODE_ENV !== "production") {
    globalPrisma.beApiPrisma = client;
  }

  return client;
}

export const prisma: PrismaClient = new Proxy({} as PrismaClient, {
  get(_target, prop, receiver) {
    const client = getApiPrismaClient();
    const value = Reflect.get(client, prop, receiver);
    return typeof value === "function" ? value.bind(client) : value;
  },
});
