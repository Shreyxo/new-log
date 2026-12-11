import type { Transporter } from "nodemailer";
import { emailProvider, getSenderAddress, getSmtpConfig } from "./config.js";

export interface SendEmailInput {
  to: string;
  subject: string;
  text: string;
  html?: string;
  recipientName?: string;
}

export interface SendEmailResult {
  messageId?: string;
  provider: string;
  durationMs: number;
}

let cachedTransporter: Transporter | null = null;
let lastSmtpConfigKey = "";

async function getOrCreateGmailTransporter(): Promise<Transporter> {
  const config = getSmtpConfig();
  const configKey = `${config.user}:${config.pass.length}`;

  if (cachedTransporter && lastSmtpConfigKey === configKey) {
    return cachedTransporter;
  }

  const { default: nodemailer } = await import("nodemailer");

  cachedTransporter = nodemailer.createTransport({
    service: "gmail",
    auth: {
      user: config.user,
      pass: config.pass,
    },
    connectionTimeout: 15000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  });

  lastSmtpConfigKey = configKey;
  return cachedTransporter;
}

async function sendViaGmail(
  input: SendEmailInput,
  startTime: number,
): Promise<SendEmailResult> {
  const config = getSmtpConfig();
  const sender = getSenderAddress();
  const transporter = await getOrCreateGmailTransporter();

  const fromEmail = sender.email || config.user;
  const info = await transporter.sendMail({
    from: `"${sender.name}" <${fromEmail}>`,
    to: input.to,
    subject: input.subject,
    text: input.text,
    html: input.html,
  });

  return {
    messageId: info?.messageId,
    provider: "gmail",
    durationMs: Date.now() - startTime,
  };
}

function sendViaConsole(input: SendEmailInput, startTime: number): SendEmailResult {
  console.info(
    [
      "",
      "─────────────────────────── DEV EMAIL ───────────────────────────",
      `To:      ${input.to}`,
      `Subject: ${input.subject}`,
      "",
      input.text,
      "─────────────────────────────────────────────────────────────────",
      "",
    ].join("\n"),
  );
  return {
    messageId: `dev-${Date.now()}`,
    provider: "console",
    durationMs: Date.now() - startTime,
  };
}

export async function sendEmail(input: SendEmailInput): Promise<SendEmailResult> {
  const startTime = Date.now();
  const provider = emailProvider();

  if (provider === "noop") {
    return { provider: "noop", durationMs: 0 };
  }

  if (provider === "console") {
    return sendViaConsole(input, startTime);
  }

  return sendViaGmail(input, startTime);
}

export async function verifySmtpHealth(): Promise<{ ok: boolean; error?: string }> {
  try {
    const transporter = await getOrCreateGmailTransporter();
    await transporter.verify();
    return { ok: true };
  } catch (error: unknown) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
