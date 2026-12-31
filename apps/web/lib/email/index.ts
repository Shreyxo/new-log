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
} from "./config";

export {
  buildVerificationEmail,
  buildPasswordResetEmail,
  type EmailContent,
} from "./templates";

export {
  sendEmail,
  verifyBrevoHealth,
  buildBrevoPayload,
  BrevoApiError,
  type SendEmailInput,
  type SendEmailResult,
  type BrevoPayload,
} from "./transporter";

export {
  sendVerificationEmail,
  type SendVerificationInput,
} from "./send-verification";

export {
  sendPasswordResetEmail,
  type SendPasswordResetInput,
} from "./send-password-reset";
