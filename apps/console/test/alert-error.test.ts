import assert from "node:assert/strict";
import { test } from "node:test";
import { alertEmailError } from "../src/lib/alert-error.ts";

test("a failed test email says why in plain words", () => {
  for (const c of ["EAUTH", "EENVELOPE", "ETIMEDOUT", undefined]) assert.match(alertEmailError(c), /^The test email didn't send: /);
  assert.match(alertEmailError("EAUTH"), /app password/);
  assert.match(alertEmailError("ESOCKET"), /couldn't reach/);
});
