import { buildVerificationEmail } from "./templates.js";
import { sendEmail, type SendEmailResult } from "./transporter.js";

export interface SendVerificationInput {
  to: string;
  name?: string;
  otp: string;
}

export async function sendVerificationEmail(
  input: SendVerificationInput,
): Promise<SendEmailResult> {
  const emailDomain = input.to.split("@")[1] || "unknown";
  console.info(`[AUTH] Verification OTP email requested for domain=@${emailDomain}`);

  const content = buildVerificationEmail({
    name: input.name,
    otp: input.otp,
  });

  const result = await sendEmail({
    to: input.to,
    recipientName: input.name,
    subject: content.subject,
    text: content.text,
    html: content.html,
  });

  console.info(
    `[AUTH] Verification OTP email: Brevo accepted email request. recipientDomain=@${emailDomain}, provider=${result.provider}, sandbox=${result.sandbox ?? false}, durationMs=${result.durationMs}`,
  );

  return result;
}
