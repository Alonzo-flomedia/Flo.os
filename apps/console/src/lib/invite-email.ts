/** Plain-English reason an invite email wasn't sent. The invite itself is already saved. */
export function inviteEmailError(code: string | undefined, email: string): string {
  const why =
    code === "email_address_not_authorized"
      ? "the email service isn't set up yet, so it can't reach people outside Flo Media"
      : code === "over_email_send_rate_limit" || code === "over_request_rate_limit"
        ? "too many emails went out recently. Wait a while, then use Resend email"
        : code === "email_address_invalid"
          ? "that address was rejected. Check the spelling"
          : "something went wrong with the email service. Try Resend email in a minute";
  return `The invite for ${email} is saved, but the email didn't send: ${why}.`;
}
