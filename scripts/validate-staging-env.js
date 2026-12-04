/*
 * Validates staging environment configuration for Render (apps/api) and Vercel (apps/web).
 *
 * Usage:
 *   npm run env:validate:staging
 *   node scripts/validate-staging-env.js --render .env.staging.render --vercel .env.staging.vercel
 *
 * Security guarantees:
 * - Never prints secret values, keys, or full database URLs.
 * - Detects missing variables, unreplaced placeholders, NEXT_PUBLIC secret exposure,
 *   production DB/Firebase/origin leaks, and frontend/backend mismatches.
 * - Exits non-zero when any error is found.
 */
const fs = require("node:fs");
const path = require("node:path");
const { parseDbTarget, extractSupabaseRef, sameDbTarget } = require("./migrate-deploy.js");

const DEFAULT_RENDER_PATH = path.resolve(process.cwd(), ".env.staging.render");
const DEFAULT_VERCEL_PATH = path.resolve(process.cwd(), ".env.staging.vercel");

const LEGACY_INSECURE_SEED_PASSWORD = ["hod@", "apcoer", "12"].join("");
const KNOWN_PRODUCTION_ORIGINS = [
  "https://be-logbook.vercel.app",
  "https://be-logbook-api.onrender.com",
];

function stripWrappingQuotes(value) {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseEnvContent(content) {
  const result = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    const rawVal = line.slice(eqIndex + 1);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    result[key] = stripWrappingQuotes(rawVal);
  }
  return result;
}

function isPlaceholder(value) {
  if (!value || !value.trim()) return true;
  const v = value.trim();
  return (
    v.includes("REPLACE_WITH_") ||
    v.includes("replace-with-") ||
    v.includes("your-firebase-project") ||
    v.includes("[project_ref]") ||
    v.includes("[password]") ||
    v.includes("[region]") ||
    v === "replace-me"
  );
}

function extractSupabaseUrlRef(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    const match = /^([a-z0-9_-]+)\.supabase\.co$/i.exec(parsed.hostname);
    return match?.[1]?.toLowerCase() ?? null;
  } catch {
    return null;
  }
}

function normalizeOrigin(rawUrl) {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

function parseOriginList(raw) {
  return (raw || "")
    .split(",")
    .map((item) => normalizeOrigin(item))
    .filter(Boolean);
}

function checkRequiredKeys(scope, envMap, requiredKeys, errors) {
  for (const key of requiredKeys) {
    if (!(key in envMap)) {
      errors.push(`[${scope}] Missing required variable: ${key}`);
      continue;
    }
    const val = (envMap[key] ?? "").trim();
    if (!val) {
      errors.push(`[${scope}] Empty required variable: ${key}`);
      continue;
    }
    if (isPlaceholder(val)) {
      errors.push(`[${scope}] Unreplaced placeholder value in ${key}`);
    }
  }
}

function checkFirebaseAdmin(scope, envMap, errors) {
  const hasJson = Boolean(envMap.FIREBASE_SERVICE_ACCOUNT_KEY?.trim());
  if (hasJson) {
    if (isPlaceholder(envMap.FIREBASE_SERVICE_ACCOUNT_KEY)) {
      errors.push(`[${scope}] Unreplaced placeholder value in FIREBASE_SERVICE_ACCOUNT_KEY`);
    } else {
      try {
        const parsed = JSON.parse(envMap.FIREBASE_SERVICE_ACCOUNT_KEY);
        if (
          parsed.project_id &&
          envMap.FIREBASE_PROJECT_ID &&
          parsed.project_id !== envMap.FIREBASE_PROJECT_ID
        ) {
          errors.push(
            `[${scope}] FIREBASE_SERVICE_ACCOUNT_KEY project_id does not match FIREBASE_PROJECT_ID.`,
          );
        }
      } catch {
        errors.push(`[${scope}] FIREBASE_SERVICE_ACCOUNT_KEY is not valid JSON.`);
      }
    }
    return;
  }

  checkRequiredKeys(scope, envMap, ["FIREBASE_CLIENT_EMAIL", "FIREBASE_PRIVATE_KEY"], errors);
  const email = envMap.FIREBASE_CLIENT_EMAIL?.trim() ?? "";
  const projectId = envMap.FIREBASE_PROJECT_ID?.trim() ?? "";
  if (email && projectId && !isPlaceholder(email) && !isPlaceholder(projectId)) {
    const match = /@([a-z0-9-]+)\.iam\.gserviceaccount\.com$/i.exec(email);
    if (match?.[1] && match[1].toLowerCase() !== projectId.toLowerCase()) {
      errors.push(
        `[${scope}] FIREBASE_CLIENT_EMAIL service account project does not match FIREBASE_PROJECT_ID.`,
      );
    }
  }
}

function checkNextPublicLeaks(scope, envMap, errors) {
  const sensitiveValues = [
    envMap.SUPABASE_SERVICE_ROLE_KEY,
    envMap.API_INTERNAL_SECRET,
    envMap.NEXTAUTH_SECRET,
    envMap.FIREBASE_PRIVATE_KEY,
    envMap.FIREBASE_SERVICE_ACCOUNT_KEY,
    envMap.DATABASE_URL,
    envMap.DIRECT_URL,
    envMap.UPSTASH_REDIS_REST_TOKEN,
  ]
    .map((v) => (v ?? "").trim())
    .filter((v) => v && !isPlaceholder(v));

  for (const [key, rawVal] of Object.entries(envMap)) {
    if (!key.startsWith("NEXT_PUBLIC_")) continue;
    const val = (rawVal ?? "").trim();

    if (/SERVICE_ROLE|PRIVATE_KEY|SECRET|DATABASE_URL|DIRECT_URL|SMTP_PASSWORD|API_KEY/i.test(key)) {
      if (key !== "NEXT_PUBLIC_FIREBASE_API_KEY") {
        errors.push(`[${scope}] Sensitive credential pattern detected in public variable name: ${key}`);
      }
    }

    if (
      val.includes("-----BEGIN") ||
      val.startsWith("sb_secret_") ||
      val.startsWith("postgres://") ||
      val.startsWith("postgresql://")
    ) {
      errors.push(`[${scope}] Secret or private key material detected in ${key}`);
    }

    if (val && sensitiveValues.includes(val)) {
      errors.push(`[${scope}] Server secret value is exposed via ${key}`);
    }
  }
}

function checkProductionContamination(scope, envMap, prodConfig, errors) {
  const prodUrls = [prodConfig.PRODUCTION_DATABASE_URL, prodConfig.PRODUCTION_DIRECT_URL].filter(Boolean);
  for (const dbKey of ["DATABASE_URL", "DIRECT_URL"]) {
    const val = (envMap[dbKey] ?? "").trim();
    if (!val || isPlaceholder(val)) continue;
    for (const prodUrl of prodUrls) {
      if (sameDbTarget(val, prodUrl)) {
        errors.push(`[${scope}] ${dbKey} targets the production database.`);
      }
    }
    if (prodConfig.PRODUCTION_SUPABASE_REF && val.includes(prodConfig.PRODUCTION_SUPABASE_REF)) {
      errors.push(`[${scope}] ${dbKey} references PRODUCTION_SUPABASE_REF.`);
    }
  }

  if (prodConfig.PRODUCTION_SUPABASE_REF) {
    const prodRef = prodConfig.PRODUCTION_SUPABASE_REF.toLowerCase();
    const urlRef = envMap.SUPABASE_URL ? extractSupabaseUrlRef(envMap.SUPABASE_URL) : null;
    if (urlRef === prodRef) {
      errors.push(`[${scope}] SUPABASE_URL points to PRODUCTION_SUPABASE_REF.`);
    }
    if (envMap.STAGING_SUPABASE_REF?.trim().toLowerCase() === prodRef) {
      errors.push(`[${scope}] STAGING_SUPABASE_REF matches PRODUCTION_SUPABASE_REF.`);
    }
  }

  if (prodConfig.PRODUCTION_FIREBASE_PROJECT_ID) {
    const prodFb = prodConfig.PRODUCTION_FIREBASE_PROJECT_ID.trim();
    for (const key of ["FIREBASE_PROJECT_ID", "NEXT_PUBLIC_FIREBASE_PROJECT_ID"]) {
      if (envMap[key]?.trim() === prodFb) {
        errors.push(`[${scope}] ${key} uses PRODUCTION_FIREBASE_PROJECT_ID.`);
      }
    }
  }

  const forbiddenOrigins = new Set([
    ...KNOWN_PRODUCTION_ORIGINS,
    ...(prodConfig.PRODUCTION_ORIGINS || []),
  ]);
  for (const key of ["API_ALLOWED_ORIGINS", "WEB_URL", "ALLOWED_ORIGINS", "NEXTAUTH_URL", "API_BASE_URL"]) {
    const raw = (envMap[key] ?? "").trim();
    if (!raw || isPlaceholder(raw)) continue;
    for (const origin of parseOriginList(raw)) {
      if (forbiddenOrigins.has(origin)) {
        errors.push(`[${scope}] ${key} contains production origin (${origin}).`);
      }
    }
  }

  if (envMap.SEED_HOD_PASSWORD?.trim() === LEGACY_INSECURE_SEED_PASSWORD) {
    errors.push(`[${scope}] SEED_HOD_PASSWORD uses retired hardcoded default password.`);
  }
}

const RENDER_REQUIRED_KEYS = [
  "NODE_ENV",
  "DEPLOY_ENV",
  "DATABASE_URL",
  "DIRECT_URL",
  "STAGING_SUPABASE_REF",
  "API_INTERNAL_SECRET",
  "API_ALLOWED_ORIGINS",
  "WEB_URL",
  "FIREBASE_PROJECT_ID",
  "UPLOAD_PROVIDER",
  "SUPABASE_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
  "SUPABASE_PRIVATE_BUCKET",
  "EMAIL_PROVIDER",
  "EMAIL_FROM",
];

function buildProdConfig(renderEnv, processEnv) {
  return {
    PRODUCTION_SUPABASE_REF:
      processEnv.PRODUCTION_SUPABASE_REF?.trim() ||
      (renderEnv.PRODUCTION_SUPABASE_REF && !isPlaceholder(renderEnv.PRODUCTION_SUPABASE_REF)
        ? renderEnv.PRODUCTION_SUPABASE_REF.trim()
        : undefined),
    PRODUCTION_DATABASE_URL: processEnv.PRODUCTION_DATABASE_URL?.trim(),
    PRODUCTION_DIRECT_URL: processEnv.PRODUCTION_DIRECT_URL?.trim(),
    PRODUCTION_FIREBASE_PROJECT_ID: processEnv.PRODUCTION_FIREBASE_PROJECT_ID?.trim(),
    PRODUCTION_ORIGINS: parseOriginList(
      [processEnv.PRODUCTION_VERCEL_URL, processEnv.PRODUCTION_RENDER_URL]
        .filter(Boolean)
        .join(","),
    ),
  };
}

function validateDbAndStorageTargets(scope, envMap, stagingRef, errors) {
  for (const key of ["DATABASE_URL", "DIRECT_URL"]) {
    const raw = (envMap[key] ?? "").trim();
    if (!raw || isPlaceholder(raw)) continue;
    let parsed;
    try {
      parsed = parseDbTarget(raw);
    } catch {
      errors.push(`[${scope}] ${key} is not a valid PostgreSQL connection URL.`);
      continue;
    }
    const ref = extractSupabaseRef(parsed);
    if (stagingRef && ref && ref !== stagingRef) {
      errors.push(`[${scope}] ${key} Supabase project ref does not match STAGING_SUPABASE_REF.`);
    }
  }

  const sbUrl = (envMap.SUPABASE_URL ?? "").trim();
  if (sbUrl && !isPlaceholder(sbUrl)) {
    if (!normalizeOrigin(sbUrl)) {
      errors.push(`[${scope}] SUPABASE_URL must be a valid HTTP(S) URL.`);
    } else {
      const sbRef = extractSupabaseUrlRef(sbUrl);
      if (stagingRef && sbRef && sbRef !== stagingRef) {
        errors.push(`[${scope}] SUPABASE_URL project ref does not match STAGING_SUPABASE_REF.`);
      }
    }
  }
}

function validateRenderSection(renderEnv, prodConfig, errors, warnings) {
  checkRequiredKeys("render", renderEnv, RENDER_REQUIRED_KEYS, errors);
  checkFirebaseAdmin("render", renderEnv, errors);
  checkNextPublicLeaks("render", renderEnv, errors);
  checkProductionContamination("render", renderEnv, prodConfig, errors);

  if (renderEnv.DEPLOY_ENV && renderEnv.DEPLOY_ENV.trim().toLowerCase() !== "staging") {
    errors.push("[render] DEPLOY_ENV must be set to 'staging'.");
  }
  if (renderEnv.UPLOAD_PROVIDER && renderEnv.UPLOAD_PROVIDER.trim() !== "supabase") {
    errors.push("[render] UPLOAD_PROVIDER must be 'supabase' on Render staging.");
  }
  if (
    renderEnv.API_INTERNAL_SECRET &&
    !isPlaceholder(renderEnv.API_INTERNAL_SECRET) &&
    renderEnv.API_INTERNAL_SECRET.trim().length < 32
  ) {
    errors.push("[render] API_INTERNAL_SECRET must be at least 32 characters.");
  }

  const stagingRef =
    renderEnv.STAGING_SUPABASE_REF && !isPlaceholder(renderEnv.STAGING_SUPABASE_REF)
      ? renderEnv.STAGING_SUPABASE_REF.trim().toLowerCase()
      : null;
  validateDbAndStorageTargets("render", renderEnv, stagingRef, errors);

  const webUrlRaw = (renderEnv.WEB_URL ?? "").trim();
  const webUrlOrigin =
    webUrlRaw && !isPlaceholder(webUrlRaw) ? normalizeOrigin(webUrlRaw) : null;
  if (webUrlRaw && !isPlaceholder(webUrlRaw) && !webUrlOrigin) {
    errors.push("[render] WEB_URL must be a valid HTTP(S) URL.");
  }

  const renderAllowedRaw = (renderEnv.API_ALLOWED_ORIGINS ?? "").trim();
  const renderAllowedTokens =
    renderAllowedRaw && !isPlaceholder(renderAllowedRaw)
      ? renderAllowedRaw.split(",").map((s) => s.trim()).filter(Boolean)
      : [];
  const corsOrigins = [];
  for (const token of renderAllowedTokens) {
    const origin = normalizeOrigin(token);
    if (!origin) {
      errors.push(`[render] API_ALLOWED_ORIGINS contains invalid URL: ${token}`);
    } else {
      corsOrigins.push(origin);
    }
  }
  if (webUrlOrigin && corsOrigins.length > 0 && !corsOrigins.includes(webUrlOrigin)) {
    errors.push("[render] API_ALLOWED_ORIGINS must include WEB_URL origin.");
  }

  if (
    renderEnv.PRODUCTION_SUPABASE_REF &&
    isPlaceholder(renderEnv.PRODUCTION_SUPABASE_REF)
  ) {
    warnings.push(
      "[render] PRODUCTION_SUPABASE_REF still uses a placeholder (optional for Render runtime, recommended before running db:deploy:staging).",
    );
  }
  if (renderEnv.EMAIL_PROVIDER?.trim().toLowerCase() === "console") {
    warnings.push(
      "[render] EMAIL_PROVIDER=console (safe for initial staging; logs verification/reset links to server logs instead of sending email).",
    );
  }

  return { stagingRef, webUrlOrigin, corsOrigins };
}

const VERCEL_REQUIRED_KEYS = [
  "NODE_ENV",
  "DEPLOY_ENV",
  "API_INTERNAL_SECRET",
  "NEXTAUTH_URL",
  "ALLOWED_ORIGINS",
  "NEXTAUTH_SECRET",
  "DATABASE_URL",
  "DIRECT_URL",
  "NEXT_PUBLIC_FIREBASE_API_KEY",
  "NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN",
  "NEXT_PUBLIC_FIREBASE_PROJECT_ID",
  "NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET",
  "NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID",
  "NEXT_PUBLIC_FIREBASE_APP_ID",
  "FIREBASE_PROJECT_ID",
  "UPLOAD_PROVIDER",
  "SUPABASE_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
  "SUPABASE_PRIVATE_BUCKET",
  "SUPABASE_PDF_BUCKET",
];

function isLocalhostOrigin(origin) {
  try {
    const host = new URL(origin).hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1";
  } catch {
    return false;
  }
}

function validateVercelSection(vercelEnv, prodConfig, stagingRef, errors, warnings) {
  checkRequiredKeys("vercel", vercelEnv, VERCEL_REQUIRED_KEYS, errors);

  // Backend API URL on Vercel may use API_BASE_URL, API_SERVICE_URL, or NEXT_PUBLIC_API_URL
  const vercelApiUrl = (
    vercelEnv.API_BASE_URL ||
    vercelEnv.API_SERVICE_URL ||
    vercelEnv.NEXT_PUBLIC_API_URL ||
    ""
  ).trim();
  if (!vercelApiUrl) {
    errors.push("[vercel] Missing required variable: API_BASE_URL");
  } else if (isPlaceholder(vercelApiUrl)) {
    errors.push("[vercel] Unreplaced placeholder value in API_BASE_URL");
  } else {
    const apiOrigin = normalizeOrigin(vercelApiUrl);
    if (!apiOrigin) {
      errors.push("[vercel] API_BASE_URL must be a valid HTTP(S) URL.");
    } else if (isLocalhostOrigin(apiOrigin)) {
      errors.push("[vercel] API_BASE_URL must point to the deployed Render staging URL, not localhost.");
    }
  }

  checkFirebaseAdmin("vercel", vercelEnv, errors);
  checkNextPublicLeaks("vercel", vercelEnv, errors);
  checkProductionContamination("vercel", vercelEnv, prodConfig, errors);

  if (vercelEnv.DEPLOY_ENV && vercelEnv.DEPLOY_ENV.trim().toLowerCase() !== "staging") {
    errors.push("[vercel] DEPLOY_ENV must be set to 'staging'.");
  }
  if (vercelEnv.DISABLE_AUTH?.trim().toLowerCase() === "true") {
    errors.push("[vercel] DISABLE_AUTH must never be true in staging.");
  }
  if (vercelEnv.UPLOAD_PROVIDER && vercelEnv.UPLOAD_PROVIDER.trim() !== "supabase") {
    errors.push("[vercel] UPLOAD_PROVIDER must be 'supabase' on Vercel staging.");
  }
  if (
    vercelEnv.API_INTERNAL_SECRET &&
    !isPlaceholder(vercelEnv.API_INTERNAL_SECRET) &&
    vercelEnv.API_INTERNAL_SECRET.trim().length < 32
  ) {
    errors.push("[vercel] API_INTERNAL_SECRET must be at least 32 characters.");
  }
  if (
    vercelEnv.NEXTAUTH_SECRET &&
    !isPlaceholder(vercelEnv.NEXTAUTH_SECRET) &&
    vercelEnv.NEXTAUTH_SECRET.trim().length < 32
  ) {
    errors.push("[vercel] NEXTAUTH_SECRET must be at least 32 characters.");
  }

  const clientFbProject = (vercelEnv.NEXT_PUBLIC_FIREBASE_PROJECT_ID ?? "").trim();
  const serverFbProject = (vercelEnv.FIREBASE_PROJECT_ID ?? "").trim();
  if (
    clientFbProject &&
    serverFbProject &&
    !isPlaceholder(clientFbProject) &&
    !isPlaceholder(serverFbProject) &&
    clientFbProject !== serverFbProject
  ) {
    errors.push("[vercel] FIREBASE_PROJECT_ID must match NEXT_PUBLIC_FIREBASE_PROJECT_ID.");
  }

  validateDbAndStorageTargets("vercel", vercelEnv, stagingRef, errors);

  // Verify consistent Supabase project ref across Vercel DB + Storage URLs even standalone
  const dbRef = vercelEnv.DATABASE_URL ? extractSupabaseRefSafe(vercelEnv.DATABASE_URL) : null;
  const directRef = vercelEnv.DIRECT_URL ? extractSupabaseRefSafe(vercelEnv.DIRECT_URL) : null;
  const sbUrlRef = vercelEnv.SUPABASE_URL ? extractSupabaseUrlRef(vercelEnv.SUPABASE_URL) : null;
  const uniqueSupabaseRefs = new Set([dbRef, directRef, sbUrlRef].filter(Boolean));
  if (uniqueSupabaseRefs.size > 1) {
    errors.push("[vercel] DATABASE_URL, DIRECT_URL, and SUPABASE_URL must point to the same staging Supabase project.");
  }

  const nextAuthRaw = (vercelEnv.NEXTAUTH_URL ?? "").trim();
  const vercelAllowedRaw = (vercelEnv.ALLOWED_ORIGINS ?? "").trim();

  const nextAuthOrigin =
    nextAuthRaw && !isPlaceholder(nextAuthRaw) ? normalizeOrigin(nextAuthRaw) : null;
  if (nextAuthRaw && !isPlaceholder(nextAuthRaw) && !nextAuthOrigin) {
    errors.push("[vercel] NEXTAUTH_URL must be a valid HTTP(S) URL.");
  } else if (nextAuthOrigin && isLocalhostOrigin(nextAuthOrigin)) {
    errors.push("[vercel] NEXTAUTH_URL must point to the staging Vercel domain, not localhost.");
  }

  const vercelAllowedTokens =
    vercelAllowedRaw && !isPlaceholder(vercelAllowedRaw)
      ? vercelAllowedRaw.split(",").map((s) => s.trim()).filter(Boolean)
      : [];
  const vercelAllowedOrigins = [];
  for (const token of vercelAllowedTokens) {
    const origin = normalizeOrigin(token);
    if (!origin) {
      errors.push(`[vercel] ALLOWED_ORIGINS contains invalid URL: ${token}`);
    } else {
      vercelAllowedOrigins.push(origin);
    }
  }
  if (nextAuthOrigin && vercelAllowedOrigins.length > 0 && !vercelAllowedOrigins.includes(nextAuthOrigin)) {
    errors.push("[vercel] ALLOWED_ORIGINS must include NEXTAUTH_URL origin.");
  }

  if (!vercelEnv.UPSTASH_REDIS_REST_URL?.trim() || !vercelEnv.UPSTASH_REDIS_REST_TOKEN?.trim()) {
    warnings.push(
      "[vercel] UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN are unset (allowed on Vercel Preview, required if running non-preview Production).",
    );
  }

  return { nextAuthOrigin, vercelAllowedOrigins };
}

function extractSupabaseRefSafe(rawUrl) {
  try {
    return extractSupabaseRef(parseDbTarget(rawUrl));
  } catch {
    return null;
  }
}

/**
 * Validates the Render staging environment map standalone without touching production.
 */
function validateRenderStagingEnvMap({ renderEnv, processEnv = process.env }) {
  const errors = [];
  const warnings = [];
  const prodConfig = buildProdConfig(renderEnv, processEnv);
  validateRenderSection(renderEnv, prodConfig, errors, warnings);
  return { ok: errors.length === 0, errors, warnings };
}

/**
 * Validates the Vercel staging environment map standalone without touching production.
 */
function validateVercelStagingEnvMap({ vercelEnv, processEnv = process.env }) {
  const errors = [];
  const warnings = [];
  const prodConfig = buildProdConfig({}, processEnv);
  const stagingRef = processEnv.STAGING_SUPABASE_REF?.trim().toLowerCase() || null;
  validateVercelSection(vercelEnv, prodConfig, stagingRef, errors, warnings);
  return { ok: errors.length === 0, errors, warnings };
}

/**
 * Validates parsed Render and Vercel staging env objects without exposing secret values.
 */
function validateStagingEnvMaps({ renderEnv, vercelEnv, processEnv = process.env }) {
  const errors = [];
  const warnings = [];
  const prodConfig = buildProdConfig(renderEnv, processEnv);

  const { stagingRef, webUrlOrigin, corsOrigins } = validateRenderSection(
    renderEnv,
    prodConfig,
    errors,
    warnings,
  );

  const { nextAuthOrigin, vercelAllowedOrigins } = validateVercelSection(
    vercelEnv,
    prodConfig,
    stagingRef,
    errors,
    warnings,
  );

  // Cross-service consistency checks (Render <-> Vercel)
  if (
    renderEnv.API_INTERNAL_SECRET &&
    vercelEnv.API_INTERNAL_SECRET &&
    !isPlaceholder(renderEnv.API_INTERNAL_SECRET) &&
    !isPlaceholder(vercelEnv.API_INTERNAL_SECRET) &&
    renderEnv.API_INTERNAL_SECRET.trim() !== vercelEnv.API_INTERNAL_SECRET.trim()
  ) {
    errors.push("[consistency] Render and Vercel API_INTERNAL_SECRET values do not match.");
  }

  const fbProjects = [
    ["render.FIREBASE_PROJECT_ID", renderEnv.FIREBASE_PROJECT_ID],
    ["vercel.FIREBASE_PROJECT_ID", vercelEnv.FIREBASE_PROJECT_ID],
    ["vercel.NEXT_PUBLIC_FIREBASE_PROJECT_ID", vercelEnv.NEXT_PUBLIC_FIREBASE_PROJECT_ID],
  ].filter(([, value]) => value && !isPlaceholder(value));

  if (fbProjects.length > 1) {
    const uniqueProjects = new Set(fbProjects.map(([, value]) => value.trim()));
    if (uniqueProjects.size > 1) {
      errors.push("[consistency] Firebase project IDs must match across Render and Vercel.");
    }
  }

  if (
    renderEnv.SUPABASE_URL &&
    vercelEnv.SUPABASE_URL &&
    !isPlaceholder(renderEnv.SUPABASE_URL) &&
    !isPlaceholder(vercelEnv.SUPABASE_URL) &&
    normalizeOrigin(renderEnv.SUPABASE_URL) !== normalizeOrigin(vercelEnv.SUPABASE_URL)
  ) {
    errors.push("[consistency] Render and Vercel SUPABASE_URL values must point to the same staging project.");
  }

  if (
    renderEnv.SUPABASE_PRIVATE_BUCKET &&
    vercelEnv.SUPABASE_PRIVATE_BUCKET &&
    renderEnv.SUPABASE_PRIVATE_BUCKET.trim() !== vercelEnv.SUPABASE_PRIVATE_BUCKET.trim()
  ) {
    errors.push("[consistency] Render and Vercel SUPABASE_PRIVATE_BUCKET names do not match.");
  }

  if (
    renderEnv.DATABASE_URL &&
    vercelEnv.DATABASE_URL &&
    !isPlaceholder(renderEnv.DATABASE_URL) &&
    !isPlaceholder(vercelEnv.DATABASE_URL) &&
    !sameDbTarget(renderEnv.DATABASE_URL, vercelEnv.DATABASE_URL)
  ) {
    errors.push("[consistency] Render and Vercel DATABASE_URL point to different databases.");
  }

  if (nextAuthOrigin && webUrlOrigin && nextAuthOrigin !== webUrlOrigin) {
    errors.push("[consistency] Render WEB_URL origin must match Vercel NEXTAUTH_URL origin.");
  }
  if (nextAuthOrigin && corsOrigins.length > 0 && !corsOrigins.includes(nextAuthOrigin)) {
    errors.push("[consistency] Render API_ALLOWED_ORIGINS must include Vercel NEXTAUTH_URL origin.");
  }
  if (
    vercelAllowedOrigins.length > 0 &&
    corsOrigins.length > 0 &&
    vercelAllowedOrigins.some((origin) => !corsOrigins.includes(origin))
  ) {
    errors.push("[consistency] Render API_ALLOWED_ORIGINS must allow Vercel ALLOWED_ORIGINS.");
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
  };
}

function validateStagingEnvFiles({
  renderPath = DEFAULT_RENDER_PATH,
  vercelPath = DEFAULT_VERCEL_PATH,
  processEnv = process.env,
  renderOnly = false,
  vercelOnly = false,
} = {}) {
  const errors = [];
  if (!vercelOnly && !fs.existsSync(renderPath)) {
    errors.push(`Missing Render staging env file: ${path.basename(renderPath)}`);
  }
  if (!renderOnly && !fs.existsSync(vercelPath)) {
    errors.push(`Missing Vercel staging env file: ${path.basename(vercelPath)}`);
  }
  if (errors.length > 0) {
    return { ok: false, errors, warnings: [] };
  }

  if (renderOnly) {
    const renderEnv = parseEnvContent(fs.readFileSync(renderPath, "utf8"));
    return validateRenderStagingEnvMap({ renderEnv, processEnv });
  }
  if (vercelOnly) {
    const vercelEnv = parseEnvContent(fs.readFileSync(vercelPath, "utf8"));
    return validateVercelStagingEnvMap({ vercelEnv, processEnv });
  }
  const renderEnv = parseEnvContent(fs.readFileSync(renderPath, "utf8"));
  const vercelEnv = parseEnvContent(fs.readFileSync(vercelPath, "utf8"));
  return validateStagingEnvMaps({ renderEnv, vercelEnv, processEnv });
}

function parseCliArgs(argv) {
  const args = {
    renderPath: DEFAULT_RENDER_PATH,
    vercelPath: DEFAULT_VERCEL_PATH,
    renderOnly: argv.includes("--render-only"),
    vercelOnly: argv.includes("--vercel-only"),
  };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--render" && argv[i + 1]) {
      args.renderPath = path.resolve(process.cwd(), argv[++i]);
    } else if (argv[i] === "--vercel" && argv[i + 1]) {
      args.vercelPath = path.resolve(process.cwd(), argv[++i]);
    }
  }
  return args;
}

if (require.main === module) {
  const cli = parseCliArgs(process.argv.slice(2));
  const result = validateStagingEnvFiles(cli);

  for (const warning of result.warnings) {
    console.warn(`[validate-staging-env] WARN: ${warning}`);
  }
  if (!result.ok) {
    for (const error of result.errors) {
      console.error(`[validate-staging-env] ERROR: ${error}`);
    }
    console.error(
      `[validate-staging-env] Failed with ${result.errors.length} error(s). Staging configuration is incomplete or unsafe.`,
    );
    process.exit(1);
  }

  console.log("[validate-staging-env] All staging environment checks passed.");
}

module.exports = {
  isPlaceholder,
  parseEnvContent,
  validateRenderStagingEnvMap,
  validateStagingEnvFiles,
  validateStagingEnvMaps,
  validateVercelStagingEnvMap,
};
