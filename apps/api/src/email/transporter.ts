import { emailProvider, getBrevoConfig, type BrevoConfig } from "./config.js";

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
  /**
   * True when Brevo accepted the request in sandbox mode. Sandbox requests
   * are validated by Brevo but deliberately NOT delivered and NOT logged by
   * Brevo, so acceptance must never be reported as delivery.
   */
  sandbox?: boolean;
  /** True only when Brevo accepted a non-sandbox send request. Acceptance by
   * the API is still not a guarantee of inbox delivery (see Brevo logs). */
  accepted?: boolean;
}

export interface BrevoPayload {
  sender: { name: string; email: string };
  to: { email: string; name?: string }[];
  subject: string;
  textContent: string;
  htmlContent?: string;
  headers?: Record<string, string>;
}

/** Error thrown for a rejected Brevo API request. Carries the HTTP status so
 * callers can distinguish auth/config failures without parsing messages. The
 * message never contains the API key, the email body, or any OTP. */
export class BrevoApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "BrevoApiError";
    this.status = status;
    this.code = code;
  }
}

const BREVO_SEND_URL = "https://api.brevo.com/v3/smtp/email";
const BREVO_TIMEOUT_MS = 15_000;

/**
 * Builds the Brevo transactional payload. Recovered from the historical
 * `sendViaBrevoApi` (commits 9e09840 / 011b7af) and extended with Brevo
 * sandbox support: when `sandbox` is true the payload carries the
 * `X-Sib-Sandbox: drop` header documented by Brevo, which makes Brevo
 * validate the request without delivering or logging the email.
 */
export function buildBrevoPayload(input: SendEmailInput, config: BrevoConfig): BrevoPayload {
  return {
    sender: { name: config.sender.name, email: config.sender.email },
    to: [
      {
        email: input.to.trim().toLowerCase(),
        ...(input.recipientName ? { name: input.recipientName.trim() } : {}),
      },
    ],
    subject: input.subject,
    textContent: input.text,
    ...(input.html ? { htmlContent: input.html } : {}),
    ...(config.sandbox ? { headers: { "X-Sib-Sandbox": "drop" } } : {}),
  };
}

/**
 * Sends one email via the Brevo Transactional Email REST API over HTTPS.
 * Throws BrevoApiError on a non-2xx response (with Brevo's status/code and a
 * sanitized message) and a plain Error on timeout/network failure. There is
 * deliberately no fallback to any other transport on failure.
 */
async function sendViaBrevoApi(
  input: SendEmailInput,
  startTime: number,
): Promise<SendEmailResult> {
  const config = getBrevoConfig();
  const payload = buildBrevoPayload(input, config);

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), BREVO_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetch(BREVO_SEND_URL, {
      method: "POST",
      headers: {
        "api-key": config.apiKey,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timeoutId);
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error("Brevo API request timed out after 15 seconds.");
    }
    throw new Error(
      `Brevo API request failed (network): ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  clearTimeout(timeoutId);

  const data = (await response.json().catch(() => ({}))) as {
    messageId?: string;
    message?: string;
    code?: string;
  };

  if (!response.ok) {
    // Log status/code only — never the payload (it may contain an OTP).
    console.error(
      `[EMAIL_BREVO_API_ERROR] status=${response.status} code=${data.code ?? "unknown"} sandbox=${config.sandbox}`,
    );
    throw new BrevoApiError(
      response.status,
      data.message
        ? `Brevo REST API rejected the email (${response.status}): ${data.message}`
        : `Brevo REST API rejected the email (${response.status}).`,
      data.code,
    );
  }

  return {
    messageId: data.messageId,
    provider: "brevo-api",
    durationMs: Date.now() - startTime,
    sandbox: config.sandbox,
    accepted: true,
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

  const result = await sendViaBrevoApi(input, startTime);
  // Log API acceptance only — never confirmed delivery. Inbox delivery (or
  // bounce) is observable solely in Brevo's transactional logs.
  if (result.sandbox) {
    console.warn(
      `[EMAIL_SANDBOX] Brevo accepted email request (sandbox) for domain=@${input.to.split("@")[1] ?? "unknown"} (messageId=${result.messageId ?? "n/a"}); no email was delivered.`,
    );
  } else {
    console.info(
      `[EMAIL_BREVO] Brevo accepted email request for domain=@${input.to.split("@")[1] ?? "unknown"} provider=${result.provider} durationMs=${result.durationMs}`,
    );
  }
  return result;
}

/**
 * Verifies Brevo API credentials via GET /v3/account. A 2xx only proves the
 * key is valid — it does not prove the sender is verified or that mail will
 * be delivered. Never logs the API key.
 */
export async function verifyBrevoHealth(): Promise<{ ok: boolean; error?: string }> {
  try {
    const config = getBrevoConfig();
    const response = await fetch("https://api.brevo.com/v3/account", {
      headers: { "api-key": config.apiKey, accept: "application/json" },
    });
    if (!response.ok) {
      return { ok: false, error: `Brevo account check failed (${response.status}).` };
    }
    return { ok: true };
  } catch (error: unknown) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
