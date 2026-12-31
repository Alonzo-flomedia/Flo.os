import assert from "node:assert/strict";
import { test } from "node:test";
import { callText, readingText, seoWorkText, stageOf, type CardState } from "../src/lib/cards.ts";

const today = "2026-12-30";
const stage = (c: Partial<CardState>) => stageOf({ needs_call: false, call: null, verdict: "pending", review_on: null, ...c }, today);

test("a card moves from needing a call to finished", () => {
  assert.equal(stage({ needs_call: true }), "decide");
  assert.equal(stage({ call: "act", review_on: "2026-12-31" }), "doing");
  assert.equal(stage({ call: "watch" }), "doing");
  assert.equal(stage({ call: "act", review_on: today }), "check");
  assert.equal(stage({ call: "act", review_on: "2026-12-01", verdict: "worked" }), "done");
  assert.equal(stage({ call: "ignore", review_on: "2026-12-01" }), "done");
});

test("older entries keep their place", () => {
  assert.equal(stage({ review_on: "2027-01-10" }), "doing");   // a decision saved before calls existed
  assert.equal(stage({ review_on: "2026-12-01" }), "check");
  assert.equal(stage({}), "log");
});

test("card wording", () => {
  assert.equal(readingText({ last7: 5, base: 12, change_pct: -58, from_day: "2026-12-23", to_day: "2026-12-29" }),
    "5 from Dec 23 to Dec 29, against about 12 a week before (down 58%).");
  assert.equal(callText({ call: "act", review_on: "2027-01-27" }), "You're acting on this. Check on Jan 27.");
  assert.match(callText({ call: "ignore", review_on: null }), /until next week/);
  assert.match(seoWorkText({ last: null, days: null, idle: true }), /recorded yet/);
  assert.match(seoWorkText({ last: "2026-12-10", days: 20, idle: true }), /in 20 days\. Last: Dec 10/);
});
