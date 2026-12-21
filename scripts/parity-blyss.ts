/**
 * Parity check for the pilot client's reporting views (ADR 0009). It recomputes every month and week
 * with FLO.OS's own code (lib/jobtread.ts mapping + lib/reporting.ts math) and compares the result with
 * the targets read from the old dashboard. Counts must match exactly, dollars to the cent.
 *
 * Read-only: it reads JobTread and local files, and writes only a report next to the targets.
 * No client data lives in this file: the targets, spend lines and settings come from the export folder
 * (gitignored). The grant key comes from the environment; the person running it enters it themselves.
 *
 *   $env:JOBTREAD_GRANT_KEY = "<key>"      (PowerShell; never commit it)
 *   npm run parity -- <export-folder> [--save-jobs jobs.json | --jobs-file jobs.json]
 *
 * Spend is compared in "typed" mode (ADR 0009 intended difference 2), so the old math is proven
 * even after spend lines are linked to ad accounts.
 */
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_SETTINGS, fetchAllJobs, mapJobs, verifyGrant, type CrmSettings, type JtJob } from "../apps/console/src/lib/jobtread.ts";
import {
  periodReport, round2, salesReport, weeklyReport,
  type MonthSpend, type RLead, type ReportInput, type ReportSettings, type RSource, type SpendLine,
} from "../apps/console/src/lib/reporting.ts";

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const args = process.argv.slice(2);
const dir = args.find((a) => !a.startsWith("--"));
const flag = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
if (!dir) { console.error("usage: npm run parity -- <export-folder> [--save-jobs f | --jobs-file f]"); process.exit(2); }
const read = (f: string): Json => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));

const cfg = read("settings.json");
const oldSources: Json[] = read("import_lead_sources.json");
const linesIn: Json[] = read("import_spend_entries.json");
const groupsIn: Json[] = read("import_job_groups.json");
const people: Json[] = read("import_salespeople.json");
const monthlyTargets: Json = read("parity_targets_monthly.json");
const weeklyTargets: Json = read("parity_targets_weekly.json");
// Optional: target cells known to be wrong in the export itself, each with the reason. They are still
// printed, marked "explained", and don't fail the run.
const exceptions: { scope: string; field: string; reason: string }[] =
  fs.existsSync(path.join(dir, "parity_exceptions.json")) ? read("parity_exceptions.json") : [];

// ---- the client's setup, as the import script stores it --------------------------------------
const key = (n: string) => n.trim().toLowerCase();
const UNLISTED = "__unlisted__";
const sources: RSource[] = [
  ...oldSources.map((s, i) => ({ id: key(s.name), name: s.name.trim(), counted: true, sort_order: Number(s.sort_order) || i })),
  { id: UNLISTED, name: "Not on the list", counted: cfg.playbook.unlisted_sources !== "skip", sort_order: 999 },
];
const sourceIds = new Set(sources.map((s) => s.id));
const pb = cfg.playbook;
const settings: ReportSettings = {
  tz: cfg.tz, appointment_rule: pb.appointment_rule, close_rate_basis: pb.close_rate_basis, spam_counts: pb.spam_counts,
  month_boundary: pb.month_boundary, reporting_starts_on: pb.reporting_starts_on, week_starts_on: pb.week_starts_on,
  ranking_weights: pb.ranking_weights, spend_total_includes_untagged: pb.spend_total_includes_untagged,
  weekly_highlight_source: pb.weekly_highlight_source ? key(pb.weekly_highlight_source) : null,
};
const lines: SpendLine[] = linesIn.map((e) => ({
  id: e.id, name: e.name, category: e.category, amount: Number(e.amount), frequency: e.frequency,
  annual_display: e.annual_display ?? "spread", start_date: e.start_date, end_date: e.end_date ?? null,
  source_ids: (e.lead_source_names ?? []).map(key).filter((id: string) => sourceIds.has(id)), linked: false,
}));
const monthSpend: MonthSpend[] = [];
for (const m of monthlyTargets.months) {
  for (const r of m.by_source) {
    if (Number(r.stored_spend) > 0) monthSpend.push({ month: `${m.period}-01`, lead_source_id: key(r.source), kind: "stored", amount: Number(r.stored_spend) });
  }
}
const groups = groupsIn.filter((g) => g.status !== "do_not_group").map((g) => ({ parent: g.parent_job_id, children: g.child_job_ids ?? [] }));
const crm: CrmSettings = {
  ...DEFAULT_SETTINGS, source_field: cfg.crm.source_field, appointment_field: cfg.crm.appointment_field,
  stage_field: cfg.crm.stage_field ?? DEFAULT_SETTINGS.stage_field, sales_rep_field: cfg.crm.sales_rep_field ?? null,
  estimate_doc_names: cfg.crm.estimate_doc_names ?? DEFAULT_SETTINGS.estimate_doc_names,
  not_splits: groupsIn.filter((g) => g.status === "do_not_group").map((g) => g.job_numbers ?? []),
};

// ---- jobs ------------------------------------------------------------------------------------------
async function loadJobs(): Promise<JtJob[]> {
  const cached = flag("--jobs-file");
  if (cached) return JSON.parse(fs.readFileSync(cached, "utf8"));
  const grant = process.env.JOBTREAD_GRANT_KEY?.trim();
  if (!grant) { console.error("Set JOBTREAD_GRANT_KEY in this terminal first (or pass --jobs-file)."); process.exit(2); }
  const org = await verifyGrant(grant);
  console.log(`Reading every job from JobTread (read-only)…`);
  const jobs = await fetchAllJobs(grant, org.id, crm);
  const save = flag("--save-jobs");
  if (save) fs.writeFileSync(save, JSON.stringify(jobs));
  return jobs;
}

// ---- compare ---------------------------------------------------------------------------------------
type Row = { scope: string; field: string; ours: string; target: string; blocking: boolean; jobs?: string; explained?: string };
const unexplained = (from: number) => rows.slice(from).filter((r) => !r.explained).length;
const rows: Row[] = [];
const cents = (n: number) => round2(n).toFixed(2);
function check(scope: string, field: string, ours: number, target: number, blocking: boolean, kind: "int" | "money" | "rate", jobs?: string[]) {
  const ok = kind === "int" ? ours === target : kind === "money" ? cents(ours) === cents(target) : Math.abs(ours - target) < 0.00005 + 1e-9;
  const explained = exceptions.find((e) => e.scope === scope && field === e.field)?.reason;
  if (!ok) rows.push({ explained, scope, field, ours: kind === "money" ? cents(ours) : String(kind === "rate" ? Number(ours.toFixed(4)) : ours), target: String(target), blocking, jobs: jobs?.slice(0, 25).join(" ") });
  return ok;
}

const NON_BLOCKING_MONTHS = new Set(["01", "02", "03", "04", "06"]); // per the brief: report, don't block
const WEEKLY_BLOCKING_FROM = "2026-06-28"; // older weeks hold values the old sync no longer rewrites

async function main() {
  const jobs = await loadJobs();
  const { leads: mapped } = mapJobs(jobs, crm, groups);
  const leads: RLead[] = mapped.map((l) => ({
    id: l.id, received_at: l.received_at, status: l.status, job_value: l.value, appointment_at: l.appointment_at,
    lead_source_id: l.source && sourceIds.has(key(l.source)) ? key(l.source) : UNLISTED,
    contact_name: l.name, external_id: l.id, crm_number: l.number, sales_rep: l.sales_rep,
    appointment_set_at: l.appointment_set_at, first_estimate_sent_on: l.first_estimate_sent_on,
    first_signed_at: l.first_signed_at, first_signed_value: l.first_signed_value, child_signings: l.child_signings,
  }));
  const input: ReportInput = { leads, sources, settings, lines, monthSpend };
  const typedBlended = { mode: "blended" as const, amounts: "typed" as const };
  const typedAdOnly = { mode: "ad_only" as const, amounts: "typed" as const };
  const summary: { scope: string; blocking: boolean; ok: boolean }[] = [];

  for (const m of monthlyTargets.months) {
    const month: string = m.period;
    const blocking = !NON_BLOCKING_MONTHS.has(month.slice(5, 7));
    const before = rows.length;
    const r = periodReport(input, [month], typedBlended);
    const a = periodReport(input, [month], typedAdOnly);
    const jobsOf = (pred: (l: RLead) => boolean) => leads.filter((l) => pred(l)).map((l) => l.crm_number ?? l.id);
    for (const [label, rep, t] of [["blended", r, m.kpis_blended], ["ad only", a, m.kpis_ad_only]] as const) {
      const k = rep.kpis;
      check(month, `${label}: leads`, k.leads, t.total_leads, blocking, "int");
      check(month, `${label}: appointments`, k.appointments, t.appointments, blocking, "int");
      check(month, `${label}: set rate`, k.setRate, t.set_rate, blocking, "rate");
      check(month, `${label}: close rate`, k.closeRate, t.close_rate, blocking, "rate");
      check(month, `${label}: total spend`, k.spend, t.total_spend, blocking, "money");
      check(month, `${label}: CPL`, k.cpl, t.blended_cpl, blocking, "money");
      check(month, `${label}: CPA`, k.cpa, t.blended_cpa, blocking, "money");
      check(month, `${label}: jobs won`, k.won, t.jobs_won, blocking, "int");
      check(month, `${label}: jobs sold`, k.sold, t.jobs_sold, blocking, "money");
    }
    for (const t of m.by_source) {
      const row = r.rows.find((x) => x.source.id === key(t.source));
      const inCell = (l: RLead) => l.lead_source_id === key(t.source) && l.received_at && r.months.includes(new Date(l.received_at).toISOString().slice(0, 7));
      const scope = `${month} · ${t.source}`;
      check(scope, "leads", row?.leads ?? 0, t.leads, blocking, "int", jobsOf(inCell));
      check(scope, "appointments", row?.appointments ?? 0, t.appointments, blocking, "int", jobsOf((l) => inCell(l) && !!(l.appointment_set_at || l.appointment_at)));
      check(scope, "jobs won", row?.won ?? 0, t.jobs_won, blocking, "int", jobsOf((l) => inCell(l) && l.status === "won"));
      check(scope, "jobs sold", row?.sold ?? 0, t.jobs_sold, blocking, "money");
      check(scope, "spend", row?.spend ?? 0, t.effective_spend_blended, blocking, "money");
    }
    const sales = salesReport(input, [month], people.map((p) => ({ name: p.name, active: p.active !== false, sort_order: Number(p.sort_order) })));
    for (const t of m.by_salesperson) {
      const s = sales.rows.find((x) => key(x.name) === key(t.salesperson));
      const scope = `${month} · rep ${t.salesperson}`;
      check(scope, "appointments run", s?.appointments ?? 0, t.appointments_run, blocking, "int");
      check(scope, "jobs won", s?.won ?? 0, t.jobs_won, blocking, "int");
      check(scope, "jobs sold", s?.sold ?? 0, t.jobs_sold, blocking, "money");
    }
    const ourWon = new Map(r.won.map((w) => [w.number ?? w.lead_id, w.sold]));
    const theirWon = new Map<string, number>(m.won_jobs.map((w: Json) => [String(w.number), Number(w.sold)]));
    const missing = [...theirWon.keys()].filter((n) => !ourWon.has(n));
    const extra = [...ourWon.keys()].filter((n) => !theirWon.has(n));
    const valueDiff = [...theirWon].filter(([n, v]) => ourWon.has(n) && cents(ourWon.get(n)!) !== cents(v)).map(([n]) => n);
    if (missing.length || extra.length || valueDiff.length) {
      rows.push({ scope: month, field: "won jobs list", ours: `${ourWon.size} jobs`, target: `${theirWon.size} jobs`, blocking,
        jobs: [missing.length ? `missing ${missing.join(" ")}` : "", extra.length ? `extra ${extra.join(" ")}` : "",
          valueDiff.length ? `value differs ${valueDiff.join(" ")}` : ""].filter(Boolean).join("; ") });
    }
    summary.push({ scope: month, blocking, ok: unexplained(before) === 0 });
  }

  const weeks: Json[] = weeklyTargets.weeks;
  const last = weeks[weeks.length - 1];
  const now = new Date(`${last.week_end}T12:00:00Z`);
  now.setUTCDate(now.getUTCDate() + 1);
  const ours = weeklyReport(input, now, weeks.length + 1);
  for (const t of weeks) {
    const w = ours.find((x) => x.start === t.week_start);
    const blocking = t.week_start >= WEEKLY_BLOCKING_FROM;
    const before = rows.length;
    const scope = `week ${t.week_start}`;
    if (!w) { rows.push({ scope, field: "week", ours: "missing", target: "present", blocking }); continue; }
    check(scope, "leads", w.leads, t.leads_total, blocking, "int");
    for (const [name, n] of Object.entries(t.leads_by_source as Record<string, number>)) {
      check(scope, `leads · ${name}`, w.leadsBySource.get(key(name)) ?? 0, n, blocking, "int");
    }
    check(scope, "estimates scheduled", w.scheduled, t.estimates_scheduled, blocking, "int");
    check(scope, "estimates sent", w.sent, t.estimates_sent, blocking, "int");
    check(scope, "jobs signed", w.signed, t.jobs_signed, blocking, "int");
    check(scope, "signed value", w.signedValue, t.jobs_signed_value, blocking, "money");
    summary.push({ scope, blocking, ok: unexplained(before) === 0 });
  }

  // ---- report ------------------------------------------------------------------------------------
  console.log("\nPeriod            Blocks?  Result");
  for (const s of summary) console.log(`${s.scope.padEnd(18)}${(s.blocking ? "yes" : "no").padEnd(9)}${s.ok ? "match" : "MISMATCH"}`);
  if (rows.length) {
    console.log("\nMismatches (ours vs old dashboard):");
    for (const r of rows) console.log(`${r.explained ? "~" : r.blocking ? "!" : " "} ${r.scope} · ${r.field}: ${r.ours} vs ${r.target}${r.jobs ? `  [jobs: ${r.jobs}]` : ""}${r.explained ? `  (explained: ${r.explained})` : ""}`);
  }
  const out = path.join(dir, "out");
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, "parity.json"), JSON.stringify({ ran_at: new Date().toISOString(), summary, mismatches: rows }, null, 2));
  const blockingFails = rows.filter((r) => r.blocking && !r.explained).length;
  console.log(`\n${blockingFails === 0 ? "PASS" : "FAIL"}: ${blockingFails} blocking mismatch(es), ${rows.length - blockingFails} non-blocking or explained. Report: ${path.join(out, "parity.json")}`);
  process.exit(blockingFails === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(2); });
