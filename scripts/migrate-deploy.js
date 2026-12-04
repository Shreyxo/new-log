/*
 * Production and staging migration entrypoint.
 *
 * Prisma Migrate takes a session-level advisory lock. Supabase's session pooler
 * can keep that server session alive after the migration engine exits, leaving
 * the lock idle and making the next deploy wait on `pg_advisory_lock(72707369)`.
 * Before deploying, clear only an *idle* holder of Prisma's migration lock; an
 * active migration is never terminated. Then run `prisma migrate deploy`.
 *
 * Failures exit with a non-zero status code so broken migrations halt deploys.
 */
const { execSync } = require("node:child_process");
const { PrismaClient } = require("@prisma/client");

const MIGRATION_LOCK_KEY = 72707369;

function parseDbTarget(rawUrl) {
  const parsed = new URL(rawUrl);
  return {
    hostname: parsed.hostname.toLowerCase(),
    port: parsed.port || "5432",
    username: decodeURIComponent(parsed.username || ""),
    pathname: parsed.pathname,
    schema: parsed.searchParams.get("schema") || "public",
  };
}

function sameDbTarget(urlA, urlB) {
  if (!urlA || !urlB) return false;
  try {
    const a = parseDbTarget(urlA);
    const b = parseDbTarget(urlB);
    return (
      a.hostname === b.hostname &&
      a.username === b.username &&
      a.pathname === b.pathname &&
      a.schema === b.schema
    );
  } catch {
    return urlA.trim() === urlB.trim();
  }
}

/**
 * Validates migration target safety before running Prisma migrations.
 * Throws if DATABASE_URL is missing or if a staging migration attempts
 * to target a production database or lacks explicit staging target verification.
 */
function assertSafeMigrationTarget(env = process.env, argv = process.argv.slice(2)) {
  const databaseUrl = env.DATABASE_URL?.trim();
  const directUrl = env.DIRECT_URL?.trim();
  if (!databaseUrl) {
    throw new Error("Missing DATABASE_URL environment variable for prisma migrate deploy.");
  }

  let dbInfo;
  try {
    dbInfo = parseDbTarget(databaseUrl);
  } catch {
    throw new Error("DATABASE_URL is not a valid database connection URL.");
  }

  const isStaging =
    argv.includes("--staging") ||
    env.DEPLOY_ENV?.trim().toLowerCase() === "staging" ||
    env.MIGRATE_TARGET?.trim().toLowerCase() === "staging";

  if (!isStaging) {
    return { isStaging: false, hostname: dbInfo.hostname, schema: dbInfo.schema };
  }

  const prodUrls = [env.PRODUCTION_DATABASE_URL?.trim(), env.PRODUCTION_DIRECT_URL?.trim()].filter(Boolean);
  for (const prodUrl of prodUrls) {
    if (sameDbTarget(databaseUrl, prodUrl) || (directUrl && sameDbTarget(directUrl, prodUrl))) {
      throw new Error(
        "Refusing to run staging migrations: DATABASE_URL or DIRECT_URL matches the production database.",
      );
    }
  }

  const prodRef = env.PRODUCTION_SUPABASE_REF?.trim();
  if (
    prodRef &&
    (databaseUrl.includes(prodRef) || (directUrl && directUrl.includes(prodRef)))
  ) {
    throw new Error(
      "Refusing to run staging migrations: connection string references PRODUCTION_SUPABASE_REF.",
    );
  }

  const stagingRef = env.STAGING_SUPABASE_REF?.trim();
  const expectedHost = env.EXPECTED_DB_HOST?.trim().toLowerCase();
  const expectedSchema = env.EXPECTED_DB_SCHEMA?.trim();
  const stagingUrl = env.STAGING_DATABASE_URL?.trim();

  if (!stagingRef && !expectedHost && !expectedSchema && !stagingUrl) {
    throw new Error(
      "Staging migrations require an explicit target guard: set STAGING_SUPABASE_REF, EXPECTED_DB_HOST, EXPECTED_DB_SCHEMA, or STAGING_DATABASE_URL.",
    );
  }

  if (stagingRef) {
    if (!databaseUrl.includes(stagingRef)) {
      throw new Error("Staging migration aborted: DATABASE_URL does not match STAGING_SUPABASE_REF.");
    }
    if (directUrl && !directUrl.includes(stagingRef)) {
      throw new Error("Staging migration aborted: DIRECT_URL does not match STAGING_SUPABASE_REF.");
    }
  }

  if (expectedHost && dbInfo.hostname !== expectedHost) {
    throw new Error(
      `Staging migration aborted: DATABASE_URL host (${dbInfo.hostname}) does not match EXPECTED_DB_HOST (${expectedHost}).`,
    );
  }

  if (expectedSchema && dbInfo.schema !== expectedSchema) {
    throw new Error(
      `Staging migration aborted: DATABASE_URL schema (${dbInfo.schema}) does not match EXPECTED_DB_SCHEMA (${expectedSchema}).`,
    );
  }

  if (stagingUrl && !sameDbTarget(databaseUrl, stagingUrl)) {
    throw new Error("Staging migration aborted: DATABASE_URL does not match STAGING_DATABASE_URL.");
  }

  return { isStaging: true, hostname: dbInfo.hostname, schema: dbInfo.schema };
}

async function clearIdleMigrationLock(directUrl) {
  if (!directUrl) return;

  const prisma = new PrismaClient({
    datasources: { db: { url: directUrl } },
  });
  try {
    const holders = await prisma.$queryRawUnsafe(
      `SELECT l.pid::text AS pid
         FROM pg_locks l
         JOIN pg_stat_activity a ON a.pid = l.pid
        WHERE l.locktype = 'advisory'
          AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
          AND l.objid = ${MIGRATION_LOCK_KEY}
          AND l.granted
          AND a.state = 'idle'
          AND a.state_change < now() - interval '2 minutes'`,
    );

    for (const holder of holders) {
      const pid = Number(holder.pid);
      if (!Number.isSafeInteger(pid)) continue;
      await prisma.$queryRawUnsafe(
        `SELECT pg_terminate_backend(${pid}::int)`,
      );
      console.log(`[migrate] cleared idle Prisma migration lock held by pid ${pid}`);
    }
  } catch (error) {
    // A lock-cleanup failure must not stop a legitimate migration.
    console.warn(`[migrate] lock cleanup skipped: ${error.message}`);
  } finally {
    await prisma.$disconnect();
  }
}

async function runMigrateDeploy({
  env = process.env,
  argv = process.argv.slice(2),
  execFn = execSync,
  clearLockFn = clearIdleMigrationLock,
} = {}) {
  const target = assertSafeMigrationTarget(env, argv);
  console.log(
    `[migrate] Running prisma migrate deploy (${target.isStaging ? "staging" : "default"} host=${target.hostname} schema=${target.schema})`,
  );
  await clearLockFn(env.DIRECT_URL);
  execFn("npx prisma migrate deploy", { stdio: "inherit", env });
  console.log("[migrate] prisma migrate deploy finished successfully.");
}

if (require.main === module) {
  runMigrateDeploy().catch((error) => {
    console.error("[migrate] Migration failed:", error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}

module.exports = {
  assertSafeMigrationTarget,
  parseDbTarget,
  runMigrateDeploy,
  sameDbTarget,
};
