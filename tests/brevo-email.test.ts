import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildBrevoPayload,
  BrevoApiError,
  sendEmail,
  type BrevoConfig,
} from "../apps/api/src/email/transporter";
import {
  appEnvironment,
  emailProvider,
  getBrevoConfig,
} from "../apps/api/src/email/config";
import { sendVerificationEmail } from "../apps/api/src/email/send-verification";
import { emailProvider as webEmailProvider } from "../apps/web/lib/email/config";

/**
 * Brevo transport unit tests. `fetch` is mocked: these prove the request
 * Brevo receives (URL, auth header, payload, sandbox header) and the error
 * handling — they do NOT prove real inbox delivery, which additionally
 * requires a verified Brevo sender/domain and BREVO_SANDBOX=false.
 */

const ENV_KEYS = [
  "EMAIL_PROVIDER",
  "BREVO_API_KEY",
  "BREVO_SENDER_EMAIL",
  "BREVO_SENDER_NAME",
  "BREVO_SANDBOX",
  "EMAIL_FROM",
  "NODE_ENV",
  "APP_ENV",
  "ENVIRONMENT",
] as const;

let prevEnv: Record<string, string | undefined>;
let fetchMock: ReturnType<typeof vi.fn>;

function brevoResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  prevEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  process.env.EMAIL_PROVIDER = "brevo-api";
  process.env.BREVO_API_KEY = "test-brevo-key-do-not-print";
  process.env.BREVO_SENDER_EMAIL = "no-reply@apcoer.edu.in";
  process.env.BREVO_SENDER_NAME = "Digital BE Project Logbook";
  process.env.BREVO_SANDBOX = "false";
  delete process.env.EMAIL_FROM;
  delete process.env.APP_ENV;
  delete process.env.ENVIRONMENT;
  (process.env as Record<string, string | undefined>).NODE_ENV = "test";
  fetchMock = vi.fn(async () => brevoResponse(201, { messageId: "<test@smtp-relay>" }));
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const key of ENV_KEYS) {
    if (prevEnv[key] === undefined) delete process.env[key];
    else process.env[key] = prevEnv[key];
  }
});

describe("Brevo payload construction (recovered sendViaBrevoApi shape)", () => {
  const liveConfig: BrevoConfig = {
    apiKey: "test-brevo-key-do-not-print",
    sender: { name: "Digital BE Project Logbook", email: "no-reply@apcoer.edu.in", raw: "" },
    sandbox: false,
  };

  it("builds sender/to/subject/text/html without a sandbox header when live", () => {
    const payload = buildBrevoPayload(
      {
        to: "Student@Apcoer.edu.in",
        recipientName: "Test Student",
        subject: "Verify Your Email",
        text: "Your code is 123456",
        html: "<p>Your code is 123456</p>",
      },
      liveConfig,
    );
    expect(payload.sender).toEqual({
      name: "Digital BE Project Logbook",
      email: "no-reply@apcoer.edu.in",
    });
    expect(payload.to).toEqual([{ email: "student@apcoer.edu.in", name: "Test Student" }]);
    expect(payload.subject).toBe("Verify Your Email");
    expect(payload.textContent).toContain("123456");
    expect(payload.htmlContent).toContain("123456");
    expect(payload.headers).toBeUndefined();
  });

  it("adds Brevo's X-Sib-Sandbox: drop header in sandbox mode", () => {
    const payload = buildBrevoPayload(
      { to: "student@apcoer.edu.in", subject: "OTP", text: "123456" },
      { ...liveConfig, sandbox: true },
    );
    expect(payload.headers).toEqual({ "X-Sib-Sandbox": "drop" });
  });
});

describe("Brevo sendEmail over HTTPS (mocked fetch)", () => {
  it("POSTs to api.brevo.com/v3/smtp/email with the api-key header and reports acceptance, not delivery", async () => {
    const result = await sendEmail({
      to: "student@apcoer.edu.in",
      recipientName: "Test Student",
      subject: "Verify Your Email — Digital BE Project Logbook",
      text: "Your 6-digit code is 123456",
      html: "<p>123456</p>",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.brevo.com/v3/smtp/email");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["api-key"]).toBe(
      "test-brevo-key-do-not-print",
    );
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body.sender).toEqual({
      name: "Digital BE Project Logbook",
      email: "no-reply@apcoer.edu.in",
    });
    expect(body.headers).toBeUndefined();

    expect(result.provider).toBe("brevo-api");
    expect(result.accepted).toBe(true);
    expect(result.sandbox).toBe(false);
    expect(result.messageId).toBe("<test@smtp-relay>");
  });

  it("marks sandbox sends as sandbox (Brevo validates but does not deliver)", async () => {
    process.env.BREVO_SANDBOX = "true";
    const result = await sendEmail({
      to: "student@apcoer.edu.in",
      subject: "OTP",
      text: "123456",
    });
    expect(result.sandbox).toBe(true);
    expect(result.accepted).toBe(true);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as { headers?: Record<string, string> };
    expect(body.headers?.["X-Sib-Sandbox"]).toBe("drop");
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("no email was delivered"));
  });

  it("sends the real verification OTP email content through Brevo", async () => {
    await sendVerificationEmail({
      to: "student@apcoer.edu.in",
      name: "Test Student",
      otp: "482913",
    });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as {
      subject: string;
      textContent: string;
      htmlContent?: string;
    };
    expect(body.subject).toContain("Verify Your Email");
    expect(body.textContent).toContain("482913");
    expect(body.htmlContent).toContain("482913");
  });

  it("throws BrevoApiError with status (and no OTP or API key) on a 401", async () => {
    fetchMock.mockResolvedValueOnce(
      brevoResponse(401, { code: "unauthorized", message: "Authentication failed" }),
    );
    const err = await sendEmail({
      to: "student@apcoer.edu.in",
      subject: "OTP",
      text: "Your code is 123456",
    }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(BrevoApiError);
    expect((err as BrevoApiError).status).toBe(401);
    expect((err as BrevoApiError).code).toBe("unauthorized");
    expect((err as Error).message).not.toContain("123456");
    expect((err as Error).message).not.toContain("test-brevo-key-do-not-print");
    const logged = (console.error as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => String(c[0]))
      .join("\n");
    expect(logged).not.toContain("123456");
    expect(logged).not.toContain("test-brevo-key-do-not-print");
  });

  it("reports timeouts as a plain error and never silently falls back", async () => {
    const abort = new Error("aborted");
    abort.name = "AbortError";
    fetchMock.mockRejectedValueOnce(abort);
    await expect(
      sendEmail({ to: "student@apcoer.edu.in", subject: "OTP", text: "123456" }),
    ).rejects.toThrow(/timed out/i);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("fails before any network call when BREVO_API_KEY is missing", async () => {
    process.env.BREVO_API_KEY = "";
    await expect(
      sendEmail({ to: "student@apcoer.edu.in", subject: "OTP", text: "123456" }),
    ).rejects.toThrow(/BREVO_API_KEY/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses sandbox mode in production", () => {
    process.env.BREVO_SANDBOX = "true";
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    expect(() => getBrevoConfig()).toThrow(/BREVO_SANDBOX/i);
  });

  it("rejects legacy EMAIL_PROVIDER values instead of falling back to SMTP", () => {
    process.env.EMAIL_PROVIDER = "gmail";
    expect(() => emailProvider()).toThrow(/Unknown EMAIL_PROVIDER/i);
    process.env.EMAIL_PROVIDER = "smtp";
    expect(() => emailProvider()).toThrow(/Unknown EMAIL_PROVIDER/i);
  });

  it("web mirror selects the same Brevo provider", () => {
    expect(webEmailProvider()).toBe("brevo-api");
    expect(emailProvider()).toBe("brevo-api");
  });
});

describe("B3: production provider enforcement", () => {
  function asProduction() {
    process.env.APP_ENV = "production";
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
  }

  it("rejects EMAIL_PROVIDER=console in production (and never calls the network)", async () => {
    asProduction();
    process.env.EMAIL_PROVIDER = "console";
    expect(() => emailProvider()).toThrow(/not allowed in production/i);
    await expect(
      sendEmail({ to: "student@apcoer.edu.in", subject: "OTP", text: "123456" }),
    ).rejects.toThrow(/not allowed in production/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects EMAIL_PROVIDER=noop in production (and never calls the network)", async () => {
    asProduction();
    process.env.EMAIL_PROVIDER = "noop";
    expect(() => emailProvider()).toThrow(/not allowed in production/i);
    await expect(
      sendEmail({ to: "student@apcoer.edu.in", subject: "OTP", text: "123456" }),
    ).rejects.toThrow(/not allowed in production/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects unknown providers in production", () => {
    asProduction();
    process.env.EMAIL_PROVIDER = "gmail";
    expect(() => emailProvider()).toThrow(/Unknown EMAIL_PROVIDER.*production/i);
  });

  it("rejects missing BREVO_API_KEY in production", () => {
    asProduction();
    process.env.BREVO_API_KEY = "";
    expect(emailProvider()).toBe("brevo-api");
    expect(() => getBrevoConfig()).toThrow(/BREVO_API_KEY/i);
  });

  it("rejects missing BREVO_SENDER_EMAIL in production even when EMAIL_FROM is set", () => {
    asProduction();
    process.env.BREVO_SENDER_EMAIL = "";
    process.env.EMAIL_FROM = "Legacy Sender <legacy@example.com>";
    expect(() => getBrevoConfig()).toThrow(/BREVO_SENDER_EMAIL/i);
  });

  it("accepts a valid production Brevo configuration", () => {
    asProduction();
    process.env.EMAIL_PROVIDER = "brevo-api";
    expect(appEnvironment()).toBe("production");
    expect(emailProvider()).toBe("brevo-api");
    const config = getBrevoConfig();
    expect(config.apiKey).toBe("test-brevo-key-do-not-print");
    expect(config.sender.email).toBe("no-reply@apcoer.edu.in");
    expect(config.sandbox).toBe(false);
  });

  it("treats NODE_ENV=production without APP_ENV as production (Render default)", () => {
    delete process.env.APP_ENV;
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    process.env.EMAIL_PROVIDER = "console";
    expect(appEnvironment()).toBe("production");
    expect(() => emailProvider()).toThrow(/not allowed in production/i);
  });

  it("refuses sandbox when APP_ENV=production even if NODE_ENV is not production", () => {
    process.env.APP_ENV = "production";
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";
    process.env.BREVO_SANDBOX = "true";
    expect(() => getBrevoConfig()).toThrow(/BREVO_SANDBOX/i);
  });

  it("allows sandbox and live sends on a staging deployment (Render NODE_ENV=production, APP_ENV=staging)", async () => {
    process.env.APP_ENV = "staging";
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    process.env.EMAIL_PROVIDER = "brevo-api";

    process.env.BREVO_SANDBOX = "true";
    expect(appEnvironment()).toBe("staging");
    expect(emailProvider()).toBe("brevo-api");
    expect(getBrevoConfig().sandbox).toBe(true);

    // Controlled live send: sandbox off must be a valid staging configuration.
    process.env.BREVO_SANDBOX = "false";
    expect(getBrevoConfig().sandbox).toBe(false);
    const result = await sendEmail({
      to: "student@apcoer.edu.in",
      subject: "OTP",
      text: "123456",
    });
    expect(result.accepted).toBe(true);
    expect(result.sandbox).toBe(false);
  });

  it("still allows console and noop in development", async () => {
    delete process.env.APP_ENV;
    (process.env as Record<string, string | undefined>).NODE_ENV = "development";

    process.env.EMAIL_PROVIDER = "console";
    expect(emailProvider()).toBe("console");
    const consoleResult = await sendEmail({
      to: "student@apcoer.edu.in",
      subject: "OTP",
      text: "Your code is 123456",
    });
    expect(consoleResult.provider).toBe("console");

    process.env.EMAIL_PROVIDER = "noop";
    expect(emailProvider()).toBe("noop");
    const noopResult = await sendEmail({
      to: "student@apcoer.edu.in",
      subject: "OTP",
      text: "123456",
    });
    expect(noopResult.provider).toBe("noop");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("S4: acceptance is not reported as delivery", () => {
  function loggedText(): string {
    const info = (console.info as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => c.map(String).join(" "))
      .join("\n");
    const warn = (console.warn as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => c.map(String).join(" "))
      .join("\n");
    return `${info}\n${warn}`;
  }

  it("logs 'Brevo accepted email request' — never 'sent'/'delivered' — for a live send", async () => {
    await sendVerificationEmail({
      to: "student@apcoer.edu.in",
      name: "Test Student",
      otp: "482913",
    });
    const logged = loggedText();
    expect(logged).toContain("Brevo accepted email request");
    expect(logged).not.toContain("email sent");
    expect(logged).not.toContain("delivered");
    expect(logged).not.toContain("482913");
  });

  it("sandbox acceptance is logged as accepted-and-not-delivered", async () => {
    process.env.BREVO_SANDBOX = "true";
    const result = await sendVerificationEmail({
      to: "student@apcoer.edu.in",
      name: "Test Student",
      otp: "482913",
    });
    expect(result.sandbox).toBe(true);
    const logged = loggedText();
    expect(logged).toContain("Brevo accepted email request");
    expect(logged).toContain("no email was delivered");
    expect(logged).not.toContain("email sent");
    expect(logged).not.toContain("482913");
  });
});
