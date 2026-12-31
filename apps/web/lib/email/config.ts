/**
 * Centralized email configuration for the web workspace.
 *
 * Delivery is Brevo Transactional Email API over HTTPS (POST
 * https://api.brevo.com/v3/smtp/email) via native fetch — no SMTP transport
 * is used anywhere. Provider selection:
 *   - EMAIL_PROVIDER="noop"      : discard silently (automated tests).
 *   - EMAIL_PROVIDER="console"   : print to the server console (local dev only;
 *                                  never resolves in production — see below).
 *   - EMAIL_PROVIDER="brevo-api" (or "brevo"): Brevo REST API.
 *   - unset: Brevo when BREVO_API_KEY is set; in production Brevo is selected
 *     unconditionally so a missing key fails loudly at send time instead of
 *     ever falling back to another transport; in development it falls back to
 *     the console provider so a local OTP flow still works without a key.
 *
 * Required for real delivery: BREVO_API_KEY and a verified sender
 * (BREVO_SENDER_EMAIL, optional BREVO_SENDER_NAME). Legacy EMAIL_FROM is
 * still honoured as a sender fallback outside production.
 * BREVO_SANDBOX=true adds Brevo's `X-Sib-Sandbox: drop` payload header:
 * Brevo validates the request and returns a messageId but sends nothing and
 * writes no log. Sandbox is refused in production.
 *
 * Deployment environment (APP_ENV / ENVIRONMENT, else NODE_ENV):
 *   - production: EMAIL_PROVIDER must be brevo-api; console/noop are rejected;
 *     BREVO_API_KEY and BREVO_SENDER_EMAIL are mandatory (no EMAIL_FROM
 *     fallback); BREVO_SANDBOX must be off. Render's production service runs
 *     NODE_ENV=production, so with APP_ENV unset it is treated as production.
 *   - staging: like production (brevo-api only, no console/noop) but sandbox
 *     is allowed, so a staging service on Render sets APP_ENV=staging to run
 *     BREVO_SANDBOX=true validation and BREVO_SANDBOX=false live-send tests.
 *   - development/test: console/noop remain available; without a Brevo key
 *     the provider falls back to console.
 */

export type EmailProviderType = "brevo-api" | "console" | "noop";

export type AppEnvironment = "development" | "test" | "staging" | "production";

/**
 * Identifies the deployment environment. APP_ENV (or ENVIRONMENT) wins;
 * otherwise NODE_ENV decides, with "production" as the production/Renders
 * default. Render runs every service with NODE_ENV=production, so a staging
 * service must explicitly set APP_ENV=staging — APP_ENV=production (or an
 * unset APP_ENV on NODE_ENV=production) can never use sandbox or console/noop.
 */
export function appEnvironment(): AppEnvironment {
  const explicit = (
    process.env.APP_ENV ||
    process.env.ENVIRONMENT ||
    ""
  )
    .trim()
    .toLowerCase();

  if (explicit) {
    if (explicit === "production" || explicit === "prod") return "production";
    if (explicit === "staging" || explicit === "stage") return "staging";
    if (explicit === "development" || explicit === "dev") return "development";
    if (explicit === "test") return "test";
    throw new Error(
      `Unknown APP_ENV "${explicit}". Use development, test, staging, or production.`,
    );
  }

  const nodeEnv = (process.env.NODE_ENV || "").trim().toLowerCase();
  if (nodeEnv === "production") return "production";
  if (nodeEnv === "test") return "test";
  return "development";
}

export function isProductionEnvironment(): boolean {
  return appEnvironment() === "production";
}

export interface BrevoConfig {
  apiKey: string;
  sender: SenderAddress;
  sandbox: boolean;
}

export interface SenderAddress {
  name: string;
  email: string;
  raw: string;
}

const DEFAULT_SENDER_NAME = "Digital BE Project Logbook";

function parseBool(raw: string | undefined): boolean {
  const value = (raw ?? "").trim().toLowerCase();
  return value === "true" || value === "1" || value === "yes";
}

export function emailProvider(): EmailProviderType {
  const envProvider = (process.env.EMAIL_PROVIDER || "").trim().toLowerCase();
  const environment = appEnvironment();
  const deployed = environment === "production" || environment === "staging";

  if (deployed) {
    // Production (and staging on production-like hosting): Brevo API only.
    // console would print OTPs to logs and noop would silently drop them —
    // both are rejected here instead of being honoured.
    if (envProvider === "console" || envProvider === "noop") {
      throw new Error(
        `EMAIL_PROVIDER=${envProvider} is not allowed in ${environment}: set EMAIL_PROVIDER=brevo-api (console/noop are for local development and tests only).`,
      );
    }
    if (envProvider && envProvider !== "brevo-api" && envProvider !== "brevo") {
      throw new Error(
        `Unknown EMAIL_PROVIDER "${envProvider}" in ${environment}: use "brevo-api".`,
      );
    }
    // Even when EMAIL_PROVIDER is unset, deployed environments resolve to
    // Brevo; getBrevoConfig() then fails loudly if key/sender are missing.
    // There is no fallback to console, noop, or any SMTP transport.
    return "brevo-api";
  }

  if (envProvider === "noop" || envProvider === "console") {
    return envProvider;
  }
  if (envProvider === "brevo-api" || envProvider === "brevo") {
    return "brevo-api";
  }
  if (envProvider) {
    // No silent fallback: an unknown/legacy provider (e.g. "gmail", "smtp",
    // "resend") is a configuration error, never a reason to send via SMTP.
    throw new Error(
      `Unknown EMAIL_PROVIDER "${envProvider}". Use "brevo-api", "console", or "noop".`,
    );
  }

  if (process.env.BREVO_API_KEY?.trim()) {
    return "brevo-api";
  }

  return "console";
}

export function isConsoleProvider(): boolean {
  return emailProvider() === "console";
}

export function isBrevoSandbox(): boolean {
  return parseBool(process.env.BREVO_SANDBOX);
}

function parseLegacyEmailFrom(raw: string): SenderAddress | null {
  const match = raw.match(/^(?:(?:"?([^"]*)"?\s*)?<?([^>]+)>?)$/);
  if (match) {
    const name = match[1]?.trim() || DEFAULT_SENDER_NAME;
    const email = match[2]?.trim().toLowerCase() || "";
    if (email.includes("@")) {
      return { name, email, raw };
    }
    return null;
  }
  if (raw.includes("@")) {
    return { name: DEFAULT_SENDER_NAME, email: raw.toLowerCase(), raw };
  }
  return null;
}

/**
 * Resolves the Brevo sender. BREVO_SENDER_EMAIL is authoritative; the display
 * name comes from BREVO_SENDER_NAME, then a legacy EMAIL_FROM display name,
 * then the default. Legacy EMAIL_FROM alone works outside production; in
 * production BREVO_SENDER_EMAIL is mandatory (no fallback).
 */
export function getSenderAddress(): SenderAddress {
  const senderEmail = process.env.BREVO_SENDER_EMAIL?.trim().toLowerCase() || "";
  const legacyRaw = (process.env.EMAIL_FROM || "").trim();
  const legacy = legacyRaw ? parseLegacyEmailFrom(legacyRaw) : null;

  if (!senderEmail && isProductionEnvironment()) {
    throw new Error(
      "Missing BREVO_SENDER_EMAIL: BREVO_SENDER_EMAIL must be set in production (a Brevo-verified sender; the EMAIL_FROM fallback is not accepted in production).",
    );
  }

  if (senderEmail) {
    if (!senderEmail.includes("@")) {
      throw new Error("Invalid BREVO_SENDER_EMAIL address: must contain \"@\".");
    }
    const name =
      process.env.BREVO_SENDER_NAME?.trim() || legacy?.name || DEFAULT_SENDER_NAME;
    return { name, email: senderEmail, raw: `"${name}" <${senderEmail}>` };
  }

  if (legacy) {
    return legacy;
  }

  throw new Error(
    "Missing sender address: set BREVO_SENDER_EMAIL (a Brevo-verified sender) or EMAIL_FROM.",
  );
}

export function getBrevoConfig(): BrevoConfig {
  const apiKey = process.env.BREVO_API_KEY?.trim() || "";
  if (!apiKey) {
    throw new Error(
      "Missing Brevo API key: BREVO_API_KEY must be set to send email.",
    );
  }

  const sandbox = isBrevoSandbox();
  // Refused only in true production. A staging deployment (APP_ENV=staging,
  // even with NODE_ENV=production on Render) may validate requests in
  // sandbox mode and send live test mail with BREVO_SANDBOX=false.
  if (sandbox && isProductionEnvironment()) {
    throw new Error(
      "BREVO_SANDBOX must not be enabled in production: Brevo would drop (not deliver) OTP emails. Use APP_ENV=staging for sandbox testing.",
    );
  }

  return { apiKey, sender: getSenderAddress(), sandbox };
}
