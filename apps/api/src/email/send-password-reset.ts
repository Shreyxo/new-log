import { buildPasswordResetEmail } from "./templates.js";
import { sendEmail, type SendEmailResult } from "./transporter.js";

export interface SendPasswordResetInput {
  to: string;
  name?: string;
  otp: string;
}

export async function sendPasswordResetEmail(
  input: SendPasswordResetInput,
): Promise<SendEmailResult> {
  const emailDomain = input.to.split("@")[1] || "unknown";
  console.info(`[AUTH] Password reset OTP email requested for domain=@${emailDomain}`);

  const content = buildPasswordResetEmail({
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
    `[AUTH] Password reset OTP email: Brevo accepted email request. recipientDomain=@${emailDomain}, provider=${result.provider}, sandbox=${result.sandbox ?? false}, durationMs=${result.durationMs}`,
  );

  return result;
}
