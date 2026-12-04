const LEGACY_PRODUCTION_HOD_EMAIL = "rama.gaikwad@abmspcoerpune.org";
const LEGACY_INSECURE_SEED_PASSWORD = ["hod@", "apcoer", "12"].join("");

export type ResolvedSeedConfig = {
  isStaging: boolean;
  environment: "staging" | "default";
  databaseUrl: string;
  projectRef: string | null;
  skipHod: boolean;
  hod: {
    name: string;
    email: string;
    password: string;
    mobile: string;
  } | null;
};

function parseDbUrl(rawUrl: string): { hostname: string; username: string; pathname: string; schema: string } {
  const parsed = new URL(rawUrl);
  return {
    hostname: parsed.hostname.toLowerCase(),
    username: decodeURIComponent(parsed.username || ""),
    pathname: parsed.pathname,
    schema: parsed.searchParams.get("schema") || "public",
  };
}

function extractRef(rawUrl: string): string | null {
  try {
    const info = parseDbUrl(rawUrl);
    const userMatch = /^postgres\.([a-z0-9_-]+)$/i.exec(info.username);
    if (userMatch?.[1]) return userMatch[1].toLowerCase();
    const hostMatch = /^db\.([a-z0-9_-]+)\.supabase\.co$/i.exec(info.hostname);
    if (hostMatch?.[1]) return hostMatch[1].toLowerCase();
    return null;
  } catch {
    return null;
  }
}

function sameTarget(urlA: string | undefined, urlB: string | undefined): boolean {
  if (!urlA || !urlB) return false;
  try {
    const a = parseDbUrl(urlA);
    const b = parseDbUrl(urlB);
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
 * Validates target database isolation and credential requirements before seeding.
 * Never provides hardcoded passwords or falls back to production identities.
 */
export function resolveSeedConfig(
  env: Record<string, string | undefined> = process.env,
  argv: string[] = process.argv.slice(2),
): ResolvedSeedConfig {
  const databaseUrl = env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error("Missing DATABASE_URL environment variable for seeding.");
  }

  try {
    parseDbUrl(databaseUrl);
  } catch {
    throw new Error("DATABASE_URL is not a valid PostgreSQL connection URL.");
  }

  const directUrl = env.DIRECT_URL?.trim();
  const dbRef = extractRef(databaseUrl);
  const directRef = directUrl ? extractRef(directUrl) : null;
  if (dbRef && directRef && dbRef !== directRef) {
    throw new Error("DATABASE_URL and DIRECT_URL reference different Supabase projects.");
  }

  const isStaging =
    argv.includes("--staging") ||
    env.DEPLOY_ENV?.trim().toLowerCase() === "staging" ||
    env.STAGING_SEED?.trim().toLowerCase() === "true";

  if (isStaging) {
    const prodUrls = [env.PRODUCTION_DATABASE_URL?.trim(), env.PRODUCTION_DIRECT_URL?.trim()].filter(
      (value): value is string => Boolean(value),
    );
    for (const prodUrl of prodUrls) {
      if (sameTarget(databaseUrl, prodUrl) || (directUrl && sameTarget(directUrl, prodUrl))) {
        throw new Error(
          "Refusing to seed staging data: DATABASE_URL or DIRECT_URL matches the production database.",
        );
      }
    }

    const stagingRef = env.STAGING_SUPABASE_REF?.trim();
    const prodRef = env.PRODUCTION_SUPABASE_REF?.trim();

    if (
      prodRef &&
      (
        (stagingRef && stagingRef.toLowerCase() === prodRef.toLowerCase()) ||
        dbRef === prodRef.toLowerCase() ||
        directRef === prodRef.toLowerCase() ||
        databaseUrl.includes(prodRef) ||
        Boolean(directUrl && directUrl.includes(prodRef))
      )
    ) {
      throw new Error(
        "Refusing to seed staging data: target references PRODUCTION_SUPABASE_REF.",
      );
    }

    if (!stagingRef) {
      throw new Error("Staging seeding requires STAGING_SUPABASE_REF as an explicit target guard.");
    }

    const normalizedStagingRef = stagingRef.toLowerCase();
    if (
      (dbRef && dbRef !== normalizedStagingRef) ||
      (!dbRef && !databaseUrl.includes(stagingRef))
    ) {
      throw new Error("Staging seed aborted: DATABASE_URL does not match STAGING_SUPABASE_REF.");
    }
    if (
      directUrl &&
      ((directRef && directRef !== normalizedStagingRef) ||
        (!directRef && !directUrl.includes(stagingRef)))
    ) {
      throw new Error("Staging seed aborted: DIRECT_URL does not match STAGING_SUPABASE_REF.");
    }
  }

  const skipHod = env.SEED_SKIP_HOD?.trim().toLowerCase() === "true";
  if (skipHod) {
    return {
      isStaging,
      environment: isStaging ? "staging" : "default",
      databaseUrl,
      projectRef: directRef || dbRef || env.STAGING_SUPABASE_REF?.trim().toLowerCase() || null,
      skipHod: true,
      hod: null,
    };
  }

  const email = env.SEED_HOD_EMAIL?.trim().toLowerCase() ?? "";
  const password = env.SEED_HOD_PASSWORD?.trim() ?? "";

  if (!email || !password) {
    throw new Error(
      "Missing SEED_HOD_EMAIL or SEED_HOD_PASSWORD. Provide explicit non-production credentials via environment variables (or set SEED_SKIP_HOD=true to seed reference templates only).",
    );
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("SEED_HOD_EMAIL must be a valid email address.");
  }

  if (isStaging && email === LEGACY_PRODUCTION_HOD_EMAIL) {
    throw new Error(
      "Staging seed aborted: SEED_HOD_EMAIL must use a dedicated staging test identity, not the production HOD email.",
    );
  }

  if (password.length < 8) {
    throw new Error("SEED_HOD_PASSWORD must be at least 8 characters long.");
  }

  if (password === LEGACY_INSECURE_SEED_PASSWORD) {
    throw new Error(
      "SEED_HOD_PASSWORD cannot use the retired hardcoded default password. Generate a unique password for this environment.",
    );
  }

  return {
    isStaging,
    environment: isStaging ? "staging" : "default",
    databaseUrl,
    projectRef: directRef || dbRef || env.STAGING_SUPABASE_REF?.trim().toLowerCase() || null,
    skipHod: false,
    hod: {
      name: env.SEED_HOD_NAME?.trim() || (isStaging ? "Staging Test HOD" : "Department HOD"),
      email,
      password,
      mobile: env.SEED_HOD_MOBILE?.trim() || "9000000001",
    },
  };
}
