/** Plain-English reason the problem email didn't send. Takes nodemailer's error code. */
export function alertEmailError(code: string | undefined): string {
  const why =
    code === "EAUTH"
      ? "the mail service rejected the email address or app password. Check ALERT_SMTP_USER and ALERT_SMTP_PASSWORD in Vercel, then redeploy"
      : code === "EENVELOPE"
        ? "the mail service rejected the sending or receiving address. Check it in Vercel, then redeploy"
        : ["ETIMEDOUT", "ECONNECTION", "ESOCKET", "EDNS"].includes(code ?? "")
          ? "FLO.OS couldn't reach the mail service. Try again in a minute"
          : "something went wrong with the mail service. Try again in a minute";
  return `The test email didn't send: ${why}.`;
}
