export {
  emailProvider,
  appEnvironment,
  isProductionEnvironment,
  isConsoleProvider,
  isBrevoSandbox,
  getBrevoConfig,
  getSenderAddress,
  type EmailProviderType,
  type AppEnvironment,
  type BrevoConfig,
  type SenderAddress,
} from "./config.js";

export {
  buildVerificationEmail,
  buildPasswordResetEmail,
  type EmailContent,
} from "./templates.js";

export {
  sendEmail,
  verifyBrevoHealth,
  buildBrevoPayload,
  BrevoApiError,
  type SendEmailInput,
  type SendEmailResult,
  type BrevoPayload,
} from "./transporter.js";

export {
  sendVerificationEmail,
  type SendVerificationInput,
} from "./send-verification.js";

export {
  sendPasswordResetEmail,
  type SendPasswordResetInput,
} from "./send-password-reset.js";
