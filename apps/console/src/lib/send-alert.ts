import "server-only";
import nodemailer from "nodemailer";

/**
 * Sends the morning problem email through a mailbox we already have (Google Workspace app password).
 * Set in Vercel: ALERT_SMTP_USER, ALERT_SMTP_PASSWORD and, if it should go elsewhere, ALERT_EMAIL_TO.
 */
export const alertsConfigured = () => !!(process.env.ALERT_SMTP_USER && process.env.ALERT_SMTP_PASSWORD);

export async function sendAlert(mail: { subject: string; text: string }) {
  const user = process.env.ALERT_SMTP_USER!;
  const port = Number(process.env.ALERT_SMTP_PORT || 465);
  const transport = nodemailer.createTransport({
    host: process.env.ALERT_SMTP_HOST || "smtp.gmail.com", port, secure: port === 465, requireTLS: port !== 465,
    // Google shows app passwords in groups of four; the spaces aren't part of it.
    auth: { user, pass: process.env.ALERT_SMTP_PASSWORD!.replace(/\s/g, "") },
    connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000,
  });
  await transport.sendMail({ from: { name: "FLO.OS", address: user }, to: process.env.ALERT_EMAIL_TO || user, ...mail });
}
