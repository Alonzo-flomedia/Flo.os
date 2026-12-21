// Unit tests for lib/reporting.ts. SYNTHETIC data only (fictional roofing contractor).
// Run: npm test -w @flo-os/console   (node's built-in test runner; Node 22.18+ runs .ts directly)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  countedLeads, formatMoney, lineMonthAmount, monthOf, periodMonths, periodReport, rankSources, salesReport,
  spendBySource, trend, weekStartOf, weeklyReport, weeklyStats, yearOverYear,
  type MonthSpend, type RLead, type ReportInput, type ReportSettings, type RSource, type SpendLine,
} from "../src/lib/reporting.ts";

const SETTINGS: ReportSettings = {
  tz: "America/Denver", appointment_rule: "field_only", close_rate_basis: "appointments", spam_counts: true,
  month_boundary: "utc", reporting_starts_on: "2026-01-01", week_starts_on: 0,
  ranking_weights: { set_rate: 30, avg_job: 30, cpl: 20, cpa: 20 }, spend_total_includes_untagged: false,
  weekly_highlight_source: "web",
};
const SOURCES: RSource[] = [
  { id: "angi", name: "Angi", counted: true, sort_order: 1 },
  { id: "gads", name: "Google Ads", counted: true, sort_order: 2 },
  { id: "web", name: "Website form", counted: true, sort_order: 3 },
  { id: "none", name: "Not set in CRM", counted: false, sort_order: 9 },
];
let n = 0;
const lead = (o: Partial<RLead>): RLead => ({
  id: `l${++n}`, received_at: "2026-11-10T18:00:00Z", lead_source_id: "angi", status: "new", job_value: null,
  external_id: `job-${n}`, crm_number: String(1000 + n), ...o,
});
const line = (o: Partial<SpendLine>): SpendLine => ({
  id: `s${++n}`, name: "Line", category: "ad_spend", amount: 1000, frequency: "monthly", annual_display: "spread",
  start_date: "2026-01-01", end_date: null, source_ids: [], linked: false, ...o,
});
const input = (leads: RLead[], lines: SpendLine[] = [], monthSpend: MonthSpend[] = [], s = SETTINGS): ReportInput =>
  ({ leads, sources: SOURCES, settings: s, lines, monthSpend });
const typed = { mode: "blended" as const, amounts: "typed" as const };

test("money format matches the old dashboard", () => {
  assert.equal(formatMoney(0), "$0");
  assert.equal(formatMoney(164.7058), "$164.71");
  assert.equal(formatMoney(11200.4), "$11,200");
  assert.equal(formatMoney(999.999), "$1000.00");
});

test("month boundary setting: UTC vs the client's time zone", () => {
  const late = "2026-08-01T03:00:00Z"; // evening of Jul 31 in Denver
  assert.equal(monthOf(late, SETTINGS), "2026-08");
  assert.equal(monthOf(late, { ...SETTINGS, month_boundary: "business_tz" }), "2026-07");
});

test("uncounted sources, spam setting and reporting start", () => {
  const leads = [lead({}), lead({ lead_source_id: "none" }), lead({ status: "spam" }), lead({ received_at: "2025-12-15T18:00:00Z" })];
  assert.equal(countedLeads(leads, SOURCES, SETTINGS).length, 2);
  assert.equal(countedLeads(leads, SOURCES, { ...SETTINGS, spam_counts: false }).length, 1);
  assert.equal(countedLeads(leads, SOURCES, { ...SETTINGS, reporting_starts_on: null }).length, 3);
});

test("appointment rule setting", () => {
  const leads = [lead({ status: "won", job_value: 100 }), lead({ appointment_set_at: "2026-11-11T18:00:00Z" })];
  const nov = periodMonths({ view: "monthly", year: 2026, month: 11 });
  assert.equal(periodReport(input(leads), nov, typed).kpis.appointments, 1);
  const loose = { ...SETTINGS, appointment_rule: "stage_or_field" as const };
  assert.equal(periodReport(input(leads, [], [], loose), nov, typed).kpis.appointments, 2);
});

test("monthly KPIs, close rate basis and won list", () => {
  const leads = [
    lead({ appointment_set_at: "x", status: "won", job_value: 20000, sales_rep: "Pat", contact_name: "Lee" }),
    lead({ appointment_set_at: "x", lead_source_id: "gads", sales_rep: "Sam" }),
    lead({ lead_source_id: "gads" }), lead({ lead_source_id: "web" }),
  ];
  const lines = [line({ amount: 600, source_ids: ["angi", "gads"] })];
  const r = periodReport(input(leads, lines), ["2026-11"], typed);
  assert.deepEqual({ ...r.kpis }, {
    spend: 600, leads: 4, appointments: 2, won: 1, sold: 20000,
    setRate: 0.5, closeRate: 0.5, cpl: 150, cpa: 300, avgJob: 20000,
  });
  assert.equal(r.won.length, 1);
  assert.equal(r.won[0].customer, "Lee");
  assert.equal(periodReport(input(leads, lines, [], { ...SETTINGS, close_rate_basis: "leads" }), ["2026-11"], typed).kpis.closeRate, 0.25);
});

test("spend: lines replace stored figures, untagged lines, ad-only fallback, overrides", () => {
  const lines = [
    line({ amount: 900, source_ids: ["gads"] }),
    line({ amount: 300, category: "management", source_ids: ["angi"] }),
    line({ amount: 50, source_ids: [] }),
  ];
  const stored: MonthSpend[] = [
    { month: "2026-11-01", lead_source_id: "gads", kind: "stored", amount: 111 },
    { month: "2026-11-01", lead_source_id: "angi", kind: "stored", amount: 222 },
    { month: "2026-11-01", lead_source_id: "web", kind: "stored", amount: 33 },
  ];
  const b = spendBySource(lines, stored, ["2026-11"], SOURCES, typed);
  assert.deepEqual(Object.fromEntries(b.bySource), { angi: 300, gads: 900, web: 33, none: 0 });
  assert.equal(b.untagged, 50);
  const a = spendBySource(lines, stored, ["2026-11"], SOURCES, { ...typed, mode: "ad_only" });
  assert.equal(a.bySource.get("angi"), 222); // management-only source falls back to stored
  const withOverride = [...stored, { month: "2026-11-01", lead_source_id: "gads", kind: "override" as const, amount: 1234 }];
  assert.equal(spendBySource(lines, withOverride, ["2026-11"], SOURCES, typed).bySource.get("gads"), 1234);
  const on = periodReport(input([], lines, stored, { ...SETTINGS, spend_total_includes_untagged: true }), ["2026-11"], typed);
  assert.equal(on.kpis.spend, 300 + 900 + 33 + 50);
});

test("yearly lines: spread or lump, start and end dates", () => {
  const spread = line({ frequency: "annually", amount: 1200, annual_display: "spread" });
  const lump = line({ frequency: "annually", amount: 1200, annual_display: "lump", start_date: "2026-03-15" });
  const ended = line({ end_date: "2026-05-31" });
  assert.equal(lineMonthAmount(spread, "2026-04").amount, 100);
  assert.equal(lineMonthAmount(lump, "2026-03").amount, 1200);
  assert.equal(lineMonthAmount(lump, "2026-04").amount, 0);
  assert.equal(lineMonthAmount(ended, "2026-05").amount, 1000);
  assert.equal(lineMonthAmount(ended, "2026-06").amount, 0);
});

test("linked lines use real ad spend where synced, typed amount elsewhere", () => {
  const l = line({ amount: 500, linked: true, source_ids: ["gads"] });
  const actuals = new Map([[l.id, new Map([["2026-11", 712.34]])]]);
  const opt = { mode: "blended" as const, amounts: "actual" as const, actuals };
  assert.deepEqual(lineMonthAmount(l, "2026-11", opt), { amount: 712.34, estimate: false });
  assert.deepEqual(lineMonthAmount(l, "2026-10", opt), { amount: 500, estimate: true });
  assert.equal(lineMonthAmount(l, "2026-11", typed).amount, 500);
  assert.equal(spendBySource([l], [], ["2026-10", "2026-11"], SOURCES, opt).estimated, true);
});

test("salespeople: unassigned row, same jobs as the cards", () => {
  const leads = [
    lead({ appointment_set_at: "x", status: "won", job_value: 10, sales_rep: "Pat" }),
    lead({ appointment_set_at: "x" }),
    lead({ appointment_set_at: "x", sales_rep: "Pat", lead_source_id: "none" }), // uncounted: left out
  ];
  const r = salesReport(input(leads), ["2026-11"], [{ name: "Pat", active: true }, { name: "Old rep", active: false }]);
  assert.deepEqual(r.rows.map((x) => [x.name, x.appointments, x.won]), [["Pat", 1, 1], ["Unassigned", 1, 0]]);
  assert.equal(r.totals.appointments, periodReport(input(leads), ["2026-11"], typed).kpis.appointments);
});

test("ranking: weights, inactive sources and infinite costs", () => {
  const leads = [
    lead({ appointment_set_at: "x", status: "won", job_value: 5000 }), lead({}),
    lead({ lead_source_id: "gads" }),
  ];
  const lines = [line({ amount: 400, source_ids: ["gads"] }), line({ amount: 100, source_ids: ["angi"] })];
  const r = periodReport(input(leads, lines), ["2026-11"], typed);
  const ranked = rankSources(r.rows, SETTINGS.ranking_weights);
  assert.deepEqual(ranked.map((x) => x.row.source.id), ["angi", "gads"]); // web has no leads or spend
  assert.equal(ranked[0].score, 1);
  assert.equal(ranked[1].cpa, Infinity);
});

test("trend respects the reporting start; year over year per year", () => {
  const leads = [lead({ received_at: "2026-02-03T18:00:00Z" }), lead({ received_at: "2027-01-05T18:00:00Z" })];
  const t = trend(input(leads), "2026-04", typed);
  assert.deepEqual(t.map((p) => p.month), ["2026-01", "2026-02", "2026-03", "2026-04"]);
  assert.equal(t[1].leads, 1);
  const y = yearOverYear(input(leads), typed, "2027-01");
  assert.deepEqual(y.map((r) => [r.year, r.leads]), [[2026, 1], [2027, 1]]);
});

test("weekly: completed weeks, activity dates, child signing value", () => {
  assert.equal(weekStartOf("2026-11-18", 0), "2026-11-15");
  assert.equal(weekStartOf("2026-11-18", 1), "2026-11-16");
  const leads = [
    lead({ received_at: "2026-11-16T18:00:00Z", lead_source_id: "web", appointment_set_at: "2026-11-24T18:00:00Z" }),
    lead({ received_at: "2026-11-17T18:00:00Z", lead_source_id: "none", first_estimate_sent_on: "2026-11-21",
      first_signed_at: "2026-11-25T18:00:00Z", first_signed_value: 9000,
      child_signings: [{ at: "2026-11-26T18:00:00Z", value: 1000 }, { at: "2026-12-30T18:00:00Z", value: 5 }] }),
    lead({ received_at: "2026-11-30T18:00:00Z" }), // current week: not shown
  ];
  const now = new Date("2026-12-02T18:00:00Z");
  const w = weeklyReport(input(leads), now, 3);
  assert.deepEqual(w.map((x) => x.start), ["2026-11-08", "2026-11-15", "2026-11-22"]);
  const [, a, b] = w;
  assert.deepEqual([a.leads, a.highlight, a.sent, b.scheduled, b.signed, b.signedValue], [1, 1, 1, 1, 1, 10000]);
  const st = weeklyStats(w, SOURCES);
  assert.equal(st.top?.name, "Website form");
  assert.equal(st.avgPerWeek, 1 / 3);
});
