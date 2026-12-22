import assert from "node:assert/strict";
import { test } from "node:test";
import { inviteEmailError } from "../src/lib/invite-email.ts";

test("a failed invite email says the invite is saved and why it didn't send", () => {
  const msg = (code?: string) => inviteEmailError(code, "a@example.com");
  for (const c of ["email_address_not_authorized", "over_email_send_rate_limit", "email_address_invalid", undefined])
    assert.match(msg(c), /a@example\.com is saved, but the email didn't send/);
  assert.match(msg("email_address_not_authorized"), /isn't set up yet/);
  assert.match(msg("over_email_send_rate_limit"), /too many emails/);
});
