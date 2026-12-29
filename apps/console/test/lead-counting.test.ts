// The shared counting cases (ADR 0010): the same file is checked against the database in tests/db/test_trust_fixes.py.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { allRows } from "../src/lib/all-rows.ts";
import { allClearText, healthEmail, problemText, trendText } from "../src/lib/health.ts";
import { closeUnknown, formatClose, goalProgress, monthOf, periodReport, reportSettings, summarize, type RLead } from "../src/lib/reporting.ts";
import { LATEST_MIGRATION } from "../src/lib/schema-version.ts";

const root = new URL("../../../", import.meta.url);
type Case = { name: string; playbook: object; channel?: string; expect: Record<string, number> };
const fx = JSON.parse(readFileSync(new URL("tests/fixtures/lead_counting.json", root), "utf8"));
const sources = fx.sources.map((s: { key: string }, i: number) => ({ ...s, id: s.key, sort_order: i }));
const leads: RLead[] = fx.leads.map((l: { source: string }, i: number) => ({ job_value: null, ...l, id: `l${i}`, lead_source_id: l.source }));
const rate = (r: number | null) => Math.round((r ?? 0) * 1000) / 10;

for (const c of fx.cases as Case[]) test(`counting: ${c.name}`, () => {
  const s = reportSettings(c.playbook, fx.tz);
  const scope = c.channel ? sources.filter((x: { channel: string }) => x.channel === c.channel) : sources;
  const t = summarize(leads.filter((l) => monthOf(l.received_at, s) === fx.month), scope, s);
  assert.deepEqual({ leads: t.leads, appointments: t.appointments, won: t.won, revenue: t.revenue, close_rate: rate(t.closeRate) }, c.expect);
  // The monthly report card and a monthly goal give the same answer.
  const k = periodReport({ leads, sources: scope, settings: s, lines: [], monthSpend: [] }, [fx.month], { mode: "blended", amounts: "typed" }).kpis;
  assert.deepEqual({ leads: k.leads, appointments: k.appointments, won: k.won, revenue: k.sold, close_rate: rate(k.closeRate) }, c.expect);
  for (const [metric, want] of Object.entries(c.expect)) {
    const g = goalProgress({ metric, period: "month", target: 10, channel: c.channel }, leads, sources, s, new Date("2026-11-20T20:00:00Z"));
    assert.equal(Math.round(g.actual * 10) / 10, want, metric);
  }
});

test("allRows reads past the 1,000-row page, even when the server returns smaller pages", async () => {
  const data = Array.from({ length: 2300 }, (_, i) => i);
  for (const cap of [1000, 400]) {
    const got = await allRows<number>(async (from, to) => ({ data: data.slice(from, Math.min(to + 1, from + cap)), error: null }));
    assert.deepEqual(got, data);
  }
  await assert.rejects(allRows(async () => ({ data: null, error: { message: "no access" } })), /no access/);
});

test("the morning email only exists when something is wrong", () => {
  const opt = { tz: "America/Los_Angeles", url: "https://example.test" };
  assert.equal(healthEmail({ problems: [], missing_migration: null }, opt), null);
  const mail = healthEmail({ missing_migration: "x_y", problems: [
    { client_name: "Demo Roofing", slug: "demo", provider: "jobtread", kind: "failed", last_synced_at: "2026-12-27T11:00:00Z", error: "bad key" },
  ] }, { ...opt, jobError: "timeout" })!;
  assert.match(mail.subject, /3 things need attention/);
  assert.match(mail.text, /Demo Roofing, JobTread: the last sync failed\. Last good sync: Dec 27, 3:00 AM PST\.\n  Reason: bad key\n  https:\/\/example\.test\/c\/demo\/integrations/);
  assert.match(mail.text, /x_y\.sql/);
  assert.match(mail.text, /timeout/);
});

test("more wins than appointments shows a dash, never 200% or 0%", () => {
  assert.equal(formatClose(2, 1), "—");
  assert.equal(formatClose(1, 0), "—");
  assert.equal(formatClose(1, 1), "100.0%");
  assert.equal(formatClose(0, 4), "0.0%");
  assert.equal(closeUnknown(0, 0), false);
  const s = reportSettings({ appointment_rule: "field_only", close_rate_basis: "appointments" }, "UTC");
  const src = [{ id: "a", name: "A", counted: true, sort_order: 0 }];
  const won = (id: string, set: string | null) => ({ id, received_at: "2026-11-05T12:00:00Z", lead_source_id: "a", status: "won", job_value: 100, appointment_set_at: set });
  const goal = { metric: "close_rate", period: "month" as const, target: 30 };
  const now = new Date("2026-11-20T20:00:00Z");
  const two = goalProgress(goal, [won("1", "2026-11-06T12:00:00Z"), won("2", null)], src, s, now);
  assert.deepEqual([two.unknown, two.pct], [true, 0]);
  assert.equal(goalProgress(goal, [won("1", "2026-11-06T12:00:00Z")], src, s, now).unknown, false);
});

test("a client with nothing connected isn't told its accounts are syncing", () => {
  assert.equal(allClearText(0, { leads: null, clicks: null }), "No data accounts are connected yet.");
  assert.equal(allClearText(2, { leads: null, clicks: null }), "Every connected account is syncing.");
});

test("problem and trend wording", () => {
  assert.match(problemText({ provider: "callrail", kind: "stale", last_synced_at: null, error: null }, "UTC"), /CallRail: no new data in over 36 hours.*never/);
  assert.equal(trendText("Leads", { last7: 7, base: 10, change_pct: -30, from_day: "2026-12-21", to_day: "2026-12-27", notable: true }),
    "Leads down 30%: 7 from Dec 21 to Dec 27, against about 10 a week in the 4 weeks before.");
});

test("LATEST_MIGRATION is the newest file, and new migrations record themselves", () => {
  const files = readdirSync(new URL("db/migrations/", root)).filter((f) => f.endsWith(".sql")).map((f) => f.slice(0, -4)).sort();
  assert.equal(LATEST_MIGRATION, files.at(-1));
  for (const f of files.filter((x) => x >= "20261228000100"))
    assert.ok(readFileSync(new URL(`db/migrations/${f}.sql`, root), "utf8").includes(`insert into app.applied_migrations (name) values ('${f}')`), f);
});
