import dotenv from "dotenv";
dotenv.config();

import {
  emailProvider,
  getBrevoConfig,
  isBrevoSandbox,
  sendEmail,
  verifyBrevoHealth,
} from "../apps/api/src/email/index.js";

async function diagnose() {
  console.log("══════════════════════════════════════════════════════════════════");
  console.log("       Digital BE Project Logbook — Email Diagnostics Tool       ");
  console.log("            (Brevo Transactional Email API over HTTPS)            ");
  console.log("══════════════════════════════════════════════════════════════════\n");

  const provider = emailProvider();
  console.log(`[1] Detected EMAIL_PROVIDER: "${provider}"`);
  console.log(`[2] BREVO_SANDBOX: "${isBrevoSandbox()}" (sandbox requests are validated by Brevo but NOT delivered)`);

  // Sender + API key presence (values are never printed)
  try {
    const config = getBrevoConfig();
    console.log(`[3] Sender: "${config.sender.raw}"`);
    console.log(`[4] BREVO_API_KEY: configured (length ${config.apiKey.length}; value hidden)`);
  } catch (err: any) {
    console.error(`[3] Brevo configuration error: ${err.message}`);
    console.log("    Set BREVO_API_KEY and BREVO_SENDER_EMAIL (verified in Brevo -> Senders & IP).");
    return;
  }

  // Account / credential check
  const health = await verifyBrevoHealth();
  if (health.ok) {
    console.log("[5] Brevo API key check: VALID (GET /v3/account succeeded).");
    console.log("    This proves the key works only — it does not prove the sender is verified.");
  } else {
    console.error(`[5] Brevo API key check: FAILED (${health.error}). Check BREVO_API_KEY.`);
  }

  // Optional live send test if email target supplied. With BREVO_SANDBOX=true
  // Brevo drops the message by design; the result says so explicitly.
  const testRecipient = process.argv[2]?.trim();
  if (testRecipient && testRecipient.includes("@")) {
    console.log(`\n[6] Attempting test email to the supplied recipient (sandbox=${isBrevoSandbox()})...`);
    try {
      const res = await sendEmail({
        to: testRecipient,
        subject: "Digital BE Log Book — Pipeline Test Email",
        text: "This is a test email sent from the Digital BE Log Book diagnostics tool.",
        html: "<p>This is a test email sent from the <strong>Digital BE Log Book</strong> diagnostics tool.</p>",
      });
      if (res.sandbox) {
        console.log(`    >>> SANDBOX ACCEPTED (not delivered): provider=${res.provider} id=${res.messageId || "n/a"}. Set BREVO_SANDBOX=false to send a real email.`);
      } else {
        console.log(`    >>> Brevo ACCEPTED the request: provider=${res.provider} id=${res.messageId || "n/a"} (acceptance is not proof of inbox delivery — check Brevo logs).`);
      }
    } catch (err: any) {
      console.error(`    >>> FAILED: ${err.message}`);
    }
  } else if (!testRecipient) {
    console.log("\n[Tip] To test sending, run: npx tsx scripts/diagnose-email.ts your-email@domain.com");
    console.log("      With BREVO_SANDBOX=true the request is validated but no email is delivered.");
  }

  console.log("\n══════════════════════════════════════════════════════════════════\n");
}

diagnose();
