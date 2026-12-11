/**
 * Centralized Gmail SMTP email configuration for API workspace.
 *
 * Reads SMTP_USER and SMTP_PASS from environment variables:
 *   - If EMAIL_PROVIDER="noop" (automated tests), emails are discarded silently.
 *   - If SMTP_USER and SMTP_PASS are both set, sends via Nodemailer Gmail transport.
 *   - If either is empty in development (NODE_ENV !== "production"), prints the OTP/email to the terminal.
 *   - If either is empty in production (NODE_ENV === "production"), fails with an error.
 */

export type EmailProviderType = "gmail" | "console" | "noop";

export interface SmtpConfig {
  user: string;
  pass: string;
}

export interface SenderAddress {
  name: string;
  email: string;
  raw: string;
}

export function emailProvider(): EmailProviderType {
  const envProvider = (process.env.EMAIL_PROVIDER || "").trim().toLowerCase();
  if (envProvider === "noop") {
    return "noop";
  }

  const user = process.env.SMTP_USER?.trim() || "";
  const pass = process.env.SMTP_PASS?.trim() || "";
  if (user && pass) {
    return "gmail";
  }

  if (process.env.NODE_ENV === "production") {
    return "gmail";
  }

  return "console";
}

export function isConsoleProvider(): boolean {
  return emailProvider() === "console";
}

export function getSmtpConfig(): SmtpConfig {
  const user = process.env.SMTP_USER?.trim() || "";
  const pass = process.env.SMTP_PASS?.trim() || "";

  if (!user || !pass) {
    throw new Error(
      "Missing Gmail SMTP credentials: SMTP_USER and SMTP_PASS must be set.",
    );
  }

  return { user, pass };
}

export function getSenderAddress(): SenderAddress {
  const raw = (process.env.EMAIL_FROM || "").trim();
  const fallbackEmail = process.env.SMTP_USER?.trim().toLowerCase() || "no-reply@apcoer.edu.in";

  if (!raw) {
    return {
      name: "Digital BE Project Logbook",
      email: fallbackEmail,
      raw: `Digital BE Project Logbook <${fallbackEmail}>`,
    };
  }

  const match = raw.match(/^(?:(?:"?([^"]*)"?\s*)?<?([^>]+)>?)$/);
  if (match) {
    const name = match[1]?.trim() || "Digital BE Project Logbook";
    const email = match[2]?.trim().toLowerCase() || "";
    if (email && email.includes("@")) {
      return { name, email, raw };
    }
  }

  if (raw.includes("@")) {
    return { name: "Digital BE Project Logbook", email: raw.toLowerCase(), raw };
  }

  throw new Error(`Invalid EMAIL_FROM address: "${raw}". Must contain a valid email address.`);
}
